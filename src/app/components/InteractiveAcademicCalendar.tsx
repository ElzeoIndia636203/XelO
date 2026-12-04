import { useCallback, useEffect, useState } from 'react';
import { Card } from '../../components/ui';
import { errorMessage } from '../../lib/errors';
import { formatDateTimeIst, todayIso } from '../../lib/format';
import { useSession } from '../../lib/session';
import { supabase } from '../../lib/supabase';

export interface CalendarMeetingItem {
  id: string;
  title: string;
  purpose: string;
  duration_minutes: number;
  scheduled_at: string;
  kind: string;
  status: string;
  other_name: string;
  other_role: string;
  is_requester: boolean;
}

interface ContactOption {
  id: string;
  full_name: string;
  email: string;
  role: string;
  relation: 'superior' | 'subordinate';
}

interface BusyDayItem {
  id: string;
  user_id: string;
  day: string;
  reason: string;
}

export interface CalendarOverlayEvent {
  day: string;
  kind: string;
  event_type?: string | null;
  label: string;
  no_attendance?: boolean;
}

export type CalendarSaturdayRule = 'all' | 'odd' | 'even' | 'none';

function isSaturdayHolidayForRule(isoDate: string, rule: CalendarSaturdayRule): boolean {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  if (dt.getUTCDay() !== 6) return false;
  if (rule === 'all') return true;
  if (rule === 'none') return false;
  const nth = Math.ceil(dt.getUTCDate() / 7);
  return rule === 'odd' ? nth % 2 === 1 : nth % 2 === 0;
}

function buildMonthGrid(ym: string): Array<string | null> {
  const [yStr, mStr] = ym.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!y || !m) return [];
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const offset = (firstDow + 6) % 7;
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: Array<string | null> = Array.from({ length: offset }, () => null);
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(`${yStr}-${mStr}-${String(d).padStart(2, '0')}`);
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

function shiftMonth(ym: string, delta: number): string {
  const [yStr, mStr] = ym.split('-');
  const dt = new Date(Date.UTC(Number(yStr), Number(mStr) - 1 + delta, 1));
  return dt.toISOString().slice(0, 7);
}

export function InteractiveAcademicCalendar({
  title = 'Calendar & approved meetings',
  events: eventsProp,
  extraEvents,
  firstWorkingDay: firstWorkingDayProp,
  lastWorkingDay: lastWorkingDayProp,
  expectedEndsemDate: expectedEndsemDateProp,
  saturdayRule: saturdayRuleProp,
  departmentId: departmentIdProp,
  viewUserId,
  viewUserLabel,
  defaultRecipientId,
  initialMonth,
  onSelectDateForEvent,
  onJumpToNotifications,
}: {
  title?: string;
  events?: readonly CalendarOverlayEvent[];
  extraEvents?: readonly CalendarOverlayEvent[];
  firstWorkingDay?: string;
  lastWorkingDay?: string;
  expectedEndsemDate?: string;
  saturdayRule?: CalendarSaturdayRule;
  departmentId?: string | null;
  viewUserId?: string | null;
  viewUserLabel?: string;
  defaultRecipientId?: string;
  initialMonth?: string;
  onSelectDateForEvent?: (isoDate: string) => void;
  onJumpToNotifications?: () => void;
}) {
  const { profile } = useSession();
  const [month, setMonth] = useState(() => initialMonth || new Date().toISOString().slice(0, 7));
  const [meetings, setMeetings] = useState<CalendarMeetingItem[]>([]);
  const [contacts, setContacts] = useState<ContactOption[]>([]);
  const [myBusyDays, setMyBusyDays] = useState<BusyDayItem[]>([]);
  const [recipientBusyDays, setRecipientBusyDays] = useState<BusyDayItem[]>([]);
  const [recipientSessionEvents, setRecipientSessionEvents] = useState<CalendarOverlayEvent[]>([]);
  const [recipientMeetings, setRecipientMeetings] = useState<CalendarMeetingItem[]>([]);
  const [facultySessionEvents, setFacultySessionEvents] = useState<CalendarOverlayEvent[]>([]);
  const [loadedCal, setLoadedCal] = useState<{
    first_working_day?: string;
    last_working_day?: string;
    expected_endsem_date?: string | null;
    saturday_rule?: CalendarSaturdayRule;
    events: CalendarOverlayEvent[];
  } | null>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [actionMode, setActionMode] = useState<'meeting_request' | 'meeting_scheduled' | 'notify'>(() =>
    defaultRecipientId ? 'meeting_scheduled' : 'meeting_request',
  );
  const [recipientId, setRecipientId] = useState(defaultRecipientId ?? '');
  const [meetingTitle, setMeetingTitle] = useState('');
  const [purpose, setPurpose] = useState('');
  const [busyReason, setBusyReason] = useState('Busy');
  const [timeStr, setTimeStr] = useState('10:30');
  const [duration, setDuration] = useState(30);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  const firstWorkingDay = firstWorkingDayProp ?? loadedCal?.first_working_day;
  const lastWorkingDay = lastWorkingDayProp ?? loadedCal?.last_working_day;
  const expectedEndsemDate = expectedEndsemDateProp ?? loadedCal?.expected_endsem_date ?? undefined;
  const saturdayRule = saturdayRuleProp ?? loadedCal?.saturday_rule ?? 'none';

  const rolesList = profile?.roles?.length ? profile.roles : profile?.role ? [profile.role] : [];
  const canBlockBusy = rolesList.some((r) => ['faculty', 'hod', 'dean', 'coe', 'vc', 'super_admin'].includes(r));
  const hasSuperiors = contacts.some((c) => c.relation === 'superior');
  const hasSubordinates = contacts.some((c) => c.relation === 'subordinate');
  const effectiveMode =
    actionMode === 'meeting_request' && !hasSuperiors && hasSubordinates
      ? 'meeting_scheduled'
      : actionMode !== 'meeting_request' && !hasSubordinates && hasSuperiors
        ? 'meeting_request'
        : actionMode;
  const baseEvents = eventsProp ?? loadedCal?.events ?? [];
  const syncedExtraEvents =
    facultySessionEvents.length > 0
      ? facultySessionEvents
      : effectiveMode === 'meeting_request'
        ? recipientSessionEvents
        : [];
  const events = [
    ...baseEvents,
    ...(extraEvents ?? []),
    ...syncedExtraEvents,
  ];
  const filteredContacts = contacts.filter((c) =>
    effectiveMode === 'meeting_request' ? c.relation === 'superior' : c.relation === 'subordinate',
  );
  const activeRecipient =
    filteredContacts.find((c) => c.id === recipientId)?.id ?? filteredContacts[0]?.id ?? '';

  const fetchCalendarData = useCallback(async () => {
    const targetUser = viewUserId || null;
    const [{ data: mData }, { data: cData, error: cErr }, { data: bData }, { data: fsData }] = await Promise.all([
      supabase.rpc('calendar_approved_meetings', targetUser ? { p_user_id: targetUser } : {}),
      supabase.rpc('list_hierarchy_contacts'),
      supabase.rpc('list_busy_days', targetUser ? { p_user_id: targetUser } : {}),
      targetUser
        ? supabase.rpc('faculty_calendar_sessions', { p_user_id: targetUser })
        : Promise.resolve({ data: [] as unknown[] }),
    ]);
    let calPayload: {
      first_working_day?: string;
      last_working_day?: string;
      expected_endsem_date?: string | null;
      saturday_rule?: CalendarSaturdayRule;
      events: CalendarOverlayEvent[];
    } | null = null;
    const effectiveDeptId = departmentIdProp ?? profile?.hod_department_id ?? profile?.department_id ?? null;
    if (eventsProp === undefined && profile?.institution_id) {
      let calQuery = supabase
        .from('academic_calendars')
        .select('id, first_working_day, last_working_day, expected_endsem_date, saturday_rule')
        .eq('approved', true)
        .eq('institution_id', profile.institution_id);
      if (effectiveDeptId) {
        calQuery = calQuery.eq('department_id', effectiveDeptId);
      }
      const { data: calRows } = await calQuery.limit(1);
      const calRow = (calRows?.[0] ?? null) as {
        id: string;
        first_working_day: string;
        last_working_day: string;
        expected_endsem_date: string | null;
        saturday_rule: CalendarSaturdayRule;
      } | null;
      if (calRow) {
        const { data: evRows } = await supabase
          .from('academic_calendar_events')
          .select('day, kind, event_type, label, no_attendance')
          .eq('calendar_id', calRow.id)
          .order('day');
        calPayload = {
          first_working_day: calRow.first_working_day,
          last_working_day: calRow.last_working_day,
          expected_endsem_date: calRow.expected_endsem_date,
          saturday_rule: calRow.saturday_rule,
          events: (evRows ?? []) as CalendarOverlayEvent[],
        };
      }
    }
    const sessEvents: CalendarOverlayEvent[] = Array.isArray(fsData)
      ? (fsData as Array<{ course_code: string; session_n: number; session_title: string; scheduled_date: string }>).map(
          (s) => ({
            day: s.scheduled_date,
            kind: 'academic_event',
            event_type: 'Lab',
            label: `${s.course_code} S${s.session_n}: ${s.session_title}`,
          }),
        )
      : [];
    let finalContacts = (cData ?? []) as ContactOption[];
    let finalContactsErr = cErr ? errorMessage(cErr.message) : '';
    if (finalContacts.length === 0 && profile?.role === 'student') {
      const { data: fbData, error: fbErr } = await supabase.rpc('student_list_course_faculty');
      if (!fbErr && Array.isArray(fbData) && fbData.length > 0) {
        finalContacts = fbData as ContactOption[];
        finalContactsErr = '';
      }
    }
    return {
      meetings: (mData ?? []) as CalendarMeetingItem[],
      contacts: finalContacts,
      contactsErr: finalContactsErr,
      busyDays: (bData ?? []) as BusyDayItem[],
      sessionEvents: sessEvents,
      calPayload,
    };
  }, [departmentIdProp, eventsProp, profile, viewUserId]);

  useEffect(() => {
    let cancelled = false;
    void fetchCalendarData().then((res) => {
      if (cancelled) return;
      setMeetings(res.meetings);
      setContacts(res.contacts);
      setMyBusyDays(res.busyDays);
      setFacultySessionEvents(res.sessionEvents);
      if (res.contactsErr) {
        setMsg({ text: res.contactsErr, ok: false });
      }
      if (res.calPayload) {
        setLoadedCal(res.calPayload);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [fetchCalendarData]);

  useEffect(() => {
    let cancelled = false;
    if (effectiveMode !== 'meeting_request' || !activeRecipient || viewUserId) {
      return;
    }
    void Promise.all([
      supabase.rpc('list_busy_days', { p_user_id: activeRecipient }),
      supabase.rpc('faculty_calendar_sessions', { p_user_id: activeRecipient }),
      supabase.rpc('calendar_approved_meetings', { p_user_id: activeRecipient }),
    ]).then(([bRes, sRes, mRes]) => {
      if (cancelled) return;
      if (Array.isArray(bRes.data)) {
        setRecipientBusyDays(bRes.data as BusyDayItem[]);
      }
      if (Array.isArray(sRes.data)) {
        setRecipientSessionEvents(
          (sRes.data as Array<{ course_code: string; session_n: number; session_title: string; scheduled_date: string }>).map(
            (s) => ({
              day: s.scheduled_date,
              kind: 'academic_event',
              event_type: 'Lab',
              label: `${s.course_code} S${s.session_n}: ${s.session_title}`,
            }),
          ),
        );
      } else {
        setRecipientSessionEvents([]);
      }
      if (Array.isArray(mRes.data)) {
        setRecipientMeetings(mRes.data as CalendarMeetingItem[]);
      } else {
        setRecipientMeetings([]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [effectiveMode, activeRecipient, viewUserId]);

  async function toggleBusyForSelectedDay() {
    if (!selectedDay) return;
    setBusy(true);
    setMsg(null);
    const { data, error } = await supabase.rpc('toggle_busy_day', {
      p_day: selectedDay,
      p_reason: busyReason.trim() || 'Busy',
    });
    setBusy(false);
    if (error) {
      setMsg({ text: errorMessage(error.message), ok: false });
      return;
    }
    const nowBusy = Boolean(data);
    setMsg({
      text: nowBusy
        ? `Marked ${selectedDay} as Busy. Incoming meeting requests on this day are blocked.`
        : `Removed Busy block on ${selectedDay}.`,
      ok: true,
    });
    const refreshed = await fetchCalendarData();
    setMyBusyDays(refreshed.busyDays);
  }

  async function submitMeetingFromDay(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDay || !activeRecipient || !meetingTitle.trim() || (effectiveMode !== 'notify' && !purpose.trim())) {
      setMsg({ text: 'Select a contact and enter required subject/purpose.', ok: false });
      return;
    }
    const target = filteredContacts.find((c) => c.id === activeRecipient);
    if (!target) return;
    const scheduledIso =
      effectiveMode === 'notify'
        ? null
        : new Date(`${selectedDay}T${timeStr || '10:30'}:00+05:30`).toISOString();

    setBusy(true);
    setMsg(null);
    const { error } = await supabase.rpc('send_hierarchy_message', {
      p_recipient_id: activeRecipient,
      p_kind: effectiveMode,
      p_title: meetingTitle.trim(),
      p_scheduled_at: scheduledIso,
      p_note: '',
      p_duration_minutes: duration,
      p_purpose: purpose.trim(),
    });
    setBusy(false);
    if (error) {
      setMsg({ text: errorMessage(error.message), ok: false });
      return;
    }
    setMeetingTitle('');
    setPurpose('');
    setMsg({
      text:
        effectiveMode === 'meeting_request'
          ? `Meeting request (${duration} min) sent to ${target.full_name} for ${selectedDay}.`
          : effectiveMode === 'meeting_scheduled'
            ? `Meeting scheduled (${duration} min) with ${target.full_name} on ${selectedDay}.`
            : `Notification sent to ${target.full_name}.`,
      ok: true,
    });
    const refreshed = await fetchCalendarData();
    setMeetings(refreshed.meetings);
  }

  function jumpNotifications() {
    if (onJumpToNotifications) {
      onJumpToNotifications();
      return;
    }
    const bell = document.querySelector<HTMLButtonElement>('button[aria-label^="Notifications"]');
    if (bell) {
      bell.scrollIntoView({ behavior: 'smooth', block: 'center' });
      bell.click();
    }
  }

  const dayMeetings = selectedDay
    ? meetings.filter((m) => m.scheduled_at.slice(0, 10) === selectedDay)
    : [];
  const dayEvents = selectedDay ? events.filter((ev) => ev.day === selectedDay) : [];
  const selectedDayBusy = selectedDay ? myBusyDays.find((b) => b.day === selectedDay) : undefined;
  const recipientBusyOnSelected =
    effectiveMode === 'meeting_request' && selectedDay
      ? recipientBusyDays.find((b) => b.day === selectedDay)
      : undefined;

  return (
    <Card
      title={title}
      actions={
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 6, maxWidth: '100%' }}>
          <button type="button" className="btn field-sm calendar-nav-btn" onClick={jumpNotifications}>
            Notifications
          </button>
          <button type="button" className="btn field-sm calendar-nav-btn" onClick={() => setMonth((m) => shiftMonth(m, -1))}>
            Prev
          </button>
          <span className="mono" style={{ fontSize: 12, minWidth: 64, textAlign: 'center' }}>
            {month}
          </span>
          <button type="button" className="btn field-sm calendar-nav-btn" onClick={() => setMonth((m) => shiftMonth(m, 1))}>
            Next
          </button>
        </div>
      }
    >
      <p style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>
        {viewUserLabel
          ? `Viewing ${viewUserLabel}'s calendar (scheduled labs, busy days & meetings). Click any date to schedule a meeting.`
          : 'Click any date to request or schedule a meeting (with purpose and duration), add an event, or view approved meetings.'}
      </p>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12, fontSize: 11 }}>
        {[
          { label: 'First/Last day', tone: 'first' },
          { label: 'End-sem', tone: 'endsem' },
          { label: 'Internal exam', tone: 'exam' },
          { label: 'Holiday / Leave', tone: 'holiday' },
          { label: 'Academic event', tone: 'academic' },
          { label: 'No-attendance', tone: 'noatt' },
          { label: 'Approved meeting', tone: 'meeting' },
          { label: 'Busy / Blocked', tone: 'busy' },
          { label: 'Sat off / Sun', tone: 'sathol' },
        ].map((item) => (
          <span key={item.label} className="cal-legend-pill" data-tone={item.tone}>
            {item.label}
          </span>
        ))}
      </div>

      <div className="calendar-grid">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d} className="cal-weekday-head">
            {d}
          </div>
        ))}
        {buildMonthGrid(month).map((iso, idx) => {
          if (!iso) {
            return <div key={`e-${idx}`} className="calendar-empty-cell" />;
          }
          const cellMeetings = [
            ...meetings.filter((m) => m.scheduled_at.slice(0, 10) === iso),
            ...(effectiveMode === 'meeting_request' && !viewUserId
              ? recipientMeetings.filter(
                  (rm) =>
                    rm.scheduled_at.slice(0, 10) === iso &&
                    !meetings.some((m) => m.id === rm.id),
                )
              : []),
          ];
          const cellEvents = events.filter((ev) => ev.day === iso);
          const cellBusy = myBusyDays.find((b) => b.day === iso);
          const cellRecBusy =
            effectiveMode === 'meeting_request' && !viewUserId
              ? recipientBusyDays.find((b) => b.day === iso)
              : undefined;
          const isSelected = selectedDay === iso;
          const isToday = iso === todayIso();
          const dow = new Date(`${iso}T00:00:00Z`).getUTCDay();
          const isSunday = dow === 0;
          const isSatHol = isSaturdayHolidayForRule(iso, saturdayRule);
          const inTerm = Boolean(firstWorkingDay && lastWorkingDay && iso >= firstWorkingDay && iso <= lastWorkingDay);
          const isFirst = firstWorkingDay === iso;
          const isLast = lastWorkingDay === iso;
          const isEndsem = expectedEndsemDate === iso;
          const hasNoAtt = cellEvents.some((e) => e.no_attendance);
          const hasExam = cellEvents.some((e) => e.kind === 'internal_exam');
          const hasHoliday = cellEvents.some(
            (e) => e.kind === 'regional_holiday' || e.kind === 'other_holiday' || e.kind === 'leave',
          );
          const hasAcademicEv = cellEvents.some((e) => e.kind === 'academic_event');
          const cellTone =
            cellBusy || cellRecBusy
              ? 'busy'
              : cellMeetings.length > 0
                ? 'meeting'
                : hasNoAtt
                  ? 'noatt'
                  : hasExam
                    ? 'exam'
                    : hasHoliday
                      ? 'holiday'
                      : hasAcademicEv
                        ? 'academic'
                        : isEndsem
                          ? 'endsem'
                          : isFirst || isLast
                            ? 'first'
                            : isSatHol
                              ? 'sathol'
                              : isSunday
                                ? 'sunday'
                                : inTerm
                                  ? 'term'
                                  : 'muted';
          return (
            <button
              key={iso}
              type="button"
              className={`calendar-cell${isSelected ? ' is-selected' : ''}${isToday ? ' is-today' : ''}`}
              data-tone={cellTone}
              onClick={() => {
                setSelectedDay(iso);
                setMsg(null);
              }}
            >
              <div className="cal-cell-head">
                <span className="cal-day-num mono">{Number(iso.slice(8, 10))}</span>
                {(isSunday || isSatHol) && cellEvents.length === 0 && cellMeetings.length === 0 && (
                  <span className="cal-weekend-tag">{isSunday ? 'Sun' : 'Sat off'}</span>
                )}
              </div>
              {isFirst && <span className="cal-pill" data-tone="first">First day</span>}
              {isLast && <span className="cal-pill" data-tone="first">Last day</span>}
              {isEndsem && <span className="cal-pill" data-tone="endsem">End-sem</span>}
              {cellEvents.map((ev, i) => {
                const evTone = ev.no_attendance
                  ? 'noatt'
                  : ev.kind === 'internal_exam'
                    ? 'exam'
                    : ev.kind === 'academic_event'
                      ? 'academic'
                      : 'holiday';
                return (
                  <span key={i} className="cal-pill calendar-cell-event" data-tone={evTone}>
                    {ev.event_type ? `${ev.event_type}: ` : ''}
                    {ev.label}
                    {ev.no_attendance ? ' (No-att.)' : ''}
                  </span>
                );
              })}
              {cellMeetings.map((mt) => (
                <span key={mt.id} className="cal-pill" data-tone="meeting">
                  {mt.title} ({mt.duration_minutes}m)
                </span>
              ))}
              {cellBusy && (
                <span className="cal-pill" data-tone="busy">
                  Blocked: {cellBusy.reason}
                </span>
              )}
              {!cellBusy && cellRecBusy && (
                <span className="cal-pill" data-tone="busy">
                  Recipient busy: {cellRecBusy.reason}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Mobile agenda list grouped by date (shown <= 640px instead of 7-column grid) */}
      <div className="calendar-mobile-agenda" aria-label="Monthly agenda">
        {(() => {
          const monthDates = buildMonthGrid(month).filter((iso): iso is string => Boolean(iso));
          const agendaDays = monthDates
            .map((iso) => {
              const dayEvs = events.filter((ev) => ev.day === iso);
              const dayMts = [
                ...meetings.filter((m) => m.scheduled_at.slice(0, 10) === iso),
                ...(effectiveMode === 'meeting_request' && !viewUserId
                  ? recipientMeetings.filter(
                      (rm) => rm.scheduled_at.slice(0, 10) === iso && !meetings.some((m) => m.id === rm.id),
                    )
                  : []),
              ];
              const busyDay = myBusyDays.find((b) => b.day === iso);
              const markers: string[] = [];
              if (firstWorkingDay === iso) markers.push('First working day');
              if (lastWorkingDay === iso) markers.push('Last working day');
              if (expectedEndsemDate === iso) markers.push('Expected end-sem');
              if (busyDay) markers.push(`Busy: ${busyDay.reason || 'Blocked'}`);
              return { iso, dayEvs, dayMts, markers };
            })
            .filter((d) => d.dayEvs.length > 0 || d.dayMts.length > 0 || d.markers.length > 0);

          if (agendaDays.length === 0) {
            return (
              <div style={{ fontSize: 13, color: 'var(--muted)', padding: '10px 0' }}>
                No scheduled events or meetings this month.
              </div>
            );
          }

          return agendaDays.map((d) => (
            <button
              key={d.iso}
              type="button"
              onClick={() => {
                setSelectedDay(d.iso);
                setMsg(null);
              }}
              style={{
                textAlign: 'left',
                padding: '10px 12px',
                borderRadius: 8,
                border: selectedDay === d.iso ? '2px solid #0A84FF' : '1px solid var(--border)',
                background: 'var(--surface)',
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div className="mono" style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)' }}>
                {d.iso}
              </div>
              {d.markers.map((mk) => (
                <div key={mk} style={{ fontSize: 12, color: '#047857', fontWeight: 600 }}>
                  {mk}
                </div>
              ))}
              {d.dayEvs.map((ev, i) => (
                <div key={`${d.iso}-ev-${i}`} style={{ fontSize: 12, color: 'var(--ink)' }}>
                  {ev.event_type ? `${ev.event_type}: ` : ''}
                  {ev.label}
                </div>
              ))}
              {d.dayMts.map((mt) => (
                <div key={mt.id} style={{ fontSize: 12, color: '#0F766E', fontWeight: 600 }}>
                  Meeting: {mt.title}
                </div>
              ))}
            </button>
          ));
        })()}
      </div>

      {selectedDay && (
        <div
          style={{
            marginTop: 14,
            padding: 14,
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <strong className="mono" style={{ fontSize: 13 }}>
              Selected date: {selectedDay}
            </strong>
            <div style={{ display: 'inline-flex', gap: 8 }}>
              {onSelectDateForEvent && (
                <button type="button" className="btn field-sm" onClick={() => onSelectDateForEvent(selectedDay)}>
                  Add academic event on {selectedDay}
                </button>
              )}
              <button type="button" className="btn field-sm" onClick={jumpNotifications}>
                Jump to notifications
              </button>
              <button type="button" className="btn field-sm" onClick={() => setSelectedDay(null)}>
                Close
              </button>
            </div>
          </div>

          {dayEvents.length > 0 && (
            <div style={{ fontSize: 12, color: '#9A3412' }}>
              <strong>Events:</strong>{' '}
              {dayEvents.map((e) => `${e.event_type ? `${e.event_type}: ` : ''}${e.label}`).join(' · ')}
            </div>
          )}

          {dayMeetings.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 12, fontWeight: 600 }}>Approved / scheduled meetings on {selectedDay}:</div>
              {dayMeetings.map((mt) => (
                <div key={mt.id} style={{ padding: 8, borderRadius: 6, background: 'var(--surface)', border: '1px solid var(--border)', fontSize: 12 }}>
                  <div>
                    <strong>{mt.title}</strong> · {formatDateTimeIst(mt.scheduled_at)} · <span className="mono">{mt.duration_minutes} min</span>
                  </div>
                  <div style={{ color: 'var(--muted)' }}>
                    With {mt.other_name} ({mt.other_role.toUpperCase()}) {mt.purpose ? `· Purpose: ${mt.purpose}` : ''}
                  </div>
                </div>
              ))}
            </div>
          )}

          {canBlockBusy && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', padding: 8, borderRadius: 6, background: 'var(--danger-tint, #FEE2E2)', border: '1px solid var(--danger, #DC2626)' }}>
              {selectedDayBusy ? (
                <>
                  <span style={{ fontSize: 12, color: '#B91C1C', fontWeight: 600 }}>
                    You blocked {selectedDay} as Busy ({selectedDayBusy.reason}) — incoming meeting requests are blocked.
                  </span>
                  <button type="button" className="btn field-sm" disabled={busy} onClick={() => void toggleBusyForSelectedDay()}>
                    Unblock Busy day
                  </button>
                </>
              ) : (
                <>
                  <input
                    className="field field-sm"
                    value={busyReason}
                    onChange={(e) => setBusyReason(e.target.value)}
                    placeholder="Reason (e.g. Lab Evaluation / Out of office)"
                    style={{ flex: '1 1 200px' }}
                  />
                  <button type="button" className="btn field-sm" disabled={busy} onClick={() => void toggleBusyForSelectedDay()}>
                    Block day as Busy
                  </button>
                </>
              )}
            </div>
          )}

          {contacts.length > 0 ? (
            <form onSubmit={submitMeetingFromDay} style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
                <label className="field-label">
                  Action
                  <select
                    className="field field-sm"
                    value={effectiveMode}
                    onChange={(e) => setActionMode(e.target.value as 'meeting_request' | 'meeting_scheduled' | 'notify')}
                  >
                    {hasSuperiors && <option value="meeting_request">Request meeting (Higher hierarchy)</option>}
                    {hasSubordinates && <option value="meeting_scheduled">Schedule meeting (Lower hierarchy)</option>}
                    {hasSubordinates && <option value="notify">Send notification (Lower hierarchy)</option>}
                  </select>
                </label>
                <label className="field-label" style={{ minWidth: 200 }}>
                  Recipient
                  <select className="field field-sm" value={activeRecipient} onChange={(e) => setRecipientId(e.target.value)}>
                    {filteredContacts.length === 0 ? (
                      <option value="">No eligible contacts</option>
                    ) : (
                      filteredContacts.map((c) => (
                        <option key={`${c.id}-${c.relation}`} value={c.id}>
                          {c.full_name} ({c.role.toUpperCase()})
                        </option>
                      ))
                    )}
                  </select>
                </label>
                <label className="field-label" style={{ flex: '1 1 160px' }}>
                  {effectiveMode === 'notify' ? 'Subject' : 'Meeting title'}
                  <input className="field field-sm" value={meetingTitle} onChange={(e) => setMeetingTitle(e.target.value)} placeholder="e.g. Lab doubt / Course review" />
                </label>
                {effectiveMode !== 'notify' && (
                  <>
                    <label className="field-label" style={{ flex: '1 1 180px' }}>
                      Purpose
                      <input className="field field-sm" value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="Reason / agenda" />
                    </label>
                    <label className="field-label">
                      Time (IST)
                      <input className="field field-sm mono" type="time" value={timeStr} onChange={(e) => setTimeStr(e.target.value)} />
                    </label>
                    <label className="field-label">
                      Duration
                      <select className="field field-sm" value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
                        {[15, 30, 45, 60, 90].map((m) => (
                          <option key={m} value={m}>
                            {m} min
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                <button type="submit" className="btn btn-primary field-sm" disabled={busy || !activeRecipient || Boolean(recipientBusyOnSelected)}>
                  {busy ? 'Sending…' : effectiveMode === 'meeting_request' ? 'Request' : effectiveMode === 'meeting_scheduled' ? 'Schedule' : 'Notify'}
                </button>
              </div>
              {recipientBusyOnSelected && (
                <div style={{ fontSize: 12, color: '#B45309', fontWeight: 600 }}>
                  This recipient has blocked {selectedDay} as Busy ({recipientBusyOnSelected.reason}). Meeting requests cannot be placed on this day.
                </div>
              )}
            </form>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--muted)', paddingTop: 6, borderTop: '1px solid var(--border)' }}>
              No hierarchy contacts available to schedule/request a meeting yet. Ensure migrations are pushed and Faculty / Dean / CoE / VC accounts exist in your institution.
            </div>
          )}

          {msg && (
            <div style={{ fontSize: 12, color: msg.ok ? '#0E5E52' : 'var(--bad)' }}>{msg.text}</div>
          )}
        </div>
      )}
    </Card>
  );
}
