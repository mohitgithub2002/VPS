/**
 * @module utils/roster
 * @fileoverview Class roster helpers shared by teacher and admin routes.
 */

import { supabase } from '@/utils/supabaseClient';

/**
 * Sort comparator: case-insensitive A→Z by name, then by roll number.
 * Works on any objects with `name` and `rollNo`.
 */
export function compareByName(a, b) {
  return (a.name || '').localeCompare(b.name || '', 'en', { sensitivity: 'base' })
    || (a.rollNo ?? 0) - (b.rollNo ?? 0);
}

/**
 * Students currently enrolled in a classroom, sorted A→Z.
 * Archived students are left out.
 *
 * Sorting happens here rather than in SQL because `roll_no` is derived from
 * the student id (admission order) and classes are small.
 *
 * @param {number|string} classroomId
 * @returns {Promise<Array<{enrollmentId:number, rollNo:number, studentId:number, name:string}>>}
 */
export async function getClassRoster(classroomId) {
  const { data, error } = await supabase
    .from('student_enrollment')
    .select('enrollment_id, roll_no, students!inner(student_id, name, status)')
    .eq('classroom_id', classroomId);
  if (error) throw error;

  return (data || [])
    .filter(e => e.students.status !== 'Archived')
    .map(e => ({
      enrollmentId: e.enrollment_id,
      rollNo: e.roll_no,
      studentId: e.students.student_id,
      name: e.students.name
    }))
    .sort(compareByName);
}
