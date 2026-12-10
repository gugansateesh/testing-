import { NextResponse } from 'next/server'
import { adminGuard } from '@/lib/verifyAuth'
import { getTargetCompletionSummary, getTargetYears } from '@/lib/facultyTargetStats'
import { isValidTargetYear } from '@/lib/facultyTargetFields'

export const dynamic = 'force-dynamic'
export const revalidate = 0

/** GET ?academic_year=2026 (optional; defaults like the targets page) */
export async function GET(request: Request) {
  const denied = await adminGuard(request)
  if (denied) return denied

  try {
    const requested = new URL(request.url).searchParams.get('academic_year')
    const academic_year = isValidTargetYear(requested) ? requested : (await getTargetYears()).defaultYear
    const summary = await getTargetCompletionSummary(academic_year)
    return NextResponse.json({ ...summary, academic_year })
  } catch (err: any) {
    console.error('[publication-targets/summary] Error:', err.message)
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
