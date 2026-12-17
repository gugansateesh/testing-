-- ============================================================
-- Migration: Designation and Type on the PhD holders roster
-- Run in Supabase Dashboard → SQL Editor
--
-- The faculty details sheet carries both per academic year (Type is
-- Doctorate / Doing Ph.D in SECE / Doing Ph.D in Other Institute /
-- Not Registered / Thesis Submitted / ...). Uploads fill them; the
-- backfill below covers rosters uploaded before this migration.
-- ============================================================

ALTER TABLE public.legacy_phd_holders
  ADD COLUMN IF NOT EXISTS designation TEXT,
  ADD COLUMN IF NOT EXISTS type TEXT;

-- Designation from the faculty master list
UPDATE public.legacy_phd_holders p
SET designation = NULLIF(TRIM(m.designation), '')
FROM public.master_faculty m
WHERE p.designation IS NULL
  AND UPPER(TRIM(p.emp_id)) = UPPER(TRIM(m.emp_id));

-- Type: PhD holders are Doctorate. For the others, master_faculty.type is used
-- only when it is not 'Doctorate' (the master list marks most faculty as
-- Doctorate, which contradicts the roster). Re-upload the faculty details
-- sheet to get the exact Type for every row.
UPDATE public.legacy_phd_holders SET type = 'Doctorate' WHERE type IS NULL AND is_phd = true;

UPDATE public.legacy_phd_holders p
SET type = m.type
FROM public.master_faculty m
WHERE p.type IS NULL
  AND p.is_phd = false
  AND UPPER(TRIM(p.emp_id)) = UPPER(TRIM(m.emp_id))
  AND m.type IS NOT NULL
  AND m.type NOT IN ('Doctorate', 'Non-Doctorate');

CREATE INDEX IF NOT EXISTS idx_legacy_phd_holders_year_type ON public.legacy_phd_holders(academic_year, type);

NOTIFY pgrst, 'reload schema';
