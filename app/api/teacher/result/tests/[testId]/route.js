import { NextResponse } from 'next/server';
import { supabase } from '@/utils/supabaseClient';
import { authenticateUser, unauthorized } from '@/lib/auth';
import { isTeacherAssignedToClass } from '@/utils/teacherAccess';
import { isISODate } from '@/utils/date';
import { determineStatus, calculateAverage } from '@/utils/dailyTest';

// Largest value daily_test.max_marks (numeric(5, 2)) can hold
const MAX_MARKS_LIMIT = 999.99;

function fail(message, status) {
  return NextResponse.json({ success: false, message }, { status });
}

// Positive integer from a path/body value, or 0 when it is not one
function toId(value) {
  return /^\d+$/.test(String(value)) ? Number(value) : 0;
}

/**
 * Load a test the teacher may change: they created it and still teach its class.
 * @returns {Promise<{ test?: object, response?: NextResponse }>} the test, or the error response to send
 */
async function loadOwnTest(testId, teacherId, action) {
  const { data: test, error } = await supabase
    .from('daily_test')
    .select('test_id, classroom_id, subject_id, is_declared, created_by')
    .eq('test_id', testId)
    .maybeSingle();
  if (error) throw error;
  if (!test) return { response: fail('Test not found', 404) };
  if (Number(test.created_by) !== Number(teacherId)) {
    return { response: fail(`You can only ${action} tests you created`, 403) };
  }
  if (!(await isTeacherAssignedToClass(teacherId, test.classroom_id))) {
    return { response: fail('You are not assigned to this class', 403) };
  }
  return { test };
}

// ---------------------------------------------------------------------------
// PUT  /teacher/result/tests/[testId] – edit a test the teacher created.
// Send only the fields to change: title, subject, date, maxMarks.
// ---------------------------------------------------------------------------
export async function PUT(req, { params }) {
  const auth = await authenticateUser(req);
  if (!auth.authenticated) return unauthorized();
  if (auth.user.role !== 'teacher') return fail('Access denied. User is not a teacher.', 403);
  const teacherId = auth.user.teacherId;

  const { testId } = await params;
  if (!toId(testId)) return fail('Invalid testId', 400);

  const body = await req.json().catch(() => ({}));
  const { title, subject, date, maxMarks } = body || {};
  if ([title, subject, date, maxMarks].every(v => v === undefined)) {
    return fail('Send at least one of title, subject, date, maxMarks', 400);
  }

  const updates = {};
  if (title !== undefined) {
    if (title !== null && typeof title !== 'string') return fail('title must be text', 400);
    const trimmed = (title || '').trim();
    if (trimmed.length > 100) return fail('title must be at most 100 characters', 400);
    updates.name = trimmed || null;
  }
  if (subject !== undefined) {
    updates.subject_id = toId(subject);
    if (!updates.subject_id) return fail('subject must be a subject id', 400);
  }
  if (date !== undefined) {
    if (!isISODate(date)) return fail('date must be a valid date (YYYY-MM-DD)', 400);
    updates.test_date = date;
  }
  if (maxMarks !== undefined) {
    const max = typeof maxMarks === 'number' || typeof maxMarks === 'string' ? Number(maxMarks) : NaN;
    if (!(max > 0 && max <= MAX_MARKS_LIMIT)) {
      return fail(`maxMarks must be greater than 0 and at most ${MAX_MARKS_LIMIT}`, 400);
    }
    updates.max_marks = max;
  }

  try {
    const { test, response } = await loadOwnTest(testId, teacherId, 'edit');
    if (response) return response;

    const [
      { data: subj, error: subjErr },
      { data: marks, error: marksErr },
      { count: enrollmentCount, error: countErr }
    ] = await Promise.all([
      supabase
        .from('subject')
        .select('subject_id, name')
        .eq('subject_id', updates.subject_id ?? test.subject_id)
        .maybeSingle(),
      supabase
        .from('daily_test_mark')
        .select('marks_obtained, is_absent')
        .eq('test_id', testId),
      supabase
        .from('student_enrollment')
        .select('enrollment_id', { count: 'exact', head: true })
        .eq('classroom_id', test.classroom_id)
    ]);
    if (subjErr) throw subjErr;
    if (marksErr) throw marksErr;
    if (countErr) throw countErr;
    if (!subj) return fail('Subject not found', 400);

    // Marks already entered must still fit under the new maximum
    if (updates.max_marks !== undefined) {
      const highest = Math.max(0, ...marks
        .filter(m => m.marks_obtained !== null && !m.is_absent)
        .map(m => Number(m.marks_obtained)));
      if (highest > updates.max_marks) {
        return fail(`maxMarks cannot be below the highest mark already entered (${highest})`, 400);
      }
    }

    const { data: updated, error: updErr } = await supabase
      .from('daily_test')
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('test_id', testId)
      .select('*')
      .single();
    if (updErr) {
      // daily_test is unique on (classroom_id, subject_id, test_date)
      if (updErr.code === '23505') return fail('This class already has a test for this subject on that date', 409);
      throw updErr;
    }

    return NextResponse.json({ success: true, data: {
      id: updated.test_id,
      title: updated.name || `Test #${updated.test_id}`,
      subjectId: subj.subject_id,
      subject: subj.name,
      date: updated.test_date,
      maxMarks: Number(updated.max_marks),
      status: determineStatus(updated, marks.length),
      studentsCount: enrollmentCount ?? 0,
      averageMarks: calculateAverage(marks)
    } });
  } catch (err) {
    console.error('Teacher → Result → Edit test error:', err);
    return fail('Failed to update test', 500);
  }
}

// ---------------------------------------------------------------------------
// DELETE  /teacher/result/tests/[testId] – delete a test the teacher created,
// along with any marks entered for it. Published tests cannot be deleted:
// students have already been sent those results.
// ---------------------------------------------------------------------------
export async function DELETE(req, { params }) {
  const auth = await authenticateUser(req);
  if (!auth.authenticated) return unauthorized();
  if (auth.user.role !== 'teacher') return fail('Access denied. User is not a teacher.', 403);
  const teacherId = auth.user.teacherId;

  const { testId } = await params;
  if (!toId(testId)) return fail('Invalid testId', 400);

  try {
    const { test, response } = await loadOwnTest(testId, teacherId, 'delete');
    if (response) return response;
    if (test.is_declared) return fail('Published tests cannot be deleted', 409);

    // daily_test_mark rows cascade. The is_declared filter stops a test
    // published since the check above from being deleted.
    const { data: deleted, error: delErr } = await supabase
      .from('daily_test')
      .delete()
      .eq('test_id', testId)
      .eq('is_declared', false)
      .select('test_id');
    if (delErr) throw delErr;
    if (deleted.length === 0) return fail('Published tests cannot be deleted', 409);

    return NextResponse.json({ success: true, data: { id: test.test_id, deleted: true }, message: 'Test deleted successfully' });
  } catch (err) {
    console.error('Teacher → Result → Delete test error:', err);
    return fail('Failed to delete test', 500);
  }
}
