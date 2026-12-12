/**
 * Teacher's Attendance API Route
 *
 * GET  - Load a class's attendance for a day, so a submitted day can be
 *        reopened and corrected.
 * POST - Mark (or correct) attendance for multiple students in a class.
 *        Resubmitting the same day updates the existing rows.
 *
 * Authentication: Required (Teacher, assigned to the class)
 *
 * GET Query Parameters:
 *   - classroomId: number (required)
 *   - date: string YYYY-MM-DD (optional, defaults to today in IST)
 *
 * GET Response:
 * {
 *   "success": true,
 *   "data": {
 *     "classroomId": number,
 *     "date": "YYYY-MM-DD",
 *     "isMarked": boolean,          // true when any student has a status
 *     "markedCount": number,
 *     "totalStudents": number,
 *     "students": [                 // sorted A→Z
 *       { "enrollmentId", "rollNo", "studentId", "name",
 *         "attendanceId": number|null, "status": "Present"|"Absent"|"Leave"|null, "remark": string|null }
 *     ]
 *   }
 * }
 *
 * POST Request Body:
 * {
 *   "classroomId": number,
 *   "date": string (YYYY-MM-DD),
 *   "records": [
 *     {
 *       "enrollmentId": number,
 *       "status": "Present" | "Absent" | "Leave",
 *       "remark": string (optional)
 *     }
 *   ]
 * }
 *
 * Responses:
 *   - 200: JSON with attendance records
 *   - 400: Invalid input
 *   - 401: Unauthorized
 *   - 403: Not a teacher / not assigned to the class
 *   - 500: Server error
 */

import { NextResponse, after } from 'next/server';
import { supabase } from '@/utils/supabaseClient';
import { authenticateUser, unauthorized } from '@/lib/auth';
import { createAndSendBatch } from '@/lib/notifications/index.js';
import { getClassRoster } from '@/utils/roster';
import { isTeacherAssignedToClass } from '@/utils/teacherAccess';
import { isISODate, todayIST } from '@/utils/date';

const VALID_STATUSES = ['Present', 'Absent', 'Leave'];

function error(message, status) {
  return NextResponse.json({ success: false, message }, { status });
}

async function authenticateTeacher(req) {
  const auth = await authenticateUser(req);
  if (!auth.authenticated) return { response: unauthorized() };
  if (auth.user.role !== 'teacher') {
    return { response: error('Access denied. User is not a teacher.', 403) };
  }
  return { teacherId: auth.user.teacherId };
}

export async function GET(req) {
  const { teacherId, response } = await authenticateTeacher(req);
  if (response) return response;

  try {
    const { searchParams } = new URL(req.url);
    const classroomId = searchParams.get('classroomId');
    const date = searchParams.get('date') || todayIST();

    if (!classroomId) return error('Classroom ID is required', 400);
    if (!isISODate(date)) return error('Date must be in YYYY-MM-DD format', 400);

    if (!(await isTeacherAssignedToClass(teacherId, classroomId))) {
      return error('You are not assigned to this class', 403);
    }

    const [roster, { data: records, error: recordsError }] = await Promise.all([
      getClassRoster(classroomId),
      supabase
        .from('attendance')
        .select('attendance_id, enrollment_id, status, remark')
        .eq('classroom_id', classroomId)
        .eq('date', date)
    ]);
    if (recordsError) throw recordsError;

    const recordByEnrollment = new Map((records || []).map(r => [r.enrollment_id, r]));
    const students = roster.map(student => {
      const record = recordByEnrollment.get(student.enrollmentId);
      return {
        ...student,
        attendanceId: record?.attendance_id ?? null,
        status: record?.status ?? null,
        remark: record?.remark ?? null
      };
    });
    const markedCount = students.filter(s => s.status).length;

    return NextResponse.json({
      success: true,
      data: {
        classroomId: Number(classroomId),
        date,
        isMarked: markedCount > 0,
        markedCount,
        totalStudents: students.length,
        students
      }
    });
  } catch (err) {
    console.error('Teacher attendance GET error:', err);
    return error('Failed to fetch attendance', 500);
  }
}

export async function POST(req) {
  const { teacherId, response } = await authenticateTeacher(req);
  if (response) return response;

  try {
    // Get request body
    const body = await req.json();
    const { classroomId, date, records } = body;

    // Validate required fields
    if (!classroomId || !date || !Array.isArray(records) || records.length === 0) {
      return error('Missing or invalid required fields', 400);
    }
    if (!isISODate(date)) return error('Date must be in YYYY-MM-DD format', 400);

    // Validate each record
    for (const record of records) {
      if (!record.enrollmentId || !record.status) {
        return error('Each record must have enrollmentId and status', 400);
      }
      if (!VALID_STATUSES.includes(record.status)) {
        return error('Invalid status. Must be Present, Absent, or Leave', 400);
      }
    }

    if (!(await isTeacherAssignedToClass(teacherId, classroomId))) {
      return error('You are not assigned to this class', 403);
    }

    // Every enrollment must belong to this classroom
    const enrollmentIds = records.map(r => Number(r.enrollmentId));
    const [{ data: classEnrollments, error: enrollError }, { data: existing, error: existingError }] = await Promise.all([
      supabase
        .from('student_enrollment')
        .select('enrollment_id')
        .eq('classroom_id', classroomId)
        .in('enrollment_id', enrollmentIds),
      supabase
        .from('attendance')
        .select('enrollment_id, status')
        .eq('date', date)
        .in('enrollment_id', enrollmentIds)
    ]);
    if (enrollError) throw enrollError;
    if (existingError) throw existingError;

    const validIds = new Set(classEnrollments.map(e => e.enrollment_id));
    const invalidIds = enrollmentIds.filter(id => !validIds.has(id));
    if (invalidIds.length > 0) {
      return NextResponse.json(
        { success: false, message: 'Some students do not belong to this class', invalidEnrollmentIds: invalidIds },
        { status: 400 }
      );
    }
    const previousStatus = new Map(existing.map(r => [r.enrollment_id, r.status]));

    // Prepare attendance records
    const attendanceRecords = records.map(record => ({
      enrollment_id: Number(record.enrollmentId),
      classroom_id: classroomId,
      date,
      status: record.status,
      remark: record.remark || null,
      teacher_id: teacherId
    }));

    // Insert new rows and update rows already marked for this day
    const { data: savedRecords, error: saveError } = await supabase
      .from('attendance')
      .upsert(attendanceRecords, { onConflict: 'enrollment_id,date' })
      .select(`
        attendance_id,
        enrollment_id,
        classroom_id,
        date,
        status,
        remark,
        teacher_id,
        student_enrollment!inner (
          roll_no,
          students!inner (
            student_id,
            name
          )
        )
      `);

    if (saveError) throw saveError;

    // Notify only students whose status is new or changed, after the response
    // is sent. after() keeps the function alive until this finishes instead of
    // freezing it mid-way on Vercel.
    const changedRecords = savedRecords.filter(r => previousStatus.get(r.enrollment_id) !== r.status);
    after(async () => {
      const formattedDate = new Date(date).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
      const items = changedRecords
        .filter(record => record.student_enrollment?.students?.student_id)
        .map(record => {
          const { student_id: studentId, name: studentName } = record.student_enrollment.students;
          return {
            type: 'attendance',
            title: 'Attendance Update',
            body: attendanceMessage(studentName, record.status, formattedDate),
            recipients: [{ role: 'student', id: studentId }],
            data: { "screen": "AttendanceView", "params": { "date": date } }
          };
        });
      try {
        await createAndSendBatch(items);
      } catch (err) {
        console.error('Failed to send attendance notifications:', err);
      }
    });

    // Format the response data, sorted A→Z
    const formattedRecords = savedRecords
      .map(record => ({
        attendanceId: record.attendance_id,
        enrollmentId: record.enrollment_id,
        classroomId: record.classroom_id,
        date: record.date,
        status: record.status,
        remark: record.remark,
        teacherId: record.teacher_id,
        student: {
          rollNo: record.student_enrollment.roll_no,
          id: record.student_enrollment.students.student_id,
          name: record.student_enrollment.students.name
        }
      }))
      .sort((a, b) => a.student.name.localeCompare(b.student.name, 'en', { sensitivity: 'base' }));

    // Return formatted response
    return NextResponse.json({
      success: true,
      message: 'Attendance marked successfully',
      data: formattedRecords
    });

  } catch (err) {
    console.error('Teacher attendance API error:', err);
    return error('Failed to mark attendance', 500);
  }
}

function attendanceMessage(studentName, status, formattedDate) {
  if (status === 'Absent') {
    return `${studentName} was marked Absent on ${formattedDate}. Please contact your teacher if this is incorrect.`;
  }
  if (status === 'Present') {
    return `${studentName} was marked Present on ${formattedDate}.`;
  }
  if (status === 'Leave') {
    return `${studentName}'s leave for ${formattedDate} has been approved.`;
  }
  return `Your attendance for ${formattedDate} has been marked as ${status}.`;
}
