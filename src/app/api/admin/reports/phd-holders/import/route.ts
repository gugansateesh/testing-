import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { adminGuard } from '@/lib/verifyAuth'
import { parseSpreadsheetRows } from '@/lib/importSpreadsheet'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { normalizePersonName } from '@/lib/facultyTargetStats'
import { normalizePhdType } from '@/lib/phdHolderTypes'

export const dynamic = 'force-dynamic'
export const revalidate = 0

// Accepts both the faculty details sheet ("Emp.ID", "Dept.", "Designation", "Type")
// and this page's own export ("Emp ID", "Dept", "Designation", "Type", "PhD Holder").
const PHD_COLUMN_MAP = {
  s_no: ['S.No', 'S. No', 'Sl.No', 'Sl. No'],
  dept: ['Dept', 'Dept.', 'Department'],
  name: ['Name of the Faculty', 'Faculty Name', 'Name'],
  emp_id: ['Emp.ID', 'Emp ID', 'Emp. ID', 'EmpID', 'Employee ID', 'Emp Code', 'Employee Code'],
  designation: ['Designation'],
  type: ['Type', 'Faculty Type'],
  is_phd: ['PhD Holder', 'Ph.D Holder', 'Is PhD', 'PhD'],
}

/**
 * PhD holder flag: Type = Doctorate when the row has a Type; otherwise the
 * PhD Holder column (this page's older exports); otherwise a "Dr." title, as in
 * scripts/seed_phd_holders.mjs.
 */
function isPhd(row: { is_phd?: string; type?: string; name: string }): boolean {
  const type = normalizePhdType(row.type)
  if (type) return type === 'Doctorate'
  const flag = String(row.is_phd ?? '').trim().toLowerCase()
  if (flag) return /^(yes|y|true|1|phd|ph\.d|doctorate)$/.test(flag)
  return /^dr\.?\s/i.test(row.name)
}

export async function POST(request: Request) {
  const denied = await adminGuard(request)
  if (denied) return denied

  try {
    const formData = await request.formData()
    const file = formData.get('file') as File | null
    const year = String(formData.get('year') ?? '').trim()

    if (!/^\d{4}$/.test(year)) return NextResponse.json({ error: 'Choose the academic year before uploading' }, { status: 400 })
    if (!file) return NextResponse.json({ error: 'No file uploaded' }, { status: 400 })
    if (!/\.xlsx$/i.test(file.name)) return NextResponse.json({ error: 'Only .xlsx files are accepted. Save an .xls file as .xlsx first.' }, { status: 400 })
    if (file.size > 10 * 1024 * 1024) return NextResponse.json({ error: 'File size must be less than 10MB' }, { status: 400 })

    const buffer = Buffer.from(await file.arrayBuffer())
    let rows: any[]
    try {
      ({ rows } = await parseSpreadsheetRows(buffer, PHD_COLUMN_MAP))
    } catch (err: any) {
      return NextResponse.json({ error: `${err.message}. Expected columns: S.No, Emp.ID (or Emp ID), Dept, Name of the Faculty, and Type or PhD Holder.` }, { status: 400 })
    }

    const admin = createAdminClient()

    // Rows without an Emp ID are matched to master_faculty by name when that is unambiguous
    const faculty = await fetchAllRows<{ emp_id: string; name: string }>(admin, 'master_faculty', 'emp_id, name')
    const empByName = new Map<string, string | null>()
    for (const f of faculty) {
      const key = normalizePersonName(f.name)
      if (key) empByName.set(key, empByName.has(key) && empByName.get(key) !== f.emp_id ? null : f.emp_id)
    }

    const skipped: string[] = []
    const seen = new Set<string>()
    const newRows: any[] = []
    let matchedByName = 0
    for (const r of rows) {
      const name = String(r.name ?? '').trim()
      if (!name || name.toLowerCase() === 'name of the faculty') continue
      const sheetEmpId = String(r.emp_id ?? '').trim().toUpperCase()
      const emp_id = sheetEmpId || empByName.get(normalizePersonName(name)) || ''
      if (emp_id && !sheetEmpId) matchedByName++
      if (!emp_id) { skipped.push(`${name}: no Emp ID, and the name does not match exactly one faculty member`); continue }
      if (seen.has(emp_id)) { skipped.push(`${name}: ${emp_id} appears more than once; first row kept`); continue }
      seen.add(emp_id)
      newRows.push({
        s_no: parseInt(r.s_no, 10) || newRows.length + 1,
        dept: String(r.dept ?? '').trim(),
        name,
        emp_id,
        designation: String(r.designation ?? '').replace(/\s+/g, ' ').trim() || null,
        type: normalizePhdType(r.type),
        is_phd: isPhd({ ...r, name }),
        academic_year: year,
      })
    }

    if (newRows.length === 0) {
      return NextResponse.json({ error: 'No faculty rows with a name and Emp ID were found in the spreadsheet', skipped }, { status: 400 })
    }

    // Insert the new roster first, then delete the old rows for this year, so a
    // failed insert never leaves the year empty.
    const { data: oldRows, error: oldError } = await admin.from('legacy_phd_holders').select('id').eq('academic_year', year)
    if (oldError) throw oldError

    let { error: insertError } = await admin.from('legacy_phd_holders').insert(newRows)
    // Database without the designation/type columns yet (migration
    // 20261217000000 not applied): keep the upload working without them
    let profileColumnsMissing = false
    if (insertError && /designation|type/.test(insertError.message) && ['PGRST204', '42703'].includes(String(insertError.code))) {
      profileColumnsMissing = true
      ;({ error: insertError } = await admin.from('legacy_phd_holders').insert(newRows.map(({ designation, type, ...rest }) => rest)))
    }
    if (insertError) throw insertError

    const oldIds = (oldRows ?? []).map(r => r.id)
    for (let i = 0; i < oldIds.length; i += 200) {
      const { error: deleteError } = await admin.from('legacy_phd_holders').delete().in('id', oldIds.slice(i, i + 200))
      if (deleteError) throw deleteError
    }

    return NextResponse.json({
      replaced: newRows.length,
      phd_holders: newRows.filter(r => r.is_phd).length,
      removed: oldIds.length,
      matched_by_name: matchedByName,
      skipped,
      errors: [],
      warnings: profileColumnsMissing ? ['Designation and Type were not saved: the database is missing those columns (apply migration 20261217000000_add_designation_type_to_legacy_phd_holders.sql).'] : [],
    })

  } catch (error: any) {
    console.error('Import error:', error)
    return NextResponse.json({ error: error.message || 'Import failed' }, { status: 500 })
  }
}
