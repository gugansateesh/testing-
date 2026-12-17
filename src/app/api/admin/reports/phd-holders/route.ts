import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { verifyToken, extractToken, adminGuard } from '@/lib/verifyAuth'
import staffDirectoryRaw from '@/data/staff_directory.json'
import { PHD_TYPE_OPTIONS, resolvePhdType } from '@/lib/phdHolderTypes'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

interface StaffContact {
  email: string | null
  phone: string | null
}

export async function GET(request: Request) {
  const denied = await adminGuard(request)
  if (denied) return denied

  const token = extractToken(request)
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const auth = await verifyToken(token)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const url = new URL(request.url)
    const dept = url.searchParams.get('dept')
    const year = url.searchParams.get('year') || '2026'
    const phdOnly = url.searchParams.get('phdOnly') === 'true'
    const typeFilter = url.searchParams.get('type') || ''

    const admin = createAdminClient()
    
    let query = admin
      .from('legacy_phd_holders')
      .select('*')
      .eq('academic_year', year)
      .order('s_no', { ascending: true })

    if (dept && dept !== 'all') {
      query = query.ilike('dept', dept.trim())
    }

    if (phdOnly) {
      query = query.eq('is_phd', true)
    }

    // Rows, contact details and the dropdown metadata are independent —
    // fetch them concurrently.
    const [{ data, error }, { data: facultyData }, { data: metaData }] = await Promise.all([
      query,
      // Fetch master_faculty to get email and phone, and designation/type for
      // rows uploaded before the roster stored them
      admin
        .from('master_faculty')
        .select('emp_id, name, email, phone, designation, type'),
      // Unique departments and academic years for the filters
      admin.from('legacy_phd_holders').select('dept, academic_year'),
    ])

    if (error) throw error

    const contactByEmpId = new Map<string, StaffContact>()
    const contactByName = new Map<string, StaffContact>()
    const masterByEmpId = new Map<string, { designation: string | null; type: string | null }>()

    // 1. Preload from staff directory json
    if (Array.isArray(staffDirectoryRaw)) {
      for (const s of staffDirectoryRaw as any[]) {
        if (s.emp_id) {
          contactByEmpId.set(s.emp_id.trim().toUpperCase(), {
            email: s.email || null,
            phone: s.phone || null,
          })
        }
        if (s.name) {
          contactByName.set(s.name.trim().toLowerCase(), {
            email: s.email || null,
            phone: s.phone || null,
          })
        }
      }
    }

    // 2. Overlay live DB master_faculty (primary source)
    if (facultyData) {
      for (const f of facultyData) {
        if (f.emp_id) {
          const cleanId = f.emp_id.trim().toUpperCase()
          masterByEmpId.set(cleanId, { designation: f.designation || null, type: f.type || null })
          const existing = contactByEmpId.get(cleanId)
          contactByEmpId.set(cleanId, {
            email: f.email || existing?.email || null,
            phone: f.phone || existing?.phone || null,
          })
        }
        if (f.name) {
          const cleanName = f.name.trim().toLowerCase()
          const existing = contactByName.get(cleanName)
          contactByName.set(cleanName, {
            email: f.email || existing?.email || null,
            phone: f.phone || existing?.phone || null,
          })
        }
      }
    }

    // 3. Attach email, phone, designation and type to each record
    const enrichedData = (data || []).map(item => {
      const empIdClean = (item.emp_id || '').trim().toUpperCase()
      const nameClean = (item.name || '').trim().toLowerCase()
      const contact = contactByEmpId.get(empIdClean) || contactByName.get(nameClean)
      const master = masterByEmpId.get(empIdClean)

      return {
        ...item,
        designation: item.designation || master?.designation || null,
        type: resolvePhdType(item, master?.type),
        email: contact?.email || null,
        phone: contact?.phone || null,
      }
    })

    // Type options: the standard list, then any other type in this roster (e.g. Synopsis Submitted)
    const types: string[] = [...PHD_TYPE_OPTIONS]
    for (const t of enrichedData.map(r => r.type).filter(Boolean).sort()) if (!types.includes(t)) types.push(t)

    const rows = typeFilter && typeFilter !== 'all' ? enrichedData.filter(r => r.type === typeFilter) : enrichedData

    // Unique departments for filters
    const departments = Array.from(new Set(metaData?.map(d => d.dept ? String(d.dept).trim() : '').filter(Boolean))).sort()

    // Unique academic years for the dropdown
    let years = Array.from(new Set(metaData?.map(d => d.academic_year).filter(Boolean))).sort((a, b) => String(b).localeCompare(String(a)))
    
    // Ensure the current year is in the list even if empty
    if (!years.includes(year)) {
      years.push(year)
      years.sort((a, b) => String(b).localeCompare(String(a)))
    }

    return NextResponse.json({ data: rows, departments, years, types })
  } catch (error: any) {
    console.error('Fetch error:', error)
    return NextResponse.json({ error: error.message || 'Fetch failed' }, { status: 500 })
  }
}
