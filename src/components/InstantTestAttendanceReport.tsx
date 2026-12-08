import { PrintableReportFrame } from './DigitalReportFooter';
import { formatShortIst, formatTimeOnlyIst } from '../lib/format';
import { formatDurationSec, type QuestionTimingEntry } from '../lib/logic/instantProgress';
import type { Course } from '../lib/types';

function printBadgeStyle(tone: 'good' | 'bad' | 'warn' | 'neutral') {
  const palette = {
    good: { color: '#166534', background: '#f0fdf4', borderColor: '#86efac' },
    bad: { color: '#991b1b', background: '#fef2f2', borderColor: '#fca5a5' },
    warn: { color: '#92400e', background: '#fffbeb', borderColor: '#fcd34d' },
    neutral: { color: '#334155', background: '#f8fafc', borderColor: '#cbd5e1' },
  }[tone];
  return {
    display: 'inline-block',
    padding: '2px 7px',
    borderRadius: 4,
    border: `1px solid ${palette.borderColor}`,
    background: palette.background,
    color: palette.color,
    fontSize: 10.5,
    fontWeight: 600,
    lineHeight: 1.35,
    whiteSpace: 'nowrap' as const,
  };
}

export interface AttendanceReportRow {
  student_id: string;
  prn: string;
  student_name: string;
  batch_name: string;
  attendance_status: string;
  started_at: string | null;
  submitted_at: string | null;
  attempt_status_label?: string;
  attempt_status_tone?: 'good' | 'bad' | 'warn' | 'neutral';
  first_active_at?: string | null;
  last_active_at?: string | null;
  question_timings?: QuestionTimingEntry[];
}

export function InstantTestAttendanceReport({
  universityName,
  departmentName,
  facultyName,
  course,
  testTopic,
  testCode,
  conductedAt,
  generatedAt,
  rows,
}: {
  universityName: string;
  departmentName: string;
  facultyName: string;
  course: Course;
  testTopic: string;
  testCode: string;
  conductedAt: string;
  generatedAt: string;
  rows: readonly AttendanceReportRow[];
}) {
  const total = rows.length;
  const presentCount = rows.filter((r) => r.attendance_status === 'present').length;
  const absentCount = rows.filter((r) => r.attendance_status === 'absent').length;
  const pendingCount = total - presentCount - absentCount;
  const submittedCount = rows.filter((r) => Boolean(r.submitted_at)).length;
  const attendancePct = total > 0 ? Math.round((presentCount * 1000) / total) / 10 : 0;

  return (
    <PrintableReportFrame
      facultyName={facultyName}
      timestamp={generatedAt}
      universityName={universityName}
      officialTitle="Official Assessment Attendance Report"
      officialSubtitle={`Department of ${departmentName} · ${course.code} ${course.title}`}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: 8,
            padding: 10,
            border: '1px solid var(--border)',
            borderRadius: 6,
            fontSize: 12.5,
          }}
        >
          <div>
            <span style={{ color: 'var(--muted)' }}>Assessment:</span>{' '}
            <strong>{testTopic}</strong> (<span className="mono">{testCode}</span>)
          </div>
          <div>
            <span style={{ color: 'var(--muted)' }}>Conducted:</span>{' '}
            <span className="mono">{conductedAt}</span>
          </div>
          <div>
            <span style={{ color: 'var(--muted)' }}>Course:</span>{' '}
            <span className="mono">{course.code}</span> · {course.semester} ({course.academic_year})
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 8 }}>
          <div style={{ padding: 10, border: '1px solid var(--border)', borderRadius: 6 }}>
            <div style={{ fontSize: 11, color: 'var(--muted)' }}>TOTAL STUDENTS</div>
            <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{total}</div>
          </div>
          <div style={{ padding: 10, border: '1px solid var(--border)', borderRadius: 6 }}>
            <div style={{ fontSize: 11, color: 'var(--muted)' }}>PRESENT</div>
            <div className="mono" style={{ fontSize: 18, fontWeight: 700, color: '#16a34a' }}>{presentCount}</div>
          </div>
          <div style={{ padding: 10, border: '1px solid var(--border)', borderRadius: 6 }}>
            <div style={{ fontSize: 11, color: 'var(--muted)' }}>ABSENT</div>
            <div className="mono" style={{ fontSize: 18, fontWeight: 700, color: '#dc2626' }}>{absentCount}</div>
          </div>
          {pendingCount > 0 ? (
            <div style={{ padding: 10, border: '1px solid var(--border)', borderRadius: 6 }}>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>PENDING</div>
              <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{pendingCount}</div>
            </div>
          ) : null}
          <div style={{ padding: 10, border: '1px solid var(--border)', borderRadius: 6 }}>
            <div style={{ fontSize: 11, color: 'var(--muted)' }}>ATTENDANCE %</div>
            <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{attendancePct}%</div>
          </div>
          <div style={{ padding: 10, border: '1px solid var(--border)', borderRadius: 6 }}>
            <div style={{ fontSize: 11, color: 'var(--muted)' }}>SUBMITTED</div>
            <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{submittedCount}</div>
          </div>
        </div>

        {rows.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--muted)', padding: 12 }}>
            No participants recorded for this assessment.
          </div>
        ) : (
          <div className="printable-table-wrap" style={{ width: '100%', overflowX: 'auto' }}>
            <table className="compact-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10.5 }}>
              <thead>
                <tr>
                  <th style={{ width: 22 }}>#</th>
                  <th>Student</th>
                  <th>Attendance</th>
                  <th>Status</th>
                  <th>First / Last active</th>
                  <th>Time per Q</th>
                  <th>Submitted (IST)</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, idx) => (
                  <tr key={r.student_id} style={{ verticalAlign: 'top' }}>
                    <td className="mono" style={{ fontSize: 10 }}>{idx + 1}</td>
                    <td>
                      <div className="mono" style={{ fontSize: 10, color: '#475569' }}>
                        {r.prn}{r.batch_name ? ` · ${r.batch_name}` : ''}
                      </div>
                      <div style={{ fontWeight: 600, fontSize: 10.5 }}>{r.student_name}</div>
                    </td>
                    <td>
                      <span
                        style={printBadgeStyle(
                          r.attendance_status === 'present'
                            ? 'good'
                            : r.attendance_status === 'absent'
                              ? 'bad'
                              : 'warn',
                        )}
                      >
                        {r.attendance_status === 'present'
                          ? 'Present'
                          : r.attendance_status === 'absent'
                            ? 'Absent'
                            : 'Pending'}
                      </span>
                    </td>
                    <td>
                      {r.attempt_status_label ? (
                        <span style={printBadgeStyle(r.attempt_status_tone ?? 'neutral')}>
                          {r.attempt_status_label}
                        </span>
                      ) : (
                        <span style={printBadgeStyle('neutral')}>Not started</span>
                      )}
                    </td>
                    <td className="mono" style={{ fontSize: 10, whiteSpace: 'nowrap' }}>
                      {r.first_active_at || r.started_at ? (
                        <>
                          <div>1st: {formatShortIst(r.first_active_at ?? r.started_at)}</div>
                          <div style={{ color: '#475569' }}>
                            Last: {formatShortIst(r.last_active_at ?? r.submitted_at ?? r.started_at)}
                          </div>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="mono" style={{ fontSize: 10 }}>
                      {!r.question_timings || r.question_timings.length === 0 ? (
                        <span style={{ color: '#64748b' }}>—</span>
                      ) : (
                        r.question_timings.map((qt) => (
                          <div key={qt.idx} style={{ marginBottom: 2 }}>
                            <div>
                              <strong>Q{qt.idx + 1}:</strong>{' '}
                              {qt.durationSec !== null
                                ? formatDurationSec(qt.durationSec)
                                : qt.startedAt && !r.submitted_at
                                  ? 'In progress'
                                  : '—'}
                            </div>
                            {qt.startedAt ? (
                              <div style={{ color: '#475569', whiteSpace: 'nowrap' }}>
                                {formatTimeOnlyIst(qt.startedAt)}
                                {qt.endedAt ? ` → ${formatTimeOnlyIst(qt.endedAt)}` : ''}
                              </div>
                            ) : null}
                          </div>
                        ))
                      )}
                    </td>
                    <td className="mono" style={{ fontSize: 10, whiteSpace: 'nowrap' }}>
                      {r.submitted_at ? formatShortIst(r.submitted_at) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </PrintableReportFrame>
  );
}
