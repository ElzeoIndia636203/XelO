import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ExamDeviceGate } from '../../../components/ExamDeviceGate';
import { Banner, Card, Empty, ErrorNote, ErrorState, PageHead, Skeleton } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { isEligibleForEndsem, paperMarksBreakdown, type AssessmentRules } from '../../../lib/logic/endsem';
import {
  checkSingleMonitor,
  detectFacesInFrame,
  loadFaceDetector,
  requestCameraAndMic,
  requestEntireScreenShare,
  requestExamFullscreen,
} from '../../../lib/proctor-runtime';
import { useSession } from '../../../lib/session';
import { supabase } from '../../../lib/supabase';
import { StudentShell } from './StudentShell';

interface StudentAssessmentRow {
  id: string;
  course_id: string;
  batch_id: string;
  rules: AssessmentRules;
  stage: 'rules' | 'generate' | 'hod_pending' | 'scheduled' | 'live' | 'marks';
  scheduled_at: string | null;
  room: string;
  activated_at: string | null;
  ended_at: string | null;
  added_to_file: boolean;
}

interface CourseSummary {
  id: string;
  code: string;
  title: string;
  final_status: string;
}

interface ExamPaperSummary {
  id: string;
  q_ids: string[];
  submitted_at: string | null;
  flagged: boolean;
}

interface ExamSubRow {
  question_id: string;
  visible_passed: number;
  visible_total: number;
  hidden_passed: number;
  hidden_total: number;
  marks: number;
}

export function StudentEndsemPage() {
  const { profile, institution } = useSession();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [course, setCourse] = useState<CourseSummary | null>(null);
  const [instantCode, setInstantCode] = useState('');
  const [instantPrn, setInstantPrn] = useState('');
  const [instantName, setInstantName] = useState('');
  const [instantBusy, setInstantBusy] = useState(false);
  const [instantErr, setInstantErr] = useState('');
  const [instantNotice, setInstantNotice] = useState('');

  async function joinInstantTest(e: React.FormEvent) {
    e.preventDefault();
    if (!instantCode.trim() || !instantPrn.trim() || !instantName.trim()) {
      setInstantErr('Enter the test code, your PRN, and your full name.');
      return;
    }
    setInstantBusy(true);
    setInstantErr('');
    setInstantNotice('');
    const { data, error } = await supabase.rpc('student_join_instant_test', {
      p_code: instantCode.trim().toUpperCase(),
      p_prn: instantPrn.trim(),
      p_name: instantName.trim(),
    });
    setInstantBusy(false);
    if (error || !data) {
      setInstantErr(errorMessage(error?.message ?? 'not_found'));
      return;
    }
    const res = data as { status?: string; attempt_id?: string; topic?: string };
    if (res.status === 'pending' || !res.attempt_id) {
      setInstantNotice(
        `Join request sent for "${res.topic ?? instantCode.trim().toUpperCase()}". Waiting for faculty approval before entering.`,
      );
      return;
    }
    navigate(`/student/instant-test/${res.attempt_id}`);
  }

  const instantJoinCard = (
    <Card title="Join live test using code">
      <p className="st-muted-md st-mb-12">
        Enter the 6-character test code shared by your faculty along with your PRN and full name. Faculty must approve your request before you can enter and appear in the report.
      </p>
      {instantErr && <ErrorNote message={instantErr} />}
      {instantNotice && <Banner tone="ok">{instantNotice}</Banner>}
      <form onSubmit={joinInstantTest} className="st-row-end">
        <label className="field-label">
          Test code
          <input
            className="field mono st-input-code"
            value={instantCode}
            onChange={(e) => setInstantCode(e.target.value.toUpperCase())}
            placeholder="e.g. K7P9M2"
          />
        </label>
        <label className="field-label">
          PRN
          <input
            className="field mono st-input-code"
            value={instantPrn}
            onChange={(e) => setInstantPrn(e.target.value)}
            placeholder="e.g. 2301044"
          />
        </label>
        <label className="field-label st-flex-1" >
          Full name
          <input
            className="field"
            value={instantName}
            onChange={(e) => setInstantName(e.target.value)}
            placeholder="Your full name"
          />
        </label>
        <button type="submit" className="btn btn-primary" disabled={instantBusy}>
          {instantBusy ? 'Opening…' : 'Start coding test'}
        </button>
      </form>
    </Card>
  );
  const [assessment, setAssessment] = useState<StudentAssessmentRow | null>(null);
  const [paper, setPaper] = useState<ExamPaperSummary | null>(null);
  const [attPct, setAttPct] = useState(100);
  const [markedPresent, setMarkedPresent] = useState(false);
  const [subs, setSubs] = useState<ExamSubRow[]>([]);
  const [vivaMarks, setVivaMarks] = useState<number>(0);

  // S8 Secure check states
  const [inSecureCheck, setInSecureCheck] = useState(false);
  const [camOk, setCamOk] = useState(false);
  const [screenOk, setScreenOk] = useState(false);
  const [singleMonitorOk, setSingleMonitorOk] = useState(false);
  const [fullscreenOk, setFullscreenOk] = useState(false);
  const [faceOk, setFaceOk] = useState(false);
  const [checkMsg, setCheckMsg] = useState('');
  const [starting, setStarting] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const loadData = useCallback(async () => {
    if (!profile) return;
    setErr('');
    const { data: enrs, error: ee } = await supabase
      .from('enrollments')
      .select('course_id, batch_id')
      .eq('student_id', profile.id);
    if (ee) {
      setErr(errorMessage(ee));
      setLoading(false);
      return;
    }
    const enrList = (enrs ?? []) as Array<{ course_id: string; batch_id: string }>;
    if (enrList.length === 0) {
      setLoading(false);
      return;
    }

    const batchIds = Array.from(new Set(enrList.map((e) => e.batch_id)));
    const courseIds = Array.from(new Set(enrList.map((e) => e.course_id)));

    const [{ data: cRows }, { data: aRows }] = await Promise.all([
      supabase.from('courses').select('id, code, title, final_status').in('id', courseIds),
      supabase.from('assessments').select('*').in('batch_id', batchIds),
    ]);

    const assessments = (aRows ?? []) as StudentAssessmentRow[];
    const stagePriority: Record<StudentAssessmentRow['stage'], number> = {
      live: 6,
      scheduled: 5,
      marks: 4,
      hod_pending: 3,
      generate: 2,
      rules: 1,
    };
    const sortedAssess = [...assessments].sort(
      (a, b) => (stagePriority[b.stage] ?? 0) - (stagePriority[a.stage] ?? 0),
    );
    const aRow = sortedAssess[0] ?? null;
    const matchedEnr =
      (aRow ? enrList.find((e) => e.course_id === aRow.course_id && e.batch_id === aRow.batch_id) : undefined) ??
      enrList[0]!;
    const matchedCourse =
      ((cRows ?? []) as CourseSummary[]).find((c) => c.id === matchedEnr.course_id) ??
      ((cRows ?? []) as CourseSummary[])[0] ??
      null;

    if (matchedCourse) setCourse(matchedCourse);
    setAssessment(aRow);

    // Compute exact lab session attendance % for the assessment's course using session_run_id
    const { data: sessRows } = await supabase
      .from('sessions')
      .select('id')
      .eq('course_id', matchedEnr.course_id);
    const courseSessionIds = (sessRows ?? []).map((s: { id: string }) => s.id);
    if (courseSessionIds.length > 0) {
      const { data: runRows } = await supabase
        .from('session_runs')
        .select('id')
        .in('session_id', courseSessionIds)
        .eq('batch_id', matchedEnr.batch_id);
      const runIds = (runRows ?? []).map((r: { id: string }) => r.id);
      if (runIds.length > 0) {
        const { data: labAttRows } = await supabase
          .from('attendance')
          .select('state, session_run_id')
          .eq('student_id', profile.id)
          .in('session_run_id', runIds);
        const attRows = (labAttRows ?? []) as { state: string }[];
        if (attRows.length > 0) {
          const present = attRows.filter((r) => r.state === 'present' || r.state === 'late').length;
          setAttPct(Math.round((present / attRows.length) * 100));
        }
      }
    }

    if (aRow) {
      const [{ data: attRow }, { data: paperRow }, { data: subRows }, { data: vivaRow }] = await Promise.all([
        supabase
          .from('attendance')
          .select('state')
          .eq('assessment_id', aRow.id)
          .eq('student_id', profile.id)
          .maybeSingle(),
        supabase
          .from('exam_papers')
          .select('id, q_ids, submitted_at, flagged')
          .eq('assessment_id', aRow.id)
          .eq('student_id', profile.id)
          .maybeSingle(),
        supabase
          .from('submissions')
          .select('question_id, visible_passed, visible_total, hidden_passed, hidden_total, marks')
          .eq('course_id', aRow.course_id)
          .eq('student_id', profile.id)
          .eq('context', 'exam')
          .eq('mode', 'submit'),
        supabase
          .from('viva')
          .select('marks')
          .eq('assessment_id', aRow.id)
          .eq('student_id', profile.id)
          .maybeSingle(),
      ]);

      const st = (attRow as { state?: string } | null)?.state;
      setMarkedPresent(st === 'present' || st === 'late');
      setPaper((paperRow as ExamPaperSummary | null) ?? null);
      setSubs((subRows ?? []) as ExamSubRow[]);
      setVivaMarks(Number((vivaRow as { marks?: number } | null)?.marks ?? 0));
    }

    setLoading(false);
  }, [profile]);

  useEffect(() => {
    const id = setTimeout(() => {
      void loadData();
    }, 0);
    return () => clearTimeout(id);
  }, [loadData]);

  // Waiting room polls every 5s for markedPresent + activated
  useEffect(() => {
    if (!inSecureCheck) return;
    const timer = setInterval(() => {
      void loadData();
    }, 5_000);
    return () => clearInterval(timer);
  }, [inSecureCheck, loadData]);

  async function runHardwareChecks() {
    setCheckMsg('');
    try {
      const camStream = await requestCameraAndMic();
      setCamOk(true);
      if (videoRef.current) {
        videoRef.current.srcObject = camStream;
        await videoRef.current.play().catch(() => undefined);
      }

      const { entireScreen } = await requestEntireScreenShare();
      setScreenOk(entireScreen);
      if (!entireScreen) {
        setCheckMsg('Please share your entire screen, not a single window or tab.');
        return;
      }

      const single = checkSingleMonitor();
      setSingleMonitorOk(single);
      if (!single) {
        setCheckMsg('Disconnect external monitors before starting the exam.');
        return;
      }

      const fs = await requestExamFullscreen();
      setFullscreenOk(fs);

      const detector = await loadFaceDetector();
      if (videoRef.current) {
        const faces = detectFacesInFrame(detector, videoRef.current);
        setFaceOk(faces === 1);
        if (faces !== 1) {
          setCheckMsg(faces === 0 ? 'No face detected in camera.' : 'Multiple faces detected.');
        }
      }
    } catch (e) {
      setCheckMsg(errorMessage(e));
    }
  }

  async function handleStartExam() {
    if (!assessment) return;
    setStarting(true);
    setErr('');
    const { data, error } = await supabase.rpc('start_exam', {
      p_assessment_id: assessment.id,
    });
    setStarting(false);
    if (error) {
      setErr(errorMessage(error));
      return;
    }
    const startedPaper = data as ExamPaperSummary;
    navigate(`/student/endsem/exam/${startedPaper.id}`);
  }

  const minAtt = institution?.min_attendance_pct ?? 75;
  const eligible = isEligibleForEndsem(attPct, minAtt);
  const showResults =
    Boolean(assessment?.added_to_file) &&
    (course?.final_status === 'hod_approved' || course?.final_status === 'coe_accepted');

  const allChecksPass =
    Boolean(profile) &&
    camOk &&
    screenOk &&
    singleMonitorOk &&
    fullscreenOk &&
    faceOk &&
    markedPresent &&
    assessment?.stage === 'live';

  if (loading) {
    return (
      <StudentShell activeTab="endsem">
        <Skeleton variant="card" rows={3} label="Loading end-sem practical…" />
      </StudentShell>
    );
  }

  if (err && !assessment) {
    return (
      <StudentShell activeTab="endsem">
        <PageHead kicker="ASSESSMENT" title="Assessments" />
        <ErrorState message={err} onRetry={() => void loadData()} />
      </StudentShell>
    );
  }

  if (!assessment || !course) {
    return (
      <StudentShell activeTab="endsem">
        <PageHead kicker="ASSESSMENT" title="Assessments" />
        {instantJoinCard}
        <div className="st-mt-8">
          <Empty title="No end-sem practical scheduled" body="Your batch end-sem assessment will appear here once scheduled by faculty." />
        </div>
      </StudentShell>
    );
  }

  const breakdown = paperMarksBreakdown(assessment.rules);

  // S10: Results view
  if (showResults && paper) {
    const codingTotal = paper.q_ids.reduce((acc, qid) => {
      const sub = subs.find((s) => s.question_id === qid);
      return acc + (sub?.marks ?? 0);
    }, 0);
    const total = codingTotal + vivaMarks;
    return (
      <StudentShell activeTab="endsem">
        <PageHead
          kicker="PRACTICAL EXAMINATION"
          title={`End-sem result · ${course.code}`}
          lead="Published after HOD approval"
        />
        {err && <ErrorNote message={err} />}
        <Card title={`Total: ${total} / ${breakdown.total}`}>
          <table className="responsive-table st-table" >
            <thead>
              <tr >
                <th >Question</th>
                <th >Visible tests</th>
                <th >Hidden tests</th>
                <th >Marks</th>
              </tr>
            </thead>
            <tbody>
              {paper.q_ids.map((qid, i) => {
                const sub = subs.find((s) => s.question_id === qid);
                return (
                  <tr key={qid} >
                    <td data-label="Question" >Question {i + 1}</td>
                    <td data-label="Visible tests" >
                      {sub ? `${sub.visible_passed}/${sub.visible_total}` : '0/2'}
                    </td>
                    <td data-label="Hidden tests" >
                      {sub ? `${sub.hidden_passed}/${sub.hidden_total}` : '0/3'}
                    </td>
                    <td data-label="Marks" >{sub?.marks ?? 0}</td>
                  </tr>
                );
              })}
              <tr>
                <td data-label="Component" colSpan={3} className="st-bold">Viva</td>
                <td data-label="Marks" className="st-bold">{vivaMarks}</td>
              </tr>
            </tbody>
          </table>
        </Card>
      </StudentShell>
    );
  }

  // S8: Secure check & waiting room
  if (inSecureCheck) {
    const checks = [
      { label: 'SSO verified', ok: Boolean(profile) },
      { label: 'Camera and microphone', ok: camOk },
      { label: 'Entire-screen share', ok: screenOk },
      { label: 'Single monitor', ok: singleMonitorOk },
      { label: 'Fullscreen ready', ok: fullscreenOk },
      { label: 'Face detected', ok: faceOk },
      { label: 'Marked present by faculty', ok: markedPresent },
      { label: 'Test activated', ok: assessment.stage === 'live' },
    ];
    return (
      <StudentShell activeTab="endsem">
        <ExamDeviceGate required>
          <PageHead
            kicker="SECURE CHECK & WAITING ROOM"
            title={`${course.code} · ${course.title}`}
            lead="Complete all checks and wait for faculty activation. Polling every 5 s."
          />
        {err && <ErrorNote message={err} />}
        {checkMsg && <ErrorNote message={checkMsg} />}
        <div className="st-split-endsem">
          <Card title="Pre-exam checklist">
            <ul className="st-list-plain">
              {checks.map((c) => (
                <li key={c.label} className="st-row-between st-text-13">
                  <span>{c.label}</span>
                  <strong style={{ color: c.ok ? '#16a34a' : 'var(--muted)' }}>{c.ok ? 'Pass' : 'Pending'}</strong>
                </li>
              ))}
            </ul>
            <p className="st-muted-sm st-mb-12">
              By starting, you consent to webcam, microphone, entire-screen sharing, and event snapshot capture during the exam. Three warnings flag your attempt for faculty review.
            </p>
            <div className="st-row">
              <button type="button" className="btn" onClick={runHardwareChecks}>
                Run device & face check
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!allChecksPass || starting}
                onClick={handleStartExam}
              >
                {starting ? 'Starting…' : 'Start exam'}
              </button>
            </div>
          </Card>
          <Card title="Camera preview">
            <video
              ref={videoRef}
              muted
              playsInline
              className="st-video-preview"
            />
          </Card>
        </div>
        </ExamDeviceGate>
      </StudentShell>
    );
  }

  // S7: Before the day
  return (
    <StudentShell activeTab="endsem">
      <PageHead
        kicker="PRACTICAL EXAMINATION"
        title={`End-sem · ${course.code}`}
        lead={course.title}
      />
      {err && <ErrorNote message={err} />}
      <Card title="Schedule & eligibility">
        <div className="st-grid-4">
          <div>
            <div className="st-muted">Date & time</div>
            <strong>{assessment.scheduled_at ? new Date(assessment.scheduled_at).toLocaleString('en-IN') : 'TBA'}</strong>
          </div>
          <div>
            <div className="st-muted">Room</div>
            <strong>{assessment.room || 'TBA'}</strong>
          </div>
          <div>
            <div className="st-muted">Duration</div>
            <strong>{assessment.rules.duration_min} min</strong>
          </div>
          <div>
            <div className="st-muted">Questions</div>
            <strong>{assessment.rules.questions_per_student}</strong>
          </div>
        </div>

        <table className="responsive-table st-table" >
          <thead>
            <tr >
              <th >Your attendance</th>
              <th >Institution minimum</th>
              <th >Eligibility</th>
              <th >Lab file</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td data-label="Your attendance" >{attPct}%</td>
              <td data-label="Institution minimum" >{minAtt}%</td>
              <td data-label="Eligibility" style={{ padding: '6px 8px', color: eligible ? '#16a34a' : '#dc2626', fontWeight: 600 }}>
                {eligible ? 'Eligible' : 'Below minimum'}
              </td>
              <td data-label="Lab file" >
                <Link to="/student/lab-file">Open lab file</Link>
              </td>
            </tr>
          </tbody>
        </table>

        <div className="st-muted-md st-mb-12">
          Rules: {assessment.rules.questions_per_student} coding questions ({breakdown.perQuestion} marks each) + {breakdown.viva} viva = {breakdown.total} marks. Fullscreen, webcam, and entire-screen sharing are required.
        </div>

        <button
          type="button"
          className="btn-primary"
          disabled={!eligible}
          onClick={() => setInSecureCheck(true)}
        >
          Open secure check & waiting room
        </button>
      </Card>
    </StudentShell>
  );
}
