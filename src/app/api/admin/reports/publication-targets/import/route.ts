import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { verifyToken, extractToken, requireAdmin } from '@/lib/verifyAuth'
import { parseTargetWorkbook } from '@/lib/targetSpreadsheet'
import { normalizePersonName } from '@/lib/facultyTargetStats'
import { upsertTargets, removeTargetsExcept, materializeTargetYear, type TargetUpdate } from '@/lib/facultyTargetStore'
import { TARGET_FIELDS, isValidTargetYear } from '@/lib/facultyTargetFields'

export const dynamic = 'force-dynamic'
export const revalidate = 0

/**
 * POST /api/admin/reports/publication-targets/import  (multipart form)
 *   file          - .xlsx file (required). Any layout the parser in
 *                   lib/targetSpreadsheet.ts recognises; the Export / Template
 *                   download is the reference layout.
 *   academic_year - target year, e.g. '2026' (required)
 *   mode          - 'replace': the sheet becomes the full target list for the
 *                               year; faculty not in it lose their targets and
 *                               empty cells become 0
 *                   'merge' (default): only faculty in the sheet change, and
 *                               only the cells that have a value
 *
 * Faculty are matched by Emp ID, else by name (titles, spacing and punctuation
 * ignored; the Dept column breaks ties between equal names). No target changes
 * when no row matches. Every row that is not imported is returned
 * with the reason.
 */
export async function POST(request: Request) {
  const token = extractToken(request)
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const auth = await verifyToken(token)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!(await requireAdmin(auth))) return NextResponse.json({ error: 'Forbidden: admin only' }, { status: 403 })

  try {
    const formData = await request.formData()
    const file = formData.get('file') as File | null
    const academic_year = String(formData.get('academic_year') ?? '').trim()
    const mode = formData.get('mode') === 'replace' ? 'replace' : 'merge'

    if (!isValidTargetYear(academic_year)) return NextResponse.json({ error: 'Choose the target year (e.g. 2026) before uploading' }, { status: 400 })
    if (!file) return NextResponse.json({ error: 'No file uploaded' }, { status: 400 })
    if (!/\.xlsx$/i.test(file.name)) return NextResponse.json({ error: 'Only .xlsx files are accepted. Save an .xls file as .xlsx first.' }, { status: 400 })
    if (file.size > 20 * 1024 * 1024) return NextResponse.json({ error: 'File too large (max 20 MB)' }, { status: 400 })

    const parsed = await parseTargetWorkbook(Buffer.from(await file.arrayBuffer()))
    if (!parsed) {
      return NextResponse.json({
        error: 'No sheet with target columns was found. The sheet needs a faculty column (Emp ID or Name of the Faculty) '
          + `and at least one target column (${TARGET_FIELDS.map(f => f.label).join(', ')}). Download the template for the expected layout.`,
      }, { status: 400 })
    }

    // ── Match rows to master_faculty ─────────────────────────────────────────
    const admin = createAdminClient()
    const faculty = await fetchAllRows<{ emp_id: string; name: string; dept: string; designation: string | null; type: string | null }>(admin, 'master_faculty', 'emp_id, name, dept, designation, type')
    const byEmpId = new Map(faculty.map(f => [f.emp_id.trim().toUpperCase(), f]))
    const byName = new Map<string, typeof faculty>()
    for (const f of faculty) {
      const key = normalizePersonName(f.name)
      if (key) byName.set(key, [...(byName.get(key) ?? []), f])
    }
    const deptKey = (d: string | null | undefined) => String(d ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

    // A year showing targets carried over from an earlier year gets its own copy
    // first, so merge mode changes only the faculty in the sheet
    await materializeTargetYear(academic_year, auth.id)

    // Faculty who already have a row this year; all-zero rows are not created for the others
    const { data: existingRows, error: existingError } = await admin
      .from('faculty_publication_targets')
      .select('emp_id, designation, faculty_type')
      .eq('academic_year', academic_year)
    if (existingError) throw new Error(existingError.message)
    const existingByEmp = new Map((existingRows ?? []).map(r => [r.emp_id, r]))
    const hasRow = (emp: string) => existingByEmp.has(emp)

    const unmatched: { row: number; name: string | null; emp_id: string | null; reason: string }[] = []
    const warnings: string[] = []
    const updates = new Map<string, TargetUpdate & { row: number }>()
    let skipped = 0

    for (const r of parsed.rows) {
      let match = r.emp_id ? byEmpId.get(r.emp_id.toUpperCase()) : undefined
      if (!match && r.name) {
        let candidates = byName.get(normalizePersonName(r.name)) ?? []
        if (candidates.length > 1 && r.dept) candidates = candidates.filter(c => deptKey(c.dept) === deptKey(r.dept))
        if (candidates.length === 1) match = candidates[0]
        else if (candidates.length > 1) {
          unmatched.push({ row: r.row, name: r.name, emp_id: r.emp_id, reason: 'More than one faculty member has this name; add the Emp ID' })
          continue
        }
      }
      if (!match) {
        unmatched.push({ row: r.row, name: r.name, emp_id: r.emp_id, reason: r.emp_id ? 'Emp ID and name not found in the faculty list' : 'Name not found in the faculty list' })
        continue
      }
      const allZero = Object.values(r.values).every(v => !v)
      if (Object.keys(r.values).length === 0 || (allZero && !hasRow(match.emp_id))) { skipped++; continue }

      const previous = updates.get(match.emp_id)
      if (previous) warnings.push(`Row ${r.row} repeats ${match.name} (row ${previous.row}); row ${r.row} was used`)
      const update: TargetUpdate & { row: number } = { row: r.row, emp_id: match.emp_id, values: r.values }
      // The export fills these from master_faculty when the target row has none;
      // store them only when the sheet says something different.
      const old = existingByEmp.get(match.emp_id)
      if (r.designation && r.designation !== (old?.designation ?? match.designation)) update.designation = r.designation
      if (r.faculty_type && r.faculty_type !== (old?.faculty_type ?? match.type)) update.faculty_type = r.faculty_type
      updates.set(match.emp_id, update)
    }

    if (updates.size === 0) {
      return NextResponse.json({
        error: 'No row could be matched to a faculty member, so nothing was changed.',
        sheet_used: parsed.sheet, unmatched, errors: parsed.errors,
      }, { status: 400 })
    }

    // ── Write ────────────────────────────────────────────────────────────────
    const list = [...updates.values()].map(({ row, ...u }) => u)
    const { created, updated } = await upsertTargets(academic_year, list, {
      setBy: auth.id,
      fillMissing: mode === 'replace' ? 'zero' : 'existing',
    })
    const removed = mode === 'replace' ? await removeTargetsExcept(academic_year, list.map(u => u.emp_id)) : 0

    console.log(`[TargetImport] ${academic_year} ${mode}: sheet ${JSON.stringify(parsed.sheet)}, ${created} created, ${updated} updated, ${removed} removed, ${unmatched.length} unmatched, ${parsed.errors.length} errors`)

    return NextResponse.json({
      success: true,
      academic_year,
      mode,
      sheet_used: parsed.sheet,
      columns: parsed.columns,
      imported: list.length,
      created,
      updated,
      removed,
      skipped,
      unmatched,
      errors: parsed.errors,
      warnings,
    })
  } catch (err: any) {
    console.error('[TargetImport] Error:', err.message)
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
