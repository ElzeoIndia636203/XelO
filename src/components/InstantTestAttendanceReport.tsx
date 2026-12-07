import { Chip } from './ui';
import { PrintableReportFrame } from './DigitalReportFooter';
import { formatDateTimeIst } from '../lib/format';
import type { Course } from '../lib/types';

export interface AttendanceReportRow {
  student_id: string;
  prn: string;
  student_name: string;
  batch_name: string;
  attendance_status: string;
  started_at: string | null;
  submitted_at: string | null;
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
          <table className="compact-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr>
                <th>#</th>
                <th>PRN</th>
                <th>Student Name</th>
                <th>Batch</th>
                <th>Attendance</th>
                <th>Started (IST)</th>
                <th>Submitted (IST)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, idx) => (
                <tr key={r.student_id}>
                  <td className="mono">{idx + 1}</td>
                  <td className="mono">{r.prn}</td>
                  <td>{r.student_name}</td>
                  <td>{r.batch_name || '—'}</td>
                  <td>
                    <Chip
                      tone={
                        r.attendance_status === 'present'
                          ? 'good'
                          : r.attendance_status === 'absent'
                            ? 'bad'
                            : 'warn'
                      }
                    >
                      {r.attendance_status}
                    </Chip>
                  </td>
                  <td className="mono" style={{ fontSize: 11 }}>
                    {r.started_at ? formatDateTimeIst(r.started_at) : '—'}
                  </td>
                  <td className="mono" style={{ fontSize: 11 }}>
                    {r.submitted_at ? formatDateTimeIst(r.submitted_at) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </PrintableReportFrame>
  );
}
