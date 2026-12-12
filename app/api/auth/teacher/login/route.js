/**
 * @fileoverview API endpoint for teacher authentication
 * @module api/auth/teacher/login
 */

/**
 * POST /api/auth/teacher/login
 * Authenticates a teacher using employee ID and password
 * 
 * @param {Object} req - Next.js API request
 * @param {Object} req.body - Request body
 * @param {string} req.body.teacherId - Teacher's employee ID
 * @param {string} req.body.password - Teacher's password
 * 
 * @returns {Object} Response object
 * @returns {boolean} response.success - Whether the request was successful
 * @returns {Object} response.data - Response payload on success
 * @returns {string} response.data.token - JWT token for authentication
 * @returns {Object} response.data.user - User information (includes mustChangePassword)
 * @returns {number} response.status - HTTP status code
 * 
 * @throws {Error} 401 - Invalid credentials
 * @throws {Error} 403 - Account archived
 * @throws {Error} 500 - Internal server error
 */

import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { supabase } from '@/utils/supabaseClient';
import { signTeacherToken } from '@/lib/jwt';

export async function POST(req) {
  try {
    const { teacherId, password } = await req.json();

    if (!teacherId || !password) {
      return NextResponse.json(
        { success: false, data: { message: 'Employee ID and password are required' }, status: 400 },
        { status: 400 }
      );
    }

    // Query the teachers table to find the teacher with the given employee ID
    const { data: teacher, error } = await supabase
      .from('teachers')
      .select('teacher_id, name, email, mobile, subject, password, token_version, must_change_password, status')
      .eq('teacher_id', teacherId)
      .maybeSingle();

    if (error) throw error;

    // Same message for unknown ID and wrong password
    if (!teacher || !teacher.password || !await bcrypt.compare(password, teacher.password)) {
      return NextResponse.json(
        { 
          success: false, 
          data: { 
            message: 'Invalid employee ID or password' 
          },
          status: 401 
        },
        { status: 401 }
      );
    }

    // Archived teachers keep their records but can no longer sign in
    if (teacher.status !== 'Active') {
      return NextResponse.json(
        { success: false, data: { message: 'This account has been archived. Please contact the school admin.' }, status: 403 },
        { status: 403 }
      );
    }

    // Generate JWT token with teacher information
    const token = signTeacherToken(teacher);

    // Return successful response with token and user data
    return NextResponse.json({
      success: true,
      data: {
        token,
        user: {
          teacherId: teacher.teacher_id,
          name: teacher.name,
          department: teacher.subject || '',
          role: 'teacher',
          mobileNumber: teacher.mobile || '',
          // true while the teacher still uses the default password
          mustChangePassword: !!teacher.must_change_password
        }
      },
      status: 200
    });
  } catch (error) {
    console.error('Teacher login error:', error);
    
    // Return error response
    return NextResponse.json(
      { 
        success: false, 
        data: { 
          message: 'Internal server error' 
        },
        status: 500 
      },
      { status: 500 }
    );
  }
} 