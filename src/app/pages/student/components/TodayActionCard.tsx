import { Link } from 'react-router-dom';
import { Chip } from '../../../../components/ui';
import { formatDateIst, formatDateTimeIst } from '../../../../lib/format';
import { enterFullscreen } from '../../../../lib/fullscreen';
import type { StudentHomeSummary } from '../StudentHomePage';

export interface HomeEndsemItem {
  assessmentId: string;
  courseId: string;
  courseCode: string;
  courseTitle: string;
  stage: 'scheduled' | 'live';
  scheduledAt: string | null;
  room: string;
  paperId: string | null;
  paperSubmitted: boolean;
}

export function TodayActionCard({
  liveEndsem,
  scheduledEndsem,
  liveReadyTest,
  upcomingInstantTest,
  todaySession,
  todayCourse,
  todayBatch,
  nextDeadline,
  launchingTestId,
  onEnterTest,
  onStartCourseTest,
}: {
  liveEndsem?: HomeEndsemItem | null;
  scheduledEndsem?: HomeEndsemItem | null;
  liveReadyTest: StudentHomeSummary['instantTests'][number] | undefined;
  upcomingInstantTest?: StudentHomeSummary['instantTests'][number] | undefined;
  todaySession: StudentHomeSummary['sessions'][number] | null;
  todayCourse: StudentHomeSummary['courses'][number] | null;
  todayBatch: StudentHomeSummary['batches'][number] | null;
  nextDeadline: StudentHomeSummary['classTasks'][number] | null;
  launchingTestId: string | null;
  onEnterTest: (attemptId: string) => void;
  onStartCourseTest?: (testId: string) => void;
}) {
  const isLive =
    Boolean(liveEndsem && !liveEndsem.paperSubmitted) ||
    Boolean(liveReadyTest) ||
    Boolean(todaySession && todaySession.status === 'active');

  const hasUpNext =
    Boolean(scheduledEndsem) ||
    Boolean(upcomingInstantTest) ||
    Boolean(todaySession && todayCourse) ||
    Boolean(nextDeadline);

  const accentColor = isLive
    ? 'var(--teal)'
    : hasUpNext
      ? 'var(--assist)'
      : 'var(--border)';

  const renderContent = () => {
    // 1. Live End-Sem Exam
    if (liveEndsem && !liveEndsem.paperSubmitted) {
      return (
        <div className="st-row-between">
          <div className="st-stack-xs">
            <div className="st-row">
              <span className="page-kicker" style={{ color: 'var(--teal)' }}>LIVE NOW · END-SEM PRACTICAL</span>
              <Chip tone="good">Live now</Chip>
            </div>
            <div style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.25 }}>
              {liveEndsem.courseCode} · {liveEndsem.courseTitle}
            </div>
            <div className="st-muted-md">
              {liveEndsem.room ? `Room ${liveEndsem.room} · ` : ''}
              {liveEndsem.paperId ? 'Exam paper in progress' : 'Exam activated by faculty — complete pre-flight check to begin'}
            </div>
          </div>
          <Link
            className="btn btn-teal"
            to={liveEndsem.paperId ? `/student/endsem/exam/${liveEndsem.paperId}` : '/student/endsem'}
          >
            {liveEndsem.paperId ? 'Resume proctored exam' : 'Enter exam waiting room'}
          </Link>
        </div>
      );
    }

    // 2. Live Instant Coding Test
    if (liveReadyTest) {
      const attPresent = liveReadyTest.attendance_status === 'present';
      return (
        <div className="st-row-between">
          <div className="st-stack-xs">
            <div className="st-row">
              <span className="page-kicker" style={{ color: 'var(--teal)' }}>LIVE NOW · INSTANT CODING TEST</span>
              <Chip tone={attPresent ? 'good' : liveReadyTest.attendance_status === 'absent' ? 'bad' : 'warn'}>
                {attPresent ? 'Live now' : liveReadyTest.attendance_status === 'absent' ? 'Absent' : 'Attendance pending'}
              </Chip>
            </div>
            <div style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.25 }}>
              {liveReadyTest.course_code} · {liveReadyTest.topic}
            </div>
            <div className="st-muted-md">
              Code <span className="mono">{liveReadyTest.test_code}</span> · {liveReadyTest.total_marks} marks
              {!attPresent ? ' · Mark attendance with your faculty to enter' : ''}
            </div>
          </div>
          {attPresent ? (
            <button
              type="button"
              className="btn btn-teal"
              disabled={launchingTestId === liveReadyTest.test_id}
              onClick={() => {
                if (liveReadyTest.attempt_id) {
                  onEnterTest(liveReadyTest.attempt_id);
                } else if (onStartCourseTest) {
                  onStartCourseTest(liveReadyTest.test_id);
                }
              }}
            >
              {launchingTestId === liveReadyTest.test_id
                ? 'Starting…'
                : liveReadyTest.attempt_id
                  ? 'Resume live test'
                  : 'Enter live test'}
            </button>
          ) : null}
        </div>
      );
    }

    // 3. Live Active Lab Session
    if (todaySession && todayCourse && todaySession.status === 'active') {
      return (
        <div className="st-row-between">
          <div className="st-stack-xs">
            <div className="st-row">
              <span className="page-kicker" style={{ color: 'var(--teal)' }}>LIVE NOW · LAB SESSION S{todaySession.n}</span>
              <Chip tone="good">Active lab</Chip>
            </div>
            <div style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.25 }}>
              {todayCourse.code} · {todaySession.topic}
            </div>
            <div className="st-muted-md">
              {todayBatch
                ? `${todayBatch.name}${todayBatch.slot ? ` · ${todayBatch.slot}` : ''}${todayBatch.room ? ` · ${todayBatch.room}` : ''}`
                : 'Active lab session'}
              {todaySession.scheduled_date ? ` · ${formatDateIst(todaySession.scheduled_date)}` : ''}
            </div>
          </div>
          <Link className="btn btn-teal" to={`/student/lab/${todaySession.id}`} onClick={enterFullscreen}>
            Open today&apos;s lab
          </Link>
        </div>
      );
    }

    // 4. Up Next: Scheduled End-Sem Practical
    if (scheduledEndsem) {
      return (
        <div className="st-row-between">
          <div className="st-stack-xs">
            <div className="st-row">
              <span className="page-kicker" style={{ color: 'var(--assist)' }}>UP NEXT · END-SEM PRACTICAL</span>
              <Chip tone="warn">Scheduled</Chip>
            </div>
            <div style={{ fontSize: 17, fontWeight: 700, lineHeight: 1.25 }}>
              {scheduledEndsem.courseCode} · {scheduledEndsem.courseTitle}
            </div>
            <div className="st-muted-md">
              {scheduledEndsem.scheduledAt ? formatDateTimeIst(scheduledEndsem.scheduledAt) : 'Scheduled'}
              {scheduledEndsem.room ? ` · Room ${scheduledEndsem.room}` : ''}
            </div>
          </div>
          <Link className="btn btn-primary" to="/student/endsem">
            View exam details
          </Link>
        </div>
      );
    }

    // 5. Up Next: Scheduled / Pending Instant Test
    if (upcomingInstantTest) {
      return (
        <div className="st-row-between">
          <div className="st-stack-xs">
            <div className="st-row">
              <span className="page-kicker" style={{ color: 'var(--assist)' }}>UP NEXT · CODING TEST</span>
              <Chip tone="warn">
                {upcomingInstantTest.approval_status === 'pending' ? 'Pending approval' : 'Scheduled'}
              </Chip>
            </div>
            <div style={{ fontSize: 17, fontWeight: 700, lineHeight: 1.25 }}>
              {upcomingInstantTest.course_code} · {upcomingInstantTest.topic}
            </div>
            <div className="st-muted-md">
              Code <span className="mono">{upcomingInstantTest.test_code}</span> · {upcomingInstantTest.total_marks} marks
              {upcomingInstantTest.scheduled_at ? ` · ${formatDateTimeIst(upcomingInstantTest.scheduled_at)}` : ''}
            </div>
          </div>
          <Chip tone="neutral">Waiting for faculty start</Chip>
        </div>
      );
    }

    // 6. Up Next: Today / Conducted Lab Session
    if (todaySession && todayCourse) {
      return (
        <div className="st-row-between">
          <div className="st-stack-xs">
            <div className="st-row">
              <span className="page-kicker" style={{ color: 'var(--assist)' }}>UP NEXT · LAB SESSION S{todaySession.n}</span>
              <Chip tone="neutral">Lab S{todaySession.n}</Chip>
            </div>
            <div style={{ fontSize: 17, fontWeight: 700, lineHeight: 1.25 }}>
              {todayCourse.code} · {todaySession.topic}
            </div>
            <div className="st-muted-md">
              {todayBatch
                ? `${todayBatch.name}${todayBatch.slot ? ` · ${todayBatch.slot}` : ''}${todayBatch.room ? ` · ${todayBatch.room}` : ''}`
                : 'Lab session'}
            </div>
          </div>
          <Link className="btn btn-primary" to={`/student/lab/${todaySession.id}`} onClick={enterFullscreen}>
            Open lab
          </Link>
        </div>
      );
    }

    // 7. Up Next: Class Task / Deadline
    if (nextDeadline) {
      return (
        <div className="st-row-between">
          <div className="st-stack-xs">
            <div className="st-row">
              <span className="page-kicker" style={{ color: 'var(--assist)' }}>UP NEXT · SUBMISSION DUE</span>
              <Chip tone="warn">Due soon</Chip>
            </div>
            <div style={{ fontSize: 17, fontWeight: 700, lineHeight: 1.25 }}>
              {nextDeadline.title}
            </div>
            <div className="mono st-muted-md">
              Due {nextDeadline.due_at ? formatDateTimeIst(nextDeadline.due_at) : 'soon'}
            </div>
          </div>
          <Link className="btn btn-primary" to={`/student/classroom?course=${nextDeadline.course_id}`}>
            Open classroom
          </Link>
        </div>
      );
    }

    // 8. All caught up
    return (
      <div className="st-row-between">
        <div className="st-stack-xs">
          <div className="st-row">
            <span className="page-kicker">UP NEXT</span>
            <Chip tone="neutral">All caught up</Chip>
          </div>
          <div style={{ fontSize: 16, fontWeight: 600 }}>
            No live labs, instant tests, or end-sem exams right now
          </div>
          <div className="st-muted-md">
            Your next active lab, coding test, or scheduled practical will appear here.
          </div>
        </div>
        <Link className="btn" to="/student/practice">
          Practice arena
        </Link>
      </div>
    );
  };

  return (
    <section
      className="card"
      aria-label="Up Next and Live Now"
      style={{
        borderLeft: `4px solid ${accentColor}`,
        padding: '18px 20px',
      }}
    >
      {renderContent()}
    </section>
  );
}
