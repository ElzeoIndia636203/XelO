import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { fn, supabase } from '../../../lib/supabase';
import { downloadCsv } from '../../../lib/csv';
import { Modal, TimePicker } from '../../../components/ui';
import { computeReport, loadCourseData, type ComputedCourseReport } from '../../../lib/api/report';
import { comparePrnLast4 } from '../../../lib/logic/roster';
import { errorMessage } from '../../../lib/errors';
import { useSession } from '../../../lib/session';
import { ConsoleShell, type NavItem } from '../../components/ConsoleShell';
import { HierarchyMeetingsCard } from '../../components/HierarchyMeetingsCard';
import { InteractiveAcademicCalendar } from '../../components/InteractiveAcademicCalendar';
import { RolePortalToggle } from '../../components/RolePortalToggle';
import {
  StaffProfilePanel,
  readLocalSectionTimetables,
  writeLocalSectionTimetables,
} from '../../components/StaffProfilePanel';
import {
  TIMETABLE_DAYS,
  timetableCellKey,
  type SectionTimetableRecord,
} from '../../../lib/logic/staffProfile';
import { FeedbackLoopTab } from './FeedbackLoopTab';

// ── types ──────────────────────────────────────────────────────────────────

interface Course {
  id: string;
  code: string;
  title: string;
  batch_name: string;
  faculty_name: string;
  department_name: string;
  final_status: string | null;
  plan_status: string | null;
  endsem_status: string | null;
  // from course_stats RPC
  students: number;
  sessions_total: number;
  sessions_conducted: number;
  attendance_pct: number;
  completion_pct: number;
  at_risk: number;
  live_now: boolean;
}

interface ApprovalItem {
  id: string;
  kind: string;
  course_code: string;
  course_title: string;
  what: string;
  age_hours: number;
  entity_id: string;
}

interface AtRiskStudent {
  student_id: string;
  roll: string;
  name: string;
  course: string;
  code: string;
  reason: string;
  attendance_pct: number;
}

interface LiveLabRow {
  course_code: string;
  batch_name: string;
  room: string;
  slot: string;
  session_n: number;
  topic: string;
  started_at: string;
  ended_at: string | null;
  enrolled: number;
  present: number;
  pre_done: number;
  passed: number;
  struggling: number;
}

interface LiveExamRow {
  assessment_id: string;
  course_id: string;
  course_code: string;
  course_title: string;
  batch_name: string;
  room: string;
  stage: string;
  scheduled_at: string | null;
  activated_at: string | null;
  enrolled: number;
  started: number;
  submitted: number;
  absent: number;
  flagged: number;
  unreviewed_events: number;
}

interface PerformanceCourseSummary {
  course_id: string;
  academic_year: string;
  semester: string;
  course_code: string;
  course_title: string;
  faculty_name: string;
  enrolled: number;
  sessions_conducted: number;
  attendance_pct: number;
  completion_pct: number;
  avg_viva: number;
  below_att_count: number;
}

interface PerformanceStudentRow {
  student_id: string;
  roll_no: string;
  full_name: string;
  batch_name: string;
  attendance_pct: number;
  sessions_passed: number;
  sessions_conducted: number;
  pre_avg: number;
  post_avg: number;
  viva_avg: number;
}

interface EndsemPreviewData {
  assessment: {
    id: string;
    course_id: string;
    course_code: string;
    course_title: string;
    batch_id: string;
    batch_name: string;
    faculty_name: string;
    faculty_email: string;
    stage: string;
    hod_status: string;
    hod_remark: string | null;
    rules: Record<string, unknown>;
    scheduled_at: string | null;
    room: string;
  };
  outcomes: Array<{ id: string; code: string; statement: string; btl: number }>;
  questions: Array<{
    id: string;
    title: string;
    statement: string;
    co_code: string;
    difficulty: string;
    valid: boolean;
    visible_tests: number;
    hidden_tests: number;
    duplicate_in_bank: boolean;
  }>;
  checks: {
    selected_count: number;
    total_generated: number;
    duplicate_count: number;
    invalid_count: number;
    co_counts: Record<string, number>;
    difficulty_counts: Record<string, number>;
  };
}

interface BankQuestionRow {
  question_id: string;
  course_id: string;
  course_code: string;
  course_title: string;
  batch_name: string;
  co_code: string;
  difficulty: string;
  title: string;
  approved: boolean;
  valid: boolean;
  usage_count: number;
  created_at: string;
}

// ── helpers ────────────────────────────────────────────────────────────────

const STAGES = ['draft', 'submitted', 'hod_approved', 'sent', 'coe_accepted'] as const;
const STAGE_LABELS: Record<string, string> = {
  draft: 'Faculty draft',
  submitted: 'Submitted',
  hod_approved: 'HOD approved',
  sent: 'Sent to CoE',
  coe_accepted: 'Accepted by CoE',
};

function PipelineDots({ status }: { status: string | null }) {
  const idx = status ? STAGES.indexOf(status as typeof STAGES[number]) : -1;
  return (
    <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
      {STAGES.map((s, i) => (
        <span
          key={s}
          title={STAGE_LABELS[s]}
          style={{
            width: 10, height: 10, borderRadius: '50%',
            background: i <= idx ? 'var(--accent)' : 'var(--border)',
            display: 'inline-block',
          }}
        />
      ))}
      <span style={{ fontSize: '0.78rem', color: 'var(--muted)', marginLeft: 4 }}>
        {status ? STAGE_LABELS[status] ?? status : 'No marks yet'}
      </span>
    </span>
  );
}

function StatusChip({ status, kind }: { status: string | null; kind?: string }) {
  const map: Record<string, string> = {
    draft: 'var(--muted)', pending: '#d97706', approved: '#16a34a',
    rejected: '#dc2626', active: 'var(--accent)', completed: '#16a34a',
    submitted: '#d97706', hod_approved: 'var(--accent)',
    sent: '#7c3aed', coe_accepted: '#16a34a',
  };
  const s = status ?? 'draft';
  return (
    <span style={{
      fontSize: '0.72rem', fontWeight: 600, padding: '2px 8px',
      borderRadius: 4, background: (map[s] ?? 'var(--muted)') + '22',
      color: map[s] ?? 'var(--muted)', textTransform: 'capitalize',
    }}>
      {kind ? `${kind}: ` : ''}{s.replace(/_/g, ' ')}
    </span>
  );
}

function AgeLabel({ hours }: { hours: number }) {
  if (hours < 24) return <span style={{ color: 'var(--muted)', fontSize: '0.8rem' }}>{Math.round(hours)}h ago</span>;
  const days = Math.floor(hours / 24);
  const color = days >= 3 ? '#dc2626' : days >= 2 ? '#d97706' : 'var(--muted)';
  return <span style={{ color, fontSize: '0.8rem', fontWeight: days >= 2 ? 600 : 400 }}>{days}d ago</span>;
}

function AssistPanel({
  courses,
  pendingCount,
  onNavigate,
}: {
  courses: Course[];
  pendingCount: number;
  onNavigate: (tab: 'approvals' | 'courses' | 'live') => void;
}) {
  const items: Array<{ text: string; cta?: string; tab?: 'approvals' | 'courses' | 'live' }> = [];
  const lowAtt = courses.filter(c => c.attendance_pct < 75 && c.sessions_conducted >= 2);
  const lowComp = courses.filter(c => c.completion_pct < 50 && c.sessions_conducted >= 2);
  const highRisk = courses.filter(c => c.at_risk > 5);
  if (pendingCount > 0) {
    items.push({
      text: `${pendingCount} approval${pendingCount > 1 ? 's' : ''} waiting for your review.`,
      cta: 'Review approvals',
      tab: 'approvals',
    });
  }
  if (lowAtt.length > 0) {
    items.push({
      text: `${lowAtt.length} course${lowAtt.length > 1 ? 's have' : ' has'} attendance below 75% (${lowAtt.map(c => c.code).join(', ')}).`,
      cta: 'View courses',
      tab: 'courses',
    });
  }
  if (lowComp.length > 0) {
    items.push({
      text: `${lowComp.length} course${lowComp.length > 1 ? 's have' : ' has'} completion below 50% (${lowComp.map(c => c.code).join(', ')}).`,
      cta: 'View courses',
      tab: 'courses',
    });
  }
  if (highRisk.length > 0) {
    items.push({
      text: `${highRisk.map(c => c.code).join(', ')} ha${highRisk.length > 1 ? 've' : 's'} more than 5 students at risk. Review before the exam.`,
      cta: 'Check at-risk',
      tab: 'live',
    });
  }
  if (items.length === 0) items.push({ text: 'All courses are on track.' });
  return (
    <div style={{
      background: 'var(--assist-bg, #fff7ed)', border: '1px solid var(--assist, #f97316)',
      borderRadius: 8, padding: '12px 16px', marginBottom: 20,
    }}>
      <div style={{ fontSize: '0.78rem', color: 'var(--assist, #f97316)', fontWeight: 700, marginBottom: 6 }}>
        Assist suggests
      </div>
      {items.map((item, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, fontSize: '0.88rem', color: 'var(--text)', marginBottom: 4, flexWrap: 'wrap' }}>
          <span>• {item.text}</span>
          {item.cta && item.tab ? (
            <button
              type="button"
              className="btn-outline"
              onClick={() => onNavigate(item.tab!)}
              style={{ fontSize: '0.75rem', padding: '2px 10px', borderColor: 'var(--assist, #f97316)', color: 'var(--assist, #f97316)' }}
            >
              {item.cta}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

// ── main component ─────────────────────────────────────────────────────────

interface CourseStatRow {
  course_id: string;
  students: number;
  sessions_total: number;
  sessions_conducted: number;
  attendance_pct: number;
  completion_pct: number;
  at_risk: number;
  live_now: boolean;
}

interface DeptOutcomeRow {
  id: string;
  kind: 'PO' | 'PSO';
  code: string;
  statement: string;
}

type CalendarEventKind =
  | 'internal_exam'
  | 'regional_holiday'
  | 'other_holiday'
  | 'leave'
  | 'academic_event';
type SaturdayRule = 'all' | 'odd' | 'even' | 'none';

interface CalendarEventRow {
  id: string;
  day: string;
  kind: CalendarEventKind;
  event_type?: string | null;
  label: string;
  no_attendance?: boolean;
}

interface FacultyCourseStatRow {
  faculty_id: string;
  faculty_name: string;
  faculty_email: string;
  course_id: string;
  course_code: string;
  course_title: string;
  sessions_total: number;
  sessions_conducted: number;
  missed_classes: number;
  streak: number;
  attendance_pct: number;
  avg_score_pct: number;
}

const CAL_EVENT_LABELS: Record<CalendarEventKind, string> = {
  internal_exam: 'Internal exam (no classes)',
  regional_holiday: 'Regional / local holiday',
  other_holiday: 'Other holiday',
  leave: 'Leave',
  academic_event: 'Academic event (Hackathon / Symposium / Workshop...)',
};

const ACADEMIC_EVENT_PRESETS = [
  'Hackathon',
  'Symposium',
  'Expo',
  'Seminar',
  'Workshop',
  'Culturals',
  'Other',
] as const;

const STANDARD_NBA_POS: ReadonlyArray<{ code: string; statement: string }> = [
  {
    code: 'PO1',
    statement:
      'Engineering Knowledge: Apply the knowledge of mathematics, science, engineering fundamentals, and an engineering specialization to the solution of complex engineering problems.',
  },
  {
    code: 'PO2',
    statement:
      'Problem Analysis: Identify, formulate, review research literature, and analyze complex engineering problems reaching substantiated conclusions using first principles of mathematics, natural sciences, and engineering sciences.',
  },
  {
    code: 'PO3',
    statement:
      'Design/Development of Solutions: Design solutions for complex engineering problems and design system components or processes that meet the specified needs with appropriate consideration for public health and safety, and cultural, societal, and environmental considerations.',
  },
  {
    code: 'PO4',
    statement:
      'Conduct Investigations of Complex Problems: Use research-based knowledge and research methods including design of experiments, analysis and interpretation of data, and synthesis of the information to provide valid conclusions.',
  },
  {
    code: 'PO5',
    statement:
      'Engineering Tool Usage: Create, select, and apply appropriate techniques, resources, and modern engineering and IT tools including prediction and modeling to complex engineering activities with an understanding of the limitations.',
  },
  {
    code: 'PO6',
    statement:
      'The Engineer and the World: Analyze and evaluate societal, health, safety, legal, cultural, and environmental aspects while solving complex engineering problems for their impact on sustainable development.',
  },
  {
    code: 'PO7',
    statement:
      'Ethics: Apply ethical principles and commit to professional ethics and responsibilities and norms of the engineering practice.',
  },
  {
    code: 'PO8',
    statement:
      'Individual and Collaborative Team Work: Function effectively as an individual, and as a member or leader in diverse teams, and in multidisciplinary settings.',
  },
  {
    code: 'PO9',
    statement:
      'Communication: Communicate effectively on complex engineering activities with the engineering community and with society at large, such as being able to comprehend and write effective reports and design documentation, make effective presentations, and give and receive clear instructions.',
  },
  {
    code: 'PO10',
    statement:
      'Project Management and Finance: Demonstrate knowledge and understanding of engineering and management principles and apply these to one’s own work, as a member and leader in a team, to manage projects and in multidisciplinary environments.',
  },
  {
    code: 'PO11',
    statement:
      'Life-Long Learning: Recognize the need for, and have the preparation and ability to engage in independent and life-long learning in the broadest context of technological change.',
  },
];

export default function HodConsole() {
  const { profile, signOut } = useSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = searchParams.get('tab');
  const validTabs = ['overview', 'approvals', 'courses', 'faculties', 'outcomes', 'calendar', 'feedback', 'live', 'bank', 'performance', 'final', 'profile'] as const;
  const tab: (typeof validTabs)[number] =
    validTabs.includes(initialTab as (typeof validTabs)[number])
      ? (initialTab as (typeof validTabs)[number])
      : 'overview';
  const setTab = (next: (typeof validTabs)[number]) => {
    setSearchParams(next === 'overview' ? {} : { tab: next });
  };
  const [courses, setCourses] = useState<Course[]>([]);
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [sectionTimetables, setSectionTimetables] = useState<SectionTimetableRecord[]>([]);
  const [previewTimetableId, setPreviewTimetableId] = useState<string | null>(null);
  const [approvalKindFilter, setApprovalKindFilter] = useState<string>('all');
  const [atRisk, setAtRisk] = useState<AtRiskStudent[]>([]);
  const [atRiskCourseFilter, setAtRiskCourseFilter] = useState('');
  const [atRiskReasonFilter, setAtRiskReasonFilter] = useState('');
  const [notifyingStudentKey, setNotifyingStudentKey] = useState<string | null>(null);
  const [liveLabs, setLiveLabs] = useState<LiveLabRow[]>([]);
  const [liveExams, setLiveExams] = useState<LiveExamRow[]>([]);
  const [endsemPreviewId, setEndsemPreviewId] = useState<string | null>(null);
  const [endsemPreviewLoading, setEndsemPreviewLoading] = useState(false);
  const [endsemPreviewData, setEndsemPreviewData] = useState<EndsemPreviewData | null>(null);
  const [reportModal, setReportModal] = useState<{ courseId: string; mode: 'file' | 'final_preview'; courseCode: string; courseTitle: string } | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportComputed, setReportComputed] = useState<ComputedCourseReport | null>(null);
  const [bankRows, setBankRows] = useState<BankQuestionRow[]>([]);
  const [bankLoading, setBankLoading] = useState(false);
  const [bankCourseFilter, setBankCourseFilter] = useState('');
  const [bankDiffFilter, setBankDiffFilter] = useState('');
  const [bankSearch, setBankSearch] = useState('');
  const [perfYears, setPerfYears] = useState<string[]>([]);
  const [perfSemesters, setPerfSemesters] = useState<string[]>([]);
  const [perfYearFilter, setPerfYearFilter] = useState('');
  const [perfSemFilter, setPerfSemFilter] = useState('');
  const [perfCourseFilter, setPerfCourseFilter] = useState('');
  const [perfSearch, setPerfSearch] = useState('');
  const [perfSummaries, setPerfSummaries] = useState<PerformanceCourseSummary[]>([]);
  const [perfStudents, setPerfStudents] = useState<PerformanceStudentRow[]>([]);
  const [perfLoading, setPerfLoading] = useState(false);
  const [deptOutcomes, setDeptOutcomes] = useState<DeptOutcomeRow[]>([]);
  const [outcomesDirty, setOutcomesDirty] = useState(false);
  const [editingOutcomeId, setEditingOutcomeId] = useState<string | null>(null);
  const [editOutcomeCode, setEditOutcomeCode] = useState('');
  const [editOutcomeStmt, setEditOutcomeStmt] = useState('');
  const [poCode, setPoCode] = useState('');
  const [poStmt, setPoStmt] = useState('');
  const [psoCode, setPsoCode] = useState('');
  const [psoStmt, setPsoStmt] = useState('');
  const [poBusy, setPoBusy] = useState(false);

  // Academic calendar state
  const [calId, setCalId] = useState<string | null>(null);
  const [calFirstDay, setCalFirstDay] = useState('2027-01-06');
  const [calLastDay, setCalLastDay] = useState('2027-04-28');
  const [calEndsemDate, setCalEndsemDate] = useState('2027-05-05');
  const [calSatRule, setCalSatRule] = useState<SaturdayRule>('all');
  const [calApproved, setCalApproved] = useState(false);
  const [calEvents, setCalEvents] = useState<CalendarEventRow[]>([]);
  const [calEvDay, setCalEvDay] = useState('');
  const [calEvEndDay, setCalEvEndDay] = useState('');
  const [calEvKind, setCalEvKind] = useState<CalendarEventKind>('internal_exam');
  const [calEvTypePreset, setCalEvTypePreset] = useState<string>('Hackathon');
  const [calEvCustomType, setCalEvCustomType] = useState('');
  const [calEvNoAttendance, setCalEvNoAttendance] = useState(false);
  const [calEvLabel, setCalEvLabel] = useState('');
  const [editingEvId, setEditingEvId] = useState<string | null>(null);
  const [editEvDay, setEditEvDay] = useState('');
  const [editEvKind, setEditEvKind] = useState<CalendarEventKind>('internal_exam');
  const [editEvLabel, setEditEvLabel] = useState('');
  const [calBusy, setCalBusy] = useState(false);
  const [calLoadedUpdatedAt, setCalLoadedUpdatedAt] = useState<string | null>(null);
  const calEventFormRef = useRef<HTMLFormElement | null>(null);
  const [facultyStats, setFacultyStats] = useState<FacultyCourseStatRow[]>([]);
  const [selectedCalFacultyId, setSelectedCalFacultyId] = useState<string | null>(null);
  const [meetingTarget, setMeetingTarget] = useState<FacultyCourseStatRow | null>(null);
  const [meetingTitle, setMeetingTitle] = useState('');
  const [meetingDate, setMeetingDate] = useState('');
  const [meetingTime, setMeetingTime] = useState('10:30');
  const [meetingNote, setMeetingNote] = useState('');
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [remark, setRemark] = useState('');
  const [remarkFor, setRemarkFor] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');
  const [planRemark, setPlanRemark] = useState<Record<string, string>>({});
  const [previewCourseId, setPreviewCourseId] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState<{
    course: {
      id: string;
      code: string;
      title: string;
      ltpc: string;
      programme: string;
      semester: string;
      section: string;
      academic_year: string;
      allowed_langs: string[];
      rubric: Record<string, number>;
      plan_status: string;
      plan_remark: string | null;
      department_name: string;
      faculty_name: string;
      faculty_email: string;
    };
    outcomes: Array<{ id: string; code: string; statement: string; unit: number; btl: number }>;
    co_po_map: Array<{ co_id: string; po_code: string; level: number }>;
    sessions_count: number;
  } | null>(null);
  const [aiReviewLoading, setAiReviewLoading] = useState(false);
  const [aiReview, setAiReview] = useState<{
    verdict: 'approve' | 'revise';
    summary: string;
    strengths: string[];
    gaps: string[];
    suggested_remark: string;
  } | null>(null);
  const liveTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const loadSeqRef = useRef(0);
  const deptConfigSeqRef = useRef(0);
  const liveSeqRef = useRef(0);
  const bankSeqRef = useRef(0);
  const perfSeqRef = useRef(0);

  const [loading, setLoading] = useState(false);

  const hodDeptId = profile?.hod_department_id ?? profile?.department_id ?? null;

  const loadDeptConfig = useCallback(async () => {
    const seq = ++deptConfigSeqRef.current;
    try {
      const facRes = await supabase.rpc('hod_faculty_summary', { p_department_id: hodDeptId });
      if (seq !== deptConfigSeqRef.current) return;
      if (!facRes.error && facRes.data) {
        setFacultyStats((facRes.data as FacultyCourseStatRow[]) ?? []);
      }

      if (!hodDeptId) return;
      const [poRes, calRes] = await Promise.all([
        supabase
          .from('department_outcomes')
          .select('id, kind, code, statement')
          .eq('department_id', hodDeptId)
          .order('kind', { ascending: true })
          .order('code', { ascending: true }),
        supabase
          .from('academic_calendars')
          .select('id, first_working_day, last_working_day, expected_endsem_date, saturday_rule, approved, updated_at')
          .eq('department_id', hodDeptId)
          .maybeSingle(),
      ]);
      if (seq !== deptConfigSeqRef.current) return;

      if (poRes.error) {
        setErr(errorMessage(poRes.error.message));
      } else if (poRes.data) {
        const sorted = (poRes.data as DeptOutcomeRow[]).sort((a, b) => {
          if (a.kind !== b.kind) return a.kind === 'PO' ? -1 : 1;
          return a.code.localeCompare(b.code, undefined, { numeric: true });
        });
        setDeptOutcomes(sorted);
        setOutcomesDirty(false);
      }

      if (!calRes.error && calRes.data) {
        const typedCal = calRes.data as {
          id: string;
          first_working_day: string;
          last_working_day: string;
          expected_endsem_date: string | null;
          saturday_rule: SaturdayRule;
          approved: boolean;
          updated_at?: string;
        };
        setCalId(typedCal.id);
        setCalLoadedUpdatedAt(typedCal.updated_at ?? null);
        setCalFirstDay(typedCal.first_working_day);
        setCalLastDay(typedCal.last_working_day);
        setCalEndsemDate(typedCal.expected_endsem_date ?? '');
        setCalSatRule(typedCal.saturday_rule);
        setCalApproved(typedCal.approved);
        const { data: evRows } = await supabase
          .from('academic_calendar_events')
          .select('id, day, kind, event_type, label, no_attendance')
          .eq('calendar_id', typedCal.id)
          .order('day');
        if (seq !== deptConfigSeqRef.current) return;
        setCalEvents(((evRows ?? []) as CalendarEventRow[]));
      }
    } catch (e) {
      if (seq === deptConfigSeqRef.current) {
        setErr(errorMessage(e));
      }
    }
  }, [hodDeptId]);

  const loadAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setErr('');
    void loadDeptConfig();
    try {
      const [approvalsRes, ttRes] = await Promise.all([
        supabase.rpc('hod_pending_approvals'),
        supabase.rpc('hod_pending_timetables'),
      ]);
      const rpcApprovals = approvalsRes.data;
      const appErr = approvalsRes.error;
      if (seq !== loadSeqRef.current) return;

      const remoteTts =
        !ttRes.error && Array.isArray(ttRes.data)
          ? (ttRes.data as SectionTimetableRecord[])
          : readLocalSectionTimetables().filter(
              (t) => t.status === 'sent' || t.status === 'approved' || t.status === 'declined',
            );
      setSectionTimetables(remoteTts);

      // load courses this HOD oversees (plain columns to avoid PostgREST embed failures)
      const instId = profile?.institution_id ?? (await supabase.rpc('my_institution')).data;
      if (seq !== loadSeqRef.current) return;
      if (!instId) {
        if (!appErr && Array.isArray(rpcApprovals)) {
          setApprovals(rpcApprovals as ApprovalItem[]);
        }
        return;
      }

      let coursesQuery = supabase
        .from('courses')
        .select('id, code, title, department_id, faculty_id, final_status, plan_status, approval_hod_ids')
        .eq('institution_id', instId);
      if (hodDeptId && profile?.id) {
        coursesQuery = coursesQuery.or(`department_id.eq.${hodDeptId},approval_hod_ids.cs.{${profile.id}}`);
      } else if (hodDeptId) {
        coursesQuery = coursesQuery.eq('department_id', hodDeptId);
      }
      const { data: rawCourses, error: ce } = await coursesQuery;
      if (seq !== loadSeqRef.current) return;
      if (ce) {
        if (!appErr && Array.isArray(rpcApprovals)) {
          setApprovals(rpcApprovals as ApprovalItem[]);
        }
        setErr(errorMessage(ce.message));
        return;
      }

      const typedCourses = (rawCourses ?? []) as unknown as Array<{
        id: string;
        code: string;
        title: string;
        department_id: string;
        faculty_id: string;
        final_status: string;
        plan_status: string;
      }>;
      const courseIds = typedCourses.map((c) => c.id);

      let stats: CourseStatRow[] = [];
      let endsemStatuses: Array<{ course_id: string; assessment_count: number; latest_stage: string | null; hod_status: string | null; live_exam_now: boolean }> = [];
      if (courseIds.length > 0) {
        const [{ data: s }, { data: es }] = await Promise.all([
          supabase.rpc('course_stats', { p_course_ids: courseIds }),
          supabase.rpc('hod_course_endsem_statuses', { p_course_ids: courseIds }),
        ]);
        if (seq !== loadSeqRef.current) return;
        stats = (s ?? []) as CourseStatRow[];
        endsemStatuses = (es ?? []) as typeof endsemStatuses;
      }

      const deptIds = Array.from(new Set(typedCourses.map((c) => c.department_id).filter(Boolean)));
      const deptNameMap = new Map<string, string>();
      if (deptIds.length > 0) {
        const { data: dRows } = await supabase.from('departments').select('id, name').in('id', deptIds);
        if (seq !== loadSeqRef.current) return;
        for (const d of (dRows ?? []) as Array<{ id: string; name: string }>) {
          deptNameMap.set(d.id, d.name);
        }
      }

      const merged: Course[] = typedCourses.map((c) => {
        const st = stats.find((s) => s.course_id === c.id);
        const es = endsemStatuses.find((e) => e.course_id === c.id);
        return {
          id: c.id,
          code: c.code,
          title: c.title,
          batch_name: '',
          faculty_name: '',
          department_name: deptNameMap.get(c.department_id) ?? '',
          final_status: c.final_status,
          plan_status: c.plan_status,
          endsem_status: es?.latest_stage ? `${es.latest_stage}${es.hod_status ? ` (${es.hod_status})` : ''}` : null,
          students: st?.students ?? 0,
          sessions_total: st?.sessions_total ?? 0,
          sessions_conducted: st?.sessions_conducted ?? 0,
          attendance_pct: st?.attendance_pct ?? 0,
          completion_pct: st?.completion_pct ?? 0,
          at_risk: st?.at_risk ?? 0,
          live_now: Boolean(st?.live_now || es?.live_exam_now),
        };
      });
      setCourses(merged);

      if (!appErr && Array.isArray(rpcApprovals)) {
        setApprovals(rpcApprovals as ApprovalItem[]);
      } else {
        const directItems: ApprovalItem[] = [];
        for (const c of merged) {
          if (c.plan_status === 'sent') {
            directItems.push({
              id: `plan-${c.id}`,
              kind: 'Course plan',
              course_code: c.code,
              course_title: c.title,
              what: 'Awaiting HOD approval',
              age_hours: 1,
              entity_id: c.id,
            });
          }
          if (c.final_status === 'sent') {
            directItems.push({
              id: `final-${c.id}`,
              kind: 'Final marks',
              course_code: c.code,
              course_title: c.title,
              what: 'Awaiting HOD approval & CoE submission',
              age_hours: 1,
              entity_id: c.id,
            });
          }
        }
        setApprovals(directItems);
      }

      // at-risk students
      if (courseIds.length > 0) {
        const { data: ar, error: are } = await supabase.rpc('at_risk_students', { p_course_ids: courseIds });
        if (seq !== loadSeqRef.current) return;
        if (!are) setAtRisk((ar ?? []) as AtRiskStudent[]);
      }
    } catch (e) {
      if (seq === loadSeqRef.current) {
        setErr(errorMessage(e));
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [hodDeptId, loadDeptConfig, profile]);

  const loadLive = useCallback(async () => {
    const seq = ++liveSeqRef.current;
    const courseIds = courses.map(c => c.id);
    if (courseIds.length === 0) return;
    try {
      const [{ data, error }, { data: examsData, error: examsErr }] = await Promise.all([
        supabase.rpc('live_lab_stats', { p_course_ids: courseIds }),
        supabase.rpc('hod_live_exams', { p_course_ids: courseIds }),
      ]);
      if (seq !== liveSeqRef.current) return;
      if (!error) setLiveLabs((data ?? []) as LiveLabRow[]);
      if (!examsErr) setLiveExams((examsData ?? []) as LiveExamRow[]);
    } catch (e) {
      if (seq === liveSeqRef.current) {
        setErr(errorMessage(e));
      }
    }
  }, [courses]);

  const loadBank = useCallback(async () => {
    const seq = ++bankSeqRef.current;
    setBankLoading(true);
    try {
      const { data, error } = await supabase.rpc('hod_department_question_bank', {
        p_department_id: hodDeptId,
        p_course_id: bankCourseFilter || null,
        p_difficulty: bankDiffFilter || null,
        p_search: bankSearch.trim() || null,
      });
      if (seq !== bankSeqRef.current) return;
      if (error) {
        setErr(errorMessage(error.message));
        return;
      }
      setBankRows((data ?? []) as BankQuestionRow[]);
    } catch (e) {
      if (seq === bankSeqRef.current) {
        setErr(errorMessage(e));
      }
    } finally {
      if (seq === bankSeqRef.current) {
        setBankLoading(false);
      }
    }
  }, [bankCourseFilter, bankDiffFilter, bankSearch, hodDeptId]);

  useEffect(() => {
    if (tab === 'bank') {
      const id = setTimeout(() => { void loadBank(); }, 0);
      return () => clearTimeout(id);
    }
    return undefined;
  }, [tab, loadBank]);

  const loadPerformance = useCallback(async () => {
    const seq = ++perfSeqRef.current;
    setPerfLoading(true);
    try {
      const { data, error } = await supabase.rpc('hod_student_performance', {
        p_department_id: hodDeptId,
        p_academic_year: perfYearFilter || null,
        p_course_id: perfCourseFilter || null,
        p_semester: perfSemFilter || null,
      });
      if (seq !== perfSeqRef.current) return;
      if (error || !data) {
        if (error) setErr(errorMessage(error.message));
        return;
      }
      const res = data as {
        years?: string[];
        semesters?: string[];
        course_summaries?: PerformanceCourseSummary[];
        student_rows?: PerformanceStudentRow[];
      };
      setPerfYears(res.years ?? []);
      setPerfSemesters(res.semesters ?? []);
      setPerfSummaries(res.course_summaries ?? []);
      setPerfStudents(res.student_rows ?? []);
    } catch (e) {
      if (seq === perfSeqRef.current) {
        setErr(errorMessage(e));
      }
    } finally {
      if (seq === perfSeqRef.current) {
        setPerfLoading(false);
      }
    }
  }, [hodDeptId, perfCourseFilter, perfSemFilter, perfYearFilter]);

  useEffect(() => {
    if (tab === 'performance') {
      const id = setTimeout(() => { void loadPerformance(); }, 0);
      return () => clearTimeout(id);
    }
    return undefined;
  }, [tab, loadPerformance]);

  useEffect(() => {
    const id = setTimeout(() => { void loadAll(); }, 0);
    return () => clearTimeout(id);
  }, [loadAll]);

  useEffect(() => {
    if (tab === 'live') {
      const id = setTimeout(() => { void loadLive(); }, 0);
      liveTimer.current = setInterval(() => { void loadLive(); }, 30_000);
      return () => {
        clearTimeout(id);
        if (liveTimer.current) clearInterval(liveTimer.current);
      };
    }
    return () => { if (liveTimer.current) clearInterval(liveTimer.current); };
  }, [tab, loadLive]);

  const pendingTimetables = sectionTimetables.filter((t) => t.status === 'sent');
  const liveCount = courses.filter(c => c.live_now).length;
  const pendingCount = approvals.length + pendingTimetables.length;

  // overview KPIs
  const kpis = [
    { label: 'Lab courses', value: courses.length },
    { label: 'Students', value: courses.reduce((a, c) => a + c.students, 0) },
    { label: 'Avg attendance', value: courses.length ? (courses.reduce((a, c) => a + c.attendance_pct, 0) / courses.length).toFixed(1) + '%' : '—' },
    { label: 'Avg completion', value: courses.length ? (courses.reduce((a, c) => a + c.completion_pct, 0) / courses.length).toFixed(1) + '%' : '—' },
    { label: 'At risk', value: courses.reduce((a, c) => a + c.at_risk, 0) },
    { label: 'Waiting for you', value: pendingCount },
  ];

  async function decideTimetable(timetableId: string, classLabel: string, approve: boolean) {
    const text = (planRemark[timetableId] ?? '').trim();
    if (!approve && !text) {
      setErr('A remark is required to decline a faculty timetable.');
      return;
    }
    setApprovingId(timetableId);
    setErr('');
    setNotice('');
    try {
      const { error } = await supabase.rpc('decide_staff_timetable', {
        p_timetable_id: timetableId,
        p_approve: approve,
        p_remark: text,
      });
      if (error) {
        const isMissing =
          error.code === 'PGRST202' ||
          error.code === '42883' ||
          /does not exist|schema cache/i.test(error.message);
        if (!isMissing) {
          setErr(errorMessage(error.message));
          return;
        }
        const localList = readLocalSectionTimetables().map((t) =>
          t.id === timetableId
            ? {
                ...t,
                status: (approve ? 'approved' : 'declined') as SectionTimetableRecord['status'],
                hod_remark: text,
                decided_at: new Date().toISOString(),
              }
            : t,
        );
        writeLocalSectionTimetables(localList);
        setSectionTimetables(localList);
      } else {
        setSectionTimetables((prev) =>
          prev.map((t) =>
            t.id === timetableId
              ? {
                  ...t,
                  status: (approve ? 'approved' : 'declined') as SectionTimetableRecord['status'],
                  hod_remark: text,
                  decided_at: new Date().toISOString(),
                }
              : t,
          ),
        );
      }
      setNotice(
        approve
          ? `Timetable for ${classLabel} approved and published to students.`
          : `Timetable for ${classLabel} declined with remark.`,
      );
      setPreviewTimetableId(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setApprovingId(null);
    }
  }

  async function decideSessionPlan(courseId: string, code: string, approve: boolean) {
    const text = (planRemark[courseId] ?? '').trim();
    if (!approve && !text) {
      setErr('A remark is required to decline a session plan.');
      return;
    }
    setApprovingId(courseId);
    setErr('');
    try {
      const { error } = await supabase.rpc('decide_session_plan', {
        p_course_id: courseId,
        p_approve: approve,
        p_remark: text || null,
      });
      if (error) {
        setErr(errorMessage(error.message));
        return;
      }
      setNotice(`${code} session plan ${approve ? 'approved' : 'declined'}.`);
      setPlanRemark((prev) => ({ ...prev, [courseId]: '' }));
      await loadAll();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setApprovingId(null);
    }
  }

  async function openEndsemPreview(assessmentId: string) {
    setEndsemPreviewId(assessmentId);
    setEndsemPreviewData(null);
    setEndsemPreviewLoading(true);
    try {
      const { data, error } = await supabase.rpc('hod_endsem_preview', { p_assessment_id: assessmentId });
      if (error || !data) {
        setErr(errorMessage(error?.message ?? 'not_found'));
        setEndsemPreviewId(null);
        return;
      }
      setEndsemPreviewData(data as EndsemPreviewData);
    } catch (e) {
      setErr(errorMessage(e));
      setEndsemPreviewId(null);
    } finally {
      setEndsemPreviewLoading(false);
    }
  }

  async function openCourseReport(courseId: string, mode: 'file' | 'final_preview', courseCode: string, courseTitle: string) {
    setReportModal({ courseId, mode, courseCode, courseTitle });
    setReportComputed(null);
    setReportLoading(true);
    try {
      const dataset = await loadCourseData(courseId);
      setReportComputed(computeReport(dataset));
    } catch (e) {
      setErr(errorMessage(e instanceof Error ? e.message : 'not_found'));
      setReportModal(null);
    } finally {
      setReportLoading(false);
    }
  }

  async function notifyAtRiskFaculty(student: AtRiskStudent) {
    const fac = facultyStats.find((f) => f.course_code === student.code);
    if (!fac) {
      setErr(`No faculty contact found for ${student.code}.`);
      return;
    }
    setNotifyingStudentKey(student.student_id + student.code);
    setErr('');
    try {
      const { error } = await supabase.rpc('send_hierarchy_message', {
        p_recipient_id: fac.faculty_id,
        p_title: `At-risk student alert · ${student.code}`,
        p_body: `${student.name} (${student.roll}) in ${student.code} is flagged at risk (${student.reason}, attendance ${student.attendance_pct}%). Please review and follow up.`,
      });
      if (error) {
        setErr(errorMessage(error.message));
        return;
      }
      setNotice(`Notified ${fac.faculty_name} about ${student.name} (${student.roll}).`);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setNotifyingStudentKey(null);
    }
  }

  const atRiskCourseOptions = Array.from(new Set(atRisk.map((s) => s.code))).sort();
  const atRiskReasonOptions = Array.from(new Set(atRisk.map((s) => s.reason))).sort();
  const filteredAtRisk = atRisk
    .filter((s) => {
      if (atRiskCourseFilter && s.code !== atRiskCourseFilter) return false;
      if (atRiskReasonFilter && s.reason !== atRiskReasonFilter) return false;
      return true;
    })
    .sort((a, b) => comparePrnLast4(a.roll, b.roll) || a.name.localeCompare(b.name));

  async function openPlanPreview(courseId: string) {
    setPreviewCourseId(courseId);
    setPreviewData(null);
    setAiReview(null);
    setPreviewLoading(true);
    try {
      const { data, error } = await supabase.rpc('hod_course_plan_preview', { p_course_id: courseId });
      if (error || !data) {
        setErr(errorMessage(error?.message ?? 'not_found'));
        setPreviewCourseId(null);
        return;
      }
      setPreviewData(data as typeof previewData);
    } catch (e) {
      setErr(errorMessage(e));
      setPreviewCourseId(null);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function runAiPlanReview(courseId: string) {
    setAiReviewLoading(true);
    setErr('');
    try {
      const res = await fn<{
        review: {
          verdict: 'approve' | 'revise';
          summary: string;
          strengths: string[];
          gaps: string[];
          suggested_remark: string;
        };
      }>('ai-generate', { kind: 'course_plan_review', course_id: courseId });
      setAiReview(res.review);
    } catch (e) {
      setErr(errorMessage(e instanceof Error ? e.message : 'ai_failed'));
    } finally {
      setAiReviewLoading(false);
    }
  }

  async function decidePlan(courseId: string, code: string, approve: boolean) {
    setApprovingId(courseId);
    setErr('');
    setNotice('');
    try {
      const rm = (planRemark[courseId] ?? '').trim();
      const { error } = await supabase.rpc('decide_course_plan', {
        p_course_id: courseId,
        p_approve: approve,
        p_remark: rm || null,
      });
      if (error) {
        setErr(errorMessage(error.message));
      } else {
        setNotice(`${code} course plan ${approve ? 'approved' : 'declined'}.`);
        setPreviewCourseId(null);
        await loadAll();
      }
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setApprovingId(null);
    }
  }

  async function decideEndsem(assessmentId: string, code: string, approve: boolean) {
    setApprovingId(assessmentId);
    setErr('');
    setNotice('');
    try {
      const rm = (planRemark[assessmentId] ?? '').trim();
      const { error } = await supabase.rpc('decide_assessment', {
        p_assessment_id: assessmentId,
        p_approve: approve,
        p_remark: rm || null,
      });
      if (error) {
        setErr(errorMessage(error.message));
      } else {
        setNotice(`${code} end-sem set ${approve ? 'approved' : 'returned'}.`);
        await loadAll();
      }
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setApprovingId(null);
    }
  }

  async function approveFinalMarks(courseId: string) {
    setApprovingId(courseId);
    setErr('');
    try {
      const { error } = await supabase.rpc('decide_final_marks', { p_course_id: courseId, p_approve: true, p_remark: '' });
      if (error) setErr(errorMessage(error.message));
      else await loadAll();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setApprovingId(null);
    }
  }

  async function returnFinalMarks(courseId: string) {
    if (!remark.trim()) { setErr('A remark is required to return.'); return; }
    setApprovingId(courseId);
    setErr('');
    try {
      const { error } = await supabase.rpc('decide_final_marks', { p_course_id: courseId, p_approve: false, p_remark: remark });
      setRemarkFor(null);
      setRemark('');
      if (error) setErr(errorMessage(error.message));
      else await loadAll();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setApprovingId(null);
    }
  }

  function addDeptOutcome(e: React.FormEvent, kind: 'PO' | 'PSO') {
    e.preventDefault();
    const rawCode = kind === 'PO' ? poCode : psoCode;
    const rawStmt = kind === 'PO' ? poStmt : psoStmt;
    const cleanCode = rawCode.trim().toUpperCase();
    const cleanStmt = rawStmt.trim();
    if (!cleanCode) {
      setErr(`Enter a ${kind} code (e.g. ${kind === 'PO' ? 'PO1' : 'PSO1'}).`);
      return;
    }
    if (deptOutcomes.some((o) => o.code.toUpperCase() === cleanCode)) {
      setErr(`${cleanCode} is already in the list.`);
      return;
    }
    setErr('');
    setDeptOutcomes((prev) => [
      ...prev,
      { id: `draft-${Date.now()}-${cleanCode}`, kind, code: cleanCode, statement: cleanStmt },
    ]);
    setOutcomesDirty(true);
    if (kind === 'PO') {
      setPoCode('');
      setPoStmt('');
    } else {
      setPsoCode('');
      setPsoStmt('');
    }
  }

  function seedStandardPos() {
    setErr('');
    const existing = new Set(deptOutcomes.map((o) => o.code.toUpperCase()));
    const missing = STANDARD_NBA_POS.filter((p) => !existing.has(p.code)).map((p) => ({
      id: `draft-${Date.now()}-${p.code}`,
      kind: 'PO' as const,
      code: p.code,
      statement: p.statement,
    }));
    if (missing.length === 0) {
      setNotice('All 11 standard NBA POs are already listed.');
      return;
    }
    setDeptOutcomes((prev) => [...missing, ...prev]);
    setOutcomesDirty(true);
    setNotice(`Loaded ${missing.length} standard NBA POs. Click Save and approve below to publish.`);
  }

  function startEditOutcome(o: DeptOutcomeRow) {
    setEditingOutcomeId(o.id);
    setEditOutcomeCode(o.code);
    setEditOutcomeStmt(o.statement);
  }

  function saveOutcomeEdit(id: string) {
    const cleanCode = editOutcomeCode.trim().toUpperCase();
    if (!cleanCode) {
      setErr('Code cannot be empty.');
      return;
    }
    setErr('');
    setDeptOutcomes((prev) =>
      prev.map((o) =>
        o.id === id ? { ...o, code: cleanCode, statement: editOutcomeStmt.trim() } : o,
      ),
    );
    setEditingOutcomeId(null);
    setOutcomesDirty(true);
  }

  function deleteDeptOutcome(id: string) {
    setDeptOutcomes((prev) => prev.filter((o) => o.id !== id));
    if (editingOutcomeId === id) setEditingOutcomeId(null);
    setOutcomesDirty(true);
  }

  async function saveAndApproveOutcomes() {
    if (!hodDeptId || !profile?.institution_id) {
      setErr('Your HOD profile is missing a department assignment.');
      return;
    }
    setPoBusy(true);
    setErr('');
    setNotice('');
    try {
      const { error: delErr } = await supabase
        .from('department_outcomes')
        .delete()
        .eq('department_id', hodDeptId);
      if (delErr) {
        setErr(errorMessage(delErr.message));
        return;
      }
      if (deptOutcomes.length > 0) {
        const rows = deptOutcomes.map((o) => ({
          institution_id: profile.institution_id,
          department_id: hodDeptId,
          kind: o.kind,
          code: o.code.trim().toUpperCase(),
          statement: o.statement.trim(),
          created_by: profile.id,
        }));
        const { error: insErr } = await supabase.from('department_outcomes').insert(rows);
        if (insErr) {
          setErr(errorMessage(insErr.message));
          return;
        }
      }
      setOutcomesDirty(false);
      setNotice('POs & PSOs saved and approved for your department.');
      void loadAll();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setPoBusy(false);
    }
  }

  function resolvedEventType(): string | null {
    if (calEvKind !== 'academic_event') return null;
    if (calEvTypePreset === 'Other') {
      return calEvCustomType.trim() || 'Academic Event';
    }
    return calEvTypePreset;
  }

  function addCalendarEvent(e: React.FormEvent) {
    e.preventDefault();
    const evType = resolvedEventType();
    if (!calEvDay || (!calEvLabel.trim() && !evType)) {
      setErr('Enter a From date and description for the event/holiday.');
      return;
    }
    const endIso = calEvEndDay || calEvDay;
    if (endIso < calEvDay) {
      setErr('To date must be on or after From date.');
      return;
    }

    const startD = new Date(`${calEvDay}T00:00:00Z`);
    const endD = new Date(`${endIso}T00:00:00Z`);
    const days: string[] = [];
    const cur = new Date(startD.getTime());
    while (cur <= endD && days.length < 60) {
      days.push(cur.toISOString().slice(0, 10));
      cur.setUTCDate(cur.getUTCDate() + 1);
    }

    const labelText = calEvLabel.trim() || evType || 'Event';
    const existingDays = new Set(calEvents.map((ev) => ev.day));
    const additions: CalendarEventRow[] = days
      .filter((d) => !existingDays.has(d))
      .map((d) => ({
        id: `draft-${Date.now()}-${d}`,
        day: d,
        kind: calEvKind,
        event_type: evType,
        label: labelText,
        no_attendance: calEvNoAttendance || calEvKind !== 'academic_event',
      }));

    if (additions.length === 0) {
      setErr(`All dates in ${calEvDay}..${endIso} are already listed.`);
      return;
    }

    setErr('');
    setCalEvents((prev) => [...prev, ...additions].sort((a, b) => a.day.localeCompare(b.day)));
    setCalEvDay('');
    setCalEvEndDay('');
    setCalEvLabel('');
    setCalEvNoAttendance(false);
  }

  async function declareEventLive() {
    const evType = resolvedEventType();
    if (!calEvDay || (!calEvLabel.trim() && !evType)) {
      setErr('Enter a From date and event name/description.');
      return;
    }
    const endIso = calEvEndDay || calEvDay;
    if (endIso < calEvDay) {
      setErr('To date must be on or after From date.');
      return;
    }
    setCalBusy(true);
    setErr('');
    setNotice('');
    try {
      const { data, error } = await supabase.rpc('hod_declare_calendar_event', {
        p_from_day: calEvDay,
        p_to_day: endIso,
        p_kind: calEvKind,
        p_event_type: evType,
        p_label: calEvLabel.trim() || evType || 'Event',
        p_no_attendance: calEvNoAttendance,
      });
      if (error) {
        setErr(errorMessage(error.message));
        return;
      }
      const res = (data ?? {}) as {
        days_saved?: number;
        sessions_overridden?: number;
        notified_users?: number;
        override_text?: string | null;
      };
      setCalEvDay('');
      setCalEvEndDay('');
      setCalEvLabel('');
      setCalEvNoAttendance(false);
      setNotice(
        res.override_text
          ? `Declared ${res.days_saved ?? 1} No-attendance day(s): ${res.override_text}. ${res.sessions_overridden ?? 0} scheduled session(s) overridden and ${res.notified_users ?? 0} notifications sent to class, faculty, students, Dean, CoE, and VC.`
          : `Added event for ${res.days_saved ?? 1} day(s) on the academic calendar.`,
      );
      void loadDeptConfig();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setCalBusy(false);
    }
  }

  function startEditCalEvent(ev: CalendarEventRow) {
    setEditingEvId(ev.id);
    setEditEvDay(ev.day);
    setEditEvKind(ev.kind);
    setEditEvLabel(ev.label);
  }

  function saveCalEventEdit(id: string) {
    if (!editEvDay || !editEvLabel.trim()) {
      setErr('Date and label are required.');
      return;
    }
    setErr('');
    setCalEvents((prev) =>
      prev
        .map((ev) =>
          ev.id === id
            ? { ...ev, day: editEvDay, kind: editEvKind, label: editEvLabel.trim() }
            : ev,
        )
        .sort((a, b) => a.day.localeCompare(b.day)),
    );
    setEditingEvId(null);
  }

  function deleteCalEvent(id: string) {
    setCalEvents((prev) => prev.filter((ev) => ev.id !== id));
    if (editingEvId === id) setEditingEvId(null);
  }

  async function saveAcademicCalendar(approve: boolean) {
    if (!hodDeptId || !profile?.institution_id) {
      setErr('Your HOD profile is missing a department assignment.');
      return;
    }
    if (!calFirstDay || !calLastDay || calFirstDay > calLastDay) {
      setErr('First working day must be on or before Last working day.');
      return;
    }
    setCalBusy(true);
    setErr('');
    setNotice('');
    try {
      if (calId && calLoadedUpdatedAt) {
        const { data: latestCal } = await supabase
          .from('academic_calendars')
          .select('updated_at')
          .eq('id', calId)
          .maybeSingle();
        const latestAt = (latestCal as { updated_at?: string } | null)?.updated_at ?? null;
        if (latestAt && latestAt !== calLoadedUpdatedAt) {
          setErr('This calendar was updated in another tab. Reloading the latest calendar before saving.');
          void loadDeptConfig();
          return;
        }
      }

      const nextUpdatedAt = new Date().toISOString();
      const payload = {
        institution_id: profile.institution_id,
        department_id: hodDeptId,
        first_working_day: calFirstDay,
        last_working_day: calLastDay,
        expected_endsem_date: calEndsemDate || null,
        saturday_rule: calSatRule,
        approved: approve,
        approved_by: approve ? profile.id : null,
        approved_at: approve ? nextUpdatedAt : null,
        created_by: profile.id,
        updated_at: nextUpdatedAt,
      };

      const { data: savedCal, error: calErr } = await supabase
        .from('academic_calendars')
        .upsert(payload, { onConflict: 'department_id' })
        .select('id')
        .single();

      if (calErr || !savedCal) {
        setErr(errorMessage(calErr?.message ?? 'invalid_input'));
        return;
      }

      const activeCalId = (savedCal as { id: string }).id;
      setCalId(activeCalId);

      const { error: delEvErr } = await supabase
        .from('academic_calendar_events')
        .delete()
        .eq('calendar_id', activeCalId);
      if (delEvErr) {
        setErr(errorMessage(delEvErr.message));
        return;
      }

      if (calEvents.length > 0) {
        const evPayload = calEvents.map((ev) => ({
          calendar_id: activeCalId,
          institution_id: profile.institution_id,
          department_id: hodDeptId,
          day: ev.day,
          kind: ev.kind,
          event_type: ev.event_type ?? null,
          label: ev.label.trim(),
          no_attendance: Boolean(ev.no_attendance),
        }));
        const { error: insEvErr } = await supabase
          .from('academic_calendar_events')
          .insert(evPayload);
        if (insEvErr) {
          setErr(errorMessage(insEvErr.message));
          return;
        }
      }

      setCalApproved(approve);
      setNotice(
        approve
          ? 'Academic calendar saved and approved. Faculty can now use it in Session plan.'
          : 'Academic calendar draft saved.',
      );
      void loadAll();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setCalBusy(false);
    }
  }

  async function scheduleFacultyMeeting(e: React.FormEvent) {
    e.preventDefault();
    if (!meetingTarget || !meetingTitle.trim()) return;
    setCalBusy(true);
    setErr('');
    try {
      const scheduledIso = meetingDate
        ? new Date(`${meetingDate}T${meetingTime || '10:30'}:00+05:30`).toISOString()
        : null;
      const { error } = await supabase.rpc('send_hierarchy_message', {
        p_recipient_id: meetingTarget.faculty_id,
        p_kind: 'meeting_scheduled',
        p_title: meetingTitle.trim(),
        p_scheduled_at: scheduledIso,
        p_note: meetingNote.trim(),
        p_course_id: meetingTarget.course_id,
      });
      if (error) {
        setErr(errorMessage(error.message));
        return;
      }
      setNotice(`Meeting scheduled with ${meetingTarget.faculty_name} (${meetingTarget.course_code}).`);
      setMeetingTarget(null);
      setMeetingTitle('');
      setMeetingDate('');
      setMeetingTime('10:30');
      setMeetingNote('');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setCalBusy(false);
    }
  }

  const navItems: NavItem[] = [
    { id: 'overview', label: 'Overview', badge: pendingCount > 0 ? pendingCount : undefined },
    { id: 'approvals', label: 'Approvals', badge: pendingCount > 0 ? pendingCount : undefined },
    { id: 'courses',   label: 'Courses' },
    { id: 'faculties', label: 'Faculties' },
    { id: 'outcomes',  label: 'POs & PSOs' },
    { id: 'calendar',  label: 'Academic calendar' },
    { id: 'feedback',  label: 'Feedback loop' },
    { id: 'live',      label: 'Live', badge: liveCount > 0 ? liveCount : undefined },
    { id: 'bank',      label: 'End-sem questions' },
    { id: 'performance', label: 'Student performance' },
    { id: 'final',     label: 'Final marks' },
    { id: 'profile',   label: 'My profile' },
  ];

  return (
    <ConsoleShell
      roleTitle="HOD"
      scopeText={courses[0]?.department_name || 'Department'}
      navItems={navItems}
      activeTab={tab}
      onTabChange={(k) => setTab(k as typeof tab)}
      userEmail={profile?.email ?? ''}
      topbarExtra={<RolePortalToggle active="hod" />}
      onSignOut={signOut}
    >
      {loading && <div style={{ padding: 24, color: 'var(--muted)' }}>Loading…</div>}
      {err && <div style={{ padding: '12px 24px', color: '#dc2626', fontSize: '0.88rem' }}>{err}</div>}
      {notice && <div style={{ padding: '12px 24px', color: '#16a34a', fontSize: '0.88rem' }}>{notice}</div>}

      {/* ── Overview ── */}
      {tab === 'overview' && (
        <div style={{ padding: 24 }}>
          <h1 style={{ fontSize: '1.35rem', fontWeight: 700, marginBottom: 16 }}>Department overview</h1>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 16, marginBottom: 24 }}>
            {kpis.map(k => (
              <div key={k.label} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '16px 20px' }}>
                <div style={{ fontSize: '1.6rem', fontWeight: 700, color: 'var(--text)' }}>{k.value}</div>
                <div style={{ fontSize: '0.8rem', color: 'var(--muted)', marginTop: 4 }}>{k.label}</div>
              </div>
            ))}
          </div>

          <AssistPanel courses={courses} pendingCount={pendingCount} onNavigate={(next) => setTab(next)} />

          {/* ── Department & Faculty Calendar (Landing view) ── */}
          {(() => {
            const deptFaculties = Array.from(
              new Map(
                facultyStats.map((f) => [
                  f.faculty_id,
                  { id: f.faculty_id, name: f.faculty_name, email: f.faculty_email },
                ]),
              ).values(),
            );
            const activeFac = deptFaculties.find((f) => f.id === selectedCalFacultyId) ?? null;
            return (
              <div style={{ marginTop: 20, marginBottom: 24, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--muted)', marginRight: 4 }}>
                    Calendar view:
                  </span>
                  <button
                    type="button"
                    className={!activeFac ? 'btn btn-primary field-sm' : 'btn field-sm'}
                    onClick={() => setSelectedCalFacultyId(null)}
                  >
                    Department / My HOD calendar
                  </button>
                  {deptFaculties.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      className={activeFac?.id === f.id ? 'btn btn-primary field-sm' : 'btn field-sm'}
                      onClick={() => setSelectedCalFacultyId(f.id)}
                      title={f.email}
                    >
                      {f.name}
                    </button>
                  ))}
                </div>
                <div className="grid-2" style={{ alignItems: 'start', gap: 16 }}>
                  <HierarchyMeetingsCard
                    title="Meeting requests & notifications"
                    allowNotify
                    allowRequest
                  />
                  <InteractiveAcademicCalendar
                    key={activeFac?.id ?? 'dept'}
                    title={activeFac ? `${activeFac.name}'s calendar (labs, busy days & meetings)` : 'Department calendar & meetings'}
                    departmentId={hodDeptId}
                    viewUserId={activeFac?.id ?? null}
                    viewUserLabel={activeFac?.name}
                    defaultRecipientId={activeFac?.id}
                  />
                </div>
              </div>
            );
          })()}

          {approvals.length > 0 && (
            <div style={{ marginBottom: 24 }}>
              <div style={{ fontWeight: 600, marginBottom: 10 }}>Waiting for you</div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    {['Type', 'Course', 'What', 'Age'].map(h => (
                      <th key={h} style={{ textAlign: 'left', padding: '6px 12px', color: 'var(--muted)', fontWeight: 500 }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {approvals.map(a => (
                    <tr key={a.id} style={{ borderBottom: '1px solid var(--border)' }}>
                      <td style={{ padding: '8px 12px' }}><StatusChip status={null} kind={a.kind} /></td>
                      <td style={{ padding: '8px 12px', fontFamily: 'var(--mono)' }}>{a.course_code}</td>
                      <td style={{ padding: '8px 12px', color: 'var(--muted)' }}>{a.what}</td>
                      <td style={{ padding: '8px 12px' }}><AgeLabel hours={a.age_hours} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {atRisk.length > 0 && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
                <div style={{ fontWeight: 600 }}>Students at risk ({filteredAtRisk.length})</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <select
                    aria-label="Filter at-risk by course"
                    value={atRiskCourseFilter}
                    onChange={(e) => setAtRiskCourseFilter(e.target.value)}
                    style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '4px 8px', fontSize: '0.8rem', background: 'var(--surface)', color: 'var(--text)' }}
                  >
                    <option value="">All courses</option>
                    {atRiskCourseOptions.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  <select
                    aria-label="Filter at-risk by reason"
                    value={atRiskReasonFilter}
                    onChange={(e) => setAtRiskReasonFilter(e.target.value)}
                    style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '4px 8px', fontSize: '0.8rem', background: 'var(--surface)', color: 'var(--text)' }}
                  >
                    <option value="">All reasons</option>
                    {atRiskReasonOptions.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    {['Roll', 'Name', 'Course', 'Reason', 'Attendance', 'Action'].map(h => (
                      <th key={h} style={{ textAlign: 'left', padding: '6px 12px', color: 'var(--muted)', fontWeight: 500 }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredAtRisk.map(s => {
                    const rowKey = s.student_id + s.code;
                    return (
                      <tr key={rowKey} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '8px 12px', fontFamily: 'var(--mono)' }}>{s.roll}</td>
                        <td style={{ padding: '8px 12px' }}>{s.name}</td>
                        <td style={{ padding: '8px 12px', fontFamily: 'var(--mono)' }}>{s.code}</td>
                        <td style={{ padding: '8px 12px', color: 'var(--muted)' }}>{s.reason}</td>
                        <td style={{ padding: '8px 12px' }}>{s.attendance_pct}%</td>
                        <td style={{ padding: '8px 12px' }}>
                          <button
                            type="button"
                            className="btn-outline"
                            disabled={notifyingStudentKey === rowKey}
                            onClick={() => void notifyAtRiskFaculty(s)}
                            style={{ fontSize: '0.75rem', padding: '3px 10px' }}
                          >
                            {notifyingStudentKey === rowKey ? 'Notifying…' : 'Notify faculty'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ── Approvals ── */}
      {tab === 'approvals' && (() => {
        const approvalKinds = ['all', ...Array.from(new Set(approvals.map((a) => a.kind)))];
        const visibleApprovals =
          approvalKindFilter === 'all'
            ? approvals
            : approvals.filter((a) => a.kind === approvalKindFilter);
        return (
        <div style={{ padding: 24 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 14 }}>
            <h1 style={{ fontSize: '1.35rem', fontWeight: 700, margin: 0 }}>Approvals</h1>
            <button
              type="button"
              className="btn-outline"
              disabled={visibleApprovals.length === 0}
              onClick={() =>
                downloadCsv(
                  'hod_pending_approvals.csv',
                  ['Type', 'Course Code', 'Course Title', 'Detail', 'Age (hours)'],
                  visibleApprovals.map((a) => [a.kind, a.course_code, a.course_title, a.what, Math.round(a.age_hours)]),
                )
              }
              style={{ fontSize: '0.8rem', padding: '5px 12px' }}
            >
              Export CSV
            </button>
          </div>
          {approvals.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
              {approvalKinds.map((k) => {
                const active = approvalKindFilter === k;
                const count = k === 'all' ? approvals.length : approvals.filter((a) => a.kind === k).length;
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setApprovalKindFilter(k)}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 999,
                      border: active ? '1px solid var(--brand-light, #007AFF)' : '1px solid var(--border)',
                      background: active ? 'var(--brand-light, #007AFF)' : 'var(--surface-alt)',
                      color: active ? '#FFFFFF' : 'var(--ink)',
                      fontSize: '0.78rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {k === 'all' ? `All (${count})` : `${k} (${count})`}
                  </button>
                );
              })}
            </div>
          )}
          {visibleApprovals.length === 0 && pendingTimetables.length === 0 && (
            <div style={{ color: 'var(--muted)' }}>Nothing waiting. All clear.</div>
          )}

          {pendingTimetables.length > 0 && (
            <div style={{ marginBottom: 20 }}>
              <h2 style={{ fontSize: '1.05rem', fontWeight: 700, margin: '0 0 10px' }}>
                Pending Faculty Timetables ({pendingTimetables.length})
              </h2>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {pendingTimetables.map((tt) => {
                  const isOpen = previewTimetableId === tt.id;
                  const slotCount = Object.values(tt.entries ?? {}).filter((s) => s.subject?.trim()).length;
                  return (
                    <div
                      key={tt.id}
                      style={{
                        border: '1px solid var(--border)',
                        borderRadius: 10,
                        padding: '12px 14px',
                        background: 'var(--surface)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                        <div>
                          <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>
                            {tt.class_label}
                          </div>
                          <div style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>
                            Faculty: <strong>{tt.faculty_name || 'Faculty'}</strong> · {tt.period_count} periods/day · {slotCount} scheduled slots
                          </div>
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                          <input
                            type="text"
                            placeholder="Remark (required to decline)"
                            value={planRemark[tt.id] ?? ''}
                            onChange={(e) =>
                              setPlanRemark((prev) => ({ ...prev, [tt.id]: e.target.value }))
                            }
                            style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '5px 8px', fontSize: '0.8rem' }}
                          />
                          <button
                            type="button"
                            className="btn-outline"
                            style={{ fontSize: '0.8rem', padding: '4px 12px' }}
                            onClick={() => setPreviewTimetableId(isOpen ? null : tt.id)}
                          >
                            {isOpen ? 'Hide schedule' : 'Preview timetable'}
                          </button>
                          <button
                            type="button"
                            disabled={approvingId === tt.id}
                            onClick={() => void decideTimetable(tt.id, tt.class_label, true)}
                            className="btn-primary"
                            style={{ fontSize: '0.8rem', padding: '4px 12px' }}
                          >
                            {approvingId === tt.id ? 'Approving…' : 'Approve & Publish'}
                          </button>
                          <button
                            type="button"
                            disabled={approvingId === tt.id}
                            onClick={() => void decideTimetable(tt.id, tt.class_label, false)}
                            className="btn-outline"
                            style={{ fontSize: '0.8rem', padding: '4px 12px', color: '#dc2626', borderColor: '#dc2626' }}
                          >
                            Decline
                          </button>
                        </div>
                      </div>

                      {isOpen && (
                        <div style={{ overflowX: 'auto', borderTop: '1px solid var(--border-soft)', paddingTop: 10 }}>
                          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                            <thead>
                              <tr>
                                <th style={{ textAlign: 'left', padding: '4px 8px' }}>Day</th>
                                {(tt.periods ?? []).map((p) => (
                                  <th key={p.periodNo} style={{ textAlign: 'left', padding: '4px 8px' }}>
                                    <div>{p.label}</div>
                                    <div className="mono" style={{ fontSize: '0.72rem', color: 'var(--muted)', fontWeight: 400 }}>
                                      {p.startTime}–{p.endTime}
                                    </div>
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {TIMETABLE_DAYS.map((day) => (
                                <tr key={day} style={{ borderTop: '1px solid var(--border-soft)' }}>
                                  <td className="mono" style={{ padding: '6px 8px', fontWeight: 600 }}>{day}</td>
                                  {(tt.periods ?? []).map((p) => {
                                    const slot = tt.entries?.[timetableCellKey(day, p.periodNo)];
                                    return (
                                      <td key={p.periodNo} style={{ padding: '6px 8px' }}>
                                        {slot && slot.subject?.trim() ? (
                                          <div>
                                            <strong>{slot.subject}</strong>
                                            <div style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
                                              {[slot.kind, slot.roomOrBatch].filter(Boolean).join(' · ')}
                                            </div>
                                          </div>
                                        ) : (
                                          <span style={{ color: 'var(--muted)' }}>—</span>
                                        )}
                                      </td>
                                    );
                                  })}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {visibleApprovals.length > 0 && (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)' }}>
                  {['Type', 'Course', 'Detail', 'Age', 'Actions'].map(h => (
                    <th key={h} style={{ textAlign: 'left', padding: '6px 12px', color: 'var(--muted)', fontWeight: 500 }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visibleApprovals.map(a => {
                  const isFinal = a.kind === 'Final marks';
                  return (
                    <React.Fragment key={a.id}>
                      <tr style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '8px 12px' }}><StatusChip status={null} kind={a.kind} /></td>
                        <td style={{ padding: '8px 12px' }}>
                          {!isFinal && a.kind === 'Course plan' ? (
                            <button
                              type="button"
                              onClick={() => void openPlanPreview(a.entity_id)}
                              style={{
                                border: 'none',
                                background: 'transparent',
                                padding: 0,
                                cursor: 'pointer',
                                textAlign: 'left',
                                fontFamily: 'var(--mono)',
                                fontWeight: 600,
                                color: 'var(--teal)',
                                textDecoration: 'underline',
                              }}
                              title="Click to preview full course plan"
                            >
                              {a.course_code} · {a.course_title}
                            </button>
                          ) : (
                            <div style={{ fontFamily: 'var(--mono)', fontWeight: 600 }}>{a.course_code} · {a.course_title}</div>
                          )}
                        </td>
                        <td style={{ padding: '8px 12px', color: 'var(--muted)' }}>{a.what}</td>
                        <td style={{ padding: '8px 12px' }}><AgeLabel hours={a.age_hours} /></td>
                        <td style={{ padding: '8px 12px' }}>
                          {!isFinal && a.kind === 'End-sem set' && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              <input
                                type="text"
                                placeholder="Remark (required to return)"
                                value={planRemark[a.entity_id] ?? ''}
                                onChange={(e) => setPlanRemark((prev) => ({ ...prev, [a.entity_id]: e.target.value }))}
                                style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '4px 8px', fontSize: '0.8rem' }}
                              />
                              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  onClick={() => void openEndsemPreview(a.entity_id)}
                                  className="btn-outline"
                                  style={{ fontSize: '0.8rem', padding: '4px 12px' }}
                                >
                                  Preview 30 questions & checks
                                </button>
                                <button
                                  onClick={() => decideEndsem(a.entity_id, a.course_code, true)}
                                  disabled={approvingId === a.entity_id}
                                  className="btn-primary"
                                  style={{ fontSize: '0.8rem', padding: '4px 12px' }}
                                >
                                  Approve end-sem set
                                </button>
                                <button
                                  onClick={() => decideEndsem(a.entity_id, a.course_code, false)}
                                  disabled={approvingId === a.entity_id}
                                  className="btn-outline"
                                  style={{ fontSize: '0.8rem', padding: '4px 12px' }}
                                >
                                  Return end-sem set
                                </button>
                              </div>
                            </div>
                          )}
                          {!isFinal && a.kind === 'Session plan' && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              <input
                                type="text"
                                placeholder="Remark (required to decline)"
                                value={planRemark[a.entity_id] ?? ''}
                                onChange={(e) => setPlanRemark((prev) => ({ ...prev, [a.entity_id]: e.target.value }))}
                                style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '4px 8px', fontSize: '0.8rem' }}
                              />
                              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                <button
                                  onClick={() => void decideSessionPlan(a.entity_id, a.course_code, true)}
                                  disabled={approvingId === a.entity_id}
                                  className="btn-primary"
                                  style={{ fontSize: '0.8rem', padding: '4px 12px' }}
                                >
                                  {approvingId === a.entity_id ? 'Approving…' : 'Approve session plan'}
                                </button>
                                <button
                                  onClick={() => void decideSessionPlan(a.entity_id, a.course_code, false)}
                                  disabled={approvingId === a.entity_id}
                                  className="btn-outline"
                                  style={{ fontSize: '0.8rem', padding: '4px 12px' }}
                                >
                                  Decline with remarks
                                </button>
                              </div>
                            </div>
                          )}
                          {!isFinal && a.kind !== 'End-sem set' && a.kind !== 'Session plan' && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              <input
                                type="text"
                                placeholder="Remark (required to decline)"
                                value={planRemark[a.entity_id] ?? ''}
                                onChange={(e) => setPlanRemark((prev) => ({ ...prev, [a.entity_id]: e.target.value }))}
                                style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '4px 8px', fontSize: '0.8rem' }}
                              />
                              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  onClick={() => void openPlanPreview(a.entity_id)}
                                  className="btn-outline"
                                  style={{ fontSize: '0.8rem', padding: '4px 12px' }}
                                >
                                  Preview & AI review
                                </button>
                                <button
                                  onClick={() => decidePlan(a.entity_id, a.course_code, true)}
                                  disabled={approvingId === a.entity_id}
                                  className="btn-primary"
                                  style={{ fontSize: '0.8rem', padding: '4px 12px' }}
                                >
                                  {approvingId === a.entity_id ? 'Approving…' : 'Approve course plan'}
                                </button>
                                <button
                                  onClick={() => decidePlan(a.entity_id, a.course_code, false)}
                                  disabled={approvingId === a.entity_id}
                                  className="btn-outline"
                                  style={{ fontSize: '0.8rem', padding: '4px 12px' }}
                                >
                                  Decline with remarks
                                </button>
                              </div>
                            </div>
                          )}
                          {isFinal && (
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                onClick={() => void openCourseReport(a.entity_id, 'final_preview', a.course_code, a.course_title)}
                                className="btn-outline"
                                style={{ fontSize: '0.8rem', padding: '4px 12px' }}
                              >
                                Preview marks & attainment
                              </button>
                              <button
                                onClick={() => approveFinalMarks(a.entity_id)}
                                disabled={approvingId === a.entity_id}
                                className="btn-primary"
                                style={{ fontSize: '0.8rem', padding: '4px 12px' }}
                              >
                                Approve & send to CoE
                              </button>
                              <button
                                onClick={() => setRemarkFor(remarkFor === a.entity_id ? null : a.entity_id)}
                                className="btn-outline"
                                style={{ fontSize: '0.8rem', padding: '4px 12px' }}
                              >
                                Return
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                      {isFinal && remarkFor === a.entity_id && (
                        <tr style={{ borderBottom: '1px solid var(--border)', background: 'var(--surface)' }}>
                          <td colSpan={5} style={{ padding: '12px 24px' }}>
                            <div style={{ fontWeight: 500, marginBottom: 6, fontSize: '0.88rem' }}>Remark (required to return)</div>
                            <textarea
                              value={remark}
                              onChange={e => setRemark(e.target.value)}
                              rows={2}
                              style={{ width: '100%', maxWidth: 480, borderRadius: 6, border: '1px solid var(--border)', padding: '6px 10px', fontFamily: 'inherit', fontSize: '0.88rem', resize: 'vertical' }}
                              placeholder="Explain what needs to be corrected…"
                            />
                            <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                              <button
                                onClick={() => returnFinalMarks(a.entity_id)}
                                disabled={!remark.trim() || approvingId === a.entity_id}
                                className="btn-outline"
                                style={{ fontSize: '0.8rem', padding: '4px 12px', color: '#dc2626', borderColor: '#dc2626' }}
                              >
                                Confirm return
                              </button>
                              <button onClick={() => { setRemarkFor(null); setRemark(''); }} className="btn-ghost" style={{ fontSize: '0.8rem' }}>Cancel</button>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        );
      })()}

      {/* ── Courses ── */}
      {tab === 'courses' && (
        <div style={{ padding: 24, overflowX: 'auto' }}>
          <h1 style={{ fontSize: '1.35rem', fontWeight: 700, marginBottom: 16 }}>Courses</h1>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem', minWidth: 1040 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)' }}>
                {['Code / Title', 'Batch · Faculty', 'Students', 'Sessions', 'Attendance', 'Completion', 'At risk', 'Plan', 'End-sem', 'Final marks', 'Live', 'Course file'].map(h => (
                  <th key={h} style={{ textAlign: 'left', padding: '6px 10px', color: 'var(--muted)', fontWeight: 500, whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {courses.map(c => (
                <tr key={c.id} style={{ borderBottom: '1px solid var(--border)' }}>
                  <td style={{ padding: '8px 10px' }}>
                    <div style={{ fontFamily: 'var(--mono)', fontWeight: 600 }}>{c.code}</div>
                    <div style={{ color: 'var(--muted)', fontSize: '0.78rem' }}>{c.title}</div>
                  </td>
                  <td style={{ padding: '8px 10px', color: 'var(--muted)', fontSize: '0.8rem' }}>
                    {c.batch_name || 'All batches'}<br />{c.faculty_name}
                  </td>
                  <td style={{ padding: '8px 10px' }}>{c.students}</td>
                  <td style={{ padding: '8px 10px' }}>{c.sessions_conducted}/{c.sessions_total}</td>
                  <td style={{ padding: '8px 10px' }}>{c.attendance_pct}%</td>
                  <td style={{ padding: '8px 10px' }}>{c.completion_pct}%</td>
                  <td style={{ padding: '8px 10px', color: c.at_risk > 0 ? '#dc2626' : 'inherit' }}>{c.at_risk}</td>
                  <td style={{ padding: '8px 10px' }}><StatusChip status={c.plan_status} /></td>
                  <td style={{ padding: '8px 10px', fontSize: '0.78rem', color: 'var(--muted)' }}>{c.endsem_status || '—'}</td>
                  <td style={{ padding: '8px 10px' }}><PipelineDots status={c.final_status} /></td>
                  <td style={{ padding: '8px 10px' }}>
                    {c.live_now ? <StatusChip status="active" /> : <span style={{ color: 'var(--muted)', fontSize: '0.78rem' }}>—</span>}
                  </td>
                  <td style={{ padding: '8px 10px' }}>
                    <button
                      type="button"
                      className="btn-outline"
                      onClick={() => void openCourseReport(c.id, 'file', c.code, c.title)}
                      style={{ fontSize: '0.75rem', padding: '3px 10px', whiteSpace: 'nowrap' }}
                    >
                      Course file & attainment
                    </button>
                  </td>
                </tr>
              ))}
              {courses.length === 0 && (
                <tr><td colSpan={12} style={{ padding: '24px 10px', color: 'var(--muted)', textAlign: 'center' }}>No courses.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Live ── */}
      {tab === 'live' && (
        <div style={{ padding: 24 }}>
          <h1 style={{ fontSize: '1.35rem', fontWeight: 700, marginBottom: 8 }}>Live labs & exams</h1>
          <div style={{ color: 'var(--muted)', fontSize: '0.8rem', marginBottom: 16 }}>Auto-refreshes every 30 s</div>

          <h2 style={{ fontSize: '1.05rem', fontWeight: 600, marginBottom: 10 }}>Exams in progress ({liveExams.length})</h2>
          {liveExams.length === 0 && <div style={{ color: 'var(--muted)', marginBottom: 24, fontSize: '0.88rem' }}>No end-sem exams in progress right now.</div>}
          {liveExams.length > 0 && (
            <div style={{ overflowX: 'auto', marginBottom: 28 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem', minWidth: 820 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    {['Course · Batch', 'Room', 'Stage', 'Started at', 'Enrolled', 'Started', 'Absent', 'Submitted', 'Flagged', 'Unreviewed alerts'].map(h => (
                      <th key={h} style={{ textAlign: 'left', padding: '6px 10px', color: 'var(--muted)', fontWeight: 500, whiteSpace: 'nowrap' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {liveExams.map((ex) => (
                    <tr key={ex.assessment_id} style={{ borderBottom: '1px solid var(--border)' }}>
                      <td style={{ padding: '8px 10px' }}>
                        <span style={{ fontFamily: 'var(--mono)', fontWeight: 600 }}>{ex.course_code}</span>
                        <span style={{ color: 'var(--muted)' }}> · {ex.batch_name}</span>
                      </td>
                      <td style={{ padding: '8px 10px', color: 'var(--muted)' }}>{ex.room || '—'}</td>
                      <td style={{ padding: '8px 10px' }}><StatusChip status={ex.stage === 'live' ? 'active' : 'sent'} /></td>
                      <td style={{ padding: '8px 10px', fontFamily: 'var(--mono)', fontSize: '0.8rem' }}>
                        {ex.activated_at
                          ? new Date(ex.activated_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
                          : ex.scheduled_at
                            ? new Date(ex.scheduled_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
                            : '—'}
                      </td>
                      <td style={{ padding: '8px 10px' }}>{ex.enrolled}</td>
                      <td style={{ padding: '8px 10px' }}>{ex.started}</td>
                      <td style={{ padding: '8px 10px', color: ex.absent > 0 ? '#d97706' : 'inherit' }}>{ex.absent}</td>
                      <td style={{ padding: '8px 10px', color: '#16a34a' }}>{ex.submitted}</td>
                      <td style={{ padding: '8px 10px', color: ex.flagged > 0 ? '#dc2626' : 'inherit', fontWeight: ex.flagged > 0 ? 600 : 400 }}>{ex.flagged}</td>
                      <td style={{ padding: '8px 10px', color: ex.unreviewed_events > 0 ? '#dc2626' : 'inherit' }}>{ex.unreviewed_events}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h2 style={{ fontSize: '1.05rem', fontWeight: 600, marginBottom: 10 }}>Live labs ({liveLabs.length})</h2>
          {liveLabs.length === 0 && <div style={{ color: 'var(--muted)', marginBottom: 24, fontSize: '0.88rem' }}>No labs running right now.</div>}
          {liveLabs.length > 0 && (
            <div style={{ overflowX: 'auto', marginBottom: 32 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem', minWidth: 800 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    {['Time', 'Course · Batch', 'Room', 'Session', 'Status', 'Present', 'Pre-test done', 'Passed', 'Struggling'].map(h => (
                      <th key={h} style={{ textAlign: 'left', padding: '6px 10px', color: 'var(--muted)', fontWeight: 500, whiteSpace: 'nowrap' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {liveLabs.map((r, i) => (
                    <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
                      <td style={{ padding: '8px 10px', fontFamily: 'var(--mono)', fontSize: '0.8rem' }}>
                        {r.started_at ? new Date(r.started_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—'}
                      </td>
                      <td style={{ padding: '8px 10px' }}>
                        <span style={{ fontFamily: 'var(--mono)', fontWeight: 600 }}>{r.course_code}</span>
                        <span style={{ color: 'var(--muted)' }}> · {r.batch_name}</span>
                      </td>
                      <td style={{ padding: '8px 10px', color: 'var(--muted)' }}>{r.room || '—'}</td>
                      <td style={{ padding: '8px 10px' }}>#{r.session_n} {r.topic}</td>
                      <td style={{ padding: '8px 10px' }}><StatusChip status="active" /></td>
                      <td style={{ padding: '8px 10px' }}>{r.present}/{r.enrolled}</td>
                      <td style={{ padding: '8px 10px' }}>{r.pre_done}</td>
                      <td style={{ padding: '8px 10px', color: '#16a34a' }}>{r.passed}</td>
                      <td style={{ padding: '8px 10px', color: r.struggling > 0 ? '#d97706' : 'inherit' }}>{r.struggling}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {atRisk.length > 0 && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
                <div style={{ fontWeight: 600 }}>Students at risk ({filteredAtRisk.length})</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <select
                    aria-label="Filter live at-risk by course"
                    value={atRiskCourseFilter}
                    onChange={(e) => setAtRiskCourseFilter(e.target.value)}
                    style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '4px 8px', fontSize: '0.8rem', background: 'var(--surface)', color: 'var(--text)' }}
                  >
                    <option value="">All courses</option>
                    {atRiskCourseOptions.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  <select
                    aria-label="Filter live at-risk by reason"
                    value={atRiskReasonFilter}
                    onChange={(e) => setAtRiskReasonFilter(e.target.value)}
                    style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '4px 8px', fontSize: '0.8rem', background: 'var(--surface)', color: 'var(--text)' }}
                  >
                    <option value="">All reasons</option>
                    {atRiskReasonOptions.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    {['Roll', 'Name', 'Course', 'Reason', 'Attendance', 'Action'].map(h => (
                      <th key={h} style={{ textAlign: 'left', padding: '6px 10px', color: 'var(--muted)', fontWeight: 500 }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredAtRisk.map(s => {
                    const rowKey = s.student_id + s.code;
                    return (
                      <tr key={rowKey} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '8px 10px', fontFamily: 'var(--mono)' }}>{s.roll}</td>
                        <td style={{ padding: '8px 10px' }}>{s.name}</td>
                        <td style={{ padding: '8px 10px', fontFamily: 'var(--mono)' }}>{s.code}</td>
                        <td style={{ padding: '8px 10px', color: 'var(--muted)' }}>{s.reason}</td>
                        <td style={{ padding: '8px 10px' }}>{s.attendance_pct}%</td>
                        <td style={{ padding: '8px 10px' }}>
                          <button
                            type="button"
                            className="btn-outline"
                            disabled={notifyingStudentKey === rowKey}
                            onClick={() => void notifyAtRiskFaculty(s)}
                            style={{ fontSize: '0.75rem', padding: '3px 10px' }}
                          >
                            {notifyingStudentKey === rowKey ? 'Notifying…' : 'Notify faculty'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ── Faculties ── */}
      {tab === 'faculties' && (
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div>
            <h1 style={{ fontSize: '1.35rem', fontWeight: 700 }}>Department faculties</h1>
            <p style={{ fontSize: '0.84rem', color: 'var(--muted)', marginTop: 4 }}>
              Track conducted sessions, streak, missed classes, student performance, and schedule meetings with faculty.
            </p>
          </div>

          {meetingTarget ? (
            <form
              onSubmit={scheduleFacultyMeeting}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 10,
                alignItems: 'flex-end',
                padding: 16,
                border: '1px solid var(--border)',
                borderRadius: 8,
                background: 'var(--surface)',
              }}
            >
              <div style={{ width: '100%', fontWeight: 600, fontSize: '0.9rem' }}>
                Schedule meeting with {meetingTarget.faculty_name} ({meetingTarget.course_code})
              </div>
              <label className="field-label" style={{ flex: '1 1 200px' }}>
                Subject
                <input
                  className="field"
                  required
                  value={meetingTitle}
                  onChange={(e) => setMeetingTitle(e.target.value)}
                  placeholder="Course progress / missed session review"
                />
              </label>
              <label className="field-label">
                Date
                <input
                  className="field mono"
                  type="date"
                  value={meetingDate}
                  onChange={(e) => setMeetingDate(e.target.value)}
                />
              </label>
              <label className="field-label">
                Time (IST)
                <TimePicker value={meetingTime} onChange={setMeetingTime} />
              </label>
              <label className="field-label" style={{ flex: '1 1 200px' }}>
                Note
                <input
                  className="field"
                  value={meetingNote}
                  onChange={(e) => setMeetingNote(e.target.value)}
                  placeholder="Cabin / meeting link"
                />
              </label>
              <button type="submit" className="btn btn-primary" disabled={calBusy}>
                {calBusy ? 'Sending…' : 'Send & notify'}
              </button>
              <button type="button" className="btn" onClick={() => setMeetingTarget(null)}>
                Cancel
              </button>
            </form>
          ) : null}

          {facultyStats.length === 0 ? (
            <div style={{ padding: 20, border: '1px solid var(--border)', borderRadius: 8, color: 'var(--muted)' }}>
              No faculty courses found in your department yet.
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    {['Faculty', 'Course', 'Conducted', 'Streak', 'Missed', 'Attendance', 'Student perf.', ''].map((h, i) => (
                      <th key={h + i} style={{ textAlign: i === 7 ? 'right' : 'left', padding: '6px 10px', color: 'var(--muted)', fontWeight: 500 }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {facultyStats.map((f) => (
                    <tr key={f.course_id ?? f.faculty_id} style={{ borderBottom: '1px solid var(--border)' }}>
                      <td style={{ padding: '10px' }}>
                        <div style={{ fontWeight: 600 }}>{f.faculty_name}</div>
                        <div className="mono" style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>
                          {f.faculty_email}
                        </div>
                      </td>
                      <td style={{ padding: '10px' }}>
                        {f.course_id ? (
                          <>
                            <span className="mono" style={{ fontWeight: 600 }}>{f.course_code}</span> · {f.course_title}
                          </>
                        ) : (
                          <span style={{ color: 'var(--muted)' }}>No courses assigned yet</span>
                        )}
                      </td>
                      <td className="mono" style={{ padding: '10px' }}>
                        {f.course_id ? `${f.sessions_conducted}/${f.sessions_total}` : '—'}
                      </td>
                      <td className="mono" style={{ padding: '10px' }}>{f.course_id ? f.streak : '—'}</td>
                      <td className="mono" style={{ padding: '10px', color: f.missed_classes > 0 ? '#dc2626' : 'var(--muted)' }}>
                        {f.course_id ? f.missed_classes : '—'}
                      </td>
                      <td className="mono" style={{ padding: '10px' }}>{f.course_id ? `${f.attendance_pct}%` : '—'}</td>
                      <td className="mono" style={{ padding: '10px' }}>{f.course_id ? `${f.avg_score_pct}%` : '—'}</td>
                      <td style={{ padding: '10px', textAlign: 'right' }}>
                        <button
                          type="button"
                          className="btn field-sm"
                          onClick={() => {
                            setMeetingTarget(f);
                            setMeetingTitle(
                              f.course_id
                                ? `Review: ${f.course_code} (${f.course_title})`
                                : `Department check-in: ${f.faculty_name}`,
                            );
                          }}
                        >
                          Schedule meeting
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="grid-2" style={{ alignItems: 'start', gap: 16 }}>
            <HierarchyMeetingsCard
              title="Meetings & notifications (Faculty / Dean / CoE / VC)"
              allowNotify
              allowRequest
            />
            <InteractiveAcademicCalendar title="Calendar & approved meetings" />
          </div>
        </div>
      )}

      {/* ── POs & PSOs ── */}
      {tab === 'outcomes' && (
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 28 }}>
          <div>
            <h1 style={{ fontSize: '1.35rem', fontWeight: 700 }}>PO & PSO registry</h1>
            <p style={{ fontSize: '0.84rem', color: 'var(--muted)', marginTop: 4 }}>
              Add or load POs and PSOs, review or edit them, then click Save and approve at the bottom.
            </p>
          </div>

          {/* Section 1: Programme Outcomes (POs) */}
          <section>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 12 }}>
              <h2 style={{ fontSize: '1.05rem', fontWeight: 600 }}>Programme Outcomes (PO1–PO11)</h2>
              <button
                type="button"
                className="btn"
                onClick={seedStandardPos}
                disabled={poBusy}
              >
                Load standard NBA POs (PO1–PO11)
              </button>
            </div>

            {deptOutcomes.filter((o) => o.kind === 'PO').length === 0 ? (
              <div style={{ padding: 16, border: '1px solid var(--border)', borderRadius: 8, color: 'var(--muted)', fontSize: '0.86rem', marginBottom: 12 }}>
                No POs listed yet. Click Load standard NBA POs (PO1–PO11) or add one below.
              </div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem', marginBottom: 14 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    {['Code', 'Statement', 'Actions'].map((h, i) => (
                      <th key={h} style={{ textAlign: i === 2 ? 'right' : 'left', padding: '6px 12px', color: 'var(--muted)', fontWeight: 500 }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {deptOutcomes
                    .filter((o) => o.kind === 'PO')
                    .map((o) =>
                      editingOutcomeId === o.id ? (
                        <tr key={o.id} style={{ borderBottom: '1px solid var(--border)' }}>
                          <td style={{ padding: '8px 12px', width: 100 }}>
                            <input
                              className="field field-sm mono"
                              value={editOutcomeCode}
                              onChange={(e) => setEditOutcomeCode(e.target.value)}
                              style={{ width: 84 }}
                            />
                          </td>
                          <td style={{ padding: '8px 12px' }}>
                            <input
                              className="field field-sm"
                              value={editOutcomeStmt}
                              onChange={(e) => setEditOutcomeStmt(e.target.value)}
                              style={{ width: '100%' }}
                            />
                          </td>
                          <td style={{ padding: '8px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', gap: 6 }}>
                              <button type="button" className="btn btn-primary field-sm" onClick={() => saveOutcomeEdit(o.id)}>
                                Save
                              </button>
                              <button type="button" className="btn field-sm" onClick={() => setEditingOutcomeId(null)}>
                                Cancel
                              </button>
                            </div>
                          </td>
                        </tr>
                      ) : (
                        <tr key={o.id} style={{ borderBottom: '1px solid var(--border)' }}>
                          <td style={{ padding: '10px 12px', fontFamily: 'var(--mono)', fontWeight: 600, width: 100 }}>{o.code}</td>
                          <td style={{ padding: '10px 12px', color: 'var(--muted)' }}>{o.statement || '—'}</td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', gap: 6 }}>
                              <button type="button" className="btn field-sm" disabled={poBusy} onClick={() => startEditOutcome(o)}>
                                Edit
                              </button>
                              <button type="button" className="btn field-sm" disabled={poBusy} onClick={() => deleteDeptOutcome(o.id)}>
                                Del
                              </button>
                            </div>
                          </td>
                        </tr>
                      ),
                    )}
                </tbody>
              </table>
            )}

            <form
              onSubmit={(e) => addDeptOutcome(e, 'PO')}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 10,
                alignItems: 'flex-end',
                padding: 16,
                border: '1px solid var(--border)',
                borderRadius: 8,
                background: 'var(--surface)',
              }}
            >
              <label className="field-label">
                Code
                <input
                  className="field mono"
                  value={poCode}
                  onChange={(e) => setPoCode(e.target.value)}
                  placeholder="PO1"
                  style={{ width: 100 }}
                />
              </label>
              <label className="field-label" style={{ flex: '1 1 260px' }}>
                Statement
                <input
                  className="field"
                  value={poStmt}
                  onChange={(e) => setPoStmt(e.target.value)}
                  placeholder="Engineering knowledge"
                />
              </label>
              <button type="submit" className="btn btn-primary" disabled={poBusy}>
                Add PO
              </button>
            </form>
          </section>

          {/* Section 2: Programme Specific Outcomes (PSOs) */}
          <section>
            <h2 style={{ fontSize: '1.05rem', fontWeight: 600, marginBottom: 12 }}>
              Programme Specific Outcomes (PSOs)
            </h2>

            {deptOutcomes.filter((o) => o.kind === 'PSO').length === 0 ? (
              <div style={{ padding: 16, border: '1px solid var(--border)', borderRadius: 8, color: 'var(--muted)', fontSize: '0.86rem', marginBottom: 12 }}>
                No PSOs listed yet. Add your department&apos;s PSOs below (e.g. PSO1, PSO2).
              </div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem', marginBottom: 14 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    {['Code', 'Statement', 'Actions'].map((h, i) => (
                      <th key={h} style={{ textAlign: i === 2 ? 'right' : 'left', padding: '6px 12px', color: 'var(--muted)', fontWeight: 500 }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {deptOutcomes
                    .filter((o) => o.kind === 'PSO')
                    .map((o) =>
                      editingOutcomeId === o.id ? (
                        <tr key={o.id} style={{ borderBottom: '1px solid var(--border)' }}>
                          <td style={{ padding: '8px 12px', width: 100 }}>
                            <input
                              className="field field-sm mono"
                              value={editOutcomeCode}
                              onChange={(e) => setEditOutcomeCode(e.target.value)}
                              style={{ width: 84 }}
                            />
                          </td>
                          <td style={{ padding: '8px 12px' }}>
                            <input
                              className="field field-sm"
                              value={editOutcomeStmt}
                              onChange={(e) => setEditOutcomeStmt(e.target.value)}
                              style={{ width: '100%' }}
                            />
                          </td>
                          <td style={{ padding: '8px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', gap: 6 }}>
                              <button type="button" className="btn btn-primary field-sm" onClick={() => saveOutcomeEdit(o.id)}>
                                Save
                              </button>
                              <button type="button" className="btn field-sm" onClick={() => setEditingOutcomeId(null)}>
                                Cancel
                              </button>
                            </div>
                          </td>
                        </tr>
                      ) : (
                        <tr key={o.id} style={{ borderBottom: '1px solid var(--border)' }}>
                          <td style={{ padding: '10px 12px', fontFamily: 'var(--mono)', fontWeight: 600, width: 100 }}>{o.code}</td>
                          <td style={{ padding: '10px 12px', color: 'var(--muted)' }}>{o.statement || '—'}</td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', gap: 6 }}>
                              <button type="button" className="btn field-sm" disabled={poBusy} onClick={() => startEditOutcome(o)}>
                                Edit
                              </button>
                              <button type="button" className="btn field-sm" disabled={poBusy} onClick={() => deleteDeptOutcome(o.id)}>
                                Del
                              </button>
                            </div>
                          </td>
                        </tr>
                      ),
                    )}
                </tbody>
              </table>
            )}

            <form
              onSubmit={(e) => addDeptOutcome(e, 'PSO')}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 10,
                alignItems: 'flex-end',
                padding: 16,
                border: '1px solid var(--border)',
                borderRadius: 8,
                background: 'var(--surface)',
              }}
            >
              <label className="field-label">
                Code
                <input
                  className="field mono"
                  value={psoCode}
                  onChange={(e) => setPsoCode(e.target.value)}
                  placeholder="PSO1"
                  style={{ width: 100 }}
                />
              </label>
              <label className="field-label" style={{ flex: '1 1 260px' }}>
                Statement
                <input
                  className="field"
                  value={psoStmt}
                  onChange={(e) => setPsoStmt(e.target.value)}
                  placeholder="Programme specific outcome description"
                />
              </label>
              <button type="submit" className="btn btn-primary" disabled={poBusy}>
                Add PSO
              </button>
            </form>
          </section>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              paddingTop: 12,
              borderTop: '1px solid var(--border)',
              flexWrap: 'wrap',
              gap: 12,
            }}
          >
            <span style={{ fontSize: '0.84rem', color: 'var(--muted)' }}>
              {outcomesDirty
                ? 'Unsaved changes. Click Save and approve to publish to faculty CO–PO matrices.'
                : `${deptOutcomes.length} outcomes registered.`}
            </span>
            <button
              type="button"
              className="btn btn-primary"
              disabled={poBusy}
              onClick={() => void saveAndApproveOutcomes()}
            >
              {poBusy ? 'Saving…' : 'Save and approve'}
            </button>
          </div>
        </div>
      )}

      {/* ── Academic calendar ── */}
      {tab === 'calendar' && (
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 24 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <h1 style={{ fontSize: '1.35rem', fontWeight: 700 }}>Academic calendar</h1>
              <p style={{ fontSize: '0.84rem', color: 'var(--muted)', marginTop: 4 }}>
                Define term dates, Saturday rules, internal exams, and holidays. Once approved, faculty session plans skip all non-instructional days automatically.
              </p>
            </div>
            <span
              className="mono"
              style={{
                fontSize: '0.8rem',
                padding: '4px 10px',
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: calApproved ? '#DCEBE6' : 'var(--surface)',
                color: calApproved ? '#0E5E52' : 'var(--muted)',
              }}
            >
              {calApproved ? 'Approved · Live for faculty' : calId ? 'Draft saved' : 'Not saved yet'}
            </span>
          </div>

          <section
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: 12,
              padding: 16,
              border: '1px solid var(--border)',
              borderRadius: 8,
              background: 'var(--surface)',
            }}
          >
            <label className="field-label">
              First working day
              <input
                className="field mono"
                type="date"
                value={calFirstDay}
                onChange={(e) => setCalFirstDay(e.target.value)}
              />
            </label>
            <label className="field-label">
              Last working day
              <input
                className="field mono"
                type="date"
                value={calLastDay}
                onChange={(e) => setCalLastDay(e.target.value)}
              />
            </label>
            <label className="field-label">
              Expected end-sem starting date
              <input
                className="field mono"
                type="date"
                value={calEndsemDate}
                onChange={(e) => setCalEndsemDate(e.target.value)}
              />
            </label>
            <label className="field-label">
              Saturday holiday marks
              <select
                className="field"
                value={calSatRule}
                onChange={(e) => setCalSatRule(e.target.value as SaturdayRule)}
              >
                <option value="all">All Saturdays holiday</option>
                <option value="odd">Odd Saturdays holiday (1st, 3rd, 5th)</option>
                <option value="even">Even Saturdays holiday (2nd, 4th)</option>
                <option value="none">All Saturdays working</option>
              </select>
            </label>
          </section>

          <section>
            <h2 style={{ fontSize: '1.05rem', fontWeight: 600, marginBottom: 12 }}>
              Internal exams, regional/local holidays & other non-class days
            </h2>

            {calEvents.length === 0 ? (
              <div style={{ padding: 16, border: '1px solid var(--border)', borderRadius: 8, color: 'var(--muted)', fontSize: '0.86rem', marginBottom: 12 }}>
                No exam days or holidays added yet. Add dates below.
              </div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem', marginBottom: 14 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    {['Date', 'Category', 'Description', 'Actions'].map((h, i) => (
                      <th key={h} style={{ textAlign: i === 3 ? 'right' : 'left', padding: '6px 12px', color: 'var(--muted)', fontWeight: 500 }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {calEvents.map((ev) =>
                    editingEvId === ev.id ? (
                      <tr key={ev.id} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '8px 12px' }}>
                          <input
                            className="field field-sm mono"
                            type="date"
                            value={editEvDay}
                            onChange={(e) => setEditEvDay(e.target.value)}
                          />
                        </td>
                        <td style={{ padding: '8px 12px' }}>
                          <select
                            className="field field-sm"
                            value={editEvKind}
                            onChange={(e) => setEditEvKind(e.target.value as CalendarEventKind)}
                          >
                            {Object.entries(CAL_EVENT_LABELS).map(([k, lbl]) => (
                              <option key={k} value={k}>
                                {lbl}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td style={{ padding: '8px 12px' }}>
                          <input
                            className="field field-sm"
                            value={editEvLabel}
                            onChange={(e) => setEditEvLabel(e.target.value)}
                            style={{ width: '100%' }}
                          />
                        </td>
                        <td style={{ padding: '8px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', gap: 6 }}>
                            <button type="button" className="btn btn-primary field-sm" onClick={() => saveCalEventEdit(ev.id)}>
                              Save
                            </button>
                            <button type="button" className="btn field-sm" onClick={() => setEditingEvId(null)}>
                              Cancel
                            </button>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      <tr key={ev.id} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '10px 12px', fontFamily: 'var(--mono)' }}>{ev.day}</td>
                        <td style={{ padding: '10px 12px', fontSize: '0.82rem' }}>
                          {ev.event_type ? `${ev.event_type}` : CAL_EVENT_LABELS[ev.kind]}
                          {ev.no_attendance ? (
                            <span
                              className="mono"
                              style={{
                                marginLeft: 8,
                                fontSize: '0.7rem',
                                padding: '2px 7px',
                                borderRadius: 999,
                                background: 'rgba(249, 115, 22, 0.16)',
                                border: '1px solid rgba(249, 115, 22, 0.35)',
                                color: 'var(--assist, #C2410C)',
                              }}
                            >
                              No-attendance
                            </span>
                          ) : null}
                        </td>
                        <td style={{ padding: '10px 12px', color: 'var(--muted)' }}>{ev.label}</td>
                        <td style={{ padding: '10px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', gap: 6 }}>
                            <button type="button" className="btn field-sm" disabled={calBusy} onClick={() => startEditCalEvent(ev)}>
                              Edit
                            </button>
                            <button type="button" className="btn field-sm" disabled={calBusy} onClick={() => deleteCalEvent(ev.id)}>
                              Del
                            </button>
                          </div>
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            )}

            <form
              ref={calEventFormRef}
              onSubmit={addCalendarEvent}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                padding: 16,
                border: '1px solid var(--border)',
                borderRadius: 8,
                background: 'var(--surface)',
              }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
                <label className="field-label">
                  From
                  <input
                    className="field mono"
                    type="date"
                    value={calEvDay}
                    onChange={(e) => setCalEvDay(e.target.value)}
                  />
                </label>
                <label className="field-label">
                  To (optional)
                  <input
                    className="field mono"
                    type="date"
                    min={calEvDay || undefined}
                    value={calEvEndDay}
                    onChange={(e) => setCalEvEndDay(e.target.value)}
                  />
                </label>
                <label className="field-label">
                  Category
                  <select
                    className="field"
                    style={{ maxWidth: '100%' }}
                    value={calEvKind}
                    onChange={(e) => setCalEvKind(e.target.value as CalendarEventKind)}
                  >
                    {Object.entries(CAL_EVENT_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </label>
                {calEvKind === 'academic_event' && (
                  <label className="field-label">
                    Event type
                    <select
                      className="field"
                      value={calEvTypePreset}
                      onChange={(e) => setCalEvTypePreset(e.target.value)}
                    >
                      {ACADEMIC_EVENT_PRESETS.map((p) => (
                        <option key={p} value={p}>
                          {p === 'Other' ? 'Other (type custom)' : p}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {calEvKind === 'academic_event' && calEvTypePreset === 'Other' && (
                  <label className="field-label">
                    Custom event type
                    <input
                      className="field"
                      value={calEvCustomType}
                      onChange={(e) => setCalEvCustomType(e.target.value)}
                      placeholder="e.g. Tech Fest"
                    />
                  </label>
                )}
                <label className="field-label" style={{ flex: '1 1 240px' }}>
                  Event name / Description
                  <input
                    className="field"
                    value={calEvLabel}
                    onChange={(e) => setCalEvLabel(e.target.value)}
                    placeholder="Smart India Hackathon / Mid-sem internal exam / Regional holiday"
                  />
                </label>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '0.86rem', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={calEvNoAttendance}
                    onChange={(e) => setCalEvNoAttendance(e.target.checked)}
                  />
                  <span>
                    Declare <strong>No-attendance day</strong> (overrides scheduled classes/labs &amp; notifies faculty, students, Dean, CoE, VC)
                  </span>
                </label>
                <div style={{ display: 'inline-flex', gap: 8 }}>
                  <button type="submit" className="btn" disabled={calBusy}>
                    Add to list
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={calBusy}
                    onClick={() => void declareEventLive()}
                  >
                    {calBusy ? 'Declaring…' : calEvNoAttendance ? 'Declare No-attendance & notify' : 'Add event live'}
                  </button>
                </div>
              </div>
            </form>
          </section>

          {/* Unified Academic & Meetings Calendar */}
          <InteractiveAcademicCalendar
            title={`Academic calendar & meetings ${calApproved ? '· Approved' : '· Preview'}`}
            events={calEvents}
            firstWorkingDay={calFirstDay}
            lastWorkingDay={calLastDay}
            expectedEndsemDate={calEndsemDate}
            saturdayRule={calSatRule}
            initialMonth={calFirstDay ? calFirstDay.slice(0, 7) : undefined}
            onSelectDateForEvent={(iso) => {
              setCalEvDay(iso);
              setCalEvEndDay(iso);
              setNotice(`Selected ${iso} in the event form above. Choose category/event type and click Add event live.`);
              calEventFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }}
          />

          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 10,
              paddingTop: 12,
              borderTop: '1px solid var(--border)',
            }}
          >
            <button
              type="button"
              className="btn"
              disabled={calBusy}
              onClick={() => void saveAcademicCalendar(false)}
            >
              {calBusy ? 'Saving…' : 'Save draft'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={calBusy}
              onClick={() => void saveAcademicCalendar(true)}
            >
              {calBusy ? 'Saving…' : 'Save and approve'}
            </button>
          </div>
        </div>
      )}

      {/* ── Feedback loop ── */}
      {tab === 'feedback' && <FeedbackLoopTab departmentId={hodDeptId} />}

      {/* ── End semester questions ── */}
      {tab === 'bank' && (
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <h1 style={{ fontSize: '1.35rem', fontWeight: 700 }}>End semester questions</h1>
              <p style={{ fontSize: '0.84rem', color: 'var(--muted)', marginTop: 4 }}>
                Department end-semester question bank grouped by course.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <select
                aria-label="Filter bank by difficulty"
                value={bankDiffFilter}
                onChange={(e) => setBankDiffFilter(e.target.value)}
                style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '6px 10px', fontSize: '0.82rem', background: 'var(--surface)', color: 'var(--text)' }}
              >
                <option value="">All difficulties</option>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
              <input
                type="search"
                aria-label="Search end semester questions"
                placeholder="Search title or CO…"
                value={bankSearch}
                onChange={(e) => setBankSearch(e.target.value)}
                style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '6px 10px', fontSize: '0.82rem', background: 'var(--surface)', color: 'var(--text)' }}
              />
            </div>
          </div>

          {/* Course tabs */}
          <div role="tablist" aria-label="Course question banks" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', borderBottom: '1px solid var(--border)', paddingBottom: 10 }}>
            <button
              type="button"
              role="tab"
              aria-selected={bankCourseFilter === ''}
              className={bankCourseFilter === '' ? 'btn btn-primary field-sm' : 'btn field-sm'}
              onClick={() => setBankCourseFilter('')}
            >
              All courses
            </button>
            {courses.map((c) => (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={bankCourseFilter === c.id}
                className={bankCourseFilter === c.id ? 'btn btn-primary field-sm' : 'btn field-sm'}
                style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis' }}
                onClick={() => setBankCourseFilter(c.id)}
              >
                {c.code} · {c.title}
              </button>
            ))}
          </div>

          {bankLoading ? (
            <div style={{ color: 'var(--muted)' }}>Loading end semester questions…</div>
          ) : bankRows.length === 0 ? (
            <div style={{ color: 'var(--muted)' }}>No end semester questions matching the current filters.</div>
          ) : (() => {
            const grouped = new Map<string, { code: string; title: string; rows: typeof bankRows }>();
            for (const q of bankRows) {
              const key = q.course_code || 'Other';
              const courseObj = courses.find((c) => c.code === q.course_code);
              const existing = grouped.get(key);
              if (existing) {
                existing.rows.push(q);
              } else {
                grouped.set(key, {
                  code: key,
                  title: courseObj?.title ?? '',
                  rows: [q],
                });
              }
            }
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                {Array.from(grouped.values()).map((grp) => (
                  <div key={grp.code} style={{ border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden', background: 'var(--surface)' }}>
                    <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', background: 'var(--surface-alt)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: '0.92rem' }}>
                        {grp.code}{grp.title ? ` · ${grp.title}` : ''} — End semester questions
                      </strong>
                      <span className="mono" style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                        {grp.rows.length} question{grp.rows.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem', minWidth: 760 }}>
                        <thead>
                          <tr style={{ borderBottom: '1px solid var(--border)' }}>
                            {['Batch', 'CO', 'Difficulty', 'Title', 'Approved', 'Valid', 'Exam usage'].map(h => (
                              <th key={h} style={{ textAlign: 'left', padding: '6px 10px', color: 'var(--muted)', fontWeight: 500, whiteSpace: 'nowrap' }}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {grp.rows.map((q) => (
                            <tr key={q.question_id} style={{ borderBottom: '1px solid var(--border)' }}>
                              <td style={{ padding: '8px 10px', color: 'var(--muted)' }}>{q.batch_name || '—'}</td>
                              <td style={{ padding: '8px 10px', fontFamily: 'var(--mono)' }}>{q.co_code}</td>
                              <td style={{ padding: '8px 10px', textTransform: 'capitalize' }}>{q.difficulty}</td>
                              <td style={{ padding: '8px 10px', fontWeight: 500 }}>{q.title}</td>
                              <td style={{ padding: '8px 10px' }}><StatusChip status={q.approved ? 'approved' : 'draft'} /></td>
                              <td style={{ padding: '8px 10px', color: q.valid ? '#16a34a' : '#dc2626' }}>{q.valid ? 'Yes' : 'No'}</td>
                              <td style={{ padding: '8px 10px', fontFamily: 'var(--mono)' }}>{q.usage_count}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>
            );
          })()}
        </div>
      )}

      {/* ── Student performance ── */}
      {tab === 'performance' && (
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <h1 style={{ fontSize: '1.35rem', fontWeight: 700 }}>Student performance</h1>
              <p style={{ fontSize: '0.84rem', color: 'var(--muted)', marginTop: 4 }}>
                Yearwise and coursewise attendance, lab completion, viva averages, and per-student drill-down.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <select
                aria-label="Filter performance by academic year"
                value={perfYearFilter}
                onChange={(e) => {
                  setPerfYearFilter(e.target.value);
                  setPerfCourseFilter('');
                }}
                style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '6px 10px', fontSize: '0.82rem', background: 'var(--surface)', color: 'var(--text)' }}
              >
                <option value="">All academic years</option>
                {perfYears.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
              <select
                aria-label="Filter performance by semester"
                value={perfSemFilter}
                onChange={(e) => {
                  setPerfSemFilter(e.target.value);
                  setPerfCourseFilter('');
                }}
                style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '6px 10px', fontSize: '0.82rem', background: 'var(--surface)', color: 'var(--text)' }}
              >
                <option value="">All semesters</option>
                {perfSemesters.map((s) => <option key={s} value={s}>Sem {s}</option>)}
              </select>
              <select
                aria-label="Filter performance by course"
                value={perfCourseFilter}
                onChange={(e) => setPerfCourseFilter(e.target.value)}
                style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '6px 10px', fontSize: '0.82rem', background: 'var(--surface)', color: 'var(--text)' }}
              >
                <option value="">All courses (summary)</option>
                {perfSummaries.map((c) => (
                  <option key={c.course_id} value={c.course_id}>
                    {c.academic_year} · Sem {c.semester} · {c.course_code}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {perfLoading ? (
            <div style={{ color: 'var(--muted)' }}>Loading performance metrics…</div>
          ) : (
            <>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem', minWidth: 880 }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--border)' }}>
                      {['Year', 'Sem', 'Course', 'Faculty', 'Enrolled', 'Conducted', 'Attendance', 'Completion', 'Avg viva', 'Below att', 'Drill-down'].map(h => (
                        <th key={h} style={{ textAlign: 'left', padding: '6px 10px', color: 'var(--muted)', fontWeight: 500, whiteSpace: 'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {perfSummaries.map((row) => (
                      <tr key={row.course_id} style={{ borderBottom: '1px solid var(--border)', background: perfCourseFilter === row.course_id ? 'var(--bg-subtle)' : 'transparent' }}>
                        <td className="mono" style={{ padding: '8px 10px' }}>{row.academic_year}</td>
                        <td className="mono" style={{ padding: '8px 10px' }}>Sem {row.semester}</td>
                        <td style={{ padding: '8px 10px' }}>
                          <div className="mono" style={{ fontWeight: 600 }}>{row.course_code}</div>
                          <div style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>{row.course_title}</div>
                        </td>
                        <td style={{ padding: '8px 10px', color: 'var(--muted)' }}>{row.faculty_name || '—'}</td>
                        <td style={{ padding: '8px 10px' }}>{row.enrolled}</td>
                        <td style={{ padding: '8px 10px' }}>{row.sessions_conducted}</td>
                        <td style={{ padding: '8px 10px' }}>{row.attendance_pct}%</td>
                        <td style={{ padding: '8px 10px' }}>{row.completion_pct}%</td>
                        <td style={{ padding: '8px 10px' }}>{row.avg_viva}</td>
                        <td style={{ padding: '8px 10px', color: row.below_att_count > 0 ? '#dc2626' : 'inherit' }}>{row.below_att_count}</td>
                        <td style={{ padding: '8px 10px' }}>
                          <button
                            type="button"
                            className={perfCourseFilter === row.course_id ? 'btn-primary' : 'btn-outline'}
                            onClick={() => setPerfCourseFilter(perfCourseFilter === row.course_id ? '' : row.course_id)}
                            style={{ fontSize: '0.75rem', padding: '3px 10px', whiteSpace: 'nowrap' }}
                          >
                            {perfCourseFilter === row.course_id ? 'Showing students' : 'View students'}
                          </button>
                        </td>
                      </tr>
                    ))}
                    {perfSummaries.length === 0 && (
                      <tr><td colSpan={11} style={{ padding: '24px 10px', color: 'var(--muted)', textAlign: 'center' }}>No courses match the selected year/semester.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              {perfCourseFilter ? (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
                    <h2 style={{ fontSize: '1.05rem', fontWeight: 600 }}>
                      Student breakdown ({perfStudents.length})
                    </h2>
                    <input
                      type="search"
                      aria-label="Search students by roll or name"
                      placeholder="Search roll or name…"
                      value={perfSearch}
                      onChange={(e) => setPerfSearch(e.target.value)}
                      style={{ borderRadius: 4, border: '1px solid var(--border)', padding: '5px 10px', fontSize: '0.82rem', background: 'var(--surface)', color: 'var(--text)' }}
                    />
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem', minWidth: 760 }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--border)' }}>
                          {['Roll', 'Student', 'Batch', 'Attendance', 'Sessions passed', 'Pre avg (/5)', 'Post avg (/5)', 'Viva avg (/10)'].map(h => (
                            <th key={h} style={{ textAlign: 'left', padding: '6px 10px', color: 'var(--muted)', fontWeight: 500, whiteSpace: 'nowrap' }}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {perfStudents
                          .filter((s) => {
                            const q = perfSearch.trim().toLowerCase();
                            if (!q) return true;
                            return s.roll_no.toLowerCase().includes(q) || s.full_name.toLowerCase().includes(q);
                          })
                          .slice()
                          .sort((a, b) => comparePrnLast4(a.roll_no, b.roll_no) || a.full_name.localeCompare(b.full_name))
                          .map((s) => (
                            <tr key={s.student_id} style={{ borderBottom: '1px solid var(--border)' }}>
                              <td className="mono" style={{ padding: '8px 10px' }}>{s.roll_no || '—'}</td>
                              <td style={{ padding: '8px 10px', fontWeight: 500 }}>{s.full_name}</td>
                              <td style={{ padding: '8px 10px', color: 'var(--muted)' }}>{s.batch_name || '—'}</td>
                              <td style={{ padding: '8px 10px', color: s.attendance_pct < 75 ? '#dc2626' : 'inherit' }}>{s.attendance_pct}%</td>
                              <td className="mono" style={{ padding: '8px 10px' }}>{s.sessions_passed}/{s.sessions_conducted}</td>
                              <td className="mono" style={{ padding: '8px 10px' }}>{s.pre_avg}</td>
                              <td className="mono" style={{ padding: '8px 10px' }}>{s.post_avg}</td>
                              <td className="mono" style={{ padding: '8px 10px' }}>{s.viva_avg}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      )}

      {/* ── Final marks ── */}
      {tab === 'final' && (
        <div style={{ padding: 24 }}>
          <h1 style={{ fontSize: '1.35rem', fontWeight: 700, marginBottom: 16 }}>Final marks</h1>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)' }}>
                {['Code', 'Title', 'Pipeline'].map(h => (
                  <th key={h} style={{ textAlign: 'left', padding: '6px 12px', color: 'var(--muted)', fontWeight: 500 }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {courses.map(c => (
                <tr key={c.id} style={{ borderBottom: '1px solid var(--border)' }}>
                  <td style={{ padding: '10px 12px', fontFamily: 'var(--mono)', fontWeight: 600 }}>{c.code}</td>
                  <td style={{ padding: '10px 12px', color: 'var(--muted)' }}>{c.title}</td>
                  <td style={{ padding: '10px 12px' }}><PipelineDots status={c.final_status} /></td>
                </tr>
              ))}
              {courses.length === 0 && (
                <tr><td colSpan={3} style={{ padding: '24px 12px', color: 'var(--muted)', textAlign: 'center' }}>No courses.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'profile' && (
        <div style={{ padding: 24 }}>
          <StaffProfilePanel portalLabel="HOD CONSOLE" />
        </div>
      )}

      <Modal
        open={Boolean(previewCourseId)}
        title={previewData ? `Course plan preview · ${previewData.course.code} — ${previewData.course.title}` : 'Course plan preview'}
        onClose={() => setPreviewCourseId(null)}
      >
        {previewLoading ? (
          <div style={{ padding: 16, color: 'var(--muted)' }}>Loading course plan…</div>
        ) : previewData ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxHeight: '72vh', overflowY: 'auto', paddingRight: 4 }}>
            {err ? <div style={{ color: '#dc2626', fontSize: 13 }}>{err}</div> : null}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, fontSize: 13, padding: 12, borderRadius: 6, background: 'var(--bg-subtle)', border: '1px solid var(--border)' }}>
              <div><span style={{ color: 'var(--muted)' }}>Faculty:</span> <strong>{previewData.course.faculty_name}</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>Department:</span> <strong>{previewData.course.department_name || '—'}</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>L-T-P-C:</span> <strong className="mono">{previewData.course.ltpc}</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>Programme:</span> <strong>{previewData.course.programme} · Sem {previewData.course.semester} ({previewData.course.section})</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>Academic year:</span> <strong className="mono">{previewData.course.academic_year}</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>Languages:</span> <strong className="mono">{(previewData.course.allowed_langs ?? []).join(', ')}</strong></div>
            </div>

            <div>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>Course Outcomes ({previewData.outcomes.length})</div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    <th style={{ textAlign: 'left', padding: '5px 8px', color: 'var(--muted)' }}>CO</th>
                    <th style={{ textAlign: 'left', padding: '5px 8px', color: 'var(--muted)' }}>Unit</th>
                    <th style={{ textAlign: 'left', padding: '5px 8px', color: 'var(--muted)' }}>BTL</th>
                    <th style={{ textAlign: 'left', padding: '5px 8px', color: 'var(--muted)' }}>Statement</th>
                  </tr>
                </thead>
                <tbody>
                  {previewData.outcomes.map((o) => (
                    <tr key={o.id} style={{ borderBottom: '1px solid var(--border-soft)' }}>
                      <td className="mono" style={{ padding: '6px 8px', fontWeight: 600 }}>{o.code}</td>
                      <td className="mono" style={{ padding: '6px 8px' }}>U{o.unit}</td>
                      <td className="mono" style={{ padding: '6px 8px' }}>L{o.btl}</td>
                      <td style={{ padding: '6px 8px' }}>{o.statement}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {(() => {
              const mappedPos = Array.from(new Set(previewData.co_po_map.map((m) => m.po_code))).sort((a, b) =>
                a.localeCompare(b, undefined, { numeric: true }),
              );
              const lookup = new Map(previewData.co_po_map.map((m) => [`${m.co_id}:${m.po_code}`, m.level]));
              return mappedPos.length > 0 ? (
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>CO–PO / PSO Map</div>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--border)' }}>
                          <th style={{ textAlign: 'left', padding: '4px 8px', color: 'var(--muted)' }}>CO</th>
                          {mappedPos.map((po) => (
                            <th key={po} className="mono" style={{ textAlign: 'center', padding: '4px 6px', color: 'var(--muted)' }}>{po}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {previewData.outcomes.map((o) => (
                          <tr key={o.id} style={{ borderBottom: '1px solid var(--border-soft)' }}>
                            <td className="mono" style={{ padding: '4px 8px', fontWeight: 600 }}>{o.code}</td>
                            {mappedPos.map((po) => (
                              <td key={po} className="mono" style={{ textAlign: 'center', padding: '4px 6px' }}>
                                {lookup.get(`${o.id}:${po}`) ?? '·'}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null;
            })()}

            <div>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>Marking rubric (50 raw, reported /100)</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 12 }}>
                {[
                  ['Attendance', previewData.course.rubric.att ?? 0],
                  ['Pre-test', previewData.course.rubric.pre ?? 0],
                  ['Post-test', previewData.course.rubric.post ?? 0],
                  ['Visible tests', previewData.course.rubric.vis ?? 0],
                  ['Hidden tests', previewData.course.rubric.hid ?? 0],
                  ['Viva', previewData.course.rubric.viva ?? 0],
                ].map(([label, val]) => (
                  <span key={String(label)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)' }}>
                    {label}: <strong className="mono">{val}</strong>
                  </span>
                ))}
              </div>
            </div>

            <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--assist, #f59e0b)', background: 'var(--assist-tint, #fffbeb)', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ fontWeight: 600, fontSize: 13, color: '#92400e' }}>Assist review</div>
                <button
                  type="button"
                  className="btn field-sm"
                  disabled={aiReviewLoading}
                  onClick={() => void runAiPlanReview(previewData.course.id)}
                >
                  {aiReviewLoading ? 'Reviewing with Assist…' : 'Review with Assist'}
                </button>
              </div>
              {aiReview ? (
                <div style={{ fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div>
                    <strong>Verdict:</strong>{' '}
                    <span style={{ fontWeight: 600, color: aiReview.verdict === 'approve' ? '#15803d' : '#b45309' }}>
                      {aiReview.verdict === 'approve' ? 'Ready to approve' : 'Revisions suggested'}
                    </span>{' '}
                    — {aiReview.summary}
                  </div>
                  {aiReview.strengths.length > 0 ? (
                    <div><strong>Strengths:</strong> {aiReview.strengths.join(' · ')}</div>
                  ) : null}
                  {aiReview.gaps.length > 0 ? (
                    <div><strong>Gaps / suggestions:</strong> {aiReview.gaps.join(' · ')}</div>
                  ) : null}
                  {aiReview.suggested_remark ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span><strong>Suggested remark:</strong> {aiReview.suggested_remark}</span>
                      <button
                        type="button"
                        className="btn field-sm"
                        onClick={() =>
                          setPlanRemark((prev) => ({
                            ...prev,
                            [previewData.course.id]: aiReview.suggested_remark,
                          }))
                        }
                      >
                        Use as decline remark
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: '#92400e' }}>
                  Click &ldquo;Review with Assist&rdquo; to check CO clarity, Bloom level progression, CO–PO coverage, and rubric compliance.
                </div>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
              <input
                type="text"
                className="field"
                placeholder="Remark (required to decline)"
                value={planRemark[previewData.course.id] ?? ''}
                onChange={(e) =>
                  setPlanRemark((prev) => ({ ...prev, [previewData.course.id]: e.target.value }))
                }
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setPreviewCourseId(null)}>
                  Close
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={approvingId === previewData.course.id}
                  onClick={() => void decidePlan(previewData.course.id, previewData.course.code, false)}
                >
                  Decline with remarks
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={approvingId === previewData.course.id}
                  onClick={() => void decidePlan(previewData.course.id, previewData.course.code, true)}
                >
                  {approvingId === previewData.course.id ? 'Approving…' : 'Approve course plan'}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(endsemPreviewId)}
        title={endsemPreviewData ? `End-sem set preview · ${endsemPreviewData.assessment.course_code} (${endsemPreviewData.assessment.batch_name})` : 'End-sem set preview'}
        onClose={() => setEndsemPreviewId(null)}
      >
        {endsemPreviewLoading ? (
          <div style={{ padding: 16, color: 'var(--muted)' }}>Loading 30-question end-sem set…</div>
        ) : endsemPreviewData ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxHeight: '72vh', overflowY: 'auto', paddingRight: 4 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, fontSize: 13, padding: 12, borderRadius: 6, background: 'var(--bg-subtle)', border: '1px solid var(--border)' }}>
              <div><span style={{ color: 'var(--muted)' }}>Faculty:</span> <strong>{endsemPreviewData.assessment.faculty_name}</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>Selected:</span> <strong className="mono">{endsemPreviewData.checks.selected_count} / 30</strong> (from {endsemPreviewData.checks.total_generated})</div>
              <div><span style={{ color: 'var(--muted)' }}>Duplicates in bank:</span> <strong style={{ color: endsemPreviewData.checks.duplicate_count > 0 ? '#d97706' : '#16a34a' }}>{endsemPreviewData.checks.duplicate_count}</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>Invalid questions:</span> <strong style={{ color: endsemPreviewData.checks.invalid_count > 0 ? '#dc2626' : '#16a34a' }}>{endsemPreviewData.checks.invalid_count}</strong></div>
            </div>

            <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--assist, #f97316)', background: 'var(--assist-bg, #fff7ed)', fontSize: 12.5 }}>
              <div style={{ fontWeight: 700, color: 'var(--assist, #f97316)', marginBottom: 4 }}>Assist checks</div>
              <div>CO spread: {Object.entries(endsemPreviewData.checks.co_counts).map(([co, n]) => `${co}: ${n}`).join(' · ') || '—'}</div>
              <div>Difficulty spread: {Object.entries(endsemPreviewData.checks.difficulty_counts).map(([d, n]) => `${d}: ${n}`).join(' · ') || '—'}</div>
            </div>

            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)' }}>
                  {['#', 'CO', 'Difficulty', 'Title', 'Tests', 'Checks'].map(h => (
                    <th key={h} style={{ textAlign: 'left', padding: '5px 8px', color: 'var(--muted)' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {endsemPreviewData.questions.map((q, idx) => (
                  <tr key={q.id} style={{ borderBottom: '1px solid var(--border-soft)' }}>
                    <td className="mono" style={{ padding: '6px 8px' }}>{idx + 1}</td>
                    <td className="mono" style={{ padding: '6px 8px', fontWeight: 600 }}>{q.co_code}</td>
                    <td style={{ padding: '6px 8px', textTransform: 'capitalize' }}>{q.difficulty}</td>
                    <td style={{ padding: '6px 8px' }}>
                      <div style={{ fontWeight: 500 }}>{q.title}</div>
                      <div style={{ color: 'var(--muted)', fontSize: 11 }}>{q.statement.slice(0, 120)}{q.statement.length > 120 ? '…' : ''}</div>
                    </td>
                    <td className="mono" style={{ padding: '6px 8px' }}>{q.visible_tests}V / {q.hidden_tests}H</td>
                    <td style={{ padding: '6px 8px' }}>
                      {q.duplicate_in_bank ? <span style={{ color: '#d97706', fontWeight: 600 }}>Duplicate</span> : q.valid ? <span style={{ color: '#16a34a' }}>OK</span> : <span style={{ color: '#dc2626' }}>Invalid</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {endsemPreviewData.assessment.hod_status === 'sent' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                <input
                  type="text"
                  placeholder="Remark (required to return)"
                  value={planRemark[endsemPreviewData.assessment.id] ?? ''}
                  onChange={(e) => setPlanRemark((prev) => ({ ...prev, [endsemPreviewData.assessment.id]: e.target.value }))}
                  style={{ borderRadius: 6, border: '1px solid var(--border)', padding: '6px 10px', fontSize: 13 }}
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={approvingId === endsemPreviewData.assessment.id}
                    onClick={() => void decideEndsem(endsemPreviewData.assessment.id, endsemPreviewData.assessment.course_code, false).then(() => setEndsemPreviewId(null))}
                  >
                    Return end-sem set
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={approvingId === endsemPreviewData.assessment.id}
                    onClick={() => void decideEndsem(endsemPreviewData.assessment.id, endsemPreviewData.assessment.course_code, true).then(() => setEndsemPreviewId(null))}
                  >
                    {approvingId === endsemPreviewData.assessment.id ? 'Approving…' : 'Approve end-sem set'}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(reportModal)}
        title={reportModal ? `${reportModal.mode === 'final_preview' ? 'Final marks pre-approval' : 'Course file & attainment'} · ${reportModal.courseCode}` : 'Course report'}
        onClose={() => setReportModal(null)}
      >
        {reportLoading ? (
          <div style={{ padding: 16, color: 'var(--muted)' }}>Computing course file and attainment…</div>
        ) : reportComputed && reportModal ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxHeight: '72vh', overflowY: 'auto', paddingRight: 4 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10, fontSize: 13, padding: 12, borderRadius: 6, background: 'var(--bg-subtle)', border: '1px solid var(--border)' }}>
              <div><span style={{ color: 'var(--muted)' }}>Students:</span> <strong className="mono">{reportComputed.rows.length}</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>Mean /100:</span> <strong className="mono">{reportComputed.internalMean.toFixed(1)}</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>Below 40:</span> <strong className="mono" style={{ color: reportComputed.below40Count > 0 ? '#dc2626' : '#16a34a' }}>{reportComputed.below40Count}</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>Sessions:</span> <strong className="mono">{reportComputed.conductedSessions.length}</strong></div>
            </div>

            <div>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>CO Attainment Summary</div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    {['CO', 'Internal %', 'Level', 'Overall'].map(h => (
                      <th key={h} style={{ textAlign: 'left', padding: '5px 8px', color: 'var(--muted)' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {reportComputed.coOverall.map((row) => (
                    <tr key={row.co.id} style={{ borderBottom: '1px solid var(--border-soft)' }}>
                      <td className="mono" style={{ padding: '6px 8px', fontWeight: 600 }}>{row.co.code}</td>
                      <td className="mono" style={{ padding: '6px 8px' }}>{row.internal.pct.toFixed(1)}%</td>
                      <td className="mono" style={{ padding: '6px 8px' }}>L{row.internal.level}</td>
                      <td className="mono" style={{ padding: '6px 8px' }}>
                        {reportComputed.hasEndsem ? `${row.overall.pct.toFixed(1)}% (L${row.overall.level})` : 'Internal only'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>14-Section NBA/NAAC Course File Status</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 6, fontSize: 12 }}>
                {reportComputed.courseFileSections.map((sec) => (
                  <div key={sec.n} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 8px', borderRadius: 4, border: '1px solid var(--border-soft)' }}>
                    <span>{sec.n}. {sec.title}</span>
                    <span style={{ color: sec.ready ? '#16a34a' : '#d97706', fontWeight: 600 }}>{sec.ready ? 'Ready' : 'Pending'}</span>
                  </div>
                ))}
              </div>
            </div>

            {reportModal.mode === 'final_preview' ? (
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setRemarkFor(reportModal.courseId);
                    setReportModal(null);
                  }}
                >
                  Return with remark
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={approvingId === reportModal.courseId}
                  onClick={() => void approveFinalMarks(reportModal.courseId).then(() => setReportModal(null))}
                >
                  Approve & send to CoE
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </ConsoleShell>
  );
}
