import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { Banner, Card, Chip, Empty, ErrorState, Seg, Skeleton } from '../../../components/ui';
import { StudentAssignmentsPage } from './StudentAssignmentsPage';
import { StudentEngagementsPage } from './StudentEngagementsPage';
import { errorMessage } from '../../../lib/errors';
import { formatDateIst, formatTimeIst } from '../../../lib/format';
import { isSafeHttpUrl } from '../../../lib/logic/domain';
import { weekOf } from '../../../lib/logic/flows';
import { studentQueryKeys } from '../../../lib/queryClient';
import { useSession } from '../../../lib/session';
import { fetchAll, rpc, supabase } from '../../../lib/supabase';
import type {
  Batch,
  ClassItemKind,
  ClassItemRow,
  ClassResponseRow,
  Course,
  Enrollment,
  Profile,
  SessionRow,
  TestAttemptRow,
} from '../../../lib/types';
import { StudentShell } from './StudentShell';

const KIND_GLYPH: Record<ClassItemKind, { glyph: string; bg: string; fg: string }> = {
  announcement: { glyph: 'A', bg: '#EAEFF7', fg: '#23436E' },
  resource: { glyph: 'R', bg: '#F1EFE9', fg: '#6B6A63' },
  task: { glyph: 'T', bg: '#FFF4EC', fg: '#9A3412' },
};

type CourseCategory = 'regular' | 'backpaper' | 'value_added';

interface PracticePathItem {
  id: string;
  course_id: string;
  title: string;
  topic: string;
  co_code: string;
  question_count: number;
  solved_count: number;
  updated_at: string;
}

function classifyCourseCategory(course: Course): CourseCategory {
  if (course.course_category === 'backpaper' || course.course_category === 'value_added' || course.course_category === 'regular') {
    return course.course_category;
  }
  const haystack = `${course.programme} ${course.section} ${course.code} ${course.title}`.toLowerCase();
  if (haystack.includes('backpaper') || haystack.includes('backlog')) {
    return 'backpaper';
  }
  if (haystack.includes('value-added') || haystack.includes('value added') || /\bvac\b/.test(haystack)) {
    return 'value_added';
  }
  return 'regular';
}

function normalizeMcqOptions(rawOpts: string[]): string[] {
  let cleaned = rawOpts.map((o) => o.trim()).filter(Boolean);
  if (cleaned.length === 1) {
    const single = cleaned[0] ?? '';
    const byLine = single.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (byLine.length > 1) {
      cleaned = byLine;
    } else {
      const byMarker = single
        .split(/(?=(?:^|\s)[A-Da-d1-4][).:]\s+)/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (byMarker.length > 1) cleaned = byMarker;
    }
  }
  if (cleaned.length <= 5) return cleaned;
  const optStart = /^([A-Da-d1-4][).:]|-|\*)\s+/;
  const grouped: string[] = [];
  for (const line of cleaned) {
    if (grouped.length === 0 || optStart.test(line)) {
      grouped.push(line);
    } else {
      grouped[grouped.length - 1] = `${grouped[grouped.length - 1]} ${line}`;
    }
  }
  return grouped;
}

export function StudentClassroomPage() {
  const { profile } = useSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedCourseId = searchParams.get('course') ?? '';
  const [classroomTab, setClassroomTab] = useState<'timeline' | 'engagements' | 'assignments'>('timeline');
  const setSelectedCourseId = (courseId: string) => {
    if (courseId) {
      setSearchParams({ course: courseId });
    } else {
      setSearchParams({});
    }
  };
  const [draftAnswers, setDraftAnswers] = useState<Map<string, string>>(() => new Map());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const queryClient = useQueryClient();
  const uid = profile?.id ?? '';

  const {
    data,
    isLoading: loading,
    error: queryError,
  } = useQuery({
    queryKey: studentQueryKeys.classroom(uid),
    enabled: Boolean(uid),
    queryFn: async () => {
    const enrollments = await fetchAll<Enrollment>((from, to) =>
      supabase.from('enrollments').select('*').eq('student_id', uid).range(from, to),
    );
    const courseIds = Array.from(new Set(enrollments.map((e) => e.course_id)));
    const batchIds = Array.from(new Set(enrollments.map((e) => e.batch_id)));

    if (courseIds.length === 0) {
      return {
        enrollments,
        courses: [] as Course[],
        batches: [] as Batch[],
        facultyProfiles: [] as Array<Pick<Profile, 'id' | 'full_name' | 'email'>>,
        sessions: [] as SessionRow[],
        attempts: [] as TestAttemptRow[],
        classItems: [] as ClassItemRow[],
        responses: [] as ClassResponseRow[],
        practiceSets: [] as PracticePathItem[],
      };
    }

    const [courses, batches, sessions, attempts, classItems, responses, practiceSets] = await Promise.all([
      fetchAll<Course>((from, to) =>
        supabase.from('courses').select('*').in('id', courseIds).range(from, to),
      ),
      fetchAll<Batch>((from, to) =>
        supabase.from('batches').select('*').in('id', batchIds).range(from, to),
      ),
      fetchAll<SessionRow>((from, to) =>
        supabase.from('sessions').select('*').in('course_id', courseIds).order('n').range(from, to),
      ),
      fetchAll<TestAttemptRow>((from, to) =>
        supabase.from('test_attempts').select('*').eq('student_id', uid).range(from, to),
      ),
      fetchAll<ClassItemRow>((from, to) =>
        supabase
          .from('class_items')
          .select('*')
          .in('course_id', courseIds)
          .order('week')
          .order('created_at')
          .range(from, to),
      ),
      fetchAll<ClassResponseRow>((from, to) =>
        supabase.from('class_responses').select('*').eq('student_id', uid).range(from, to),
      ),
      rpc<PracticePathItem[]>('student_list_practice_sets').catch(() => [] as PracticePathItem[]),
    ]);

    const facultyIds = Array.from(new Set(courses.map((c) => c.faculty_id)));
    const facultyProfiles =
      facultyIds.length > 0
        ? await fetchAll<Pick<Profile, 'id' | 'full_name' | 'email'>>((from, to) =>
            supabase.from('profiles').select('id, full_name, email').in('id', facultyIds).range(from, to),
          )
        : [];

    return {
      enrollments,
      courses,
      batches,
      facultyProfiles,
      sessions,
      attempts,
      classItems,
      responses,
      practiceSets: practiceSets ?? [],
    };
    },
  });
  const error = queryError ? errorMessage(queryError) : null;
  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: studentQueryKeys.all });
  };

  const activeCourse =
    selectedCourseId ? (data?.courses ?? []).find((c) => c.id === selectedCourseId) ?? null : null;

  const activeEnrollment = activeCourse
    ? (data?.enrollments ?? []).find((e) => e.course_id === activeCourse.id)
    : undefined;
  const activeBatch = activeEnrollment
    ? (data?.batches ?? []).find((b) => b.id === activeEnrollment.batch_id) ?? null
    : null;
  const activeFaculty = activeCourse
    ? (data?.facultyProfiles ?? []).find((p) => p.id === activeCourse.faculty_id) ?? null
    : null;

  const courseSessions = activeCourse
    ? (data?.sessions ?? []).filter((s) => s.course_id === activeCourse.id).sort((a, b) => a.n - b.n)
    : [];
  const todaySession =
    courseSessions.find((s) => s.status === 'active' || s.status === 'conducted') ?? null;

  async function submitTask(item: ClassItemRow) {
    const val = (draftAnswers.get(item.id) ?? '').trim();
    if (!val) return;
    setBusyId(item.id);
    setNotice(null);
    try {
      const score = await rpc<number>('submit_class_response', {
        p_item_id: item.id,
        p_answer: { value: val },
      });
      setNotice({
        text: item.task_type === 'poll' ? 'Response recorded.' : `Submitted. Score: ${score}`,
        ok: true,
      });
      reload();
    } catch (err) {
      setNotice({ text: errorMessage(err), ok: false });
    } finally {
      setBusyId(null);
    }
  }

  async function openPrivateResource(filePath: string) {
    setBusyId(filePath);
    try {
      const { data: signed, error: signErr } = await supabase.storage
        .from('class-files')
        .createSignedUrl(filePath, 300);
      if (signErr || !signed?.signedUrl) {
        throw new Error(signErr?.message ?? 'not_found');
      }
      window.open(signed.signedUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setNotice({ text: errorMessage(err), ok: false });
    } finally {
      setBusyId(null);
    }
  }

  const weekBuckets = (() => {
    const groups = new Map<string, SessionRow[]>();
    for (let i = 0; i < courseSessions.length; i++) {
      const s = courseSessions[i]!;
      const k = s.scheduled_date ? weekOf(s.scheduled_date) : `week-${Math.floor(i / 2) + 1}`;
      const arr = groups.get(k) ?? [];
      arr.push(s);
      groups.set(k, arr);
    }
    if (groups.size === 0) groups.set('week-1', []);
    const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const todayWeek = weekOf(todayIso);
    return Array.from(groups.entries()).map(([key, sessList], idx) => {
      const firstDate = sessList.find((s) => s.scheduled_date)?.scheduled_date ?? null;
      const isNow =
        key === todayWeek ||
        (sessList.some((s) => s.status === 'active') && !sessList.every((s) => s.status === 'conducted'));
      const allDone = sessList.length > 0 && sessList.every((s) => s.status === 'conducted');
      return {
        weekNum: idx + 1,
        key,
        dateLabel: firstDate ? formatDateIst(firstDate) : `Week ${idx + 1}`,
        tag: isNow ? 'This week' : allDone ? 'Done' : 'Upcoming',
        isNow,
        sessions: sessList,
      };
    });
  })();

  const responseMap = new Map((data?.responses ?? []).map((r) => [r.item_id, r]));
  const itemsByWeek = new Map<number, ClassItemRow[]>();
  for (const item of data?.classItems ?? []) {
    if (!activeCourse || item.course_id !== activeCourse.id) continue;
    const arr = itemsByWeek.get(item.week) ?? [];
    arr.push(item);
    itemsByWeek.set(item.week, arr);
  }

  return (
    <StudentShell
      activeTab="classroom"
      hasTodayLab={Boolean(todaySession)}
      todaySessionId={todaySession?.id ?? null}
    >
      <div className="st-stack-lg">
        {loading && !data ? <Skeleton variant="list" rows={4} label="Loading classroom…" /> : null}
        {error ? <ErrorState message={error} onRetry={reload} /> : null}
        {notice ? <Banner tone={notice.ok ? 'ok' : 'err'}>{notice.text}</Banner> : null}

        {data && data.courses.length === 0 ? (
          <Empty title="No courses joined yet" body="Join a course using your batch class code on Home." />
        ) : null}

        {data && data.courses.length > 0 && !activeCourse ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 18,
              minHeight: 'calc(100dvh - 140px)',
            }}
          >
            <div>
              <div className="page-kicker">ENROLLED COURSES</div>
              <h1 className="page-title">Courses</h1>
              <p className="st-ink-2">
                Select a course to open its classroom timeline, scheduled labs, tasks, and resources.
              </p>
            </div>

            {(() => {
              const currentCourses = data.courses.filter((c) => c.final_status !== 'coe_accepted');
              const previousCourses = data.courses.filter((c) => c.final_status === 'coe_accepted');
              const regularCourses = currentCourses.filter((c) => classifyCourseCategory(c) === 'regular');
              const backpaperCourses = currentCourses.filter((c) => classifyCourseCategory(c) === 'backpaper');
              const valueAddedCourses = currentCourses.filter((c) => classifyCourseCategory(c) === 'value_added');

              const renderCourseCard = (course: Course, isPrevious = false) => {
                const enrollment = data.enrollments.find((e) => e.course_id === course.id);
                const batch = enrollment ? data.batches.find((b) => b.id === enrollment.batch_id) ?? null : null;
                const faculty = data.facultyProfiles.find((p) => p.id === course.faculty_id) ?? null;
                const cSessions = data.sessions.filter((s) => s.course_id === course.id);
                const cActiveLab = cSessions.find((s) => s.status === 'active' || s.status === 'conducted') ?? null;
                const cItemsCount = data.classItems.filter((item) => item.course_id === course.id).length;

                return (
                  <Card key={course.id}>
                    <div className="st-flex-col-between">
                      <div className="st-row-between">
                        <Chip tone={isPrevious ? 'neutral' : cActiveLab ? 'good' : 'neutral'}>{course.code}</Chip>
                        <Chip tone="neutral">{batch?.name ?? 'Enrolled'}</Chip>
                      </div>

                      <div>
                        <h3 className="st-h3-md">
                          {course.title}
                        </h3>
                        <div className="st-ink-2 st-mt-4">
                          {faculty?.full_name ?? 'Faculty'} · <span className="mono">{batch?.slot || 'Lab slot'}</span> ·{' '}
                          {batch?.room || 'Lab'}
                        </div>
                      </div>

                      <div className="st-ink-3 st-mt-auto">
                        {course.semester ? `${course.semester} · ` : ''}
                        {cSessions.length} lab session{cSessions.length === 1 ? '' : 's'} · {cItemsCount} classroom post
                        {cItemsCount === 1 ? '' : 's'}
                      </div>

                      <div className="st-row-wrap st-pt-4">
                        <button
                          type="button"
                          className="btn btn-primary field-sm"
                          onClick={() => setSelectedCourseId(course.id)}
                        >
                          Open classroom
                        </button>
                        {!isPrevious && cActiveLab ? (
                          <Link className="btn btn-teal field-sm" to={`/student/lab/${cActiveLab.id}`}>
                            Open today&apos;s lab
                          </Link>
                        ) : null}
                        {isPrevious ? (
                          <Link className="btn btn-ghost field-sm" to="/student/lab-file">
                            Lab file
                          </Link>
                        ) : null}
                      </div>
                    </div>
                  </Card>
                );
              };

              const currentSections: Array<{ key: string; label: string; items: Course[]; emptyText: string }> = [
                {
                  key: 'regular',
                  label: 'Regular',
                  items: regularCourses,
                  emptyText: 'No regular courses in the current semester.',
                },
                {
                  key: 'backpaper',
                  label: 'Backpaper',
                  items: backpaperCourses,
                  emptyText: 'No backpaper courses in the current semester.',
                },
                {
                  key: 'value_added',
                  label: 'Value-added',
                  items: valueAddedCourses,
                  emptyText: 'No value-added courses in the current semester.',
                },
              ];

              return (
                <>
                  <section
                    aria-label="Current semester courses"
                    style={{
                      flex: '7 1 0',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 16,
                      padding: 16,
                      borderRadius: 10,
                      border: '1px solid var(--border)',
                      background: 'var(--surface)',
                    }}
                  >
                    <div className="st-row-between">
                      <h2 className="st-h2-sm">
                        Current semester
                      </h2>
                      <Chip tone="good">{currentCourses.length} course{currentCourses.length === 1 ? '' : 's'}</Chip>
                    </div>

                    {currentSections.map((sec) => (
                      <div key={sec.key} className="st-stack-xs">
                        <div className="st-row">
                          <span className="st-uppercase-kicker">
                            {sec.label}
                          </span>
                          <span className="st-ink-3">({sec.items.length})</span>
                        </div>
                        {sec.items.length > 0 ? (
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
                              gap: 12,
                            }}
                          >
                            {sec.items.map((course) => renderCourseCard(course, false))}
                          </div>
                        ) : (
                          <div className="st-ink-3">
                            {sec.emptyText}
                          </div>
                        )}
                      </div>
                    ))}
                  </section>

                  <section
                    aria-label="Previous courses"
                    style={{
                      flex: '3 1 0',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 12,
                      padding: 16,
                      borderRadius: 10,
                      border: '1px solid var(--border)',
                      background: 'var(--surface-alt)',
                    }}
                  >
                    <div className="st-row-between">
                      <h2 className="st-h2-sm">
                        Previous courses
                      </h2>
                      <Chip tone="neutral">{previousCourses.length} course{previousCourses.length === 1 ? '' : 's'}</Chip>
                    </div>

                    {previousCourses.length > 0 ? (
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
                          gap: 12,
                        }}
                      >
                        {previousCourses.map((course) => renderCourseCard(course, true))}
                      </div>
                    ) : (
                      <div className="st-ink-3">
                        No previous semester courses yet.
                      </div>
                    )}
                  </section>
                </>
              );
            })()}
          </div>
        ) : null}

        {activeCourse ? (
          <>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'flex-end',
                gap: 12,
              }}
            >
              <div>
                <div className="st-mb-8">
                  <button
                    type="button"
                    className="btn btn-ghost field-sm"
                    onClick={() => setSelectedCourseId('')}
                    
                  >
                    ← All courses
                  </button>
                </div>
                <div className="page-kicker">CLASSROOM TIMELINE</div>
                <h1 className="page-title">
                  {activeCourse.code} · {activeCourse.title}
                </h1>
              </div>

              {(data?.courses.length ?? 0) > 1 ? (
                <label className="field-label">
                  Course
                  <select
                    className="field field-sm"
                    value={activeCourse.id}
                    onChange={(e) => setSelectedCourseId(e.target.value)}
                  >
                    {(data?.courses ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} · {c.title}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>

            <Card>
              <div className="st-row-between st-text-13">
                <div>
                  <strong>{activeBatch?.name ?? 'Batch'}</strong> · {activeFaculty?.full_name ?? 'Faculty'} ·{' '}
                  <span className="mono">{activeBatch?.slot || 'Lab slot'}</span> · {activeBatch?.room || 'Lab'}
                </div>
                {todaySession ? (
                  <Link className="btn btn-teal field-sm" to={`/student/lab/${todaySession.id}`}>
                    Open today&apos;s lab
                  </Link>
                ) : null}
              </div>
            </Card>

            <Seg
              label="Classroom section"
              value={classroomTab}
              onChange={setClassroomTab}
              options={[
                { value: 'timeline', label: 'Timeline & Labs' },
                { value: 'engagements', label: 'Engagements' },
                { value: 'assignments', label: 'Assignments & Assessments' },
              ]}
            />

            {classroomTab === 'engagements' ? (
              <StudentEngagementsPage embeddedCourseId={activeCourse.id} />
            ) : classroomTab === 'assignments' ? (
              <StudentAssignmentsPage embeddedCourseId={activeCourse.id} />
            ) : (
              <>

            {(() => {
              const pathSets = (data?.practiceSets ?? [])
                .filter((ps) => ps.course_id === activeCourse.id)
                .sort(
                  (a, b) =>
                    (a.co_code || 'CO9').localeCompare(b.co_code || 'CO9') ||
                    a.updated_at.localeCompare(b.updated_at),
                );
              const completedCount = pathSets.filter(
                (ps) => ps.question_count > 0 && ps.solved_count >= ps.question_count,
              ).length;
              return (
                <Card
                  title="Learning path"
                  actions={
                    pathSets.length > 0 ? (
                      <Chip tone={completedCount === pathSets.length ? 'good' : 'neutral'}>
                        {completedCount}/{pathSets.length} modules completed
                      </Chip>
                    ) : undefined
                  }
                >
                  {pathSets.length === 0 ? (
                    <div className="st-text-13" style={{ color: 'var(--muted)' }}>
                      No learning path modules published for this course yet.
                    </div>
                  ) : (
                    <div className="lp-track">
                      {pathSets.map((ps, idx) => {
                        const done = ps.question_count > 0 && ps.solved_count >= ps.question_count;
                        const started = ps.solved_count > 0 && !done;
                        const prev = idx > 0 ? pathSets[idx - 1] : null;
                        const prevDone = prev ? prev.question_count > 0 && prev.solved_count >= prev.question_count : false;
                        const connectorClass =
                          prevDone && done ? 'is-connected' : prevDone ? 'is-active' : '';
                        return (
                          <div key={ps.id} className="lp-step">
                            {idx > 0 ? (
                              <div className={`lp-connector ${connectorClass}`} aria-hidden="true" />
                            ) : null}
                            <Link
                              to={`/student/practice/${ps.id}`}
                              className={`lp-tile ${idx % 2 === 0 ? 'lp-tile--left' : 'lp-tile--right'} ${done ? 'is-solved' : started ? 'is-started' : ''}`}
                              style={{ animationDelay: `${(idx % 4) * 0.55}s` }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                                <span className="lp-node mono">
                                  {done ? '✓' : idx + 1}
                                </span>
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>{ps.title}</div>
                                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                                    Module {idx + 1} · {ps.topic || activeCourse.title} · {ps.co_code || 'CO1'}
                                  </div>
                                </div>
                              </div>
                              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2, flexShrink: 0 }}>
                                <span className="mono" style={{ fontSize: 12, fontWeight: 600, color: done ? '#137333' : started ? '#9A3412' : 'var(--ink)' }}>
                                  {done ? 'Solved' : started ? 'In progress' : 'Solve →'}
                                </span>
                                <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                                  {ps.solved_count}/{ps.question_count}
                                </span>
                              </div>
                            </Link>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Card>
              );
            })()}

            <Card title="Scheduled labs" flush>
              <div className="st-overflow-x">
                <table>
                  <thead>
                    <tr>
                      <th>Session</th>
                      <th>Date</th>
                      <th>Topic</th>
                      <th>Pre-test</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {courseSessions
                      .filter((s) => s.status === 'active' || s.status === 'conducted')
                      .map((s) => {
                        const pre = (data?.attempts ?? []).find(
                          (a) => a.session_id === s.id && a.bank === 'pre',
                        );
                        return (
                          <tr key={s.id}>
                            <td className="mono">S{s.n}</td>
                            <td className="mono st-text-12" >
                              {s.scheduled_date ? formatDateIst(s.scheduled_date) : '—'}
                            </td>
                            <td>{s.topic}</td>
                            <td className="mono">
                              {pre?.submitted_at ? (
                                `Done ${pre.score ?? 0}/5`
                              ) : s.status === 'active' ? (
                                <Link className="btn field-sm" to={`/student/test/${s.id}/pre`}>
                                  Take pre-test
                                </Link>
                              ) : (
                                'Closed'
                              )}
                            </td>
                            <td className="st-num">
                              <Link className="btn field-sm" to={`/student/lab/${s.id}`}>
                                Open lab
                              </Link>
                            </td>
                          </tr>
                        );
                      })}
                    {courseSessions.filter((s) => s.status === 'active' || s.status === 'conducted').length === 0 ? (
                      <tr>
                        <td colSpan={5} className="st-center-empty">
                          No active labs scheduled yet.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </Card>

            <div className="st-stack-md">
              {weekBuckets.map((wk) => {
                const wkItems = itemsByWeek.get(wk.weekNum) ?? [];
                const topicsSummary =
                  wk.sessions.map((s) => `S${s.n} ${s.topic}`).join(' · ') || `${activeCourse.code}`;
                return (
                  <div
                    key={wk.key}
                    className="timeline-row"
                  >
                    <div className="timeline-date">
                      <div className="mono st-text-13 st-bold" >
                        {wk.dateLabel}
                      </div>
                      <div style={{ fontSize: 11, color: wk.isNow ? 'var(--assist)' : 'var(--muted)' }}>
                        {wk.tag}
                      </div>
                    </div>

                    <div
                      style={{
                        background: 'var(--surface)',
                        border: `1px solid ${wk.isNow ? 'var(--ink)' : 'var(--border)'}`,
                        borderRadius: 6,
                        padding: '12px 16px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div className="st-row-between">
                        <strong>Week {wk.weekNum}</strong>
                        <span className="st-muted-sm">{topicsSummary}</span>
                      </div>

                      {wkItems.length === 0 && wk.sessions.length === 0 ? (
                        <div className="st-muted-sm">Nothing posted yet for this week.</div>
                      ) : null}

                      {wkItems.map((item) => {
                        const g = KIND_GLYPH[item.kind];
                        const resp = responseMap.get(item.id);
                        const curVal = draftAnswers.get(item.id) ?? resp?.answer.value ?? '';

                        return (
                          <div
                            key={item.id}
                            style={{
                              borderTop: '1px solid var(--border-soft)',
                              paddingTop: 10,
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 8,
                            }}
                          >
                            <div className="timeline-item-head">
                              <span
                                className="mono"
                                style={{
                                  width: 26,
                                  height: 26,
                                  flexShrink: 0,
                                  borderRadius: 5,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  fontSize: 12,
                                  fontWeight: 600,
                                  background: g.bg,
                                  color: g.fg,
                                }}
                              >
                                {g.glyph}
                              </span>
                              <div className="st-flex-1">
                                <div className="st-text-13 st-bold">{item.title}</div>
                                {item.body ? (
                                  <div className="st-muted-sm st-mt-2">{item.body}</div>
                                ) : null}
                                {item.kind === 'announcement' ? (
                                  <div className="mono st-item-meta" >
                                    {formatTimeIst(item.created_at)}
                                  </div>
                                ) : null}
                              </div>

                              <div className="st-ml-auto">
                                {item.kind === 'task' ? (
                                  resp ? (
                                    <Chip tone="good">
                                      {item.task_type === 'poll' ? 'Done' : `Done · ${resp.score ?? 0}/1`}
                                    </Chip>
                                  ) : (
                                    <Chip tone="warn">Open</Chip>
                                  )
                                ) : item.kind === 'resource' ? (
                                  item.file_path ? (
                                    <button
                                      type="button"
                                      className="btn field-sm"
                                      disabled={busyId === item.file_path}
                                      onClick={() => void openPrivateResource(item.file_path!)}
                                    >
                                      {busyId === item.file_path ? 'Opening…' : 'Open file'}
                                    </button>
                                  ) : item.url && isSafeHttpUrl(item.url) ? (
                                    <a
                                      className="btn field-sm"
                                      href={item.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                    >
                                      Open link
                                    </a>
                                  ) : (
                                    <Chip tone="neutral">Resource</Chip>
                                  )
                                ) : (
                                  <Chip tone="neutral">Announcement</Chip>
                                )}
                              </div>
                            </div>

                            {item.kind === 'task' ? (
                              <div className="timeline-task-body">
                                {item.payload.code ? (
                                  <pre
                                    className="mono"
                                    style={{
                                      margin: 0,
                                      padding: 10,
                                      background: 'var(--surface-alt)',
                                      border: '1px solid var(--border-soft)',
                                      borderRadius: 5,
                                      fontSize: 12,
                                      overflowX: 'auto',
                                    }}
                                  >
                                    {item.payload.code}
                                  </pre>
                                ) : null}

                                {(item.task_type === 'quiz' || item.task_type === 'poll') &&
                                Array.isArray(item.payload.options) &&
                                item.payload.options.length > 0 ? (
                                  <div className="st-row-wrap">
                                    {normalizeMcqOptions(item.payload.options).map((opt, idx) => {
                                      const optVal = String(idx);
                                      return (
                                        <label
                                          key={`${item.id}-opt-${idx}`}
                                          style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 6,
                                            padding: '6px 10px',
                                            borderRadius: 5,
                                            border: `1px solid ${curVal === optVal ? 'var(--ink)' : 'var(--border-soft)'}`,
                                            fontSize: 12,
                                            cursor: 'pointer',
                                          }}
                                        >
                                          <input
                                            type="radio"
                                            name={`task-${item.id}`}
                                            checked={curVal === optVal}
                                            onChange={() =>
                                              setDraftAnswers((prev) => new Map(prev).set(item.id, optVal))
                                            }
                                          />
                                          <span>{opt}</span>
                                        </label>
                                      );
                                    })}
                                  </div>
                                ) : (
                                  <input
                                    className="field field-sm mono st-max-420"
                                    aria-label={`Answer for ${item.title}`}
                                    placeholder="Write your answer…"
                                    value={curVal}
                                    onChange={(e) =>
                                      setDraftAnswers((prev) => new Map(prev).set(item.id, e.target.value))
                                    }
                                  />
                                )}

                                <div>
                                  <button
                                    type="button"
                                    className="btn btn-teal field-sm"
                                    disabled={busyId === item.id || !curVal.trim()}
                                    onClick={() => void submitTask(item)}
                                  >
                                    {busyId === item.id ? 'Submitting…' : resp ? 'Update answer' : 'Submit answer'}
                                  </button>
                                </div>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
              </>
            )}
          </>
        ) : null}
      </div>
    </StudentShell>
  );
}
