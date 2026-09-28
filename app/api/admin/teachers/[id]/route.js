import { NextResponse } from "next/server";
import { supabase } from "@/utils/supabaseClient";
import { z } from "zod";
import { authenticateAdmin, unauthorized } from '@/lib/auth';
import { resolveSessionId } from '@/utils/sessionHelper';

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

// DELETE /api/admin/teachers/[id] - Delete teacher
export async function DELETE(request, { params }) {
  // Authenticate the incoming request
  const auth = await authenticateAdmin(request);
  
  if (!auth.authenticated) {
    return unauthorized();
  }

  try {
    const teacherId = parseInt(params.id);

    // Check if teacher has any active class assignments
    const { data: assignments } = await supabase
      .from('teacher_class')
      .select('teacher_class_id')
      .eq('teacher_id', teacherId)
      .limit(1);

    if (assignments && assignments.length > 0) {
      return formatError('CONFLICT', 'Cannot delete teacher with active class assignments');
    }

    // Delete teacher
    const { error } = await supabase
      .from('teachers')
      .delete()
      .eq('teacher_id', teacherId);

    if (error) throw error;

    return formatResponse({
      id: teacherId,
      message: 'Teacher deleted successfully',
    });
  } catch (error) {
    return formatError('NOT_FOUND', 'Teacher not found');
  }
} 