export const TIMETABLE_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export type TimetableDay = (typeof TIMETABLE_DAYS)[number];

export interface TimetablePeriodConfig {
  periodNo: number;
  label: string;
  startTime: string; // HH:MM (24h)
  endTime: string;   // HH:MM (24h)
}

export type TimetableSlotKind = 'lab' | 'lecture' | 'tutorial' | 'mentoring' | 'free';

export interface TimetableSlotEntry {
  courseId?: string;
  courseCode?: string;
  classLabel?: string;
  subject: string;
  roomOrBatch: string;
  kind: TimetableSlotKind;
}

export type TimetableEntriesMap = Record<string, TimetableSlotEntry>;

export interface SectionTimetableRecord {
  id: string;
  institution_id: string;
  department_id: string | null;
  faculty_id: string;
  faculty_name?: string;
  class_label: string;
  semester: string;
  section: string;
  period_count: number;
  periods: TimetablePeriodConfig[];
  entries: TimetableEntriesMap;
  status: 'draft' | 'sent' | 'approved' | 'declined';
  hod_remark: string;
  submitted_at: string | null;
  decided_at: string | null;
  updated_at: string;
}

export interface CourseDropdownItem {
  id: string;
  code: string;
  title: string;
  programme?: string;
  semester: string;
  section: string;
  plan_status: string;
  department_id?: string;
}

/** Strict filter: faculty can select ONLY HOD-approved courses when feeding timetable slots. */
export function filterApprovedCoursesForTimetable<T extends CourseDropdownItem>(
  courses: readonly T[],
): T[] {
  return courses.filter((c) => c.plan_status === 'approved');
}

/** Build unique Class/Section options from HOD-approved courses. */
export function buildClassOptionsFromApprovedCourses(
  courses: readonly CourseDropdownItem[],
): Array<{ key: string; label: string; semester: string; section: string; departmentId: string }> {
  const approved = filterApprovedCoursesForTimetable(courses);
  const byKey = new Map<
    string,
    { key: string; label: string; semester: string; section: string; departmentId: string }
  >();
  for (const c of approved) {
    const sem = c.semester.trim();
    const sec = c.section.trim();
    const key = `${sem.toLowerCase()}::${sec.toLowerCase()}`;
    if (!byKey.has(key)) {
      const prog = c.programme?.trim() ? `${c.programme.trim()} · ` : '';
      const label = `${prog}${sem ? `Sem ${sem}` : 'Current Sem'}${sec ? ` · ${sec}` : ''}`;
      byKey.set(key, {
        key,
        label,
        semester: sem,
        section: sec,
        departmentId: c.department_id ?? '',
      });
    }
  }
  return Array.from(byKey.values());
}

/**
 * Filter approved section timetables relevant to a student's currently enrolled active courses
 * (strictly status === 'approved' and matching section + semester, or containing an enrolled course).
 */
export function matchApprovedTimetablesForStudent(
  timetables: readonly SectionTimetableRecord[],
  enrolledCourses: ReadonlyArray<{
    id: string;
    semester: string;
    section: string;
    final_status?: string;
  }>,
): SectionTimetableRecord[] {
  const currentCourses = enrolledCourses.filter((c) => c.final_status !== 'coe_accepted');
  const targetCourses = currentCourses.length > 0 ? currentCourses : enrolledCourses;
  if (targetCourses.length === 0) return [];

  const enrolledIds = new Set(targetCourses.map((c) => c.id));
  const sectionSemPairs = new Set(
    targetCourses.map((c) => `${c.semester.trim().toLowerCase()}::${c.section.trim().toLowerCase()}`),
  );

  return timetables.filter((tt) => {
    if (tt.status !== 'approved') return false;
    const ttKey = `${tt.semester.trim().toLowerCase()}::${tt.section.trim().toLowerCase()}`;
    if (sectionSemPairs.has(ttKey)) return true;
    return Object.values(tt.entries ?? {}).some((slot) => Boolean(slot.courseId && enrolledIds.has(slot.courseId)));
  });
}

export interface EmailValidationResult {
  valid: boolean;
  normalizedEmail: string;
  domain: string;
  reason?: string;
}

export interface MobileValidationResult {
  valid: boolean;
  normalized: string;
  digits: string;
  reason?: string;
}

/** Validate official institutional email format and optional domain allowlist. */
export function validateOfficialEmail(
  rawEmail: string,
  allowedDomains: readonly string[] = [],
): EmailValidationResult {
  const clean = rawEmail.trim().toLowerCase();
  const basicRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  if (!clean || !basicRe.test(clean)) {
    return {
      valid: false,
      normalizedEmail: clean,
      domain: '',
      reason: 'Enter a valid email address (for example, name@sanjivani.edu.in).',
    };
  }
  const domain = clean.split('@')[1] ?? '';
  const cleanAllowed = allowedDomains
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);

  if (cleanAllowed.length > 0 && !cleanAllowed.includes(domain)) {
    return {
      valid: false,
      normalizedEmail: clean,
      domain,
      reason: `Official email must use the institutional domain (${cleanAllowed.join(', ')}).`,
    };
  }

  return {
    valid: true,
    normalizedEmail: clean,
    domain,
  };
}

/** Validate and normalize a staff mobile number (10-digit Indian or E.164 international). */
export function validateMobileNumber(rawPhone: string): MobileValidationResult {
  const trimmed = rawPhone.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10) {
    if (!/^[6-9]\d{9}$/.test(digits)) {
      return {
        valid: false,
        normalized: trimmed,
        digits,
        reason: '10-digit Indian mobile numbers must start with 6, 7, 8, or 9.',
      };
    }
    return {
      valid: true,
      normalized: `+91 ${digits}`,
      digits,
    };
  }
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits.slice(2))) {
    const local = digits.slice(2);
    return {
      valid: true,
      normalized: `+91 ${local}`,
      digits: local,
    };
  }
  if (digits.length >= 10 && digits.length <= 15 && trimmed.startsWith('+')) {
    return {
      valid: true,
      normalized: `+${digits}`,
      digits,
    };
  }
  return {
    valid: false,
    normalized: trimmed,
    digits,
    reason: 'Enter a valid 10-digit mobile number or international number starting with +.',
  };
}

/** Convert HH:MM to minutes since midnight; returns null if invalid. */
export function parseTimeToMinutes(hhmm: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/** Format minutes since midnight back to HH:MM. */
export function formatMinutesToTime(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Build `count` default periods starting at 09:00 with 50-minute slots. */
export function buildDefaultPeriods(count: number): TimetablePeriodConfig[] {
  const safeCount = Math.max(1, Math.min(12, Math.round(count) || 1));
  const out: TimetablePeriodConfig[] = [];
  let cursor = 9 * 60; // 09:00
  for (let i = 1; i <= safeCount; i += 1) {
    const start = formatMinutesToTime(cursor);
    const end = formatMinutesToTime(cursor + 50);
    out.push({
      periodNo: i,
      label: `Period ${i}`,
      startTime: start,
      endTime: end,
    });
    cursor += 50;
  }
  return out;
}

/** Resize an existing periods list cleanly while preserving custom times for existing slots. */
export function resizePeriods(
  existing: readonly TimetablePeriodConfig[],
  newCount: number,
): TimetablePeriodConfig[] {
  const safeCount = Math.max(1, Math.min(12, Math.round(newCount) || 1));
  const out: TimetablePeriodConfig[] = [];
  for (let i = 1; i <= safeCount; i += 1) {
    const prev = existing.find((p) => p.periodNo === i) ?? existing[i - 1];
    if (prev) {
      out.push({
        periodNo: i,
        label: prev.label.trim() || `Period ${i}`,
        startTime: prev.startTime || '09:00',
        endTime: prev.endTime || '09:50',
      });
    } else {
      const lastEnd = out.length > 0 ? parseTimeToMinutes(out[out.length - 1]!.endTime) : null;
      const startMin = lastEnd !== null ? Math.min(22 * 60, lastEnd) : 9 * 60 + (i - 1) * 50;
      const endMin = Math.min(23 * 60 + 50, startMin + 50);
      out.push({
        periodNo: i,
        label: `Period ${i}`,
        startTime: formatMinutesToTime(startMin),
        endTime: formatMinutesToTime(endMin),
      });
    }
  }
  return out;
}

/** Validate all period start/end times and check for overlaps. */
export function validatePeriodTimes(
  periods: readonly TimetablePeriodConfig[],
): string[] {
  const errors: string[] = [];
  let prevEnd: number | null = null;

  for (const p of periods) {
    const s = parseTimeToMinutes(p.startTime);
    const e = parseTimeToMinutes(p.endTime);
    if (s === null || e === null) {
      errors.push(`${p.label || `Period ${p.periodNo}`}: invalid HH:MM time.`);
      continue;
    }
    if (e <= s) {
      errors.push(`${p.label || `Period ${p.periodNo}`}: end time must be after start time.`);
    }
    if (prevEnd !== null && s < prevEnd) {
      errors.push(
        `${p.label || `Period ${p.periodNo}`} starts before the previous period ends.`,
      );
    }
    prevEnd = e;
  }

  return errors;
}

export function timetableCellKey(day: TimetableDay, periodNo: number): string {
  return `${day}:${periodNo}`;
}

export function summarizeTimetableLoad(
  periods: readonly TimetablePeriodConfig[],
  entries: TimetableEntriesMap,
): {
  totalSlots: number;
  assignedSlots: number;
  labCount: number;
  lectureCount: number;
} {
  let assignedSlots = 0;
  let labCount = 0;
  let lectureCount = 0;
  const totalSlots = TIMETABLE_DAYS.length * periods.length;

  for (const day of TIMETABLE_DAYS) {
    for (const p of periods) {
      const cell = entries[timetableCellKey(day, p.periodNo)];
      if (!cell || !cell.subject.trim()) continue;
      assignedSlots += 1;
      if (cell.kind === 'lab') labCount += 1;
      else if (cell.kind === 'lecture' || cell.kind === 'tutorial') lectureCount += 1;
    }
  }

  return { totalSlots, assignedSlots, labCount, lectureCount };
}
