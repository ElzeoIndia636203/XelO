import { expect, test } from '@playwright/test';
import { makeProfile, setupSupabaseMocks } from './mockSupabase';

test('Phase 5: failed fetch shows ErrorState and Retry recovers; offline banner toggles with connectivity', async ({
  page,
  context,
}) => {
  await setupSupabaseMocks(page, {
    sessionProfile: makeProfile('student'),
    seedClassroomReports: true,
    seedPrep: true,
    seedRun: 'live',
  });

  let failHome = true;
  await page.route('**/rest/v1/rpc/student_home_summary', async (route) => {
    if (failHome) {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'internal_error' }),
      });
      return;
    }
    await route.fallback();
  });

  await page.goto('/app/student');

  // ErrorState with Retry button should appear
  const retryBtn = page.getByRole('button', { name: 'Retry' });
  await expect(retryBtn).toBeVisible({ timeout: 10_000 });

  // Recover on Retry
  failHome = false;
  await retryBtn.click();
  await expect(page.getByText('No courses enrolled yet')).toBeVisible({ timeout: 10_000 });

  // Offline banner appears and disappears
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(page.getByText('You are offline. Changes will sync when your connection returns.')).toBeVisible();

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText('You are offline. Changes will sync when your connection returns.')).toBeHidden();
});
