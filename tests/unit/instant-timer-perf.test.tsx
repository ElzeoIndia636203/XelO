// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { memo } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

let workbenchRenderCount = 0;

vi.mock('../../src/lib/supabase', () => ({
  rpc: vi.fn(async () => ({ ok: true })),
  fn: vi.fn(async () => ({})),
  supabase: {
    rpc: vi.fn(async () => ({
      data: {
        attempt_id: 'att-perf',
        test_id: 'test-perf',
        test_code: 'IT200',
        topic: 'Perf',
        total_marks: 10,
        allowed_langs: ['python'],
        prn: '200',
        student_name: 'Riya',
        submitted_at: null,
        total_score: 0,
        attendance_status: 'present',
        deadline: new Date(Date.now() + 600_000).toISOString(),
        server_now: new Date().toISOString(),
        progress: {
          current_idx: 0,
          locked_idx: -1,
          question_started_at: new Date().toISOString(),
          question_durations_sec: [300],
          question_deadline: new Date(Date.now() + 300_000).toISOString(),
          question_remaining_seconds: 300,
        },
        answers: {},
        proctor_config: {
          version: 1,
          level: 0,
          media: { camera: false, microphone: false, screenShare: false },
        },
        questions: [
          { id: 'q1', title: 'Q1', statement: 'S', difficulty: 'easy', marks: 10, co_code: 'CO1', visible_tests: [], hidden_count: 1 },
        ],
      },
      error: null,
    })),
    channel: vi.fn(() => ({
      on: function () { return this; },
      subscribe: function () { return this; },
    })),
    removeChannel: vi.fn(async () => {}),
  },
}));

vi.mock('../../src/lib/proctor-engine', () => ({
  useProctorEngine: () => {},
}));

vi.mock('../../src/lib/proctor-runtime', () => ({
  requestEntireScreenShare: vi.fn(async () => ({ entireScreen: true })),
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
  Workbench: memo(function MockWorkbench(props: { timerSlot?: React.ReactNode }) {
    workbenchRenderCount += 1;
    return <div data-testid="perf-workbench">{props.timerSlot}</div>;
  }),
}));

import { StudentInstantTestPage } from '../../src/app/pages/student/StudentInstantTestPage';

describe('Phase 6 QuestionTimer isolation', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    workbenchRenderCount = 0;
  });

  it('does not re-render Workbench on 1-second timer ticks', async () => {
    render(
      <MemoryRouter initialEntries={['/app/student/instant-test/att-perf']}>
        <Routes>
          <Route path="/app/student/instant-test/:attemptId" element={<StudentInstantTestPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText('Start Secure Check')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Start Secure Check'));
    await waitFor(() => expect(screen.getByTestId('perf-workbench')).toBeInTheDocument());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const rendersBaseline = workbenchRenderCount;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 3200));
    });

    // 3+ timer ticks elapsed inside QuestionTimer, but Workbench did not re-render
    expect(workbenchRenderCount).toBe(rendersBaseline);
  });
});
