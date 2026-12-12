-- =====================================================================
-- Read-only diagnostics for the issues reported by the school.
-- Run each query in the Supabase SQL editor; nothing here modifies data.
-- =====================================================================

-- 1. Foreign keys pointing at students / enrollments / teachers and what
--    happens on delete (a = no action, r = restrict, c = cascade, n = set null).
SELECT conrelid::regclass AS table_name, conname, confrelid::regclass AS references_table, confdeltype
FROM pg_constraint
WHERE contype = 'f'
  AND confrelid IN ('public.students'::regclass, 'public.student_enrollment'::regclass, 'public.teachers'::regclass)
ORDER BY references_table, table_name;

-- 2. Triggers that exist in the database but not in the repo.
SELECT tgrelid::regclass AS table_name, tgname, pg_get_triggerdef(oid) AS definition
FROM pg_trigger
WHERE NOT tgisinternal
ORDER BY table_name;

-- 3. The student-registration function (explains the medium bug on create).
SELECT pg_get_functiondef('public.register_student'::regproc);

-- 4. Values allowed for student status.
SELECT enum_range(NULL::public.student_status);

-- 5. Students whose student medium and classroom medium disagree
--    (web admin shows students.medium, teacher app shows classrooms.medium).
SELECT s.student_id, s.name, s.medium AS student_medium, c.medium AS classroom_medium,
       c.class, c.section, e.session_id, e.enrollment_id
FROM public.students s
JOIN public.student_enrollment e ON e.student_id = s.student_id
JOIN public.classrooms c ON c.classroom_id = e.classroom_id
JOIN public.sessions ss ON ss.session_id = e.session_id AND ss.is_active
WHERE s.medium <> c.medium
ORDER BY c.class, c.section, s.name;

-- 6. Class assignments that block deleting a teacher (replace 0 with the id).
SELECT tc.*, c.session_id, c.class, c.section, c.medium
FROM public.teacher_class tc
JOIN public.classrooms c ON c.classroom_id = tc.class_id
WHERE tc.teacher_id = 0;

-- 7. Duplicate attendance rows (should be 0 after the migration).
SELECT enrollment_id, date, count(*)
FROM public.attendance
GROUP BY enrollment_id, date
HAVING count(*) > 1
LIMIT 50;

-- 8. Slowest queries (needs the pg_stat_statements extension, on by default in Supabase).
SELECT calls, round(mean_exec_time::numeric, 1) AS mean_ms, round(total_exec_time::numeric) AS total_ms, left(query, 160) AS query
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 20;
