import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { makeProfile, setupSupabaseMocks } from './mockSupabase';

const VIEWPORTS = [
  { width: 320, height: 568, shot: false },
  { width: 360, height: 640, shot: true },
  { width: 375, height: 667, shot: true },
  { width: 768, height: 1024, shot: true },
  { width: 1366, height: 768, shot: true },
] as const;

const ROUTES = [
  { name: 'home', path: '/app/student' },
  { name: 'classroom', path: '/app/student/classroom' },
  { name: 'lab-ide', path: '/app/student/lab/sess-1' },
  { name: 'lab-file', path: '/app/student/lab-file' },
  { name: 'endsem', path: '/app/student/endsem' },
] as const;

const stage = process.env.UI_REVIEW_STAGE;
const checkOverflow = process.env.UI_REVIEW_CHECK_OVERFLOW !== '0';

test('student portal viewports: capture review screenshots, check overflow, and run axe', async ({ page }) => {
  test.setTimeout(90_000);
  await setupSupabaseMocks(page, {
    sessionProfile: makeProfile('student'),
    seedClassroomReports: true,
    seedPrep: true,
    seedRun: 'live',
  });

  if (stage) {
    mkdirSync(join(process.cwd(), 'docs', 'ui-review', stage), { recursive: true });
  }

  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const route of ROUTES) {
      await page.goto(route.path, { waitUntil: 'networkidle' });
      await page.waitForTimeout(200);

      if (checkOverflow) {
        const overflow = await page.evaluate(() => {
          const el = document.scrollingElement || document.documentElement;
          return {
            scrollWidth: el.scrollWidth,
            innerWidth: window.innerWidth,
          };
        });
        expect(
          overflow.scrollWidth,
          `${route.name} at ${vp.width}x${vp.height} overflowed (${overflow.scrollWidth} > ${overflow.innerWidth})`,
        ).toBeLessThanOrEqual(overflow.innerWidth);
      }

      if (vp.width === 375 || vp.width === 1366) {
        const axe = await new AxeBuilder({ page }).exclude('.cm-scroller').analyze();
        const seriousOrCritical = axe.violations.filter(
          (v) => v.impact === 'serious' || v.impact === 'critical',
        );
        expect(
          seriousOrCritical,
          `Axe violations on ${route.name} at ${vp.width}px: ${JSON.stringify(seriousOrCritical.map((v) => v.id))}`,
        ).toEqual([]);
      }

      if (stage && vp.shot) {
        await page.screenshot({
          path: join(process.cwd(), 'docs', 'ui-review', stage, `${route.name}-${vp.width}x${vp.height}.png`),
          fullPage: false,
        });
      }
    }
  }
});
