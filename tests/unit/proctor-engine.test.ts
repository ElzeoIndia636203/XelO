import { describe, expect, it } from 'vitest';
import { shouldEmitResizeViolation } from '../../src/lib/proctor-engine';

describe('proctor-engine resize heuristic', () => {
  it('never emits a not-fullscreen violation on a phone-sized touch viewport', () => {
    expect(
      shouldEmitResizeViolation({
        isFullscreen: false,
        isTouchDevice: true,
        fullscreenSupported: false,
        innerWidth: 360,
        innerHeight: 640,
        availWidth: 1366,
        availHeight: 768,
      }),
    ).toBe(false);

    expect(
      shouldEmitResizeViolation({
        isFullscreen: false,
        isTouchDevice: true,
        fullscreenSupported: true,
        innerWidth: 375,
        innerHeight: 550,
        availWidth: 375,
        availHeight: 667,
      }),
    ).toBe(false);
  });

  it('does not emit when desktop is in fullscreen, and emits when desktop shrinks outside fullscreen', () => {
    expect(
      shouldEmitResizeViolation({
        isFullscreen: true,
        isTouchDevice: false,
        fullscreenSupported: true,
        innerWidth: 1000,
        innerHeight: 600,
        availWidth: 1366,
        availHeight: 768,
      }),
    ).toBe(false);

    expect(
      shouldEmitResizeViolation({
        isFullscreen: false,
        isTouchDevice: false,
        fullscreenSupported: true,
        innerWidth: 900,
        innerHeight: 600,
        availWidth: 1366,
        availHeight: 768,
      }),
    ).toBe(true);
  });
});
