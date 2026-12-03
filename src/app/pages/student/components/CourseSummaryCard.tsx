import { Link } from 'react-router-dom';
import { Card, Chip } from '../../../../components/ui';
import { enterFullscreen } from '../../../../lib/fullscreen';
import type { StudentHomeSummary } from '../StudentHomePage';

export function CourseSummaryCard({
  course,
  batchName,
  batchMeta,
  internalScore,
  attScore,
  minAttPct,
  activeSessionCount,
  nextSessionId,
  singleCourse,
  onOpenRubric,
}: {
  course: StudentHomeSummary['courses'][number];
  batchName: string | null;
  batchMeta: string;
  internalScore: number;
  attScore: number;
  minAttPct: number;
  activeSessionCount: number;
  nextSessionId: string | null;
  singleCourse: boolean;
  onOpenRubric: () => void;
}) {
  return (
    <div className={singleCourse ? 'st-course-tile-single' : 'st-course-tile'}>
      <Card
        title={`${course.code} · ${course.title}`}
        actions={
          <div className="st-row-wrap">
            {batchName ? <Chip tone="neutral">{batchName}</Chip> : null}
            <Chip tone="good">{internalScore}/100</Chip>
            {attScore < minAttPct ? <Chip tone="warn">Low attendance (&lt;{minAttPct}%)</Chip> : null}
          </div>
        }
      >
        <div className="st-stack-sm">
          <div className="mono st-muted-sm">
            Attendance {attScore}% · {activeSessionCount} active sessions
            {batchMeta ? ` · ${batchMeta}` : ''}
          </div>
          <div className="st-row-wrap">
            {nextSessionId ? (
              <Link className="btn btn-teal field-sm" to={`/student/lab/${nextSessionId}`} onClick={enterFullscreen}>
                Open today&apos;s lab
              </Link>
            ) : null}
            <button type="button" className="btn field-sm" onClick={onOpenRubric}>
              How is this calculated?
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
}
