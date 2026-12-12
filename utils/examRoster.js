/**
 * @module utils/examRoster
 * @fileoverview Helpers for exam and daily-test rosters.
 *
 * An exam's roster is its `exam_mark` rows (created when the exam is set
 * up), and a daily test's roster is its classroom's students plus anyone who
 * already has a `daily_test_mark` row. A student who changed section still
 * belongs to the old section's exams/tests through their enrollment, so
 * students are resolved through those rows rather than by the exam's classroom.
 */

import { supabase } from '@/utils/supabaseClient';

/**
 * The enrollment through which a student sits an exam, or null.
 * @param {number|string} examId
 * @param {number|string} studentId
 * @returns {Promise<number|null>}
 */
export async function findExamEnrollmentId(examId, studentId) {
  const { data, error } = await supabase
    .from('exam_mark')
    .select('enrollment_id, student_enrollment!inner(student_id)')
    .eq('exam_id', examId)
    .eq('student_enrollment.student_id', studentId)
    .limit(1);
  if (error) throw error;
  return data[0]?.enrollment_id ?? null;
}

/**
 * The enrollment through which a student sits a daily test: their existing
 * mark row first, otherwise their enrollment in the test's classroom.
 * @param {number|string} testId
 * @param {number|string} classroomId - the test's classroom
 * @param {number|string} studentId
 * @returns {Promise<number|null>}
 */
export async function findTestEnrollmentId(testId, classroomId, studentId) {
  const [{ data: markRows, error: markErr }, { data: enrollments, error: enrollErr }] = await Promise.all([
    supabase
      .from('daily_test_mark')
      .select('enrollment_id, student_enrollment!inner(student_id)')
      .eq('test_id', testId)
      .eq('student_enrollment.student_id', studentId)
      .limit(1),
    supabase
      .from('student_enrollment')
      .select('enrollment_id')
      .eq('student_id', studentId)
      .eq('classroom_id', classroomId)
      .limit(1)
  ]);
  if (markErr) throw markErr;
  if (enrollErr) throw enrollErr;
  return markRows[0]?.enrollment_id ?? enrollments[0]?.enrollment_id ?? null;
}

/**
 * Add an enrollment to an exam: one empty exam_mark row per subject the exam
 * already has (subjects and max marks are taken from existing rows).
 *
 * @param {number|string} examId
 * @param {number} enrollmentId
 * @returns {Promise<{ added: Array<{subjectId:number, maxMarks:number}>, hasSubjects: boolean }>}
 */
export async function addEnrollmentToExam(examId, enrollmentId) {
  const { data: examMarks, error } = await supabase
    .from('exam_mark')
    .select('subject_id, max_marks, enrollment_id')
    .eq('exam_id', examId);
  if (error) throw error;

  if (!examMarks || examMarks.length === 0) {
    return { added: [], hasSubjects: false };
  }

  // Unique subjects with their max marks, minus those the student already has
  const subjectMap = new Map();
  const existingSubjectIds = new Set();
  for (const mark of examMarks) {
    if (!subjectMap.has(mark.subject_id)) subjectMap.set(mark.subject_id, mark.max_marks);
    if (mark.enrollment_id === enrollmentId) existingSubjectIds.add(mark.subject_id);
  }
  const subjectsToAdd = [...subjectMap.entries()].filter(([subjectId]) => !existingSubjectIds.has(subjectId));

  if (subjectsToAdd.length > 0) {
    const now = new Date().toISOString();
    const { error: insertError } = await supabase
      .from('exam_mark')
      .insert(subjectsToAdd.map(([subjectId, maxMarks]) => ({
        exam_id: examId,
        enrollment_id: enrollmentId,
        subject_id: subjectId,
        max_marks: maxMarks,
        marks_obtained: null,
        is_absent: false,
        updated_at: now
      })));
    if (insertError) throw insertError;
  }

  return {
    added: subjectsToAdd.map(([subjectId, maxMarks]) => ({ subjectId, maxMarks })),
    hasSubjects: true
  };
}

/**
 * Remove an enrollment from an exam only if nothing was entered for it
 * (every row has no marks and is not marked absent).
 *
 * @param {number|string} examId
 * @param {number} enrollmentId
 * @returns {Promise<boolean>} true when the rows were removed
 */
export async function removeUnmarkedEnrollmentFromExam(examId, enrollmentId) {
  const { data: rows, error } = await supabase
    .from('exam_mark')
    .select('mark_id, marks_obtained, is_absent')
    .eq('exam_id', examId)
    .eq('enrollment_id', enrollmentId);
  if (error) throw error;

  if (!rows.length || rows.some(r => r.marks_obtained !== null || r.is_absent)) return false;

  const { error: deleteError } = await supabase
    .from('exam_mark')
    .delete()
    .eq('exam_id', examId)
    .eq('enrollment_id', enrollmentId);
  if (deleteError) throw deleteError;
  return true;
}
