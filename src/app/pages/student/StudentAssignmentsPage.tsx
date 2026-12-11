import { useMemo, useState } from 'react';
import { Banner, Card, Chip, Empty, Loading } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { formatDateTimeIst } from '../../../lib/format';
import { useLoad } from '../../../lib/hooks';
import { useSession } from '../../../lib/session';
import { supabase } from '../../../lib/supabase';
import type { Course, PdfAssignment, PdfAssignmentSubmission } from '../../../lib/types';
import { StudentShell } from './StudentShell';

async function extractBasicPdfText(file: File): Promise<string> {
  try {
    const raw = await file.text();
    const matches = raw.match(/\(([^()]{3,120})\)/g) ?? [];
    const cleaned = matches
      .map((m) => m.slice(1, -1).replace(/\\[nrt]/g, ' '))
      .filter((s) => /[a-zA-Z]{2,}/.test(s))
      .join(' ');
    return cleaned.slice(0, 15000);
  } catch {
    return '';
  }
}

function buildAssignmentPath(courseId: string, assignmentId: string, studentId: string, fileName: string): string {
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `${courseId}/assignments/${assignmentId}/${studentId}-${Date.now()}-${safeName}`;
}

export function StudentAssignmentsPage({ embeddedCourseId }: { embeddedCourseId?: string } = {}) {
  const { profile } = useSession();
  const { data, loading, error, reload } = useLoad(async () => {
    if (!profile) {
      return {
        courses: [] as Course[],
        assignments: [] as PdfAssignment[],
        submissions: [] as PdfAssignmentSubmission[],
      };
    }
    let courseIds: string[];
    if (embeddedCourseId) {
      courseIds = [embeddedCourseId];
    } else {
      const { data: enrs } = await supabase
        .from('enrollments')
        .select('course_id')
        .eq('student_id', profile.id);
      courseIds = (enrs ?? []).map((e) => (e as { course_id: string }).course_id);
    }
    if (courseIds.length === 0) {
      return {
        courses: [] as Course[],
        assignments: [] as PdfAssignment[],
        submissions: [] as PdfAssignmentSubmission[],
      };
    }
    const [{ data: courses }, { data: assigns }, { data: subs }] = await Promise.all([
      supabase.from('courses').select('*').in('id', courseIds),
      supabase
        .from('pdf_assignments')
        .select('*')
        .in('course_id', courseIds)
        .eq('active', true)
        .order('created_at', { ascending: false }),
      supabase
        .from('pdf_assignment_submissions')
        .select('*')
        .eq('student_id', profile.id),
    ]);
    return {
      courses: (courses ?? []) as Course[],
      assignments: (assigns ?? []) as PdfAssignment[],
      submissions: (subs ?? []) as PdfAssignmentSubmission[],
    };
  }, [profile?.id]);

  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  const courseMap = useMemo(() => {
    const m = new Map<string, Course>();
    for (const c of data?.courses ?? []) m.set(c.id, c);
    return m;
  }, [data?.courses]);

  const subMap = useMemo(() => {
    const m = new Map<string, PdfAssignmentSubmission>();
    for (const s of data?.submissions ?? []) m.set(s.assignment_id, s);
    return m;
  }, [data?.submissions]);

  const handleUpload = async (assignment: PdfAssignment, file: File | undefined) => {
    if (!file || !profile) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setMsg({ text: 'Please select a valid PDF file.', ok: false });
      return;
    }
    setUploadingId(assignment.id);
    setMsg(null);
    try {
      const path = buildAssignmentPath(assignment.course_id, assignment.id, profile.id, file.name);
      const { error: upErr } = await supabase.storage
        .from('class-files')
        .upload(path, file, { contentType: 'application/pdf', upsert: true });
      if (upErr) throw upErr;

      const extractedText = await extractBasicPdfText(file);
      const { error: subErr } = await supabase.from('pdf_assignment_submissions').upsert(
        {
          assignment_id: assignment.id,
          course_id: assignment.course_id,
          student_id: profile.id,
          storage_path: path,
          file_name: file.name,
          extracted_text: extractedText,
          submitted_at: new Date().toISOString(),
        },
        { onConflict: 'assignment_id,student_id' },
      );
      if (subErr) throw subErr;
      setMsg({ text: `Submitted "${file.name}" for ${assignment.title}.`, ok: true });
      reload();
    } catch (e) {
      setMsg({ text: errorMessage(e), ok: false });
    } finally {
      setUploadingId(null);
    }
  };

  if (loading && !data) {
    const body = <Loading label="Loading assignments…" />;
    return embeddedCourseId ? body : <StudentShell activeTab="acad">{body}</StudentShell>;
  }

  if (error) {
    const body = <Banner tone="err">{errorMessage(error)}</Banner>;
    return embeddedCourseId ? body : <StudentShell activeTab="acad">{body}</StudentShell>;
  }

  const assignments = data?.assignments ?? [];

  const mainContent = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {!embeddedCourseId && (
        <div>
          <h1 style={{ margin: 0, fontSize: 22 }}>Assignments & Assessments</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--muted)' }}>
            Submit your PDF solutions and track per-question marks and faculty feedback.
          </p>
        </div>
      )}
        {msg && <Banner tone={msg.ok ? 'ok' : 'err'}>{msg.text}</Banner>}

        {assignments.length === 0 ? (
          <Empty
            title="No assignments or assessments yet"
            body="Your faculty has not published any PDF assignments or assessments yet."
          />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {assignments.map((a) => {
              const c = courseMap.get(a.course_id);
              const sub = subMap.get(a.id);
              return (
                <Card
                  key={a.id}
                  title={a.title}
                  actions={
                    <span className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                      {c?.code ?? ''} · {a.kind.toUpperCase()} · {a.total_marks} marks
                      {a.due_at ? ` · Due ${formatDateTimeIst(a.due_at)}` : ''}
                    </span>
                  }
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {a.graded ? (
                      <Chip tone="good">Graded · {a.co_code ?? 'CO1'}</Chip>
                    ) : (
                      <Chip tone="neutral">Ungraded</Chip>
                    )}
                    {sub ? (
                      <Chip tone={sub.evaluated_at ? 'good' : 'neutral'}>
                        {sub.evaluated_at
                          ? `Evaluated: ${sub.total_awarded ?? 0}/${a.total_marks}`
                          : `Submitted (${sub.file_name})`}
                      </Chip>
                    ) : (
                      <Chip tone="warn">Not submitted</Chip>
                    )}
                  </div>

                  {a.instructions && (
                    <p style={{ margin: '10px 0 0', fontSize: 13, color: 'var(--muted)' }}>{a.instructions}</p>
                  )}

                  <div
                    style={{
                      marginTop: 12,
                      padding: 12,
                      borderRadius: 8,
                      border: '1px solid var(--line)',
                      background: 'var(--surface-2, #f8fafc)',
                    }}
                  >
                    <div className="mono" style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)' }}>
                      QUESTION BREAKDOWN
                    </div>
                    <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {a.questions.map((q) => (
                        <div key={q.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                          <span>{q.prompt}</span>
                          <span className="mono">
                            {sub?.evaluated_at ? `${sub.question_marks?.[q.id] ?? 0} / ` : ''}
                            {q.max_marks} marks
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {sub?.evaluated_at && sub.feedback && (
                    <div
                      style={{
                        marginTop: 12,
                        padding: 10,
                        borderRadius: 8,
                        border: '1px solid var(--line)',
                        fontSize: 13,
                      }}
                    >
                      <strong>Faculty Feedback:</strong> {sub.feedback}
                    </div>
                  )}

                  <div style={{ marginTop: 14, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                    <label className="btn btn-primary" style={{ cursor: 'pointer' }}>
                      {uploadingId === a.id
                        ? 'Uploading PDF…'
                        : sub
                          ? 'Re-upload PDF Submission'
                          : 'Upload PDF Submission'}
                      <input
                        type="file"
                        accept="application/pdf,.pdf"
                        style={{ display: 'none' }}
                        disabled={uploadingId === a.id}
                        onChange={(e) => void handleUpload(a, e.target.files?.[0])}
                      />
                    </label>
                    {sub && (
                      <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                        Last uploaded {formatDateTimeIst(sub.submitted_at)}
                      </span>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>
  );

  return embeddedCourseId ? mainContent : <StudentShell activeTab="acad">{mainContent}</StudentShell>;
}
