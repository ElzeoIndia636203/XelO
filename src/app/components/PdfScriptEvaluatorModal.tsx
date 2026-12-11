import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Chip } from '../../components/ui';
import { computeEvaluationTotal } from '../../lib/logic/assignments';
import type {
  PdfAnnotationStroke,
  PdfAssignment,
  PdfAssignmentSubmission,
} from '../../lib/types';

type ToolMode = 'scroll' | 'pen' | 'highlight' | 'note';

interface PageRenderState {
  pageNumber: number;
  width: number;
  height: number;
}

interface PdfDocProxyLike {
  numPages: number;
  getPage: (n: number) => Promise<{
    getViewport: (opts: { scale: number }) => { width: number; height: number };
    render: (opts: {
      canvasContext: CanvasRenderingContext2D;
      viewport: { width: number; height: number };
      canvas?: HTMLCanvasElement;
    }) => { promise: Promise<void>; cancel?: () => void };
  }>;
  destroy?: () => Promise<void> | void;
}

const COLORS = ['#dc2626', '#2563eb', '#16a34a', '#d97706'] as const;

function nextId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `ann-${Math.random().toString(36).slice(2, 10)}`;
}

function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  zoom,
  tool,
  color,
  strokes,
  onAddStroke,
  onRemoveAnnotation,
}: {
  pdfDoc: PdfDocProxyLike;
  pageNumber: number;
  zoom: number;
  tool: ToolMode;
  color: string;
  strokes: readonly PdfAnnotationStroke[];
  onAddStroke: (stroke: PdfAnnotationStroke) => void;
  onRemoveAnnotation: (id: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [size, setSize] = useState<PageRenderState>({ pageNumber, width: 760, height: 1020 });
  const [activePoints, setActivePoints] = useState<Array<[number, number]> | null>(null);
  const [pendingNoteCoord, setPendingNoteCoord] = useState<{ x: number; y: number } | null>(null);
  const [noteText, setNoteText] = useState('');

  useEffect(() => {
    let cancelled = false;
    let cancelRender: (() => void) | undefined;

    void (async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const baseViewport = page.getViewport({ scale: 1 });
        const targetCssWidth = Math.max(260, Math.round(780 * zoom));
        const cssScale = targetCssWidth / Math.max(1, baseViewport.width);
        const cssViewport = page.getViewport({ scale: cssScale });
        const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
        const renderViewport = page.getViewport({ scale: cssScale * dpr });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.max(1, Math.floor(renderViewport.width));
        canvas.height = Math.max(1, Math.floor(renderViewport.height));
        canvas.style.width = `${Math.round(cssViewport.width)}px`;
        canvas.style.height = `${Math.round(cssViewport.height)}px`;

        if (!cancelled) {
          setSize({
            pageNumber,
            width: Math.round(cssViewport.width),
            height: Math.round(cssViewport.height),
          });
        }

        const task = page.render({
          canvasContext: ctx,
          viewport: renderViewport,
          canvas,
        });
        cancelRender = task.cancel;
        await task.promise;
      } catch {
        // Ignore cancelled renders on zoom/close
      }
    })();

    return () => {
      cancelled = true;
      if (cancelRender) cancelRender();
    };
  }, [pdfDoc, pageNumber, zoom]);

  const toPctPoint = (clientX: number, clientY: number): [number, number] | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(100, Math.round(((clientX - rect.left) / rect.width) * 1000) / 10));
    const y = Math.max(0, Math.min(100, Math.round(((clientY - rect.top) / rect.height) * 1000) / 10));
    return [x, y];
  };

  const finishStroke = () => {
    if (!activePoints || activePoints.length < 2) {
      setActivePoints(null);
      return;
    }
    if (tool === 'pen' || tool === 'highlight') {
      onAddStroke({
        id: nextId(),
        page: pageNumber,
        type: tool,
        color,
        width: tool === 'highlight' ? 2.6 : 0.45,
        points: activePoints,
      });
    }
    setActivePoints(null);
  };

  const pageAnnotations = strokes.filter((s) => s.page === pageNumber);

  return (
    <div
      style={{
        position: 'relative',
        width: size.width,
        maxWidth: '100%',
        background: '#ffffff',
        borderRadius: 6,
        boxShadow: '0 6px 24px rgba(0, 0, 0, 0.35)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: 8,
          left: 8,
          zIndex: 3,
          background: 'rgba(17, 24, 39, 0.72)',
          color: '#f9fafb',
          fontSize: 11,
          padding: '2px 8px',
          borderRadius: 999,
          pointerEvents: 'none',
        }}
      >
        Page {pageNumber}
      </div>

      <canvas ref={canvasRef} style={{ display: 'block', maxWidth: '100%', height: 'auto' }} />

      <svg
        ref={svgRef}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: tool === 'scroll' ? 'none' : 'auto',
          cursor: tool === 'note' ? 'cell' : tool === 'scroll' ? 'default' : 'crosshair',
          touchAction: tool === 'scroll' ? 'auto' : 'none',
        }}
        onPointerDown={(e) => {
          if (tool === 'scroll') return;
          const pt = toPctPoint(e.clientX, e.clientY);
          if (!pt) return;
          if (tool === 'note') {
            setPendingNoteCoord({ x: pt[0], y: pt[1] });
            setNoteText('');
            return;
          }
          e.currentTarget.setPointerCapture(e.pointerId);
          setActivePoints([pt]);
        }}
        onPointerMove={(e) => {
          if (!activePoints || (tool !== 'pen' && tool !== 'highlight')) return;
          const pt = toPctPoint(e.clientX, e.clientY);
          if (!pt) return;
          setActivePoints((prev) => (prev ? [...prev, pt] : [pt]));
        }}
        onPointerUp={finishStroke}
        onPointerCancel={finishStroke}
      >
        {pageAnnotations.map((ann) => {
          if ((ann.type === 'pen' || ann.type === 'highlight') && ann.points && ann.points.length > 1) {
            const pts = ann.points.map(([x, y]) => `${x},${y}`).join(' ');
            return (
              <polyline
                key={ann.id}
                points={pts}
                fill="none"
                stroke={ann.color}
                strokeWidth={ann.width ?? (ann.type === 'highlight' ? 2.6 : 0.45)}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeOpacity={ann.type === 'highlight' ? 0.35 : 0.92}
              />
            );
          }
          return null;
        })}
        {activePoints && activePoints.length > 1 ? (
          <polyline
            points={activePoints.map(([x, y]) => `${x},${y}`).join(' ')}
            fill="none"
            stroke={color}
            strokeWidth={tool === 'highlight' ? 2.6 : 0.45}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeOpacity={tool === 'highlight' ? 0.35 : 0.92}
          />
        ) : null}
      </svg>

      {pageAnnotations
        .filter((a) => a.type === 'note' && a.x !== undefined && a.y !== undefined)
        .map((note) => (
          <div
            key={note.id}
            style={{
              position: 'absolute',
              left: `${note.x}%`,
              top: `${note.y}%`,
              transform: 'translate(-12px, -12px)',
              zIndex: 4,
              background: '#fef3c7',
              color: '#78350f',
              border: `1px solid ${note.color}`,
              borderRadius: 8,
              padding: '4px 8px',
              fontSize: 12,
              maxWidth: 220,
              boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <span>{note.text}</span>
            <button
              type="button"
              aria-label="Delete note"
              onClick={() => onRemoveAnnotation(note.id)}
              style={{
                border: 0,
                background: 'transparent',
                color: '#78350f',
                cursor: 'pointer',
                fontWeight: 700,
                padding: 0,
                lineHeight: 1,
              }}
            >
              ×
            </button>
          </div>
        ))}

      {pendingNoteCoord ? (
        <div
          style={{
            position: 'absolute',
            left: `${Math.min(72, Math.max(4, pendingNoteCoord.x))}%`,
            top: `${Math.min(82, Math.max(8, pendingNoteCoord.y))}%`,
            zIndex: 5,
            background: '#ffffff',
            border: '1px solid #d1d5db',
            borderRadius: 10,
            padding: 8,
            boxShadow: '0 6px 18px rgba(0,0,0,0.25)',
            display: 'flex',
            gap: 6,
            alignItems: 'center',
          }}
        >
          <input
            className="input field-sm"
            autoFocus
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            placeholder="Annotation note…"
            style={{ minWidth: 160, color: '#111827' }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && noteText.trim()) {
                onAddStroke({
                  id: nextId(),
                  page: pageNumber,
                  type: 'note',
                  color,
                  x: pendingNoteCoord.x,
                  y: pendingNoteCoord.y,
                  text: noteText.trim(),
                });
                setPendingNoteCoord(null);
                setNoteText('');
              } else if (e.key === 'Escape') {
                setPendingNoteCoord(null);
              }
            }}
          />
          <button
            type="button"
            className="btn btn-primary field-sm"
            onClick={() => {
              if (!noteText.trim()) return;
              onAddStroke({
                id: nextId(),
                page: pageNumber,
                type: 'note',
                color,
                x: pendingNoteCoord.x,
                y: pendingNoteCoord.y,
                text: noteText.trim(),
              });
              setPendingNoteCoord(null);
              setNoteText('');
            }}
          >
            Add
          </button>
          <button type="button" className="btn field-sm" onClick={() => setPendingNoteCoord(null)}>
            ×
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function PdfScriptEvaluatorModal({
  open,
  assignment,
  submission,
  studentLabel,
  pdfUrl,
  plagBusy,
  onRunPlagCheck,
  onSaveEvaluation,
  onClose,
}: {
  open: boolean;
  assignment: PdfAssignment;
  submission: PdfAssignmentSubmission;
  studentLabel: { name: string; roll_no: string; email: string };
  pdfUrl: string | null;
  plagBusy: boolean;
  onRunPlagCheck: () => Promise<void>;
  onSaveEvaluation: (payload: {
    questionMarks: Record<string, number>;
    totalAwarded: number;
    feedback: string;
    annotations: PdfAnnotationStroke[];
  }) => Promise<void>;
  onClose: () => void;
}) {
  const [tool, setTool] = useState<ToolMode>('pen');
  const [color, setColor] = useState<string>(COLORS[0]);
  const [zoom, setZoom] = useState<number>(1);
  const [pdfState, setPdfState] = useState<{
    url: string | null;
    doc: PdfDocProxyLike | null;
    numPages: number;
    err: string | null;
  }>({ url: null, doc: null, numPages: 0, err: null });
  const [annotations, setAnnotations] = useState<PdfAnnotationStroke[]>(
    () => (Array.isArray(submission.annotations) ? submission.annotations : []),
  );
  const [qMarks, setQMarks] = useState<Record<string, number>>(() => ({
    ...(submission.question_marks ?? {}),
  }));
  const [manualTotal, setManualTotal] = useState<number>(Number(submission.total_awarded ?? 0));
  const [feedback, setFeedback] = useState<string>(submission.feedback ?? '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !pdfUrl) return;

    let cancelled = false;
    let loadedDoc: PdfDocProxyLike | null = null;

    void (async () => {
      try {
        const resp = await fetch(pdfUrl);
        if (!resp.ok) throw new Error('fetch_failed');
        const buf = await resp.arrayBuffer();
        if (cancelled) return;

        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
        const loadingTask = pdfjs.getDocument({ data: buf });
        const doc = (await loadingTask.promise) as unknown as PdfDocProxyLike;
        if (cancelled) {
          void doc.destroy?.();
          return;
        }
        loadedDoc = doc;
        setPdfState({ url: pdfUrl, doc, numPages: doc.numPages, err: null });
      } catch {
        if (!cancelled) {
          setPdfState({
            url: pdfUrl,
            doc: null,
            numPages: 0,
            err: 'Canvas preview unavailable; showing fallback script view.',
          });
        }
      }
    })();

    return () => {
      cancelled = true;
      void loadedDoc?.destroy?.();
    };
  }, [open, pdfUrl]);

  if (!open) return null;

  const pdfDoc = pdfUrl && pdfState.url === pdfUrl ? pdfState.doc : null;
  const numPages = pdfUrl && pdfState.url === pdfUrl ? pdfState.numPages : 0;
  const pdfLoadErr = pdfUrl && pdfState.url === pdfUrl ? pdfState.err : null;

  const hasStructuredQuestions = assignment.questions.length > 0;
  const computedTotal = hasStructuredQuestions
    ? computeEvaluationTotal(assignment.questions, qMarks, assignment.graded)
    : assignment.graded
      ? Math.max(0, Math.min(assignment.total_marks || 100, Number(manualTotal) || 0))
      : 0;

  const handleSubmit = async () => {
    setSaving(true);
    try {
      await onSaveEvaluation({
        questionMarks: hasStructuredQuestions ? qMarks : { total: computedTotal },
        totalAwarded: computedTotal,
        feedback,
        annotations,
      });
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div
      className="eval-portal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Evaluate ${studentLabel.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="eval-portal-modal">
        <header className="eval-portal-head">
          <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <strong style={{ fontSize: 16 }}>Online Script Evaluator</strong>
            <Chip tone="neutral">
              {assignment.kind === 'class_test' ? 'Class Test' : 'Assignment'} · {assignment.title}
            </Chip>
            <span className="muted" style={{ fontSize: 13 }}>
              {studentLabel.roll_no ? `${studentLabel.roll_no} · ` : ''}
              {studentLabel.name}
            </span>
            {submission.is_late ? <Chip tone="warn">Late submission</Chip> : null}
            {submission.evaluated_at ? (
              <Chip tone="good">
                Evaluated {new Date(submission.evaluated_at).toLocaleString('en-IN')}
              </Chip>
            ) : (
              <Chip>Pending evaluation</Chip>
            )}
          </div>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </header>

        <div className="eval-portal-split">
          {/* Left 80%: Interactive PDF Canvas + Zoom + Annotations */}
          <div className="eval-portal-viewer">
            <div className="eval-portal-toolbar">
              <div className="row" style={{ gap: 4 }}>
                {(['scroll', 'pen', 'highlight', 'note'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`btn field-sm ${tool === m ? 'btn-primary' : ''}`}
                    onClick={() => setTool(m)}
                  >
                    {m === 'scroll'
                      ? 'Scroll'
                      : m === 'pen'
                        ? 'Pen'
                        : m === 'highlight'
                          ? 'Highlight'
                          : 'Note'}
                  </button>
                ))}
              </div>

              <div className="row" style={{ gap: 4, alignItems: 'center' }}>
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Color ${c}`}
                    onClick={() => setColor(c)}
                    style={{
                      width: 18,
                      height: 18,
                      borderRadius: '50%',
                      background: c,
                      border: color === c ? '2px solid #ffffff' : '1px solid rgba(255,255,255,0.35)',
                      cursor: 'pointer',
                    }}
                  />
                ))}
              </div>

              <div className="row" style={{ gap: 4 }}>
                <button
                  type="button"
                  className="btn field-sm"
                  disabled={annotations.length === 0}
                  onClick={() => setAnnotations((prev) => prev.slice(0, -1))}
                >
                  Undo ({annotations.length})
                </button>
                <button
                  type="button"
                  className="btn field-sm"
                  disabled={annotations.length === 0}
                  onClick={() => setAnnotations([])}
                >
                  Clear Ink
                </button>
              </div>

              <div className="row" style={{ gap: 4, marginLeft: 'auto', alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn field-sm"
                  onClick={() => setZoom((z) => Math.max(0.6, Math.round((z - 0.15) * 100) / 100))}
                >
                  Zoom −
                </button>
                <span className="mono" style={{ fontSize: 12, minWidth: 46, textAlign: 'center' }}>
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  className="btn field-sm"
                  onClick={() => setZoom((z) => Math.min(2.2, Math.round((z + 0.15) * 100) / 100))}
                >
                  Zoom +
                </button>
                {pdfUrl ? (
                  <a
                    href={pdfUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn field-sm"
                  >
                    Open PDF
                  </a>
                ) : null}
              </div>
            </div>

            <div className="eval-portal-pages">
              {pdfDoc && numPages > 0 ? (
                Array.from({ length: numPages }, (_, idx) => idx + 1).map((pageNum) => (
                  <PdfPageCanvas
                    key={pageNum}
                    pdfDoc={pdfDoc}
                    pageNumber={pageNum}
                    zoom={zoom}
                    tool={tool}
                    color={color}
                    strokes={annotations}
                    onAddStroke={(s) => setAnnotations((prev) => [...prev, s])}
                    onRemoveAnnotation={(id) =>
                      setAnnotations((prev) => prev.filter((item) => item.id !== id))
                    }
                  />
                ))
              ) : pdfLoadErr && pdfUrl ? (
                <div style={{ width: '100%', maxWidth: 920 }}>
                  <p className="muted" style={{ color: '#d1d5db', marginBottom: 8 }}>
                    {pdfLoadErr}
                  </p>
                  <iframe
                    src={pdfUrl}
                    title={submission.file_name}
                    style={{
                      width: '100%',
                      height: '74vh',
                      border: '1px solid rgba(255,255,255,0.2)',
                      borderRadius: 8,
                      background: '#fff',
                    }}
                  />
                </div>
              ) : submission.extracted_text ? (
                <div
                  style={{
                    width: '100%',
                    maxWidth: 780,
                    background: '#ffffff',
                    color: '#111827',
                    padding: 24,
                    borderRadius: 8,
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {submission.extracted_text}
                </div>
              ) : (
                <div className="muted" style={{ color: '#d1d5db', padding: 32 }}>
                  Loading script pages…
                </div>
              )}
            </div>
          </div>

          {/* Right 20%: Qn No + Marks Entry + Integrity + Submit */}
          <aside className="eval-portal-sidebar">
            <div style={{ fontSize: 13 }} className="muted">
              Submitted {new Date(submission.submitted_at).toLocaleString('en-IN')} ·{' '}
              <span className="mono">{submission.file_name}</span>
            </div>

            <div
              style={{
                border: '1px solid var(--line)',
                borderRadius: 10,
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 13 }}>Qn &amp; Marks Entry</strong>
                {assignment.graded ? (
                  <Chip tone="good">
                    Total: {computedTotal} / {assignment.total_marks}
                  </Chip>
                ) : (
                  <Chip>Ungraded review</Chip>
                )}
              </div>

              {hasStructuredQuestions ? (
                <div className="stack" style={{ gap: 8 }}>
                  {assignment.questions.map((q, idx) => {
                    const currentVal = qMarks[q.id] ?? 0;
                    return (
                      <div
                        key={q.id}
                        style={{
                          padding: 8,
                          borderRadius: 8,
                          border: '1px solid var(--line)',
                          background: 'var(--bg-soft, rgba(127,127,127,0.06))',
                        }}
                      >
                        <div
                          className="row"
                          style={{ justifyContent: 'space-between', alignItems: 'center', gap: 6 }}
                        >
                          <strong style={{ fontSize: 13 }}>Q{idx + 1}</strong>
                          {assignment.graded ? (
                            <div className="row" style={{ gap: 4, alignItems: 'center' }}>
                              <input
                                type="number"
                                className="input field-sm mono"
                                aria-label={`Q${idx + 1} marks`}
                                min={0}
                                max={q.max_marks}
                                step="0.5"
                                style={{ width: 70 }}
                                value={currentVal}
                                onChange={(e) =>
                                  setQMarks((prev) => ({
                                    ...prev,
                                    [q.id]: Number(e.target.value),
                                  }))
                                }
                              />
                              <span className="muted" style={{ fontSize: 12 }}>
                                / {q.max_marks}
                              </span>
                            </div>
                          ) : (
                            <span className="muted" style={{ fontSize: 11 }}>
                              Ungraded
                            </span>
                          )}
                        </div>
                        <p className="muted" style={{ margin: '4px 0 0', fontSize: 12 }}>
                          {q.prompt}
                        </p>
                      </div>
                    );
                  })}
                </div>
              ) : assignment.graded ? (
                <div>
                  <label className="label" htmlFor="eval-manual-total">
                    Awarded Marks (out of {assignment.total_marks})
                  </label>
                  <input
                    id="eval-manual-total"
                    type="number"
                    min={0}
                    max={assignment.total_marks || 100}
                    step="0.5"
                    className="input mono"
                    value={manualTotal}
                    onChange={(e) => setManualTotal(Number(e.target.value))}
                  />
                </div>
              ) : (
                <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                  This is an ungraded task. Add optional feedback or annotations and submit review.
                </p>
              )}
            </div>

            <div>
              <label className="label" htmlFor="eval-sidebar-feedback">
                Evaluator Feedback
              </label>
              <textarea
                id="eval-sidebar-feedback"
                className="input"
                rows={4}
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder="Write question-wise remarks or suggestions for the student…"
              />
            </div>

            <div
              style={{
                border: '1px solid var(--line)',
                borderRadius: 10,
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 12 }}>AI &amp; Plagiarism Check</strong>
                <button
                  type="button"
                  className="btn field-sm"
                  disabled={plagBusy}
                  onClick={() => void onRunPlagCheck()}
                >
                  {plagBusy ? 'Scanning…' : 'Scan PDF'}
                </button>
              </div>
              {submission.ai_score !== null || submission.plag_score !== null ? (
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <Chip tone={(submission.ai_score ?? 0) >= 60 ? 'bad' : 'good'}>
                    AI: {submission.ai_score ?? 0}%
                  </Chip>
                  <Chip tone={(submission.plag_score ?? 0) >= 35 ? 'bad' : 'good'}>
                    Match: {submission.plag_score ?? 0}%
                  </Chip>
                </div>
              ) : (
                <span className="muted" style={{ fontSize: 12 }}>
                  Run scan to compare peer scripts and inspect AI writing likelihood.
                </span>
              )}
            </div>

            <div style={{ marginTop: 'auto', paddingTop: 8 }}>
              <button
                type="button"
                className="btn btn-primary"
                style={{ width: '100%' }}
                disabled={saving}
                onClick={() => void handleSubmit()}
              >
                {saving ? 'Submitting & releasing…' : 'Submit Script & Release Score'}
              </button>
            </div>
          </aside>
        </div>
      </div>
    </div>,
    document.body,
  );
}
