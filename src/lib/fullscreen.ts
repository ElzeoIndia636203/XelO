export type FullscreenResult = 'entered' | 'unsupported' | 'denied';

/** Best-effort browser fullscreen entry (requires user gesture in most browsers). */
export async function enterFullscreen(): Promise<FullscreenResult> {
  if (typeof document === 'undefined') return 'unsupported';
  if (document.fullscreenElement) return 'entered';
  const el = document.documentElement;
  if (!el || typeof el.requestFullscreen !== 'function' || document.fullscreenEnabled === false) {
    return 'unsupported';
  }
  try {
    await el.requestFullscreen();
    return 'entered';
  } catch {
    return 'denied';
  }
}

/** Exit fullscreen if currently active. */
export async function exitFullscreen(): Promise<void> {
  if (typeof document === 'undefined') return;
  if (!document.fullscreenElement || typeof document.exitFullscreen !== 'function') return;
  try {
    await document.exitFullscreen();
  } catch {
    // Ignore exit errors
  }
}
