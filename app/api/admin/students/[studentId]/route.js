/**
 * Admin Student Details API Routes
 * --------------------------
 * This API provides endpoints for managing individual student data,
 * including retrieving details, updating, and deleting student records.
 * 
 * Authentication:
 * - Requires valid admin authentication
 * - Access restricted to authenticated administrators only
 * 
 * Response Format for GET:
 * {
 *   success: boolean,
 *   data: {
 *     id: string,
 *     name: string,
 *     class: string,
 *     section: string,
 *     ...other student details
 *     attendance: {...},
 *     fees: {...},
 *     ...
 *   },
 *   timestamp: string
 * }
 * 
 * Error Handling:
 * - Returns 401 for unauthorized access
 * - Returns 404 for non-existent student
 * - Returns 500 for server-side errors with error logging
 */

import { NextResponse } from 'next/server';
import { supabase } from '@/utils/supabaseClient';
import { authenticateAdmin, unauthorized } from '@/lib/auth';
import { resolveSessionId, getActiveSessionId } from '@/utils/sessionHelper';
import { findClassroom, transferEnrollment } from '@/utils/studentTransfer';

/**
 * GET handler for student details endpoint
 * Retrieves detailed information about a specific student
 */
export async function GET(req, { params }) {
  // Authenticate the incoming request
  const auth = await authenticateAdmin(req);
  
  if (!auth.authenticated) {
    return unauthorized();
  }

  try {
    // Await the params object
    const { studentId } = await params;
    
    if (!studentId) {
      return NextResponse.json({ 
        success: false, 
        message: "Student ID is required" 
      }, { status: 400 });
    }

    // Get student details with enrollment and classroom data
    const { data: student, error } = await supabase
      .from('students')
      .select(`
        student_id,
        name,
        father_name,
        mother_name,
        date_of_birth,
        mobile,
        email,
        address,
        gender,
        status,
        medium,
        created_at,
        nic_id,
        student_enrollment:student_enrollment(
          enrollment_id, 
          roll_no,
          admission_date,
          session_id,
          classrooms:classroom_id(
            classroom_id,
            class,
            section,
            id
          )
        )
      `)
      .eq('student_id', studentId)
      .single();
    
    if (error) {
      if (error.code === 'PGRST116') {
        return NextResponse.json({ 
          success: false, 
          message: `Student with ID ${studentId} not found`,
          status: 404
        }, { status: 404 });
      }
      throw error;
    }
    
    if (!student) {
      return NextResponse.json({ 
        success: false, 
        message: `Student with ID ${studentId} not found`,
        status: 404
      }, { status: 404 });
    }
    
    // Get additional data in parallel for the student
    // Resolve which session's enrollment to show
    const { searchParams } = new URL(req.url);
    const requestedSessionId = searchParams.get('sessionId');
    const { sessionId: resolvedSessionId } = await resolveSessionId(requestedSessionId);

    // Find the enrollment for the resolved session, fallback to first enrollment
    let enrollment = (student.student_enrollment || []).find(
      e => e.session_id === resolvedSessionId
    ) || student.student_enrollment?.[0] || {};
    const classroom = enrollment.classrooms || {};
    const sessionId = enrollment.session_id;
    const classroomId = classroom.classroom_id;
    const enrollmentId = enrollment.enrollment_id;
    // Get attendance data
    const { data: attendanceData, error: attendanceError } = await supabase
      .from('attendance')
      .select('date, status, remark')
      .eq('enrollment_id', enrollmentId)
      .order('date', { ascending: false })
      .limit(30);
    
    if (attendanceError) throw attendanceError;
    
    // Process attendance data
    let presentCount = 0;
    let absentCount = 0;
    let leaveCount = 0;
    
    attendanceData?.forEach(record => {
      if (record.status === 'Present') presentCount++;
      else if (record.status === 'Absent') absentCount++;
      else if (record.status === 'Leave') leaveCount++;
    });
    
    const totalAttendanceDays = presentCount + absentCount + leaveCount;
    const attendancePercentage = totalAttendanceDays > 0 
      ? Math.round((presentCount / totalAttendanceDays) * 1000) / 10 
      : 0;
    
    // // Get subjects for the student's class
    // const { data: subjectsData, error: subjectsError } = await supabase
    //   .from('subjects')
    //   .select('subject_name')
    //   .eq('classroom_id', classroomId);
    
    // if (subjectsError) throw subjectsError;
    
    // Get exam results for the student
    /* Commenting out results data retrieval
    const { data: resultsData, error: resultsError } = await supabase
      .from('exam_results')
      .select(`
        exam_id,
        marks,
        max_marks,
        grade,
        remarks,
        exams:exam_id(
          exam_name,
          term,
          academic_year,
          subjects:subject_id(
            subject_name
          )
        )
      `)
      .eq('student_id', studentId);
    
    if (resultsError) throw resultsError;
    */
    
    // Get fee data for the student
    /* Commenting out fees data retrieval
    const { data: feesData, error: feesError } = await supabase
      .from('fee_payments')
      .select(`
        payment_id,
        amount,
        status,
        due_date,
        payment_date,
        receipt_no,
        payment_mode,
        quarter
      `)
      .eq('student_id', studentId)
      .order('payment_date', { ascending: false });
    
    if (feesError) throw feesError;
    
    // Calculate fee summary
    let totalFees = 0;
    let paidFees = 0;
    let lastPaid = null;
    
    feesData?.forEach(fee => {
      totalFees += fee.amount;
      
      if (fee.status === 'Completed') {
        paidFees += fee.amount;
        
        if (!lastPaid || new Date(fee.payment_date) > new Date(lastPaid)) {
          lastPaid = fee.payment_date;
        }
      }
    });
    */
    
    // Transform data to match the required response format
    const transformedStudent = {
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
      medium: student.medium,
      nicId: student.nic_id,
      attendance: {
        present: presentCount,
        absent: absentCount,
        leave: leaveCount,
        percentage: attendancePercentage,
        history: attendanceData?.map(record => ({
          date: record.date,
          status: record.status.toLowerCase(),
          remark: record.remark || ''
        })) || []
      },
      /* Commenting out fees and results in response
      fees: {
        total: totalFees,
        paid: paidFees,
        due: totalFees - paidFees,
        lastPaid: lastPaid,
        history: feesData?.map(fee => ({
          id: fee.payment_id,
          amount: fee.amount,
          date: fee.payment_date || fee.due_date,
          mode: fee.payment_mode || 'Online',
          receipt: fee.receipt_no || '',
          status: fee.status,
          quarter: fee.quarter
        })) || []
      },
      subjects: subjectsData?.map(subject => subject.subject_name) || [],
      results: resultsData?.map(result => ({
        examId: result.exam_id,
        marks: result.marks,
        maxMarks: result.max_marks,
        grade: result.grade,
        remarks: result.remarks,
        examName: result.exams?.exam_name,
        term: result.exams?.term,
        academicYear: result.exams?.academic_year,
        subject: result.exams?.subjects?.subject_name
      })) || []
      */
    };

    // Return the response
    return NextResponse.json({
      success: true,
      data: transformedStudent,
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    console.error('Admin Student Details API error:', error);
    
    // Return a generic error response
    return NextResponse.json(
      { 
        success: false, 
        message: 'Failed to fetch student details',
        timestamp: new Date().toISOString()
      },
      { status: 500 }
    );
  }
}

/**
 * PUT handler for student details endpoint
 * Updates an existing student record
 */
export async function PUT(req, { params }) {
  // Authenticate the incoming request
  const auth = await authenticateAdmin(req);
  
  if (!auth.authenticated) {
    return unauthorized();
  }

  try {
    // Await the params object
    const { studentId } = await params;
    
    if (!studentId) {
      return NextResponse.json({ 
        success: false, 
        message: "Student ID is required" 
      }, { status: 400 });
    }

    // Parse request body
    const body = await req.json();

    if (body.medium && !['Hindi', 'English'].includes(body.medium)) {
      return NextResponse.json({ 
        success: false, 
        message: "Medium must be Hindi or English" 
      }, { status: 400 });
    }

    // Validate date format if provided
    if (body.dob) {
      const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
      if (!dateRegex.test(body.dob)) {
        return NextResponse.json({ 
          success: false, 
          message: "Date of birth must be in YYYY-MM-DD format" 
        }, { status: 400 });
      }
    }
    
    // Check if student exists
    const { data: existingStudent, error: checkError } = await supabase
      .from('students')
      .select('student_id')
      .eq('student_id', studentId)
      .single();
    
    if (checkError || !existingStudent) {
      return NextResponse.json({ 
        success: false, 
        message: `Student with ID ${studentId} not found`,
        status: 404
      }, { status: 404 });
    }
    
    // Current enrollment: the active session's, else the most recent one
    const activeSessionId = await getActiveSessionId();
    const { data: enrollments, error: enrollmentError } = await supabase
      .from('student_enrollment')
      .select('enrollment_id, classroom_id, session_id, created_at, classrooms:classroom_id(classroom_id, class, section, medium)')
      .eq('student_id', studentId)
      .order('created_at', { ascending: false });
    
    if (enrollmentError) throw enrollmentError;
    const enrollment = enrollments.find(e => e.session_id === activeSessionId) || enrollments[0] || null;

    // Work out the target classroom before changing anything, so a missing
    // class doesn't leave a half-applied update. The classroom decides the
    // medium the teacher app shows, so a medium-only change must move the
    // student too (it used to update students.medium only).
    let targetClassroom = null;
    if (enrollment) {
      const current = enrollment.classrooms;
      const target = {
        class: body.class ? String(body.class) : current.class,
        section: body.section ? String(body.section) : current.section,
        medium: body.medium || current.medium
      };
      const changed = target.class !== current.class || target.section !== current.section || target.medium !== current.medium;

      if (changed) {
        targetClassroom = await findClassroom(enrollment.session_id, target.class, target.section, target.medium);
        if (!targetClassroom) {
          return NextResponse.json({
            success: false,
            message: `Class ${target.class}-${target.section} (${target.medium} medium) does not exist in this session. Create the class first.`
          }, { status: 422 });
        }
        if (targetClassroom.classroom_id === enrollment.classroom_id) targetClassroom = null;
      }
    }
    
    // Prepare updates for student and enrollment
    const studentUpdates = {};
    
    // Map fields from request to database columns
    if (body.name) studentUpdates.name = body.name;
    if (body.fatherName) studentUpdates.father_name = body.fatherName;
    if (body.motherName) studentUpdates.mother_name = body.motherName;
    if (body.dob) studentUpdates.date_of_birth = body.dob;
    if (body.email !== undefined) studentUpdates.email = body.email;
    if (body.address !== undefined) studentUpdates.address = body.address;
    if (body.gender) studentUpdates.gender = body.gender;
    if (body.status) studentUpdates.status = body.status;
    if (body.medium) studentUpdates.medium = body.medium;
    if (body.nicId) studentUpdates.nic_id = body.nicId;
    if (body.caste) studentUpdates.caste = body.caste;
    if (body.sr_no) studentUpdates.sr_no = body.sr_no;
    // Keep students.medium in step with the classroom
    if (enrollment) studentUpdates.medium = (targetClassroom || enrollment.classrooms).medium;
    
    // Update student record if there are changes
    if (Object.keys(studentUpdates).length > 0) {
      const { error: updateError } = await supabase
        .from('students')
        .update(studentUpdates)
        .eq('student_id', studentId);
      
      if (updateError) throw updateError;
    }
    
    // Move the enrollment and keep exam rosters in step
    let transfer = null;
    if (targetClassroom) {
      const result = await transferEnrollment({
        enrollmentId: enrollment.enrollment_id,
        fromClassroomId: enrollment.classroom_id,
        toClassroomId: targetClassroom.classroom_id
      });
      transfer = {
        from: enrollment.classrooms,
        to: targetClassroom,
        ...result
      };
    }
    
    // Return success response
    return NextResponse.json({
      success: true,
      data: {
        id: studentId,
        message: 'Student updated successfully',
        transfer
      },
      timestamp: new Date().toISOString()
    });
    
  } catch (error) {
    console.error('Admin Student Update API error:', error);
    
    // Return a generic error response
    return NextResponse.json(
      { 
        success: false, 
        message: 'Failed to update student record',
        timestamp: new Date().toISOString()
      },
      { status: 500 }
    );
  }
}

/**
 * DELETE handler for student details endpoint
 * Archives the student when they have attendance, marks, fee or promotion
 * records (status = 'Archived', hidden from class lists); otherwise deletes
 * the student. Response data.mode is 'archived' or 'deleted'.
 */
export async function DELETE(req, { params }) {
  // Authenticate the incoming request
  const auth = await authenticateAdmin(req);
  
  if (!auth.authenticated) {
    return unauthorized();
  }

  const { studentId } = await params;
  
  if (!studentId) {
    return NextResponse.json({ 
      success: false, 
      message: "Student ID is required" 
    }, { status: 400 });
  }

  try {
    // Check if student exists
    const { data: existingStudent, error: checkError } = await supabase
      .from('students')
      .select('student_id, auth_id, status')
      .eq('student_id', studentId)
      .maybeSingle();
    
    if (checkError) throw checkError;
    if (!existingStudent) {
      return NextResponse.json({ 
        success: false, 
        message: `Student with ID ${studentId} not found`,
        status: 404
      }, { status: 404 });
    }
    if (existingStudent.status === 'Archived') {
      return deleteResponse(studentId, 'archived', 'Student is already archived');
    }

    // Students with attendance, marks, fee payments or promotion history are
    // archived, not deleted: fee_transaction has no ON DELETE CASCADE, so
    // deleting them failed, and their records must be kept anyway.
    if (!(await studentHasHistory(studentId))) {
      const { error: deleteError } = await supabase
        .from('students')
        .delete()
        .eq('student_id', studentId);

      if (!deleteError) {
        await deleteUnusedLogin(existingStudent.auth_id);
        return deleteResponse(studentId, 'deleted', 'Student deleted successfully');
      }
      // 23503 = still referenced somewhere we don't check: archive instead
      if (deleteError.code !== '23503') throw deleteError;
    }

    const { error: archiveError } = await supabase
      .from('students')
      .update({ status: 'Archived' })
      .eq('student_id', studentId);
    if (archiveError) throw archiveError;

    return deleteResponse(
      studentId,
      'archived',
      'Student has records (attendance, marks or fees) so they were archived: hidden from class lists, records kept'
    );
    
  } catch (error) {
    console.error('Admin Student Delete API error:', error);
    
    return NextResponse.json(
      { 
        success: false, 
        message: 'Failed to delete student record',
        error: { code: error?.code, details: error?.message },
        timestamp: new Date().toISOString()
      },
      { status: 500 }
    );
  }
}

function deleteResponse(studentId, mode, message) {
  return NextResponse.json({
    success: true,
    data: { id: studentId, mode, message },
    timestamp: new Date().toISOString()
  });
}

/**
 * True when the student has records that must be kept.
 * Exam rows count only once marks (or absence) were entered.
 */
async function studentHasHistory(studentId) {
  const { data: enrollments, error } = await supabase
    .from('student_enrollment')
    .select('enrollment_id')
    .eq('student_id', studentId);
  if (error) throw error;
  const ids = enrollments.map(e => e.enrollment_id);

  const checks = [
    supabase.from('promotion_history').select('promotion_id').eq('student_id', studentId).limit(1)
  ];
  if (ids.length > 0) {
    checks.push(
      supabase.from('attendance').select('attendance_id').in('enrollment_id', ids).limit(1),
      supabase.from('daily_test_mark').select('test_mark_id').in('enrollment_id', ids).limit(1),
      supabase.from('exam_summary').select('exam_id').in('enrollment_id', ids).limit(1),
      supabase.from('fee_transaction').select('transaction_id').in('enrollment_id', ids).limit(1),
      supabase.from('exam_mark').select('mark_id').in('enrollment_id', ids)
        .or('marks_obtained.not.is.null,is_absent.eq.true').limit(1)
    );
  }

  const results = await Promise.all(checks);
  for (const { data, error: checkError } of results) {
    if (checkError) throw checkError;
    if (data.length > 0) return true;
  }
  return false;
}

/**
 * Remove the login (auth_data) when no other student uses it. Siblings
 * share the parent's mobile number, so it is kept while any remain.
 */
async function deleteUnusedLogin(authId) {
  if (!authId) return;
  const { count, error } = await supabase
    .from('students')
    .select('student_id', { count: 'exact', head: true })
    .eq('auth_id', authId);
  if (error || count > 0) return;
  const { error: deleteError } = await supabase.from('auth_data').delete().eq('auth_id', authId);
  if (deleteError) console.error('Failed to delete unused login', deleteError);
}
