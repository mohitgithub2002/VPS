/**
 * @path /api/admin/teachers/[id]/password
 * @fileoverview Admin resets a teacher's password.
 *
 * The teacher is logged out on every device and must choose a new password
 * at their next sign-in (mustChangePassword).
 *
 * Request Body:
 * {
 *   password: string (required, min 6 chars) - Temporary password for the teacher
 * }
 *
 * Response:
 * {
 *   success: boolean,
 *   data: { id: number, message: string },
 *   timestamp: string
 * }
 */

import { NextResponse } from 'next/server';
import { supabase } from '@/utils/supabaseClient';
import { authenticateAdmin, unauthorized, clearTeacherAuthCache } from '@/lib/auth';
import bcrypt from 'bcryptjs';

const MIN_PASSWORD_LENGTH = 6;

export async function PUT(req, { params }) {
  const auth = await authenticateAdmin(req);
  if (!auth.authenticated) {
    return unauthorized();
  }

  try {
    const { id } = await params;
    const teacherId = parseInt(id, 10);
    if (!teacherId) {
      return NextResponse.json({ success: false, message: 'Teacher ID is required' }, { status: 400 });
    }

    const body = await req.json();
    if (!body.password) {
      return NextResponse.json({ success: false, message: 'Password is required' }, { status: 400 });
    }
    if (body.password.length < MIN_PASSWORD_LENGTH) {
      return NextResponse.json(
        { success: false, message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long` },
        { status: 400 }
      );
    }

    const { data: teacher, error: fetchError } = await supabase
      .from('teachers')
      .select('teacher_id, token_version')
      .eq('teacher_id', teacherId)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!teacher) {
      return NextResponse.json({ success: false, message: `Teacher with ID ${teacherId} not found` }, { status: 404 });
    }

    // New password + bumped token_version: every existing session ends
    const hashedPassword = await bcrypt.hash(body.password, 10);
    const { error: updateError } = await supabase
      .from('teachers')
      .update({
        password: hashedPassword,
        token_version: teacher.token_version + 1,
        must_change_password: true
      })
      .eq('teacher_id', teacherId);
    if (updateError) throw updateError;

    clearTeacherAuthCache(teacherId);

    return NextResponse.json({
      success: true,
      data: {
        id: teacherId,
        message: 'Teacher password reset successfully. The teacher has been signed out of all devices.'
      },
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('Teacher password reset API error:', error);
    return NextResponse.json(
      { success: false, message: 'Failed to reset teacher password', timestamp: new Date().toISOString() },
      { status: 500 }
    );
  }
}
