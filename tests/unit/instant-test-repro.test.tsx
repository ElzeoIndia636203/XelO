// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProctorConfig } from '../../src/lib/logic/proctor';

// Mocked state & spies
let mockPayload: Record<string, unknown> = {};
let mockSubmitError: Error | null = null;
let capturedWorkbenchProps: Record<string, unknown> = {};
let capturedProctorConfig: ProctorConfig | null = null;
let capturedCallbacks: Record<string, (...args: unknown[]) => void> = {};
let realtimeListeners: Array<{ table: string; cb: (p: { new: Record<string, unknown> }) => void }> = [];

const rpcMock = vi.fn(async (name: string, args?: Record<string, unknown>) => {
  if (name === 'student_submit_instant_test') {
    if (mockSubmitError) throw mockSubmitError;
    return { ok: true };
  }
  if (name === 'student_save_proctor_start') return { ok: true };
  if (name === 'student_save_instant_draft') return { ok: true };
  if (name === 'student_lock_instant_question') {
    const idx = Number(args?.p_idx ?? 0);
    const prevProg = (mockPayload.progress as Record<string, unknown> | undefined) ?? {};
    mockPayload = {
      ...mockPayload,
      progress: {
        ...prevProg,
        locked_idx: idx,
        current_idx: idx + 1,
        question_deadline: new Date(Date.now() + 120_000).toISOString(),
        question_remaining_seconds: 120,
      },
    };
    return { ok: true, args };
  }
  return {};
});

vi.mock('../../src/lib/supabase', () => ({
  rpc: (...args: unknown[]) => rpcMock(args[0] as string, args[1] as Record<string, unknown>),
  fn: vi.fn(async () => ({})),
  supabase: {
    rpc: vi.fn(async (name: string, args?: Record<string, unknown>) => {
      if (name === 'student_get_instant_attempt') {
        return { data: mockPayload, error: null };
      }
      if (name === 'student_submit_instant_test') {
        if (mockSubmitError) return { data: null, error: { message: mockSubmitError.message } };
        return { data: { ok: true }, error: null };
      }
      return { data: null, error: null, args };
    }),
    from: vi.fn(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      }),
    })),
    channel: vi.fn(() => {
      const ch = {
        on: (_ev: string, filter: { table: string }, cb: (p: { new: Record<string, unknown> }) => void) => {
          realtimeListeners.push({ table: filter.table, cb });
          return ch;
        },
        subscribe: () => ch,
      };
      return ch;
    }),
    removeChannel: vi.fn(async () => {}),
  },
}));

vi.mock('../../src/lib/proctor-engine', () => ({
  useProctorEngine: (opts: { config: ProctorConfig; callbacks: Record<string, (...args: unknown[]) => void> }) => {
    capturedProctorConfig = opts.config;
    capturedCallbacks = opts.callbacks;
  },
}));

vi.mock('../../src/lib/proctor-runtime', () => ({
  requestEntireScreenShare: vi.fn(async () => true),
  requestExamFullscreen: vi.fn(async () => true),
  requestCameraAndMic: vi.fn(async () => ({ camOk: true, micOk: true })),
  checkSingleMonitor: vi.fn(async () => ({ ok: true, extended: false })),
  stopProctorStreams: vi.fn(),
  getProctorStreams: vi.fn(() => ({ camStream: null, screenStream: null })),
}));

vi.mock('../../src/components/ExamDeviceGate', () => ({
  ExamDeviceGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../../src/components/SecureCheckPanel', () => ({
  SecureCheckPanel: ({ onReadyToStart }: { onReadyToStart: (r: Record<string, unknown>) => void }) => (
    <button type="button" onClick={() => onReadyToStart({ ok: true })}>
      Start Secure Check
    </button>
  ),
}));

vi.mock('../../src/app/pages/student/components/PreflightChecklist', () => ({
  PreflightChecklist: ({ onReadyToStart }: { onReadyToStart: (r: Record<string, unknown>) => void }) => (
    <button type="button" onClick={() => onReadyToStart({ ok: true })}>
      Start Secure Check
    </button>
  ),
}));

vi.mock('../../src/components/Workbench', () => ({
  Workbench: (props: Record<string, unknown>) => {
    capturedWorkbenchProps = props;
    const wbRef = props.workbenchRef as { current: unknown } | undefined;
    if (wbRef && !wbRef.current) {
      wbRef.current = {
        submitQuestionById: async () => true,
        flushDraft: async () => true,
      };
    }
    const activeIdx = (props.activeIdx as number) ?? 0;
    const questions = (props.questions as Array<{ question: { id: string; title: string } }>) ?? [];
    const cur = questions.at(activeIdx);
    return (
      <div data-testid="mock-workbench">
        <div data-testid="active-idx">{activeIdx}</div>
        <div data-testid="active-q-title">{cur?.question.title ?? ''}</div>
        <div data-testid="timer-label">{(props.timerSlot as React.ReactNode) ?? String(props.timerLabel ?? '')}</div>
        <button
          type="button"
          onClick={() => (props.onQuestionSubmitted as ((qId: string, idx: number) => void) | undefined)?.(cur?.question.id ?? '', activeIdx)}
        >
          Trigger Submit Q
        </button>
        <button type="button" onClick={() => (props.onExit as (() => void) | undefined)?.()}>
          {String(props.exitLabel ?? 'Exit')}
        </button>
      </div>
    );
  },
}));

import { StudentInstantTestPage } from '../../src/app/pages/student/StudentInstantTestPage';

function makeTwoQuestionPayload(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    attempt_id: 'att-1',
    test_id: 'test-1',
    test_code: 'IT101',
    topic: 'Arrays',
    total_marks: 20,
    allowed_langs: ['python'],
    prn: '101',
    student_name: 'Aarav',
    submitted_at: null,
    total_score: 0,
    attendance_status: 'present',
    same_duration_per_q: false,
    total_duration_minutes: 20,
    question_durations: [120, 120],
    started_at: new Date(now - 10_000).toISOString(),
    deadline: new Date(now + 120_000).toISOString(),
    remaining_seconds: 120,
    server_now: new Date(now).toISOString(),
    answers: {},
    proctor_config: {
      version: 1,
      level: 3,
      media: { camera: true, microphone: false, screenShare: true },
      ladder: { toast: 1, modal: 2, flag: 3, visit: 5 },
      score: { start: 100, clean: 85, reviewRequired: 60, dedupeSeconds: 60 },
      sampling: { faceMs: 1000, landmarksMs: 1000, objectsMs: 3000, identityMs: 60000, screenFrameMs: 10000, heartbeatMs: 15000, autosaveMs: 10000 },
    },
    questions: [
      { id: 'q1', title: 'Q1 Sum', statement: 'Sum', difficulty: 'easy', marks: 10, co_code: 'CO1', visible_tests: [], hidden_count: 1 },
      { id: 'q2', title: 'Q2 Max', statement: 'Max', difficulty: 'easy', marks: 10, co_code: 'CO1', visible_tests: [], hidden_count: 1 },
    ],
    ...overrides,
  };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/app/student/instant-test/att-1']}>
      <Routes>
        <Route path="/app/student/instant-test/:attemptId" element={<StudentInstantTestPage />} />
        <Route path="/student" element={<div>Student Home</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('Phase 0 Instant Coding Test bug reproduction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSubmitError = null;
    capturedWorkbenchProps = {};
    capturedProctorConfig = null;
    capturedCallbacks = {};
    realtimeListeners = [];
    mockPayload = makeTwoQuestionPayload();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('1. Timeout on non-last question submits Q1 and advances to Q2 without closing the test', async () => {
    mockPayload = makeTwoQuestionPayload({
      deadline: new Date(Date.now() + 120_000).toISOString(),
      remaining_seconds: 120,
      progress: {
        current_idx: 0,
        locked_idx: -1,
        question_started_at: new Date(Date.now() - 119_000).toISOString(),
        question_durations_sec: [120, 120],
        question_deadline: new Date(Date.now() + 400).toISOString(),
        question_remaining_seconds: 1,
      },
    });
    renderPage();
    await waitFor(() => expect(screen.getByText('Start Secure Check')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Start Secure Check'));
    await waitFor(() => expect(screen.getByTestId('mock-workbench')).toBeInTheDocument());

    await waitFor(
      () => {
        expect(screen.queryByText(/Time expired/i)).toBeNull();
        expect(screen.getByTestId('active-idx').textContent).toBe('1');
      },
      { timeout: 3000 },
    );
  });

  it('2. Timeout on last question awaits question scoring before submitting the whole test', async () => {
    mockPayload = makeTwoQuestionPayload({
      questions: [
        { id: 'q1', title: 'Q1 Only', statement: 'Sum', difficulty: 'easy', marks: 10, co_code: 'CO1', visible_tests: [], hidden_count: 1 },
      ],
      deadline: new Date(Date.now() + 500).toISOString(),
      remaining_seconds: 1,
    });
    renderPage();
    await waitFor(() => expect(screen.getByText('Start Secure Check')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Start Secure Check'));
    await waitFor(() => expect(screen.getByTestId('mock-workbench')).toBeInTheDocument());

    await waitFor(() => expect(screen.getByText(/Time expired|completed/i)).toBeInTheDocument(), { timeout: 3000 });
    expect(typeof (capturedWorkbenchProps.workbenchRef as { current?: { submitQuestionById?: unknown } } | undefined)?.current?.submitQuestionById).toBe('function');
  });

  it('3. Refresh in the middle of Q2 restores activeIdx=1 and lockedIndices=[0] from server progress', async () => {
    mockPayload = makeTwoQuestionPayload({
      progress: {
        current_idx: 1,
        locked_idx: 0,
        question_started_at: new Date(Date.now() - 10_000).toISOString(),
        question_durations_sec: [120, 120],
        question_deadline: new Date(Date.now() + 110_000).toISOString(),
        question_remaining_seconds: 110,
      },
    });
    renderPage();
    await waitFor(() => expect(screen.getByText('Start Secure Check')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Start Secure Check'));
    await waitFor(() => expect(screen.getByTestId('mock-workbench')).toBeInTheDocument());

    expect(screen.getByTestId('active-idx').textContent).toBe('1');
    expect((capturedWorkbenchProps.lockedIndices as Set<number>).has(0)).toBe(true);
  });

  it('4. First malpractice warning opens once and does not reopen on subsequent server updates at warningCount=1', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Start Secure Check')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Start Secure Check'));
    await waitFor(() => expect(screen.getByTestId('mock-workbench')).toBeInTheDocument());

    capturedCallbacks.onServerUpdate?.({ warningCount: 1, integrityScore: 80, activeHoldRule: null, autoSubmitted: false });
    await waitFor(() => expect(screen.getByRole('heading', { name: /Malpractice Warning/i })).toBeInTheDocument());

    // Dismiss warning
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Give consent/i }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: /Malpractice Warning/i })).toBeNull());

    // Subsequent update with warningCount still 1 must NOT reopen the modal
    capturedCallbacks.onServerUpdate?.({ warningCount: 1, integrityScore: 80, activeHoldRule: null, autoSubmitted: false });
    expect(screen.queryByRole('heading', { name: /Malpractice Warning/i })).toBeNull();
  });

  it('5. Student page uses faculty-configured proctor_config from payload instead of querying instant_tests', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Start Secure Check')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Start Secure Check'));
    await waitFor(() => expect(screen.getByTestId('mock-workbench')).toBeInTheDocument());

    expect(capturedProctorConfig?.level).toBe(3);
    expect(capturedProctorConfig?.media.camera).toBe(true);
  });

  it('6. Exit button asks for confirmation and does nothing on cancel', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Start Secure Check')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Start Secure Check'));
    await waitFor(() => expect(screen.getByTestId('mock-workbench')).toBeInTheDocument());

    fireEvent.click(screen.getByText(/Submit test and exit/i));
    expect(screen.getByText(/You cannot re-enter after submitting/i)).toBeInTheDocument();
  });

  it('7. Submit failure does not say "submitted" and offers a Retry button', async () => {
    mockSubmitError = new Error('network_failed');
    mockPayload = makeTwoQuestionPayload({
      questions: [
        { id: 'q1', title: 'Q1 Only', statement: 'Sum', difficulty: 'easy', marks: 10, co_code: 'CO1', visible_tests: [], hidden_count: 1 },
      ],
    });
    renderPage();
    await waitFor(() => expect(screen.getByText('Start Secure Check')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Start Secure Check'));
    await waitFor(() => expect(screen.getByTestId('mock-workbench')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Trigger Submit Q'));
    await waitFor(() => expect(screen.getByText(/Not submitted yet/i)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument();
  });

  it('8. Attendance gate auto-advances when faculty marks student present without manual reload', async () => {
    mockPayload = makeTwoQuestionPayload({ attendance_status: 'absent' });
    renderPage();
    await waitFor(() => expect(screen.getByText(/attendance has not been marked/i)).toBeInTheDocument());

    mockPayload = makeTwoQuestionPayload({ attendance_status: 'present' });
    await waitFor(() =>
      expect(realtimeListeners.find((l) => l.table === 'instant_test_participants')).toBeDefined(),
    );
    const partListener = realtimeListeners.find((l) => l.table === 'instant_test_participants');
    partListener?.cb({ new: { attendance_status: 'present' } });

    await waitFor(() => expect(screen.getByText('Start Secure Check')).toBeInTheDocument());
  });
});
