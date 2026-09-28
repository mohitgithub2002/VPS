-- =====================================================================
-- Migration: fixes for the issues reported by the school (Sept 2026)
-- Run once in the Supabase SQL editor BEFORE deploying the matching code.
-- Every statement is idempotent, so re-running the file is safe.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Performance: indexes on the columns every screen filters by.
--    Postgres does not index foreign-key columns automatically.
-- ---------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_attendance_classroom_date      ON public.attendance (classroom_id, date);
CREATE INDEX IF NOT EXISTS idx_student_enrollment_student     ON public.student_enrollment (student_id);
CREATE INDEX IF NOT EXISTS idx_student_enrollment_classroom   ON public.student_enrollment (classroom_id, session_id);
CREATE INDEX IF NOT EXISTS idx_students_auth_id               ON public.students (auth_id);
CREATE INDEX IF NOT EXISTS idx_exam_mark_enrollment           ON public.exam_mark (enrollment_id);
CREATE INDEX IF NOT EXISTS idx_daily_test_mark_enrollment     ON public.daily_test_mark (enrollment_id);
CREATE INDEX IF NOT EXISTS idx_exam_summary_enrollment        ON public.exam_summary (enrollment_id);
CREATE INDEX IF NOT EXISTS idx_diary_entries_enrollment       ON public.diary_entries (enrollment_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fee_summary_student            ON public.fee_summary (student_id);
CREATE INDEX IF NOT EXISTS idx_promotion_from_enrollment      ON public.promotion_history (from_enrollment_id);
CREATE INDEX IF NOT EXISTS idx_promotion_to_enrollment        ON public.promotion_history (to_enrollment_id);

-- ---------------------------------------------------------------------
-- 2. Attendance: one row per student per day.
--    Resubmitting attendance used to INSERT duplicates. Keep the newest
--    row per (enrollment_id, date), then enforce uniqueness so the API
--    can upsert.
-- ---------------------------------------------------------------------
DELETE FROM public.attendance a
USING public.attendance b
WHERE a.enrollment_id = b.enrollment_id
  AND a.date = b.date
  AND a.attendance_id < b.attendance_id;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attendance_enrollment_id_date_key') THEN
    ALTER TABLE public.attendance
      ADD CONSTRAINT attendance_enrollment_id_date_key UNIQUE (enrollment_id, date);
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- 3. Teachers: session invalidation, forced password change, archiving.
-- ---------------------------------------------------------------------
ALTER TABLE public.teachers
  ADD COLUMN IF NOT EXISTS token_version        integer     NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS must_change_password boolean     NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS status               varchar(20) NOT NULL DEFAULT 'Active',
  ADD COLUMN IF NOT EXISTS archived_at          timestamp without time zone NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'teachers_status_check') THEN
    ALTER TABLE public.teachers
      ADD CONSTRAINT teachers_status_check CHECK (status IN ('Active', 'Archived'));
  END IF;
END $$;

-- Only teachers still on the shared default password must change it.
UPDATE public.teachers
SET must_change_password = (
  password IS NULL
  OR password = '$2b$10$377zlDj7/eKdhqYzD3EvNuj0AafgAvza6LKWoNTNuZyB7e4gNfIPS'
);

-- ---------------------------------------------------------------------
-- 4. Students: soft delete.
-- ---------------------------------------------------------------------
ALTER TYPE public.student_status ADD VALUE IF NOT EXISTS 'Archived';

-- ---------------------------------------------------------------------
-- 5. Schema drift: columns the code already writes.
-- ---------------------------------------------------------------------
ALTER TABLE public.exam_summary ADD COLUMN IF NOT EXISTS is_absent  boolean NOT NULL DEFAULT false;
ALTER TABLE public.daily_test   ADD COLUMN IF NOT EXISTS updated_at timestamp without time zone NULL DEFAULT now();
