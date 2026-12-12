/**
 * @path /api/admin/students
 * @fileoverview API routes for managing student data in the school management system
 * Handles CRUD operations for student records using Supabase as the database
 */

import { supabase } from "@/utils/supabaseClient";
import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { authenticateAdmin, unauthorized } from '@/lib/auth';
import { getActiveSessionId } from '@/utils/sessionHelper';
import { findClassroom } from '@/utils/studentTransfer';

/**
 * POST endpoint to create a new student
 * @param {Request} req - The HTTP request object containing student data
 * @returns {Promise<NextResponse>} JSON response with created student data or error
 */
export async function POST(req) {
    // Authenticate the incoming request
    const auth = await authenticateAdmin(req);
    
    if (!auth.authenticated) {
        return unauthorized();
    }

    try {
        const data = await req.json();

        // Validate required fields
        if (!data.name || !data.email || !data.mobile || !data.dob || !data.address || !data.class || !data.section) {
            return NextResponse.json(
                { error: 'Missing required fields' },
                { status: 400 }
            );
        }

        if (!['Hindi', 'English'].includes(data.medium)) {
            return NextResponse.json(
                { error: 'Medium must be Hindi or English' },
                { status: 400 }
            );
        }

        // The student is enrolled in the active session's classroom for this
        // class + section + medium; fail clearly if it hasn't been created
        const activeSessionId = await getActiveSessionId();
        const classroom = activeSessionId
            ? await findClassroom(activeSessionId, String(data.class), String(data.section), data.medium)
            : null;
        if (!classroom) {
            return NextResponse.json(
                { error: `Class ${data.class}-${data.section} (${data.medium} medium) does not exist in the active session` },
                { status: 422 }
            );
        }

        // Hash the password using bcrypt
        const hashedPassword = await bcrypt.hash(data.password, 10);

        // Call register_student RPC function with parameters in the correct order
        const { data: student, error } = await supabase
            .rpc('register_student', {
                p_mobile: data.mobile,
                p_password: hashedPassword,
                p_name: data.name,
                p_father_name: data.fatherName,
                p_mother_name: data.motherName,
                p_gender: data.gender,
                p_date_of_birth: data.dob,
                p_email: data.email,
                p_address: data.address,
                p_class: data.class,
                p_section: data.section,
                p_medium: data.medium,
                p_admission_date: data.addmissionDate || new Date().toISOString().split('T')[0]
                
            });

        if (error) {
            return NextResponse.json(
                { error: error.message },
                { status: 500 }
            );
        }

        return NextResponse.json(
            { message: 'Student registered successfully', student },
            { status: 201 }
        );

    } catch (error) {
        return NextResponse.json(
            { error: 'Internal Server Error' },
            { status: 500 }
        );
    }
}

// Values of the student_status enum
const STUDENT_STATUSES = ['Active', 'Paused', 'Left', 'Passed Out', 'Archived'];

/**
 * Parse the `status` query parameter of the student list.
 * - omitted: every status except Archived (students deleted by an admin)
 * - "all": no status filter
 * - one or more comma-separated statuses, e.g. "Archived" or "Active,Paused"
 *   (case-insensitive)
 * @param {string|null} value
 * @returns {{ filter: undefined | 'all' | string[], error?: string }}
 */
function parseStatusParam(value) {
    if (!value || !value.trim()) return { filter: undefined };
    if (value.trim().toLowerCase() === 'all') return { filter: 'all' };

    const statuses = [];
    for (const part of value.split(',')) {
        const match = STUDENT_STATUSES.find(s => s.toLowerCase() === part.trim().toLowerCase());
        if (!match) {
            return { error: `Invalid status "${part.trim()}". Use one or more of: ${STUDENT_STATUSES.join(', ')}, or "all"` };
        }
        if (!statuses.includes(match)) statuses.push(match);
    }
    return { filter: statuses };
}

/**
 * Apply a parsed status filter (see parseStatusParam) to a students query.
 */
function applyStatusFilter(query, statusFilter) {
    if (statusFilter === 'all') return query;
    if (statusFilter) return query.in('status', statusFilter);
    return query.neq('status', 'Archived');
}

/**
 * Retrieves all students from the database
 * @param {string} sessionId - Optional session ID to filter students
 * @param {string} medium - Optional medium to filter students
 * @param {string} search - Optional search term to filter students
 * @param {number} page - Page number for pagination
 * @param {number} limit - Number of items per page
 * @param {undefined|'all'|string[]} statusFilter - Parsed `status` query parameter (see parseStatusParam)
 * @returns {Promise<Object>} Supabase query result containing all students
 */
async function getAllStudents(sessionId, medium, search, page = 1, limit = 10, statusFilter) {
    const offset = (page - 1) * limit;
    
    let query = supabase
        .from('students')
        .select(`
            student_id,
            name,
            father_name,
            mother_name,
            gender,
            date_of_birth,
            email,
            mobile,
            address,
            status,
            medium,
            created_at,
            student_enrollment!inner(
                enrollment_id,
                roll_no,
                admission_date,
                session_id,
                sessions!inner(
                    session_id,
                    session_name,
                    start_date,
                    end_date
                ),
                classrooms!inner(
                    classroom_id,
                    class,
                    section
                )
            )
        `, { count: 'exact' });
    query = applyStatusFilter(query, statusFilter);

    if (sessionId) {
        query = query.eq('student_enrollment.session_id', sessionId);
    }
    
    if (medium) {
        query = query.eq('medium', medium);
    }

    // Add search functionality
    if (search && search.trim()) {
        const searchTerm = search.trim();
        query = query.or(`name.ilike.%${searchTerm}%,mobile.ilike.%${searchTerm}%,father_name.ilike.%${searchTerm}%`);
    }

    return query.range(offset, offset + limit - 1);
}

/**
 * Retrieves students filtered by class
 * @param {string} className - The class name to filter students
 * @param {string} sessionId - The session ID to filter students
 * @param {string} medium - The medium to filter students
 * @param {string} search - Optional search term to filter students
 * @param {number} page - Page number for pagination
 * @param {number} limit - Number of items per page
 * @param {undefined|'all'|string[]} statusFilter - Parsed `status` query parameter (see parseStatusParam)
 * @returns {Promise<Object>} Supabase query result containing filtered students
 */
async function getStudentsByClass(className, sessionId, medium, search, page = 1, limit = 20, statusFilter) {
    const offset = (page - 1) * limit;
    
    let query = supabase
        .from('students')
        .select(`
            student_id,
            name,
            father_name,
            mother_name,
            gender,
            date_of_birth,
            email,
            mobile,
            address,
            status,
            medium,
            created_at,
            student_enrollment!inner(
                enrollment_id,
                roll_no,
                admission_date,
                session_id,
                sessions!inner(
                    session_id,
                    session_name,
                    start_date,
                    end_date
                ),
                classrooms!inner(
                    classroom_id,
                    class,
                    section
                )
            )
        `, { count: 'exact' })
        .eq('student_enrollment.classrooms.class', className);
    query = applyStatusFilter(query, statusFilter);

    if (sessionId) {
        query = query.eq('student_enrollment.session_id', sessionId);
    }
    
    if (medium) {
        query = query.eq('medium', medium);
    }

    // Add search functionality
    if (search && search.trim()) {
        const searchTerm = search.trim();
        query = query.or(`name.ilike.%${searchTerm}%,mobile.ilike.%${searchTerm}%,father_name.ilike.%${searchTerm}%`);
    }

    return query.range(offset, offset + limit - 1);
}

/**
 * Retrieves students filtered by class and section
 * @param {string} className - The class name to filter students
 * @param {string} section - The section to filter students
 * @param {string} sessionId - The session ID to filter students
 * @param {string} medium - The medium to filter students
 * @param {string} search - Optional search term to filter students
 * @param {number} page - Page number for pagination
 * @param {number} limit - Number of items per page
 * @param {undefined|'all'|string[]} statusFilter - Parsed `status` query parameter (see parseStatusParam)
 * @returns {Promise<Object>} Supabase query result containing filtered students
 */
async function getStudentsByClassAndSection(className, section, sessionId, medium, search, page = 1, limit = 20, statusFilter) {
    const offset = (page - 1) * limit;
    
    let query = supabase
        .from('students')
        .select(`
            student_id,
            name,
            father_name,
            mother_name,
            gender,
            date_of_birth,
            email,
            mobile,
            address,
            status,
            medium,
            created_at,
            student_enrollment!inner(
                enrollment_id,
                roll_no,
                admission_date,
                session_id,
                sessions!inner(
                    session_id,
                    session_name,
                    start_date,
                    end_date
                ),
                classrooms!inner(
                    classroom_id,
                    class,
                    section
                )
            )
        `, { count: 'exact' })
        .eq('student_enrollment.classrooms.class', className)
        .eq('student_enrollment.classrooms.section', section);
    query = applyStatusFilter(query, statusFilter);

    if (sessionId) {
        query = query.eq('student_enrollment.session_id', sessionId);
    }
    
    if (medium) {
        query = query.eq('medium', medium);
    }

    // Add search functionality
    if (search && search.trim()) {
        const searchTerm = search.trim();
        query = query.or(`name.ilike.%${searchTerm}%,mobile.ilike.%${searchTerm}%,father_name.ilike.%${searchTerm}%`);
    }

    return query.range(offset, offset + limit - 1);
}

/**
 * Retrieves a single student by class and roll number
 * @param {string} className - The class name to filter student
 * @param {string} rollNo - The roll number of the student
 * @param {string} sessionId - The session ID to filter student
 * @param {string} medium - The medium to filter student
 * @param {undefined|'all'|string[]} statusFilter - Parsed `status` query parameter (see parseStatusParam)
 * @returns {Promise<Object>} Supabase query result containing single student data
 */
async function getStudentByClassAndRollNo(className, rollNo, sessionId, medium, statusFilter) {
    let query = supabase
        .from('students')
        .select(`
            student_id,
            name,
            father_name,
            mother_name,
            gender,
            date_of_birth,
            email,
            mobile,
            address,
            status,
            medium,
            created_at,
            student_enrollment!inner(
                enrollment_id,
                roll_no,
                admission_date,
                session_id,
                sessions!inner(
                    session_id,
                    session_name,
                    start_date,
                    end_date
                ),
                classrooms!inner(
                    classroom_id,
                    class,
                    section
                )
            )
        `, { count: 'exact' })
        .eq('student_enrollment.classrooms.class', className)
        .eq('student_enrollment.roll_no', rollNo);
    query = applyStatusFilter(query, statusFilter);

    if (sessionId) {
        query = query.eq('student_enrollment.session_id', sessionId);
    }
    
    if (medium) {
        query = query.eq('medium', medium);
    }

    return query.single();
}

/**
 * Retrieves a single student by roll number
 * @param {string} rollNo - The roll number of the student
 * @param {undefined|'all'|string[]} statusFilter - Parsed `status` query parameter (see parseStatusParam)
 * @returns {Promise<Object>} Supabase query result containing single student data
 */
async function getStudentByRollNo(rollNo, statusFilter) {
    const query = supabase
        .from('students')
        .select(`
            student_id,
            name,
            father_name,
            mother_name,
            gender,
            date_of_birth,
            email,
            mobile,
            address,
            status,
            medium,
            created_at,
            student_enrollment!inner(
                enrollment_id,
                roll_no,
                admission_date,
                session_id,
                sessions!inner(
                    session_id,
                    session_name,
                    start_date,
                    end_date
                ),
                classrooms!inner(
                    classroom_id,
                    class,
                    section
                )
            )
        `, { count: 'exact' })
        .eq('student_enrollment.roll_no', rollNo);
    return await applyStatusFilter(query, statusFilter).single();
}

/**
 * GET endpoint to retrieve student data with optional filters
 * Supports following query parameters:
 * - class: Filter students by class
 * - section: Filter students by section (requires class parameter)
 * - rollNo: Get specific student by roll number
 * - sessionId: Filter students by academic session ID
 * - medium: Filter students by medium
 * - search: Search term to filter students by name, roll number, email, mobile, etc.
 * - status: Student status. Omitted = everyone except Archived; "all" = every
 *   status; or one or more comma-separated values, e.g. "Archived" or
 *   "Active,Paused" (Active, Paused, Left, Passed Out, Archived)
 * - page: Page number for pagination
 * - limit: Number of items per page
 * 
 * @param {Request} req - The HTTP request object containing query parameters
 * @returns {Promise<NextResponse>} JSON response with filtered student data or error
 */
export async function GET(req) {
    // Authenticate the incoming request
    const auth = await authenticateAdmin(req);
    
    if (!auth.authenticated) {
        return unauthorized();
    }

    // Extract query parameters from URL (outside the try so the error
    // response below can echo them)
    const { searchParams } = new URL(req.url);
    const className = searchParams.get('class') || searchParams.get('className');
    const section = searchParams.get('section');
    const rollNo = searchParams.get('rollNo');
    const medium = searchParams.get('medium');
    const search = searchParams.get('search');
    const status = searchParams.get('status');
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '50');
    let sessionId = searchParams.get('sessionId');

    const { filter: statusFilter, error: statusError } = parseStatusParam(status);
    if (statusError) {
        return NextResponse.json(
            { success: false, error: statusError },
            { status: 400 }
        );
    }

    try {
        // Resolve session: use provided sessionId, or auto-resolve to active session
        if (!sessionId) {
            sessionId = await getActiveSessionId();
        }

        let result;

        // Determine which query to execute based on provided parameters
        if (rollNo) {
            if (className) {
                result = await getStudentByClassAndRollNo(className, rollNo, sessionId, medium, statusFilter);
            } else {
                result = await getStudentByRollNo(rollNo, statusFilter);
            }
            
            // Handle the case when no student is found
            if (result.error && result.error.code === 'PGRST116') {
                return NextResponse.json(
                    { error: 'Student not found' },
                    { status: 404 }
                );
            }
        } else if (className && section) {
            result = await getStudentsByClassAndSection(className, section, sessionId, medium, search, page, limit, statusFilter);
        } else if (className) {
            result = await getStudentsByClass(className, sessionId, medium, search, page, limit, statusFilter);
        } else {
            result = await getAllStudents(sessionId, medium, search, page, limit, statusFilter);
        }

        const { data, error, count } = result;

        // Handle database query errors
        if (error) {
            return NextResponse.json(
                { error: error.message },
                { status: 500 }
            );
        }

        // Transform the data to match the required response format
        const transformedData = Array.isArray(data) 
            ? data.map(student => {
                const enrollment = student.student_enrollment?.[0] || {};
                const classroom = enrollment.classrooms || {};
                const session = enrollment.sessions || {};
                
                return {
                    id: student.student_id,
                    name: student.name,
                    class: classroom.class || '',
                    section: classroom.section || '',
                    rollNo: enrollment.roll_no || '',
                    gender: student.gender,
                    fatherName: student.father_name,
                    motherName: student.mother_name,
                    dob: student.date_of_birth,
                    address: student.address,
                    mobile: student.mobile,
                    email: student.email,
                    status: student.status,
                    admissionDate: enrollment.admission_date,
                    medium: student.medium
                };
            })
            : data ? [{
                id: data.student_id,
                name: data.name,
                class: data.student_enrollment[0].classrooms.class,
                section: data.student_enrollment[0].classrooms.section,
                rollNo: data.student_enrollment[0].roll_no,
                gender: data.gender,
                fatherName: data.father_name,
                motherName: data.mother_name,
                dob: data.date_of_birth,
                address: data.address,
                mobile: data.mobile,
                email: data.email,
                status: data.status,
                admissionDate: data.student_enrollment[0].admission_date,
                medium: data.medium
            }] : [];

        // Calculate pagination data
        const total = count || 0;
        const totalPages = limit > 0 ? Math.ceil(total / limit) : 0;
        const currentPage = page;
        const hasNext = currentPage < totalPages;
        const hasPrev = currentPage > 1;

        // Return successful response with student data
        return NextResponse.json({
            success: true,
            data: {
                students: transformedData,
                pagination: {
                    total,
                    pages: totalPages,
                    page: currentPage,
                    limit,
                    hasNext,
                    hasPrev
                },
                filters: {
                    class: className,
                    section: section,
                    sessionId: sessionId,
                    medium: medium,
                    search: search,
                    status: status || null
                }
            },
            timestamp: new Date().toISOString()
        }, { status: 200 });

    } catch (error) {
        // Handle unexpected errors
        console.error('Error in GET /api/admin/students:', error);
        return NextResponse.json({
            success: false,
            data: {
                students: [],
                pagination: {
                    total: 0,
                    pages: 0,
                    page: 1,
                    limit: 20,
                    hasNext: false,
                    hasPrev: false
                },
                filters: {
                    class: className,
                    section: section,
                    sessionId: sessionId,
                    medium: medium,
                    search: search,
                    status: status || null
                }
            },
            timestamp: new Date().toISOString()
        }, { status: 500 });
    }
}