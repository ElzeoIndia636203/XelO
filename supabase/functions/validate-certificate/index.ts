import { adminClient, userClient } from '../_shared/clients.ts';
import { fetchWithTimeout, json, readJsonBody, withHandler } from '../_shared/http.ts';
import { checkRateLimit } from '../_shared/rate-limit.ts';

function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === '127.0.0.1' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h.startsWith('10.') ||
    h.startsWith('192.168.') ||
    h.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  ) {
    return true;
  }
  return false;
}

function decodeHtml(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMeta(html: string, key: string): string {
  const target = key.toLowerCase();
  const metaTags = html.matchAll(/<meta\s+([^>]+)>/gi);
  for (const tag of metaTags) {
    const attrs = tag[1] ?? '';
    const nameMatch = attrs.match(/(?:property|name)=["']([^"']+)["']/i);
    if (!nameMatch || nameMatch[1]?.toLowerCase() !== target) continue;
    const contentMatch = attrs.match(/content=["']([^"']+)["']/i);
    if (contentMatch?.[1]) return decodeHtml(contentMatch[1]);
  }
  return '';
}

function inferIssuerFromUrl(u: URL): string {
  const h = u.hostname.toLowerCase();
  if (h.includes('credly.com')) return 'Credly';
  if (h.includes('coursera.org')) return 'Coursera';
  if (h.includes('udemy.com')) return 'Udemy';
  if (h.includes('learn.microsoft.com')) return 'Microsoft';
  if (h.includes('cloudskillsboost.google') || h.includes('google.com')) return 'Google Cloud';
  if (h.includes('aws.amazon.com') || h.includes('aws.training')) return 'AWS';
  if (h.includes('nptel.ac.in')) return 'NPTEL';
  if (h.includes('hackerrank.com')) return 'HackerRank';
  if (h.includes('linkedin.com')) return 'LinkedIn Learning';
  if (h.includes('flyy4.com')) return 'FLYY4';
  if (h.includes('oracle.com')) return 'Oracle';
  if (h.includes('cisco.com') || h.includes('netacad.com')) return 'Cisco';
  return u.hostname.replace(/^www\./, '');
}

function extractCertificateDetails(html: string, finalUrl: URL) {
  let title = '';
  let issuer = '';
  let issuedDate = '';
  let description = '';

  const ldMatches = html.matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  );
  for (const m of ldMatches) {
    try {
      const parsed = JSON.parse(m[1] ?? '{}') as Record<string, unknown>;
      const items = Array.isArray(parsed['@graph']) ? parsed['@graph'] : [parsed];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        if (!title && typeof rec.name === 'string') title = decodeHtml(rec.name);
        if (!description && typeof rec.description === 'string') description = decodeHtml(rec.description);
        if (!issuedDate && typeof rec.datePublished === 'string') issuedDate = rec.datePublished.slice(0, 10);
        if (!issuer && rec.recognizedBy && typeof rec.recognizedBy === 'object') {
          const org = rec.recognizedBy as Record<string, unknown>;
          if (typeof org.name === 'string') issuer = decodeHtml(org.name);
        }
        if (!issuer && rec.publisher && typeof rec.publisher === 'object') {
          const org = rec.publisher as Record<string, unknown>;
          if (typeof org.name === 'string') issuer = decodeHtml(org.name);
        }
      }
    } catch {
      // Ignore invalid JSON-LD
    }
  }

  if (!title) {
    title =
      extractMeta(html, 'og:title') ||
      extractMeta(html, 'twitter:title') ||
      decodeHtml(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '');
  }
  if (!issuer) {
    issuer = extractMeta(html, 'og:site_name') || inferIssuerFromUrl(finalUrl);
  }
  if (!description) {
    description = extractMeta(html, 'og:description') || extractMeta(html, 'description');
  }
  if (!issuedDate) {
    const rawDate =
      extractMeta(html, 'article:published_time') ||
      extractMeta(html, 'og:updated_time');
    if (rawDate) issuedDate = rawDate.slice(0, 10);
  }

  return {
    title: title.slice(0, 180),
    issuer: issuer.slice(0, 100),
    issued_date: issuedDate.slice(0, 20),
    description: description.slice(0, 300),
  };
}

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const body = await readJsonBody<{ url?: string }>(req, 16 * 1024);
  if (!body.ok) return body.res;

  const authHeader = req.headers.get('authorization');
  if (!authHeader) return json({ error: 'forbidden' }, 401, origin);

  const uClient = userClient(authHeader);
  const { data: authData, error: authErr } = await uClient.auth.getUser();
  if (authErr || !authData.user) return json({ error: 'forbidden' }, 401, origin);

  const admin = adminClient();
  const rate = await checkRateLimit(admin, {
    endpoint: 'validate-certificate',
    req,
    userId: authData.user.id,
    windowSeconds: 60,
    max: 20,
    failClosed: false,
  });
  if (!rate.allowed) return json({ error: 'rate_limited' }, 429, origin);

  const rawUrl = (body.data.url ?? '').trim();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return json({ valid: false, error: 'invalid_url' }, 200, origin);
  }

  if (!['http:', 'https:'].includes(parsedUrl.protocol) || isBlockedHost(parsedUrl.hostname)) {
    return json({ valid: false, error: 'invalid_url' }, 200, origin);
  }

  try {
    const res = await fetchWithTimeout(
      parsedUrl.toString(),
      {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': 'XeIO-Certificate-Verifier/1.0',
          Accept: 'text/html,application/xhtml+xml,application/json',
        },
      },
      10_000,
    );

    const finalUrl = new URL(res.url || parsedUrl.toString());
    if (!res.ok) {
      return json(
        {
          valid: false,
          status_code: res.status,
          final_url: finalUrl.toString(),
          issuer: inferIssuerFromUrl(finalUrl),
          title: '',
          issued_date: '',
          description: '',
          verified_at: new Date().toISOString(),
        },
        200,
        origin,
      );
    }

    const contentType = res.headers.get('content-type') ?? '';
    let details = {
      title: '',
      issuer: inferIssuerFromUrl(finalUrl),
      issued_date: '',
      description: '',
    };
    if (contentType.includes('text/html') || contentType.includes('xhtml')) {
      const html = (await res.text()).slice(0, 250_000);
      details = extractCertificateDetails(html, finalUrl);
    }

    return json(
      {
        valid: true,
        status_code: res.status,
        final_url: finalUrl.toString(),
        ...details,
        verified_at: new Date().toISOString(),
      },
      200,
      origin,
    );
  } catch {
    return json(
      {
        valid: false,
        status_code: 0,
        final_url: parsedUrl.toString(),
        issuer: inferIssuerFromUrl(parsedUrl),
        title: '',
        issued_date: '',
        description: '',
        verified_at: new Date().toISOString(),
      },
      200,
      origin,
    );
  }
}));
