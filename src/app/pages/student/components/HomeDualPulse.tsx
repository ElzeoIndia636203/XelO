import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, Chip } from '../../../../components/ui';
import { formatDateIst, formatDateTimeIst } from '../../../../lib/format';
import { enterFullscreen } from '../../../../lib/fullscreen';
import { computeRoleReadinessTiles, normalizeSkillList } from '../../../../lib/logic/placement';
import { attendancePct, internalOutOf100, sessionMarks } from '../../../../lib/logic/rubric';
import type {
  CareerNewsItem,
  JobApplication,
  PlacementJob,
  StudentCvProfile,
  StudentJobAction,
} from '../../../../lib/types';
import type { StudentHomeSummary } from '../StudentHomePage';

export interface HomeCareerData {
  jobs: PlacementJob[];
  cv: StudentCvProfile | null;
  actions: StudentJobAction[];
  applications: JobApplication[];
  news: CareerNewsItem[];
  verifiedSkills?: string[];
}

interface HomeDualPulseProps {
  academic: StudentHomeSummary;
  minAttendancePct: number;
  career: HomeCareerData | null;
  careerLoading: boolean;
}

type AcadTab = 'overview' | 'labs' | 'tasks';
type CareerTab = 'skills' | 'saved' | 'news';

export function HomeDualPulse({
  academic,
  minAttendancePct,
  career,
  careerLoading,
}: HomeDualPulseProps) {
  const [acadTab, setAcadTab] = useState<AcadTab>('overview');
  const [careerTab, setCareerTab] = useState<CareerTab>('skills');

  // --- Academic calculations ---
  const activeOrConductedSessions = academic.sessions.filter(
    (s) => s.status === 'active' || s.status === 'conducted',
  );
  const doneSessionsCount = academic.sessions.filter((s) => s.status === 'conducted').length;
  const activeLabs = academic.sessions.filter((s) => s.status === 'active');

  const courseStats = academic.courses.map((c) => {
    const cSessions = activeOrConductedSessions.filter((s) => s.course_id === c.id);
    const totals = cSessions.map((sess) => {
      const sRun = academic.sessionRuns.find((r) => r.session_id === sess.id);
      const att = sRun
        ? academic.attendance.find((a) => a.session_run_id === sRun.id)?.state ?? null
        : null;
      const pre = academic.attempts.find((a) => a.session_id === sess.id && a.bank === 'pre');
      const post = academic.attempts.find((a) => a.session_id === sess.id && a.bank === 'post');
      const viva = academic.vivas.find((v) => v.session_id === sess.id);
      const sQs = academic.sessionQuestions.filter((sq) => sq.session_id === sess.id);
      const qInputs = sQs.map((sq) => {
        const mySubs = academic.submissions.filter((sub) => sub.question_id === sq.question_id);
        return {
          visPassed: Math.max(0, ...mySubs.map((x) => x.visible_passed)),
          visTotal: Math.max(2, ...mySubs.map((x) => x.visible_total)),
          hidPassed: Math.max(0, ...mySubs.map((x) => x.hidden_passed)),
          hidTotal: Math.max(3, ...mySubs.map((x) => x.hidden_total)),
        };
      });
      return sessionMarks(
        {
          attendance: att,
          preCorrect: pre?.score ?? 0,
          postCorrect: post?.score ?? 0,
          questions: qInputs,
          viva: Number(viva?.marks ?? 0),
        },
        c.rubric,
      ).total;
    });
    const allCourseSessions = academic.sessions.filter((s) => s.course_id === c.id);
    const conducted = allCourseSessions.filter((s) => s.status === 'conducted').length;
    return {
      course: c,
      internal: internalOutOf100(totals),
      conducted,
      total: allCourseSessions.length,
    };
  });

  const overallAttPct = attendancePct(academic.attendance.map((a) => a.state));
  const avgInternal =
    courseStats.length > 0
      ? Math.round(courseStats.reduce((sum, x) => sum + x.internal, 0) / courseStats.length)
      : 0;
  const courseById = new Map(academic.courses.map((c) => [c.id, c]));

  // --- Career calculations ---
  const studentSkills = normalizeSkillList([
    ...(career?.cv?.skills ?? []),
    ...(career?.verifiedSkills ?? []),
  ]);
  const roleTiles = computeRoleReadinessTiles(
    studentSkills,
    career?.jobs ?? [],
    career?.cv?.preferred_roles ?? [],
  );
  const topRoleScore = roleTiles.length > 0 ? Math.max(...roleTiles.map((t) => t.scorePct)) : 0;

  const savedIds = new Set(
    (career?.actions ?? []).filter((a) => a.saved).map((a) => a.job_id),
  );
  const appliedMap = new Map(
    (career?.applications ?? []).map((a) => [a.job_id, a]),
  );
  const myCareerJobs = (career?.jobs ?? []).filter(
    (j) => savedIds.has(j.id) || appliedMap.has(j.id),
  );

  return (
    <div className="grid-2" style={{ alignItems: 'stretch', gap: 16 }}>
      {/* 1. Interactive Dynamic Academic Section */}
      <Card
        title="Academic pulse"
        actions={
          <Link className="btn field-sm" to="/student/acad">
            Open Acad Hub
          </Link>
        }
      >
        <div className="st-stack-sm">
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 8,
            }}
          >
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                border: '1px solid var(--border-soft)',
                background: 'var(--surface-alt)',
              }}
            >
              <div className="st-muted-sm">Attendance</div>
              <div className="st-bold mono" style={{ fontSize: 16 }}>
                {overallAttPct}%
              </div>
              <Chip tone={overallAttPct >= minAttendancePct ? 'good' : 'warn'}>
                {overallAttPct >= minAttendancePct ? 'Eligible' : `Min ${minAttendancePct}%`}
              </Chip>
            </div>
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                border: '1px solid var(--border-soft)',
                background: 'var(--surface-alt)',
              }}
            >
              <div className="st-muted-sm">Avg internal</div>
              <div className="st-bold mono" style={{ fontSize: 16 }}>
                {avgInternal}/100
              </div>
              <div className="st-muted-sm">{academic.courses.length} courses</div>
            </div>
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                border: '1px solid var(--border-soft)',
                background: 'var(--surface-alt)',
              }}
            >
              <div className="st-muted-sm">Labs done</div>
              <div className="st-bold mono" style={{ fontSize: 16 }}>
                {doneSessionsCount}/{academic.sessions.length}
              </div>
              <div className="st-muted-sm">{activeLabs.length} active now</div>
            </div>
          </div>

          <div className="st-row-wrap" role="tablist" aria-label="Academic pulse views">
            <button
              type="button"
              role="tab"
              aria-selected={acadTab === 'overview'}
              className={`btn field-sm ${acadTab === 'overview' ? 'btn-primary' : ''}`}
              onClick={() => setAcadTab('overview')}
            >
              Courses ({courseStats.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={acadTab === 'labs'}
              className={`btn field-sm ${acadTab === 'labs' ? 'btn-primary' : ''}`}
              onClick={() => setAcadTab('labs')}
            >
              Active labs ({activeLabs.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={acadTab === 'tasks'}
              className={`btn field-sm ${acadTab === 'tasks' ? 'btn-primary' : ''}`}
              onClick={() => setAcadTab('tasks')}
            >
              Due tasks ({academic.classTasks.length})
            </button>
          </div>

          {acadTab === 'overview' ? (
            courseStats.length === 0 ? (
              <div className="st-muted-sm">No courses enrolled yet. Join with a class code above.</div>
            ) : (
              <div className="st-stack-xs" style={{ maxHeight: 270, overflowY: 'auto' }}>
                {courseStats.map(({ course, internal, conducted, total }) => {
                  const pct = total > 0 ? Math.round((conducted / total) * 100) : 0;
                  return (
                    <Link
                      key={course.id}
                      to={`/student/classroom?course=${course.id}`}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        padding: '8px 10px',
                        borderRadius: 6,
                        border: '1px solid var(--border-soft)',
                        background: 'var(--surface-alt)',
                        color: 'inherit',
                        textDecoration: 'none',
                      }}
                    >
                      <div className="st-row-between st-text-sm">
                        <span className="st-bold">
                          <span className="mono">{course.code}</span> · {course.title}
                        </span>
                        <span className="mono st-muted-sm">{internal}/100</span>
                      </div>
                      <div className="st-row-between st-muted-sm">
                        <span>
                          {conducted}/{total} sessions
                        </span>
                        <span className="mono">{pct}%</span>
                      </div>
                    </Link>
                  );
                })}
              </div>
            )
          ) : null}

          {acadTab === 'labs' ? (
            activeLabs.length === 0 ? (
              <div className="st-muted-sm">No active lab sessions right now.</div>
            ) : (
              <div className="st-stack-xs" style={{ maxHeight: 270, overflowY: 'auto' }}>
                {activeLabs.map((s) => {
                  const co = courseById.get(s.course_id);
                  return (
                    <div
                      key={s.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 10px',
                        borderRadius: 6,
                        border: '1px solid var(--border-soft)',
                        background: 'var(--surface-alt)',
                      }}
                    >
                      <div>
                        <div className="st-bold st-text-sm">
                          {co?.code ?? 'Lab'} · S{s.n}: {s.topic}
                        </div>
                        <div className="mono st-muted-sm">
                          {s.scheduled_date ? formatDateIst(s.scheduled_date) : 'Active'}
                        </div>
                      </div>
                      <Link
                        className="btn btn-teal field-sm"
                        to={`/student/lab/${s.id}`}
                        onClick={enterFullscreen}
                      >
                        Open lab
                      </Link>
                    </div>
                  );
                })}
              </div>
            )
          ) : null}

          {acadTab === 'tasks' ? (
            academic.classTasks.length === 0 ? (
              <div className="st-muted-sm">All caught up — no pending classroom submissions.</div>
            ) : (
              <div className="st-stack-xs" style={{ maxHeight: 270, overflowY: 'auto' }}>
                {academic.classTasks.map((t) => {
                  const co = courseById.get(t.course_id);
                  return (
                    <Link
                      key={t.id}
                      to={`/student/c/${t.course_id}/classroom`}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 10px',
                        borderRadius: 6,
                        border: '1px solid var(--border-soft)',
                        background: 'var(--surface-alt)',
                        color: 'inherit',
                        textDecoration: 'none',
                      }}
                    >
                      <div>
                        <div className="st-bold st-text-sm">
                          {co?.code ?? 'Course'} · {t.title}
                        </div>
                        <div className="mono st-muted-sm">
                          Due {t.due_at ? formatDateTimeIst(t.due_at) : '—'}
                        </div>
                      </div>
                      <Chip tone="warn">Due</Chip>
                    </Link>
                  );
                })}
              </div>
            )
          ) : null}
        </div>
      </Card>

      {/* 2. Interactive Dynamic Career Section */}
      <Card
        title="Career pulse"
        actions={
          <Link className="btn btn-primary field-sm" to="/student/placements">
            Open CareerSpot
          </Link>
        }
      >
        <div className="st-stack-sm">
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 8,
            }}
          >
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                border: '1px solid var(--border-soft)',
                background: 'var(--surface-alt)',
              }}
            >
              <div className="st-muted-sm">Top skill match</div>
              <div className="st-bold mono" style={{ fontSize: 16 }}>
                {topRoleScore}%
              </div>
              <div className="st-muted-sm">{studentSkills.length} skills on CV</div>
            </div>
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                border: '1px solid var(--border-soft)',
                background: 'var(--surface-alt)',
              }}
            >
              <div className="st-muted-sm">Saved / Applied</div>
              <div className="st-bold mono" style={{ fontSize: 16 }}>
                {savedIds.size} / {appliedMap.size}
              </div>
              <div className="st-muted-sm">In MyJobs</div>
            </div>
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                border: '1px solid var(--border-soft)',
                background: 'var(--surface-alt)',
              }}
            >
              <div className="st-muted-sm">Live roles</div>
              <div className="st-bold mono" style={{ fontSize: 16 }}>
                {career?.jobs.length ?? 0}
              </div>
              <div className="st-muted-sm">Updated hourly</div>
            </div>
          </div>

          <div className="st-row-wrap" role="tablist" aria-label="Career pulse views">
            <button
              type="button"
              role="tab"
              aria-selected={careerTab === 'skills'}
              className={`btn field-sm ${careerTab === 'skills' ? 'btn-primary' : ''}`}
              onClick={() => setCareerTab('skills')}
            >
              Skill readiness
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={careerTab === 'saved'}
              className={`btn field-sm ${careerTab === 'saved' ? 'btn-primary' : ''}`}
              onClick={() => setCareerTab('saved')}
            >
              MyJobs ({myCareerJobs.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={careerTab === 'news'}
              className={`btn field-sm ${careerTab === 'news' ? 'btn-primary' : ''}`}
              onClick={() => setCareerTab('news')}
            >
              Trending news ({career?.news.length ?? 0})
            </button>
          </div>

          {careerLoading && !career ? (
            <div className="st-muted-sm">Loading career insights…</div>
          ) : null}

          {careerTab === 'skills' && career ? (
            <div className="st-stack-xs" style={{ maxHeight: 190, overflowY: 'auto' }}>
              {roleTiles.map((tile) => (
                <Link
                  key={tile.role}
                  to="/student/placements"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                    padding: '8px 10px',
                    borderRadius: 6,
                    border: '1px solid var(--border-soft)',
                    background: 'var(--surface-alt)',
                    color: 'inherit',
                    textDecoration: 'none',
                  }}
                >
                  <div className="st-row-between st-text-sm">
                    <span className="st-bold">{tile.role}</span>
                    <span className="mono st-bold">{tile.scorePct}%</span>
                  </div>
                  <div
                    role="progressbar"
                    aria-valuenow={tile.scorePct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`${tile.role} skill match`}
                    style={{
                      width: '100%',
                      height: 6,
                      borderRadius: 999,
                      background: 'var(--border-soft)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${tile.scorePct}%`,
                        height: '100%',
                        borderRadius: 999,
                        background: tile.scorePct >= 70 ? 'var(--teal)' : 'var(--accent)',
                      }}
                    />
                  </div>
                  <div className="st-muted-sm">
                    {tile.matchedSkills.length}/{tile.demandingSkills.length} demanding skills matched
                  </div>
                </Link>
              ))}
            </div>
          ) : null}

          {careerTab === 'saved' && career ? (
            myCareerJobs.length === 0 ? (
              <div className="st-muted-sm">
                No saved or applied jobs yet. Save roles in{' '}
                <Link to="/student/placements">CareerSpot</Link> to track them here.
              </div>
            ) : (
              <div className="st-stack-xs" style={{ maxHeight: 270, overflowY: 'auto' }}>
                {myCareerJobs.slice(0, 6).map((j) => {
                  const app = appliedMap.get(j.id);
                  return (
                    <Link
                      key={j.id}
                      to="/student/placements"
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 10px',
                        borderRadius: 6,
                        border: '1px solid var(--border-soft)',
                        background: 'var(--surface-alt)',
                        color: 'inherit',
                        textDecoration: 'none',
                      }}
                    >
                      <div>
                        <div className="st-bold st-text-sm">{j.title}</div>
                        <div className="st-muted-sm">
                          {j.company} · {j.country || j.location}
                        </div>
                      </div>
                      <Chip tone={app ? 'good' : 'neutral'}>
                        {app ? 'Applied' : 'Saved'}
                      </Chip>
                    </Link>
                  );
                })}
              </div>
            )
          ) : null}

          {careerTab === 'news' && career ? (
            career.news.length === 0 ? (
              <div className="st-muted-sm">No trending tech news synced yet.</div>
            ) : (
              <div className="st-stack-xs" style={{ maxHeight: 270, overflowY: 'auto' }}>
                {career.news.map((item) => (
                  <a
                    key={item.id}
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                      padding: '8px 10px',
                      borderRadius: 6,
                      border: '1px solid var(--border-soft)',
                      background: 'var(--surface-alt)',
                      color: 'inherit',
                      textDecoration: 'none',
                    }}
                  >
                    <div className="st-bold st-text-sm">{item.title}</div>
                    <div className="st-muted-sm">
                      {item.source} · {item.topic}
                    </div>
                  </a>
                ))}
              </div>
            )
          ) : null}

          <div className="st-row-between" style={{ paddingTop: 4 }}>
            <Link className="st-muted-sm" to="/student/profile">
              Update CV &amp; skills
            </Link>
            <Link className="st-muted-sm" to="/student/placements">
              Browse all jobs &amp; internships →
            </Link>
          </div>
        </div>
      </Card>
    </div>
  );
}
