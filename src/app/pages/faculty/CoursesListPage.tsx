import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { NotificationBell } from '../../../components/NotificationBell';
import { ThemeToggle } from '../../../components/ThemeToggle';
import { TopbarClock } from '../../../components/TopbarClock';
import { useAppTheme } from '../../../lib/theme';
import {
  Banner,
  Card,
  Chip,
  AppFooter,
  Elzeo,
  Empty,
  ErrorNote,
  Loading,
  Modal,
  PageHead,
  Wordmark,
  statusTone,
} from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { todayIso } from '../../../lib/format';
import { useLoad } from '../../../lib/hooks';
import { useSession } from '../../../lib/session';
import { fetchAll, rpc, supabase } from '../../../lib/supabase';
import { FeedbackInsightsCard } from '../../components/FeedbackInsightsCard';
import { HierarchyMeetingsCard } from '../../components/HierarchyMeetingsCard';
import { InteractiveAcademicCalendar } from '../../components/InteractiveAcademicCalendar';
import { RolePortalToggle } from '../../components/RolePortalToggle';
import {
  StaffProfilePanel,
  readLocalSectionTimetables,
  readLocalStaffProfile,
} from '../../components/StaffProfilePanel';
import { TimetableGridCard } from '../../components/TimetableGridCard';
import type { SectionTimetableRecord } from '../../../lib/logic/staffProfile';
import type {
  Course,
  Department,
  School,
  SessionRow,
  StaffTimetableEntry,
  StaffTimetablePeriod,
} from '../../../lib/types';

export type FacultyPortalTab = 'dashboard' | 'courses' | 'profile';

const CLASS_YEARS = ['I Yr', 'II Yr', 'III Yr', 'IV Yr', 'V Yr'] as const;
const COURSE_CATEGORIES = [
  { value: 'regular', label: 'Regular' },
  { value: 'backpaper', label: 'Backpaper' },
  { value: 'value_added', label: 'Value-added' },
] as const;
type CourseCategory = (typeof COURSE_CATEGORIES)[number]['value'];

export function CoursesListPage({ initialTab }: { initialTab?: FacultyPortalTab } = {}) {
  const { profile, institution, signOut } = useSession();
  const [themeMode] = useAppTheme();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = initialTab ?? searchParams.get('tab');
  const rawSub = searchParams.get('sub');
  const activeTab: FacultyPortalTab =
    rawTab === 'courses' || rawTab === 'profile' || rawTab === 'dashboard' ? rawTab : 'dashboard';
  const profileInitialSection: 'profile' | 'timetable' =
    rawSub === 'timetable' ? 'timetable' : 'profile';

  const setPortalTab = (next: FacultyPortalTab, sub?: 'profile' | 'timetable') => {
    if (initialTab === 'profile') {
      navigate(next === 'profile' ? `/faculty/profile${sub ? `?sub=${sub}` : ''}` : `/faculty?tab=${next}`);
      return;
    }
    if (next === 'dashboard') {
      setSearchParams({});
      return;
    }
    setSearchParams(sub ? { tab: next, sub } : { tab: next });
  };
  const [modalOpen, setModalOpen] = useState(false);
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null);
  const [schoolId, setSchoolId] = useState('');
  const [programme, setProgramme] = useState('B.Tech');
  const [deptId, setDeptId] = useState(profile?.department_id ?? '');
  const [year, setYear] = useState('2026-27');
  const [classYear, setClassYear] = useState<string>('II Yr');
  const [semester, setSemester] = useState('IV');
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [ltpc, setLtpc] = useState('0-0-2-1');
  const [labHours, setLabHours] = useState<number>(1);
  const [courseCategory, setCourseCategory] = useState<CourseCategory>('regular');
  const [busy, setBusy] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);

  const { data, loading, error, reload } = useLoad(async () => {
    const uid = profile?.id ?? '';
    const [courses, schools, departments, ttRes, spRes] = await Promise.all([
      fetchAll<Course>((from, to) =>
        supabase
          .from('courses')
          .select('*')
          .eq('faculty_id', uid)
          .order('created_at', { ascending: false })
          .range(from, to),
      ),
      fetchAll<School>((from, to) =>
        supabase.from('schools').select('*').order('name').range(from, to),
      ).catch(() => [] as School[]),
      fetchAll<Department>((from, to) =>
        supabase.from('departments').select('*').order('name').range(from, to),
      ),
      uid
        ? (async (): Promise<SectionTimetableRecord[]> => {
            try {
              const r = await supabase
                .from('section_timetables')
                .select('*')
                .eq('faculty_id', uid)
                .order('updated_at', { ascending: false });
              return !r.error && Array.isArray(r.data) ? (r.data as SectionTimetableRecord[]) : [];
            } catch {
              return [];
            }
          })()
        : Promise.resolve([] as SectionTimetableRecord[]),
      uid
        ? (async () => {
            try {
              const r = await supabase
                .from('staff_profiles')
                .select('period_count, timetable_periods, timetable_entries, updated_at')
                .eq('user_id', uid)
                .maybeSingle();
              return !r.error && r.data ? r.data : null;
            } catch {
              return null;
            }
          })()
        : Promise.resolve(null),
    ]);

    const localTts = uid ? readLocalSectionTimetables().filter((t) => t.faculty_id === uid) : [];
    const mergedTimetables = ttRes.length > 0 ? ttRes : localTts;

    let timetables: SectionTimetableRecord[] = mergedTimetables;
    if (timetables.length === 0 && uid) {
      const localSp = readLocalStaffProfile(uid);
      const rawPeriods = (
        (spRes?.timetable_periods as StaffTimetablePeriod[] | undefined)?.length
          ? spRes?.timetable_periods
          : localSp?.timetable_periods
      ) as StaffTimetablePeriod[] | undefined;
      const rawEntries = (
        spRes?.timetable_entries && Object.keys(spRes.timetable_entries as Record<string, StaffTimetableEntry>).length > 0
          ? spRes.timetable_entries
          : localSp?.timetable_entries
      ) as Record<string, StaffTimetableEntry> | undefined;

      if (rawPeriods && rawPeriods.length > 0) {
        const firstApproved = courses.find((c) => c.plan_status === 'approved') ?? courses[0];
        timetables = [
          {
            id: `profile-tt-${uid}`,
            institution_id: profile?.institution_id ?? '',
            department_id: profile?.department_id ?? null,
            faculty_id: uid,
            faculty_name: profile?.full_name ?? '',
            class_label: firstApproved
              ? `${firstApproved.programme} · Sem ${firstApproved.semester} · ${firstApproved.section}`
              : 'My Timetable',
            semester: firstApproved?.semester ?? '',
            section: firstApproved?.section ?? '',
            period_count: rawPeriods.length,
            periods: rawPeriods.map((p) => ({
              periodNo: p.periodNo,
              label: p.label,
              startTime: p.startTime,
              endTime: p.endTime,
            })),
            entries: rawEntries ?? {},
            status: 'draft',
            hod_remark: '',
            submitted_at: null,
            decided_at: null,
            updated_at: String(spRes?.updated_at ?? new Date().toISOString()),
          },
        ];
      }
    }

    const courseIds = courses.map((c) => c.id);
    const [sessions, enrollments] = courseIds.length
      ? await Promise.all([
          fetchAll<SessionRow>((from, to) =>
            supabase
              .from('sessions')
              .select('*')
              .in('course_id', courseIds)
              .order('n', { ascending: true })
              .range(from, to),
          ).catch(() => [] as SessionRow[]),
          fetchAll<{ course_id: string }>((from, to) =>
            supabase
              .from('enrollments')
              .select('course_id')
              .in('course_id', courseIds)
              .range(from, to),
          ).catch(() => [] as Array<{ course_id: string }>),
        ])
      : [[] as SessionRow[], [] as Array<{ course_id: string }>];

    return { courses, schools, departments, sessions, enrollments, timetables };
  }, [profile?.id]);

  const activeSchoolId =
    schoolId ||
    profile?.school_id ||
    data?.departments.find((d) => d.id === (deptId || profile?.department_id))?.school_id ||
    data?.schools[0]?.id ||
    '';

  const visibleDepartments = (data?.departments ?? []).filter(
    (d) => !activeSchoolId || d.school_id === activeSchoolId,
  );
  const activeDeptId =
    visibleDepartments.find((d) => d.id === (deptId || profile?.department_id))?.id ||
    visibleDepartments[0]?.id ||
    '';

  function openNewModal() {
    setEditingCourseId(null);
    setFormErr(null);
    setCode('');
    setTitle('');
    setLtpc('0-0-2-1');
    setProgramme('B.Tech');
    setSemester('IV');
    setClassYear('II Yr');
    setYear('2026-27');
    setLabHours(1);
    setCourseCategory('regular');
    setModalOpen(true);
  }

  function openEditModal(c: Course) {
    setEditingCourseId(c.id);
    setFormErr(null);
    const dept = data?.departments.find((d) => d.id === c.department_id);
    setSchoolId(dept?.school_id ?? '');
    setDeptId(c.department_id ?? '');
    setProgramme(c.programme);
    setYear(c.academic_year);
    setClassYear(c.section || 'II Yr');
    setSemester(c.semester);
    setCode(c.code);
    setTitle(c.title);
    setLtpc(c.ltpc);
    setLabHours(1);
    setCourseCategory(c.course_category ?? 'regular');
    setModalOpen(true);
  }

  async function handleDelete(c: Course) {
    if (!window.confirm(`Delete draft course ${c.code} · ${c.title}?`)) return;
    setBusy(true);
    try {
      const { error: delErr } = await supabase.from('courses').delete().eq('id', c.id);
      if (delErr) throw new Error(delErr.message);
      reload();
    } catch (err) {
      setFormErr(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setFormErr(null);
    setBusy(true);
    try {
      const targetDept = activeDeptId || profile?.department_id || data?.departments[0]?.id || null;
      if (editingCourseId) {
        const { error: updErr } = await supabase
          .from('courses')
          .update({
            code: code.trim(),
            title: title.trim(),
            ltpc: ltpc.trim(),
            programme: programme.trim() || 'B.Tech',
            semester: semester.trim(),
            section: classYear,
            academic_year: year.trim(),
            department_id: targetDept,
            course_category: courseCategory,
          })
          .eq('id', editingCourseId);
        if (updErr) throw new Error(updErr.message);
        setModalOpen(false);
        setEditingCourseId(null);
        reload();
        return;
      }

      const newId = await rpc<string>('create_course', {
        p_code: code,
        p_title: title,
        p_ltpc: ltpc,
        p_programme: programme,
        p_semester: semester,
        p_section: classYear,
        p_academic_year: year,
        p_department_id: targetDept,
        p_course_category: courseCategory,
      });
      setModalOpen(false);
      setCode('');
      setTitle('');
      reload();
      navigate(`/faculty/c/${newId}/setup`);
    } catch (err) {
      setFormErr(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const today = todayIso();
  const courses = data?.courses ?? [];
  const allSessions = data?.sessions ?? [];
  const allEnrollments = data?.enrollments ?? [];
  const courseMap = new Map(courses.map((c) => [c.id, c]));
  const enrollmentCountByCourse = new Map<string, number>();
  for (const e of allEnrollments) {
    enrollmentCountByCourse.set(e.course_id, (enrollmentCountByCourse.get(e.course_id) ?? 0) + 1);
  }
  const sessionsByCourse = new Map<string, SessionRow[]>();
  for (const s of allSessions) {
    const list = sessionsByCourse.get(s.course_id) ?? [];
    list.push(s);
    sessionsByCourse.set(s.course_id, list);
  }
  const todaySessions = allSessions.filter((s) => s.scheduled_date === today);
  const conductedSessionsCount = allSessions.filter((s) => s.status === 'conducted').length;
  const approvedCoursesCount = courses.filter((c) => c.plan_status === 'approved').length;
  const attentionCourses = courses.filter(
    (c) => c.plan_status === 'draft' || c.plan_status === 'declined',
  );

  const navTabs: Array<{ id: FacultyPortalTab; label: string }> = [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'courses', label: `My courses (${courses.length})` },
    { id: 'profile', label: 'My profile' },
  ];

  return (
    <div className="student-shell-root" style={{ minHeight: '100vh' }}>
      <header className="no-print faculty-portal-header">
        <div className="student-header-row1 st-header-brand">
          <button
            type="button"
            onClick={() => setPortalTab('dashboard')}
            style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'inherit', font: 'inherit' }}
          >
            <Wordmark dark={themeMode === 'dark'} sub="Assist" />
          </button>
          <span className="student-elzeo-desktop">
            <Elzeo dark={themeMode === 'dark'} />
          </span>
        </div>

        <nav
          aria-label="Faculty navigation"
          className="no-print faculty-portal-nav"
        >
          {navTabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                className={`faculty-nav-pill${active ? ' active' : ''}`}
                onClick={() => setPortalTab(t.id)}
              >
                <span className="nav-label">{t.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="faculty-portal-actions st-row" style={{ gap: 8 }}>
          <ThemeToggle darkHeader={themeMode === 'dark'} />
          <NotificationBell variant={themeMode === 'dark' ? 'dark' : 'light'} align="right" />
          {profile?.role === 'hod' ? <RolePortalToggle active="faculty" dark={themeMode === 'dark'} /> : null}
          <span
            className="mono student-user-label"
            style={{ color: themeMode === 'dark' ? '#E2E8F0' : 'var(--ink)', fontSize: 12, fontWeight: 500 }}
          >
            {profile?.full_name || profile?.email}
          </span>
          <button
            type="button"
            className="btn field-sm"
            onClick={() => void signOut()}
          >
            Sign out
          </button>
          <TopbarClock variant={themeMode === 'dark' ? 'dark' : 'light'} />
        </div>
      </header>

      <main style={{ maxWidth: 1180, margin: '0 auto', padding: '24px 20px 84px', display: 'flex', flexDirection: 'column', gap: 18 }}>
        {error ? <ErrorNote message={error} /> : null}
        {loading && !data ? <Loading label="Loading faculty workspace…" /> : null}

        {activeTab === 'profile' ? (
          <StaffProfilePanel
            key={profileInitialSection}
            portalLabel="FACULTY PORTAL"
            initialSection={profileInitialSection}
          />
        ) : activeTab === 'courses' ? (
          <>
            <PageHead
              kicker={`FACULTY WORKSPACE · ${institution?.name ?? 'XEIO'}`}
              title="My courses"
              lead="Plan lab courses, generate assessments, run live sessions, and export NBA/NAAC course files."
              actions={
                <button type="button" className="btn btn-primary" onClick={openNewModal}>
                  New course
                </button>
              }
            />

            {data && courses.length === 0 ? (
              <Empty
                title="No courses yet"
                body="Create a course to get started."
                action={
                  <button type="button" className="btn btn-primary" onClick={openNewModal}>
                    New course
                  </button>
                }
              />
            ) : (
              <div className="grid-2">
                {courses.map((c) => {
                  const canEdit = c.plan_status === 'draft' || c.plan_status === 'declined';
                  const canDelete = c.plan_status === 'draft';
                  const cSessions = sessionsByCourse.get(c.id) ?? [];
                  const cConducted = cSessions.filter((s) => s.status === 'conducted').length;
                  const cEnrolled = enrollmentCountByCourse.get(c.id) ?? 0;
                  return (
                    <Card
                      key={c.id}
                      title={`${c.code} · ${c.title}`}
                      actions={<Chip tone={statusTone(c.plan_status)}>{c.plan_status}</Chip>}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <div className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                          {c.section} · Sem {c.semester} · {c.academic_year} · <span style={{ whiteSpace: 'nowrap' }}>L-T-P-C {c.ltpc}</span>
                        </div>
                        <div className="mono" style={{ fontSize: 12 }}>
                          Students: <strong>{cEnrolled}</strong> · Sessions: <strong>{cConducted}/{cSessions.length}</strong> conducted
                        </div>
                        {c.plan_status === 'declined' && c.plan_remark ? (
                          <Banner tone="err">HOD remark: {c.plan_remark}</Banner>
                        ) : null}
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                          <Link className="btn btn-primary" to={`/faculty/c/${c.id}/setup`}>
                            Open workspace
                          </Link>
                          <Link className="btn" to={`/faculty/c/${c.id}/sessions`}>
                            Sessions
                          </Link>
                          {canEdit ? (
                            <button
                              type="button"
                              className="btn"
                              disabled={busy}
                              onClick={() => openEditModal(c)}
                            >
                              Edit
                            </button>
                          ) : null}
                          {canDelete ? (
                            <button
                              type="button"
                              className="btn"
                              disabled={busy}
                              onClick={() => void handleDelete(c)}
                            >
                              Delete
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <>
            <PageHead
              kicker={`FACULTY DASHBOARD · ${institution?.name ?? 'XEIO'}`}
              title={`Welcome, ${profile?.full_name || 'Faculty'}`}
              lead="Live overview of your lab courses, today's sessions, pending actions, and academic schedule."
            />

            {/* KPI Summary Row */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 14 }}>
              <Card>
                <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>ACTIVE COURSES</div>
                <div style={{ fontSize: 28, fontWeight: 700, marginTop: 4 }}>{courses.length}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                  {approvedCoursesCount} approved · {attentionCourses.length} need setup
                </div>
              </Card>
              <Card>
                <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>ENROLLED STUDENTS</div>
                <div style={{ fontSize: 28, fontWeight: 700, marginTop: 4 }}>{allEnrollments.length}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                  Across {courses.length} course{courses.length === 1 ? '' : 's'}
                </div>
              </Card>
              <Card>
                <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>SESSIONS CONDUCTED</div>
                <div style={{ fontSize: 28, fontWeight: 700, marginTop: 4 }}>
                  {conductedSessionsCount}
                  <span style={{ fontSize: 15, fontWeight: 500, color: 'var(--muted)' }}>
                    /{allSessions.length}
                  </span>
                </div>
                <div className="st-progress-track" style={{ marginTop: 8 }}>
                  <div
                    className="st-progress-fill"
                    style={{
                      width: `${allSessions.length > 0 ? Math.round((conductedSessionsCount / allSessions.length) * 100) : 0}%`,
                    }}
                  />
                </div>
              </Card>
              <Card>
                <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>TODAY ({today})</div>
                <div style={{ fontSize: 28, fontWeight: 700, marginTop: 4 }}>{todaySessions.length}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                  {todaySessions.length > 0 ? 'Lab session(s) scheduled today' : 'No lab scheduled today'}
                </div>
              </Card>
            </div>

            {/* Today's Labs & Course Attention Queue */}
            <div className="grid-2" style={{ alignItems: 'stretch', gap: 16 }}>
              <Card
                title={`Today's lab schedule (${today})`}
                actions={<Chip tone={todaySessions.length > 0 ? 'good' : 'neutral'}>{todaySessions.length} today</Chip>}
              >
                {todaySessions.length === 0 ? (
                  <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                    No lab sessions scheduled for today. Open a course workspace to plan or run any session.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {todaySessions.map((s) => {
                      const c = courseMap.get(s.course_id);
                      return (
                        <div
                          key={s.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 10,
                            padding: 10,
                            borderRadius: 10,
                            border: '1px solid var(--border)',
                            background: 'var(--surface-alt)',
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 600, fontSize: 13 }}>
                              {c?.code ?? 'Course'} · S{s.n}: {s.topic}
                            </div>
                            <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                              Status: {s.status}
                            </div>
                          </div>
                          <Link className="btn btn-teal field-sm" to={`/faculty/c/${s.course_id}/sessions?s=${s.n}`}>
                            Run / Monitor
                          </Link>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>

              <Card
                title="Courses & next actions"
                actions={
                  <button type="button" className="btn field-sm" onClick={() => setPortalTab('courses')}>
                    View all ({courses.length})
                  </button>
                }
              >
                {courses.length === 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                      No courses created yet. Create your first lab course to start planning sessions and AI assessments.
                    </div>
                    <div>
                      <button type="button" className="btn btn-primary field-sm" onClick={openNewModal}>
                        Create first course
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {courses.slice(0, 4).map((c) => {
                      const cSessions = sessionsByCourse.get(c.id) ?? [];
                      const cConducted = cSessions.filter((s) => s.status === 'conducted').length;
                      const cEnrolled = enrollmentCountByCourse.get(c.id) ?? 0;
                      const needsAction = c.plan_status === 'draft' || c.plan_status === 'declined';
                      return (
                        <div
                          key={c.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 10,
                            padding: 10,
                            borderRadius: 10,
                            border: '1px solid var(--border)',
                            background: 'var(--surface-alt)',
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <strong style={{ fontSize: 13 }}>{c.code} · {c.title}</strong>
                              <Chip tone={statusTone(c.plan_status)}>{c.plan_status}</Chip>
                            </div>
                            <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                              {c.section} · {cEnrolled} students · {cConducted}/{cSessions.length} sessions
                            </div>
                          </div>
                          <Link
                            className={`btn field-sm ${needsAction ? 'btn-primary' : ''}`}
                            to={`/faculty/c/${c.id}/${needsAction ? 'setup' : 'sessions'}`}
                          >
                            {needsAction ? 'Setup' : 'Workspace'}
                          </Link>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            </div>

            <TimetableGridCard
              id="faculty-dashboard-timetable"
              title="My Weekly Timetable"
              timetables={data?.timetables ?? []}
              emptyMessage="No timetable saved yet. Feed your periods and assign HOD-approved courses under My profile -> Timetable, then submit to your HOD for approval."
              actionsExtra={
                <button
                  type="button"
                  className="btn field-sm"
                  onClick={() => setPortalTab('profile', 'timetable')}
                >
                  {(data?.timetables?.length ?? 0) > 0 ? 'Manage / edit timetable' : 'Feed timetable'}
                </button>
              }
            />

            <FeedbackInsightsCard />
            <div className="grid-2" style={{ alignItems: 'start', gap: 16 }}>
              <HierarchyMeetingsCard
                title="Notifications & meetings (Students / HOD / Dean / CoE / VC)"
                allowNotify
                allowRequest
              />
              <InteractiveAcademicCalendar title="Calendar & approved meetings" />
            </div>
          </>
        )}
      </main>
      <AppFooter className="no-print" />

      <Modal
        open={modalOpen}
        title={editingCourseId ? 'Edit lab course' : 'New lab course'}
        onClose={() => {
          setModalOpen(false);
          setEditingCourseId(null);
        }}
      >
        <form onSubmit={handleCreate} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {formErr ? <Banner tone="err">{formErr}</Banner> : null}
          <div className="field-label">
            <span>Course type</span>
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }} role="radiogroup" aria-label="Course type">
              {COURSE_CATEGORIES.map((cat) => {
                const selected = courseCategory === cat.value;
                return (
                  <button
                    key={cat.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setCourseCategory(cat.value)}
                    className={selected ? 'btn btn-primary field-sm' : 'btn btn-ghost field-sm'}
                    style={{
                      flex: 1,
                      border: selected ? '1px solid var(--ink)' : '1px solid var(--border)',
                    }}
                  >
                    {cat.label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="grid-2">
            <label className="field-label">
              School
              <select
                className="field"
                value={activeSchoolId}
                onChange={(e) => {
                  setSchoolId(e.target.value);
                  setDeptId('');
                }}
              >
                {(data?.schools ?? []).length === 0 ? <option value="">Default school</option> : null}
                {(data?.schools ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-label">
              Programme
              <input
                className="field"
                required
                value={programme}
                onChange={(e) => setProgramme(e.target.value)}
                placeholder="B.Tech"
              />
            </label>
          </div>
          <div className="grid-2">
            <label className="field-label">
              Department
              <select
                className="field"
                value={activeDeptId}
                onChange={(e) => setDeptId(e.target.value)}
              >
                {visibleDepartments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.code} · {d.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-label">
              Academic year
              <input
                className="field mono"
                required
                value={year}
                onChange={(e) => setYear(e.target.value)}
                placeholder="2026-27"
              />
            </label>
          </div>
          <div className="grid-2">
            <label className="field-label">
              Class
              <select
                className="field"
                value={classYear}
                onChange={(e) => setClassYear(e.target.value)}
              >
                {CLASS_YEARS.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-label">
              Semester
              <input
                className="field"
                required
                value={semester}
                onChange={(e) => setSemester(e.target.value)}
                placeholder="IV"
              />
            </label>
          </div>
          <div className="grid-2">
            <label className="field-label">
              Course code
              <input
                className="field mono"
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="CSL-101"
              />
            </label>
            <label className="field-label">
              Course title
              <input
                className="field"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Programming in C Lab"
              />
            </label>
          </div>
          <div className="grid-2">
            <label className="field-label">
              L-T-P-C
              <input
                className="field mono"
                required
                value={ltpc}
                onChange={(e) => setLtpc(e.target.value)}
                placeholder="0-0-2-1"
              />
            </label>
            <label className="field-label">
              Number of lab hours
              <input
                className="field mono"
                type="number"
                min={1}
                required
                value={labHours}
                onChange={(e) => setLabHours(Math.max(1, Number(e.target.value) || 1))}
              />
              <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                1 hour = 2 sessions ({labHours * 2} sessions)
              </span>
            </label>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button type="button" className="btn" onClick={() => setModalOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? (editingCourseId ? 'Saving…' : 'Creating…') : editingCourseId ? 'Save changes' : 'Create course'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export default CoursesListPage;
