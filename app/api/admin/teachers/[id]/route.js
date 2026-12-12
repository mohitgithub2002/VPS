import { NextResponse } from "next/server";
import { supabase } from "@/utils/supabaseClient";
import { z } from "zod";
import { authenticateAdmin, unauthorized, clearTeacherAuthCache } from '@/lib/auth';
import { resolveSessionId, getActiveSessionId } from '@/utils/sessionHelper';
import { todayIST } from '@/utils/date';

// Validation schemas
const teacherSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  mobile: z.string().optional(),
  subject: z.string().optional(),
  address: z.string().optional(),
});

// Never select password hashes into API responses
const TEACHER_COLUMNS = 'teacher_id, name, email, mobile, subject, address, created_at, status, archived_at, must_change_password';

// Helper function to format response
const formatResponse = (data, success = true) => {
  return NextResponse.json({
    success,
    data,
    timestamp: new Date().toISOString(),
  });
};

// Helper function to format error response
const formatError = (code, message, fields) => {
  return NextResponse.json({
    success: false,
    error: {
      code,
      message,
      fields,
    },
    timestamp: new Date().toISOString(),
  }, { status: 400 });
};

// GET /api/admin/teachers/[id]?session_id=<optional> - Get teacher details with session-scoped class assignments
export async function GET(request, { params }) {
  // Authenticate the incoming request
  const auth = await authenticateAdmin(request);
  
  if (!auth.authenticated) {
    return unauthorized();
  }

  try {
    const { id } = await params;
    const teacherId = parseInt(id);

    // Resolve session: ?session_id= allows viewing any previous session's assignments.
    // Falls back to the currently active session when not provided.
    const { searchParams } = new URL(request.url);
    const requestedSessionId = searchParams.get('session_id');
    const { sessionId, session: resolvedSession } = await resolveSessionId(requestedSessionId);

    // Get teacher details
    const { data: teacher, error: teacherError } = await supabase
      .from('teachers')
      .select(TEACHER_COLUMNS)
      .eq('teacher_id', teacherId)
      .single();

    if (teacherError) throw teacherError;

    // Build the class assignment query.
    // Using classrooms!inner so only rows whose classroom belongs to the resolved session are returned.
    let classQuery = supabase
      .from('teacher_class')
      .select(`
        teacher_class_id,
        class_id,
        is_temporary,
        valid_upto,
        schedule,
        classrooms!inner (
          classroom_id,
          class,
          section,
          medium,
          session_id
        )
      `)
      .eq('teacher_id', teacherId);

    if (sessionId) {
      classQuery = classQuery.eq('classrooms.session_id', sessionId);
    }

    const { data: classes, error: classesError } = await classQuery;

    if (classesError) throw classesError;

    return formatResponse({
      ...teacher,
      session: resolvedSession
        ? {
            session_id: resolvedSession.session_id,
            session_name: resolvedSession.session_name,
            is_active: resolvedSession.is_active,
          }
        : null,
      classes: (classes || []).map(c => ({
        teacher_class_id: c.teacher_class_id,
        class_id: c.class_id,
        class: c.classrooms?.class,
        section: c.classrooms?.section,
        medium: c.classrooms?.medium,
        is_temporary: c.is_temporary,
        valid_upto: c.valid_upto,
        schedule: c.schedule,
      })),
    });
  } catch (error) {
    console.error('Teacher GET error:', error);
    return formatError('NOT_FOUND', 'Teacher not found');
  }
}

// PUT /api/admin/teachers/[id] - Update teacher
export async function PUT(request, { params }) {
  // Authenticate the incoming request
  const auth = await authenticateAdmin(request);
  
  if (!auth.authenticated) {
    return unauthorized();
  }

  try {
    const teacherId = await parseInt(params.id);
    const body = await request.json();

    // Validate request body
    const validatedData = teacherSchema.parse(body);

    // Update teacher
    const { error } = await supabase
      .from('teachers')
      .update(validatedData)
      .eq('teacher_id', teacherId);

    if (error) throw error;

    return formatResponse({
      id: teacherId,
      message: 'Teacher updated successfully',
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return formatError('VALIDATION_ERROR', 'Invalid input data', error.flatten());
    }
    return formatError('NOT_FOUND', 'Teacher not found');
  }
}

// Rows that tie a teacher to school records. A teacher with any of these is
// archived instead of deleted so the history (and their uploaded study
// resources, which would cascade) is kept.
const TEACHER_HISTORY = [
  ['teacher_class', 'teacher_id'],
  ['attendance', 'teacher_id'],
  ['daily_test', 'created_by'],
  ['daily_test_mark', 'updated_by'],
  ['exam_mark', 'updated_by'],
  ['diary_entries', 'teacher_id'],
  ['study_resources', 'teacher_id'],
];

async function teacherHasHistory(teacherId) {
  const results = await Promise.all(
    TEACHER_HISTORY.map(([table, column]) =>
      supabase.from(table).select(column).eq(column, teacherId).limit(1)
    )
  );
  for (const { data, error } of results) {
    if (error) throw error;
    if (data.length > 0) return true;
  }
  return false;
}

// DELETE /api/admin/teachers/[id] - Delete or archive teacher
// - 409 while the teacher still has current classes in the active session
// - archived (status = 'Archived', signed out everywhere) when they have
//   any attendance, marks, tests, diary notes, resources or past classes
// - deleted when there is no related data
export async function DELETE(request, { params }) {
  // Authenticate the incoming request
  const auth = await authenticateAdmin(request);
  
  if (!auth.authenticated) {
    return unauthorized();
  }

  try {
    const { id } = await params;
    const teacherId = parseInt(id, 10);

    const { data: teacher, error: teacherError } = await supabase
      .from('teachers')
      .select('teacher_id, status, token_version')
      .eq('teacher_id', teacherId)
      .maybeSingle();
    if (teacherError) throw teacherError;
    if (!teacher) {
      return NextResponse.json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Teacher not found' },
        timestamp: new Date().toISOString(),
      }, { status: 404 });
    }
    if (teacher.status === 'Archived') {
      return formatResponse({ id: teacherId, mode: 'archived', message: 'Teacher is already archived' });
    }

    // Only current classes block deletion: active session, not expired.
    // Old-session and expired rows are history and never showed in the
    // admin panel, so they used to block deletion with no way to remove them.
    const activeSessionId = await getActiveSessionId();
    let activeQuery = supabase
      .from('teacher_class')
      .select('class_id, valid_upto, classrooms!inner(class, section, medium, session_id)')
      .eq('teacher_id', teacherId)
      .or(`valid_upto.is.null,valid_upto.gte.${todayIST()}`);
    if (activeSessionId) activeQuery = activeQuery.eq('classrooms.session_id', activeSessionId);
    const { data: activeClasses, error: activeError } = await activeQuery;
    if (activeError) throw activeError;

    if (activeClasses.length > 0) {
      return NextResponse.json({
        success: false,
        error: {
          code: 'CONFLICT',
          message: 'Remove the teacher from their current classes before deleting',
          fields: {
            classes: activeClasses.map(c => ({
              class_id: c.class_id,
              class: c.classrooms.class,
              section: c.classrooms.section,
              medium: c.classrooms.medium,
            })),
          },
        },
        timestamp: new Date().toISOString(),
      }, { status: 409 });
    }

    if (!(await teacherHasHistory(teacherId))) {
      const { error: deleteError } = await supabase
        .from('teachers')
        .delete()
        .eq('teacher_id', teacherId);

      if (!deleteError) {
        clearTeacherAuthCache(teacherId);
        return formatResponse({ id: teacherId, mode: 'deleted', message: 'Teacher deleted successfully' });
      }
      // 23503 = still referenced by a table not in TEACHER_HISTORY: archive instead
      if (deleteError.code !== '23503') throw deleteError;
    }

    // Archive: keep all records, block sign-in, end every session
    const { error: archiveError } = await supabase
      .from('teachers')
      .update({
        status: 'Archived',
        archived_at: new Date().toISOString(),
        token_version: teacher.token_version + 1,
      })
      .eq('teacher_id', teacherId);
    if (archiveError) throw archiveError;
    clearTeacherAuthCache(teacherId);

    return formatResponse({
      id: teacherId,
      mode: 'archived',
      message: 'Teacher has records (attendance, marks, classes, etc.) so they were archived: they can no longer sign in and their records are kept',
    });
  } catch (error) {
    console.error('Teacher DELETE error:', error);
    return NextResponse.json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to delete teacher', details: error?.message },
      timestamp: new Date().toISOString(),
    }, { status: 500 });
  }
}
