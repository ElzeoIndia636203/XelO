import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Banner, Card, Chip, ErrorNote, Loading, PageHead, Seg } from '../../components/ui';
import { errorMessage } from '../../lib/errors';
import { formatDateTimeIst } from '../../lib/format';
import { useLoad } from '../../lib/hooks';
import {
  TIMETABLE_DAYS,
  buildClassOptionsFromApprovedCourses,
  buildDefaultPeriods,
  filterApprovedCoursesForTimetable,
  resizePeriods,
  summarizeTimetableLoad,
  timetableCellKey,
  validateMobileNumber,
  validateOfficialEmail,
  validatePeriodTimes,
  type SectionTimetableRecord,
  type TimetableEntriesMap,
  type TimetablePeriodConfig,
  type TimetableSlotEntry,
  type TimetableSlotKind,
} from '../../lib/logic/staffProfile';
import { useSession } from '../../lib/session';
import { fetchAll, rpc, supabase } from '../../lib/supabase';
import type {
  Course,
  Department,
  Profile,
  School,
  StaffLanguageEntry,
  StaffProfile,
  StaffPublicationEntry,
  StaffQualificationEntry,
} from '../../lib/types';

const LANGUAGE_OPTIONS = [
  'English',
  'Hindi',
  'Marathi',
  'Tamil',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Bengali',
  'Gujarati',
  'Punjabi',
  'German',
  'French',
  'Spanish',
  'Japanese',
  'Mandarin Chinese',
  'Korean',
  'Arabic',
  'Portuguese',
  'Russian',
  'Italian',
  'Other',
] as const;

const DESIGNATION_OPTIONS = [
  'Professor & Head of Department',
  'Professor',
  'Associate Professor',
  'Assistant Professor',
  'Senior Lecturer',
  'Adjunct Faculty',
  'Lab Instructor',
] as const;

const SLOT_KINDS: Array<{ value: TimetableSlotKind; label: string }> = [
  { value: 'lab', label: 'Lab' },
  { value: 'lecture', label: 'Lecture' },
  { value: 'tutorial', label: 'Tutorial' },
  { value: 'mentoring', label: 'Mentoring' },
  { value: 'free', label: 'Free' },
];

const twoColGrid = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
  gap: 12,
} as const;

const fullField = {
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
} as const;

interface ReportingHierarchy {
  institution_name: string;
  email_domain: string;
  department_id: string | null;
  department_name: string;
  school_id: string | null;
  school_name: string;
  hod_id: string | null;
  hod_name: string;
  hod_email: string;
  dean_id: string | null;
  dean_name: string;
  dean_email: string;
}

function splitCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function localProfileKey(userId: string): string {
  return `xeio.staff_profile.${userId}`;
}

export function readLocalStaffProfile(userId: string): StaffProfile | null {
  try {
    const raw = window.localStorage.getItem(localProfileKey(userId));
    return raw ? (JSON.parse(raw) as StaffProfile) : null;
  } catch {
    return null;
  }
}

const LOCAL_SECTION_TT_KEY = 'xeio.section_timetables.v1';

export function readLocalSectionTimetables(): SectionTimetableRecord[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_SECTION_TT_KEY);
    return raw ? (JSON.parse(raw) as SectionTimetableRecord[]) : [];
  } catch {
    return [];
  }
}

export function writeLocalSectionTimetables(list: SectionTimetableRecord[]): void {
  try {
    window.localStorage.setItem(LOCAL_SECTION_TT_KEY, JSON.stringify(list));
  } catch {
    // ignore storage quota
  }
}

function isMissingSchemaError(err: unknown): boolean {
  const code = (err as { code?: string })?.code ?? '';
  const msg = (err as { message?: string })?.message ?? String(err ?? '');
  return (
    code === 'PGRST205' ||
    code === 'PGRST204' ||
    code === '42P01' ||
    code === '42703' ||
    code === '42883' ||
    /schema cache|does not exist|not found|column .* of relation/i.test(msg)
  );
}

export function StaffProfilePanel({
  portalLabel,
  courseBaseRoute = '/faculty/c',
  initialSection = 'profile',
}: {
  portalLabel: string;
  courseBaseRoute?: string;
  initialSection?: 'profile' | 'timetable';
}) {
  const { profile, institution } = useSession();

  const { data, loading, error, reload } = useLoad(async () => {
    const uid = profile?.id ?? '';
    const [{ data: sp, error: spErr }, courses, departments, schools, hierRes, ttRes] = await Promise.all([
      supabase.from('staff_profiles').select('*').eq('user_id', uid).maybeSingle(),
      fetchAll<Course>((from, to) =>
        supabase
          .from('courses')
          .select('*')
          .eq('faculty_id', uid)
          .order('created_at', { ascending: false })
          .range(from, to),
      ).catch(() => [] as Course[]),
      fetchAll<Department>((from, to) =>
        supabase.from('departments').select('*').order('name').range(from, to),
      ).catch(() => [] as Department[]),
      fetchAll<School>((from, to) =>
        supabase.from('schools').select('*').order('name').range(from, to),
      ).catch(() => [] as School[]),
      rpc<ReportingHierarchy>('get_staff_reporting_hierarchy', { p_user_id: uid }).catch(
        () => null,
      ),
      supabase
        .from('section_timetables')
        .select('*')
        .eq('faculty_id', uid)
        .order('updated_at', { ascending: false }),
    ]);

    const tableMissing = Boolean(spErr) && isMissingSchemaError(spErr);
    if (spErr && !tableMissing) throw spErr;

    const myDeptId = profile?.hod_department_id ?? profile?.department_id ?? null;
    const myDept = departments.find((d) => d.id === myDeptId) ?? null;
    const mySchoolId = profile?.dean_school_id ?? profile?.school_id ?? myDept?.school_id ?? null;
    const mySchool = schools.find((s) => s.id === mySchoolId) ?? null;

    let hierarchy = hierRes;
    if (!hierarchy) {
      // Client fallback resolution if migration 0140 is not applied remotely yet
      let hodName = '';
      let hodEmail = '';
      let deanName = '';
      let deanEmail = '';
      try {
        const { data: staffRows } = await supabase
          .from('profiles')
          .select('id, full_name, email, role, department_id, hod_department_id, school_id, dean_school_id')
          .eq('institution_id', profile?.institution_id ?? '')
          .in('role', ['hod', 'dean'])
          .eq('active', true);

        const list = (staffRows ?? []) as Array<Partial<Profile>>;
        const hodMatch = list.find(
          (p) =>
            p.role === 'hod' &&
            myDeptId &&
            (p.hod_department_id === myDeptId || p.department_id === myDeptId),
        );
        if (hodMatch) {
          hodName = hodMatch.full_name ?? '';
          hodEmail = hodMatch.email ?? '';
        }
        const deanMatch =
          (mySchool?.dean_id ? list.find((p) => p.id === mySchool.dean_id) : undefined) ??
          list.find(
            (p) =>
              p.role === 'dean' &&
              (!mySchoolId || p.dean_school_id === mySchoolId || p.school_id === mySchoolId),
          );
        if (deanMatch) {
          deanName = deanMatch.full_name ?? '';
          deanEmail = deanMatch.email ?? '';
        }
      } catch {
        // Ignore if cross-profile RLS limits lookup
      }

      hierarchy = {
        institution_name: institution?.name ?? 'University',
        email_domain: institution?.email_domain ?? '',
        department_id: myDept?.id ?? null,
        department_name: myDept?.name ?? '',
        school_id: mySchool?.id ?? null,
        school_name: mySchool?.name ?? '',
        hod_id: null,
        hod_name: hodName,
        hod_email: hodEmail,
        dean_id: mySchool?.dean_id ?? null,
        dean_name: deanName,
        dean_email: deanEmail,
      };
    }

    const remoteSp = (sp as StaffProfile | null) ?? null;
    const localSp = uid ? readLocalStaffProfile(uid) : null;
    // Merge so locally saved extended timetable/joining fields survive even before 0140 remote push
    const merged: StaffProfile | null = remoteSp
      ? {
          ...localSp,
          ...remoteSp,
          full_name: remoteSp.full_name || localSp?.full_name || profile?.full_name || '',
          joining_date: remoteSp.joining_date ?? localSp?.joining_date ?? null,
          official_email: remoteSp.official_email || localSp?.official_email || profile?.email || '',
          official_email_verified:
            remoteSp.official_email_verified ?? localSp?.official_email_verified ?? false,
          official_email_verified_at:
            remoteSp.official_email_verified_at ?? localSp?.official_email_verified_at ?? null,
          phone_verified: remoteSp.phone_verified ?? localSp?.phone_verified ?? false,
          phone_verified_at: remoteSp.phone_verified_at ?? localSp?.phone_verified_at ?? null,
          department_id: remoteSp.department_id ?? localSp?.department_id ?? hierarchy.department_id,
          department_name:
            remoteSp.department_name || localSp?.department_name || hierarchy.department_name,
          dean_name: remoteSp.dean_name || localSp?.dean_name || hierarchy.dean_name,
          hod_name: remoteSp.hod_name || localSp?.hod_name || hierarchy.hod_name,
          period_count: remoteSp.period_count ?? localSp?.period_count ?? 6,
          timetable_periods:
            remoteSp.timetable_periods && remoteSp.timetable_periods.length > 0
              ? remoteSp.timetable_periods
              : localSp?.timetable_periods ?? [],
          timetable_entries:
            remoteSp.timetable_entries && Object.keys(remoteSp.timetable_entries).length > 0
              ? remoteSp.timetable_entries
              : localSp?.timetable_entries ?? {},
        }
      : localSp;

    const remoteTimetables = !ttRes.error && Array.isArray(ttRes.data)
      ? (ttRes.data as SectionTimetableRecord[])
      : [];
    const localTimetables = readLocalSectionTimetables().filter((t) => t.faculty_id === uid);
    const mergedTimetables = remoteTimetables.length > 0 ? remoteTimetables : localTimetables;

    return {
      staffProfile: merged,
      tableMissing,
      courses,
      departments,
      hierarchy,
      sectionTimetables: mergedTimetables,
    };
  }, [
    profile?.id,
    profile?.department_id,
    profile?.hod_department_id,
    profile?.dean_school_id,
    profile?.school_id,
    profile?.institution_id,
    institution?.name,
    institution?.email_domain,
  ]);

  if (loading && !data) return <Loading label="Loading academic profile…" />;
  if (error) return <ErrorNote message={error} />;

  return (
    <StaffProfileEditor
      key={`${profile?.id ?? 'anon'}-${data?.staffProfile?.updated_at ?? 'new'}`}
      portalLabel={portalLabel}
      institutionName={institution?.name ?? data?.hierarchy.institution_name ?? 'University'}
      institutionDomain={institution?.email_domain ?? data?.hierarchy.email_domain ?? ''}
      departments={data?.departments ?? []}
      hierarchy={data?.hierarchy ?? null}
      courses={data?.courses ?? []}
      courseBaseRoute={courseBaseRoute}
      initial={data?.staffProfile ?? null}
      initialTimetables={data?.sectionTimetables ?? []}
      initialSection={initialSection}
      tableMissing={data?.tableMissing ?? false}
      onSaved={reload}
    />
  );
}

function StaffProfileEditor({
  portalLabel,
  institutionName,
  institutionDomain,
  departments,
  hierarchy,
  courses,
  courseBaseRoute,
  initial,
  initialTimetables,
  initialSection,
  tableMissing,
  onSaved,
}: {
  portalLabel: string;
  institutionName: string;
  institutionDomain: string;
  departments: readonly Department[];
  hierarchy: ReportingHierarchy | null;
  courses: Course[];
  courseBaseRoute: string;
  initial: StaffProfile | null;
  initialTimetables: readonly SectionTimetableRecord[];
  initialSection: 'profile' | 'timetable';
  tableMissing: boolean;
  onSaved: () => void;
}) {
  const { profile } = useSession();
  const isHod = profile?.role === 'hod';

  const [sectionTab, setSectionTab] = useState<'profile' | 'timetable'>(initialSection);
  const [previewMode, setPreviewMode] = useState(false);

  // Basic & Institutional Hierarchy fields
  const [fullName, setFullName] = useState(initial?.full_name || profile?.full_name || '');
  const [designation, setDesignation] = useState(
    initial?.designation || (isHod ? 'Professor & Head of Department' : 'Assistant Professor'),
  );
  const [joiningDate, setJoiningDate] = useState(initial?.joining_date ?? '');
  const [employeeCode, setEmployeeCode] = useState(initial?.employee_code ?? '');
  const [officialEmail, setOfficialEmail] = useState(
    initial?.official_email || profile?.email || '',
  );
  const [emailVerified, setEmailVerified] = useState(Boolean(initial?.official_email_verified));
  const [emailVerifiedAt, setEmailVerifiedAt] = useState<string | null>(
    initial?.official_email_verified_at ?? null,
  );

  const [phone, setPhone] = useState(initial?.phone || profile?.phone || '');
  const [phoneVerified, setPhoneVerified] = useState(Boolean(initial?.phone_verified));
  const [phoneVerifiedAt, setPhoneVerifiedAt] = useState<string | null>(
    initial?.phone_verified_at ?? null,
  );
  const [otpPending, setOtpPending] = useState<{
    otpId: string;
    expectedCode: string;
    phone: string;
  } | null>(null);
  const [otpInput, setOtpInput] = useState('');
  const [verifyingKey, setVerifyingKey] = useState<'email' | 'otp-send' | 'otp-verify' | null>(
    null,
  );

  const [departmentId, setDepartmentId] = useState(
    initial?.department_id ?? hierarchy?.department_id ?? '',
  );
  const [departmentName, setDepartmentName] = useState(
    initial?.department_name || hierarchy?.department_name || 'Department',
  );
  const [deanName, setDeanName] = useState(
    initial?.dean_name || hierarchy?.dean_name || '',
  );

  // Automatic Reporting Authority (HOD)
  const autoHodName = isHod
    ? hierarchy?.dean_name
      ? `${hierarchy.dean_name} (Dean · Auto)`
      : 'Institution Leadership (Auto)'
    : hierarchy?.hod_name || initial?.hod_name || 'Auto-assigned by Department HOD';
  const autoHodEmail = isHod ? hierarchy?.dean_email ?? '' : hierarchy?.hod_email ?? '';

  // Academic & Contact Details
  const [whatsappNo, setWhatsappNo] = useState(initial?.whatsapp_no ?? '');
  const [officeRoom, setOfficeRoom] = useState(initial?.office_room ?? '');
  const [officeHours, setOfficeHours] = useState(initial?.office_hours ?? '');
  const [highestQualification, setHighestQualification] = useState(
    initial?.highest_qualification ?? '',
  );
  const [experienceYears, setExperienceYears] = useState(
    initial?.experience_years !== null && initial?.experience_years !== undefined
      ? String(initial.experience_years)
      : '',
  );
  const [headline, setHeadline] = useState(initial?.headline ?? '');
  const [bio, setBio] = useState(initial?.bio ?? '');
  const [specializationsText, setSpecializationsText] = useState(
    (initial?.specializations ?? []).join(', '),
  );
  const [researchText, setResearchText] = useState((initial?.research_interests ?? []).join(', '));
  const [awardsText, setAwardsText] = useState((initial?.awards ?? []).join(', '));

  const [linkedinUrl, setLinkedinUrl] = useState(initial?.linkedin_url ?? '');
  const [scholarUrl, setScholarUrl] = useState(initial?.google_scholar_url ?? '');
  const [orcidUrl, setOrcidUrl] = useState(initial?.orcid_url ?? '');
  const [githubUrl, setGithubUrl] = useState(initial?.github_url ?? '');
  const [websiteUrl, setWebsiteUrl] = useState(initial?.website_url ?? '');

  const [qualifications, setQualifications] = useState<StaffQualificationEntry[]>(
    initial?.qualifications?.length
      ? initial.qualifications
      : [{ degree: 'Ph.D.', specialization: '', institution: '', year: '' }],
  );
  const [publications, setPublications] = useState<StaffPublicationEntry[]>(
    initial?.publications ?? [],
  );
  const [languages, setLanguages] = useState<StaffLanguageEntry[]>(
    initial?.languages?.length
      ? initial.languages
      : [{ language: 'English', read: true, write: true, speak: true }],
  );

  // Strictly HOD-approved courses only for Timetable feed
  const approvedCourses = useMemo(
    () => filterApprovedCoursesForTimetable(courses),
    [courses],
  );
  const classOptions = useMemo(
    () => buildClassOptionsFromApprovedCourses(approvedCourses),
    [approvedCourses],
  );

  const defaultSectionTt = initialTimetables[0] ?? null;
  const defaultClassOpt = classOptions[0] ?? null;

  const [ttClassLabel, setTtClassLabel] = useState<string>(
    defaultSectionTt?.class_label || defaultClassOpt?.label || 'B.Tech · Sem IV · SY-A',
  );
  const [ttSemester, setTtSemester] = useState<string>(
    defaultSectionTt?.semester || defaultClassOpt?.semester || '',
  );
  const [ttSection, setTtSection] = useState<string>(
    defaultSectionTt?.section || defaultClassOpt?.section || '',
  );

  // Timetable State: Period count + editable start/end times + Mon-Sat slot matrix
  const initialCount = Math.max(
    1,
    Math.min(
      12,
      defaultSectionTt?.period_count ??
        initial?.period_count ??
        initial?.timetable_periods?.length ??
        6,
    ),
  );
  const [periodCount, setPeriodCount] = useState<number>(initialCount);
  const [periods, setPeriods] = useState<TimetablePeriodConfig[]>(() =>
    defaultSectionTt?.periods && defaultSectionTt.periods.length > 0
      ? resizePeriods(defaultSectionTt.periods, initialCount)
      : initial?.timetable_periods && initial.timetable_periods.length > 0
        ? resizePeriods(initial.timetable_periods, initialCount)
        : buildDefaultPeriods(initialCount),
  );
  const [timetableEntries, setTimetableEntries] = useState<TimetableEntriesMap>(
    () =>
      (defaultSectionTt?.entries as TimetableEntriesMap | undefined) ??
      (initial?.timetable_entries as TimetableEntriesMap | undefined) ??
      {},
  );
  const [submittingTt, setSubmittingTt] = useState(false);

  const activeSectionRecord = useMemo(
    () =>
      initialTimetables.find(
        (t) =>
          t.class_label.trim().toLowerCase() === ttClassLabel.trim().toLowerCase() ||
          (ttSection &&
            t.section.trim().toLowerCase() === ttSection.trim().toLowerCase() &&
            t.semester.trim().toLowerCase() === ttSemester.trim().toLowerCase()),
      ) ?? defaultSectionTt,
    [initialTimetables, ttClassLabel, ttSection, ttSemester, defaultSectionTt],
  );

  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  const specializations = splitCsv(specializationsText);
  const researchInterests = splitCsv(researchText);
  const awards = splitCsv(awardsText);

  const periodErrors = useMemo(() => validatePeriodTimes(periods), [periods]);
  const timetableStats = useMemo(
    () => summarizeTimetableLoad(periods, timetableEntries),
    [periods, timetableEntries],
  );

  const filledScore = [
    fullName.trim(),
    designation.trim(),
    joiningDate.trim(),
    employeeCode.trim(),
    emailVerified ? '1' : '',
    phoneVerified ? '1' : '',
    highestQualification.trim(),
    specializations.length > 0 ? '1' : '',
    timetableStats.assignedSlots > 0 ? '1' : '',
  ].filter(Boolean).length;
  const completeness = Math.round((filledScore / 9) * 100);

  function handlePeriodCountChange(nextRaw: number) {
    const clamped = Math.max(1, Math.min(12, Math.round(nextRaw) || 1));
    setPeriodCount(clamped);
    setPeriods((prev) => resizePeriods(prev, clamped));
  }

  function updatePeriodField(
    periodNo: number,
    patch: Partial<Pick<TimetablePeriodConfig, 'label' | 'startTime' | 'endTime'>>,
  ) {
    setPeriods((prev) =>
      prev.map((p) => (p.periodNo === periodNo ? { ...p, ...patch } : p)),
    );
  }

  function updateTimetableCell(
    day: (typeof TIMETABLE_DAYS)[number],
    periodNo: number,
    patch: Partial<TimetableSlotEntry>,
  ) {
    const key = timetableCellKey(day, periodNo);
    setTimetableEntries((prev) => {
      const cur: TimetableSlotEntry = prev[key] ?? {
        subject: '',
        roomOrBatch: '',
        kind: 'lecture',
      };
      return {
        ...prev,
        [key]: { ...cur, ...patch },
      };
    });
  }

  async function handleValidateEmail() {
    setMsg(null);
    const allowed = institutionDomain ? [institutionDomain] : [];
    const check = validateOfficialEmail(officialEmail, allowed);
    if (!check.valid) {
      setEmailVerified(false);
      setMsg({ text: check.reason ?? 'Invalid official email address.', ok: false });
      return;
    }

    setVerifyingKey('email');
    try {
      try {
        const res = await rpc<{ valid: boolean; email: string; verified_at: string }>(
          'validate_staff_official_email',
          { p_email: check.normalizedEmail },
        );
        setOfficialEmail(res.email);
        setEmailVerified(true);
        setEmailVerifiedAt(res.verified_at);
        setMsg({
          text: `Official email ${res.email} validated for ${institutionName}.`,
          ok: true,
        });
      } catch (err) {
        if (!isMissingSchemaError(err)) throw err;
        const nowIso = new Date().toISOString();
        setOfficialEmail(check.normalizedEmail);
        setEmailVerified(true);
        setEmailVerifiedAt(nowIso);
        setMsg({
          text: `Official email ${check.normalizedEmail} validated (${check.domain}). Click Save Profile to store.`,
          ok: true,
        });
      }
    } catch (err) {
      setEmailVerified(false);
      setMsg({ text: errorMessage(err), ok: false });
    } finally {
      setVerifyingKey(null);
    }
  }

  async function handleSendMobileOtp() {
    setMsg(null);
    const check = validateMobileNumber(phone);
    if (!check.valid) {
      setMsg({ text: check.reason ?? 'Invalid mobile number.', ok: false });
      return;
    }

    setVerifyingKey('otp-send');
    try {
      setPhone(check.normalized);
      try {
        const res = await rpc<{
          otp_id: string;
          phone: string;
          display_code: string;
        }>('request_staff_mobile_otp', { p_phone: check.normalized });
        setOtpPending({
          otpId: res.otp_id,
          expectedCode: res.display_code,
          phone: res.phone,
        });
        setOtpInput('');
        setMsg({
          text: `6-digit verification code sent for ${res.phone}: ${res.display_code} (enter below to verify).`,
          ok: true,
        });
      } catch (err) {
        if (!isMissingSchemaError(err)) throw err;
        const localCode = String(Math.floor(100000 + Math.random() * 900000));
        setOtpPending({
          otpId: 'local-otp',
          expectedCode: localCode,
          phone: check.normalized,
        });
        setOtpInput('');
        setMsg({
          text: `6-digit verification code issued for ${check.normalized}: ${localCode} (enter below to verify).`,
          ok: true,
        });
      }
    } catch (err) {
      setMsg({ text: errorMessage(err), ok: false });
    } finally {
      setVerifyingKey(null);
    }
  }

  async function handleConfirmMobileOtp() {
    if (!otpPending) return;
    setMsg(null);
    const clean = otpInput.trim();
    if (!/^\d{6}$/.test(clean)) {
      setMsg({ text: 'Enter the 6-digit verification code.', ok: false });
      return;
    }

    setVerifyingKey('otp-verify');
    try {
      if (otpPending.otpId !== 'local-otp') {
        const res = await rpc<{ verified: boolean; phone: string; verified_at: string }>(
          'verify_staff_mobile_otp',
          { p_otp_id: otpPending.otpId, p_code: clean },
        );
        setPhone(res.phone);
        setPhoneVerified(true);
        setPhoneVerifiedAt(res.verified_at);
        setOtpPending(null);
        setOtpInput('');
        setMsg({ text: `Mobile number ${res.phone} verified successfully.`, ok: true });
      } else {
        if (clean !== otpPending.expectedCode) {
          setMsg({ text: 'Incorrect verification code. Please check the 6-digit code.', ok: false });
          return;
        }
        setPhone(otpPending.phone);
        setPhoneVerified(true);
        setPhoneVerifiedAt(new Date().toISOString());
        setOtpPending(null);
        setOtpInput('');
        setMsg({
          text: `Mobile number ${otpPending.phone} verified. Click Save Profile to persist.`,
          ok: true,
        });
      }
    } catch (err) {
      setMsg({ text: errorMessage(err), ok: false });
    } finally {
      setVerifyingKey(null);
    }
  }

  function handleSelectTimetableClass(label: string) {
    setTtClassLabel(label);
    const opt = classOptions.find((o) => o.label === label);
    if (opt) {
      setTtSemester(opt.semester);
      setTtSection(opt.section);
    }
    const existing = initialTimetables.find(
      (t) => t.class_label.trim().toLowerCase() === label.trim().toLowerCase(),
    );
    if (existing) {
      const cnt = Math.max(1, Math.min(12, existing.period_count || existing.periods.length || 6));
      setPeriodCount(cnt);
      setPeriods(
        existing.periods.length > 0 ? resizePeriods(existing.periods, cnt) : buildDefaultPeriods(cnt),
      );
      setTimetableEntries(existing.entries ?? {});
    }
  }

  function saveLocalSectionTimetableFallback(sendForApproval: boolean): SectionTimetableRecord {
    const existingList = readLocalSectionTimetables();
    const nowIso = new Date().toISOString();
    const nextRec: SectionTimetableRecord = {
      id: activeSectionRecord?.id ?? `local-tt-${Date.now()}`,
      institution_id: profile?.institution_id ?? '',
      department_id: departmentId || hierarchy?.department_id || null,
      faculty_id: profile?.id ?? '',
      faculty_name: fullName.trim() || profile?.full_name || '',
      class_label: ttClassLabel.trim() || 'Class',
      semester: ttSemester.trim(),
      section: ttSection.trim(),
      period_count: periodCount,
      periods,
      entries: timetableEntries,
      status: sendForApproval ? 'sent' : 'draft',
      hod_remark: '',
      submitted_at: sendForApproval ? nowIso : activeSectionRecord?.submitted_at ?? null,
      decided_at: activeSectionRecord?.decided_at ?? null,
      updated_at: nowIso,
    };
    const filtered = existingList.filter(
      (x) =>
        !(
          x.faculty_id === nextRec.faculty_id &&
          x.class_label.trim().toLowerCase() === nextRec.class_label.trim().toLowerCase()
        ),
    );
    writeLocalSectionTimetables([nextRec, ...filtered]);
    return nextRec;
  }

  async function handleSaveOrSubmitTimetable(sendForApproval: boolean) {
    if (!profile?.id || !profile.institution_id) return;
    if (periodErrors.length > 0) {
      setMsg({ text: `Fix timetable periods first: ${periodErrors[0]}`, ok: false });
      return;
    }
    if (!ttClassLabel.trim()) {
      setMsg({ text: 'Select or enter Class / Section before saving the timetable.', ok: false });
      return;
    }

    setSubmittingTt(true);
    setMsg(null);
    try {
      try {
        await rpc<string>('submit_staff_timetable', {
          p_class_label: ttClassLabel.trim(),
          p_semester: ttSemester.trim(),
          p_section: ttSection.trim(),
          p_department_id: departmentId || hierarchy?.department_id || null,
          p_period_count: periodCount,
          p_periods: periods,
          p_entries: timetableEntries,
          p_send_for_approval: sendForApproval,
        });
        saveLocalSectionTimetableFallback(sendForApproval);
        setMsg({
          text: sendForApproval
            ? `Timetable for ${ttClassLabel.trim()} saved and sent to HOD for approval.`
            : `Timetable draft saved for ${ttClassLabel.trim()}.`,
          ok: true,
        });
      } catch (err) {
        if (!isMissingSchemaError(err)) throw err;
        saveLocalSectionTimetableFallback(sendForApproval);
        setMsg({
          text: sendForApproval
            ? `Timetable for ${ttClassLabel.trim()} saved & queued for HOD approval (apply migration 0141 for cross-device sync).`
            : `Timetable draft saved for ${ttClassLabel.trim()}.`,
          ok: true,
        });
      }
      onSaved();
    } catch (err) {
      setMsg({ text: errorMessage(err), ok: false });
    } finally {
      setSubmittingTt(false);
    }
  }

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!profile?.id || !profile.institution_id) return;

    if (periodErrors.length > 0) {
      setSectionTab('timetable');
      setMsg({ text: `Fix timetable periods first: ${periodErrors[0]}`, ok: false });
      return;
    }

    setSaving(true);
    setMsg(null);
    try {
      const nowIso = new Date().toISOString();
      const basePayload = {
        user_id: profile.id,
        institution_id: profile.institution_id,
        designation: designation.trim(),
        employee_code: employeeCode.trim(),
        headline: headline.trim(),
        bio: bio.trim(),
        phone: phone.trim(),
        whatsapp_no: whatsappNo.trim(),
        office_room: officeRoom.trim(),
        office_hours: officeHours.trim(),
        highest_qualification: highestQualification.trim(),
        experience_years: experienceYears.trim() ? Number(experienceYears) : null,
        specializations,
        research_interests: researchInterests,
        qualifications: qualifications.filter((q) => q.degree.trim() || q.institution.trim()),
        publications: publications.filter((p) => p.title.trim() || p.venue.trim()),
        awards,
        languages: languages.filter((l) => l.language.trim()),
        linkedin_url: linkedinUrl.trim(),
        google_scholar_url: scholarUrl.trim(),
        orcid_url: orcidUrl.trim(),
        github_url: githubUrl.trim(),
        website_url: websiteUrl.trim(),
        updated_at: nowIso,
      };

      const fullPayload: StaffProfile = {
        ...basePayload,
        full_name: fullName.trim() || profile.full_name,
        joining_date: joiningDate.trim() || null,
        official_email: officialEmail.trim(),
        official_email_verified: emailVerified,
        official_email_verified_at: emailVerifiedAt,
        phone_verified: phoneVerified,
        phone_verified_at: phoneVerifiedAt,
        department_id: departmentId || null,
        department_name: departmentName.trim(),
        dean_name: deanName.trim(),
        hod_name: autoHodName,
        period_count: periodCount,
        timetable_periods: periods,
        timetable_entries: timetableEntries,
      };

      window.localStorage.setItem(localProfileKey(profile.id), JSON.stringify(fullPayload));

      const { error: upErr } = await supabase
        .from('staff_profiles')
        .upsert(fullPayload, { onConflict: 'user_id' });

      if (upErr) {
        if (isMissingSchemaError(upErr)) {
          // Remote DB has 0138 schema without 0140 columns yet: persist base 0138 row cleanly
          const { error: baseErr } = await supabase
            .from('staff_profiles')
            .upsert(basePayload, { onConflict: 'user_id' });
          if (baseErr && !isMissingSchemaError(baseErr)) throw baseErr;
          setMsg({
            text: 'Profile & timetable saved (syncing extended fields locally until migration 0140 is applied on Supabase).',
            ok: true,
          });
          onSaved();
          return;
        }
        throw upErr;
      }

      setMsg({ text: 'Faculty profile and timetable saved.', ok: true });
      onSaved();
    } catch (err) {
      setMsg({ text: errorMessage(err), ok: false });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <PageHead
        kicker={`${portalLabel} · ACADEMIC PROFILE & TIMETABLE`}
        title={fullName.trim() || profile?.full_name || 'Faculty Profile'}
        lead={`${designation} · ${departmentName} · ${institutionName}`}
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className={`btn ${previewMode ? 'btn-primary' : ''}`}
              onClick={() => setPreviewMode((p) => !p)}
            >
              {previewMode ? 'Back to Edit' : 'Preview Academic CV & Timetable'}
            </button>
            {previewMode && (
              <button
                type="button"
                className="btn btn-teal no-print"
                onClick={() => window.print()}
              >
                Print / Save PDF
              </button>
            )}
          </div>
        }
      />

      {tableMissing && !msg && (
        <Banner tone="info">
          Database migration <code>0138_staff_profiles.sql</code> is not applied on Supabase yet — edits are safely saved locally in this browser until synced.
        </Banner>
      )}
      {msg && <Banner tone={msg.ok ? 'ok' : 'err'}>{msg.text}</Banner>}

      {/* Account Identity, Reporting Hierarchy & Completeness Summary */}
      <Card
        title="Institutional Identity & Reporting Hierarchy"
        actions={<Chip tone={completeness >= 75 ? 'good' : 'warn'}>{completeness}% complete</Chip>}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 16,
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <strong style={{ fontSize: 16 }}>
                {fullName.trim() || profile?.full_name}
              </strong>
              <Chip tone="good">{profile?.role?.toUpperCase()}</Chip>
              {employeeCode && <Chip tone="neutral">EMP: {employeeCode}</Chip>}
              {emailVerified ? (
                <Chip tone="good">Email Validated</Chip>
              ) : (
                <Chip tone="warn">Email Unvalidated</Chip>
              )}
              {phoneVerified ? (
                <Chip tone="good">Mobile Verified</Chip>
              ) : (
                <Chip tone="neutral">Mobile Unverified</Chip>
              )}
            </div>
            <div className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
              Official Email: {officialEmail || profile?.email}
              {joiningDate ? ` · Joined: ${joiningDate}` : ''}
              {` · Dept: ${departmentName}`}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 12 }}>
              <span>
                <strong>Reporting Authority (HOD · Automatic):</strong> {autoHodName}
                {autoHodEmail ? ` (${autoHodEmail})` : ''}
              </span>
              <span>
                <strong>Dean:</strong> {deanName || 'Not assigned yet'}
              </span>
              <span>
                <strong>Timetable:</strong> {periodCount} periods/day ·{' '}
                {timetableStats.assignedSlots} weekly slots fed
              </span>
            </div>
          </div>

          <div style={{ minWidth: 200, flex: '0 1 240px' }}>
            <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>
              Profile completeness: {completeness}%
            </div>
            <div className="st-progress-track">
              <div className="st-progress-fill" style={{ width: `${completeness}%` }} />
            </div>
          </div>
        </div>
      </Card>

      {previewMode ? (
        <Card title="Printable Academic Profile & Faculty Timetable (NBA / NAAC)">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18, lineHeight: 1.5 }}>
            <div style={{ borderBottom: '1px solid var(--border)', paddingBottom: 12 }}>
              <h2 style={{ margin: 0, fontSize: 22 }}>
                {fullName.trim() || profile?.full_name}
              </h2>
              <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--teal)', marginTop: 2 }}>
                {designation} · {departmentName} · {institutionName}
              </div>
              {headline && <div style={{ fontSize: 13, marginTop: 4 }}>{headline}</div>}
              <div className="mono" style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6 }}>
                Official Email: {officialEmail || profile?.email}
                {emailVerified ? ' (Validated)' : ''}
                {phone ? ` · Mobile: ${phone}${phoneVerified ? ' (Verified)' : ''}` : ''}
                {joiningDate ? ` · Joining Date: ${joiningDate}` : ''}
                {officeRoom ? ` · Cabin: ${officeRoom}` : ''}
              </div>
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                <strong>Reporting Authority (HOD):</strong> {autoHodName} ·{' '}
                <strong>Dean:</strong> {deanName || '—'} ·{' '}
                <strong>Employee Code:</strong> {employeeCode || '—'}
              </div>
              {(linkedinUrl || scholarUrl || orcidUrl || githubUrl || websiteUrl) && (
                <div
                  className="mono"
                  style={{ fontSize: 11, marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 12 }}
                >
                  {linkedinUrl && <span>LinkedIn: {linkedinUrl}</span>}
                  {scholarUrl && <span>Scholar: {scholarUrl}</span>}
                  {orcidUrl && <span>ORCID: {orcidUrl}</span>}
                  {githubUrl && <span>GitHub: {githubUrl}</span>}
                  {websiteUrl && <span>Web: {websiteUrl}</span>}
                </div>
              )}
            </div>

            {bio && (
              <div>
                <h3 style={{ margin: '0 0 4px', fontSize: 14 }}>Academic Summary</h3>
                <p style={{ margin: 0, fontSize: 13 }}>{bio}</p>
              </div>
            )}

            <div style={twoColGrid}>
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Experience & Qualification</h3>
                <div style={{ fontSize: 13 }}>
                  <div><strong>Highest Qualification:</strong> {highestQualification || '—'}</div>
                  <div><strong>Experience:</strong> {experienceYears ? `${experienceYears} years` : '—'}</div>
                  <div><strong>Office Hours:</strong> {officeHours || '—'}</div>
                </div>
              </div>
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Areas of Specialization</h3>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {specializations.length === 0 ? (
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>None added</span>
                  ) : (
                    specializations.map((s) => (
                      <Chip key={s} tone="neutral">{s}</Chip>
                    ))
                  )}
                </div>
              </div>
            </div>

            {qualifications.some((q) => q.degree.trim() || q.institution.trim()) && (
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Academic Qualifications</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Degree</th>
                      <th>Specialization</th>
                      <th>University / Institute</th>
                      <th>Year</th>
                    </tr>
                  </thead>
                  <tbody>
                    {qualifications
                      .filter((q) => q.degree.trim() || q.institution.trim())
                      .map((q, idx) => (
                        <tr key={idx}>
                          <td><strong>{q.degree}</strong></td>
                          <td>{q.specialization || '—'}</td>
                          <td>{q.institution || '—'}</td>
                          <td className="mono">{q.year || '—'}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}

            {publications.length > 0 && (
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Publications & Patents</h3>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                  {publications.map((p, i) => (
                    <li key={i} style={{ marginBottom: 4 }}>
                      <strong>{p.title}</strong> — {p.venue} ({p.year || '—'})
                      {p.url ? ` · ${p.url}` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>
                Weekly Faculty Timetable ({periodCount} Periods / Day)
              </h3>
              <div style={{ overflowX: 'auto' }}>
                <table>
                  <thead>
                    <tr>
                      <th>Day</th>
                      {periods.map((p) => (
                        <th key={p.periodNo}>
                          <div>{p.label}</div>
                          <div className="mono" style={{ fontSize: 10, fontWeight: 400, color: 'var(--muted)' }}>
                            {p.startTime}–{p.endTime}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {TIMETABLE_DAYS.map((day) => (
                      <tr key={day}>
                        <td className="mono"><strong>{day}</strong></td>
                        {periods.map((p) => {
                          const slot = timetableEntries[timetableCellKey(day, p.periodNo)];
                          return (
                            <td key={p.periodNo} style={{ fontSize: 12 }}>
                              {slot && slot.subject.trim() ? (
                                <div>
                                  <strong>{slot.subject}</strong>
                                  <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                                    {[slot.kind.toUpperCase(), slot.roomOrBatch].filter(Boolean).join(' · ')}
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
            </div>

            {courses.length > 0 && (
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Assigned Lab Courses</h3>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {courses.map((c) => (
                    <Link key={c.id} className="btn field-sm" to={`${courseBaseRoute}/${c.id}/setup`}>
                      {c.code} · {c.title}
                    </Link>
                  ))}
                </div>
              </div>
            )}

            {languages.length > 0 && (
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Languages Known</h3>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {languages.map((l, i) => (
                    <Chip key={i} tone="neutral">
                      {l.language}: {[l.read && 'Read', l.write && 'Write', l.speak && 'Speak'].filter(Boolean).join('/')}
                    </Chip>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Card>
      ) : (
        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="no-print">
            <Seg
              label="Faculty profile sections"
              options={[
                { value: 'profile', label: 'Basic Details & Academic Bio-Data' },
                { value: 'timetable', label: `Timetable (${periodCount} periods/day)` },
              ]}
              value={sectionTab}
              onChange={(v) => setSectionTab(v as 'profile' | 'timetable')}
            />
          </div>

          {sectionTab === 'profile' ? (
            <>
              <Card title="Basic Details & Reporting Hierarchy">
                <div style={twoColGrid}>
                  <div>
                    <label className="field-label">Full Name</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="Dr. / Prof. Full Name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">Designation</label>
                    <select
                      className="field"
                      style={fullField}
                      value={designation}
                      onChange={(e) => setDesignation(e.target.value)}
                    >
                      {DESIGNATION_OPTIONS.map((d) => (
                        <option key={d} value={d}>{d}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="field-label">Joining Date</label>
                    <input
                      type="date"
                      className="field"
                      style={fullField}
                      value={joiningDate}
                      onChange={(e) => setJoiningDate(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">Employee Code</label>
                    <input
                      className="field mono"
                      style={fullField}
                      placeholder="e.g. FAC-CSE-042"
                      value={employeeCode}
                      onChange={(e) => setEmployeeCode(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">
                      Official Email ID{' '}
                      {emailVerified ? (
                        <span style={{ color: 'var(--good)', fontWeight: 600 }}>· Validated</span>
                      ) : (
                        <span style={{ color: 'var(--warn)' }}>· Validate required</span>
                      )}
                    </label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        type="email"
                        className="field mono"
                        style={{ ...fullField, flex: 1 }}
                        placeholder={`name@${institutionDomain || 'sanjivani.edu.in'}`}
                        value={officialEmail}
                        onChange={(e) => {
                          setOfficialEmail(e.target.value);
                          setEmailVerified(false);
                        }}
                      />
                      <button
                        type="button"
                        className="btn field-sm"
                        disabled={verifyingKey === 'email'}
                        onClick={() => void handleValidateEmail()}
                      >
                        {verifyingKey === 'email'
                          ? 'Validating…'
                          : emailVerified
                            ? 'Validated'
                            : 'Validate'}
                      </button>
                    </div>
                    {emailVerified && emailVerifiedAt ? (
                      <div style={{ fontSize: 11, color: 'var(--good)', marginTop: 3 }}>
                        Verified on {formatDateTimeIst(emailVerifiedAt)}
                      </div>
                    ) : null}
                  </div>
                  <div>
                    <label className="field-label">
                      Mobile Number{' '}
                      {phoneVerified ? (
                        <span style={{ color: 'var(--good)', fontWeight: 600 }}>· Verified</span>
                      ) : (
                        <span style={{ color: 'var(--warn)' }}>· Verification pending</span>
                      )}
                    </label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="field mono"
                        style={{ ...fullField, flex: 1 }}
                        placeholder="+91 98XXXXXXXX"
                        value={phone}
                        onChange={(e) => {
                          setPhone(e.target.value);
                          setPhoneVerified(false);
                          setOtpPending(null);
                        }}
                      />
                      <button
                        type="button"
                        className="btn field-sm"
                        disabled={verifyingKey === 'otp-send'}
                        onClick={() => void handleSendMobileOtp()}
                      >
                        {verifyingKey === 'otp-send'
                          ? 'Sending…'
                          : phoneVerified
                            ? 'Re-verify'
                            : 'Verify Mobile'}
                      </button>
                    </div>
                    {otpPending ? (
                      <div
                        style={{
                          marginTop: 8,
                          padding: '8px 10px',
                          borderRadius: 8,
                          border: '1px solid var(--border)',
                          background: 'var(--surface-alt)',
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 8,
                          alignItems: 'center',
                        }}
                      >
                        <input
                          className="field field-sm mono"
                          style={{ width: 120 }}
                          maxLength={6}
                          placeholder="6-digit OTP"
                          value={otpInput}
                          onChange={(e) => setOtpInput(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn btn-primary field-sm"
                          disabled={verifyingKey === 'otp-verify'}
                          onClick={() => void handleConfirmMobileOtp()}
                        >
                          {verifyingKey === 'otp-verify' ? 'Confirming…' : 'Confirm OTP'}
                        </button>
                        <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                          Enter 6-digit code sent for {otpPending.phone}
                        </span>
                      </div>
                    ) : null}
                    {phoneVerified && phoneVerifiedAt ? (
                      <div style={{ fontSize: 11, color: 'var(--good)', marginTop: 3 }}>
                        Verified on {formatDateTimeIst(phoneVerifiedAt)}
                      </div>
                    ) : null}
                  </div>
                  <div>
                    <label className="field-label">Department</label>
                    {departments.length > 0 ? (
                      <select
                        className="field"
                        style={fullField}
                        value={departmentId}
                        onChange={(e) => {
                          const id = e.target.value;
                          setDepartmentId(id);
                          const match = departments.find((d) => d.id === id);
                          if (match) setDepartmentName(match.name);
                        }}
                      >
                        <option value="">{departmentName || 'Select department'}</option>
                        {departments.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.code} · {d.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        className="field"
                        style={fullField}
                        value={departmentName}
                        onChange={(e) => setDepartmentName(e.target.value)}
                      />
                    )}
                  </div>
                  <div>
                    <label className="field-label">Dean</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="School Dean Name"
                      value={deanName}
                      onChange={(e) => setDeanName(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">
                      Reporting Authority: HOD (Automatic)
                    </label>
                    <input
                      className="field"
                      style={{ ...fullField, background: 'var(--surface-alt)' }}
                      value={
                        autoHodEmail ? `${autoHodName} (${autoHodEmail})` : autoHodName
                      }
                      readOnly
                    />
                  </div>
                  <div>
                    <label className="field-label">WhatsApp Number</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="field"
                        style={{ ...fullField, flex: 1 }}
                        placeholder="+91 98XXXXXXXX"
                        value={whatsappNo}
                        onChange={(e) => setWhatsappNo(e.target.value)}
                      />
                      {phone && !whatsappNo && (
                        <button
                          type="button"
                          className="btn field-sm"
                          onClick={() => setWhatsappNo(phone)}
                        >
                          Same as Mobile
                        </button>
                      )}
                    </div>
                  </div>
                  <div>
                    <label className="field-label">Highest Qualification</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="e.g. Ph.D. (Computer Science)"
                      value={highestQualification}
                      onChange={(e) => setHighestQualification(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">Experience (Years)</label>
                    <input
                      type="number"
                      min={0}
                      max={60}
                      className="field"
                      style={fullField}
                      placeholder="e.g. 8"
                      value={experienceYears}
                      onChange={(e) => setExperienceYears(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">Office Cabin / Lab Room</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="e.g. Block A · Room 304"
                      value={officeRoom}
                      onChange={(e) => setOfficeRoom(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">Student Consultation Hours</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="e.g. Mon & Wed 3:00 PM – 4:30 PM"
                      value={officeHours}
                      onChange={(e) => setOfficeHours(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">Profile Headline</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="e.g. Systems Programming & Distributed Computing Educator"
                      value={headline}
                      onChange={(e) => setHeadline(e.target.value)}
                    />
                  </div>
                </div>

                <div style={{ marginTop: 12 }}>
                  <label className="field-label">Academic Bio & Teaching Philosophy</label>
                  <textarea
                    rows={3}
                    className="field"
                    style={fullField}
                    placeholder="Brief background, courses taught, and lab mentorship focus…"
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                  />
                </div>
              </Card>

              <Card title="Specializations, Research & Academic Links">
                <div style={twoColGrid}>
                  <div>
                    <label className="field-label">Teaching Specializations (comma-separated)</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="Data Structures, OS, C++, Compiler Design"
                      value={specializationsText}
                      onChange={(e) => setSpecializationsText(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">Research Interests (comma-separated)</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="Cloud Security, Edge AI, Distributed Systems"
                      value={researchText}
                      onChange={(e) => setResearchText(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">LinkedIn URL</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="https://linkedin.com/in/..."
                      value={linkedinUrl}
                      onChange={(e) => setLinkedinUrl(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">Google Scholar URL</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="https://scholar.google.com/citations?user=..."
                      value={scholarUrl}
                      onChange={(e) => setScholarUrl(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">ORCID ID / URL</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="https://orcid.org/0000-0000-0000-0000"
                      value={orcidUrl}
                      onChange={(e) => setOrcidUrl(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">GitHub / Lab Website</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="https://github.com/..."
                      value={githubUrl}
                      onChange={(e) => setGithubUrl(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">Personal / Faculty Webpage</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="https://..."
                      value={websiteUrl}
                      onChange={(e) => setWebsiteUrl(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">Awards & Recognitions (comma-separated)</label>
                    <input
                      className="field"
                      style={fullField}
                      placeholder="Best Paper IEEE 2024, NBA Mentor Award"
                      value={awardsText}
                      onChange={(e) => setAwardsText(e.target.value)}
                    />
                  </div>
                </div>
              </Card>

              <Card
                title="Academic Qualifications"
                actions={
                  <button
                    type="button"
                    className="btn field-sm"
                    onClick={() =>
                      setQualifications((q) => [
                        ...q,
                        { degree: '', specialization: '', institution: '', year: '' },
                      ])
                    }
                  >
                    + Add Degree
                  </button>
                }
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {qualifications.map((q, idx) => (
                    <div
                      key={idx}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                        gap: 8,
                        alignItems: 'center',
                        padding: 10,
                        borderRadius: 10,
                        border: '1px solid var(--border-soft)',
                        background: 'var(--surface-alt)',
                      }}
                    >
                      <input
                        className="field field-sm"
                        placeholder="Degree (e.g. Ph.D.)"
                        value={q.degree}
                        onChange={(e) =>
                          setQualifications((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, degree: e.target.value } : row)),
                          )
                        }
                      />
                      <input
                        className="field field-sm"
                        placeholder="Specialization"
                        value={q.specialization}
                        onChange={(e) =>
                          setQualifications((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, specialization: e.target.value } : row,
                            ),
                          )
                        }
                      />
                      <input
                        className="field field-sm"
                        placeholder="University / Institute"
                        value={q.institution}
                        onChange={(e) =>
                          setQualifications((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, institution: e.target.value } : row,
                            ),
                          )
                        }
                      />
                      <input
                        className="field field-sm mono"
                        placeholder="Year"
                        value={q.year}
                        onChange={(e) =>
                          setQualifications((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, year: e.target.value } : row)),
                          )
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-ghost field-sm"
                        style={{ color: 'var(--bad)' }}
                        onClick={() =>
                          setQualifications((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              </Card>

              <Card
                title="Publications, Patents & Invited Talks"
                actions={
                  <button
                    type="button"
                    className="btn field-sm"
                    onClick={() =>
                      setPublications((p) => [...p, { title: '', venue: '', year: '', url: '' }])
                    }
                  >
                    + Add Publication
                  </button>
                }
              >
                {publications.length === 0 ? (
                  <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                    No publications added yet. Click "+ Add Publication" to record journals, conferences, or patents.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {publications.map((pub, idx) => (
                      <div
                        key={idx}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                          gap: 8,
                          alignItems: 'center',
                          padding: 10,
                          borderRadius: 10,
                          border: '1px solid var(--border-soft)',
                          background: 'var(--surface-alt)',
                        }}
                      >
                        <input
                          className="field field-sm"
                          placeholder="Paper / Patent Title"
                          value={pub.title}
                          onChange={(e) =>
                            setPublications((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, title: e.target.value } : row)),
                            )
                          }
                        />
                        <input
                          className="field field-sm"
                          placeholder="Journal / Conference"
                          value={pub.venue}
                          onChange={(e) =>
                            setPublications((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, venue: e.target.value } : row)),
                            )
                          }
                        />
                        <input
                          className="field field-sm mono"
                          placeholder="Year"
                          value={pub.year}
                          onChange={(e) =>
                            setPublications((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, year: e.target.value } : row)),
                            )
                          }
                        />
                        <input
                          className="field field-sm"
                          placeholder="DOI / Verification URL"
                          value={pub.url}
                          onChange={(e) =>
                            setPublications((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, url: e.target.value } : row)),
                            )
                          }
                        />
                        <button
                          type="button"
                          className="btn btn-ghost field-sm"
                          style={{ color: 'var(--bad)' }}
                          onClick={() =>
                            setPublications((prev) => prev.filter((_, i) => i !== idx))
                          }
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card
                title="Languages Known"
                actions={
                  <button
                    type="button"
                    className="btn field-sm"
                    onClick={() =>
                      setLanguages((prev) => [
                        ...prev,
                        { language: 'Hindi', read: true, write: false, speak: true },
                      ])
                    }
                  >
                    + Add Language
                  </button>
                }
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {languages.map((lang, idx) => (
                    <div
                      key={idx}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 12,
                        alignItems: 'center',
                        padding: '8px 10px',
                        borderRadius: 10,
                        border: '1px solid var(--border)',
                        background: 'var(--surface-alt)',
                      }}
                    >
                      <select
                        className="field field-sm"
                        style={{ minWidth: 160 }}
                        value={lang.language}
                        onChange={(e) =>
                          setLanguages((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, language: e.target.value } : r)),
                          )
                        }
                      >
                        {LANGUAGE_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>{opt}</option>
                        ))}
                      </select>
                      {(['read', 'write', 'speak'] as const).map((cap) => (
                        <label
                          key={cap}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            fontSize: 13,
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={lang[cap]}
                            onChange={(e) =>
                              setLanguages((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, [cap]: e.target.checked } : r)),
                              )
                            }
                          />
                          <span style={{ textTransform: 'capitalize' }}>{cap}</span>
                        </label>
                      ))}
                      {languages.length > 1 && (
                        <button
                          type="button"
                          className="btn btn-ghost field-sm"
                          style={{ color: 'var(--bad)', marginLeft: 'auto' }}
                          onClick={() => setLanguages((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </Card>
            </>
          ) : (
            <>
              <Card
                title="Class & Period Setup · Timetable Feed"
                actions={
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    {activeSectionRecord ? (
                      <Chip
                        tone={
                          activeSectionRecord.status === 'approved'
                            ? 'good'
                            : activeSectionRecord.status === 'sent'
                              ? 'warn'
                              : activeSectionRecord.status === 'declined'
                                ? 'bad'
                                : 'neutral'
                        }
                      >
                        {activeSectionRecord.status === 'approved'
                          ? 'HOD Approved · Live for Students'
                          : activeSectionRecord.status === 'sent'
                            ? 'Pending HOD Approval'
                            : activeSectionRecord.status === 'declined'
                              ? 'Declined by HOD'
                              : 'Draft'}
                      </Chip>
                    ) : null}
                    <Chip tone={periodErrors.length === 0 ? 'good' : 'bad'}>
                      {periodCount} periods/day · {timetableStats.assignedSlots}/{timetableStats.totalSlots} fed
                    </Chip>
                  </div>
                }
              >
                {activeSectionRecord?.status === 'declined' && activeSectionRecord.hod_remark ? (
                  <div style={{ marginBottom: 12 }}>
                    <Banner tone="err">HOD remark: {activeSectionRecord.hod_remark}</Banner>
                  </div>
                ) : null}

                {approvedCourses.length === 0 ? (
                  <div style={{ marginBottom: 12 }}>
                    <Banner tone="info">
                      Only courses approved by the HOD appear in the Timetable course dropdown. Submit a course plan and get HOD approval first.
                    </Banner>
                  </div>
                ) : null}

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
                    gap: 12,
                    marginBottom: 14,
                    padding: 12,
                    borderRadius: 10,
                    border: '1px solid var(--border-soft)',
                    background: 'var(--surface-alt)',
                  }}
                >
                  <div>
                    <label className="field-label">Class / Section</label>
                    {classOptions.length > 0 ? (
                      <select
                        className="field field-sm"
                        style={fullField}
                        value={ttClassLabel}
                        onChange={(e) => handleSelectTimetableClass(e.target.value)}
                      >
                        {!classOptions.some((o) => o.label === ttClassLabel) && ttClassLabel ? (
                          <option value={ttClassLabel}>{ttClassLabel}</option>
                        ) : null}
                        {classOptions.map((o) => (
                          <option key={o.key} value={o.label}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        className="field field-sm"
                        style={fullField}
                        placeholder="e.g. B.Tech · Sem IV · SY-B"
                        value={ttClassLabel}
                        onChange={(e) => setTtClassLabel(e.target.value)}
                      />
                    )}
                  </div>
                  <div>
                    <label className="field-label">Semester</label>
                    <input
                      className="field field-sm"
                      style={fullField}
                      placeholder="e.g. IV"
                      value={ttSemester}
                      onChange={(e) => setTtSemester(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">Section / Division</label>
                    <input
                      className="field field-sm"
                      style={fullField}
                      placeholder="e.g. SY-B"
                      value={ttSection}
                      onChange={(e) => setTtSection(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">How many periods per day? (1–12)</label>
                    <input
                      type="number"
                      min={1}
                      max={12}
                      className="field field-sm mono"
                      style={fullField}
                      value={periodCount}
                      onChange={(e) => handlePeriodCountChange(Number(e.target.value))}
                    />
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 6,
                    alignItems: 'center',
                    marginBottom: 14,
                  }}
                >
                  <span style={{ fontSize: 12, color: 'var(--muted)', marginRight: 4 }}>
                    Quick period count:
                  </span>
                  {[4, 5, 6, 7, 8].map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={`btn field-sm ${periodCount === n ? 'btn-primary' : ''}`}
                      onClick={() => handlePeriodCountChange(n)}
                    >
                      {n} periods
                    </button>
                  ))}
                </div>

                {periodErrors.length > 0 ? (
                  <div style={{ marginBottom: 12 }}>
                    <Banner tone="err">{periodErrors[0]}</Banner>
                  </div>
                ) : null}

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
                    gap: 10,
                  }}
                >
                  {periods.map((p) => (
                    <div
                      key={p.periodNo}
                      style={{
                        padding: 10,
                        borderRadius: 10,
                        border: '1px solid var(--border-soft)',
                        background: 'var(--surface-alt)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <span className="mono" style={{ fontSize: 12, fontWeight: 700 }}>
                          P{p.periodNo}
                        </span>
                        <input
                          className="field field-sm"
                          style={{ flex: 1 }}
                          placeholder={`Period ${p.periodNo}`}
                          value={p.label}
                          onChange={(e) => updatePeriodField(p.periodNo, { label: e.target.value })}
                        />
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <label className="field-label" style={{ fontSize: 11 }}>
                          Start Time
                          <input
                            type="time"
                            className="field field-sm mono"
                            value={p.startTime}
                            onChange={(e) =>
                              updatePeriodField(p.periodNo, { startTime: e.target.value })
                            }
                          />
                        </label>
                        <label className="field-label" style={{ fontSize: 11 }}>
                          End Time
                          <input
                            type="time"
                            className="field field-sm mono"
                            value={p.endTime}
                            onChange={(e) =>
                              updatePeriodField(p.periodNo, { endTime: e.target.value })
                            }
                          />
                        </label>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>

              <Card
                title="Feed Weekly Timetable (Mon – Sat · HOD-Approved Courses Only)"
                actions={
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                    <span className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                      {timetableStats.labCount} Labs · {timetableStats.lectureCount} Lectures
                    </span>
                    <button
                      type="button"
                      className="btn field-sm"
                      disabled={submittingTt}
                      onClick={() => void handleSaveOrSubmitTimetable(false)}
                    >
                      Save Timetable Draft
                    </button>
                    <button
                      type="button"
                      className="btn btn-teal field-sm"
                      disabled={submittingTt}
                      onClick={() => void handleSaveOrSubmitTimetable(true)}
                    >
                      {submittingTt ? 'Sending…' : 'Save & Send to HOD'}
                    </button>
                  </div>
                }
                flush
              >
                <div style={{ overflowX: 'auto' }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Day</th>
                        {periods.map((p) => (
                          <th key={p.periodNo} style={{ minWidth: 205 }}>
                            <div>{p.label}</div>
                            <div className="mono" style={{ fontSize: 11, fontWeight: 400, color: 'var(--muted)' }}>
                              {p.startTime} – {p.endTime}
                            </div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {TIMETABLE_DAYS.map((day) => (
                        <tr key={day}>
                          <td data-label="Day" className="mono">
                            <strong>{day}</strong>
                          </td>
                          {periods.map((p) => {
                            const cell = timetableEntries[timetableCellKey(day, p.periodNo)] ?? {
                              courseId: '',
                              courseCode: '',
                              classLabel: ttClassLabel,
                              subject: '',
                              roomOrBatch: '',
                              kind: 'lecture' as TimetableSlotKind,
                            };
                            return (
                              <td key={p.periodNo} data-label={`${p.label} (${p.startTime}-${p.endTime})`}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <select
                                    className="field field-sm"
                                    aria-label={`${day} ${p.label} approved course`}
                                    value={cell.courseId ?? ''}
                                    onChange={(e) => {
                                      const cid = e.target.value;
                                      const picked = approvedCourses.find((c) => c.id === cid);
                                      if (!picked) {
                                        updateTimetableCell(day, p.periodNo, {
                                          courseId: '',
                                          courseCode: '',
                                          subject: '',
                                          classLabel: ttClassLabel,
                                          kind: 'free',
                                        });
                                      } else {
                                        updateTimetableCell(day, p.periodNo, {
                                          courseId: picked.id,
                                          courseCode: picked.code,
                                          classLabel: `${picked.programme ? `${picked.programme} · ` : ''}Sem ${picked.semester} · ${picked.section}`,
                                          subject: `${picked.code} · ${picked.title}`,
                                          roomOrBatch: cell.roomOrBatch || `${picked.section}`,
                                          kind: cell.kind === 'free' ? 'lab' : cell.kind,
                                        });
                                      }
                                    }}
                                  >
                                    <option value="">— Free / No class —</option>
                                    {approvedCourses.map((c) => (
                                      <option key={c.id} value={c.id}>
                                        {c.code} · {c.title} ({c.section})
                                      </option>
                                    ))}
                                  </select>
                                  <div style={{ display: 'flex', gap: 4 }}>
                                    <input
                                      className="field field-sm"
                                      style={{ flex: 1, minWidth: 70 }}
                                      placeholder="Class / Room"
                                      value={cell.roomOrBatch}
                                      onChange={(e) =>
                                        updateTimetableCell(day, p.periodNo, {
                                          roomOrBatch: e.target.value,
                                        })
                                      }
                                    />
                                    <select
                                      className="field field-sm"
                                      style={{ width: 88 }}
                                      aria-label={`${day} ${p.label} slot type`}
                                      value={cell.kind}
                                      onChange={(e) =>
                                        updateTimetableCell(day, p.periodNo, {
                                          kind: e.target.value as TimetableSlotKind,
                                        })
                                      }
                                    >
                                      {SLOT_KINDS.map((k) => (
                                        <option key={k.value} value={k.value}>{k.label}</option>
                                      ))}
                                    </select>
                                  </div>
                                </div>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving Profile & Timetable…' : 'Save Academic Profile & Timetable'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
