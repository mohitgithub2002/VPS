import { NextResponse } from 'next/server';
import { verifyJWT } from '@/lib/jwt';
import { supabase } from '@/utils/supabaseClient';

// Teacher tokens are checked against the teachers table so that a password
// change, an admin reset or archiving the teacher ends their other sessions.
// The lookup is cached briefly per server instance to keep requests fast.
const TEACHER_STATE_TTL_MS = 60 * 1000;
const teacherStateCache = new Map();

async function getTeacherAuthState(teacherId) {
  const cached = teacherStateCache.get(teacherId);
  if (cached && Date.now() < cached.expiresAt) return cached.value;

  const { data, error } = await supabase
    .from('teachers')
    .select('token_version, status')
    .eq('teacher_id', teacherId)
    .maybeSingle();
  if (error) throw error;

  teacherStateCache.set(teacherId, { value: data, expiresAt: Date.now() + TEACHER_STATE_TTL_MS });
  return data;
}

/**
 * Forget the cached token state for a teacher (call after changing their
 * password, token_version or status). Other server instances catch up
 * within the cache TTL.
 * @param {number|string} teacherId
 */
export function clearTeacherAuthCache(teacherId) {
  teacherStateCache.delete(Number(teacherId));
}

export async function authenticateUser(req) {
  const authHeader = req.headers.get('Authorization');
  
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { authenticated: false, error: 'Missing or invalid authentication token' };
  }
  
  const token = authHeader.split(' ')[1];
  
  let userData;
  try {
    userData = verifyJWT(token);
  } catch (error) {
    return { authenticated: false, error: 'Invalid token' };
  }

  if (userData.role === 'teacher') {
    // Tokens issued before token_version existed carry no `tv` and count as 0
    const state = await getTeacherAuthState(Number(userData.teacherId));
    if (!state || state.status !== 'Active' || (userData.tv ?? 0) !== state.token_version) {
      return { authenticated: false, error: 'Session is no longer valid' };
    }
  }

  return { authenticated: true, user: userData };
}

export async function authenticateAdmin(req) {
  const authHeader = req.headers.get('Authorization');
  
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { authenticated: false, error: 'Missing or invalid authentication token' };
  }
  
  const token = authHeader.split(' ')[1];
  
  try {
    const userData = verifyJWT(token);
    if (userData.role !== 'admin') {
      return { authenticated: false, error: 'User is not an admin' };
    }
    return { authenticated: true, admin: userData };
  } catch (error) {
    return { authenticated: false, error: 'Invalid token' };
  }
}

export function unauthorized() {
  return NextResponse.json(
    { success: false, message: 'Unauthorized' },
    { status: 401 }
  );
}
