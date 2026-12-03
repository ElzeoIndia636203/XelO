import { expect, test } from '@playwright/test';
import { makeProfile, setupSupabaseMocks } from './mockSupabase';

function makeAttemptPayload(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    attempt_id: 'att-e2e-1',
    test_id: 'test-e2e-1',
    test_code: 'IT901',
    topic: 'Dynamic Programming',
    total_marks: 20,
    allowed_langs: ['python'],
    prn: '21CS001',
    student_name: 'Student One',
    submitted_at: null,
    cheating_marked: false,
    ended_reason: null,
    total_score: 0,
    attendance_status: 'present',
    same_duration_per_q: false,
    total_duration_minutes: 20,
    question_durations: [10, 10],
    started_at: new Date(now - 5000).toISOString(),
    server_now: new Date(now).toISOString(),
    deadline: new Date(now + 1_200_000).toISOString(),
    remaining_seconds: 1200,
    progress: {
      current_idx: 0,
      locked_idx: -1,
      question_started_at: new Date(now - 5000).toISOString(),
      question_durations_sec: [600, 600],
      question_deadline: new Date(now + 595_000).toISOString(),
      question_remaining_seconds: 595,
    },
    proctor_config: {
      version: 1,
      level: 0,
      media: { camera: false, microphone: false, screenShare: false },
      ladder: { toast: 1, modal: 2, flag: 3, visit: 5 },
      score: { start: 100, clean: 85, reviewRequired: 60, dedupeSeconds: 60 },
      sampling: {
        faceMs: 1000,
        landmarksMs: 1000,
        objectsMs: 3000,
        identityMs: 60000,
        screenFrameMs: 10000,
        heartbeatMs: 15000,
        autosaveMs: 10000,
      },
    },
    pretest_count: 0,
    pretest_marks: 0,
    pretest_answers: {},
    pretest_draft: {},
    pretest_questions: [],
    answers: {},
    questions: [
      {
        id: 'q1',
        title: 'Q1 Fibonacci',
        statement: 'Compute Nth Fibonacci number.',
        difficulty: 'easy',
        marks: 10,
        co_code: 'CO1',
        visible_tests: [{ input: '5', expected: '5' }],
        hidden_count: 2,
      },
      {
        id: 'q2',
        title: 'Q2 Knapsack',
        statement: 'Compute 0/1 knapsack value.',
        difficulty: 'medium',
        marks: 10,
        co_code: 'CO2',
        visible_tests: [{ input: '3', expected: '10' }],
        hidden_count: 2,
      },
    ],
    ...overrides,
  };
}

test.describe('Instant Coding Test student flows', () => {
  test('attendance gate refresh, Q2 reload restoration, and exit confirmation', async ({ page }) => {
    await setupSupabaseMocks(page, { sessionProfile: makeProfile('student') });

    let attStatus = 'absent';
    let currentIdx = 0;
    let lockedIdx = -1;
    let submittedAt: string | null = null;

    await page.route('**/rest/v1/rpc/student_get_instant_attempt', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          makeAttemptPayload({
            attendance_status: attStatus,
            submitted_at: submittedAt,
            progress: {
              current_idx: currentIdx,
              locked_idx: lockedIdx,
              question_started_at: new Date().toISOString(),
              question_durations_sec: [600, 600],
              question_deadline: new Date(Date.now() + 595_000).toISOString(),
              question_remaining_seconds: 595,
            },
          }),
        ),
      });
    });

    await page.route('**/rest/v1/rpc/student_save_proctor_start', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    });

    await page.route('**/rest/v1/rpc/student_submit_instant_test', async (route) => {
      submittedAt = new Date().toISOString();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(0) });
    });

    await page.goto('/app/student/instant-test/att-e2e-1');

    // 1. Attendance gate blocks questions until faculty marks present
    await expect(page.getByText(/attendance has not been marked/i)).toBeVisible({ timeout: 10_000 });
    attStatus = 'present';
    await page.getByRole('button', { name: 'Refresh status' }).click();

    // 2. SecureCheckPanel passes (level 0) -> Workbench loads Q1
    await page.getByRole('checkbox').check();
    const startBtn = page.getByRole('button', { name: 'Enter fullscreen & start assessment' });
    await expect(startBtn).toBeEnabled({ timeout: 10_000 });
    await startBtn.click();
    await expect(page.getByText('Q1 Fibonacci')).toBeVisible({ timeout: 10_000 });

    // 3. Simulate server state at Q2 (Q1 locked) and reload page
    currentIdx = 1;
    lockedIdx = 0;
    await page.reload();
    await page.getByRole('checkbox').check();
    const startBtn2 = page.getByRole('button', { name: 'Enter fullscreen & start assessment' });
    await expect(startBtn2).toBeEnabled({ timeout: 10_000 });
    await startBtn2.click();
    await expect(page.getByText('Q2 Knapsack')).toBeVisible({ timeout: 10_000 });

    // 4. Exit button asks for confirmation; Cancel stays, Confirm submits & navigates
    await page.getByRole('button', { name: 'Submit test and exit' }).click();
    await expect(page.getByText(/You cannot re-enter after submitting/i)).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByText(/You cannot re-enter after submitting/i)).toBeHidden();

    await page.getByRole('button', { name: 'Submit test and exit' }).click();
    const confirmDialog = page.getByRole('alertdialog');
    await confirmDialog.getByRole('button', { name: 'Submit test and exit' }).click();
    await expect(page).toHaveURL(/\/app\/student$/);
  });

  test('submit failure shows retry banner and recovers on retry', async ({ page }) => {
    await setupSupabaseMocks(page, { sessionProfile: makeProfile('student') });

    let failSubmit = true;
    await page.route('**/rest/v1/rpc/student_get_instant_attempt', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(makeAttemptPayload()),
      });
    });
    await page.route('**/rest/v1/rpc/student_save_proctor_start', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    });
    await page.route('**/rest/v1/rpc/student_submit_instant_test', async (route) => {
      if (failSubmit) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'network_error' }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(10) });
    });

    await page.goto('/app/student/instant-test/att-e2e-1');
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Enter fullscreen & start assessment' }).click();
    await expect(page.getByText('Q1 Fibonacci')).toBeVisible({ timeout: 10_000 });

    await page.getByRole('button', { name: 'Submit test and exit' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Submit test and exit' }).click();

    await expect(page.getByText(/Not submitted yet/i)).toBeVisible({ timeout: 10_000 });
    failSubmit = false;
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByText('Assessment submitted.')).toBeVisible({ timeout: 10_000 });
  });
});
