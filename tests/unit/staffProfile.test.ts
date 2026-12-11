import { describe, expect, it } from 'vitest';
import {
  buildClassOptionsFromApprovedCourses,
  buildDefaultPeriods,
  filterApprovedCoursesForTimetable,
  matchApprovedTimetablesForStudent,
  resizePeriods,
  summarizeTimetableLoad,
  timetableCellKey,
  validateMobileNumber,
  validateOfficialEmail,
  validatePeriodTimes,
  type SectionTimetableRecord,
} from '../../src/lib/logic/staffProfile';

describe('staffProfile logic (validation & dynamic timetable)', () => {
  it('validates institutional official emails and rejects malformed or outside domains', () => {
    expect(validateOfficialEmail('hariprasad@sanjivani.edu.in', ['sanjivani.edu.in'])).toEqual({
      valid: true,
      normalizedEmail: 'hariprasad@sanjivani.edu.in',
      domain: 'sanjivani.edu.in',
    });

    const personal = validateOfficialEmail('someone@gmail.com', ['sanjivani.edu.in']);
    expect(personal.valid).toBe(false);
    expect(personal.reason).toContain('sanjivani.edu.in');

    expect(validateOfficialEmail('not-an-email', []).valid).toBe(false);
  });

  it('validates and normalizes Indian and E.164 mobile numbers', () => {
    expect(validateMobileNumber('9876543210')).toEqual({
      valid: true,
      normalized: '+91 9876543210',
      digits: '9876543210',
    });
    expect(validateMobileNumber('+91 98765 43210')).toMatchObject({
      valid: true,
      normalized: '+91 9876543210',
    });
    expect(validateMobileNumber('1234567890').valid).toBe(false);
    expect(validateMobileNumber('98765').valid).toBe(false);
  });

  it('builds and resizes dynamic periods while preserving existing start/end times', () => {
    const initial = buildDefaultPeriods(3);
    expect(initial).toHaveLength(3);
    expect(initial[0]).toMatchObject({ periodNo: 1, startTime: '09:00', endTime: '09:50' });
    expect(initial[2]).toMatchObject({ periodNo: 3, startTime: '10:40', endTime: '11:30' });

    const customized = [
      { periodNo: 1, label: 'Slot A', startTime: '08:30', endTime: '09:30' },
      ...initial.slice(1),
    ];
    const expanded = resizePeriods(customized, 5);
    expect(expanded).toHaveLength(5);
    expect(expanded[0]).toMatchObject({ label: 'Slot A', startTime: '08:30', endTime: '09:30' });
    expect(expanded[3]).toMatchObject({ periodNo: 4, startTime: '11:30', endTime: '12:20' });

    const shrunk = resizePeriods(expanded, 2);
    expect(shrunk).toHaveLength(2);
    expect(shrunk[0]!.startTime).toBe('08:30');
  });

  it('detects invalid or overlapping period times and summarizes timetable load', () => {
    expect(
      validatePeriodTimes([
        { periodNo: 1, label: 'P1', startTime: '09:00', endTime: '09:50' },
        { periodNo: 2, label: 'P2', startTime: '09:45', endTime: '10:35' },
        { periodNo: 3, label: 'P3', startTime: '11:00', endTime: '10:30' },
      ]),
    ).toHaveLength(2);

    const periods = buildDefaultPeriods(4);
    const load = summarizeTimetableLoad(periods, {
      [timetableCellKey('Mon', 1)]: { subject: 'CSL-101', roomOrBatch: 'Lab 3', kind: 'lab' },
      [timetableCellKey('Tue', 2)]: { subject: 'CSL-201', roomOrBatch: 'Room 204', kind: 'lecture' },
      [timetableCellKey('Wed', 3)]: { subject: '', roomOrBatch: '', kind: 'free' },
    });
    expect(load).toEqual({
      totalSlots: 24,
      assignedSlots: 2,
      labCount: 1,
      lectureCount: 1,
    });
  });

  it('shows only HOD-approved courses in timetable dropdown and matches approved section timetables for students', () => {
    const courses = [
      { id: 'c1', code: 'CSL-101', title: 'C Lab', programme: 'B.Tech', semester: 'IV', section: 'SY-B', plan_status: 'approved', department_id: 'd1' },
      { id: 'c2', code: 'CSL-102', title: 'Draft Lab', programme: 'B.Tech', semester: 'IV', section: 'SY-B', plan_status: 'draft', department_id: 'd1' },
      { id: 'c3', code: 'CSL-103', title: 'Declined Lab', programme: 'B.Tech', semester: 'IV', section: 'SY-B', plan_status: 'declined', department_id: 'd1' },
    ];
    const approved = filterApprovedCoursesForTimetable(courses);
    expect(approved.map((c) => c.id)).toEqual(['c1']);

    const classOpts = buildClassOptionsFromApprovedCourses(courses);
    expect(classOpts).toHaveLength(1);
    expect(classOpts[0]!.label).toBe('B.Tech · Sem IV · SY-B');

    const tts: SectionTimetableRecord[] = [
      {
        id: 't1',
        institution_id: 'i1',
        department_id: 'd1',
        faculty_id: 'f1',
        class_label: 'B.Tech · Sem IV · SY-B',
        semester: 'IV',
        section: 'SY-B',
        period_count: 4,
        periods: buildDefaultPeriods(4),
        entries: { 'Mon:1': { courseId: 'c1', courseCode: 'CSL-101', subject: 'C Lab', roomOrBatch: 'Lab 3', kind: 'lab' as const } },
        status: 'approved' as const,
        hod_remark: '',
        submitted_at: null,
        decided_at: null,
        updated_at: '',
      },
      {
        id: 't2',
        institution_id: 'i1',
        department_id: 'd1',
        faculty_id: 'f1',
        class_label: 'B.Tech · Sem IV · SY-B',
        semester: 'IV',
        section: 'SY-B',
        period_count: 4,
        periods: buildDefaultPeriods(4),
        entries: {},
        status: 'sent' as const, // not yet approved by HOD -> hidden from students
        hod_remark: '',
        submitted_at: null,
        decided_at: null,
        updated_at: '',
      },
      {
        id: 't3',
        institution_id: 'i1',
        department_id: 'd1',
        faculty_id: 'f2',
        class_label: 'B.Tech · Sem IV · SY-A',
        semester: 'IV',
        section: 'SY-A',
        period_count: 4,
        periods: buildDefaultPeriods(4),
        entries: {},
        status: 'approved' as const, // different section -> hidden from SY-B student
        hod_remark: '',
        submitted_at: null,
        decided_at: null,
        updated_at: '',
      },
    ];

    const matched = matchApprovedTimetablesForStudent(tts, [
      { id: 'c1', semester: 'IV', section: 'SY-B', final_status: 'open' },
    ]);
    expect(matched.map((t) => t.id)).toEqual(['t1']);
  });
});
