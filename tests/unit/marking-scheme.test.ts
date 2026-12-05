import { describe, expect, it } from 'vitest';
import {
  buildEqualCoSplit,
  computeStudentPerformanceAnalysis,
  generateFaScheduleWindows,
  scaleLabInternals,
  validateMarkingScheme,
} from '../../src/lib/logic/markingScheme';

const COS = [
  { id: 'c1', code: 'CO1' },
  { id: 'c2', code: 'CO2' },
  { id: 'c3', code: 'CO3' },
  { id: 'c4', code: 'CO4' },
  { id: 'c5', code: 'CO5' },
];

describe('markingScheme logic', () => {
  it('splits internal marks equally across COs including remainders', () => {
    const split50 = buildEqualCoSplit(COS, 50);
    expect(split50.map((s) => s.marks)).toEqual([10, 10, 10, 10, 10]);

    const split32 = buildEqualCoSplit(COS, 32);
    expect(split32.map((s) => s.marks)).toEqual([7, 7, 6, 6, 6]);
    expect(split32.reduce((a, b) => a + b.marks, 0)).toBe(32);
  });

  it('validates CO sum and end-sem 20+10 split', () => {
    const co_rubric = buildEqualCoSplit(COS, 50);
    expect(
      validateMarkingScheme({
        internal_marks: 50,
        co_rubric,
        model_marks: 10,
        lab_internals_marks: 10,
        endsem_test_marks: 20,
        endsem_viva_marks: 10,
      }),
    ).toBeNull();

    expect(
      validateMarkingScheme({
        internal_marks: 50,
        co_rubric: co_rubric.map((c, i) => (i === 0 ? { ...c, marks: 5 } : c)),
        model_marks: 10,
        lab_internals_marks: 10,
        endsem_test_marks: 20,
        endsem_viva_marks: 10,
      }),
    ).toMatch(/must equal internal marks/);
  });

  it('generates FA1..FA5 windows after every 3 sessions, then model and end-sem', () => {
    const sessionDates = Array.from({ length: 15 }, (_, idx) => {
      const d = new Date('2027-01-06T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + idx * 7);
      return d.toISOString().slice(0, 10);
    });
    const schedule = generateFaScheduleWindows({
      sessionDates,
      outcomes: COS,
      markingScheme: {
        internal_marks: 50,
        co_rubric: buildEqualCoSplit(COS, 50),
        model_marks: 10,
        lab_internals_marks: 10,
        endsem_test_marks: 20,
        endsem_viva_marks: 10,
      },
      holidays: [],
      saturdayRule: 'all',
      expectedEndsemDate: '2027-05-10',
    });

    expect(schedule.sessions_per_co).toBe(3);
    expect(schedule.fa_windows).toHaveLength(5);
    expect(schedule.fa_windows?.map((w) => w.after_session)).toEqual([3, 6, 9, 12, 15]);
    expect(schedule.model_date! > schedule.fa_windows![4]!.window_end).toBe(true);
    expect(schedule.endsem_date).toBe('2027-05-10');

    const withReserve = generateFaScheduleWindows({
      sessionDates,
      outcomes: COS,
      markingScheme: {
        internal_marks: 50,
        co_rubric: buildEqualCoSplit(COS, 50),
        model_marks: 10,
        lab_internals_marks: 10,
        endsem_test_marks: 20,
        endsem_viva_marks: 10,
      },
      holidays: [],
      saturdayRule: 'all',
      weekdays: [3],
      reservedDate: '2027-04-28',
      lastDay: '2027-05-15',
      expectedEndsemDate: '2027-05-20',
    });
    expect(withReserve.model_date).toBe('2027-04-28');
    expect(withReserve.endsem_date! > '2027-04-28').toBe(true);
    expect(withReserve.endsem_date! <= '2027-05-15').toBe(true);
  });

  it('scales lab internals to /10 and computes student performance strengths', () => {
    expect(scaleLabInternals(80, 10)).toBe(8);
    const analysis = computeStudentPerformanceAnalysis({
      scheme: {
        internal_marks: 50,
        co_rubric: buildEqualCoSplit(COS, 50),
        model_marks: 10,
        lab_internals_marks: 10,
        endsem_test_marks: 20,
        endsem_viva_marks: 10,
      },
      avgSessionOutOf100: 85,
      attendancePct: 90,
      coScoresPct: [
        { coCode: 'CO1', pct: 88 },
        { coCode: 'CO2', pct: 52 },
      ],
      endsemPct: 80,
      endsemVivaOutOf10: 9,
    });

    expect(analysis.labInternalsObtained).toBe(8.5);
    expect(analysis.endsemTestObtained).toBe(16);
    expect(analysis.endsemVivaObtained).toBe(9);
    expect(analysis.strongestCos).toContain('CO1 (88%)');
    expect(analysis.focusCos).toContain('CO2 (52%)');
  });
});
