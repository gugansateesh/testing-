import { NextResponse } from 'next/server'
import { verifyToken, extractToken, requireAdmin, type AuthResult } from '@/lib/verifyAuth'
import { getTargetReport, getTargetYears } from '@/lib/facultyTargetStats'
import { upsertTargets, removeTarget, materializeTargetYear, type TargetUpdate } from '@/lib/facultyTargetStore'
import { TARGET_FIELDS, isValidTargetYear } from '@/lib/facultyTargetFields'

export const dynamic = 'force-dynamic'
export const revalidate = 0

async function authorize(request: Request): Promise<AuthResult | NextResponse> {
  const token = extractToken(request)
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const auth = await verifyToken(token)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!(await requireAdmin(auth))) return NextResponse.json({ error: 'Forbidden: admin only' }, { status: 403 })
  return auth
}

/**
 * GET ?academic_year=2026 (optional; defaults to the current year, or the
 * latest year with targets). Returns every active faculty member with targets
 * and live achievement, the department summary, and the years to offer.
 */
export async function GET(request: Request) {
  const auth = await authorize(request)
  if (auth instanceof NextResponse) return auth

  try {
    const { years, defaultYear } = await getTargetYears()
    const requested = new URL(request.url).searchParams.get('academic_year')
    const academic_year = isValidTargetYear(requested) ? requested : defaultYear
    if (!years.includes(academic_year)) years.push(academic_year)
    years.sort((a, b) => b.localeCompare(a))

    const report = await getTargetReport(academic_year)
    return NextResponse.json({ ...report, years, default_year: defaultYear })
  } catch (err: any) {
    console.error('[publication-targets GET] Error:', err.message)
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}

/**
 * PUT { academic_year, updates: [{ emp_id, sci_target?, ..., designation?, faculty_type? }] }
 * (or a single update object in place of `updates`). Targets left out of an
 * update keep their stored value.
 */
export async function PUT(request: Request) {
  const auth = await authorize(request)
  if (auth instanceof NextResponse) return auth

  try {
    const body = await request.json()
    const academic_year = String(body.academic_year ?? '')
    if (!isValidTargetYear(academic_year)) {
      return NextResponse.json({ error: 'academic_year must be a year such as 2026' }, { status: 400 })
    }

    const raw: any[] = Array.isArray(body.updates) ? body.updates : [body]
    const updates: TargetUpdate[] = []
    for (const u of raw) {
      const emp_id = String(u?.emp_id ?? '').trim()
      if (!emp_id) return NextResponse.json({ error: 'Every update needs an emp_id' }, { status: 400 })
      // Older clients sent scopus_target / conference_target
      const source = { scopus_journal_target: u.scopus_target, scopus_conference_target: u.conference_target, ...u }
      const values: TargetUpdate['values'] = {}
      for (const f of TARGET_FIELDS) {
        const v = source[f.key]
        if (v === undefined || v === null || v === '') continue
        const n = Number(v)
        if (!Number.isFinite(n) || n < 0) {
          return NextResponse.json({ error: `${f.label} for ${emp_id} must be a number of 0 or more` }, { status: 400 })
        }
        values[f.key] = Math.round(n)
      }
      const update: TargetUpdate = { emp_id, values }
      if (u.designation !== undefined) update.designation = String(u.designation ?? '').trim() || null
      if (u.faculty_type !== undefined) update.faculty_type = String(u.faculty_type ?? '').trim() || null
      updates.push(update)
    }

    const result = await upsertTargets(academic_year, updates, { setBy: auth.id, fillMissing: 'existing' })
    return NextResponse.json({ success: true, count: updates.length, ...result })
  } catch (err: any) {
    console.error('[publication-targets PUT] Error:', err.message)
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}

/** DELETE ?academic_year=2026&emp_id=X — remove that faculty member's targets for the year. */
export async function DELETE(request: Request) {
  const auth = await authorize(request)
  if (auth instanceof NextResponse) return auth

  const { searchParams } = new URL(request.url)
  const academic_year = searchParams.get('academic_year')
  const emp_id = searchParams.get('emp_id')?.trim()
  if (!isValidTargetYear(academic_year) || !emp_id) {
    return NextResponse.json({ error: 'academic_year and emp_id are required' }, { status: 400 })
  }

  try {
    // A carried-over year first gets its own copy, so only this faculty member is removed
    await materializeTargetYear(academic_year, auth.id)
    const removed = await removeTarget(academic_year, emp_id)
    return NextResponse.json({ success: true, removed })
  } catch (err: any) {
    console.error('[publication-targets DELETE] Error:', err.message)
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
