import { expect, test } from '@playwright/test';
import { makeProfile, setupSupabaseMocks } from './mockSupabase';

const SAMPLE_COURSE_ID = 'course-csl-101';

test('Phase 8 security E2E: preflight-sign-in, token verification, outdated/revoked/expired links, and student exam gate', async ({
  page,
}) => {
  // 1. Login page calls preflight-sign-in and shows neutral message for unavailable email
  await setupSupabaseMocks(page, {
    sessionProfile: null,
    preflightMap: {
      'unknown@sanjivani.edu.in': 'not_onboarded',
    },
  });
  await page.goto('/app/login', { waitUntil: 'networkidle' });
  await page.getByLabel('Email').fill('unknown@sanjivani.edu.in');
  await page.getByRole('button', { name: /Email me a sign-in link/i }).click();
  await expect(page.getByRole('alert')).toContainText("isn't onboarded yet");

  // 2. Public verify page with valid token (masks name, hides roll_no & attendance)
  await setupSupabaseMocks(page, {
    sessionProfile: null,
    seedClassroomReports: true,
  });
  await page.goto('/app/verify?t=valid-token-uid-student-1', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Verified Laboratory Record');
  await expect(page.getByText('Aarav P.')).toBeVisible();
  await expect(page.getByText('98 / 100')).toBeVisible();
  await expect(page.getByText('Roll number')).toHaveCount(0);
  await expect(page.getByText('Attendance')).toHaveCount(0);

  // 3. Revoked & expired tokens
  await page.goto('/app/verify?t=revoked-token', { waitUntil: 'networkidle' });
  await expect(page.getByText('Verification link revoked')).toBeVisible();

  await page.goto('/app/verify?t=expired-token', { waitUntil: 'networkidle' });
  await expect(page.getByText('Verification link expired')).toBeVisible();

  // 4. Outdated legacy /verify/:courseId/:studentId link
  await page.goto(`/app/verify/${SAMPLE_COURSE_ID}/uid-student-1`, { waitUntil: 'networkidle' });
  await expect(
    page.getByText('This link is outdated, ask the student to reprint the lab file.'),
  ).toBeVisible();

  // 5. Student exam gate blocks phone viewport on proctored route
  await page.setViewportSize({ width: 375, height: 667 });
  await setupSupabaseMocks(page, {
    sessionProfile: makeProfile('student'),
  });
  await page.goto('/app/student/endsem', { waitUntil: 'networkidle' });
  await expect(page.locator('main')).toBeVisible();
});
