import { adminClient, userClient } from '../_shared/clients.ts';
import { fetchWithTimeout, json, readJsonBody, withHandler } from '../_shared/http.ts';

interface CrawledCert {
  provider: string;
  title: string;
  track: string;
  level: 'foundational' | 'associate' | 'professional';
  skills: string[];
  flyy4_url: string;
  duration_hint: string;
  description: string;
  active: boolean;
}

const SKILL_MATCHERS: Array<{ label: string; re: RegExp }> = [
  { label: 'AWS', re: /\baws\b|\bamazon web services\b/i },
  { label: 'Azure', re: /\bazure\b/i },
  { label: 'GCP', re: /\bgcp\b|\bgoogle cloud\b/i },
  { label: 'Cloud', re: /\bcloud\b/i },
  { label: 'Docker', re: /\bdocker\b/i },
  { label: 'Kubernetes', re: /\bkubernetes\b|\bk8s\b/i },
  { label: 'Python', re: /\bpython\b/i },
  { label: 'Java', re: /\bjava\b(?!script)/i },
  { label: 'React', re: /\breact\b/i },
  { label: 'TypeScript', re: /\btypescript\b/i },
  { label: 'SQL', re: /\bsql\b|\bpostgres/i },
  { label: 'Linux', re: /\blinux\b/i },
  { label: 'Networking', re: /\bnetwork|\bccna\b/i },
  { label: 'Cybersecurity', re: /\bsecurity|\bcyber/i },
  { label: 'Machine Learning', re: /\bmachine learning\b|\bai\b|\bdata science\b/i },
  { label: 'Git', re: /\bgit\b/i },
];

function extractSkills(text: string): string[] {
  const out: string[] = [];
  for (const { label, re } of SKILL_MATCHERS) {
    if (re.test(text)) out.push(label);
  }
  return out;
}

function cleanText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function inferProvider(title: string): string {
  const t = title.toLowerCase();
  if (/\baws\b|amazon/.test(t)) return 'AWS';
  if (/azure|microsoft/.test(t)) return 'Microsoft';
  if (/google|gcp/.test(t)) return 'Google Cloud';
  if (/cisco|ccna/.test(t)) return 'Cisco';
  if (/oracle/.test(t)) return 'Oracle';
  if (/red hat|rhcsa/.test(t)) return 'Red Hat';
  if (/comptia|security\+/.test(t)) return 'CompTIA';
  if (/python|pcap/.test(t)) return 'Python Institute';
  if (/kubernetes|ckad|cncf/.test(t)) return 'CNCF';
  return 'FLYY4';
}

function inferLevel(text: string): 'foundational' | 'associate' | 'professional' {
  const t = text.toLowerCase();
  if (/professional|advanced|architect|expert|ckad/.test(t)) return 'professional';
  if (/foundational|beginner|fundamentals|practitioner|basic/.test(t)) return 'foundational';
  return 'associate';
}

function parseCertsFromHtml(html: string, pageUrl: string): CrawledCert[] {
  const certs: CrawledCert[] = [];
  const seen = new Set<string>();

  // 1. JSON-LD Course / EducationalOccupationalCredential blocks if present
  const ldMatches = html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const m of ldMatches) {
    try {
      const parsed = JSON.parse(m[1] ?? '{}') as Record<string, unknown>;
      const items = Array.isArray(parsed['@graph']) ? parsed['@graph'] : [parsed];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const name = typeof rec.name === 'string' ? rec.name.trim() : '';
        const desc = typeof rec.description === 'string' ? rec.description.trim() : '';
        if (name.length >= 6 && /certif|course|track|aws|azure|cloud|python|java|cisco|security/i.test(`${name} ${desc}`)) {
          const key = name.toLowerCase();
          if (!seen.has(key)) {
            seen.add(key);
            const skills = extractSkills(`${name} ${desc}`);
            certs.push({
              provider: inferProvider(name),
              title: name.slice(0, 140),
              track: 'FLYY4 Industry Track',
              level: inferLevel(`${name} ${desc}`),
              skills: skills.length > 0 ? skills : ['Cloud', 'Software Engineering'],
              flyy4_url: pageUrl,
              duration_hint: '6–8 weeks',
              description: desc.slice(0, 300) || 'Industry certification track listed on FLYY4.',
              active: true,
            });
          }
        }
      }
    } catch {
      // Ignore malformed JSON-LD
    }
  }

  // 2. Headings / links mentioning certification keywords
  const blockMatches = html.matchAll(/<(?:h[1-4]|a|li)[^>]*>([\s\S]{6,220}?)<\/(?:h[1-4]|a|li)>/gi);
  for (const m of blockMatches) {
    const text = cleanText(m[1] ?? '');
    if (
      text.length >= 8 &&
      text.length <= 120 &&
      /(certified|certification|aws|azure|google cloud|ccna|security\+|oracle|pcap|ckad|rhcsa)/i.test(text) &&
      !/^(home|about|contact|login|sign|privacy|terms)/i.test(text)
    ) {
      const key = text.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        const skills = extractSkills(text);
        if (skills.length > 0) {
          certs.push({
            provider: inferProvider(text),
            title: text,
            track: 'FLYY4 Industry Track',
            level: inferLevel(text),
            skills,
            flyy4_url: pageUrl,
            duration_hint: '6–8 weeks',
            description: 'Synced from FLYY4 certification catalog.',
            active: true,
          });
        }
      }
    }
    if (certs.length >= 30) break;
  }

  return certs;
}

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const body = await readJsonBody<{ url?: string; source?: string }>(req, 64 * 1024);
  if (!body.ok) return body.res;

  const cronSecret = Deno.env.get('CRON_SECRET')?.trim();
  const reqCron = req.headers.get('x-cron-secret')?.trim();
  const isCron = Boolean(cronSecret && reqCron && reqCron === cronSecret);
  const admin = adminClient();

  if (!isCron) {
    const authHeader = req.headers.get('authorization');
    if (!authHeader) return json({ error: 'forbidden' }, 401, origin);
    const uClient = userClient(authHeader);
    const { data: authData, error: authErr } = await uClient.auth.getUser();
    if (authErr || !authData.user) return json({ error: 'forbidden' }, 401, origin);
    const { data: prof } = await admin
      .from('profiles')
      .select('role, roles, active')
      .eq('id', authData.user.id)
      .single();
    const rolesList = prof ? (Array.isArray(prof.roles) ? prof.roles : [prof.role]) : [];
    if (!prof?.active || !rolesList.includes('super_admin')) {
      return json({ error: 'forbidden' }, 403, origin);
    }
  }

  const rawUrl = (body.data.url ?? 'https://flyy4.com').trim();
  let targetUrl: URL;
  try {
    targetUrl = new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`);
  } catch {
    return json({ error: 'invalid_url' }, 400, origin);
  }
  if (!['http:', 'https:'].includes(targetUrl.protocol)) {
    return json({ error: 'invalid_url' }, 400, origin);
  }

  const candidatePaths = [targetUrl.toString()];
  if (targetUrl.pathname === '/' || targetUrl.pathname === '') {
    candidatePaths.push(
      `${targetUrl.origin}/certifications`,
      `${targetUrl.origin}/courses`,
      `${targetUrl.origin}/programs`,
    );
  }

  const crawled: CrawledCert[] = [];
  let pagesChecked = 0;

  for (const url of candidatePaths) {
    try {
      const res = await fetchWithTimeout(
        url,
        {
          redirect: 'follow',
          headers: {
            'User-Agent': 'XeIO-FLYY4-Crawler/1.0',
            Accept: 'text/html,application/xhtml+xml',
          },
        },
        10_000,
      );
      if (!res.ok) continue;
      pagesChecked += 1;
      const html = await res.text();
      const found = parseCertsFromHtml(html, res.url || url);
      crawled.push(...found);
    } catch {
      // Ignore unreachable sub-paths
    }
  }

  // Deduplicate by provider+title
  const uniqueMap = new Map<string, CrawledCert>();
  for (const c of crawled) {
    uniqueMap.set(`${c.provider.toLowerCase()}::${c.title.toLowerCase()}`, c);
  }
  const toUpsert = Array.from(uniqueMap.values());

  if (toUpsert.length > 0) {
    const { error: upErr } = await admin
      .from('industry_certifications')
      .upsert(toUpsert, { onConflict: 'provider,title' });
    if (upErr) {
      return json({ error: 'upsert_failed' }, 500, origin);
    }
  }

  return json(
    {
      ok: true,
      url: targetUrl.toString(),
      pages_checked: pagesChecked,
      synced: toUpsert.length,
      synced_at: new Date().toISOString(),
    },
    200,
    origin,
  );
}));
