export function extractClientIp(headers: Headers): string {
  const cfIp = headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const xff = headers.get('x-forwarded-for')?.trim();
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return 'unknown';
}

export async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value.trim());
  const buf = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function buildUniformOtpRequestResponse({
  otpId,
  expiresAt,
  matchCode,
  whatsappSent,
  whatsappReason,
  channel,
}: {
  otpId: string;
  expiresAt: string;
  matchCode: string;
  whatsappSent: boolean;
  whatsappReason?: string | null;
  channel: 'app' | 'whatsapp';
}) {
  return {
    otpId,
    expiresAt,
    matchCode,
    whatsappSent,
    whatsappReason:
      channel === 'whatsapp' ? (whatsappReason ?? (whatsappSent ? 'ok' : 'unavailable')) : null,
    cooldownSeconds: channel === 'whatsapp' && whatsappSent ? 120 : 0,
  };
}
