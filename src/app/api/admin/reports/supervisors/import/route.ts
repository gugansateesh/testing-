import { NextResponse } from 'next/server'
import { adminGuard } from '@/lib/verifyAuth'
import { createAdminClient } from '@/lib/supabase'
import { parseSpreadsheetRows } from '@/lib/importSpreadsheet'
import { fetchAllRows } from '@/lib/fetchAllRows'
import ExcelJS from 'exceljs'

export const dynamic = 'force-dynamic'
export const revalidate = 0

// Accepts both the CFRD sheet ("Slot available under their supervision") and
// this page's own export ("Academic Year", "Slots Available").
const SUPERVISORS_COLUMN_MAP = {
  academic_year: ['academic year'],
  ref_no: ['ref. no', 'ref no', 'reference no'],
  supervisor_name: ['supervisor name', 'name of the supervisor'],
  department: ['department', 'dept'],
  research_area: ['research area'],
  current_scholars_count: ['current scholars', 'current scholar', 'no. of scholars', 'scholars count'],
  slots_available: ['slots available', 'slot available', 'available slots', 'slots', 'vacancy', 'vacancies'],
}

const FIELDS = ['academic_year', 'ref_no', 'supervisor_name', 'department', 'research_area', 'current_scholars_count', 'slots_available'] as const

/** '2026-2027', '2026-27', '26-27' or '2026' -> '2026-2027'. null when not a year. */
function normalizeAcademicYear(value: unknown): string | null {
  const s = String(value ?? '').trim()
  const range = s.match(/(\d{2,4})\s*[-–/]\s*(\d{2,4})/)
  const full = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y))
  if (range) {
    const start = full(range[1])
    if (start >= 2000 && start < 2100) return `${start}-${start + 1}`
  }
  const single = s.match(/^(20\d{2})$/)
  return single ? `${single[1]}-${Number(single[1]) + 1}` : null
}

/** Academic year that is running today (June to May). */
function currentAcademicYear(): string {
  const now = new Date()
  const start = now.getMonth() + 1 >= 6 ? now.getFullYear() : now.getFullYear() - 1
  return `${start}-${start + 1}`
}

/** "8", 8, "Nil", "-" -> number; empty -> null */
function toCount(value: unknown): number | null {
  if (value === undefined || value === null || String(value).trim() === '') return null
  const n = parseInt(String(value).replace(/,/g, ''), 10)
  return Number.isFinite(n) && n >= 0 ? n : 0
}

/**
 * POST multipart form:
 *   file          - .xlsx; every sheet whose name contains "supervisor" (and not "scholar") is read
 *   mode          - 'replace': delete ALL supervisor rows, then insert the file
 *                   'append' (default): a row whose Ref. No already exists for the same academic
 *                               year is UPDATED (cells left empty keep their value); others are added
 *   academic_year - optional fallback year for sheets with neither an Academic Year column nor a
 *                   year in the sheet name (else the current academic year is used and reported)
 */
export async function POST(request: Request) {
  const denied = await adminGuard(request)
  if (denied) return denied

  try {
    const formData = await request.formData()
    const mode = formData.get('mode') === 'replace' ? 'replace' : 'append'
    const file = formData.get('file') as File | null
    const fallbackYear = normalizeAcademicYear(formData.get('academic_year')) ?? currentAcademicYear()
    if (!file) {
      return NextResponse.json({ error: 'No file uploaded' }, { status: 400 })
    }
    if (!/\.xlsx$/i.test(file.name)) {
      return NextResponse.json({ error: 'Only .xlsx files are accepted. Save an .xls file as .xlsx first.' }, { status: 400 })
    }
    if (file.size > 10 * 1024 * 1024) {
      return NextResponse.json({ error: 'File size must be less than 10MB' }, { status: 400 })
    }

    const buffer = Buffer.from(await file.arrayBuffer())
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer as any)

    const allRows: any[] = []
    let totalSkipped = 0
    const sheetStats: any[] = []
    const errors: any[] = []

    console.log(`[Supervisor Import] Starting import. Mode: ${mode}, File: ${file.name}, Size: ${file.size}`)

    for (const sheet of workbook.worksheets) {
      const lName = sheet.name.toLowerCase()
      if (!lName.includes('supervisor') || lName.includes('scholar')) {
        sheetStats.push({ name: sheet.name, skipped: true, error: null })
        continue
      }

      try {
        const { rows, skipped } = await parseSpreadsheetRows(buffer, SUPERVISORS_COLUMN_MAP, sheet.name)
        // Year: the row's Academic Year column, else the sheet name ("List of Supervisors 2026-2027"), else the fallback
        const sheetYear = normalizeAcademicYear(sheet.name)
        let assumed = 0
        const parsed = rows.filter(r => r.supervisor_name || r.ref_no).map(r => {
          const year = normalizeAcademicYear(r.academic_year) ?? sheetYear
          if (!year) assumed++
          return {
            academic_year: year ?? fallbackYear,
            ref_no: r.ref_no ? String(r.ref_no).trim() : null,
            supervisor_name: r.supervisor_name ? String(r.supervisor_name).trim() : null,
            department: r.department ? String(r.department).trim() : null,
            research_area: r.research_area ? String(r.research_area).trim() : null,
            current_scholars_count: toCount(r.current_scholars_count),
            slots_available: toCount(r.slots_available),
          }
        })
        allRows.push(...parsed)
        totalSkipped += skipped + (rows.length - parsed.length)
        sheetStats.push({
          name: sheet.name, rowsFound: rows.length + skipped, rowsParsed: parsed.length, rowsSkipped: skipped + rows.length - parsed.length,
          skipped: false, error: assumed ? `${assumed} row(s) had no academic year; ${fallbackYear} was used` : null,
        })
        console.log(`[Supervisor Import] Sheet ${sheet.name}: parsed ${parsed.length}, skipped ${skipped}, year from sheet ${sheetYear ?? '-'}, assumed ${assumed}`)
      } catch (sheetErr: any) {
        console.error(`[Supervisor Import] Error parsing sheet ${sheet.name}:`, sheetErr)
        errors.push({ sheet: sheet.name, error: sheetErr.message || String(sheetErr) })
        sheetStats.push({ name: sheet.name, skipped: false, error: sheetErr.message || String(sheetErr) })
      }
    }

    if (allRows.length === 0) {
      return NextResponse.json({ error: 'No valid data found. The workbook needs a sheet with "Supervisor" in its name and a Supervisor Name or Ref. No column.', sheets: sheetStats, errors }, { status: 400 })
    }

    const admin = createAdminClient()
    const key = (r: any) => (r.ref_no ? `${r.academic_year}|${r.ref_no.toLowerCase()}` : null)

    // The same Ref. No twice for one year in the file: the later row wins
    const byKey = new Map<string, any>()
    const unkeyed: any[] = []
    let duplicatesInFile = 0
    for (const r of allRows) {
      const k = key(r)
      if (!k) { unkeyed.push(r); continue }
      if (byKey.has(k)) duplicatesInFile++
      byKey.set(k, r)
    }
    const fileRows = [...byKey.values(), ...unkeyed]

    let totalDeleted = 0
    let updated = 0
    const toInsert: any[] = []
    const toUpdate: any[] = []

    if (mode === 'replace') {
      toInsert.push(...fileRows)
    } else {
      const existing = await fetchAllRows<any>(admin, 'legacy_research_supervisors', 'id, ' + FIELDS.join(', '))
      const existingByKey = new Map(existing.filter(key).map(r => [key(r)!, r]))
      for (const r of fileRows) {
        const old = key(r) ? existingByKey.get(key(r)!) : undefined
        if (!old) { toInsert.push(r); continue }
        // Empty cells keep the stored value
        const merged: any = { id: old.id }
        for (const f of FIELDS) merged[f] = r[f] ?? old[f]
        toUpdate.push(merged)
      }
    }

    // Insert first; in replace mode the old rows are deleted only after the insert succeeded
    const oldIds = mode === 'replace'
      ? (await fetchAllRows<{ id: string }>(admin, 'legacy_research_supervisors', 'id')).map(r => r.id)
      : []

    for (let i = 0; i < toInsert.length; i += 500) {
      const { error } = await admin.from('legacy_research_supervisors').insert(toInsert.slice(i, i + 500))
      if (error) {
        console.error('[Supervisor Import] Insert failed:', error)
        return NextResponse.json({ error: 'Database insert failed', details: error }, { status: 500 })
      }
    }
    for (let i = 0; i < toUpdate.length; i += 500) {
      const { error } = await admin.from('legacy_research_supervisors').upsert(toUpdate.slice(i, i + 500), { onConflict: 'id' })
      if (error) {
        console.error('[Supervisor Import] Update failed:', error)
        return NextResponse.json({ error: 'Database update failed', details: error }, { status: 500 })
      }
      updated += Math.min(500, toUpdate.length - i)
    }
    for (let i = 0; i < oldIds.length; i += 200) {
      const { error } = await admin.from('legacy_research_supervisors').delete().in('id', oldIds.slice(i, i + 200))
      if (error) {
        console.error('[Supervisor Import] Delete of old rows failed:', error)
        return NextResponse.json({ error: 'New rows were added but removing the old rows failed', details: error }, { status: 500 })
      }
      totalDeleted += Math.min(200, oldIds.length - i)
    }

    console.log(`[Supervisor Import] Done. Inserted ${toInsert.length}, updated ${updated}, deleted ${totalDeleted}, skipped ${totalSkipped + duplicatesInFile}`)

    return NextResponse.json({
      imported: toInsert.length,
      updated,
      skipped: totalSkipped + duplicatesInFile,
      deleted: totalDeleted,
      mode,
      sheets: sheetStats,
      errors,
    })

  } catch (error: any) {
    console.error('[Supervisor Import] Top-level import error:', error)
    return NextResponse.json({
      error: error.message || 'Import failed',
      details: error
    }, { status: 500 })
  }
}
