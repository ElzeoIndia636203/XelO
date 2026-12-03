export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  const maxLen = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < maxLen; i += 1) {
    const byteA = bufA.at(i) ?? 0;
    const byteB = bufB.at(i) ?? 0;
    diff |= byteA ^ byteB;
  }
  return diff === 0 && bufA.length > 0;
}

export function validateSafeAppPath(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith('/app')) return null;
  if (trimmed.startsWith('//') || trimmed.includes('\\')) return null;
  // Must be exact '/app' or start with '/app/' or '/app?' or '/app#'
  if (
    trimmed !== '/app' &&
    !trimmed.startsWith('/app/') &&
    !trimmed.startsWith('/app?') &&
    !trimmed.startsWith('/app#')
  ) {
    return null;
  }
  try {
    const parsed = new URL(trimmed, 'https://xeio.invalid');
    if (parsed.origin !== 'https://xeio.invalid') return null;
    if (parsed.pathname !== '/app' && !parsed.pathname.startsWith('/app/')) return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}
