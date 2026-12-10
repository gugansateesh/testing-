import { NextResponse } from 'next/server'
import ExcelJS from 'exceljs'
import { adminGuard } from '@/lib/verifyAuth'
import { getTargetReport, getTargetYears } from '@/lib/facultyTargetStats'
import { TARGET_FIELDS, isValidTargetYear } from '@/lib/facultyTargetFields'

export const dynamic = 'force-dynamic'
export const revalidate = 0

/**
 * GET ?academic_year=2026&dept=all&template=1&token=...
 *
 * Excel of every active faculty member (or one department) with their targets.
 *   template=1: targets only — fill it in and upload it back with Upload Excel
 *   otherwise:  targets with live achievement, totals and status
 * The upload parser ignores the achieved/total/status columns, so either file
 * can be uploaded back unchanged.
 */
export async function GET(request: Request) {
  const denied = await adminGuard(request)
  if (denied) return denied

  try {
    const { searchParams } = new URL(request.url)
    const requested = searchParams.get('academic_year')
    const academic_year = isValidTargetYear(requested) ? requested : (await getTargetYears()).defaultYear
    const dept = searchParams.get('dept') || 'all'
    const template = searchParams.get('template') === '1'

    const report = await getTargetReport(academic_year)
    const rows = dept === 'all' ? report.data : report.data.filter(d => d.dept === dept)

    const workbook = new ExcelJS.Workbook()
    const ws = workbook.addWorksheet(`Targets ${academic_year}`)

    const headers = ['S.No', 'Emp ID', 'Name of the Faculty', 'Dept', 'Designation', 'Type']
    for (const f of TARGET_FIELDS) {
      headers.push(`${f.label} Target`)
      if (!template) headers.push(`${f.label} Achieved`)
    }
    if (!template) headers.push('Total Publication Target', 'Total Publication Achieved', '% Achieved', 'Status')

    const headerRow = ws.addRow(headers)
    headerRow.eachCell(cell => {
      cell.font = { bold: true, color: { argb: 'FF000000' }, size: 11 }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1D5DB' } }
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
      cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } }
    })
    headerRow.height = 45
    ws.views = [{ state: 'frozen', xSplit: 3, ySplit: 1 }]
    headers.forEach((h, i) => { ws.getColumn(i + 1).width = i === 2 ? 34 : i < 6 ? 16 : 14 })

    rows.forEach((d, idx) => {
      const values: (string | number)[] = [idx + 1, d.emp_id, d.name, d.dept, d.designation ?? '', d.faculty_type ?? '']
      for (const f of TARGET_FIELDS) {
        values.push(d[f.key])
        if (!template) values.push(d.achievement[f.achieved])
      }
      if (!template) {
        const pct = d.total_target > 0 ? Math.round((d.achievement.total_achieved / d.total_target) * 100) : 0
        values.push(d.total_target, d.achievement.total_achieved, d.total_target > 0 ? `${pct}%` : '', d.total_target === 0 ? 'No Target' : d.met_target ? 'Met' : 'Not Met')
      }
      ws.addRow(values)
    })

    const help = workbook.addWorksheet('How to fill')
    help.getColumn(1).width = 110
    for (const line of [
      `Faculty targets for ${academic_year}`,
      '',
      'Fill in the "... Target" columns and upload this file from Admin > Reports > Faculty Targets > Upload Excel.',
      'Faculty are matched by Emp ID, or by name when the Emp ID is empty. Do not change the Emp IDs.',
      'Targets are whole numbers. Funding and Consultancy are amounts in rupees (5,00,000 or "5 Lakhs" both work).',
      '"Achieved", "Total", "%" and "Status" columns are ignored on upload; they are always computed live.',
      'Upload mode "Update listed faculty": only filled-in cells change. Empty cells keep the current target.',
      'Upload mode "Replace whole year": the sheet becomes the full list. Empty cells become 0 and faculty missing from the sheet lose their targets.',
      'Columns can be in any order and other columns are ignored, so other layouts with similar headings also work.',
    ]) help.addRow([line])
    help.getRow(1).font = { bold: true, size: 13 }

    const buffer = await workbook.xlsx.writeBuffer()
    const deptLabel = dept === 'all' ? '' : `_${dept.replace(/[^A-Za-z0-9]+/g, '_')}`
    const kind = template ? 'Template' : 'Report'
    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="Faculty_Targets_${kind}_${academic_year}${deptLabel}.xlsx"`,
      },
    })
  } catch (err: any) {
    console.error('[publication-targets/export] Error:', err.message)
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
