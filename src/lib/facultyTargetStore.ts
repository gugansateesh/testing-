/**
 * facultyTargetStore.ts
 *
 * Writes to faculty_publication_targets, shared by the admin edit (PUT) route
 * and the Excel import. Every upsert sends all nine target columns, because a
 * PostgREST upsert resets columns missing from a row to their default (0).
 */

import { createAdminClient } from '@/lib/supabase'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { TARGET_FIELDS, type TargetKey } from '@/lib/facultyTargetFields'
import { targetSourceYear } from '@/lib/facultyTargetStats'

export interface TargetUpdate {
  emp_id: string
  /** Targets to set; a missing key keeps the stored value (or 0, see fillMissing) */
  values: Partial<Record<TargetKey, number>>
  designation?: string | null
  faculty_type?: string | null
}

const BATCH = 200

/**
 * A year without target rows shows the targets carried over from the latest
 * earlier year. Before the first change to such a year, copy those rows into
 * it, so the change applies on top of them instead of replacing them.
 * Returns the number of rows copied (0 when the year already has rows).
 */
export async function materializeTargetYear(academic_year: string, setBy: string): Promise<number> {
  const source = await targetSourceYear(academic_year)
  if (!source || source === academic_year) return 0
  const admin = createAdminClient()
  const rows = await fetchAllRows<any>(admin, 'faculty_publication_targets', '*', q => q.eq('academic_year', source))
  const now = new Date().toISOString()
  const copies = rows.map(r => {
    const rec: Record<string, any> = { emp_id: r.emp_id, academic_year, set_by: setBy, updated_at: now, designation: r.designation ?? null, faculty_type: r.faculty_type ?? null }
    for (const f of TARGET_FIELDS) rec[f.key] = Number(r[f.key]) || 0
    return rec
  })
  for (let i = 0; i < copies.length; i += BATCH) {
    const { error } = await admin
      .from('faculty_publication_targets')
      .upsert(copies.slice(i, i + BATCH), { onConflict: 'emp_id,academic_year', ignoreDuplicates: true })
    if (error) throw new Error(`Copying ${source} targets to ${academic_year} failed: ${error.message}`)
  }
  return copies.length
}

/**
 * Create or update target rows for one year.
 *   fillMissing 'existing': targets not in `values` keep their stored value
 *   fillMissing 'zero':     targets not in `values` become 0
 */
export async function upsertTargets(
  academic_year: string,
  updates: TargetUpdate[],
  opts: { setBy: string; fillMissing: 'existing' | 'zero' }
): Promise<{ created: number; updated: number }> {
  if (updates.length === 0) return { created: 0, updated: 0 }
  await materializeTargetYear(academic_year, opts.setBy)
  const admin = createAdminClient()
  const existingRows = await fetchAllRows<any>(admin, 'faculty_publication_targets', '*', q => q.eq('academic_year', academic_year))
  const existing = new Map(existingRows.map(r => [r.emp_id, r]))
  const now = new Date().toISOString()

  let created = 0
  const records = updates.map(u => {
    const old = existing.get(u.emp_id)
    if (!old) created++
    const rec: Record<string, any> = { emp_id: u.emp_id, academic_year, set_by: opts.setBy, updated_at: now }
    for (const f of TARGET_FIELDS) {
      const given = u.values[f.key]
      rec[f.key] = given !== undefined ? given : opts.fillMissing === 'existing' && old ? Number(old[f.key]) || 0 : 0
    }
    rec.designation = u.designation !== undefined ? u.designation : old?.designation ?? null
    rec.faculty_type = u.faculty_type !== undefined ? u.faculty_type : old?.faculty_type ?? null
    return rec
  })

  for (let i = 0; i < records.length; i += BATCH) {
    const { error } = await admin
      .from('faculty_publication_targets')
      .upsert(records.slice(i, i + BATCH), { onConflict: 'emp_id,academic_year' })
    if (error) throw new Error(`Saving targets failed: ${error.message}`)
  }
  return { created, updated: records.length - created }
}

/** Delete every target row of the year whose emp_id is not in keepEmpIds. */
export async function removeTargetsExcept(academic_year: string, keepEmpIds: string[]): Promise<number> {
  const admin = createAdminClient()
  let q = admin.from('faculty_publication_targets').delete({ count: 'exact' }).eq('academic_year', academic_year)
  if (keepEmpIds.length > 0) {
    q = q.not('emp_id', 'in', `(${keepEmpIds.map(id => `"${id.replace(/"/g, '')}"`).join(',')})`)
  }
  const { error, count } = await q
  if (error) throw new Error(`Removing old targets failed: ${error.message}`)
  return count ?? 0
}

/** Delete one faculty member's targets for the year. */
export async function removeTarget(academic_year: string, emp_id: string): Promise<number> {
  const admin = createAdminClient()
  const { error, count } = await admin
    .from('faculty_publication_targets')
    .delete({ count: 'exact' })
    .eq('academic_year', academic_year)
    .eq('emp_id', emp_id)
  if (error) throw new Error(`Removing targets failed: ${error.message}`)
  return count ?? 0
}
