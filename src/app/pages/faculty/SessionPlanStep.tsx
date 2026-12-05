import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarLinkCard } from '../../../components/CalendarLinkCard';
import { Banner, Card, Chip, statusTone } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { formatDateIst } from '../../../lib/format';
import { applyMerge, planDates, suggestMerge, type SaturdayRule } from '../../../lib/logic/flows';
import { DEFAULT_MARKING_SCHEME, generateFaScheduleWindows, normalizeMarkingScheme } from '../../../lib/logic/markingScheme';
import { rpc } from '../../../lib/supabase';
import type { Course, CourseOutcome, HolidayRow, SessionPlanSchedule, SessionRow } from '../../../lib/types';

const WEEKDAYS = [
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
] as const;

const DEFAULT_TOPICS = [
  'Input and output',
  'Operators and expressions',
  'Type conversion',
  'if-else branching',
  'switch-case statements',
  'Nested conditions',
  'for loops',
  'while and do-while loops',
  'Nested loops',
  'Pattern programs',
  'break and continue',
  'Series sums',
  '1-D arrays',
  'Linear and binary search',
  'Bubble and selection sort',
  '2-D arrays and matrices',
  'String functions',
  'String manipulation',
  'Functions',
  'Recursion',
  'Pointer basics',
  'Pointer arithmetic',
  'Pass by reference',
  'Dynamic memory allocation',
  'Structures',
  'Array of structures',
  'Unions and enums',
  'File write operations',
  'File read operations',
  'Mini project integration',
];

export interface DepartmentCalendarInfo {
  first_working_day: string;
  last_working_day: string;
  expected_endsem_date: string | null;
  saturday_rule: SaturdayRule;
  events: ReadonlyArray<{
    day: string;
    kind: string;
    event_type?: string | null;
    label: string;
    no_attendance?: boolean;
  }>;
}

const EVENT_KIND_PREFIX: Record<string, string> = {
  internal_exam: 'Internal exam',
  regional_holiday: 'Regional holiday',
  other_holiday: 'Holiday',
  leave: 'Leave',
  academic_event: 'Academic event',
};

export function SessionPlanStep({
  course,
  outcomes,
  sessions,
  institutionHolidays,
  departmentCalendar,
  onNotify,
  onRefresh,
}: {
  course: Course;
  outcomes: readonly CourseOutcome[];
  sessions: readonly SessionRow[];
  institutionHolidays: readonly HolidayRow[];
  departmentCalendar?: DepartmentCalendarInfo | null;
  onNotify: (msg: string, ok: boolean) => void;
  onRefresh: () => void;
}) {
  const locked = sessions.some((s) => s.status === 'active' || s.status === 'conducted');

  const [firstDay, setFirstDay] = useState(departmentCalendar?.first_working_day ?? '2027-01-06');
  const [lastDay, setLastDay] = useState(departmentCalendar?.last_working_day ?? '2027-04-28');
  const [weekdays, setWeekdays] = useState<number[]>([3]);
  const [reserveLast, setReserveLast] = useState(true);
  const [extraHolidays, setExtraHolidays] = useState<Array<{ day: string; label: string }>>([]);
  const [newHolDay, setNewHolDay] = useState('');
  const [newHolLabel, setNewHolLabel] = useState('');
  const [topics, setTopics] = useState<string[]>(() =>
    sessions.length > 0 ? sessions.map((s) => s.topic) : DEFAULT_TOPICS,
  );
  const [busy, setBusy] = useState(false);
  const [examSchedule, setExamSchedule] = useState<SessionPlanSchedule>(() =>
    course.session_plan_schedule && Array.isArray(course.session_plan_schedule.fa_windows) && course.session_plan_schedule.fa_windows.length > 0
      ? course.session_plan_schedule
      : { sessions_per_co: 3, fa_windows: [], model_date: '', endsem_date: departmentCalendar?.expected_endsem_date ?? '' },
  );

  const baseHolidays = [
    ...institutionHolidays.map((h) => ({ day: h.day, label: h.label })),
    ...(departmentCalendar?.events ?? [])
      .filter((ev) => ev.kind !== 'academic_event' || ev.no_attendance)
      .map((ev) => ({
        day: ev.day,
        label: `${EVENT_KIND_PREFIX[ev.kind] ?? 'Blocked'}${ev.event_type ? ` (${ev.event_type})` : ''}: ${ev.label}`,
      })),
    ...extraHolidays,
  ];

  const allHolidays = [
    ...baseHolidays,
    ...(examSchedule.fa_windows ?? []).map((w) => ({
      day: w.scheduled_date,
      label: `FA window: ${w.fa_label} (${w.co_code})`,
    })),
  ];

  const plan = planDates({
    start: firstDay,
    end: lastDay,
    weekdays,
    holidays: allHolidays,
    sessions: topics.length,
    reserveLast,
    saturdayRule: departmentCalendar?.saturday_rule ?? 'none',
  });

  const mergeSuggestion = plan.shortBy > 0 ? suggestMerge(topics) : null;
  const activeCount = sessions.filter((s) => s.status === 'active' || s.status === 'conducted').length;

  function toggleWeekday(d: number) {
    setWeekdays((prev) =>
      prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort((a, b) => a - b),
    );
  }

  function addExtraHoliday() {
    if (!newHolDay) return;
    if (extraHolidays.some((h) => h.day === newHolDay)) return;
    setExtraHolidays((prev) => [
      ...prev,
      { day: newHolDay, label: newHolLabel.trim() || 'Extra holiday' },
    ]);
    setNewHolDay('');
    setNewHolLabel('');
  }

  function acceptMerge() {
    if (!mergeSuggestion) return;
    setTopics((prev) => applyMerge(prev, mergeSuggestion.index));
  }

  async function savePlan() {
    if (plan.shortBy > 0 || plan.sessionDates.length < topics.length) {
      onNotify('Resolve the date shortfall before saving the session plan.', false);
      return;
    }
    setBusy(true);
    try {
      const cosIds = topics.map((_, i) => {
        if (outcomes.length === 0) return null;
        const coIdx = Math.min(outcomes.length - 1, Math.floor((i * outcomes.length) / topics.length));
        return outcomes[coIdx]?.id ?? null;
      });
      const btls = topics.map((_, i) => {
        if (outcomes.length === 0) return 3;
        const coIdx = Math.min(outcomes.length - 1, Math.floor((i * outcomes.length) / topics.length));
        return outcomes[coIdx]?.btl ?? 3;
      });

      await rpc('save_session_plan', {
        p_course_id: course.id,
        p_topics: topics,
        p_dates: plan.sessionDates.slice(0, topics.length),
        p_cos: cosIds,
        p_btls: btls,
      });
      onNotify(`Saved ${topics.length} sessions into the calendar.`, true);
      onRefresh();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {departmentCalendar ? (
        <Banner tone="ok">
          HOD-approved academic calendar applied ({departmentCalendar.first_working_day} to{' '}
          {departmentCalendar.last_working_day}
          {departmentCalendar.expected_endsem_date
            ? ` · Expected end-sem: ${departmentCalendar.expected_endsem_date}`
            : ''}
          {` · Saturday rule: ${departmentCalendar.saturday_rule}`}). No classes are mapped on holidays, leave, or exam days.
        </Banner>
      ) : null}

      <Card
        title="Calendar configuration"
        actions={
          <Chip tone={plan.shortBy === 0 ? 'good' : 'warn'}>
            {plan.availablePeriods} dates available · {plan.neededPeriods} needed
          </Chip>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'flex-end' }}>
            <label className="field-label">
              First lab day
              <input
                className="field mono"
                type="date"
                disabled={locked}
                value={firstDay}
                onChange={(e) => setFirstDay(e.target.value)}
              />
            </label>
            <label className="field-label">
              Last teaching day
              <input
                className="field mono"
                type="date"
                disabled={locked}
                value={lastDay}
                onChange={(e) => setLastDay(e.target.value)}
              />
            </label>
            <label className="field-label">
              Sessions
              <input
                className="field mono"
                type="number"
                min={2}
                max={60}
                disabled={locked}
                value={topics.length}
                onChange={(e) => {
                  const n = Math.max(2, Math.min(60, Number(e.target.value) || 2));
                  setTopics((prev) => {
                    if (n <= prev.length) return prev.slice(0, n);
                    return [
                      ...prev,
                      ...Array.from({ length: n - prev.length }, (_, k) => `Lab topic ${prev.length + k + 1}`),
                    ];
                  });
                }}
                style={{ width: 84 }}
              />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minHeight: 36, fontSize: 13 }}>
              <input
                type="checkbox"
                disabled={locked}
                checked={reserveLast}
                onChange={() => setReserveLast(!reserveLast)}
              />
              Reserve last day for makeup
            </label>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>Lab weekdays:</span>
            {WEEKDAYS.map((w) => {
              const on = weekdays.includes(w.day);
              return (
                <button
                  key={w.day}
                  type="button"
                  disabled={locked}
                  className={`seg-btn ${on ? '' : ''}`}
                  aria-pressed={on}
                  onClick={() => toggleWeekday(w.day)}
                  style={{
                    border: `1px solid ${on ? 'var(--brand-light, #007AFF)' : 'var(--border)'}`,
                    background: on ? 'var(--brand-light, #007AFF)' : 'var(--surface)',
                    color: on ? '#FFFFFF' : 'var(--ink)',
                  }}
                >
                  {w.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
            <label className="field-label">
              Extra holiday
              <input
                className="field field-sm mono"
                type="date"
                disabled={locked}
                value={newHolDay}
                onChange={(e) => setNewHolDay(e.target.value)}
              />
            </label>
            <label className="field-label">
              Label
              <input
                className="field field-sm"
                disabled={locked}
                value={newHolLabel}
                onChange={(e) => setNewHolLabel(e.target.value)}
                placeholder="Sports day"
              />
            </label>
            <button type="button" className="btn field-sm" disabled={locked || !newHolDay} onClick={addExtraHoliday}>
              Add holiday
            </button>
            {allHolidays.map((h) => (
              <Chip key={h.day} tone="neutral">
                {h.day} · {h.label}
              </Chip>
            ))}
          </div>
        </div>
      </Card>

      {plan.shortBy > 0 && mergeSuggestion ? (
        <Banner
          tone="info"
          actions={
            <button
              type="button"
              className="btn btn-teal field-sm"
              disabled={locked}
              onClick={acceptMerge}
            >
              Accept suggestion
            </button>
          }
        >
          <strong>Short by {plan.shortBy} period(s).</strong> Assist suggests merging{' '}
          <em>{mergeSuggestion.a}</em> and <em>{mergeSuggestion.b}</em> into one session.
        </Banner>
      ) : null}

      <Card
        title="Schedule preview"
        actions={
          !locked ? (
            <button
              type="button"
              className="btn btn-primary field-sm"
              disabled={busy || plan.shortBy > 0}
              onClick={() => void savePlan()}
            >
              {busy ? 'Saving…' : 'Save session plan'}
            </button>
          ) : null
        }
        flush
      >
        <div style={{ overflowX: 'auto' }}>
          <table style={{ minWidth: 820 }}>
            <thead>
              <tr>
                <th>Lab date</th>
                <th>Sessions</th>
                <th>Pre-test window</th>
                <th>Post-test window</th>
                <th>Calendar</th>
              </tr>
            </thead>
            <tbody>
              {plan.periods.map((p) => (
                <tr
                  key={p.date}
                  style={
                    p.kind === 'blocked'
                      ? {
                          background:
                            'repeating-linear-gradient(135deg, var(--surface) 0, var(--surface) 6px, var(--surface-alt) 6px, var(--surface-alt) 12px)',
                        }
                      : undefined
                  }
                >
                  <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                    {formatDateIst(p.date)}
                  </td>
                  <td>
                    {p.kind === 'lab' ? (
                      <div>
                        {p.sessionIndices.map((idx) => (
                          <div key={idx} style={{ fontSize: 13 }}>
                            <span className="mono" style={{ color: 'var(--muted)' }}>
                              S{idx + 1}
                            </span>{' '}
                            {topics[idx]}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <span style={{ color: 'var(--muted)' }}>
                        {p.kind === 'reserved' && examSchedule.model_date === p.date
                          ? 'Model Lab (Reserved)'
                          : p.label}
                      </span>
                    )}
                  </td>
                  <td className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {p.kind === 'lab' ? `Prev day 18:00 → ${p.date} 09:59` : '—'}
                  </td>
                  <td className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {p.kind === 'lab' ? `After hidden pass → ${p.date} 23:59` : '—'}
                  </td>
                  <td>
                    <Chip
                      tone={
                        p.kind === 'lab'
                          ? 'warn'
                          : p.kind === 'reserved'
                            ? 'good'
                            : 'neutral'
                      }
                    >
                      {p.kind === 'lab'
                        ? 'Draft'
                        : p.kind === 'reserved'
                          ? 'Reserved'
                          : p.kind === 'blocked'
                            ? 'Blocked'
                            : 'Spare'}
                    </Chip>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card
        title={`${activeCount}/${sessions.length} active in calendar`}
        actions={
          <Link className="btn field-sm" to={`/faculty/c/${course.id}/questions`}>
            Review questions to activate sessions
          </Link>
        }
        flush
      >
        {sessions.length === 0 ? (
          <div style={{ padding: 16, fontSize: 13, color: 'var(--muted)' }}>
            No sessions saved yet. Click "Save session plan" above to populate the course calendar.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Session</th>
                  <th>Date</th>
                  <th>Topic</th>
                  <th>BTL</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id}>
                    <td className="mono">S{s.n}</td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {s.scheduled_date ? formatDateIst(s.scheduled_date) : '—'}
                    </td>
                    <td>
                      {s.topic}
                      {s.hod_override_event ? (
                        <div style={{ marginTop: 4 }}>
                          <Chip tone="warn">{s.hod_override_event}</Chip>
                        </div>
                      ) : null}
                    </td>
                    <td className="mono">L{s.btl}</td>
                    <td>
                      <Chip tone={s.status === 'active' || s.status === 'conducted' ? 'good' : 'neutral'}>
                        {s.status}
                      </Chip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card
        title="FA, Model & End-Sem Assessment Schedule"
        actions={
          <Chip tone={statusTone(course.session_plan_status ?? 'draft')}>
            {course.session_plan_status ?? 'draft'}
          </Chip>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
            After each CO&apos;s lab sessions complete (typically {Math.max(1, Math.floor((sessions.length || 15) / Math.max(1, outcomes.length)))} sessions per CO), the upcoming week is allotted as the FA window. Pick any instructional date in the window, then schedule Model and End-Sem exams before sending to HOD.
          </div>

          {course.session_plan_status === 'declined' && course.session_plan_remark ? (
            <Banner tone="err">HOD remark: {course.session_plan_remark}</Banner>
          ) : null}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              disabled={busy || course.session_plan_status === 'sent' || course.session_plan_status === 'approved'}
              onClick={() => {
                const basePlan = planDates({
                  start: firstDay,
                  end: lastDay,
                  weekdays,
                  holidays: baseHolidays,
                  sessions: topics.length,
                  reserveLast,
                  saturdayRule: departmentCalendar?.saturday_rule ?? 'none',
                });
                const dates = basePlan.sessionDates;
                if (dates.length === 0) {
                  onNotify('Pick valid term dates and lab weekdays first.', false);
                  return;
                }
                const lastReserved = [...basePlan.periods].reverse().find((p) => p.kind === 'reserved')?.date ?? null;
                const scheme = normalizeMarkingScheme(course.marking_scheme ?? DEFAULT_MARKING_SCHEME, outcomes);
                const generated = generateFaScheduleWindows({
                  sessionDates: dates,
                  outcomes,
                  markingScheme: scheme,
                  holidays: baseHolidays,
                  saturdayRule: departmentCalendar?.saturday_rule ?? 'none',
                  weekdays,
                  reservedDate: lastReserved,
                  lastDay,
                  expectedEndsemDate: departmentCalendar?.expected_endsem_date ?? null,
                });
                setExamSchedule(generated);
                onNotify('FA windows blocked in the session plan above, Model Lab set on last reserve day, and End-Sem scheduled.', true);
              }}
            >
              Auto-schedule FA, Model & End-Sem
            </button>

            <button
              type="button"
              className="btn btn-primary"
              disabled={
                busy ||
                course.plan_status !== 'approved' ||
                course.session_plan_status === 'sent' ||
                course.session_plan_status === 'approved' ||
                sessions.length === 0 ||
                (examSchedule.fa_windows ?? []).length === 0
              }
              onClick={() => {
                void (async () => {
                  setBusy(true);
                  try {
                    await rpc('send_session_plan', {
                      p_course_id: course.id,
                      p_schedule: examSchedule,
                    });
                    onNotify('Final session plan sent to HOD for approval.', true);
                    onRefresh();
                  } catch (err) {
                    onNotify(errorMessage(err), false);
                  } finally {
                    setBusy(false);
                  }
                })();
              }}
            >
              {course.session_plan_status === 'sent'
                ? 'Waiting for HOD approval'
                : course.session_plan_status === 'approved'
                  ? 'HOD approved'
                  : 'Send final session plan to HOD'}
            </button>
          </div>

          {(examSchedule.fa_windows ?? []).length > 0 ? (
            <div style={{ overflowX: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Assessment</th>
                    <th>CO</th>
                    <th>After session</th>
                    <th>Allotted week window</th>
                    <th>Scheduled date</th>
                    <th style={{ textAlign: 'right' }}>Marks</th>
                  </tr>
                </thead>
                <tbody>
                  {(examSchedule.fa_windows ?? []).map((w, idx) => (
                    <tr key={w.fa_index}>
                      <td style={{ fontWeight: 600 }}>{w.fa_label}</td>
                      <td className="mono">{w.co_code}</td>
                      <td className="mono">S{w.after_session}</td>
                      <td className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                        {w.window_start} to {w.window_end}
                      </td>
                      <td>
                        <select
                          aria-label={`${w.fa_label} date`}
                          className="field field-sm mono"
                          disabled={course.session_plan_status === 'sent' || course.session_plan_status === 'approved'}
                          value={w.scheduled_date}
                          onChange={(e) =>
                            setExamSchedule((prev) => ({
                              ...prev,
                              fa_windows: (prev.fa_windows ?? []).map((item, i) =>
                                i === idx ? { ...item, scheduled_date: e.target.value } : item,
                              ),
                            }))
                          }
                        >
                          {w.allowed_dates.map((d) => (
                            <option key={d} value={d}>
                              {d}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="mono" style={{ textAlign: 'right' }}>{w.marks}</td>
                    </tr>
                  ))}
                  <tr>
                    <td style={{ fontWeight: 600 }}>Model Exam</td>
                    <td className="mono">All COs</td>
                    <td className="mono">After last FA</td>
                    <td style={{ fontSize: 12, color: 'var(--muted)' }}>Post-FA revision</td>
                    <td>
                      <input
                        type="date"
                        aria-label="Model exam date"
                        className="field field-sm mono"
                        disabled={course.session_plan_status === 'sent' || course.session_plan_status === 'approved'}
                        value={examSchedule.model_date ?? ''}
                        onChange={(e) => setExamSchedule((prev) => ({ ...prev, model_date: e.target.value }))}
                      />
                    </td>
                    <td className="mono" style={{ textAlign: 'right' }}>
                      {course.marking_scheme?.model_marks ?? 10}
                    </td>
                  </tr>
                  <tr>
                    <td style={{ fontWeight: 600 }}>End-Semester</td>
                    <td className="mono">All COs</td>
                    <td className="mono">After Model</td>
                    <td style={{ fontSize: 12, color: 'var(--muted)' }}>
                      Any date after Model up to {lastDay} (20 test + 10 viva)
                    </td>
                    <td>
                      <input
                        type="date"
                        aria-label="End-semester exam date"
                        className="field field-sm mono"
                        disabled={course.session_plan_status === 'sent' || course.session_plan_status === 'approved'}
                        min={examSchedule.model_date || firstDay}
                        max={lastDay}
                        value={examSchedule.endsem_date ?? ''}
                        onChange={(e) => setExamSchedule((prev) => ({ ...prev, endsem_date: e.target.value }))}
                      />
                    </td>
                    <td className="mono" style={{ textAlign: 'right' }}>
                      {(course.marking_scheme?.endsem_test_marks ?? 20) + (course.marking_scheme?.endsem_viva_marks ?? 10)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </Card>

      <CalendarLinkCard />
    </div>
  );
}
