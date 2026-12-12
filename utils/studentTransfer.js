/**
 * @module utils/studentTransfer
 * @fileoverview Move a student to another classroom within the same session
 * (section or medium change) and keep exam rosters consistent.
 *
 * - The enrollment keeps its id, so attendance, marks, fees and diary history
 *   stay linked to the student.
 * - Marks already entered stay with the old section's exams (the student sat
 *   them there). Undeclared old-section exams drop the student only when
 *   nothing was entered for them, so results can still be generated.
 * - The student is added to the new section's undeclared exams so their
 *   marks can be entered.
 */

import { supabase } from '@/utils/supabaseClient';
import { addEnrollmentToExam, removeUnmarkedEnrollmentFromExam } from '@/utils/examRoster';

/**
 * Find a classroom by class, section and medium within a session.
 * @returns {Promise<{classroom_id:number, class:string, section:string, medium:string}|null>}
 */
export async function findClassroom(sessionId, className, section, medium) {
  const { data, error } = await supabase
    .from('classrooms')
    .select('classroom_id, class, section, medium')
    .eq('session_id', sessionId)
    .eq('class', className)
    .eq('section', section)
    .eq('medium', medium)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * @param {Object} params
 * @param {number} params.enrollmentId
 * @param {number} params.fromClassroomId
 * @param {number} params.toClassroomId
 * @returns {Promise<{ examsJoined: number[], examsLeft: number[] }>}
 */
export async function transferEnrollment({ enrollmentId, fromClassroomId, toClassroomId }) {
  const { error: updateError } = await supabase
    .from('student_enrollment')
    .update({ classroom_id: toClassroomId })
    .eq('enrollment_id', enrollmentId);
  if (updateError) throw updateError;

  const { data: exams, error: examsError } = await supabase
    .from('exam')
    .select('exam_id, classroom_id')
    .in('classroom_id', [fromClassroomId, toClassroomId])
    .eq('is_declared', false);
  if (examsError) throw examsError;

  const examsJoined = [];
  const examsLeft = [];
  for (const exam of exams || []) {
    if (exam.classroom_id === toClassroomId) {
      const { added } = await addEnrollmentToExam(exam.exam_id, enrollmentId);
      if (added.length > 0) examsJoined.push(exam.exam_id);
    } else if (await removeUnmarkedEnrollmentFromExam(exam.exam_id, enrollmentId)) {
      examsLeft.push(exam.exam_id);
    }
  }

  return { examsJoined, examsLeft };
}
