'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import Link from 'next/link'
import {
  ArrowLeft, Target, Download, Upload, Search, CheckCircle, XCircle, Circle, AlertTriangle,
  Users, BarChart2, Loader2, Save, Pencil, X, FileSpreadsheet, Trash2
} from 'lucide-react'
import { useAdminAuth } from '@/context/AdminAuthContext'
import { supabase } from '@/lib/supabase'
import { TARGET_FIELDS, formatTargetValue, type TargetKey } from '@/lib/facultyTargetFields'

type BandLabel = 'Poor' | 'Unsatisfied' | 'Average' | 'Satisfied' | 'Good'
type Tab = 'all' | 'met' | 'not_met' | 'no_target' | 'zero_pubs' | 'one_pub' | 'poor_performers'
type UploadMode = 'merge' | 'replace'

const BAND_COLORS: Record<BandLabel, { bg: string; text: string; border: string; dot: string }> = {
  Poor:        { bg: 'bg-red-50 dark:bg-red-900/20',       text: 'text-red-700 dark:text-red-300',       border: 'border-red-200 dark:border-red-700',       dot: 'bg-red-500' },
  Unsatisfied: { bg: 'bg-orange-50 dark:bg-orange-900/20', text: 'text-orange-700 dark:text-orange-300', border: 'border-orange-200 dark:border-orange-700', dot: 'bg-orange-500' },
  Average:     { bg: 'bg-yellow-50 dark:bg-yellow-900/20', text: 'text-yellow-700 dark:text-yellow-300', border: 'border-yellow-200 dark:border-yellow-700', dot: 'bg-yellow-500' },
  Satisfied:   { bg: 'bg-blue-50 dark:bg-blue-900/20',     text: 'text-blue-700 dark:text-blue-300',     border: 'border-blue-200 dark:border-blue-700',     dot: 'bg-blue-500' },
  Good:        { bg: 'bg-green-50 dark:bg-green-900/20',   text: 'text-green-700 dark:text-green-300',   border: 'border-green-200 dark:border-green-700',   dot: 'bg-green-500' },
}

function getBand(pct: number): BandLabel {
  if (pct <= 20) return 'Poor'
  if (pct <= 40) return 'Unsatisfied'
  if (pct <= 60) return 'Average'
  if (pct <= 80) return 'Satisfied'
  return 'Good'
}

function PctBar({ pct }: { pct: number }) {
  const c = BAND_COLORS[getBand(pct)]
  return (
    <div className="flex items-center gap-2">
      <div className="w-24 h-2 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
        <div className={`h-full rounded-full transition-all duration-500 ${c.dot}`} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
      <span className={`text-xs font-bold ${c.text}`}>{pct}%</span>
    </div>
  )
}

function BandBadge({ band }: { band: BandLabel }) {
  const c = BAND_COLORS[band]
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold border ${c.bg} ${c.text} ${c.border}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${c.dot}`} />
      {band}
    </span>
  )
}

/** Fresh access token (the context token can be up to an hour old). */
async function freshToken(fallback: string | null): Promise<string | null> {
  try {
    const { data: { session } } = await supabase.auth.getSession()
    if (session?.access_token) return session.access_token
  } catch {}
  return fallback
}

export default function FacultyTargetsPage() {
  const { token, loading: authLoading } = useAdminAuth()

  const [data, setData] = useState<any[]>([])
  const [deptSummary, setDeptSummary] = useState<any[]>([])
  const [departments, setDepartments] = useState<string[]>([])
  const [summary, setSummary] = useState({ percent_met: 0, count_met: 0, total_with_target: 0, count_no_target: 0 })
  const [carriedFrom, setCarriedFrom] = useState<string | null>(null)
  const [diagnostics, setDiagnostics] = useState<{ unmatched: Record<string, number>; errors: string[] } | null>(null)
  const [years, setYears] = useState<string[]>([])
  const [academicYear, setAcademicYear] = useState<string | null>(null)

  const [activeDept, setActiveDept] = useState('all')
  const [activeTab, setActiveTab] = useState<Tab>('all')
  const [textSearch, setTextSearch] = useState('')
  const [mainView, setMainView] = useState<'staff' | 'dept'>('dept')
  const [visibleCount, setVisibleCount] = useState(50)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  // Edit mode: only rows the admin touched are kept here, as raw input strings
  const [editMode, setEditMode] = useState(false)
  const [edits, setEdits] = useState<Record<string, Partial<Record<TargetKey, string>>>>({})
  const [saving, setSaving] = useState(false)

  // Upload
  const [uploadOpen, setUploadOpen] = useState(false)
  const [uploadMode, setUploadMode] = useState<UploadMode>('merge')
  const [uploading, setUploading] = useState(false)
  const [uploadResult, setUploadResult] = useState<any>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const fetchData = useCallback(async (year: string | null) => {
    const tok = await freshToken(token)
    if (!tok) return
    setLoading(true)
    setLoadError(null)
    try {
      const qs = year ? `?academic_year=${year}` : ''
      const res = await fetch(`/api/admin/reports/publication-targets${qs}`, { headers: { Authorization: `Bearer ${tok}` } })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
      setData(json.data || [])
      setDeptSummary(json.dept_summary || [])
      setDepartments(json.departments || [])
      setSummary(json.summary)
      setDiagnostics(json.diagnostics || null)
      setCarriedFrom(json.carried_from || null)
      setYears(json.years || [])
      setAcademicYear(json.academic_year)
      setEdits({})
    } catch (err: any) {
      console.error('Faculty targets load failed:', err)
      setLoadError(err.message)
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    if (!token) return
    fetchData(academicYear)
    // academicYear changes are loaded by changeYear(); this runs once per token
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  const dirtyCount = Object.keys(edits).length

  const changeYear = (year: string) => {
    if (dirtyCount > 0 && !confirm(`Discard ${dirtyCount} unsaved change(s)?`)) return
    setAcademicYear(year)
    fetchData(year)
  }

  const filteredData = useMemo(() => {
    const q = textSearch.toLowerCase()
    const rows = data.filter(d => {
      if (activeDept !== 'all' && d.dept !== activeDept) return false
      if (q && !d.name.toLowerCase().includes(q) && !d.dept.toLowerCase().includes(q) && !d.emp_id.toLowerCase().includes(q)) return false
      if (activeTab === 'met') return d.met_target
      if (activeTab === 'not_met') return !d.met_target && d.total_target > 0
      if (activeTab === 'no_target') return d.targets_set === 0
      if (activeTab === 'zero_pubs') return d.achievement.total_achieved === 0
      if (activeTab === 'one_pub') return d.achievement.total_achieved === 1
      if (activeTab === 'poor_performers') return d.achievement.total_achieved <= 1
      return true
    })
    return activeTab === 'poor_performers'
      ? rows.sort((a, b) => a.achievement.total_achieved - b.achievement.total_achieved || b.total_target - a.total_target)
      : rows
  }, [data, activeDept, textSearch, activeTab])

  useEffect(() => { setVisibleCount(50) }, [activeDept, textSearch, activeTab, academicYear])

  // ── Downloads ─────────────────────────────────────────────────────────────
  const download = async (template: boolean) => {
    const tok = await freshToken(token)
    if (!tok || !academicYear) return
    try {
      const params = new URLSearchParams({ academic_year: academicYear, dept: activeDept, token: tok })
      if (template) params.set('template', '1')
      const res = await fetch(`/api/admin/reports/publication-targets/export?${params}`)
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`)
      const blob = await res.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const deptLabel = activeDept === 'all' ? '' : `_${activeDept.replace(/[^A-Za-z0-9]+/g, '_')}`
      a.download = `Faculty_Targets_${template ? 'Template' : 'Report'}_${academicYear}${deptLabel}.xlsx`
      document.body.appendChild(a)
      a.click()
      window.URL.revokeObjectURL(url)
      a.remove()
    } catch (err: any) {
      alert(`Download failed: ${err.message}`)
    }
  }

  // ── Upload ────────────────────────────────────────────────────────────────
  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (fileInputRef.current) fileInputRef.current.value = ''
    if (!file || !academicYear) return
    if (uploadMode === 'replace' && !confirm(
      `Replace ALL targets for ${academicYear} with this file?\n\nFaculty not in the file lose their ${academicYear} targets, and empty cells become 0.`
    )) return

    const tok = await freshToken(token)
    if (!tok) return
    setUploading(true)
    try {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('academic_year', academicYear)
      formData.append('mode', uploadMode)
      const res = await fetch('/api/admin/reports/publication-targets/import', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}` },
        body: formData,
      })
      const json = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
      setUploadResult({ ...json, ok: res.ok, fileName: file.name })
      setUploadOpen(false)
      if (res.ok) await fetchData(academicYear)
    } catch (err: any) {
      setUploadResult({ ok: false, error: err.message, fileName: file.name })
    } finally {
      setUploading(false)
    }
  }

  // ── Editing ───────────────────────────────────────────────────────────────
  const editValue = (d: any, key: TargetKey) => edits[d.emp_id]?.[key] ?? String(d[key] ?? 0)

  const handleEditChange = (d: any, key: TargetKey, value: string) => {
    if (value !== '' && !/^\d+$/.test(value)) return
    setEdits(prev => {
      const row = { ...prev[d.emp_id], [key]: value }
      // Drop fields back at their saved value, and the row once nothing differs
      for (const k of Object.keys(row) as TargetKey[]) {
        if (Number(row[k] || 0) === Number(d[k] || 0)) delete row[k]
      }
      const next = { ...prev }
      if (Object.keys(row).length) next[d.emp_id] = row
      else delete next[d.emp_id]
      return next
    })
  }

  const saveEdits = async (empIds: string[]) => {
    if (!academicYear || empIds.length === 0) return
    const tok = await freshToken(token)
    if (!tok) return
    setSaving(true)
    try {
      const updates = empIds.map(emp_id => {
        const values: Record<string, number> = {}
        for (const [k, v] of Object.entries(edits[emp_id] || {})) values[k] = Number(v || 0)
        return { emp_id, ...values }
      })
      const res = await fetch('/api/admin/reports/publication-targets', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
        body: JSON.stringify({ academic_year: academicYear, updates }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
      setEdits(prev => {
        const next = { ...prev }
        for (const id of empIds) delete next[id]
        return next
      })
      await fetchData(academicYear)
    } catch (err: any) {
      alert(`Save failed: ${err.message}`)
    } finally {
      setSaving(false)
    }
  }

  const clearTargets = async (d: any) => {
    if (!academicYear || !confirm(`Remove all ${academicYear} targets for ${d.name}?`)) return
    const tok = await freshToken(token)
    if (!tok) return
    setSaving(true)
    try {
      const res = await fetch(`/api/admin/reports/publication-targets?academic_year=${academicYear}&emp_id=${encodeURIComponent(d.emp_id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tok}` },
      })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`)
      await fetchData(academicYear)
    } catch (err: any) {
      alert(`Remove failed: ${err.message}`)
    } finally {
      setSaving(false)
    }
  }

  const leaveEditMode = () => {
    if (dirtyCount > 0 && !confirm(`Discard ${dirtyCount} unsaved change(s)?`)) return
    setEdits({})
    setEditMode(false)
  }

  const zeroPubCount = data.filter(d => d.achievement.total_achieved === 0).length
  const onePubCount = data.filter(d => d.achievement.total_achieved === 1).length
  const unmatchedTotal = diagnostics ? Object.values(diagnostics.unmatched).reduce((a, b) => a + b, 0) : 0

  if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="w-8 h-8 animate-spin" /></div>

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0F172A] pb-12">

      {/* Header */}
      <div className="bg-white dark:bg-[#1E293B] border-b border-slate-200 dark:border-slate-800 px-6 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 sticky top-0 z-20 shadow-sm">
        <div className="flex items-center gap-4">
          <Link href="/admin/reports" className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-full transition-colors">
            <ArrowLeft className="w-5 h-5 text-slate-600 dark:text-slate-400" />
          </Link>
          <div>
            <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
              <Target className="w-5 h-5 text-blue-500" />
              Faculty Targets
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Set yearly targets and track live achievement
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={academicYear ?? ''}
            onChange={e => changeYear(e.target.value)}
            disabled={!academicYear}
            className="bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-white rounded-lg px-3 py-2 text-sm font-bold shadow-sm focus:ring-2 focus:ring-blue-500"
          >
            {years.map(y => <option key={y} value={y}>Year {y}</option>)}
          </select>
          <button onClick={() => download(true)} disabled={!academicYear} className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors disabled:opacity-50">
            <FileSpreadsheet className="w-4 h-4" /> Template
          </button>
          <button onClick={() => download(false)} disabled={!academicYear} className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors disabled:opacity-50">
            <Download className="w-4 h-4" /> Export Excel
          </button>
          <button onClick={() => setUploadOpen(true)} disabled={!academicYear || uploading} className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors shadow-sm disabled:opacity-50">
            {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            {uploading ? 'Importing...' : 'Upload Excel'}
          </button>
        </div>
      </div>

      {/* Upload dialog */}
      {uploadOpen && (
        <div className="fixed inset-0 z-40 bg-slate-900/50 flex items-center justify-center p-4" onClick={() => !uploading && setUploadOpen(false)}>
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xl w-full max-w-lg p-6 space-y-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">Upload targets for {academicYear}</h2>
              <button onClick={() => setUploadOpen(false)} className="text-slate-400 hover:text-slate-600"><X className="w-5 h-5" /></button>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Any .xlsx with a faculty column (Emp ID or Name of the Faculty) and target columns works.
              For the expected layout, download the <button onClick={() => download(true)} className="text-blue-600 hover:underline font-medium">template</button>.
            </p>
            <div className="space-y-2">
              {([
                ['merge', 'Update listed faculty', 'Only faculty in the file change, and only the cells that are filled in. Everyone else keeps their targets.'],
                ['replace', 'Replace whole year', `The file becomes the full ${academicYear} target list. Empty cells become 0; faculty missing from the file lose their targets.`],
              ] as [UploadMode, string, string][]).map(([value, label, help]) => (
                <label key={value} className={`flex gap-3 p-3 rounded-xl border cursor-pointer ${uploadMode === value ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20' : 'border-slate-200 dark:border-slate-700'}`}>
                  <input type="radio" name="upload-mode" checked={uploadMode === value} onChange={() => setUploadMode(value)} className="mt-1" />
                  <span>
                    <span className="block text-sm font-bold text-slate-800 dark:text-slate-100">{label}</span>
                    <span className="block text-xs text-slate-500 dark:text-slate-400">{help}</span>
                  </span>
                </label>
              ))}
            </div>
            <input type="file" accept=".xlsx" className="hidden" ref={fileInputRef} onChange={handleUpload} />
            <button onClick={() => fileInputRef.current?.click()} disabled={uploading} className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700 disabled:opacity-50">
              {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
              {uploading ? 'Importing...' : 'Choose .xlsx file'}
            </button>
          </div>
        </div>
      )}

      <div className="max-w-[1600px] mx-auto px-6 py-8 space-y-6">

        {/* Upload result */}
        {uploadResult && (
          <div className={`rounded-xl border p-4 ${uploadResult.ok ? 'bg-green-50 border-green-200 dark:bg-green-900/20 dark:border-green-800' : 'bg-red-50 border-red-200 dark:bg-red-900/20 dark:border-red-800'}`}>
            <div className="flex items-start justify-between gap-4">
              <div className="text-sm">
                <div className={`font-bold ${uploadResult.ok ? 'text-green-800 dark:text-green-300' : 'text-red-800 dark:text-red-300'}`}>
                  {uploadResult.ok
                    ? `${uploadResult.fileName}: ${uploadResult.imported} faculty imported (${uploadResult.created} new, ${uploadResult.updated} updated${uploadResult.mode === 'replace' ? `, ${uploadResult.removed} removed` : ''}) from sheet "${uploadResult.sheet_used}"`
                    : `${uploadResult.fileName}: ${uploadResult.error}`}
                </div>
                {uploadResult.columns && (
                  <div className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                    Columns read: {uploadResult.columns.map((c: any) => c.header).join(' · ')}
                  </div>
                )}
                {[
                  ['Not matched to a faculty member', (uploadResult.unmatched || []).map((u: any) => `Row ${u.row}: ${u.name ?? u.emp_id} — ${u.reason}`)],
                  ['Rows with unreadable values (not imported)', (uploadResult.errors || []).map((e: any) => `Row ${e.row}: ${e.message}`)],
                  ['Warnings', uploadResult.warnings || []],
                ].filter(([, items]) => (items as string[]).length > 0).map(([title, items]) => (
                  <details key={title as string} className="mt-2">
                    <summary className="cursor-pointer text-xs font-bold text-amber-700 dark:text-amber-400">{title as string} ({(items as string[]).length})</summary>
                    <ul className="mt-1 max-h-48 overflow-y-auto text-xs text-slate-700 dark:text-slate-300 list-disc pl-5 space-y-0.5">
                      {(items as string[]).map((line, i) => <li key={i}>{line}</li>)}
                    </ul>
                  </details>
                ))}
              </div>
              <button onClick={() => setUploadResult(null)} className="text-slate-400 hover:text-slate-600"><X className="w-4 h-4" /></button>
            </div>
          </div>
        )}

        {loadError && (
          <div className="rounded-xl border border-red-200 bg-red-50 dark:bg-red-900/20 dark:border-red-800 p-4 text-sm text-red-700 dark:text-red-300">
            Could not load targets: {loadError}
          </div>
        )}

        {carriedFrom && !loading && (
          <div className="rounded-xl border border-blue-200 bg-blue-50 dark:bg-blue-900/20 dark:border-blue-800 p-4 text-sm text-blue-800 dark:text-blue-200">
            No targets have been set for {academicYear} yet, so the {carriedFrom} targets apply. Editing, deleting or uploading targets for {academicYear} saves a {academicYear} copy, and later changes to {carriedFrom} no longer affect {academicYear}.
          </div>
        )}

        {diagnostics && (diagnostics.errors.length > 0 || unmatchedTotal > 0) && (
          <details className="rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-800 p-4 text-xs text-amber-800 dark:text-amber-300">
            <summary className="cursor-pointer font-bold">
              {diagnostics.errors.length > 0 ? `${diagnostics.errors.length} data source(s) failed to load. ` : ''}
              {unmatchedTotal > 0 ? `${unmatchedTotal} record(s) could not be matched to a faculty member.` : ''}
            </summary>
            <ul className="mt-2 list-disc pl-5 space-y-0.5">
              {diagnostics.errors.map((e, i) => <li key={i}>{e}</li>)}
              {Object.entries(diagnostics.unmatched).filter(([, n]) => n > 0).map(([source, n]) => (
                <li key={source}>{n} {source} record(s) for {academicYear} name no single faculty member, so they are not counted.</li>
              ))}
            </ul>
          </details>
        )}

        {loading ? (
          <div className="flex justify-center py-20"><Loader2 className="w-8 h-8 animate-spin text-slate-400" /></div>
        ) : !loadError && (
          <>
            {/* KPI Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
              <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 p-5">
                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Publication Target Met</div>
                <div className="text-3xl font-black text-slate-900 dark:text-white">{summary.percent_met}%</div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">{summary.count_met} of {summary.total_with_target} staff with a publication target</div>
                <div className="mt-3 h-2 bg-slate-100 dark:bg-slate-700 rounded-full overflow-hidden">
                  <div className="h-full bg-blue-500 rounded-full" style={{ width: `${summary.percent_met}%` }} />
                </div>
                <button onClick={() => { setActiveTab('met'); setMainView('staff') }} className="mt-3 text-xs text-blue-600 dark:text-blue-400 font-semibold hover:underline">View list →</button>
              </div>

              <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 p-5">
                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Zero Publications</div>
                <div className="text-3xl font-black text-red-600 dark:text-red-400">{zeroPubCount}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">faculty need immediate attention</div>
                <button onClick={() => { setActiveTab('zero_pubs'); setMainView('staff') }} className="mt-3 text-xs text-red-600 dark:text-red-400 font-semibold hover:underline">View list →</button>
              </div>

              <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 p-5">
                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">One Publication</div>
                <div className="text-3xl font-black text-orange-500 dark:text-orange-400">{onePubCount}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">faculty with minimal output</div>
                <button onClick={() => { setActiveTab('one_pub'); setMainView('staff') }} className="mt-3 text-xs text-orange-500 dark:text-orange-400 font-semibold hover:underline">View list →</button>
              </div>

              <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 p-5">
                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Total Faculty</div>
                <div className="text-3xl font-black text-slate-900 dark:text-white">{data.length}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">across {departments.length} departments</div>
              </div>

              <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 p-5">
                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">No Targets Set</div>
                <div className="text-3xl font-black text-slate-500 dark:text-slate-300">{data.filter(d => d.targets_set === 0).length}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">faculty without any {academicYear} target</div>
                <button onClick={() => { setActiveTab('no_target'); setMainView('staff') }} className="mt-3 text-xs text-slate-600 dark:text-slate-300 font-semibold hover:underline">View list →</button>
              </div>
            </div>

            {/* View toggle + edit controls */}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
              <div className="flex gap-2 bg-white dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 w-fit">
                <button
                  onClick={() => setMainView('dept')}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${mainView === 'dept' ? 'bg-blue-600 text-white shadow' : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700'}`}
                >
                  <BarChart2 className="w-4 h-4" /> Department View
                </button>
                <button
                  onClick={() => setMainView('staff')}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${mainView === 'staff' ? 'bg-blue-600 text-white shadow' : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700'}`}
                >
                  <Users className="w-4 h-4" /> Staff View
                </button>
              </div>

              {mainView === 'staff' && (
                editMode ? (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => saveEdits(Object.keys(edits))}
                      disabled={saving || dirtyCount === 0}
                      className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-5 py-2.5 rounded-xl font-bold shadow-sm transition-all"
                    >
                      {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                      Save {dirtyCount} change{dirtyCount === 1 ? '' : 's'}
                    </button>
                    <button onClick={leaveEditMode} className="px-4 py-2.5 rounded-xl font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50">
                      Done
                    </button>
                  </div>
                ) : (
                  <button onClick={() => setEditMode(true)} className="flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 hover:bg-blue-100">
                    <Pencil className="w-4 h-4" /> Edit {academicYear} targets
                  </button>
                )
              )}
            </div>

            {/* ===== DEPARTMENT VIEW ===== */}
            {mainView === 'dept' && (
              <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/50 flex items-center justify-between flex-wrap gap-2">
                  <h3 className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2">
                    <BarChart2 className="w-4 h-4 text-blue-500" />
                    Department Performance — Publication Target Achievement ({academicYear})
                  </h3>
                  <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    {(['Good', 'Satisfied', 'Average', 'Unsatisfied', 'Poor'] as BandLabel[]).map(b => (
                      <span key={b} className="flex items-center gap-1">
                        <span className={`w-2 h-2 rounded-full ${BAND_COLORS[b].dot}`} />{b}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 dark:bg-slate-900/50 text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="px-6 py-3 font-medium">Department</th>
                        <th className="px-6 py-3 font-medium text-right">Faculty</th>
                        <th className="px-6 py-3 font-medium text-right">Target</th>
                        <th className="px-6 py-3 font-medium text-right">Achieved</th>
                        <th className="px-6 py-3 font-medium">Achievement %</th>
                        <th className="px-6 py-3 font-medium">Band</th>
                        <th className="px-6 py-3 font-medium text-right">Met Target</th>
                        <th className="px-6 py-3 font-medium"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                      {deptSummary.length === 0 && (
                        <tr><td colSpan={8} className="px-6 py-10 text-center text-slate-500">No faculty found.</td></tr>
                      )}
                      {deptSummary.map(d => {
                        const band = d.band as BandLabel
                        const c = BAND_COLORS[band]
                        return (
                          <tr key={d.dept} className={`hover:bg-slate-50 dark:hover:bg-slate-750 ${c.bg}`}>
                            <td className={`px-6 py-3 font-semibold ${c.text}`}>
                              <span className="inline-flex items-center gap-2">
                                <span className={`w-2 h-2 rounded-full flex-shrink-0 ${c.dot}`} />
                                {d.dept}
                              </span>
                            </td>
                            <td className="px-6 py-3 text-right font-medium text-slate-700 dark:text-slate-300">{d.total}</td>
                            <td className="px-6 py-3 text-right text-slate-600 dark:text-slate-400">{d.total_target}</td>
                            <td className={`px-6 py-3 text-right font-bold ${c.text}`}>{d.total_achieved}</td>
                            <td className="px-6 py-3"><PctBar pct={d.pct_achieved} /></td>
                            <td className="px-6 py-3"><BandBadge band={band} /></td>
                            <td className="px-6 py-3 text-right text-slate-600 dark:text-slate-400 text-xs">{d.met} / {d.with_target}</td>
                            <td className="px-6 py-3">
                              <button
                                onClick={() => { setActiveDept(d.dept); setActiveTab('all'); setMainView('staff') }}
                                className="text-xs text-blue-600 dark:text-blue-400 font-medium hover:underline whitespace-nowrap"
                              >
                                View staff →
                              </button>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* ===== STAFF VIEW ===== */}
            {mainView === 'staff' && (
              <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                <div className="p-4 border-b border-slate-200 dark:border-slate-700 space-y-3">
                  <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center">
                    <div className="relative flex-1 max-w-xs">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                      <input
                        type="text"
                        placeholder="Search name, dept, emp id..."
                        value={textSearch}
                        onChange={e => setTextSearch(e.target.value)}
                        className="w-full pl-9 pr-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-sm"
                      />
                    </div>
                    <select
                      value={activeDept}
                      onChange={e => setActiveDept(e.target.value)}
                      className="bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-sm px-4 py-2"
                    >
                      <option value="all">All Departments</option>
                      {departments.map(d => <option key={d} value={d}>{d}</option>)}
                    </select>
                    <span className="text-xs text-slate-500 dark:text-slate-400 ml-auto">{filteredData.length} faculty shown</span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {([
                      ['all', 'All Faculty'],
                      ['met', '✓ Met Target'],
                      ['not_met', '✗ Not Met'],
                      ['no_target', 'No Target Set'],
                      ['poor_performers', '⚠ Poor Performers (0–1 pubs)'],
                      ['zero_pubs', '0 Publications'],
                      ['one_pub', '1 Publication'],
                    ] as [Tab, string][]).map(([id, label]) => (
                      <button
                        key={id}
                        onClick={() => setActiveTab(id)}
                        className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                          activeTab === id
                            ? id === 'poor_performers' || id === 'zero_pubs'
                              ? 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'
                              : 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-400'
                            : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {activeTab === 'poor_performers' && filteredData.length > 0 && (
                  <div className="mx-4 mt-4 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" />
                    <div>
                      <div className="text-sm font-bold text-red-700 dark:text-red-300">
                        {filteredData.length} faculty with 0 or 1 publication — require immediate attention
                      </div>
                      <div className="text-xs text-red-600 dark:text-red-400 mt-0.5">
                        Sorted by lowest achievement first. {filteredData.filter(d => d.achievement.total_achieved === 0).length} have zero publications,{' '}
                        {filteredData.filter(d => d.achievement.total_achieved === 1).length} have exactly one.
                      </div>
                    </div>
                  </div>
                )}

                {editMode && (
                  <div className="mx-4 mt-4 p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-xl text-xs text-blue-800 dark:text-blue-300">
                    Editing {academicYear} targets. Changed cells are highlighted; nothing is saved until you press Save. The small number under each box is the achieved value.
                  </div>
                )}

                <div className="overflow-x-auto mt-2">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 dark:bg-slate-900/50 text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="px-4 py-3 font-medium sticky left-0 bg-slate-50 dark:bg-slate-900 z-10">Faculty</th>
                        {TARGET_FIELDS.slice(0, 3).map(f => (
                          <th key={f.key} className="px-3 py-3 font-medium text-center" title={f.label}>{f.short} (T/A)</th>
                        ))}
                        <th className="px-3 py-3 font-medium text-center">Total Pubs (T/A)</th>
                        <th className="px-3 py-3 font-medium">Achievement</th>
                        <th className="px-3 py-3 font-medium">Status</th>
                        {TARGET_FIELDS.slice(3).map(f => (
                          <th key={f.key} className="px-3 py-3 font-medium text-center whitespace-nowrap" title={f.label}>{f.short} (T/A)</th>
                        ))}
                        <th className="px-3 py-3 font-medium text-center whitespace-nowrap">Targets Met</th>
                        {editMode && <th className="px-3 py-3 font-medium text-right">Actions</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                      {filteredData.length === 0 ? (
                        <tr><td colSpan={TARGET_FIELDS.length + 5 + (editMode ? 1 : 0)} className="px-4 py-10 text-center text-slate-500">No records matching filters.</td></tr>
                      ) : filteredData.slice(0, visibleCount).map(d => {
                        const pct = d.total_target > 0 ? Math.round((d.achievement.total_achieved / d.total_target) * 100) : 0
                        const isPoor = d.achievement.total_achieved === 0
                        const isOne = d.achievement.total_achieved === 1
                        const dirty = !!edits[d.emp_id]
                        const editTotal = TARGET_FIELDS.filter(f => f.publication).reduce((s, f) => s + Number(editValue(d, f.key) || 0), 0)

                        const cell = (key: TargetKey) => {
                          const f = TARGET_FIELDS.find(x => x.key === key)!
                          const t = d[key] as number
                          const a = d.achievement[f.achieved] as number
                          if (editMode) {
                            const changed = edits[d.emp_id]?.[key] !== undefined
                            return (
                              <div className="flex flex-col items-center gap-1">
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  value={editValue(d, key)}
                                  onChange={ev => handleEditChange(d, key, ev.target.value)}
                                  className={`${f.money ? 'w-24' : 'w-14'} text-center text-xs py-1 px-1 border rounded bg-white dark:bg-slate-800 ${changed ? 'border-blue-500 ring-1 ring-blue-300' : 'border-slate-300 dark:border-slate-600'}`}
                                />
                                <span className="text-[10px] text-slate-400 font-medium">A: {formatTargetValue(a, f.money)}</span>
                              </div>
                            )
                          }
                          return (
                            <div className="flex items-center justify-center gap-1 text-xs whitespace-nowrap">
                              <span className="text-slate-500">{formatTargetValue(t, f.money)}</span>
                              <span className="text-slate-300">/</span>
                              <span className={a >= t && t > 0 ? 'text-green-600 dark:text-green-400 font-bold' : 'text-slate-800 dark:text-slate-200 font-semibold'}>
                                {formatTargetValue(a, f.money)}
                              </span>
                            </div>
                          )
                        }

                        return (
                          <tr
                            key={d.emp_id}
                            className={`hover:bg-slate-50 dark:hover:bg-slate-750 transition-colors ${dirty ? 'bg-blue-50/60 dark:bg-blue-900/10' : isPoor && !editMode ? 'bg-red-50/50 dark:bg-red-900/10' : isOne && !editMode ? 'bg-orange-50/50 dark:bg-orange-900/10' : ''}`}
                          >
                            <td className="px-4 py-3 min-w-[200px] sticky left-0 bg-white dark:bg-slate-800 z-10">
                              <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-2">
                                {isPoor && !editMode && <span className="w-1.5 h-1.5 rounded-full bg-red-500 flex-shrink-0" />}
                                {isOne && !isPoor && !editMode && <span className="w-1.5 h-1.5 rounded-full bg-orange-500 flex-shrink-0" />}
                                {d.name}
                              </div>
                              <div className="text-xs text-slate-500 dark:text-slate-400">{d.dept}{d.designation ? ` · ${d.designation}` : ''}</div>
                              <div className="text-[10px] text-slate-400 dark:text-slate-500 font-mono mt-0.5">{d.emp_id}</div>
                            </td>

                            {TARGET_FIELDS.slice(0, 3).map(f => <td key={f.key} className="px-3 py-3 text-center">{cell(f.key)}</td>)}

                            <td className="px-3 py-3 text-center">
                              <span className="text-slate-500 font-medium">{editMode ? editTotal : d.total_target}</span>
                              <span className="mx-1 text-slate-300">/</span>
                              <span className={`font-bold ${d.met_target ? 'text-green-600 dark:text-green-400' : isPoor ? 'text-red-600 dark:text-red-400' : 'text-blue-600 dark:text-blue-400'}`}>
                                {d.achievement.total_achieved}
                              </span>
                            </td>

                            <td className="px-3 py-3">
                              {d.total_target > 0 ? <PctBar pct={pct} /> : <span className="text-xs text-slate-400">—</span>}
                            </td>

                            <td className="px-3 py-3">
                              {d.total_target === 0 ? (
                                <span className="inline-flex items-center gap-1 text-slate-500 bg-slate-100 dark:bg-slate-800 px-2 py-1 rounded text-xs font-medium whitespace-nowrap">
                                  <Circle className="w-3 h-3" /> No Target
                                </span>
                              ) : d.met_target ? (
                                <span className="inline-flex items-center gap-1 text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-900/30 px-2 py-1 rounded text-xs font-bold">
                                  <CheckCircle className="w-3 h-3" /> Met
                                </span>
                              ) : isPoor ? (
                                <span className="inline-flex items-center gap-1 text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-900/30 px-2 py-1 rounded text-xs font-bold whitespace-nowrap">
                                  <AlertTriangle className="w-3 h-3" /> Zero Pubs
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/30 px-2 py-1 rounded text-xs font-medium">
                                  <XCircle className="w-3 h-3" /> {d.achievement.total_achieved}/{d.total_target}
                                </span>
                              )}
                            </td>

                            {TARGET_FIELDS.slice(3).map(f => <td key={f.key} className="px-3 py-3 text-center">{cell(f.key)}</td>)}

                            <td className="px-3 py-3 text-center text-xs font-bold text-slate-600 dark:text-slate-300">
                              {d.targets_set > 0 ? `${d.targets_met}/${d.targets_set}` : '—'}
                            </td>

                            {editMode && (
                              <td className="px-3 py-3 text-right whitespace-nowrap">
                                {dirty && (
                                  <button
                                    onClick={() => saveEdits([d.emp_id])}
                                    disabled={saving}
                                    className="text-xs bg-blue-100 hover:bg-blue-200 text-blue-700 font-semibold py-1 px-3 rounded transition-colors mr-1"
                                  >
                                    Save
                                  </button>
                                )}
                                {d.has_target && !dirty && (
                                  <button
                                    onClick={() => clearTargets(d)}
                                    disabled={saving}
                                    title={`Remove ${academicYear} targets`}
                                    className="text-slate-400 hover:text-red-600 p-1"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                )}
                              </td>
                            )}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {visibleCount < filteredData.length && (
                  <div className="p-4 border-t border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 text-center">
                    <button
                      onClick={() => setVisibleCount(v => v + 50)}
                      className="px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 shadow-sm"
                    >
                      Load More ({filteredData.length - visibleCount} remaining)
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
