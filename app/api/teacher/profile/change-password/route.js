/**
 * Teacher Change Password API Route
 *
 * POST /api/teacher/profile/change-password
 *
 * Request Body:
 *   { "currentPassword": string, "newPassword": string (min 6 chars) }
 *
 * Changing the password logs the teacher out on every other device. The
 * response carries a fresh token for the device that made the change.
 *
 * Response:
 *   - 200: { success, message, data: { token } }
 *   - 400: Missing fields, weak password or wrong current password
 *   - 401: Unauthorized
 *   - 403: Not a teacher
 *   - 500: Server error
 */

import { NextResponse } from 'next/server';
import { supabase } from '@/utils/supabaseClient';
import { authenticateUser, unauthorized, clearTeacherAuthCache } from '@/lib/auth';
import { signTeacherToken } from '@/lib/jwt';
import bcrypt from 'bcryptjs';

const MIN_PASSWORD_LENGTH = 6;

function badRequest(message) {
  return NextResponse.json({ success: false, message }, { status: 400 });
}

export async function POST(req) {
  // Authenticate teacher
  const auth = await authenticateUser(req);
  if (!auth.authenticated) {
    return unauthorized();
  }
  if (auth.user.role !== 'teacher') {
    return NextResponse.json(
      { success: false, message: 'Access denied. User is not a teacher.' },
      { status: 403 }
    );
  }
  const teacherId = auth.user.teacherId;
  try {
    const { currentPassword, newPassword } = await req.json();
    if (!currentPassword || !newPassword) {
      return badRequest('Current password and new password are required');
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      return badRequest(`New password must be at least ${MIN_PASSWORD_LENGTH} characters long`);
    }
    if (newPassword === currentPassword) {
      return badRequest('New password must be different from the current password');
    }

    const { data: teacher, error: fetchError } = await supabase
      .from('teachers')
      .select('teacher_id, name, email, password, token_version')
      .eq('teacher_id', teacherId)
      .single();
    if (fetchError) throw fetchError;

    if (!teacher.password || !await bcrypt.compare(currentPassword, teacher.password)) {
      return badRequest('Current password is incorrect');
    }

    // Save the new password and bump token_version so every existing
    // token (other phones, anyone who knew the old password) stops working
    const hashedPassword = await bcrypt.hash(newPassword, 10);
    const { data: updated, error: updateError } = await supabase
      .from('teachers')
      .update({
        password: hashedPassword,
        token_version: teacher.token_version + 1,
        must_change_password: false
      })
      .eq('teacher_id', teacherId)
      .eq('token_version', teacher.token_version)
      .select('teacher_id, name, email, token_version');
    if (updateError) throw updateError;

    if (!updated || updated.length === 0) {
      return NextResponse.json(
        { success: false, message: 'Password was changed from another device. Please sign in again.' },
        { status: 409 }
      );
    }
    clearTeacherAuthCache(teacherId);

    return NextResponse.json({
      success: true,
      message: 'Password changed successfully',
      data: { token: signTeacherToken(updated[0]) }
    });
  } catch (error) {
    console.error('Teacher change password API error:', error);
    return NextResponse.json(
      { success: false, message: 'Failed to change password' },
      { status: 500 }
    );
  }
}
