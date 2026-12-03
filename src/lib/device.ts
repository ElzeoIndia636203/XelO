export interface DeviceEnv {
  userAgent?: string;
  maxTouchPoints?: number;
  coarsePointer?: boolean;
  screenWidth?: number;
  screenHeight?: number;
  fullscreenSupported?: boolean;
  cameraSupported?: boolean;
  wasmSupported?: boolean;
}

export interface FailedCapabilityCheck {
  key: 'device_phone' | 'device_tablet' | 'fullscreen_unsupported' | 'camera_unsupported' | 'wasm_unsupported';
  label: string;
  detail: string;
}

export interface ExamCapability {
  isPhone: boolean;
  isTablet: boolean;
  hasCoarsePointer: boolean;
  fullscreenSupported: boolean;
  cameraSupported: boolean;
  wasmSupported: boolean;
  allowed: boolean;
  failedChecks: FailedCapabilityCheck[];
}

export function detectExamCapability(env?: DeviceEnv): ExamCapability {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const win = typeof window !== 'undefined' ? window : undefined;
  const doc = typeof document !== 'undefined' ? document : undefined;

  const ua = env?.userAgent ?? nav?.userAgent ?? '';
  const maxTouchPoints = env?.maxTouchPoints ?? nav?.maxTouchPoints ?? 0;

  const hasCoarsePointer =
    env?.coarsePointer ??
    (win && typeof win.matchMedia === 'function'
      ? win.matchMedia('(pointer: coarse)').matches
      : false);

  const screenW = env?.screenWidth ?? win?.screen?.width ?? 1366;
  const screenH = env?.screenHeight ?? win?.screen?.height ?? 768;
  const minDim = Math.min(screenW, screenH);

  const uaPhone = /iPhone|iPod|Android.*Mobile|Windows Phone|BlackBerry|Opera Mini|IEMobile/i.test(ua);
  const uaTablet =
    /iPad|Tablet|PlayBook|Silk/i.test(ua) ||
    (/Android/i.test(ua) && !/Mobile/i.test(ua)) ||
    (/Macintosh/i.test(ua) && maxTouchPoints > 1);

  const isPhone = uaPhone || (!uaTablet && hasCoarsePointer && minDim > 0 && minDim < 640);
  const isTablet = !isPhone && (uaTablet || (hasCoarsePointer && minDim >= 640));

  const fullscreenSupported =
    env?.fullscreenSupported ??
    Boolean(
      doc &&
        typeof doc.documentElement?.requestFullscreen === 'function' &&
        doc.fullscreenEnabled !== false,
    );

  const cameraSupported =
    env?.cameraSupported ??
    Boolean(nav?.mediaDevices && typeof nav.mediaDevices.getUserMedia === 'function');

  const wasmSupported =
    env?.wasmSupported ??
    (typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function');

  const failedChecks: FailedCapabilityCheck[] = [];

  if (isPhone) {
    failedChecks.push({
      key: 'device_phone',
      label: 'Desktop or laptop required',
      detail: 'Phones cannot run proctored exams.',
    });
  } else if (isTablet) {
    failedChecks.push({
      key: 'device_tablet',
      label: 'Desktop or laptop required',
      detail: 'Tablets are not permitted for proctored exams.',
    });
  }

  if (!fullscreenSupported) {
    failedChecks.push({
      key: 'fullscreen_unsupported',
      label: 'Fullscreen API',
      detail: 'This browser does not support required fullscreen mode.',
    });
  }

  if (!cameraSupported) {
    failedChecks.push({
      key: 'camera_unsupported',
      label: 'Camera & microphone',
      detail: 'Browser camera/microphone access (getUserMedia) is unavailable.',
    });
  }

  if (!wasmSupported) {
    failedChecks.push({
      key: 'wasm_unsupported',
      label: 'WebAssembly',
      detail: 'WebAssembly is required for browser-side proctor checks.',
    });
  }

  return {
    isPhone,
    isTablet,
    hasCoarsePointer,
    fullscreenSupported,
    cameraSupported,
    wasmSupported,
    allowed: failedChecks.length === 0,
    failedChecks,
  };
}
