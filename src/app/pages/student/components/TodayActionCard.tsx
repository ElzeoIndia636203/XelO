import { Link } from 'react-router-dom';
import { Card, Chip } from '../../../../components/ui';
import { formatDateTimeIst } from '../../../../lib/format';
import { enterFullscreen } from '../../../../lib/fullscreen';
import type { StudentHomeSummary } from '../StudentHomePage';

export function TodayActionCard({
  liveReadyTest,
  todaySession,
  todayCourse,
  todayBatch,
  nextDeadline,
  launchingTestId,
  onEnterTest,
}: {
  liveReadyTest: StudentHomeSummary['instantTests'][number] | undefined;
  todaySession: StudentHomeSummary['sessions'][number] | null;
  todayCourse: StudentHomeSummary['courses'][number] | null;
  todayBatch: StudentHomeSummary['batches'][number] | null;
  nextDeadline: StudentHomeSummary['classTasks'][number] | null;
  launchingTestId: string | null;
  onEnterTest: (attemptId: string) => void;
}) {
  return (
    <Card
      title="Today / Next action"
      actions={
        liveReadyTest ? (
          <Chip tone="good">Live test</Chip>
        ) : todaySession ? (
          <Chip tone="good">Lab session S{todaySession.n}</Chip>
        ) : nextDeadline ? (
          <Chip tone="warn">Upcoming task</Chip>
        ) : (
          <Chip tone="neutral">All caught up</Chip>
        )
      }
    >
      {liveReadyTest ? (
        <div className="st-row-between">
          <div>
            <div className="st-title-sm">
              {liveReadyTest.course_code} · {liveReadyTest.topic}
            </div>
            <div className="st-muted-sm">
              Code <span className="mono">{liveReadyTest.test_code}</span> · {liveReadyTest.total_marks} marks
            </div>
          </div>
          <button
            type="button"
            className="btn btn-teal"
            disabled={launchingTestId === liveReadyTest.test_id}
            onClick={() => {
              if (liveReadyTest.attempt_id) onEnterTest(liveReadyTest.attempt_id);
            }}
          >
            {liveReadyTest.submitted_at ? 'View / resume test' : 'Enter live test'}
          </button>
        </div>
      ) : todaySession && todayCourse ? (
        <div className="st-row-between">
          <div>
            <div className="st-title-sm">
              {todayCourse.code} · S{todaySession.n} {todaySession.topic}
            </div>
            <div className="st-muted-sm">
              {todayBatch
                ? `${todayBatch.name}${todayBatch.slot ? ` · ${todayBatch.slot}` : ''}${todayBatch.room ? ` · ${todayBatch.room}` : ''}`
                : 'Active lab session'}
            </div>
          </div>
          <Link className="btn btn-teal" to={`/student/lab/${todaySession.id}`} onClick={enterFullscreen}>
            Open today&apos;s lab
          </Link>
        </div>
      ) : nextDeadline ? (
        <div className="st-row-between">
          <div>
            <div className="st-title-sm">{nextDeadline.title}</div>
            <div className="mono st-muted-sm">
              Due {nextDeadline.due_at ? formatDateTimeIst(nextDeadline.due_at) : 'soon'}
            </div>
          </div>
          <Link className="btn" to={`/student/classroom?course=${nextDeadline.course_id}`}>
            Open classroom
          </Link>
        </div>
      ) : (
        <div className="st-muted-md">
          No live tests, active lab sessions, or pending deadlines right now.
        </div>
      )}
    </Card>
  );
}
