interface Env {
  ZEPTO_API_KEY?: string;
  ZEPTO_FROM_EMAIL?: string;
  CONTACT_TO_EMAIL?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function jsonRes(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
  const { request, env } = context;
  const raw = await request.text();
  if (raw.length > 16_384) {
    return jsonRes({ ok: false, error: 'payload_too_large' }, 413);
  }

  let data: Record<string, unknown>;
  try {
    data = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return jsonRes({ ok: false, error: 'invalid_json' }, 400);
  }

  const subject = String(data.subject ?? 'XeIO query').trim().slice(0, 180);
  const topic = String(data.topic ?? 'General').trim().slice(0, 80);
  const name = String(data.name ?? '').trim().slice(0, 120);
  const inst = String(data.inst ?? '').trim().slice(0, 180);
  const replyEmail = String(data.email ?? '').trim().slice(0, 180);
  const msg = String(data.msg ?? '').trim().slice(0, 4000);

  if (msg.length < 3 && !name && !inst) {
    return jsonRes({ ok: false, error: 'message_required' }, 400);
  }

  const zeptoKey = env.ZEPTO_API_KEY?.trim();
  if (!zeptoKey) {
    return jsonRes({ ok: true, sent: false, fallback: 'mailto' }, 200);
  }

  const fromAddress = env.ZEPTO_FROM_EMAIL?.trim() || 'noreply@xeio.in';
  const toAddress = env.CONTACT_TO_EMAIL?.trim() || 'connect@flyy4.com';
  const authHeader = zeptoKey.startsWith('Zoho-enczapikey ') ? zeptoKey : `Zoho-enczapikey ${zeptoKey}`;

  const payload: Record<string, unknown> = {
    from: { address: fromAddress, name: 'XeIO by Elzeo' },
    to: [{ email_address: { address: toAddress, name: 'Elzeo XeIO Team' } }],
    subject: `[XeIO · ${topic}] ${subject || 'Demo / Query'}`,
    htmlbody: [
      `<h2>${escapeHtml(subject || 'XeIO Website Query')}</h2>`,
      `<p><strong>Topic:</strong> ${escapeHtml(topic)}</p>`,
      name ? `<p><strong>Name:</strong> ${escapeHtml(name)}</p>` : '',
      inst ? `<p><strong>Institution:</strong> ${escapeHtml(inst)}</p>` : '',
      replyEmail ? `<p><strong>Reply email:</strong> ${escapeHtml(replyEmail)}</p>` : '',
      `<hr><p style="white-space:pre-wrap">${escapeHtml(msg || '(No message body)')}</p>`,
    ].join(''),
  };

  if (replyEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyEmail)) {
    payload.reply_to = [{ address: replyEmail, name: name || replyEmail }];
  }

  const res = await fetch('https://api.zeptomail.in/v1.1/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: authHeader,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    return jsonRes({ ok: false, sent: false, error: 'mail_delivery_failed' }, 502);
  }

  return jsonRes({ ok: true, sent: true }, 200);
}
