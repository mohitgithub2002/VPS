import { NextResponse } from 'next/server';
import { supabase } from '@/utils/supabaseClient';
import { authenticateUser, unauthorized } from '@/lib/auth';
import { findTestEnrollmentId } from '@/utils/examRoster';

export async function PUT(req, { params }) {
  const auth = await authenticateUser(req);
  if (!auth.authenticated) return unauthorized();
  if (auth.user.role !== 'teacher') {
    return NextResponse.json({ success: false, message: 'Access denied. User is not a teacher.' }, { status: 403 });
  }

  const teacherId = auth.user.teacherId;
  const { testId, studentId } = await params;
  if (!testId || !studentId) {
    return NextResponse.json({ success: false, message: 'Missing path parameters' }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));
  const { marks, isAbsent } = body || {};
  
  // Validate that either marks or isAbsent is provided
  if (marks === undefined && isAbsent === undefined) {
    return NextResponse.json({ success: false, message: 'Either "marks" or "isAbsent" field is required' }, { status: 400 });
  }
  
  // If marking as absent, marks should be null
  const finalMarks = isAbsent ? null : marks;

  try {
    // Fetch test details
    const { data: test } = await supabase
      .from('daily_test')
      .select('classroom_id, max_marks, is_declared')
      .eq('test_id', testId)
      .maybeSingle();
    if (!test) return NextResponse.json({ success: false, message: 'Test not found' }, { status: 404 });
    

    // Verify teacher assignment
    const { data: tc } = await supabase
      .from('teacher_class')
      .select('teacher_id')
      .eq('teacher_id', teacherId)
      .eq('class_id', test.classroom_id)
      .maybeSingle();
    if (!tc) return NextResponse.json({ success: false, message: 'You are not assigned to this class' }, { status: 403 });

    // Find enrollment id (existing mark row first, so students who moved
    // section after the test can still be graded)
    const enrollmentId = await findTestEnrollmentId(testId, test.classroom_id, studentId);
    if (!enrollmentId) {
      return NextResponse.json({ success: false, message: 'Student not enrolled in this class' }, { status: 404 });
    }

    // Upsert mark row
    const { data: upserted, error: upErr } = await supabase
      .from('daily_test_mark')
      .upsert({
        test_id: testId,
        enrollment_id: enrollmentId,
        marks_obtained: finalMarks,
        is_absent: isAbsent || false,
        updated_by: teacherId,
        updated_at: new Date().toISOString()
      }, { onConflict: 'test_id,enrollment_id' })
      .select('*')
      .single();
    if (upErr) throw upErr;

    return NextResponse.json({ success: true, data: {
      studentId,
      rollNo: undefined,
      name: undefined,
      marks: upserted.marks_obtained === null ? null : Number(upserted.marks_obtained),
      maxMarks: Number(test.max_marks),
      isAbsent: upserted.is_absent || false
    } });
  } catch (err) {
    console.error('Teacher → Result → Update test mark error:', err);
    return NextResponse.json({ success: false, message: 'Failed to update marks' }, { status: 500 });
  }
}
