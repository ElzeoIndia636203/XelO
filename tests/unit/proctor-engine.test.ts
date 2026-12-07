import { describe, expect, it } from 'vitest';
import {
  shouldEmitDevtoolsViolation,
  shouldEmitResizeViolation,
  shouldEmitWithCooldown,
  shouldSuppressFocusBlur,
} from '../../src/lib/proctor-engine';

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

  it('suppresses BL-03 window blur right after BL-02 visibility emission on the same tab switch', () => {
    expect(shouldSuppressFocusBlur(10_000, 10_050)).toBe(true);
    expect(shouldSuppressFocusBlur(10_000, 12_000)).toBe(false);
    expect(shouldSuppressFocusBlur(0, 10_050)).toBe(false);
  });

  it('avoids DevTools false positives below 220px and enforces periodic cooldown', () => {
    expect(
      shouldEmitDevtoolsViolation({
        isFullscreen: true,
        fullscreenSupported: true,
        isTouchDevice: false,
        outerWidth: 1920,
        innerWidth: 1740, // 180px browser sidebar / zoom chrome
        outerHeight: 1080,
        innerHeight: 1000,
      }),
    ).toBe(false);

    expect(
      shouldEmitDevtoolsViolation({
        isFullscreen: true,
        fullscreenSupported: true,
        isTouchDevice: false,
        outerWidth: 1920,
        innerWidth: 1500, // 420px docked DevTools
        outerHeight: 1080,
        innerHeight: 1080,
      }),
    ).toBe(true);

    expect(shouldEmitWithCooldown(0, 30_000, 50_000)).toBe(true);
    expect(shouldEmitWithCooldown(40_000, 30_000, 50_000)).toBe(false);
    expect(shouldEmitWithCooldown(10_000, 30_000, 50_000)).toBe(true);
  });
});
