/**
 * Diary API Route
 * 
 * This API endpoint handles fetching diary entries for students.
 * It retrieves both personal entries specific to the student and
 * broadcast entries targeted at the student's classroom.
 * 
 * Authentication: Required (Student)
 * Method: GET
 * Query Parameters:
 *   - date (optional): Filter entries by specific date (YYYY-MM-DD format)
 *   - limit (optional): Most recent N entries to return (default 200, max 500)
 * 
 * Response:
 *   - 200: JSON with diary entries
 *   - 401: Unauthorized
 *   - 500: Server error
 */

import { NextResponse } from 'next/server';
import { supabase } from '@/utils/supabaseClient';
import { authenticateUser, unauthorized } from '@/lib/auth';

/**
 * GET handler for diary entries
 * 
 * @param {Request} req - The incoming request object
 * @returns {NextResponse} JSON response with diary entries or error
 */
export async function GET(req) {
  // Authenticate the user making the request
  const auth = await authenticateUser(req);
  
  // Return unauthorized response if authentication fails
  if (!auth.authenticated) {
    return unauthorized();
  }

  const { studentId, enrollmentId, classId } = auth.user;
  
  // Parse URL to extract query parameters
  const url = new URL(req.url);
  const date = url.searchParams.get('date');
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '200', 10) || 200, 1), 500);
  
  try {
    // Build query to fetch both personal entries and broadcast entries
    // Personal entries: entries specifically created for this student's enrollment
    // Broadcast entries: entries targeted at the student's classroom
    let query = supabase
      .from('diary_entries')
      .select(`
        entry_id,
        subject,
        content,
        created_at,
        entry_type,
        enrollment_id,
        classroom_id,
        teachers:teacher_id (
          name
        )
      `)
      // Complex OR condition to get both personal and relevant broadcast entries
      .or(`enrollment_id.eq.${enrollmentId},and(entry_type.eq.Broadcast,classroom_id.eq.${classId})`);
      
    // Apply date filter if provided in query parameters
    if (date) {
      query = query.eq('created_at', date);
    }
    
    // Fetch the most recent entries first. Ordering ascending with no limit
    // returned the oldest rows and dropped new ones once the 1000-row cap hit.
    query = query
      .order('created_at', { ascending: false })
      .order('entry_id', { ascending: false })
      .limit(limit);
    
    // Execute the query
    const { data: newestFirst, error } = await query;
    
    if (error) throw error;

    // Keep the response in ascending date order, as before
    const data = newestFirst.reverse();
    
    // Transform database entries into a cleaner response format
    // This provides a consistent API response structure
    const formattedEntries = data.map(entry => ({
      id: entry.entry_id,
      subject: entry.subject,
      content: entry.content,
      date: entry.created_at,
      entryType: entry.entry_type,
      teacher: {
        name: entry.teachers?.name || 'System'
      }
    }));

    // Return successful response with formatted entries
    return NextResponse.json({
      success: true,
      entries: formattedEntries
    });

  } catch (error) {
    // Log error for server-side debugging
    console.error('Diary API error:', error);
    
    // Return error response to client
    return NextResponse.json(
      { success: false, message: 'Failed to fetch diary entries' },
      { status: 500 }
    );
  }
}
