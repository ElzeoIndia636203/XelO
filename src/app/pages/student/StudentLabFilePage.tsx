import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Card, Chip, Empty, ErrorNote, ErrorState, Loading, Skeleton } from '../../../components/ui';
import { DigitalReportFooter } from '../../../components/DigitalReportFooter';
import { loadCourseData, computeReport, type ComputedStudentReportRow } from '../../../lib/api/report';
import { computeStudentPerformanceAnalysis, normalizeMarkingScheme } from '../../../lib/logic/markingScheme';
import { errorMessage } from '../../../lib/errors';
import { formatDateIst, formatDateTimeIst, formatTimeIst } from '../../../lib/format';
import { useLoad } from '../../../lib/hooks';
import {
  generateVerificationToken,
  qrSvgData,
  sha256HexClient,
  verificationCode,
} from '../../../lib/logic/qr';
import { studentQueryKeys } from '../../../lib/queryClient';
import { useSession } from '../../../lib/session';
import { fetchAll, rpc, supabase } from '../../../lib/supabase';
import type { Course, CourseOutcome, Department, Enrollment, Profile, School } from '../../../lib/types';
import { StudentShell } from './StudentShell';

interface LabFileMeta {
  institutionName: string;
  schoolName: string;
  departmentName: string;
  facultyName: string;
  course: Course;
  outcomes: readonly CourseOutcome[];
  row: ComputedStudentReportRow;
}

function LabFileDocument({
  meta,
  backLink,
  backLabel,
}: {
  meta: LabFileMeta;
  backLink?: string;
  backLabel?: string;
}) {
  const [openProgramKeys, setOpenProgramKeys] = useState<Set<string>>(() => new Set());
  const [verifToken, setVerifToken] = useState<string>('');
  const [revokeMsg, setRevokeMsg] = useState<string | null>(null);
  const { course, outcomes, row } = meta;
  const generatedAt = formatDateTimeIst(new Date().toISOString());
  const roll = row.student.roll_no ?? '—';
  const verifyId = verificationCode(course.code, row.student.roll_no ?? '', row.student.id);
  const siteBase = (import.meta.env.VITE_SITE_URL || window.location.origin).replace(/\/+$/, '');

  useEffect(() => {
    let cancelled = false;
    const tok = generateVerificationToken();
    void (async () => {
      try {
        const tokenHash = await sha256HexClient(tok);
        await rpc('issue_lab_file_verification', {
          p_course_id: course.id,
          p_student_id: row.student.id,
          p_token_hash: tokenHash,
        });
        if (!cancelled) setVerifToken(tok);
      } catch {
        if (!cancelled) setVerifToken('');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [course.id, row.student.id]);

  const verifyUrl = verifToken ? `${siteBase}/app/verify?t=${encodeURIComponent(verifToken)}` : `${siteBase}/app/verify`;
  const qr = qrSvgData(verifyUrl);

  const allProgramKeys = row.programs
    .filter((p) => Boolean(p.submission?.code))
    .map((p) => `${p.sessionId}:${p.questionId}`);
  const allOpen =
    allProgramKeys.length > 0 && allProgramKeys.every((k) => openProgramKeys.has(k));

  function toggleAll() {
    if (allOpen) {
      setOpenProgramKeys(new Set());
    } else {
      setOpenProgramKeys(new Set(allProgramKeys));
    }
  }

  function toggleOne(key: string) {
    setOpenProgramKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const r = course.rubric;
  const rubricComponents = [
    { name: `Attendance (${r.att} per session)`, earned: row.rubricTotals.att, max: row.sessions.filter((s) => s.conducted).length * r.att },
    { name: `Pre-test (${r.pre} per session)`, earned: row.rubricTotals.pre, max: row.sessions.filter((s) => s.conducted).length * r.pre },
    { name: `Post-test (${r.post} per session)`, earned: row.rubricTotals.post, max: row.sessions.filter((s) => s.conducted).length * r.post },
    { name: `Visible test cases (${r.vis} per session)`, earned: row.rubricTotals.vis, max: row.sessions.filter((s) => s.conducted).length * r.vis },
    { name: `Hidden test cases (${r.hid} per session)`, earned: row.rubricTotals.hid, max: row.sessions.filter((s) => s.conducted).length * r.hid },
    { name: `Viva (${r.viva} per session)`, earned: row.rubricTotals.viva, max: row.sessions.filter((s) => s.conducted).length * r.viva },
  ];

  return (
    <div className="st-stack-lg">
      <div className="no-print st-labfile-toolbar">
        <div>
          <h1 className="st-labfile-h1">Lab file · {course.code}</h1>
          <div className="st-muted-sm">
            As of today. The final file is issued after the last working day and is needed to appear for the final practical.
          </div>
        </div>

        <div className="st-row-wrap">
          {backLink ? (
            <Link className="btn field-sm" to={backLink}>
              {backLabel ?? 'Back'}
            </Link>
          ) : null}
          {backLink ? (
            <button
              type="button"
              className="btn field-sm"
              onClick={async () => {
                setRevokeMsg(null);
                try {
                  await rpc('revoke_lab_file_verifications', {
                    p_course_id: course.id,
                    p_student_id: row.student.id,
                  });
                  setRevokeMsg('Previous verification QR links revoked.');
                } catch (err) {
                  setRevokeMsg(errorMessage(err));
                }
              }}
            >
              Revoke QR links
            </button>
          ) : null}
          <button type="button" className="btn field-sm" onClick={toggleAll}>
            {allOpen ? 'Hide all code' : 'Show all code'}
          </button>
          <button type="button" className="btn btn-primary field-sm" onClick={() => window.print()}>
            Download PDF
          </button>
        </div>
      </div>
      {revokeMsg ? (
        <div className="no-print st-labfile-toolbar st-muted-sm" role="status">
          {revokeMsg}
        </div>
      ) : null}

      {/* Page 1: Title page */}
      <section className="lab-file-page st-labfile-page st-labfile-titlepage" aria-label="Title page">
        <div className="st-labfile-inst">{meta.institutionName}</div>
        <div className="st-labfile-dept">
          {meta.schoolName}
          <br />
          Department of {meta.departmentName}
        </div>

        <div className="st-labfile-rec-title">Laboratory Record</div>
        <div className="st-labfile-course">
          {course.code} · {course.title}
        </div>
        <div className="st-labfile-ltpc">
          L-T-P-C {course.ltpc} · Semester {course.semester} · Academic year {course.academic_year}
        </div>

        <table className="st-labfile-meta-table">
          <tbody>
            <tr>
              <td className="st-labfile-meta-k">Name</td>
              <td className="st-labfile-meta-v">{row.student.full_name}</td>
            </tr>
            <tr>
              <td className="st-labfile-meta-k">Roll number</td>
              <td className="mono st-labfile-meta-v">{roll}</td>
            </tr>
            <tr>
              <td className="st-labfile-meta-k">Class and batch</td>
              <td className="st-labfile-meta-v">
                {course.section} · {row.batch?.name ?? 'Batch'}
              </td>
            </tr>
            <tr>
              <td className="st-labfile-meta-k">Faculty in-charge</td>
              <td className="st-labfile-meta-v">{meta.facultyName}</td>
            </tr>
          </tbody>
        </table>

        <div className="st-mt-auto st-full-w" style={{ fontFamily: 'var(--font-sans)' }}>
          <DigitalReportFooter
            facultyName={meta.facultyName}
            timestamp={generatedAt}
            universityName={meta.institutionName}
            inlineOnly
          />
        </div>
      </section>

      {/* Page 2: Declaration */}
      <section className="lab-file-page st-labfile-page st-labfile-decl-page" aria-label="Declaration">
        <div className="st-labfile-decl-title">Declaration</div>
        <p className="st-labfile-decl-body">
          I, {row.student.full_name} (roll number {roll}), declare that every program recorded in this laboratory record is my own original work, written by me during the scheduled lab sessions. I have not copied code from other students or other sources, have not used AI tools to generate the code, and have not been involved in any act of indiscipline during the course. I submit this record for my appearance in the final laboratory practical examination of {course.code} {course.title}.
        </p>

        <div className="st-labfile-cert-box">
          <div className="st-stack-sm">
            <div>
              <div style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase' }}>Internal marks</div>
              <div className="mono" style={{ fontSize: 34, fontWeight: 600 }}>
                {row.internalPct} <span style={{ fontSize: 16, color: 'var(--muted)' }}>/ 100</span>
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase' }}>Attendance</div>
              <div className="mono" style={{ fontSize: 22 }}>{row.attendancePct}%</div>
            </div>
            <div className="mono st-muted-sm" >
              Verification code {verifyId}
            </div>
            <div className="no-print">
              <Link to={`/verify/${course.id}/${row.student.id}`} className="st-text-12">
                Open verification link
              </Link>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
            <svg
              width="132"
              height="132"
              viewBox={`0 0 ${qr.size} ${qr.size}`}
              role="img"
              aria-label={`QR code to verify ${verifyId}`}
              shapeRendering="crispEdges"
            >
              <rect width={qr.size} height={qr.size} fill="#FFFFFF" />
              <path d={qr.path} fill="#141413" />
            </svg>
            <div className="st-muted-sm">Scan to verify on XeIO</div>
          </div>
        </div>

        <div style={{ marginTop: 'auto', width: '100%' }}>
          <DigitalReportFooter
            facultyName={meta.facultyName}
            timestamp={generatedAt}
            universityName={meta.institutionName}
            inlineOnly
          />
        </div>
      </section>

      {/* Page 3: Index */}
      <section className="lab-file-page st-labfile-page st-stack-md" aria-label="Index">
        <div className="st-labfile-section-title">Index</div>

        <div className="st-overflow-x">
          <table className="responsive-table st-text-12" >
            <thead>
              <tr>
                <th>#</th>
                <th>Title</th>
                <th>Scheduled</th>
                <th>Status</th>
                <th className="st-num">Att</th>
                <th className="st-num">Pre</th>
                <th className="st-num">Post</th>
                <th className="st-num">Vis</th>
                <th className="st-num">Hid</th>
                <th className="st-num">Viva</th>
              </tr>
            </thead>
            <tbody>
              {row.sessions.map((s) => (
                <tr key={s.session.id}>
                  <td data-label="#" className="mono">{s.session.n}</td>
                  <td data-label="Title">{s.session.topic}</td>
                  <td data-label="Scheduled" className="mono st-text-12" >
                    {s.session.scheduled_date ? formatDateIst(s.session.scheduled_date) : '—'}
                  </td>
                  <td data-label="Status">
                    <Chip
                      tone={
                        !s.conducted
                          ? 'neutral'
                          : s.attendance === 'absent'
                            ? 'bad'
                            : s.hidTotal > 0 && s.hidPassed >= s.hidTotal
                              ? 'good'
                              : 'warn'
                      }
                    >
                      {!s.conducted
                        ? 'Pending'
                        : s.attendance === 'absent'
                          ? 'Absent'
                          : s.hidTotal > 0 && s.hidPassed >= s.hidTotal
                            ? 'Passed'
                            : 'Submitted'}
                    </Chip>
                  </td>
                  <td data-label="Att" className="mono st-num" >{s.conducted ? s.breakdown.att : '—'}</td>
                  <td data-label="Pre" className="mono st-num" >{s.conducted ? s.breakdown.pre : '—'}</td>
                  <td data-label="Post" className="mono st-num" >{s.conducted ? s.breakdown.post : '—'}</td>
                  <td data-label="Vis" className="mono st-num" >{s.conducted ? s.breakdown.vis : '—'}</td>
                  <td data-label="Hid" className="mono st-num" >{s.conducted ? s.breakdown.hid : '—'}</td>
                  <td data-label="Viva" className="mono st-num" >{s.conducted ? s.breakdown.viva : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <table className="responsive-table st-text-13" >
          <thead>
            <tr>
              <th>Rubric component</th>
              <th className="st-num">Earned / Out of</th>
            </tr>
          </thead>
          <tbody>
            {rubricComponents.map((rb) => (
              <tr key={rb.name}>
                <td data-label="Rubric component">{rb.name}</td>
                <td data-label="Earned / Out of" className="mono st-num" >
                  {rb.earned} / {rb.max}
                </td>
              </tr>
            ))}
            <tr className="st-bold">
              <td data-label="Summary">Total (scaled from {row.rubricTotals.total} / {row.rubricTotals.outOf})</td>
              <td data-label="Internal / 100" className="mono st-num" >
                {row.internalPct} / 100
              </td>
            </tr>
          </tbody>
        </table>

        {(() => {
          const scheme = normalizeMarkingScheme(course.marking_scheme, []);
          const coCodeById = new Map(outcomes.map((o) => [o.id, o.code]));
          const coScoresPct = Array.from(row.coInternal.entries()).map(([coKey, pct]) => ({
            coCode: coCodeById.get(coKey) ?? coKey,
            pct,
          }));
          const perf = computeStudentPerformanceAnalysis({
            scheme,
            avgSessionOutOf100: row.internalPct,
            attendancePct: row.attendancePct,
            coScoresPct,
            endsemPct: row.endsemPct,
          });
          return (
            <div style={{ marginTop: 18, padding: 14, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-subtle)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                <strong style={{ fontSize: 14 }}>Performance Card &amp; Strength Analysis</strong>
                <span className="mono" style={{ fontSize: 13, fontWeight: 700 }}>
                  Final: {perf.totalObtained} / {perf.totalMax} ({perf.overallPct}%)
                </span>
              </div>
              <table className="responsive-table st-text-13" style={{ marginBottom: 10 }}>
                <thead>
                  <tr>
                    <th>Assessment component</th>
                    <th className="st-num">Marks</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td data-label="Component">Lab internals (scaled from all experiments)</td>
                    <td data-label="Marks" className="mono st-num">{perf.labInternalsObtained} / {perf.labInternalsMax}</td>
                  </tr>
                  <tr>
                    <td data-label="Component">Internal coding exams (CO-wise FAs)</td>
                    <td data-label="Marks" className="mono st-num">{perf.internalTestsObtained} / {perf.internalTestsMax}</td>
                  </tr>
                  <tr>
                    <td data-label="Component">Model exam</td>
                    <td data-label="Marks" className="mono st-num">{perf.modelObtained} / {perf.modelMax}</td>
                  </tr>
                  <tr>
                    <td data-label="Component">End-semester (test cases {perf.endsemTestMax} + viva {perf.endsemVivaMax})</td>
                    <td data-label="Marks" className="mono st-num">
                      {row.endsemPct !== null
                        ? `${perf.endsemTestObtained} + ${perf.endsemVivaObtained} / ${perf.endsemTestMax + perf.endsemVivaMax}`
                        : `Pending / ${perf.endsemTestMax + perf.endsemVivaMax}`}
                    </td>
                  </tr>
                </tbody>
              </table>
              <div style={{ fontSize: 12.5 }}>
                <strong>Strengths &amp; analysis:</strong>
                <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                  {perf.strengthHighlights.map((h, i) => (
                    <li key={i}>{h}</li>
                  ))}
                </ul>
              </div>
            </div>
          );
        })()}

        <div style={{ marginTop: 'auto', width: '100%' }}>
          <DigitalReportFooter
            facultyName={meta.facultyName}
            timestamp={generatedAt}
            universityName={meta.institutionName}
            inlineOnly
          />
        </div>
      </section>

      {/* Page 4: Record of submitted programs */}
      <section className="lab-file-page st-labfile-page st-stack-sm" aria-label="Record of submitted programs">
        <div className="st-labfile-section-title">Record of submitted programs</div>
        <div className="st-labfile-subnote">
          Final submission for each question. Hidden test cases are shown as passed or pending only.
        </div>

        <div className="st-overflow-x">
          <table className="st-text-12">
            <thead>
              <tr>
                <th>Session</th>
                <th>Program</th>
                <th>Submitted</th>
                <th className="st-num">Visible</th>
                <th className="st-num">Hidden</th>
                <th>Status</th>
                <th className="no-print" />
              </tr>
            </thead>
            <tbody>
              {row.programs.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', color: 'var(--muted)', padding: 14 }}>
                    No lab program submissions recorded yet.
                  </td>
                </tr>
              ) : (
                row.programs.map((prog) => {
                  const k = `${prog.sessionId}:${prog.questionId}`;
                  const sub = prog.submission;
                  const passedAll = sub && sub.hidden_total > 0 && sub.hidden_passed >= sub.hidden_total;
                  const open = openProgramKeys.has(k);

                  return (
                    <tr key={k}>
                      <td className="mono">S{prog.sessionNumber}</td>
                      <td>
                        <div>{prog.questionTitle}</div>
                        {open && sub?.code ? (
                          <pre
                            className="mono"
                            style={{
                              marginTop: 8,
                              padding: 10,
                              background: 'var(--surface-alt)',
                              border: '1px solid var(--border-soft)',
                              borderRadius: 4,
                              fontSize: 11,
                              whiteSpace: 'pre-wrap',
                            }}
                          >
                            {sub.code}
                          </pre>
                        ) : null}
                      </td>
                      <td className="mono" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                        {sub ? `${formatTimeIst(sub.created_at)} · ${sub.lang}` : '—'}
                      </td>
                      <td className="mono st-num" >
                        {sub ? `${sub.visible_passed}/${sub.visible_total}` : '—'}
                      </td>
                      <td className="mono st-num" >
                        {sub ? `${sub.hidden_passed}/${sub.hidden_total}` : '—'}
                      </td>
                      <td>
                        <Chip tone={passedAll ? 'good' : sub ? 'warn' : 'neutral'}>
                          {passedAll ? 'Passed' : sub ? 'Pending' : 'None'}
                        </Chip>
                      </td>
                      <td className="no-print st-num" >
                        {sub?.code ? (
                          <button type="button" className="btn field-sm" onClick={() => toggleOne(k)}>
                            {open ? 'Hide code' : 'Show code'}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <DigitalReportFooter
          facultyName={meta.facultyName}
          timestamp={generatedAt}
          universityName={meta.institutionName}
        />
      </section>
    </div>
  );
}

async function fetchMetaForStudent(
  courseId: string,
  studentId: string,
  selfOnly = false,
  studentProfile?: Profile | null,
): Promise<LabFileMeta> {
  const ds = await loadCourseData(
    courseId,
    selfOnly ? { studentId, studentProfile: studentProfile ?? undefined } : undefined,
  );
  const rep = computeReport(ds);
  const row = rep.rows.find((r) => r.student.id === studentId);
  if (!row) throw new Error('not_found');

  const [deptRes, facRes] = await Promise.all([
    supabase.from('departments').select('*').eq('id', ds.course.department_id).maybeSingle<Department>(),
    supabase.from('profiles').select('id, full_name').eq('id', ds.course.faculty_id).maybeSingle<Pick<Profile, 'id' | 'full_name'>>(),
  ]);
  const schoolRes = deptRes.data
    ? await supabase.from('schools').select('*').eq('id', deptRes.data.school_id).maybeSingle<School>()
    : { data: null };

  return {
    institutionName: ds.institution.name,
    schoolName: schoolRes.data?.name ?? 'School of Engineering and Technology',
    departmentName: deptRes.data?.name ?? 'Computer Science and Engineering',
    facultyName: facRes.data?.full_name ?? 'Course Faculty',
    course: ds.course,
    outcomes: ds.outcomes,
    row,
  };
}

export function StudentLabFilePage() {
  const { profile } = useSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedCourseId = searchParams.get('course') ?? '';
  const uid = profile?.id ?? '';

  const {
    data,
    isLoading: loading,
    error: queryError,
    refetch,
  } = useQuery({
    queryKey: studentQueryKeys.labFile(uid, requestedCourseId),
    enabled: Boolean(uid),
    queryFn: async () => {
      const enrollments = await fetchAll<Enrollment>((from, to) =>
        supabase.from('enrollments').select('*').eq('student_id', uid).range(from, to),
      );
      const courseIds = Array.from(new Set(enrollments.map((e) => e.course_id)));
      if (courseIds.length === 0) {
        return { courses: [] as Course[], meta: null as LabFileMeta | null };
      }
      const courses = await fetchAll<Course>((from, to) =>
        supabase.from('courses').select('*').in('id', courseIds).range(from, to),
      );
      const targetId =
        courses.find((c) => c.id === requestedCourseId)?.id ?? courses[0]?.id ?? '';
      if (!targetId) return { courses, meta: null as LabFileMeta | null };
      const meta = await fetchMetaForStudent(targetId, uid, true, profile);
      return { courses, meta };
    },
  });
  const error = queryError ? errorMessage(queryError) : null;

  return (
    <StudentShell activeTab="file">
      {loading && !data ? <Skeleton variant="table" rows={5} label="Building your lab file…" /> : null}
      {error ? <ErrorState message={error} onRetry={() => void refetch()} /> : null}
      {data && !data.meta ? (
        <Empty title="No courses enrolled yet" body="Join a course using your batch class code on Home." />
      ) : null}
      {data && data.courses.length > 1 ? (
        <div className="no-print" style={{ maxWidth: 780, margin: '0 auto 14px' }}>
          <Card>
            <label className="field-label">
              Course lab file
              <select
                className="field field-sm"
                value={data.meta?.course.id ?? ''}
                onChange={(e) => setSearchParams({ course: e.target.value })}
              >
                {data.courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} · {c.title}
                  </option>
                ))}
              </select>
            </label>
          </Card>
        </div>
      ) : null}
      {data?.meta ? <LabFileDocument meta={data.meta} /> : null}
    </StudentShell>
  );
}

export function FacultyStudentLabFilePage() {
  const { courseId, studentId } = useParams<{ courseId: string; studentId: string }>();

  const { data, loading, error } = useLoad(async () => {
    if (!courseId || !studentId) throw new Error('not_found');
    return fetchMetaForStudent(courseId, studentId);
  }, [courseId, studentId]);

  return (
    <main style={{ minHeight: '100dvh', padding: '24px 20px', background: 'var(--paper)' }}>
      {loading && !data ? <Loading label="Loading student lab file…" /> : null}
      {error ? <ErrorNote message={errorMessage(new Error(error))} /> : null}
      {data ? (
        <LabFileDocument
          meta={data}
          backLink={`/faculty/c/${data.course.id}/reports`}
          backLabel="Back to reports"
        />
      ) : null}
    </main>
  );
}
