import { useState, type ReactNode } from 'react';
import { Banner, Card, Chip } from '../../components/ui';
import {
  TIMETABLE_DAYS,
  timetableCellKey,
  type SectionTimetableRecord,
} from '../../lib/logic/staffProfile';

function statusBadge(status: SectionTimetableRecord['status']): {
  label: string;
  tone: 'good' | 'warn' | 'bad' | 'neutral';
} {
  if (status === 'approved') return { label: 'Approved by HOD', tone: 'good' };
  if (status === 'sent') return { label: 'Pending HOD approval', tone: 'warn' };
  if (status === 'declined') return { label: 'Declined by HOD', tone: 'bad' };
  return { label: 'Draft', tone: 'neutral' };
}

export function TimetableGridCard({
  id,
  title,
  timetables,
  mergeMatchingSlots = false,
  emptyMessage,
  actionsExtra,
}: {
  id?: string;
  title: string;
  timetables: readonly SectionTimetableRecord[];
  mergeMatchingSlots?: boolean;
  emptyMessage: string;
  actionsExtra?: ReactNode;
}) {
  const [selectedId, setSelectedId] = useState<string>('');
  const active =
    timetables.find((t) => t.id === selectedId) ?? timetables[0] ?? null;

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
  const todayDayName = dayNames[new Date().getDay()] ?? 'Mon';
  const badge = active ? statusBadge(active.status) : null;

  return (
    <section id={id} aria-label={title}>
      <Card
        title={title}
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {timetables.length > 1 ? (
              <select
                className="field field-sm"
                aria-label="Select timetable section"
                value={active?.id ?? ''}
                onChange={(e) => setSelectedId(e.target.value)}
              >
                {timetables.map((tt) => (
                  <option key={tt.id} value={tt.id}>
                    {tt.class_label || 'Section'} ({tt.status})
                  </option>
                ))}
              </select>
            ) : null}
            {active ? <Chip tone="neutral">{active.class_label}</Chip> : null}
            {badge ? <Chip tone={badge.tone}>{badge.label}</Chip> : null}
            {actionsExtra}
          </div>
        }
        flush={Boolean(active)}
      >
        {!active ? (
          <div style={{ fontSize: 13, color: 'var(--muted)', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <span>{emptyMessage}</span>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {active.status === 'declined' && active.hod_remark ? (
              <div style={{ padding: '10px 14px 0' }}>
                <Banner tone="err">HOD remark: {active.hod_remark}</Banner>
              </div>
            ) : null}
            <div style={{ overflowX: 'auto' }}>
              <table className="responsive-table">
                <thead>
                  <tr>
                    <th>Day</th>
                    {(active.periods ?? []).map((p) => (
                      <th key={p.periodNo}>
                        <div>{p.label}</div>
                        <div className="mono" style={{ fontSize: 11, fontWeight: 400, color: 'var(--muted)' }}>
                          {p.startTime} – {p.endTime}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {TIMETABLE_DAYS.map((day) => {
                    const isToday = day === todayDayName;
                    return (
                      <tr
                        key={day}
                        style={isToday ? { background: 'rgba(13, 148, 136, 0.08)' } : undefined}
                      >
                        <td data-label="Day" className="mono">
                          <strong>{day}</strong>
                          {isToday ? (
                            <span style={{ marginLeft: 6, fontSize: 10, color: 'var(--teal)', fontWeight: 700 }}>
                              TODAY
                            </span>
                          ) : null}
                        </td>
                        {(active.periods ?? []).map((p) => {
                          const key = timetableCellKey(day, p.periodNo);
                          const matchedEntry = mergeMatchingSlots
                            ? timetables
                                .map((tt) => ({
                                  slot: tt.entries?.[key],
                                  facultyName: tt.faculty_name,
                                }))
                                .find((x) => x.slot && x.slot.subject?.trim())
                            : {
                                slot: active.entries?.[key],
                                facultyName: active.faculty_name,
                              };
                          const slot = matchedEntry?.slot;
                          return (
                            <td
                              key={p.periodNo}
                              data-label={`${p.label} (${p.startTime}-${p.endTime})`}
                            >
                              {slot && slot.subject?.trim() ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                  <strong style={{ fontSize: 12 }}>{slot.subject}</strong>
                                  <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                                    {[
                                      slot.kind ? slot.kind.toUpperCase() : '',
                                      slot.roomOrBatch,
                                      mergeMatchingSlots ? matchedEntry?.facultyName : '',
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </div>
                                </div>
                              ) : (
                                <span style={{ color: 'var(--muted)' }}>—</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Card>
    </section>
  );
}
