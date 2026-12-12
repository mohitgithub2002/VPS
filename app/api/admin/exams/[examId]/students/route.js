import { NextResponse } from 'next/server';
import { supabase } from '@/utils/supabaseClient';
import { authenticateAdmin, unauthorized } from '@/lib/auth';
import { compareByName } from '@/utils/roster';
import { addEnrollmentToExam } from '@/utils/examRoster';

function ok(body, status = 200) {
  return NextResponse.json({ success: true, ...body, timestamp: new Date().toISOString() }, { status });
}
function err(code, message, status = 400, details) {
  return NextResponse.json({ success: false, error: { code, message, details }, timestamp: new Date().toISOString() }, { status });
}

// GET /api/admin/exams/[examId]/students
// List only students who are NOT in the exam_mark table for that exam
export async function GET(req, { params }) {
  const auth = await authenticateAdmin(req);
  if (!auth.authenticated) return unauthorized();
  const { examId } = await params;
  if (!examId) return err('EXAM_NOT_FOUND', 'Exam not found', 404);

  try {
    // Get exam details to get classroom_id and session_id
    const { data: exam, error: examError } = await supabase
      .from('exam')
      .select('exam_id, classroom_id, session_id, is_declared')
      .eq('exam_id', examId)
      .maybeSingle();
    
    if (examError) return err('INTERNAL_ERROR', 'Failed to fetch exam', 500);
    if (!exam) return err('EXAM_NOT_FOUND', 'Exam not found', 404);

    // Get all enrollment_ids that already have entries in exam_mark for this exam
    const { data: examMarks, error: marksError } = await supabase
      .from('exam_mark')
      .select('enrollment_id')
      .eq('exam_id', examId);

    if (marksError) return err('INTERNAL_ERROR', 'Failed to fetch exam marks', 500);

    // Get set of enrollment_ids that are already in exam_mark
    const enrollmentIdsWithMarks = new Set((examMarks || []).map(m => m.enrollment_id));

    // Get all students enrolled in this classroom for this session
    const { data: enrollments, error: enrollmentError } = await supabase
      .from('student_enrollment')
      .select(`
        enrollment_id,
        roll_no,
        students!inner(
          student_id,
          name,
          status
        )
      `)
      .neq('students.status', 'Archived')
      .eq('classroom_id', exam.classroom_id)
      .eq('session_id', exam.session_id);

    if (enrollmentError) return err('INTERNAL_ERROR', 'Failed to fetch students', 500);

    // Filter to only include students who are NOT in exam_mark, sorted A→Z
    const studentsNotInExam = (enrollments || [])
      .filter(enrollment => !enrollmentIdsWithMarks.has(enrollment.enrollment_id))
      .map(enrollment => ({
        enrollmentId: enrollment.enrollment_id,
        studentId: enrollment.students?.student_id || null,
        studentName: enrollment.students?.name || null,
        rollNo: enrollment.roll_no
      }))
      .sort((a, b) => compareByName({ name: a.studentName, rollNo: a.rollNo }, { name: b.studentName, rollNo: b.rollNo }));

    return ok({ 
      data: { 
        students: studentsNotInExam,
        totalStudents: studentsNotInExam.length
      }, 
      message: 'Students not in exam retrieved successfully' 
    });
  } catch (e) {
    console.error('GET students error:', e);
    return err('INTERNAL_SERVER_ERROR', 'Unexpected error', 500);
  }
}

// POST /api/admin/exams/[examId]/students
// Add a student to exam_mark table for all subjects in that exam
export async function POST(req, { params }) {
  const auth = await authenticateAdmin(req);
  if (!auth.authenticated) return unauthorized();
  const { examId } = await params;
  if (!examId) return err('EXAM_NOT_FOUND', 'Exam not found', 404);

  try {
    const body = await req.json();
    const { enrollmentId } = body || {};

    if (!enrollmentId) {
      return err('VALIDATION_ERROR', 'enrollmentId is required', 400);
    }

    // Get exam details
    const { data: exam, error: examError } = await supabase
      .from('exam')
      .select('exam_id, classroom_id, session_id, is_declared')
      .eq('exam_id', examId)
      .maybeSingle();
    
    if (examError) return err('INTERNAL_ERROR', 'Failed to fetch exam', 500);
    if (!exam) return err('EXAM_NOT_FOUND', 'Exam not found', 404);


    // Add one empty mark row per exam subject the student doesn't have yet
    let result;
    try {
      result = await addEnrollmentToExam(examId, Number(enrollmentId));
    } catch (insertError) {
      console.error('Insert error:', insertError);
      return err('INTERNAL_ERROR', 'Failed to add student to exam marks', 500, insertError.message);
    }

    if (!result.hasSubjects) {
      return err('NO_SUBJECTS', 'No subjects found for this exam. Please add subjects first.', 404);
    }
    if (result.added.length === 0) {
      return err('ALREADY_EXISTS', 'Student already has entries for all subjects in this exam', 409);
    }
    const subjectsToAdd = result.added.map(({ subjectId, maxMarks }) => [subjectId, maxMarks]);

    // Get subject names
    const subjectIds = subjectsToAdd.map(([subjectId]) => subjectId);
    let subjectNamesMap = new Map();
    if (subjectIds.length > 0) {
      const { data: subjects } = await supabase
        .from('subject')
        .select('subject_id, name')
        .in('subject_id', subjectIds);
      
      if (subjects) {
        subjects.forEach(s => {
          subjectNamesMap.set(s.subject_id, s.name);
        });
      }
    }

    return ok({
      data: {
        enrollmentId,
        examId,
        addedSubjects: subjectsToAdd.map(([subjectId, maxMarks]) => ({
          subjectId,
          subjectName: subjectNamesMap.get(subjectId) || `Subject ${subjectId}`,
          maxMarks
        })),
        totalAdded: subjectsToAdd.length
      },
      message: `Student added to exam marks for ${subjectsToAdd.length} subject(s)`
    });
  } catch (e) {
    console.error('POST add student error:', e);
    return err('INTERNAL_SERVER_ERROR', 'Unexpected error', 500);
  }
}

