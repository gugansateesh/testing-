/**
 * facultyTargetFields.ts
 *
 * The list of faculty targets, shared by the admin page, the staff profile,
 * the API routes and the Excel import/export. Client-safe (no server imports).
 *
 * To add a target: add a column to faculty_publication_targets, add an entry
 * here, and compute its achievement in facultyTargetStats.ts.
 */

export type TargetKey =
  | 'sci_target'
  | 'scopus_journal_target'
  | 'scopus_conference_target'
  | 'student_publication_target'
  | 'utility_patent_target'
  | 'design_patent_target'
  | 'copyright_target'
  | 'funding_target'
  | 'consultancy_target'

export type AchievedKey =
  | 'sci_achieved'
  | 'scopus_journal_achieved'
  | 'scopus_conference_achieved'
  | 'student_publication_achieved'
  | 'utility_patent_achieved'
  | 'design_patent_achieved'
  | 'copyright_achieved'
  | 'funding_achieved'
  | 'consultancy_achieved'

export interface TargetField {
  key: TargetKey
  achieved: AchievedKey
  /** Column label used on screen and in the exported Excel template */
  label: string
  short: string
  /** Amount in rupees rather than a count */
  money: boolean
  /** Counts towards the publication total (SCI + Journal + Conference) */
  publication: boolean
}

export const TARGET_FIELDS: TargetField[] = [
  { key: 'sci_target', achieved: 'sci_achieved', label: 'SCI', short: 'SCI', money: false, publication: true },
  { key: 'scopus_journal_target', achieved: 'scopus_journal_achieved', label: 'Scopus/WoS Journals', short: 'Journal', money: false, publication: true },
  { key: 'scopus_conference_target', achieved: 'scopus_conference_achieved', label: 'Scopus/WoS Conference/Book Chapter/Others', short: 'Conference', money: false, publication: true },
  { key: 'student_publication_target', achieved: 'student_publication_achieved', label: 'Student Publication', short: 'Student Pub', money: false, publication: false },
  { key: 'utility_patent_target', achieved: 'utility_patent_achieved', label: 'Utility Patent', short: 'Utility Patent', money: false, publication: false },
  { key: 'design_patent_target', achieved: 'design_patent_achieved', label: 'Design Patent', short: 'Design Patent', money: false, publication: false },
  { key: 'copyright_target', achieved: 'copyright_achieved', label: 'Copyright', short: 'Copyright', money: false, publication: false },
  { key: 'funding_target', achieved: 'funding_achieved', label: 'Funding (Rs)', short: 'Funding ₹', money: true, publication: false },
  { key: 'consultancy_target', achieved: 'consultancy_achieved', label: 'Consultancy (Rs)', short: 'Consultancy ₹', money: true, publication: false },
]

export const TARGET_KEYS = TARGET_FIELDS.map(f => f.key)

/** Targets are stored per calendar year as text, e.g. '2026'. */
export function isValidTargetYear(year: string | null | undefined): year is string {
  return !!year && /^\d{4}$/.test(year)
}

export function formatTargetValue(value: number, money: boolean): string {
  return money ? `₹${(value || 0).toLocaleString('en-IN')}` : String(value || 0)
}
