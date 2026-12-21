/**
 * facultyTargetStats.ts
 *
 * Single source of truth for faculty targets and their ACHIEVED values for a
 * given year. Used by:
 *   - /api/admin/reports/publication-targets         (admin page)
 *   - /api/admin/reports/publication-targets/summary (reports overview card)
 *   - /api/admin/reports/publication-targets/export  (Excel export / template)
 *   - /api/profile/publication-target                (staff profile)
 *
 * DO NOT reimplement this logic elsewhere — duplicated stat logic has caused
 * bugs on multiple other pages in this project.
 *
 * Targets are stored per calendar year (academic_year = '2026'). A year with no
 * target rows of its own uses the latest earlier year's targets (carried over,
 * see targetSourceYear); the first save, upload or delete for that year copies
 * them into it (facultyTargetStore.materializeTargetYear). Achievement is
 * always computed live; the *_achieved_static columns (2026 Excel snapshot)
 * are no longer read.
 *
 * Sources, for target year Y (legacy tables use the academic year 'Y-1 - Y'):
 *   SCI / Journal / Conference / Student publications
 *       legacy_publications (year = Y, by emp_id)
 *     + approved submissions (year = Y, by submitted_by = master_faculty.user_id)
 *       A paper present in both (same DOI, else same title) is counted once.
 *   Utility / Design patents, Copyright
 *       legacy_patents (academic_year = 'Y' or 'Y-1-Y'), matched by emp_id,
 *       then faculty_name, then any inventor line; split by patent_type.
 *   Funding (Rs)
 *       legacy_seed_fund_grants (academic_year 'Y-1-Y'), credited to the first
 *       listed (PI) name
 *     + approved seed_fund_applications (amount_requested) and approved
 *       project_grant_applications (total_proposed_budget), by applicant,
 *       dated by reviewed_at (else created_at) in year Y.
 *       research_grants is not used: it has no faculty name column filled.
 *   Consultancy (Rs)
 *       legacy_consultancy (academic_year 'Y-1-Y'), first listed name
 *     + approved consultancy_applications (consultancy_fee), by applicant,
 *       dated by reviewed_at (else created_at) in year Y.
 *
 * Name matching ignores titles (Dr., Mr., Prof., ...), spacing and punctuation.
 * A name shared by two faculty members is not credited to either; such rows
 * are reported in diagnostics.unmatched.
 */

import { createAdminClient } from '@/lib/supabase'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { TARGET_FIELDS, isValidTargetYear, type TargetKey, type AchievedKey } from '@/lib/facultyTargetFields'

export type FacultyAchievement = Record<AchievedKey, number> & {
  total_achieved: number
  /** Number of legacy_publications rows counted for this faculty */
  legacy_matched: number
}

export type FacultyTarget = Record<TargetKey, number> & {
  emp_id: string
  name: string
  dept: string
  academic_year: string
  total_target: number
  designation: string | null
  faculty_type: string | null
  /** false when the faculty has no target row for this year (all targets 0) */
  has_target: boolean
}

export interface FacultyTargetWithAchievement extends FacultyTarget {
  achievement: FacultyAchievement
  /** Publication total (SCI + Journal + Conference) target met */
  met_target: boolean
  /** Number of the nine targets that are above 0 */
  targets_set: number
  /** Number of those targets that are met */
  targets_met: number
  user_id: string | null
}

export interface TargetDiagnostics {
  /** Source rows that could not be matched to exactly one faculty member */
  unmatched: { patents: number; consultancy: number; funding: number }
  /** Sources that failed to load (their achievement counts as 0) */
  errors: string[]
}

const PUBLICATION_KEYS = TARGET_FIELDS.filter(f => f.publication).map(f => f.key)

/**
 * Normalize a person's name for matching: no titles, spaces or punctuation,
 * and initials in any position. The master list writes "Michaelraj Kingston R"
 * where the legacy sheets write "Dr.R.Michaelraj Kingston"; both become
 * "michaelrajkingston|r".
 */
export function normalizePersonName(name: string | null | undefined): string {
  let n = String(name ?? '').toLowerCase().trim()
  let prev
  do {
    prev = n
    n = n.replace(/^(dr|mr|mrs|ms|miss|prof)(\.\s*|\s+)/, '')
  } while (n !== prev)
  const parts = n.split(/[^a-z0-9]+/).filter(Boolean)
  const words = parts.filter(p => p.length > 1).join('')
  const initials = parts.filter(p => p.length === 1).sort().join('')
  return words || initials ? `${words}|${initials}` : ''
}

/** Split a multi-person field ("Dr. A, ASP/AIDS\nMs. B, AP/AIDS") into names. */
export function splitNames(field: string | null | undefined): string[] {
  return String(field ?? '')
    .split(/\n|;|&|\band\b/i)
    .map(part => part.split(',')[0].trim())
    .filter(Boolean)
}

function publicationCategory(docType: string | null): 'sci' | 'scopus_journal' | 'scopus_conference' | 'student_publication' | null {
  const d = (docType ?? '').trim()
  if (d === 'SCI') return 'sci'
  if (d === 'Scopus/WoS Journals') return 'scopus_journal'
  if (d === 'Scopus/WoS Conference/Book Chapter/Others') return 'scopus_conference'
  if (d === 'Student Publication') return 'student_publication'
  return null
}

function patentCategory(type: string | null): 'utility_patent' | 'design_patent' | 'copyright' {
  const t = (type ?? '').toLowerCase()
  if (t.includes('design')) return 'design_patent'
  if (t.includes('copy')) return 'copyright'
  return 'utility_patent'
}

/** Dedupe key for a publication: DOI, else title. null = cannot dedupe. */
function publicationKey(doi: string | null, title: string | null): string | null {
  const d = (doi ?? '').trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '')
  if (d && d !== '-' && d !== 'na' && d !== 'n/a') return `doi:${d}`
  const t = (title ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
  return t ? `title:${t}` : null
}

function emptyAchievement(): FacultyAchievement {
  const a: any = { total_achieved: 0, legacy_matched: 0 }
  for (const f of TARGET_FIELDS) a[f.achieved] = 0
  return a
}

/** Current calendar year as a target year string. */
export function currentTargetYear(): string {
  return String(new Date().getFullYear())
}

/** Years that have target rows of their own, ascending. */
async function yearsWithTargets(): Promise<string[]> {
  const admin = createAdminClient()
  const rows = await fetchAllRows<{ academic_year: string }>(admin, 'faculty_publication_targets', 'academic_year')
  return [...new Set(rows.map(r => r.academic_year).filter(isValidTargetYear))].sort()
}

/**
 * Year whose target rows apply to `year`: the year itself when it has rows,
 * else the latest earlier year with rows (targets carry over to later years
 * until that year gets its own), else null.
 */
export async function targetSourceYear(year: string): Promise<string | null> {
  const years = await yearsWithTargets()
  if (years.includes(year)) return year
  return years.filter(y => y < year).pop() ?? null
}

/**
 * Years to offer in the year pickers: every year that has targets, plus the
 * current and next year. defaultYear is the current year (it carries over
 * earlier targets when it has none), unless every target is in a later year.
 */
export async function getTargetYears(): Promise<{ years: string[]; defaultYear: string }> {
  const withTargets = await yearsWithTargets()
  const current = currentTargetYear()
  const defaultYear = withTargets.length === 0 || withTargets.some(y => y <= current) ? current : withTargets[0]
  const years = new Set([...withTargets, current, String(Number(current) + 1)])
  return { years: [...years].sort((a, b) => b.localeCompare(a)), defaultYear }
}

async function computeTargets(
  academic_year: string,
  opts: { includeNoTarget?: boolean; empId?: string }
): Promise<{ rows: FacultyTargetWithAchievement[]; diagnostics: TargetDiagnostics; sourceYear: string | null }> {
  const admin = createAdminClient()
  const year = parseInt(academic_year, 10)
  // Targets come from this year, or are carried over from the latest earlier year
  const sourceYear = await targetSourceYear(academic_year)
  const legacyAcYear = `${year - 1}-${year}` // e.g. '2025-2026'
  const { empId } = opts
  const diagnostics: TargetDiagnostics = { unmatched: { patents: 0, consultancy: 0, funding: 0 }, errors: [] }

  // A failing source is logged and counted as empty so the rest still loads.
  const load = <T = any>(label: string, p: Promise<T[]>): Promise<T[]> =>
    p.catch((err: any) => {
      console.error(`[facultyTargetStats] ${label} error:`, err?.message ?? err)
      diagnostics.errors.push(`${label}: ${err?.message ?? 'failed to load'}`)
      return [] as T[]
    })

  // All faculty are needed even for one emp_id, to detect shared names.
  const allFaculty = await fetchAllRows<any>(admin, 'master_faculty', 'emp_id, name, dept, user_id, designation, type')
  const self = empId ? allFaculty.find(f => f.emp_id === empId) : null
  if (empId && !self) return { rows: [], diagnostics, sourceYear }

  const approvedInYear = (row: any) => String(row.reviewed_at ?? row.created_at ?? '').startsWith(String(year))

  const [targets, legacyPubs, subs, patents, legacyConsultancy, legacySeed, liveConsultancy, liveSeed, liveGrants] = await Promise.all([
    sourceYear === null ? Promise.resolve([] as any[]) : fetchAllRows<any>(admin, 'faculty_publication_targets', '*', q => {
      q = q.eq('academic_year', sourceYear)
      return empId ? q.eq('emp_id', empId) : q
    }),
    load('legacy_publications', fetchAllRows(admin, 'legacy_publications', 'emp_id, document_type_report, doi, title', q => {
      q = q.eq('year', year).not('emp_id', 'is', null)
      return empId ? q.eq('emp_id', empId) : q
    })),
    empId && !self?.user_id
      ? Promise.resolve([] as any[])
      : load('submissions', fetchAllRows(admin, 'submissions', 'submitted_by, doc_type_report, doi, title', q => {
          q = q.eq('status', 'approved').eq('year', year)
          return empId ? q.eq('submitted_by', self!.user_id) : q
        })),
    load('legacy_patents', fetchAllRows(admin, 'legacy_patents', 'emp_id, faculty_name, inventors, patent_type', q =>
      q.in('academic_year', [String(year), legacyAcYear]))),
    load('legacy_consultancy', fetchAllRows(admin, 'legacy_consultancy', 'faculty_name, amount', q => q.eq('academic_year', legacyAcYear))),
    load('legacy_seed_fund_grants', fetchAllRows(admin, 'legacy_seed_fund_grants', 'faculty_name, amount_sanctioned', q => q.eq('academic_year', legacyAcYear))),
    load('consultancy_applications', fetchAllRows(admin, 'consultancy_applications', 'applicant_id, consultancy_fee, reviewed_at, created_at', q => q.eq('status', 'approved'))),
    load('seed_fund_applications', fetchAllRows(admin, 'seed_fund_applications', 'applicant_id, amount_requested, reviewed_at, created_at', q => q.eq('status', 'approved'))),
    load('project_grant_applications', fetchAllRows(admin, 'project_grant_applications', 'applicant_id, total_proposed_budget, reviewed_at, created_at', q => q.eq('status', 'approved'))),
  ])

  // ── Who is in the result set ──────────────────────────────────────────────
  const targetByEmp = new Map<string, any>(targets.map(t => [t.emp_id, t]))
  const facultyByEmp = new Map<string, any>(allFaculty.map(f => [f.emp_id, f]))
  const outputEmpIds = empId
    ? (opts.includeNoTarget || targetByEmp.has(empId) ? [empId] : [])
    : opts.includeNoTarget
      ? allFaculty.map(f => f.emp_id)
      : targets.map(t => t.emp_id).filter(id => facultyByEmp.has(id))

  const achievements = new Map<string, FacultyAchievement>(outputEmpIds.map(id => [id, emptyAchievement()]))

  // ── Lookups ───────────────────────────────────────────────────────────────
  const empByUser = new Map<string, string>()
  const empByName = new Map<string, string | null>() // null = shared by several faculty
  for (const f of allFaculty) {
    if (f.user_id) empByUser.set(f.user_id, f.emp_id)
    const key = normalizePersonName(f.name)
    if (!key) continue
    empByName.set(key, empByName.has(key) && empByName.get(key) !== f.emp_id ? null : f.emp_id)
  }
  const empForName = (name: string | null | undefined) => empByName.get(normalizePersonName(name)) ?? null
  /** First name in a multi-person field that resolves to one faculty member */
  const empForFirstName = (field: string | null | undefined) => {
    for (const n of splitNames(field)) {
      const emp = empForName(n)
      if (emp) return emp
    }
    return null
  }
  const add = (emp: string | null, key: AchievedKey, amount = 1) => {
    const a = emp ? achievements.get(emp) : undefined
    if (a) a[key] += amount
  }

  // ── Publications (legacy + approved submissions, deduped per faculty) ─────
  const seenPubs = new Map<string, Set<string>>()
  const countPublication = (emp: string | null, docType: string | null, doi: string | null, title: string | null) => {
    const cat = publicationCategory(docType)
    if (!emp || !cat || !achievements.has(emp)) return false
    const key = publicationKey(doi, title)
    if (key) {
      const seen = seenPubs.get(emp) ?? new Set<string>()
      seenPubs.set(emp, seen)
      if (seen.has(key)) return false
      seen.add(key)
    }
    add(emp, `${cat}_achieved` as AchievedKey)
    return true
  }
  for (const p of legacyPubs) {
    if (countPublication(p.emp_id, p.document_type_report, p.doi, p.title)) achievements.get(p.emp_id)!.legacy_matched++
  }
  for (const s of subs) countPublication(empByUser.get(s.submitted_by) ?? null, s.doc_type_report, s.doi, s.title)

  // ── Patents / copyright ───────────────────────────────────────────────────
  for (const pat of patents) {
    const key = `${patentCategory(pat.patent_type)}_achieved` as AchievedKey
    if (pat.emp_id && facultyByEmp.has(pat.emp_id)) { add(pat.emp_id, key); continue }
    const byName = empForName(pat.faculty_name)
    if (byName) { add(byName, key); continue }
    const inventors = new Set(String(pat.inventors ?? '').split('\n').map(empForName).filter(Boolean) as string[])
    if (inventors.size === 0) { diagnostics.unmatched.patents++; continue }
    for (const emp of inventors) add(emp, key)
  }

  // ── Consultancy & funding ─────────────────────────────────────────────────
  for (const r of legacyConsultancy) {
    const emp = empForFirstName(r.faculty_name)
    if (emp) add(emp, 'consultancy_achieved', Number(r.amount) || 0)
    else diagnostics.unmatched.consultancy++
  }
  for (const r of legacySeed) {
    const emp = empForFirstName(r.faculty_name)
    if (emp) add(emp, 'funding_achieved', Number(r.amount_sanctioned) || 0)
    else diagnostics.unmatched.funding++
  }
  for (const r of liveConsultancy) {
    if (approvedInYear(r)) add(empByUser.get(r.applicant_id) ?? null, 'consultancy_achieved', Number(r.consultancy_fee) || 0)
  }
  for (const r of liveSeed) {
    if (approvedInYear(r)) add(empByUser.get(r.applicant_id) ?? null, 'funding_achieved', Number(r.amount_requested) || 0)
  }
  for (const r of liveGrants) {
    if (approvedInYear(r)) add(empByUser.get(r.applicant_id) ?? null, 'funding_achieved', Number(r.total_proposed_budget) || 0)
  }

  // ── Assemble ──────────────────────────────────────────────────────────────
  const rows: FacultyTargetWithAchievement[] = outputEmpIds.map(id => {
    const mf = facultyByEmp.get(id)
    const t = targetByEmp.get(id)
    const a = achievements.get(id)!
    a.total_achieved = a.sci_achieved + a.scopus_journal_achieved + a.scopus_conference_achieved

    const values = {} as Record<TargetKey, number>
    let targetsSet = 0
    let targetsMet = 0
    for (const f of TARGET_FIELDS) {
      const v = Number(t?.[f.key] ?? 0) || 0
      values[f.key] = v
      if (v > 0) {
        targetsSet++
        if (a[f.achieved] >= v) targetsMet++
      }
    }
    const total = PUBLICATION_KEYS.reduce((sum, k) => sum + values[k], 0)

    return {
      emp_id: id,
      name: mf.name,
      dept: mf.dept,
      academic_year,
      ...values,
      total_target: total,
      designation: t?.designation ?? mf.designation ?? null,
      faculty_type: t?.faculty_type ?? mf.type ?? null,
      has_target: !!t,
      user_id: mf.user_id ?? null,
      achievement: a,
      met_target: total > 0 && a.total_achieved >= total,
      targets_set: targetsSet,
      targets_met: targetsMet,
    }
  })

  rows.sort((a, b) => (a.dept ?? '').localeCompare(b.dept ?? '') || (a.name ?? '').localeCompare(b.name ?? ''))
  return { rows, diagnostics, sourceYear }
}

/**
 * Targets with live achievement for one year.
 *   includeNoTarget: also return faculty without a target row (all targets 0)
 *   empId:           only this faculty member
 */
export async function getFacultyTargetsWithAchievement(
  academic_year: string,
  opts: { includeNoTarget?: boolean; empId?: string } = {}
): Promise<FacultyTargetWithAchievement[]> {
  return (await computeTargets(academic_year, opts)).rows
}

export type Band = 'Poor' | 'Unsatisfied' | 'Average' | 'Satisfied' | 'Good'

export function bandFor(pct: number): Band {
  if (pct <= 20) return 'Poor'
  if (pct <= 40) return 'Unsatisfied'
  if (pct <= 60) return 'Average'
  if (pct <= 80) return 'Satisfied'
  return 'Good'
}

/**
 * Everything the admin targets page shows for one year: every active faculty
 * member (inactive "Other ..." departments excluded), department summary with
 * the 5-band classification, and the overall completion summary.
 */
export async function getTargetReport(academic_year: string) {
  const { rows, diagnostics, sourceYear } = await computeTargets(academic_year, { includeNoTarget: true })
  const data = rows.filter(d => !(d.dept ?? '').startsWith('Other '))

  const deptMap = new Map<string, { total: number; with_target: number; met: number; total_target: number; total_achieved: number }>()
  for (const f of data) {
    const d = deptMap.get(f.dept) ?? { total: 0, with_target: 0, met: 0, total_target: 0, total_achieved: 0 }
    d.total++
    if (f.total_target > 0) {
      d.with_target++
      d.total_target += f.total_target
      d.total_achieved += f.achievement.total_achieved
    }
    if (f.met_target) d.met++
    deptMap.set(f.dept, d)
  }

  const dept_summary = [...deptMap.entries()]
    .map(([dept, s]) => {
      const pct_achieved = s.total_target > 0 ? Math.round((s.total_achieved / s.total_target) * 100) : 0
      const pct_met = s.with_target > 0 ? Math.round((s.met / s.with_target) * 100) : 0
      return { dept, ...s, pct_met, pct_achieved, band: bandFor(pct_achieved) }
    })
    .sort((a, b) => b.pct_achieved - a.pct_achieved)

  const withTarget = data.filter(f => f.total_target > 0)
  const met = withTarget.filter(f => f.met_target).length

  return {
    academic_year,
    /** Year the targets were carried over from, when this year has none of its own */
    carried_from: sourceYear && sourceYear !== academic_year ? sourceYear : null,
    data,
    dept_summary,
    departments: [...new Set(data.map(r => r.dept).filter(Boolean))].sort(),
    summary: {
      percent_met: withTarget.length > 0 ? Math.round((met / withTarget.length) * 100) : 0,
      count_met: met,
      total_with_target: withTarget.length,
      count_no_target: data.length - withTarget.length,
    },
    diagnostics,
  }
}

/** Overview card numbers; same population as the admin targets page. */
export async function getTargetCompletionSummary(academic_year: string) {
  return (await getTargetReport(academic_year)).summary
}
