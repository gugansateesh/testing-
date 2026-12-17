import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { verifyToken, extractToken } from '@/lib/verifyAuth'
import { getFacultyTargetsWithAchievement, currentTargetYear } from '@/lib/facultyTargetStats'
import { isValidTargetYear } from '@/lib/facultyTargetFields'

export const dynamic = 'force-dynamic'
export const revalidate = 0

/**
 * GET /api/profile/publication-target
 *   ?academic_year=2026   (optional)
 *
 * Staff-facing endpoint — requires the signed-in user's bearer token.
 * Returns the caller's own targets + live achievement. The server ALWAYS
 * resolves emp_id from the token's user id — the client never supplies an
 * emp_id, so one faculty member cannot read another's targets.
 *
 * Without academic_year: the current year (its own targets, or the ones carried
 * over from the latest earlier year), else the faculty's latest earlier year
 * with targets.
 *
 * Returns:
 *   { target: FacultyTargetWithAchievement | null, achievement | null,
 *     no_target: boolean, met_target?: boolean, years: string[] }
 */
export async function GET(request: Request) {
  const token = extractToken(request)
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const auth = await verifyToken(token)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const admin = createAdminClient()
    const { data: mfRow, error: mfError } = await admin
      .from('master_faculty')
      .select('emp_id, name, dept')
      .eq('user_id', auth.id)
      .maybeSingle()
    if (mfError) throw new Error(mfError.message)
    if (!mfRow) {
      // User exists in auth but has no master_faculty record yet (signup not complete)
      return NextResponse.json({ target: null, achievement: null, no_target: true, reason: 'no_faculty_record', years: [] })
    }

    const { data: yearRows, error: yearsError } = await admin
      .from('faculty_publication_targets')
      .select('academic_year')
      .eq('emp_id', mfRow.emp_id)
    if (yearsError) throw new Error(yearsError.message)
    const years = [...new Set((yearRows ?? []).map(r => r.academic_year).filter(isValidTargetYear))].sort((a, b) => b.localeCompare(a))

    const requested = new URL(request.url).searchParams.get('academic_year')
    const current = currentTargetYear()
    let academic_year = isValidTargetYear(requested) ? requested : current
    let [row] = await getFacultyTargetsWithAchievement(academic_year, { empId: mfRow.emp_id })
    const fallback = years.find(y => y < current)
    if (!row && !isValidTargetYear(requested) && fallback) {
      academic_year = fallback
      ;[row] = await getFacultyTargetsWithAchievement(academic_year, { empId: mfRow.emp_id })
    }
    if (!row) {
      return NextResponse.json({
        target: null, achievement: null, no_target: true,
        emp_id: mfRow.emp_id, name: mfRow.name, dept: mfRow.dept, academic_year, years,
      })
    }

    const { achievement, ...target } = row
    return NextResponse.json({ target, achievement, no_target: false, met_target: row.met_target, years })
  } catch (err: any) {
    console.error('[profile/publication-target] Error:', err.message)
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
