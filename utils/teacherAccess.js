/**
 * @module utils/teacherAccess
 * @fileoverview Checks that a teacher may act on a classroom.
 */

import { supabase } from '@/utils/supabaseClient';
import { todayIST } from '@/utils/date';

/**
 * True when the teacher has a current (non-expired) assignment to the classroom.
 * @param {number} teacherId
 * @param {number|string} classroomId
 * @returns {Promise<boolean>}
 */
export async function isTeacherAssignedToClass(teacherId, classroomId) {
  const { data, error } = await supabase
    .from('teacher_class')
    .select('teacher_class_id')
    .eq('teacher_id', teacherId)
    .eq('class_id', classroomId)
    .or(`valid_upto.is.null,valid_upto.gte.${todayIST()}`)
    .limit(1);
  if (error) throw error;
  return data.length > 0;
}
