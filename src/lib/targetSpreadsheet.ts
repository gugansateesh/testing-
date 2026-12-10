/**
 * targetSpreadsheet.ts
 *
 * Reads a faculty targets Excel file. No standard format has been agreed yet,
 * so the parser is deliberately tolerant:
 *   - every worksheet is tried; the one with the most target rows is used
 *   - the header row can be anywhere in the first 15 rows
 *   - headers are recognised by keywords ("Target SCI - 2026", "SCI Target"
 *     and "SCI" all map to the SCI target), in any column order
 *   - "Achieved", "%", "Status", "Total" and serial-number columns are ignored,
 *     so the file produced by the Export button can be uploaded back as is
 *   - faculty are identified by Emp ID when present, else by name
 *   - amounts accept "5,00,000", "Rs. 5 Lakhs", "₹2.5 L", "1 Cr"
 *
 * The column keywords live in classifyTargetHeader().
 */

import ExcelJS from 'exceljs'
import { TARGET_FIELDS, type TargetKey } from '@/lib/facultyTargetFields'

export type TargetColumn = TargetKey | 'emp_id' | 'name' | 'dept' | 'designation' | 'faculty_type'

export interface ParsedTargetRow {
  /** Excel row number, for error messages */
  row: number
  emp_id: string | null
  name: string | null
  dept: string | null
  designation: string | null
  faculty_type: string | null
  /** Only the targets that had a value in the sheet */
  values: Partial<Record<TargetKey, number>>
}

export interface ParsedTargetSheet {
  sheet: string
  headerRow: number
  columns: { header: string; column: TargetColumn }[]
  rows: ParsedTargetRow[]
  /** Rows skipped because a cell could not be read */
  errors: { row: number; message: string }[]
}

const TARGET_KEY_SET = new Set<string>(TARGET_FIELDS.map(f => f.key))
const MONEY_KEYS = new Set<string>(TARGET_FIELDS.filter(f => f.money).map(f => f.key))

/** Map a header cell to the field it holds, or null to ignore the column. */
export function classifyTargetHeader(raw: string): TargetColumn | null {
  const h = raw.toLowerCase().replace(/\s+/g, ' ').trim()
  if (!h) return null
  if (/achiev|actual|%|percent|status|remark|total|^(s|sl)\.? ?no\.?$|serial/.test(h)) return null
  if (/^emp\.? ?id$|^empid$|^emp_id$/.test(h) || /\b(emp|employee|staff|faculty)\b.*\b(id|code|no)\b/.test(h)) return 'emp_id'
  if (/designation/.test(h)) return 'designation'
  if (/^type$|faculty type|faculty category|doctorate/.test(h)) return 'faculty_type'
  if (/\b(dept|department)\b/.test(h)) return 'dept'
  if (/name|faculty/.test(h)) return 'name'
  if (/student/.test(h)) return 'student_publication_target'
  if (/utility/.test(h)) return 'utility_patent_target'
  if (/design/.test(h)) return 'design_patent_target'
  if (/copy ?right/.test(h)) return 'copyright_target'
  if (/patent/.test(h)) return 'utility_patent_target'
  if (/consult/.test(h)) return 'consultancy_target'
  if (/fund|grant/.test(h)) return 'funding_target'
  if (/conf|book chapter|others/.test(h)) return 'scopus_conference_target'
  if (/journal/.test(h)) return 'scopus_journal_target'
  if (/\bsci\b|\bscie\b/.test(h)) return 'sci_target'
  return null
}

/** Plain value of a cell: number, trimmed text, or null when empty. */
function cellValue(cell: ExcelJS.Cell): string | number | null {
  const v: any = cell.value
  if (v === null || v === undefined) return null
  if (typeof v === 'number') return v
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  if (typeof v === 'object') {
    if (v.error) return null
    if (v.richText) return v.richText.map((t: any) => t.text).join('').trim() || null
    if (v.result !== undefined) return typeof v.result === 'number' ? v.result : String(v.result ?? '').trim() || null
    if (v.text !== undefined) return String(v.text).trim() || null
    return null
  }
  const s = String(v).trim()
  return s || null
}

/**
 * Parse a target value. Returns undefined for an empty cell (value not given),
 * a whole number >= 0, or throws with a readable message.
 */
export function parseTargetValue(raw: string | number | null, money: boolean): number | undefined {
  if (raw === null) return undefined
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) throw new Error(`"${raw}" is not a valid target`)
    return Math.round(raw)
  }
  const s = raw.toLowerCase().trim()
  if (!s) return undefined
  if (/^(-+|nil|none|na|n\/a)$/.test(s)) return 0
  const m = s.replace(/,/g, '').match(/-?\d+(\.\d+)?/)
  if (!m) throw new Error(`"${raw}" is not a number`)
  let n = parseFloat(m[0])
  if (money) {
    if (/crore|\bcr\b/.test(s)) n *= 1e7
    else if (/lakh|lac|\bl\b/.test(s)) n *= 1e5
    else if (/thousand|\bk\b/.test(s)) n *= 1e3
  }
  if (!Number.isFinite(n) || n < 0) throw new Error(`"${raw}" is not a valid target`)
  return Math.round(n)
}

function parseSheet(ws: ExcelJS.Worksheet): ParsedTargetSheet | null {
  // Header row: the row (of the first 15) with the most recognised columns
  // that names the faculty and has at least one target column.
  let best: { row: number; map: Map<number, TargetColumn>; headers: string[] } | null = null
  for (let r = 1; r <= Math.min(15, ws.rowCount); r++) {
    const map = new Map<number, TargetColumn>()
    const headers: string[] = []
    const used = new Set<TargetColumn>()
    ws.getRow(r).eachCell((cell, col) => {
      const text = cellValue(cell)
      if (typeof text !== 'string') return
      const column = classifyTargetHeader(text)
      if (!column || used.has(column)) return // first column wins on repeats
      used.add(column)
      map.set(col, column)
      headers[col] = text
    })
    const hasWho = used.has('emp_id') || used.has('name')
    const hasTarget = [...used].some(c => TARGET_KEY_SET.has(c))
    if (hasWho && hasTarget && (!best || map.size > best.map.size)) best = { row: r, map, headers }
  }
  if (!best) return null

  const rows: ParsedTargetRow[] = []
  const errors: { row: number; message: string }[] = []
  for (let r = best.row + 1; r <= ws.rowCount; r++) {
    const parsed: ParsedTargetRow = { row: r, emp_id: null, name: null, dept: null, designation: null, faculty_type: null, values: {} }
    const problems: string[] = []
    const row = ws.getRow(r)
    for (const [col, column] of best.map) {
      const raw = cellValue(row.getCell(col))
      if (TARGET_KEY_SET.has(column)) {
        try {
          const v = parseTargetValue(raw, MONEY_KEYS.has(column))
          if (v !== undefined) parsed.values[column as TargetKey] = v
        } catch (err: any) {
          problems.push(`${best.headers[col]}: ${err.message}`)
        }
      } else if (raw !== null) {
        const text = typeof raw === 'number' ? String(Math.round(raw)) : raw
        ;(parsed as any)[column] = text.replace(/\s+/g, ' ').trim()
      }
    }
    if (!parsed.emp_id && !parsed.name) continue // blank or footer row
    if (problems.length) {
      errors.push({ row: r, message: `${parsed.name ?? parsed.emp_id}: ${problems.join('; ')}` })
      continue
    }
    rows.push(parsed)
  }

  return {
    sheet: ws.name,
    headerRow: best.row,
    columns: [...best.map].map(([col, column]) => ({ header: best!.headers[col], column })),
    rows,
    errors,
  }
}

/** Parse the worksheet that holds the most target rows. null if none has targets. */
export async function parseTargetWorkbook(buffer: Buffer): Promise<ParsedTargetSheet | null> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as any)
  let best: ParsedTargetSheet | null = null
  for (const ws of workbook.worksheets) {
    const parsed = parseSheet(ws)
    if (parsed && (!best || parsed.rows.length > best.rows.length)) best = parsed
  }
  return best
}
