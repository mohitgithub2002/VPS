/**
 * @path /api/admin/teachers/[id]/restore
 * @fileoverview Restore an archived teacher so they can sign in again.
 * Their old sessions stay invalid; they sign in with their existing password.
 */

import { NextResponse } from 'next/server';
import { supabase } from '@/utils/supabaseClient';
import { authenticateAdmin, unauthorized, clearTeacherAuthCache } from '@/lib/auth';

// POST /api/admin/teachers/[id]/restore
export async function POST(request, { params }) {
  const auth = await authenticateAdmin(request);
  if (!auth.authenticated) {
    return unauthorized();
  }

  try {
    const { id } = await params;
    const teacherId = parseInt(id, 10);

    const { data: restored, error } = await supabase
      .from('teachers')
      .update({ status: 'Active', archived_at: null })
      .eq('teacher_id', teacherId)
      .select('teacher_id');
    if (error) throw error;

    if (!restored || restored.length === 0) {
      return NextResponse.json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Teacher not found' },
        timestamp: new Date().toISOString(),
      }, { status: 404 });
    }
    clearTeacherAuthCache(teacherId);

    return NextResponse.json({
      success: true,
      data: { id: teacherId, message: 'Teacher restored successfully' },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Teacher restore error:', error);
    return NextResponse.json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to restore teacher' },
      timestamp: new Date().toISOString(),
    }, { status: 500 });
  }
}
