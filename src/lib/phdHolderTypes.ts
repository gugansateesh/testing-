// Faculty "Type" values used on the PhD holders roster (client-safe).

/** Filter options on the PhD Holders page, in this order. */
export const PHD_TYPE_OPTIONS = [
  'Doctorate',
  'Doing Ph.D in SECE',
  'Doing Ph.D in Other Institute',
  'Not Registered',
  'Thesis Submitted',
] as const

const key = (s: string) => s.toLowerCase().replace(/ph\.?\s*d/g, 'phd').replace(/[^a-z]/g, '')

const CANONICAL = new Map<string, string>([
  ...PHD_TYPE_OPTIONS.map(t => [key(t), t] as [string, string]),
  [key('Synopsis Submitted'), 'Synopsis Submitted'],
  [key('Non-Doctorate'), 'Non-Doctorate'],
])

/**
 * 'doing phd in sece', 'Doing Ph.D. in SECE ' -> 'Doing Ph.D in SECE'.
 * Unknown values are kept as written (trimmed); empty -> null.
 */
export function normalizePhdType(value: unknown): string | null {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (!s) return null
  return CANONICAL.get(key(s)) ?? s
}

/**
 * Type shown for a roster row: the uploaded Type, else 'Doctorate' for a PhD
 * holder, else the faculty master type unless it says Doctorate (the master
 * list marks most faculty as Doctorate, which contradicts the roster).
 */
export function resolvePhdType(row: { type?: string | null; is_phd?: boolean | null }, masterType?: string | null): string | null {
  const own = normalizePhdType(row.type)
  if (own) return own
  if (row.is_phd) return 'Doctorate'
  const master = normalizePhdType(masterType)
  return master && master !== 'Doctorate' ? master : null
}
