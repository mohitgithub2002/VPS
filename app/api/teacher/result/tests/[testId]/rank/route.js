import { NextResponse } from 'next/server';
import { supabase } from '@/utils/supabaseClient';
import { authenticateUser, unauthorized } from '@/lib/auth';
import { denseRanks } from '@/utils/ranking';
import { compareByName } from '@/utils/roster';


export async function GET(req, { params }) {
  const auth = await authenticateUser(req);
  if (!auth.authenticated) return unauthorized();
  if (auth.user.role !== 'teacher') {
    return NextResponse.json({ success: false, message: 'Access denied. User is not a teacher.' }, { status: 403 });
  }
  const teacherId = auth.user.teacherId;
  const { testId } = await params;
  if (!testId) return NextResponse.json({ success: false, message: 'Missing testId' }, { status: 400 });

  try {
    // Fetch test info
    const { data: test } = await supabase
      .from('daily_test')
      .select('test_id, name, subject_id, test_date, classroom_id, max_marks, is_declared')
      .eq('test_id', testId)
      .maybeSingle();
    if (!test) return NextResponse.json({ success: false, message: 'Test not found' }, { status: 404 });

    // Verify teacher assignment
    const { data: tc } = await supabase
      .from('teacher_class')
      .select('teacher_id')
      .eq('teacher_id', teacherId)
      .eq('class_id', test.classroom_id)
      .maybeSingle();
    if (!tc) return NextResponse.json({ success: false, message: 'You are not assigned to this class' }, { status: 403 });

    // Fetch marks
    const { data: marksRows } = await supabase
      .from('daily_test_mark')
      .select('enrollment_id, marks_obtained, is_absent')
      .eq('test_id', testId);

    if (!marksRows || marksRows.length === 0) {
      return NextResponse.json({ success: true, data: { test: null, students: [] } });
    }

    // Enrollment map to student
    const enrollmentIds = marksRows.map(r => r.enrollment_id);
    const { data: enrollmentRows } = await supabase
      .from('student_enrollment')
      .select('enrollment_id, roll_no, students(student_id, name)')
      .in('enrollment_id', enrollmentIds);

    const infoMap = {};
    (enrollmentRows || []).forEach(e => {
      infoMap[e.enrollment_id] = {
        studentId: e.students?.student_id,
        name: e.students?.name,
        rollNo: e.roll_no
      };
    });

    // Compose student list. Marks not entered yet (null, not absent) are not
    // ranked — they used to count as 0.
    const students = marksRows.map(r => {
      const info = infoMap[r.enrollment_id] || {};
      const isAbsent = r.is_absent || false;
      const isPending = !isAbsent && r.marks_obtained === null;
      const marks = isAbsent || isPending ? null : Number(r.marks_obtained);
      const perc = marks === null || test.max_marks <= 0 ? null : (marks / Number(test.max_marks)) * 100;
      
      return {
        studentId: info.studentId,
        name: info.name,
        rollNo: String(info.rollNo).padStart(4, '0'),
        marks: marks,
        maxMarks: Number(test.max_marks),
        percentage: perc === null ? null : Number(perc.toFixed(2)),
        isAbsent: isAbsent,
        isPending: isPending
      };
    });

    // Order: ranked students by marks (ties A→Z), then pending, then absent (A→Z)
    const group = s => (s.isAbsent ? 2 : s.isPending ? 1 : 0);
    students.sort((a, b) =>
      group(a) - group(b)
      || (group(a) === 0 ? b.marks - a.marks : 0)
      || compareByName(a, b)
    );

    // Dense ranks: equal marks share a rank (1, 1, 2); absent/pending get none
    const ranked = students.filter(s => group(s) === 0);
    denseRanks(ranked, s => s.marks).forEach((rank, index) => {
      ranked[index].rank = rank;
    });
    students.forEach(s => {
      if (group(s) !== 0) s.rank = null;
    });

    // Subject name
    let subjectName = test.subject_id;
    const { data: subj } = await supabase
      .from('subject')
      .select('name')
      .eq('subject_id', test.subject_id)
      .maybeSingle();
    if (subj) subjectName = subj.name;

    // Calculate statistics over students with entered marks (absent/pending excluded)
    const presentStudents = ranked;
    const absentCount = students.filter(s => s.isAbsent).length;
    
    const testSummary = {
      id: test.test_id,
      title: test.name,
      subject: subjectName,
      date: test.test_date,
      maxMarks: Number(test.max_marks),
      status: test.is_declared ? 'published' : 'graded',
      studentsCount: students.length,
      presentCount: presentStudents.length,
      absentCount: absentCount,
      averageMarks: presentStudents.length > 0 ? Number((presentStudents.reduce((sum, s) => sum + s.marks, 0) / presentStudents.length).toFixed(2)) : null
    };

    return NextResponse.json({ success: true, data: { test: testSummary, students } });
  } catch (err) {
    console.error('Teacher → Result → Test rank error:', err);
    return NextResponse.json({ success: false, message: 'Failed to fetch rank list' }, { status: 500 });
  }
} 