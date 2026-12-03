import { describe, expect, it } from 'vitest';
import { detectExamCapability } from '../../src/lib/device';
import { safeGetItem, safeRemoveItem, safeSetItem } from '../../src/lib/safeStorage';

describe('detectExamCapability', () => {
  it('allows desktop Chrome/Edge with fullscreen, camera, and wasm', () => {
    const cap = detectExamCapability({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
      maxTouchPoints: 0,
      coarsePointer: false,
      screenWidth: 1366,
      screenHeight: 768,
      fullscreenSupported: true,
      cameraSupported: true,
      wasmSupported: true,
    });

    expect(cap.isPhone).toBe(false);
    expect(cap.isTablet).toBe(false);
    expect(cap.hasCoarsePointer).toBe(false);
    expect(cap.allowed).toBe(true);
    expect(cap.failedChecks).toHaveLength(0);
  });

  it('blocks Android phone and iPhone Safari', () => {
    const androidPhone = detectExamCapability({
      userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 6a) AppleWebKit/537.36 Mobile Safari/537.36',
      maxTouchPoints: 5,
      coarsePointer: true,
      screenWidth: 360,
      screenHeight: 640,
      fullscreenSupported: true,
      cameraSupported: true,
      wasmSupported: true,
    });
    expect(androidPhone.isPhone).toBe(true);
    expect(androidPhone.allowed).toBe(false);
    expect(androidPhone.failedChecks.some((c) => c.key === 'device_phone')).toBe(true);

    const iphone = detectExamCapability({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1',
      maxTouchPoints: 5,
      coarsePointer: true,
      screenWidth: 375,
      screenHeight: 667,
      fullscreenSupported: false,
      cameraSupported: true,
      wasmSupported: true,
    });
    expect(iphone.isPhone).toBe(true);
    expect(iphone.fullscreenSupported).toBe(false);
    expect(iphone.allowed).toBe(false);
    expect(iphone.failedChecks.map((c) => c.key)).toContain('device_phone');
    expect(iphone.failedChecks.map((c) => c.key)).toContain('fullscreen_unsupported');
  });

  it('blocks iPad / tablet devices for proctored exams', () => {
    const ipad = detectExamCapability({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
      maxTouchPoints: 5,
      coarsePointer: true,
      screenWidth: 768,
      screenHeight: 1024,
      fullscreenSupported: true,
      cameraSupported: true,
      wasmSupported: true,
    });
    expect(ipad.isPhone).toBe(false);
    expect(ipad.isTablet).toBe(true);
    expect(ipad.allowed).toBe(false);
    expect(ipad.failedChecks.some((c) => c.key === 'device_tablet')).toBe(true);
  });

  it('flags missing camera or WebAssembly on desktop', () => {
    const cap = detectExamCapability({
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0',
      maxTouchPoints: 0,
      coarsePointer: false,
      screenWidth: 1366,
      screenHeight: 768,
      fullscreenSupported: true,
      cameraSupported: false,
      wasmSupported: false,
    });
    expect(cap.allowed).toBe(false);
    expect(cap.failedChecks.map((c) => c.key)).toEqual(['camera_unsupported', 'wasm_unsupported']);
  });
});

describe('safeStorage', () => {
  it('reads, writes, and removes using in-memory fallback in node', () => {
    safeSetItem('xeio_test_key', '42', 'local');
    expect(safeGetItem('xeio_test_key', 'local')).toBe('42');
    safeRemoveItem('xeio_test_key', 'local');
    expect(safeGetItem('xeio_test_key', 'local')).toBeNull();
  });
});
