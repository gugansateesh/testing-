import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { verifyToken, extractToken, requireAdmin } from '@/lib/verifyAuth'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { normalizePersonName, splitNames } from '@/lib/facultyTargetStats'

export const dynamic = 'force-dynamic'

/**
 * GET /api/profile/history?emp_id=...
 *
 * Research history of one faculty member. Live records (portal applications)
 * are matched by the faculty member's user id. Legacy records (Excel imports)
 * have no emp_id or user id, so they are matched by name, like the Research
 * Targets achievement (facultyTargetStats): titles, spacing and punctuation are
 * ignored, and a name shared by two faculty members is not matched.
 *
 * Each history list holds rows of one shape, with `_source` 'live' or 'legacy':
 *   incentives:     { id, title, category, amount, status, date }
 *   seed_funds:     { id, title, year, amount, status, date }
 *   consultancy:    { id, title, client, year, amount, status, date }
 *   project_grants: { id, title, funding_agency, amount, status, date }
 * Incentive rows from the portal also keep `submissions`, used by the profile
 * page to show the status of an incentive already applied for.
 */
export async function GET(request: Request) {
  const token = extractToken(request)
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const auth = await verifyToken(token)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = new URL(request.url)
  const empId = searchParams.get('emp_id')

  if (!empId) return NextResponse.json({ error: 'emp_id required' }, { status: 400 })

  const admin = createAdminClient()

  const [{ data: ownFaculty }, { data: owner }] = await Promise.all([
    // Caller's own emp_id — used to ensure staff can only read their own history
    admin.from('master_faculty').select('emp_id').eq('user_id', auth.id).maybeSingle(),
    admin.from('master_faculty').select('emp_id, name, user_id').eq('emp_id', empId).maybeSingle(),
  ])
  // Staff may only view their own history; admins may view anyone's
  if (ownFaculty?.emp_id !== empId && !(await requireAdmin(auth))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!owner) return NextResponse.json({ error: 'Faculty not found' }, { status: 404 })

  // Live records belong to the faculty member's account, not the caller's
  const userId: string | null = owner.user_id ?? null
  const byUser = <T,>(query: PromiseLike<{ data: T[] | null }>) =>
    userId ? Promise.resolve(query).then(r => r.data ?? []) : Promise.resolve([] as T[])

  // Legacy rows: the tables are small (a few thousand rows), and a name can be
  // spelled with different spacing ("Dhana Sekaran" / "Dhanasekaran"), so read
  // them whole and compare normalized names below
  const nameKey = normalizePersonName(owner.name)
  const byName = (table: string, columns: string) =>
    nameKey
      ? fetchAllRows<any>(admin, table, columns).catch((err: any) => {
          console.error(`[profile/history] ${table} error:`, err?.message ?? err)
          return [] as any[]
        })
      : Promise.resolve([] as any[])
  const lists = (field: string | null | undefined) => splitNames(field).some(n => normalizePersonName(n) === nameKey)

  // Every section is independent — fetch them all concurrently
  const [
    { data: publications },
    livePublications,
    { data: patents },
    liveIncentives,
    { data: cutoffSetting },
    liveSeedFunds,
    liveConsultancy,
    liveGrants,
    namesakes,
    legacyIncentives,
    legacySeedFunds,
    legacyConsultancy,
  ] = await Promise.all([
    // Fetch Publications (from legacy_publications by emp_id)
    admin
      .from('legacy_publications')
      .select('id, title, source_title, year, document_type_report, doi, department, authors, link, is_duplicate')
      .eq('emp_id', empId)
      .order('year', { ascending: false })
      .limit(100),
    // Fetch live approved submissions too
    byUser<any>(admin
      .from('submissions')
      .select('id, title, source_title, year, doc_type_report, doi, department')
      .eq('submitted_by', userId)
      .eq('status', 'approved')
      .order('year', { ascending: false })),
    // Fetch Patents (from legacy_patents by emp_id — will be empty until patents are mapped)
    admin
      .from('legacy_patents')
      .select('id, title, inventors, status, filed_date, publication_or_grant_number, department')
      .eq('emp_id', empId)
      .order('filed_date', { ascending: false })
      .limit(100),
    // Fetch Incentive Applications (by user id)
    byUser<any>(admin
      .from('incentive_applications')
      .select('id, category, status, calculated_amount, created_at, submissions(id, title, doi)')
      .eq('applicant_id', userId)
      .order('created_at', { ascending: false })
      .limit(500)),
    // Also fetch the cutoff year setting
    admin.from('app_settings').select('value').eq('key', 'incentive_eligible_from_year').single(),
    // Fetch Seed Fund Applications (by user id)
    byUser<any>(admin
      .from('seed_fund_applications')
      .select('id, title, amount_requested, status, created_at')
      .eq('applicant_id', userId)
      .order('created_at', { ascending: false })
      .limit(50)),
    // Fetch Consultancy Applications (by user id)
    byUser<any>(admin
      .from('consultancy_applications')
      .select('id, project_title, client_name, consultancy_fee, status, created_at')
      .eq('applicant_id', userId)
      .order('created_at', { ascending: false })
      .limit(50)),
    // Fetch Project Grant Applications (by user id)
    byUser<any>(admin
      .from('project_grant_applications')
      .select('id, research_project_title, funding_agency, total_proposed_budget, status, created_at')
      .eq('applicant_id', userId)
      .order('created_at', { ascending: false })
      .limit(50)),
    // Other faculty with the same name — legacy rows are then not matched
    byName('master_faculty', 'emp_id, name'),
    byName('legacy_incentives', 'id, incentive_year, paper_title, publication_type, received_amount, amount_credited_date, faculty_name'),
    byName('legacy_seed_fund_grants', 'id, academic_year, project_title, amount_sanctioned, faculty_name'),
    byName('legacy_consultancy', 'id, academic_year, project_date, project_title, funding_agency, amount, faculty_name'),
  ])

  const cutoff = cutoffSetting?.value ? Number(cutoffSetting.value) : undefined

  const legacyMapped = (publications || []).map(p => ({ ...p, _source: 'legacy' }))

  const liveMapped = livePublications
    .filter(livePub => {
      // Don't show live publication if it's already in legacy publications (prevents duplication)
      return !legacyMapped.some(legPub =>
        (livePub.doi && legPub.doi === livePub.doi) ||
        (livePub.title && legPub.title === livePub.title)
      )
    })
    .map(p => ({
      ...p,
      document_type_report: p.doc_type_report,
      _source: 'live'
    }))

  const allPublications = [...legacyMapped, ...liveMapped].sort((a, b) => (b.year || 0) - (a.year || 0))

  // ── Legacy rows, by name ──────────────────────────────────────────────────
  const nameShared = namesakes.some(f => f.emp_id !== empId && normalizePersonName(f.name) === nameKey)
  const own = (rows: any[]) => (nameShared ? [] : rows.filter(r => lists(r.faculty_name)))
  /** Sort key: the record's date, else the end of its academic year ('2025-2026' -> '2026') */
  const byDateDesc = (a: any, b: any) => String(b.date ?? b.year ?? '').localeCompare(String(a.date ?? a.year ?? ''))
  const endYear = (academicYear: string | null) => String(academicYear ?? '').split('-').pop() || null

  const incentives = [
    ...liveIncentives.map(r => ({
      ...r, title: r.submissions?.title ?? null, amount: r.calculated_amount, date: r.created_at, _source: 'live',
    })),
    ...own(legacyIncentives).map(r => ({
      id: r.id, title: r.paper_title, category: r.publication_type, amount: r.received_amount,
      status: 'credited', date: r.amount_credited_date ?? r.incentive_year, _source: 'legacy',
    })),
  ].sort(byDateDesc)

  const seedFunds = [
    ...liveSeedFunds.map(r => ({
      id: r.id, title: r.title, year: null, amount: r.amount_requested, status: r.status, date: r.created_at, _source: 'live',
    })),
    ...own(legacySeedFunds).map(r => ({
      id: r.id, title: r.project_title, year: r.academic_year, amount: r.amount_sanctioned,
      status: 'sanctioned', date: endYear(r.academic_year), _source: 'legacy',
    })),
  ].sort(byDateDesc)

  const consultancy = [
    ...liveConsultancy.map(r => ({
      id: r.id, title: r.project_title, client: r.client_name, year: null, amount: r.consultancy_fee,
      status: r.status, date: r.created_at, _source: 'live',
    })),
    // In the legacy sheet the client is the funding_agency column
    ...own(legacyConsultancy).map(r => ({
      id: r.id, title: r.project_title, client: r.funding_agency, year: r.academic_year, amount: r.amount,
      status: 'completed', date: r.project_date ?? endYear(r.academic_year), _source: 'legacy',
    })),
  ].sort(byDateDesc)

  // research_grants (legacy) has no faculty name filled, so only portal applications are listed
  const projectGrants = liveGrants.map(r => ({
    id: r.id, title: r.research_project_title, funding_agency: r.funding_agency, amount: r.total_proposed_budget,
    status: r.status, date: r.created_at, _source: 'live',
  }))

  return NextResponse.json({
    publications: allPublications,
    patents: patents || [],
    incentives,
    seed_funds: seedFunds,
    consultancy,
    project_grants: projectGrants,
    cutoff_year: cutoff,
  })
}
