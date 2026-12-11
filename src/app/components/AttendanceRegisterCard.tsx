import { useMemo, useState } from 'react';
import { Card, Chip, Kpis } from '../../components/ui';
import { downloadCsv } from '../../lib/csv';
import { formatDateIst } from '../../lib/format';
import {
  buildOverallAttendanceRegister,
  buildOverallRegisterTableData,
  LOW_ATTENDANCE_ALERT_THRESHOLD_PCT,
  type RegisterCellMark,
} from '../../lib/logic/classAttendance';
import { buildTableXlsx } from '../../lib/logic/xlsxExport';
import type { AttendanceRow, Batch, Enrollment, Profile, SessionRow, SessionRunRow } from '../../lib/types';

export interface AttendanceRegisterCardProps {
  courseCode: string;
  courseTitle?: string;
  batches: readonly Batch[];
  sessions: readonly SessionRow[];
  enrollments: readonly Pick<Enrollment, 'student_id' | 'batch_id'>[];
  profiles: readonly Pick<Profile, 'id' | 'full_name' | 'roll_no' | 'email'>[];
  sessionRuns: readonly Pick<SessionRunRow, 'id' | 'session_id' | 'batch_id' | 'attendance_done'>[];
  attendance: readonly Pick<AttendanceRow, 'session_run_id' | 'student_id' | 'state'>[];
  minThresholdPct?: number;
  initialBatchFilterId?: string | 'all';
  /** When true, omits duplicate print trigger button (parent Course File frame prints everything). */
  embeddedInCourseFile?: boolean;
  onPrintPdf?: () => void;
}

function shortDayMonth(isoDate: string | null): string {
  if (!isoDate) return 'Plan';
  const formatted = formatDateIst(isoDate);
  if (formatted === '—') return 'Plan';
  // formatDateIst produces e.g. "02 Dec 2026" -> compact "02 Dec"
  const parts = formatted.split(' ');
  return parts.length >= 2 ? `${parts[0]} ${parts[1]}` : formatted;
}

function markCellStyle(mark: RegisterCellMark): {
  bg: string;
  color: string;
  border: string;
} {
  if (mark === 'P') {
    return { bg: '#DCFCE7', color: '#15803D', border: '#BBF7D0' };
  }
  if (mark === 'L') {
    return { bg: '#FEF3C7', color: '#B45309', border: '#FDE68A' };
  }
  if (mark === 'A') {
    return { bg: '#FEE2E2', color: '#B91C1C', border: '#FECACA' };
  }
  return { bg: 'transparent', color: 'var(--muted)', border: 'transparent' };
}

export function AttendanceRegisterCard({
  courseCode,
  courseTitle,
  batches,
  sessions,
  enrollments,
  profiles,
  sessionRuns,
  attendance,
  minThresholdPct = LOW_ATTENDANCE_ALERT_THRESHOLD_PCT,
  initialBatchFilterId = 'all',
  embeddedInCourseFile = false,
  onPrintPdf,
}: AttendanceRegisterCardProps) {
  const [batchFilterId, setBatchFilterId] = useState<string | 'all'>(initialBatchFilterId);
  const [statusFilter, setStatusFilter] = useState<'all' | 'low75'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const resolvedBatchFilter =
    batchFilterId === 'all' || batches.some((b) => b.id === batchFilterId)
      ? batchFilterId
      : 'all';

  const register = useMemo(
    () =>
      buildOverallAttendanceRegister({
        batches,
        sessions,
        enrollments,
        profiles,
        sessionRuns,
        attendance,
        batchFilterId: resolvedBatchFilter,
        minThresholdPct,
      }),
    [batches, sessions, enrollments, profiles, sessionRuns, attendance, resolvedBatchFilter, minThresholdPct],
  );

  const visibleRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return register.rows.filter((r) => {
      if (statusFilter === 'low75' && !r.belowThreshold) return false;
      if (q) {
        const hay = `${r.rollNo} ${r.fullName} ${r.batchName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [register.rows, statusFilter, searchQuery]);

  const activeBatchLabel =
    resolvedBatchFilter === 'all'
      ? `All batches (${batches.length})`
      : batches.find((b) => b.id === resolvedBatchFilter)?.name ?? 'Batch';

  function handleDownloadCsv() {
    const { headers, rows } = buildOverallRegisterTableData(register);
    const suffix =
      resolvedBatchFilter === 'all'
        ? 'all-batches'
        : (batches.find((b) => b.id === resolvedBatchFilter)?.name ?? 'batch')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-');
    downloadCsv(`${courseCode}-${suffix}-attendance-register.csv`, headers, rows);
  }

  function handleDownloadXlsx() {
    const { headers, rows } = buildOverallRegisterTableData(register);
    const colWidths = [
      7,
      16,
      26,
      12,
      ...register.sessions.map(() => 10),
      10,
      10,
      13,
      14,
    ];
    const bytes = buildTableXlsx('Attendance Register', headers, rows, colWidths);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${courseCode}-attendance-register.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Kpis
        items={[
          {
            label: `Enrolled students (${activeBatchLabel})`,
            value: String(register.totalStudents),
          },
          {
            label: 'Sessions conducted',
            value: `${register.conductedSessionsCount}/${register.sessions.length}`,
          },
          {
            label: 'Class mean attendance',
            value: register.overallMeanPct !== null ? `${register.overallMeanPct}%` : '—',
          },
          {
            label: `Below ${minThresholdPct}% threshold`,
            value: String(register.belowThresholdCount),
          },
        ]}
      />

      <Card
        title={`Conventional Attendance Register · ${courseCode}${courseTitle ? ` (${courseTitle})` : ''}`}
        actions={
          <div className="no-print" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <select
              className="field field-sm"
              aria-label="Filter register by batch"
              value={resolvedBatchFilter}
              onChange={(e) => setBatchFilterId(e.target.value)}
            >
              <option value="all">All batches ({batches.length})</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.class_code})
                </option>
              ))}
            </select>

            <input
              type="search"
              className="field field-sm"
              style={{ width: 170 }}
              placeholder="Search roll or name..."
              aria-label="Search students in register"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />

            <button
              type="button"
              className={`btn field-sm ${statusFilter === 'low75' ? 'btn-primary' : ''}`}
              onClick={() => setStatusFilter((prev) => (prev === 'low75' ? 'all' : 'low75'))}
            >
              &lt; {minThresholdPct}% ({register.belowThresholdCount})
            </button>

            <button type="button" className="btn field-sm" onClick={handleDownloadCsv}>
              Register CSV
            </button>

            <button type="button" className="btn field-sm" onClick={handleDownloadXlsx}>
              Register Excel
            </button>

            {!embeddedInCourseFile ? (
              <button
                type="button"
                className="btn btn-teal field-sm"
                onClick={() => (onPrintPdf ? onPrintPdf() : window.print())}
              >
                Download PDF
              </button>
            ) : null}
          </div>
        }
        flush
      >
        <div
          style={{
            padding: '10px 14px',
            borderBottom: '1px solid var(--border-soft)',
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            fontSize: 12,
            color: 'var(--muted)',
          }}
        >
          <span>
            Register initialized from approved batches &amp; session plan ({register.sessions.length} planned
            sessions). Confirmed session attendance updates cells automatically.
          </span>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="mono">
              <strong style={{ color: '#15803D' }}>P</strong> Present
            </span>
            <span className="mono">
              <strong style={{ color: '#B45309' }}>L</strong> Late
            </span>
            <span className="mono">
              <strong style={{ color: '#B91C1C' }}>A</strong> Absent
            </span>
            <span className="mono">— Planned</span>
          </div>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
            <thead>
              <tr>
                <th
                  style={{
                    position: 'sticky',
                    left: 0,
                    zIndex: 2,
                    background: 'var(--surface)',
                    minWidth: 42,
                    textAlign: 'center',
                    borderRight: '1px solid var(--border-soft)',
                  }}
                >
                  Sl.
                </th>
                <th
                  style={{
                    position: 'sticky',
                    left: 42,
                    zIndex: 2,
                    background: 'var(--surface)',
                    minWidth: 118,
                    borderRight: '1px solid var(--border-soft)',
                  }}
                >
                  Roll No
                </th>
                <th
                  style={{
                    position: 'sticky',
                    left: 160,
                    zIndex: 2,
                    background: 'var(--surface)',
                    minWidth: 175,
                    borderRight: '2px solid var(--border)',
                  }}
                >
                  Student Name
                </th>
                {resolvedBatchFilter === 'all' ? (
                  <th style={{ minWidth: 82 }}>Batch</th>
                ) : null}
                {register.sessions.map((s) => (
                  <th
                    key={s.sessionId}
                    title={`S${s.n}: ${s.topic}${s.scheduledDate ? ` · ${s.scheduledDate}` : ''}`}
                    style={{
                      textAlign: 'center',
                      minWidth: 52,
                      padding: '6px 4px',
                      borderRight: '1px solid var(--border-soft)',
                    }}
                  >
                    <div className="mono" style={{ fontWeight: 700, fontSize: 11 }}>
                      S{s.n}
                    </div>
                    <div style={{ fontSize: 10, fontWeight: 400, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                      {shortDayMonth(s.scheduledDate)}
                    </div>
                    {s.confirmedBatches > 0 ? (
                      <div
                        style={{
                          margin: '2px auto 0',
                          width: 16,
                          height: 2,
                          borderRadius: 2,
                          background: 'var(--good, #16A34A)',
                        }}
                      />
                    ) : null}
                  </th>
                ))}
                <th style={{ textAlign: 'right', minWidth: 68, borderLeft: '2px solid var(--border)' }}>
                  Attended
                </th>
                <th style={{ textAlign: 'right', minWidth: 74 }}>Conducted</th>
                <th style={{ textAlign: 'right', minWidth: 68 }}>Att %</th>
                <th style={{ minWidth: 100 }}>Eligibility</th>
              </tr>
            </thead>
            <tbody>
              {register.sessions.length === 0 || visibleRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={
                      register.sessions.length + (resolvedBatchFilter === 'all' ? 8 : 7)
                    }
                    style={{ textAlign: 'center', padding: 20, color: 'var(--muted)' }}
                  >
                    {register.rows.length === 0
                      ? 'No enrolled students found in the selected batch yet.'
                      : 'No students match the active filter.'}
                  </td>
                </tr>
              ) : (
                visibleRows.map((row) => (
                  <tr key={row.studentId}>
                    <td
                      className="mono"
                      style={{
                        position: 'sticky',
                        left: 0,
                        zIndex: 1,
                        background: 'var(--surface)',
                        textAlign: 'center',
                        color: 'var(--muted)',
                        borderRight: '1px solid var(--border-soft)',
                      }}
                    >
                      {row.slNo}
                    </td>
                    <td
                      className="mono"
                      style={{
                        position: 'sticky',
                        left: 42,
                        zIndex: 1,
                        background: 'var(--surface)',
                        borderRight: '1px solid var(--border-soft)',
                        fontSize: 11,
                      }}
                    >
                      {row.rollNo}
                    </td>
                    <td
                      style={{
                        position: 'sticky',
                        left: 160,
                        zIndex: 1,
                        background: 'var(--surface)',
                        fontWeight: 500,
                        borderRight: '2px solid var(--border)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {row.fullName}
                    </td>
                    {resolvedBatchFilter === 'all' ? (
                      <td style={{ fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                        {row.batchName}
                      </td>
                    ) : null}
                    {row.cells.map((cell) => {
                      const st = markCellStyle(cell.mark);
                      return (
                        <td
                          key={cell.sessionId}
                          style={{
                            textAlign: 'center',
                            padding: '4px 3px',
                            borderRight: '1px solid var(--border-soft)',
                          }}
                        >
                          <span
                            className="mono"
                            style={{
                              display: 'inline-block',
                              minWidth: 22,
                              padding: '1px 4px',
                              borderRadius: 4,
                              fontWeight: cell.mark === '—' ? 400 : 700,
                              fontSize: 11,
                              background: st.bg,
                              color: st.color,
                              border: `1px solid ${st.border}`,
                            }}
                          >
                            {cell.mark}
                          </span>
                        </td>
                      );
                    })}
                    <td
                      className="mono"
                      style={{
                        textAlign: 'right',
                        fontWeight: 600,
                        borderLeft: '2px solid var(--border)',
                      }}
                    >
                      {row.attendedCount}
                    </td>
                    <td className="mono" style={{ textAlign: 'right', color: 'var(--muted)' }}>
                      {row.conductedCount}
                    </td>
                    <td
                      className="mono"
                      style={{
                        textAlign: 'right',
                        fontWeight: 700,
                        color:
                          row.attendancePct === null
                            ? 'var(--muted)'
                            : row.belowThreshold
                              ? 'var(--bad, #B91C1C)'
                              : 'var(--good, #15803D)',
                      }}
                    >
                      {row.attendancePct !== null ? `${row.attendancePct}%` : '—'}
                    </td>
                    <td>
                      {row.attendancePct === null ? (
                        <span style={{ fontSize: 11, color: 'var(--muted)' }}>Pending</span>
                      ) : row.belowThreshold ? (
                        <Chip tone="bad">&lt;{minThresholdPct}% Risk</Chip>
                      ) : (
                        <Chip tone="good">Eligible</Chip>
                      )}
                    </td>
                  </tr>
                ))
              )}

              {visibleRows.length > 0 ? (
                <tr
                  style={{
                    background: 'var(--surface-alt)',
                    fontWeight: 600,
                    borderTop: '2px solid var(--border)',
                  }}
                >
                  <td
                    colSpan={3}
                    style={{
                      position: 'sticky',
                      left: 0,
                      zIndex: 1,
                      background: 'var(--surface-alt)',
                      borderRight: '2px solid var(--border)',
                      fontSize: 11,
                    }}
                  >
                    TOTAL PRESENT / MARKED ({visibleRows.length} shown)
                  </td>
                  {resolvedBatchFilter === 'all' ? <td /> : null}
                  {register.sessions.map((s) => (
                    <td
                      key={s.sessionId}
                      className="mono"
                      style={{
                        textAlign: 'center',
                        fontSize: 10,
                        borderRight: '1px solid var(--border-soft)',
                        color: s.markedCount > 0 ? 'var(--ink)' : 'var(--muted)',
                      }}
                    >
                      {s.markedCount > 0 ? `${s.presentCount + s.lateCount}/${s.markedCount}` : '—'}
                    </td>
                  ))}
                  <td
                    colSpan={2}
                    className="mono"
                    style={{ textAlign: 'right', borderLeft: '2px solid var(--border)', fontSize: 11 }}
                  >
                    {register.conductedSessionsCount} sessions
                  </td>
                  <td className="mono" style={{ textAlign: 'right', fontSize: 11 }}>
                    {register.overallMeanPct !== null ? `${register.overallMeanPct}%` : '—'}
                  </td>
                  <td style={{ fontSize: 11 }}>
                    {register.belowThresholdCount > 0 ? (
                      <span style={{ color: 'var(--bad, #B91C1C)' }}>
                        {register.belowThresholdCount} risk
                      </span>
                    ) : (
                      <span style={{ color: 'var(--good, #15803D)' }}>All ≥{minThresholdPct}%</span>
                    )}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
