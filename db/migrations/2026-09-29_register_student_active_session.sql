-- =====================================================================
-- Migration: register_student enrolls into the ACTIVE session's classroom
-- for the requested class + section + medium.
--
-- The previous version picked the most recently created classroom with that
-- class/section/medium across ALL sessions, so after a new session was set
-- up it could enroll students into the wrong session's classroom. It also
-- ignored p_admission_date.
-- Same signature, so the API call does not change. Run after
-- 2026-09-28_school_reported_issues.sql.
-- =====================================================================

CREATE OR REPLACE FUNCTION public.register_student(
  p_mobile character varying,
  p_password character varying,
  p_name character varying,
  p_father_name character varying,
  p_mother_name character varying,
  p_gender public.gender,
  p_date_of_birth date,
  p_email character varying,
  p_address text,
  p_class character varying,
  p_section character varying,
  p_medium character varying,
  p_admission_date date
) RETURNS TABLE(o_auth_id integer, o_student_id integer, o_enrollment_id integer)
LANGUAGE plpgsql
AS $$
DECLARE
  v_auth_id integer;
  v_student_id integer;
  v_enrollment_id integer;
  v_session_id integer;
  v_classroom_id integer;
BEGIN
  -- 1. Active session (fallback: latest by start date)
  SELECT session_id INTO v_session_id
  FROM public.sessions
  ORDER BY is_active DESC, start_date DESC
  LIMIT 1;

  -- 2. Classroom for class + section + medium in that session
  SELECT classroom_id INTO v_classroom_id
  FROM public.classrooms
  WHERE session_id = v_session_id
    AND class = p_class
    AND section = p_section
    AND medium = p_medium;

  IF v_classroom_id IS NULL THEN
    RAISE EXCEPTION 'No classroom found for class % section % (% medium) in the active session', p_class, p_section, p_medium;
  END IF;

  -- 3. Insert into auth_data or update if exists (siblings share the parent's mobile)
  INSERT INTO public.auth_data (mobile, password)
  VALUES (p_mobile, p_password)
  ON CONFLICT (mobile) DO UPDATE SET password = EXCLUDED.password
  RETURNING auth_id INTO v_auth_id;

  -- 4. Insert students record linked to the parent
  INSERT INTO public.students (name, father_name, mother_name, mobile, date_of_birth, email, address, gender, auth_id, medium)
  VALUES (p_name, p_father_name, p_mother_name, p_mobile, p_date_of_birth, p_email, p_address, p_gender, v_auth_id, p_medium)
  RETURNING student_id INTO v_student_id;

  -- 5. Enroll
  INSERT INTO public.student_enrollment (student_id, session_id, classroom_id, admission_date)
  VALUES (v_student_id, v_session_id, v_classroom_id, COALESCE(p_admission_date, CURRENT_DATE))
  RETURNING enrollment_id INTO v_enrollment_id;

  RETURN QUERY SELECT v_auth_id, v_student_id, v_enrollment_id;
END;
$$;
