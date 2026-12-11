import { useMemo } from 'react';
import { formatDateIst, formatDateTimeIst, formatTimeIst } from '../../lib/format';
import type { ComputedCourseReport, CourseReportDataset } from '../../lib/api/report';
import { buildOverallAttendanceRegister, LOW_ATTENDANCE_ALERT_THRESHOLD_PCT } from '../../lib/logic/classAttendance';
import { markingSchemeTotal, normalizeMarkingScheme, scaleLabInternals } from '../../lib/logic/markingScheme';

export interface CourseFilePreviewModalProps {
  open: boolean;
  onClose: () => void;
  dataset: CourseReportDataset;
  report: ComputedCourseReport;
  facultyName: string;
  internalSummary: string;
  bosSuggestions: string;
  overallSummary: string;
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  if (items.length === 0) return [];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export function CourseFilePreviewModal({
  open,
  onClose,
  dataset,
  report,
  facultyName,
  internalSummary,
  bosSuggestions,
  overallSummary,
}: CourseFilePreviewModalProps) {
  const { course, institution, outcomes, coPoMap, batches, enrollments, sessions, questions, sessionQuestions, approvals } =
    dataset;

  const register = useMemo(
    () =>
      buildOverallAttendanceRegister({
        batches,
        sessions,
        enrollments,
        profiles: dataset.students,
        sessionRuns: dataset.sessionRuns,
        attendance: dataset.attendance,
        batchFilterId: 'all',
        minThresholdPct: institution.min_attendance_pct ?? LOW_ATTENDANCE_ALERT_THRESHOLD_PCT,
      }),
    [batches, sessions, enrollments, dataset.students, dataset.sessionRuns, dataset.attendance, institution.min_attendance_pct],
  );

  const scheme = useMemo(
    () => normalizeMarkingScheme(course.marking_scheme, outcomes),
    [course.marking_scheme, outcomes],
  );

  if (!open) return null;

  const generatedStamp = formatDateTimeIst(new Date().toISOString());
  const sessionChunks = chunkArray(register.sessions, 10);
  const coOutcomeById = new Map(outcomes.map((o) => [o.id, o]));
  const questionById = new Map(questions.map((q) => [q.id, q]));
  const endsemQuestions = questions.filter((q) => q.kind === 'endsem' && q.status === 'approved');
  const poCodes = Array.from(new Set(coPoMap.map((m) => m.po_code))).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
  const coPoLevelMap = new Map(coPoMap.map((m) => [`${m.co_id}::${m.po_code}`, m.level]));
  const batchEnrCount = new Map<string, number>();
  for (const e of enrollments) {
    batchEnrCount.set(e.batch_id, (batchEnrCount.get(e.batch_id) ?? 0) + 1);
  }

  // Exact logical A4 page plan so the Index Page numbers match each detail page 1:1.
  // Page 1: Cover Page
  // Page 2: Index Page
  // Page 3: Section 1 (Course Details) & Section 2 (CO-PO/PSO Mapping)
  // Page 4: Section 3 (Session Plan) & Section 4A (Actual Log)
  // Page 5..: Section 4B (Attendance Register chunks - 10 sessions per sheet, or 1 sheet if <= 10)
  // Next: Section 5 (Rubric) & Section 6 (Lab Questions)
  // Next: Section 7 (Mark List) & Section 8 (Internal CO Attainment)
  // Next: Section 9 (Internal Summary) & Section 10 (BoS Suggestions) & Section 11 (End-Sem Questions) & Section 12 (End-Sem Marks)
  // Next: Section 13 (Overall & PO Attainment) & Section 14 (Overall Summary & Verification)
  const registerPageCount = Math.max(1, sessionChunks.length);
  const sec1Page = 3;
  const sec2Page = 3;
  const sec3Page = 4;
  const sec4Page = 4;
  const sec5Page = 5 + registerPageCount;
  const sec6Page = sec5Page;
  const sec7Page = sec5Page + 1;
  const sec8Page = sec7Page + 1;
  const sec9Page = sec8Page + 1;
  const sec10Page = sec9Page;
  const sec11Page = sec9Page;
  const sec12Page = sec9Page + 1;
  const sec13Page = sec12Page;
  const sec14Page = sec12Page + 1;
  const totalPages = sec14Page;

  const sectionPageMap = new Map<number, string>([
    [1, `${sec1Page}`],
    [2, `${sec2Page}`],
    [3, `${sec3Page}`],
    [4, registerPageCount > 1 ? `${sec4Page}–${4 + registerPageCount}` : `${sec4Page}–5`],
    [5, `${sec5Page}`],
    [6, `${sec6Page}`],
    [7, `${sec7Page}`],
    [8, `${sec8Page}`],
    [9, `${sec9Page}`],
    [10, `${sec10Page}`],
    [11, `${sec11Page}`],
    [12, `${sec12Page}`],
    [13, `${sec13Page}`],
    [14, `${sec14Page}`],
  ]);

  const effectiveInternalSummary =
    internalSummary.trim() ||
    (report.rows.length > 0
      ? `Internal assessment across ${report.conductedSessions.length} conducted session(s) recorded a class mean of ${report.internalMean}% (SD ${report.internalSd}) with ${report.coInternal.filter((c) => c.attained).length}/${report.coInternal.length} COs attaining the ${institution.attainment_threshold_pct}% benchmark.`
      : 'Internal assessment summary will auto-populate once lab sessions are conducted.');

  const effectiveBosSuggestions =
    bosSuggestions.trim() ||
    report.gaps.join(' ');

  const effectiveOverallSummary =
    overallSummary.trim() ||
    (report.hasEndsem
      ? `Combined internal (40%) + end-semester (60%) CO attainment stands at ${report.overallAttainment.pct}% (Level L${report.overallAttainment.level}).`
      : 'Overall course summary will finalize after end-semester practical evaluation is completed.');

  const scaledLab = scaleLabInternals(report.internalMean, scheme.lab_internals_marks);
  const hodPlanApproved = course.plan_status === 'approved';
  const rTotal =
    course.rubric.att +
    course.rubric.pre +
    course.rubric.post +
    course.rubric.vis +
    course.rubric.hid +
    course.rubric.viva;

  const pageHeader = (pageNo: number, sectionLabel: string) => (
    <div className="cf-running-head">
      <span>{institution.name} · NBA / NAAC Course File</span>
      <span className="mono">{course.code} · {sectionLabel}</span>
      <span className="mono">Page {pageNo} of {totalPages}</span>
    </div>
  );

  const pageFooter = (pageNo: number) => (
    <div className="cf-running-foot">
      <span>Digitally generated by {facultyName} on {generatedStamp} in XeIO (Elzeo)</span>
      <span className="mono">Page {pageNo} / {totalPages}</span>
    </div>
  );

  return (
    <div
      className="cf-preview-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Course File Preview"
    >
      <style>{`
        .cf-preview-backdrop {
          position: fixed;
          inset: 0;
          z-index: 120;
          background: rgba(15, 23, 42, 0.78);
          backdrop-filter: blur(8px);
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }
        .cf-preview-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 12px 20px;
          background: #141413;
          color: #ffffff;
          border-bottom: 1px solid rgba(255, 255, 255, 0.14);
          flex-shrink: 0;
        }
        .cf-preview-scroll {
          flex: 1;
          overflow-y: auto;
          padding: 24px 16px 48px;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 24px;
        }
        .cf-page {
          width: 100%;
          max-width: 820px;
          min-height: 1060px;
          background: #ffffff;
          color: #141413;
          padding: 28px 34px;
          border-radius: 6px;
          box-shadow: 0 20px 60px rgba(0, 0, 0, 0.42);
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          gap: 18px;
          break-after: page;
          page-break-after: always;
        }
        .cf-page:last-child {
          break-after: auto;
          page-break-after: auto;
        }
        .cf-cover-border {
          border: 2px solid #141413;
          padding: 28px;
          flex: 1;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
        }
        .cf-running-head {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 10px;
          font-size: 11px;
          color: #55544f;
          padding-bottom: 8px;
          border-bottom: 1px solid #d9d6cc;
        }
        .cf-running-foot {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 10px;
          font-size: 10.5px;
          color: #6b6a63;
          padding-top: 8px;
          border-top: 1px solid #d9d6cc;
          margin-top: auto;
        }
        .cf-sec-title {
          font-size: 14px;
          font-weight: 700;
          color: #141413;
          border-left: 4px solid #0e5e52;
          padding-left: 10px;
          margin: 12px 0 8px;
          display: flex;
          justify-content: space-between;
          align-items: center;
        }
        .cf-table {
          width: 100%;
          border-collapse: collapse;
          font-size: 11.5px;
        }
        .cf-table th, .cf-table td {
          border: 1px solid #d9d6cc;
          padding: 5px 7px;
          text-align: left;
          vertical-align: top;
        }
        .cf-table th {
          background: #f5f4f0;
          font-weight: 600;
          color: #141413;
        }
        .cf-narrative-box {
          border: 1px solid #d9d6cc;
          background: #fbfaf7;
          border-radius: 4px;
          padding: 10px 12px;
          font-size: 12px;
          line-height: 1.55;
          white-space: pre-wrap;
        }
        @media print {
          @page { size: A4 portrait; margin: 10mm; }
          body * { visibility: hidden !important; }
          .cf-preview-backdrop, .cf-preview-backdrop * { visibility: visible !important; }
          .cf-preview-backdrop {
            position: static !important;
            inset: auto !important;
            background: #ffffff !important;
            backdrop-filter: none !important;
            overflow: visible !important;
          }
          .cf-preview-bar { display: none !important; }
          .cf-preview-scroll {
            padding: 0 !important;
            overflow: visible !important;
            gap: 0 !important;
          }
          .cf-page {
            box-shadow: none !important;
            border-radius: 0 !important;
            max-width: none !important;
            min-height: 268mm !important;
            padding: 8mm 10mm !important;
          }
        }
      `}</style>

      <div className="cf-preview-bar no-print">
        <div>
          <strong style={{ fontSize: 15 }}>
            Course File Preview · {course.code} ({course.title})
          </strong>
          <div style={{ fontSize: 12, color: '#cbd5e1' }}>
            Cover page, Index with dynamic page numbers ({totalPages} pages), and all 14 NBA/NAAC sections populated with live course data.
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn btn-primary field-sm" onClick={() => window.print()}>
            Print / Save as PDF
          </button>
          <button type="button" className="btn field-sm" onClick={onClose}>
            Close preview
          </button>
        </div>
      </div>

      <div className="cf-preview-scroll">
        {/* PAGE 1: COVER PAGE */}
        <article className="cf-page">
          <div className="cf-cover-border">
            <div style={{ textAlign: 'center', borderBottom: '1px solid #d9d6cc', paddingBottom: 18 }}>
              <div style={{ fontSize: 12, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#0e5e52', fontWeight: 700 }}>
                {institution.name}
              </div>
              <div style={{ fontSize: 13, color: '#55544f', marginTop: 4 }}>
                {course.programme} · Academic Year {course.academic_year}
              </div>
            </div>

            <div style={{ textAlign: 'center', padding: '32px 12px' }}>
              <div
                style={{
                  display: 'inline-block',
                  padding: '6px 16px',
                  border: '1px solid #141413',
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: '0.1em',
                  textTransform: 'uppercase',
                  marginBottom: 16,
                }}
              >
                Official Laboratory Course File (NBA / NAAC)
              </div>
              <h1 style={{ fontSize: 28, margin: '8px 0', lineHeight: 1.2 }}>
                {course.code} — {course.title}
              </h1>
              <p style={{ fontSize: 14, color: '#55544f', marginTop: 8 }}>
                Semester {course.semester} · Section {course.section} · L-T-P-C: {course.ltpc} ·{' '}
                {(course.course_category ?? 'regular').replace('_', ' ').toUpperCase()}
              </p>
            </div>

            <table className="cf-table" style={{ margin: '8px 0 18px' }}>
              <tbody>
                <tr>
                  <th style={{ width: '32%' }}>Course Coordinator / Faculty</th>
                  <td>{facultyName}</td>
                  <th style={{ width: '24%' }}>Course Plan Status</th>
                  <td>{hodPlanApproved ? 'Approved by HOD' : course.plan_status.toUpperCase()}</td>
                </tr>
                <tr>
                  <th>Enrolled Students / Batches</th>
                  <td className="mono">{report.rows.length} student(s) · {batches.length} batch(es)</td>
                  <th>Sessions Conducted</th>
                  <td className="mono">{report.conductedSessions.length} / {sessions.length}</td>
                </tr>
                <tr>
                  <th>Course Outcomes Mapped</th>
                  <td className="mono">{outcomes.length} COs · {coPoMap.length} PO/PSO links</td>
                  <th>Class Mean Attendance</th>
                  <td className="mono">
                    {register.overallMeanPct !== null ? `${register.overallMeanPct}%` : 'Pending runs'}
                  </td>
                </tr>
                <tr>
                  <th>Internal Class Mean</th>
                  <td className="mono">{report.rows.length > 0 ? `${report.internalMean}%` : '—'}</td>
                  <th>Generated On</th>
                  <td className="mono">{generatedStamp}</td>
                </tr>
              </tbody>
            </table>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 16, paddingTop: 18, borderTop: '1px solid #d9d6cc', fontSize: 12 }}>
              <div>
                <div style={{ fontWeight: 700 }}>{facultyName}</div>
                <div style={{ color: '#55544f' }}>Faculty / Course Coordinator</div>
              </div>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontWeight: 700 }}>{hodPlanApproved ? 'Verified' : 'Pending'}</div>
                <div style={{ color: '#55544f' }}>Head of Department</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontWeight: 700 }}>XeIO by Elzeo</div>
                <div style={{ color: '#55544f' }}>Page 1 of {totalPages}</div>
              </div>
            </div>
          </div>
        </article>

        {/* PAGE 2: INDEX / TABLE OF CONTENTS */}
        <article className="cf-page">
          <div>
            {pageHeader(2, 'Index')}
            <h2 style={{ fontSize: 18, margin: '12px 0 4px' }}>Index · Course File Contents</h2>
            <p style={{ fontSize: 12, color: '#55544f', marginBottom: 12 }}>
              Structured 14-section NBA / NAAC laboratory course file populated from live academic records.
            </p>
            <table className="cf-table">
              <thead>
                <tr>
                  <th style={{ width: 52, textAlign: 'center' }}>Sl.</th>
                  <th>Course File Section / Document Particulars</th>
                  <th style={{ width: 160 }}>Availability Status</th>
                  <th style={{ width: 88, textAlign: 'center' }}>Page No(s)</th>
                </tr>
              </thead>
              <tbody>
                {report.courseFileSections.map((sec) => (
                  <tr key={sec.n}>
                    <td className="mono" style={{ textAlign: 'center', fontWeight: 600 }}>
                      {sec.n}
                    </td>
                    <td style={{ fontWeight: 500 }}>{sec.title}</td>
                    <td>
                      <span
                        style={{
                          fontWeight: 600,
                          color: sec.ready ? '#0e5e52' : '#6b6a63',
                        }}
                      >
                        {sec.status}
                      </span>
                    </td>
                    <td className="mono" style={{ textAlign: 'center', fontWeight: 600 }}>
                      {sectionPageMap.get(sec.n) ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="cf-sec-title" style={{ marginTop: 20 }}>
              <span>Approval &amp; Verification Log</span>
            </div>
            <table className="cf-table">
              <thead>
                <tr>
                  <th>Workflow Stage</th>
                  <th>Decision</th>
                  <th>Remark</th>
                  <th>Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {approvals.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ color: '#6b6a63', textAlign: 'center' }}>
                      No formal approval actions recorded yet.
                    </td>
                  </tr>
                ) : (
                  approvals.slice(0, 6).map((a) => (
                    <tr key={a.id}>
                      <td className="mono">{a.object_type}</td>
                      <td style={{ fontWeight: 600 }}>{a.decision.toUpperCase()}</td>
                      <td>{a.remark || '—'}</td>
                      <td className="mono">{formatDateTimeIst(a.at)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {pageFooter(2)}
        </article>

        {/* PAGE 3: SECTION 1 (COURSE DETAILS) & SECTION 2 (CO-PO/PSO MAPPING) */}
        <article className="cf-page">
          <div>
            {pageHeader(sec1Page, 'Sections 1 & 2')}
            <div className="cf-sec-title">
              <span>1. Course Details &amp; Lab Batches</span>
              <span className="mono" style={{ fontSize: 11 }}>Page {sec1Page}</span>
            </div>
            <table className="cf-table">
              <tbody>
                <tr>
                  <th style={{ width: '22%' }}>Course Code</th>
                  <td className="mono">{course.code}</td>
                  <th style={{ width: '22%' }}>Course Title</th>
                  <td>{course.title}</td>
                </tr>
                <tr>
                  <th>Programme &amp; Year</th>
                  <td>{course.programme} · {course.academic_year}</td>
                  <th>Semester &amp; Section</th>
                  <td>Sem {course.semester} · {course.section}</td>
                </tr>
                <tr>
                  <th>L-T-P-C</th>
                  <td className="mono">{course.ltpc}</td>
                  <th>Languages Enabled</th>
                  <td className="mono">{(course.allowed_langs ?? []).join(', ').toUpperCase() || '—'}</td>
                </tr>
              </tbody>
            </table>

            <table className="cf-table" style={{ marginTop: 8 }}>
              <thead>
                <tr>
                  <th>Batch</th>
                  <th>Class Code</th>
                  <th>Slot &amp; Room</th>
                  <th>Handling Staff</th>
                  <th style={{ textAlign: 'right' }}>Students</th>
                </tr>
              </thead>
              <tbody>
                {batches.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: '#6b6a63' }}>
                      No batches configured yet.
                    </td>
                  </tr>
                ) : (
                  batches.map((b) => (
                    <tr key={b.id}>
                      <td style={{ fontWeight: 600 }}>{b.name}</td>
                      <td className="mono">{b.class_code}</td>
                      <td>{[b.slot, b.room].filter(Boolean).join(' · ') || '—'}</td>
                      <td>{b.staff || facultyName}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{batchEnrCount.get(b.id) ?? 0}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>

            <div className="cf-sec-title" style={{ marginTop: 14 }}>
              <span>2. Course Outcomes &amp; CO–PO/PSO Mapping</span>
              <span className="mono" style={{ fontSize: 11 }}>Page {sec2Page}</span>
            </div>
            <table className="cf-table">
              <thead>
                <tr>
                  <th style={{ width: 64 }}>CO</th>
                  <th style={{ width: 52, textAlign: 'center' }}>Unit</th>
                  <th style={{ width: 52, textAlign: 'center' }}>BTL</th>
                  <th>Course Outcome Statement</th>
                </tr>
              </thead>
              <tbody>
                {outcomes.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ textAlign: 'center', color: '#6b6a63' }}>
                      No course outcomes defined yet.
                    </td>
                  </tr>
                ) : (
                  outcomes.map((co) => (
                    <tr key={co.id}>
                      <td className="mono" style={{ fontWeight: 600 }}>{co.code}</td>
                      <td className="mono" style={{ textAlign: 'center' }}>U{co.unit}</td>
                      <td className="mono" style={{ textAlign: 'center' }}>L{co.btl}</td>
                      <td>{co.statement}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>

            {poCodes.length > 0 && outcomes.length > 0 ? (
              <table className="cf-table" style={{ marginTop: 8 }}>
                <thead>
                  <tr>
                    <th>CO \ PO</th>
                    {poCodes.map((po) => (
                      <th key={po} className="mono" style={{ textAlign: 'center' }}>{po}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {outcomes.map((co) => (
                    <tr key={co.id}>
                      <td className="mono" style={{ fontWeight: 600 }}>{co.code}</td>
                      {poCodes.map((po) => {
                        const lvl = coPoLevelMap.get(`${co.id}::${po}`);
                        return (
                          <td key={po} className="mono" style={{ textAlign: 'center' }}>
                            {lvl ? String(lvl) : '—'}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </div>
          {pageFooter(sec1Page)}
        </article>

        {/* PAGE 4: SECTION 3 (SESSION PLAN) & SECTION 4A (ACTUAL LOG) */}
        <article className="cf-page">
          <div>
            {pageHeader(sec3Page, 'Sections 3 & 4 (Session Plan & Actual Log)')}
            <div className="cf-sec-title">
              <span>3 &amp; 4. Planned Session Schedule vs. Actual Conducted Log</span>
              <span className="mono" style={{ fontSize: 11 }}>Page {sec3Page}</span>
            </div>
            <table className="cf-table">
              <thead>
                <tr>
                  <th style={{ width: 52 }}>Sess</th>
                  <th>Topic</th>
                  <th style={{ width: 56 }}>CO</th>
                  <th style={{ width: 46 }}>BTL</th>
                  <th style={{ width: 92 }}>Planned Date</th>
                  <th style={{ width: 70, textAlign: 'right' }}>Batches</th>
                  <th style={{ width: 92 }}>Status</th>
                  <th>Remarks</th>
                </tr>
              </thead>
              <tbody>
                {sessions.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ textAlign: 'center', color: '#6b6a63' }}>
                      No sessions planned yet.
                    </td>
                  </tr>
                ) : (
                  sessions.map((s) => {
                    const log = report.actualLogRows.find((r) => r.sessionNumber === s.n);
                    const co = s.co_id ? coOutcomeById.get(s.co_id) : null;
                    return (
                      <tr key={s.id}>
                        <td className="mono" style={{ fontWeight: 600 }}>S{s.n}</td>
                        <td>{s.topic}</td>
                        <td className="mono">{co?.code ?? '—'}</td>
                        <td className="mono">L{s.btl}</td>
                        <td className="mono">{s.scheduled_date ? formatDateIst(s.scheduled_date) : '—'}</td>
                        <td className="mono" style={{ textAlign: 'right' }}>{log?.batchesRun ?? 0}</td>
                        <td>{log?.status ?? s.status}</td>
                        <td style={{ color: '#55544f' }}>{log?.remark ?? '—'}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          {pageFooter(sec3Page)}
        </article>

        {/* PAGES 5..: SECTION 4B (CONVENTIONAL ATTENDANCE REGISTER CHUNKED FOR CLEAN A4 PRINT) */}
        {(sessionChunks.length > 0 ? sessionChunks : [[]]).map((colsChunk, chunkIdx) => {
          const pageNo = 5 + chunkIdx;
          const colRangeLabel =
            colsChunk.length > 0
              ? `S${colsChunk[0]!.n}–S${colsChunk[colsChunk.length - 1]!.n}`
              : 'All Sessions';
          return (
            <article className="cf-page" key={`reg-${chunkIdx}`}>
              <div>
                {pageHeader(pageNo, `Section 4 · Attendance Register (${colRangeLabel})`)}
                <div className="cf-sec-title">
                  <span>
                    4. Conventional Attendance Register ({colRangeLabel})
                  </span>
                  <span className="mono" style={{ fontSize: 11 }}>Page {pageNo}</span>
                </div>
                <p style={{ fontSize: 11.5, color: '#55544f', marginBottom: 8 }}>
                  Total Enrolled: <strong>{register.totalStudents}</strong> · Conducted Sessions:{' '}
                  <strong>{register.conductedSessionsCount}/{register.sessions.length}</strong> · Mean Attendance:{' '}
                  <strong>{register.overallMeanPct !== null ? `${register.overallMeanPct}%` : '—'}</strong> · Legend: P = Present, L = Late, A = Absent, — = Planned.
                </p>
                <table className="cf-table">
                  <thead>
                    <tr>
                      <th style={{ width: 32, textAlign: 'center' }}>Sl.</th>
                      <th style={{ width: 105 }}>Roll No</th>
                      <th>Student Name</th>
                      <th style={{ width: 68 }}>Batch</th>
                      {colsChunk.map((col) => (
                        <th key={col.sessionId} className="mono" style={{ textAlign: 'center', width: 36 }}>
                          S{col.n}
                        </th>
                      ))}
                      <th className="mono" style={{ textAlign: 'right', width: 62 }}>Att/Cond</th>
                      <th className="mono" style={{ textAlign: 'right', width: 46 }}>Att %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {register.rows.length === 0 ? (
                      <tr>
                        <td colSpan={6 + colsChunk.length} style={{ textAlign: 'center', color: '#6b6a63' }}>
                          No students enrolled yet.
                        </td>
                      </tr>
                    ) : (
                      register.rows.map((row) => (
                        <tr key={row.studentId}>
                          <td className="mono" style={{ textAlign: 'center' }}>{row.slNo}</td>
                          <td className="mono">{row.rollNo}</td>
                          <td>{row.fullName}</td>
                          <td>{row.batchName}</td>
                          {colsChunk.map((col) => {
                            const cell = row.cells.find((c) => c.sessionId === col.sessionId);
                            const m = cell?.mark ?? '—';
                            return (
                              <td
                                key={col.sessionId}
                                className="mono"
                                style={{
                                  textAlign: 'center',
                                  fontWeight: m === '—' ? 400 : 700,
                                  color: m === 'P' ? '#15803d' : m === 'L' ? '#b45309' : m === 'A' ? '#b91c1c' : '#6b6a63',
                                }}
                              >
                                {m}
                              </td>
                            );
                          })}
                          <td className="mono" style={{ textAlign: 'right' }}>
                            {row.attendedCount}/{row.conductedCount}
                          </td>
                          <td className="mono" style={{ textAlign: 'right', fontWeight: 700 }}>
                            {row.attendancePct !== null ? `${row.attendancePct}%` : '—'}
                          </td>
                        </tr>
                      ))
                    )}
                    {register.rows.length > 0 ? (
                      <tr style={{ background: '#f5f4f0', fontWeight: 700 }}>
                        <td colSpan={4}>TOTAL PRESENT / MARKED</td>
                        {colsChunk.map((col) => (
                          <td key={col.sessionId} className="mono" style={{ textAlign: 'center' }}>
                            {col.markedCount > 0 ? `${col.presentCount + col.lateCount}/${col.markedCount}` : '—'}
                          </td>
                        ))}
                        <td className="mono" style={{ textAlign: 'right' }}>
                          {register.conductedSessionsCount} runs
                        </td>
                        <td className="mono" style={{ textAlign: 'right' }}>
                          {register.overallMeanPct !== null ? `${register.overallMeanPct}%` : '—'}
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
              {pageFooter(pageNo)}
            </article>
          );
        })}

        {/* SECTION 5 (RUBRIC) & SECTION 6 (LAB QUESTIONS) */}
        <article className="cf-page">
          <div>
            {pageHeader(sec5Page, 'Sections 5 & 6 (Rubric & Lab Questions)')}
            <div className="cf-sec-title">
              <span>5. Marking Rubric &amp; Course Marking Scheme</span>
              <span className="mono" style={{ fontSize: 11 }}>Page {sec5Page}</span>
            </div>
            <table className="cf-table">
              <thead>
                <tr>
                  <th>Attendance</th>
                  <th>Pre-test</th>
                  <th>Post-test</th>
                  <th>Visible Tests</th>
                  <th>Hidden Tests</th>
                  <th>Viva</th>
                  <th>Raw Total</th>
                  <th>Scheme Total</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="mono">{course.rubric.att}</td>
                  <td className="mono">{course.rubric.pre}</td>
                  <td className="mono">{course.rubric.post}</td>
                  <td className="mono">{course.rubric.vis}</td>
                  <td className="mono">{course.rubric.hid}</td>
                  <td className="mono">{course.rubric.viva}</td>
                  <td className="mono" style={{ fontWeight: 700 }}>{rTotal}</td>
                  <td className="mono" style={{ fontWeight: 700 }}>{markingSchemeTotal(scheme)} marks</td>
                </tr>
              </tbody>
            </table>

            <div className="cf-sec-title" style={{ marginTop: 14 }}>
              <span>6. Approved Lab Questions per Session</span>
              <span className="mono" style={{ fontSize: 11 }}>Page {sec6Page}</span>
            </div>
            <table className="cf-table">
              <thead>
                <tr>
                  <th style={{ width: 52 }}>Sess</th>
                  <th style={{ width: 46 }}>Slot</th>
                  <th>Question Title</th>
                  <th style={{ width: 56 }}>CO</th>
                  <th style={{ width: 70 }}>Level</th>
                  <th style={{ width: 84 }}>Validation</th>
                </tr>
              </thead>
              <tbody>
                {sessionQuestions.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', color: '#6b6a63' }}>
                      No session questions picked yet.
                    </td>
                  </tr>
                ) : (
                  [...sessionQuestions]
                    .sort((a, b) => {
                      const sa = sessions.find((s) => s.id === a.session_id)?.n ?? 999;
                      const sb = sessions.find((s) => s.id === b.session_id)?.n ?? 999;
                      return sa - sb || a.slot - b.slot;
                    })
                    .slice(0, 28)
                    .map((sq) => {
                      const s = sessions.find((x) => x.id === sq.session_id);
                      const q = questionById.get(sq.question_id);
                      return (
                        <tr key={sq.id}>
                          <td className="mono">S{s?.n ?? '?'}</td>
                          <td className="mono">Q{sq.slot}</td>
                          <td>{q?.title ?? sq.question_id}</td>
                          <td className="mono">{q?.co_code ?? '—'}</td>
                          <td>{q?.difficulty ?? '—'}</td>
                          <td>{q?.valid ? 'Valid' : 'Pending'}</td>
                        </tr>
                      );
                    })
                )}
              </tbody>
            </table>
          </div>
          {pageFooter(sec5Page)}
        </article>

        {/* SECTION 7 (MARK LIST) */}
        <article className="cf-page">
          <div>
            {pageHeader(sec7Page, 'Section 7 (Mark List per Rubric)')}
            <div className="cf-sec-title">
              <span>7. Student Mark List per Rubric</span>
              <span className="mono" style={{ fontSize: 11 }}>Page {sec7Page}</span>
            </div>
            <table className="cf-table">
              <thead>
                <tr>
                  <th style={{ width: 36, textAlign: 'center' }}>Sl.</th>
                  <th style={{ width: 112 }}>Roll No</th>
                  <th>Student Name</th>
                  <th style={{ width: 76 }}>Batch</th>
                  <th style={{ textAlign: 'right', width: 76 }}>Att %</th>
                  <th style={{ textAlign: 'right', width: 76 }}>Internal /100</th>
                  <th style={{ textAlign: 'right', width: 76 }}>Overall %</th>
                  <th style={{ width: 96 }}>Last Submitted</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ textAlign: 'center', color: '#6b6a63' }}>
                      No student records available yet.
                    </td>
                  </tr>
                ) : (
                  report.rows.map((r, i) => (
                    <tr key={r.student.id}>
                      <td className="mono" style={{ textAlign: 'center' }}>{i + 1}</td>
                      <td className="mono">{r.student.roll_no ?? '—'}</td>
                      <td>{r.student.full_name}</td>
                      <td>{r.batch?.name ?? '—'}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{r.attendancePct}%</td>
                      <td className="mono" style={{ textAlign: 'right', fontWeight: 600 }}>{r.internalPct}</td>
                      <td className="mono" style={{ textAlign: 'right', fontWeight: 600 }}>{r.overallPct}%</td>
                      <td className="mono">{r.lastSubmittedAt ? formatTimeIst(r.lastSubmittedAt) : '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {pageFooter(sec7Page)}
        </article>

        {/* SECTION 8 (INTERNAL CO ATTAINMENT) */}
        <article className="cf-page">
          <div>
            {pageHeader(sec8Page, 'Section 8 (Internal CO Attainment)')}
            <div className="cf-sec-title">
              <span>8. Internal CO Attainment &amp; Cohort Insights</span>
              <span className="mono" style={{ fontSize: 11 }}>Page {sec8Page}</span>
            </div>
            <table className="cf-table">
              <thead>
                <tr>
                  <th>CO</th>
                  <th style={{ textAlign: 'right' }}>Students ≥ {institution.attainment_threshold_pct}%</th>
                  <th style={{ textAlign: 'right' }}>Class Mean %</th>
                  <th style={{ textAlign: 'right' }}>Level</th>
                  <th style={{ textAlign: 'right' }}>Slow (&lt;40%)</th>
                  <th style={{ textAlign: 'right' }}>Fast (≥80%)</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {report.coInternal.map((c) => (
                  <tr key={c.co.id}>
                    <td className="mono" style={{ fontWeight: 600 }}>{c.co.code}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>{c.internal.pct}%</td>
                    <td className="mono" style={{ textAlign: 'right' }}>{c.meanPct}%</td>
                    <td className="mono" style={{ textAlign: 'right' }}>L{c.internal.level}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>{c.slowCount}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>{c.fastCount}</td>
                    <td style={{ fontWeight: 600, color: c.attained ? '#0e5e52' : '#9f1d1d' }}>
                      {c.attained ? 'Attained' : 'Not attained'}
                    </td>
                  </tr>
                ))}
                <tr style={{ background: '#f5f4f0', fontWeight: 700 }}>
                  <td>OVERALL INTERNAL</td>
                  <td className="mono" style={{ textAlign: 'right' }}>{report.overallAttainment.pct}%</td>
                  <td className="mono" style={{ textAlign: 'right' }}>
                    {report.internalMean}% (SD {report.internalSd})
                  </td>
                  <td className="mono" style={{ textAlign: 'right' }}>L{report.overallAttainment.level}</td>
                  <td className="mono" style={{ textAlign: 'right' }}>{report.below40Count}</td>
                  <td className="mono" style={{ textAlign: 'right' }}>{report.above80Count}</td>
                  <td>Scaled Lab: {scaledLab} / {scheme.lab_internals_marks}</td>
                </tr>
              </tbody>
            </table>

            <div className="cf-sec-title" style={{ marginTop: 14 }}>
              <span>Automated Attainment Observations &amp; Gaps</span>
            </div>
            <div className="cf-narrative-box">
              {[...report.insights, ...report.gaps].join('\n')}
            </div>
          </div>
          {pageFooter(sec8Page)}
        </article>

        {/* SECTIONS 9, 10, 11 */}
        <article className="cf-page">
          <div>
            {pageHeader(sec9Page, 'Sections 9, 10 & 11')}
            <div className="cf-sec-title">
              <span>9. Internal Summary</span>
              <span className="mono" style={{ fontSize: 11 }}>Page {sec9Page}</span>
            </div>
            <div className="cf-narrative-box">{effectiveInternalSummary}</div>

            <div className="cf-sec-title" style={{ marginTop: 14 }}>
              <span>10. Suggestions for Next Board of Studies (BoS)</span>
              <span className="mono" style={{ fontSize: 11 }}>Page {sec10Page}</span>
            </div>
            <div className="cf-narrative-box">{effectiveBosSuggestions}</div>

            <div className="cf-sec-title" style={{ marginTop: 14 }}>
              <span>11. End-Semester Practical Questions</span>
              <span className="mono" style={{ fontSize: 11 }}>Page {sec11Page}</span>
            </div>
            <table className="cf-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Title</th>
                  <th>CO</th>
                  <th>Difficulty</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {endsemQuestions.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: '#6b6a63' }}>
                      End-semester practical question bank will populate once approved (30 approved questions required).
                    </td>
                  </tr>
                ) : (
                  endsemQuestions.slice(0, 15).map((q, idx) => (
                    <tr key={q.id}>
                      <td className="mono">{idx + 1}</td>
                      <td>{q.title}</td>
                      <td className="mono">{q.co_code}</td>
                      <td>{q.difficulty}</td>
                      <td>{q.valid ? 'Validated' : 'Approved'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {pageFooter(sec9Page)}
        </article>

        {/* SECTIONS 12 & 13 */}
        <article className="cf-page">
          <div>
            {pageHeader(sec12Page, 'Sections 12 & 13')}
            <div className="cf-sec-title">
              <span>12. End-Semester Practical Mark Sheet</span>
              <span className="mono" style={{ fontSize: 11 }}>Page {sec12Page}</span>
            </div>
            {!report.hasEndsem ? (
              <div className="cf-narrative-box">
                End-semester practical examination marks are pending. Once evaluated and published, per-student end-sem scores appear here alongside overall attainment.
              </div>
            ) : (
              <table className="cf-table">
                <thead>
                  <tr>
                    <th>Roll No</th>
                    <th>Student</th>
                    <th style={{ textAlign: 'right' }}>Internal %</th>
                    <th style={{ textAlign: 'right' }}>End-Sem %</th>
                    <th style={{ textAlign: 'right' }}>Weighted Overall %</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((r) => (
                    <tr key={r.student.id}>
                      <td className="mono">{r.student.roll_no ?? '—'}</td>
                      <td>{r.student.full_name}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{r.internalPct}%</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{r.endsemPct !== null ? `${r.endsemPct}%` : '—'}</td>
                      <td className="mono" style={{ textAlign: 'right', fontWeight: 700 }}>{r.overallPct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <div className="cf-sec-title" style={{ marginTop: 14 }}>
              <span>13. Overall CO &amp; PO Attainment (0.4 × Internal + 0.6 × End-Sem)</span>
              <span className="mono" style={{ fontSize: 11 }}>Page {sec13Page}</span>
            </div>
            <table className="cf-table">
              <thead>
                <tr>
                  <th>CO</th>
                  <th style={{ textAlign: 'right' }}>Internal Level</th>
                  <th style={{ textAlign: 'right' }}>Overall Mean %</th>
                  <th style={{ textAlign: 'right' }}>Overall Level</th>
                </tr>
              </thead>
              <tbody>
                {report.coOverall.map((c) => (
                  <tr key={c.co.id}>
                    <td className="mono" style={{ fontWeight: 600 }}>{c.co.code}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>L{c.internal.level}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>{c.meanPct}%</td>
                    <td className="mono" style={{ textAlign: 'right', fontWeight: 700 }}>L{c.overall.level}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {report.poRows.length > 0 ? (
              <table className="cf-table" style={{ marginTop: 8 }}>
                <thead>
                  <tr>
                    <th>PO / PSO</th>
                    <th style={{ textAlign: 'right' }}>Attainment Level</th>
                  </tr>
                </thead>
                <tbody>
                  {report.poRows.map((p) => (
                    <tr key={p.poCode}>
                      <td className="mono" style={{ fontWeight: 600 }}>{p.poCode}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{p.attainment} / 3</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </div>
          {pageFooter(sec12Page)}
        </article>

        {/* SECTION 14 (OVERALL SUMMARY & DIGITAL SIGN-OFF) */}
        <article className="cf-page">
          <div>
            {pageHeader(sec14Page, 'Section 14 (Overall Summary & Verification)')}
            <div className="cf-sec-title">
              <span>14. Overall Course File Summary &amp; Sign-Off</span>
              <span className="mono" style={{ fontSize: 11 }}>Page {sec14Page}</span>
            </div>
            <div className="cf-narrative-box">{effectiveOverallSummary}</div>

            <div
              style={{
                marginTop: 28,
                padding: 16,
                border: '1px solid #d9d6cc',
                borderRadius: 6,
                background: '#fbfaf7',
                fontSize: 12,
                lineHeight: 1.6,
              }}
            >
              <div>
                <strong>Digital Verification Statement:</strong> This Course File is digitally generated by{' '}
                <strong>{facultyName}</strong> on <span className="mono">{generatedStamp}</span> in{' '}
                <strong>XeIO</strong> (Elzeo Future Technologies Pvt Ltd, India) for{' '}
                <strong>{institution.name}</strong>.
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 24, paddingTop: 12, borderTop: '1px dashed #d9d6cc' }}>
                <span>Faculty Coordinator: {facultyName}</span>
                <span>HOD Verification: {hodPlanApproved ? 'Course Plan Approved' : 'Pending'}</span>
                <span>CoE / University Status: {course.final_status}</span>
              </div>
            </div>
          </div>
          {pageFooter(sec14Page)}
        </article>
      </div>
    </div>
  );
}
