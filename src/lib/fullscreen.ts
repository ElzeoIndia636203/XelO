/** Best-effort browser fullscreen entry (requires user gesture in most browsers). */
export function enterFullscreen(): void {
  if (typeof document === 'undefined') return;
  if (document.fullscreenElement) return;
  void document.documentElement.requestFullscreen?.().catch(() => {});
}

/** Exit fullscreen if currently active. */
export function exitFullscreen(): void {
  if (typeof document === 'undefined') return;
  if (!document.fullscreenElement) return;
  void document.exitFullscreen?.().catch(() => {});
}
