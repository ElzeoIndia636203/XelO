import { adminClient, userClient } from '../_shared/clients.ts';
import { fetchWithTimeout, json, readJsonBody, withHandler } from '../_shared/http.ts';

interface NormalizedJob {
  external_id: string;
  source: 'remotive' | 'arbeitnow' | 'themuse';
  title: string;
  company: string;
  location: string;
  remote_type: 'remote' | 'hybrid' | 'onsite';
  job_type: string;
  field: string;
  experience_level: string;
  salary_text: string;
  description: string;
  required_skills: string[];
  apply_url: string;
  posted_at: string;
  synced_at: string;
  active: boolean;
}

const SKILL_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'Python', re: /\bpython\b/i },
  { label: 'Java', re: /\bjava\b(?!script)/i },
  { label: 'C++', re: /\bc\+\+\b|\bcpp\b/i },
  { label: 'C', re: /\bc\s+programming\b|\bembedded\s+c\b|\bansi\s+c\b/i },
  { label: 'JavaScript', re: /\bjavascript\b|\bjs\b/i },
  { label: 'TypeScript', re: /\btypescript\b|\bts\b/i },
  { label: 'React', re: /\breact(?:\.js|js)?\b/i },
  { label: 'Node.js', re: /\bnode(?:\.js|js)?\b/i },
  { label: 'SQL', re: /\bsql\b/i },
  { label: 'PostgreSQL', re: /\bpostgres(?:ql)?\b/i },
  { label: 'MongoDB', re: /\bmongodb\b/i },
  { label: 'AWS', re: /\baws\b|\bamazon web services\b/i },
  { label: 'Azure', re: /\bazure\b/i },
  { label: 'GCP', re: /\bgcp\b|\bgoogle cloud\b/i },
  { label: 'Docker', re: /\bdocker\b/i },
  { label: 'Kubernetes', re: /\bkubernetes\b|\bk8s\b/i },
  { label: 'Git', re: /\bgit\b/i },
  { label: 'Linux', re: /\blinux\b|\bunix\b/i },
  { label: 'REST API', re: /\brest(?:ful)?\s*api\b|\bapis?\b/i },
  { label: 'GraphQL', re: /\bgraphql\b/i },
  { label: 'Spring Boot', re: /\bspring\s*boot\b/i },
  { label: 'Django', re: /\bdjango\b/i },
  { label: 'FastAPI', re: /\bfastapi\b/i },
  { label: 'Go', re: /\bgolang\b|\bgo\s+developer\b/i },
  { label: 'Rust', re: /\brust\b/i },
  { label: 'CI/CD', re: /\bci\/?cd\b|\bgithub actions\b/i },
  { label: 'Terraform', re: /\bterraform\b/i },
  { label: 'Networking', re: /\bnetworking\b|\btcp\/ip\b/i },
  { label: 'Cybersecurity', re: /\bcyber\s*security\b|\bowasp\b|\bappsec\b/i },
  { label: 'Data Structures', re: /\bdata structures\b|\bdsa\b/i },
  { label: 'Algorithms', re: /\balgorithms?\b/i },
  { label: 'Machine Learning', re: /\bmachine learning\b|\bml\b|\bpytorch\b|\btensorflow\b/i },
  { label: 'HTML/CSS', re: /\bhtml\b|\bcss\b|\btailwind\b/i },
  { label: 'Testing', re: /\bunit test\b|\bplaywright\b|\bcypress\b|\bjest\b/i },
];

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6])[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
    .slice(0, 8000);
}

function extractSkills(title: string, description: string, tags: string[] = []): string[] {
  const hay = `${title}\n${tags.join(' ')}\n${description}`;
  const found = new Set<string>();
  for (const { label, re } of SKILL_PATTERNS) {
    if (re.test(hay)) {
      found.add(label);
    }
  }
  for (const rawTag of tags) {
    const clean = rawTag.trim();
    if (clean.length >= 2 && clean.length <= 28 && !found.has(clean)) {
      found.add(clean);
    }
    if (found.size >= 14) break;
  }
  return Array.from(found).slice(0, 14);
}

function inferField(title: string, category?: string): string {
  const t = `${title} ${category ?? ''}`.toLowerCase();
  if (/data|ml|ai|machine learning|analyst|scientist/.test(t)) return 'Data & AI';
  if (/devops|cloud|sre|platform|infra|kubernetes/.test(t)) return 'Cloud & DevOps';
  if (/security|cyber|soc|pentest|infosec/.test(t)) return 'Cybersecurity';
  if (/frontend|react|ui|ux|angular|vue/.test(t)) return 'Frontend Engineering';
  if (/backend|api|node|java|spring|django|go|rust/.test(t)) return 'Backend Engineering';
  if (/qa|test|sdet|automation/.test(t)) return 'QA & Testing';
  return 'Software Engineering';
}

function inferJobType(title: string, rawType?: string): string {
  const combined = `${title} ${rawType ?? ''}`.toLowerCase();
  if (/\bintern(ship)?\b|\btrainee\b|\bco-?op\b/.test(combined)) return 'internship';
  return String(rawType || 'full_time').trim() || 'full_time';
}

function inferExperience(title: string): string {
  const t = title.toLowerCase();
  if (/intern|trainee|graduate|fresher|junior|jr\.?|entry/.test(t)) return 'entry';
  if (/senior|sr\.?|staff|principal|lead|architect/.test(t)) return 'senior';
  return 'mid';
}

async function fetchRemotive(nowIso: string): Promise<NormalizedJob[]> {
  try {
    const res = await fetchWithTimeout('https://remotive.com/api/remote-jobs?limit=30', {}, 12_000);
    if (!res.ok) return [];
    const data = (await res.json()) as {
      jobs?: Array<{
        id?: number;
        title?: string;
        company_name?: string;
        category?: string;
        tags?: string[];
        job_type?: string;
        publication_date?: string;
        candidate_required_location?: string;
        salary?: string;
        description?: string;
        url?: string;
      }>;
    };
    const jobs = data.jobs ?? [];
    return jobs
      .filter((j) => j.id && j.title && j.company_name && j.url)
      .slice(0, 25)
      .map((j) => {
        const desc = stripHtml(j.description ?? '');
        const tags = Array.isArray(j.tags) ? j.tags : [];
        return {
          external_id: String(j.id),
          source: 'remotive' as const,
          title: String(j.title).trim(),
          company: String(j.company_name).trim(),
          location: String(j.candidate_required_location || 'Remote').trim(),
          remote_type: 'remote' as const,
          job_type: inferJobType(String(j.title), j.job_type),
          field: inferField(String(j.title), j.category),
          experience_level: inferExperience(String(j.title)),
          salary_text: String(j.salary || '').trim(),
          description: desc,
          required_skills: extractSkills(String(j.title), desc, tags),
          apply_url: String(j.url).trim(),
          posted_at: j.publication_date ? new Date(j.publication_date).toISOString() : nowIso,
          synced_at: nowIso,
          active: true,
        };
      });
  } catch {
    return [];
  }
}

async function fetchArbeitnow(nowIso: string): Promise<NormalizedJob[]> {
  try {
    const res = await fetchWithTimeout('https://www.arbeitnow.com/api/job-board-api', {}, 12_000);
    if (!res.ok) return [];
    const data = (await res.json()) as {
      data?: Array<{
        slug?: string;
        company_name?: string;
        title?: string;
        description?: string;
        remote?: boolean;
        url?: string;
        tags?: string[];
        job_types?: string[];
        location?: string;
        created_at?: number;
      }>;
    };
    const jobs = data.data ?? [];
    return jobs
      .filter((j) => j.slug && j.title && j.company_name && j.url)
      .slice(0, 25)
      .map((j) => {
        const desc = stripHtml(j.description ?? '');
        const tags = Array.isArray(j.tags) ? j.tags : [];
        const postedMs = typeof j.created_at === 'number' ? j.created_at * 1000 : Date.now();
        return {
          external_id: String(j.slug),
          source: 'arbeitnow' as const,
          title: String(j.title).trim(),
          company: String(j.company_name).trim(),
          location: String(j.location || (j.remote ? 'Remote' : 'Europe')).trim(),
          remote_type: j.remote ? ('remote' as const) : ('onsite' as const),
          job_type: inferJobType(String(j.title), Array.isArray(j.job_types) && j.job_types[0] ? j.job_types[0] : 'full_time'),
          field: inferField(String(j.title), tags.join(' ')),
          experience_level: inferExperience(String(j.title)),
          salary_text: '',
          description: desc,
          required_skills: extractSkills(String(j.title), desc, tags),
          apply_url: String(j.url).trim(),
          posted_at: new Date(postedMs).toISOString(),
          synced_at: nowIso,
          active: true,
        };
      });
  } catch {
    return [];
  }
}

async function fetchTheMuse(nowIso: string): Promise<NormalizedJob[]> {
  try {
    const res = await fetchWithTimeout(
      'https://www.themuse.com/api/public/jobs?category=Software%20Engineering&page=1',
      {},
      12_000,
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{
        id?: number;
        name?: string;
        contents?: string;
        publication_date?: string;
        locations?: Array<{ name?: string }>;
        levels?: Array<{ name?: string; short_name?: string }>;
        company?: { name?: string };
        refs?: { landing_page?: string };
      }>;
    };
    const jobs = data.results ?? [];
    return jobs
      .filter((j) => j.id && j.name && j.company?.name && j.refs?.landing_page)
      .slice(0, 25)
      .map((j) => {
        const desc = stripHtml(j.contents ?? '');
        const loc = j.locations?.map((l) => l.name).filter(Boolean).join(', ') || 'Flexible';
        const isRemote = /remote|flexible/i.test(loc);
        return {
          external_id: String(j.id),
          source: 'themuse' as const,
          title: String(j.name).trim(),
          company: String(j.company!.name).trim(),
          location: loc,
          remote_type: isRemote ? ('remote' as const) : ('hybrid' as const),
          job_type: inferJobType(String(j.name), 'full_time'),
          field: inferField(String(j.name)),
          experience_level: j.levels?.[0]?.short_name ?? inferExperience(String(j.name)),
          salary_text: '',
          description: desc,
          required_skills: extractSkills(String(j.name), desc),
          apply_url: String(j.refs!.landing_page).trim(),
          posted_at: j.publication_date ? new Date(j.publication_date).toISOString() : nowIso,
          synced_at: nowIso,
          active: true,
        };
      });
  } catch {
    return [];
  }
}

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const body = await readJsonBody<Record<string, unknown>>(req, 64 * 1024);
  if (!body.ok) return body.res;

  const cronSecret = Deno.env.get('CRON_SECRET')?.trim();
  const reqCron = req.headers.get('x-cron-secret')?.trim();
  const isCron = Boolean(cronSecret && reqCron && reqCron === cronSecret);

  const admin = adminClient();

  if (!isCron) {
    const authHeader = req.headers.get('authorization');
    if (!authHeader) {
      return json({ error: 'forbidden' }, 401, origin);
    }
    const uClient = userClient(authHeader);
    const { data: authData, error: authErr } = await uClient.auth.getUser();
    if (authErr || !authData.user) {
      return json({ error: 'forbidden' }, 401, origin);
    }
    const { data: prof } = await admin
      .from('profiles')
      .select('role, roles, active')
      .eq('id', authData.user.id)
      .single();
    if (!prof || !prof.active) {
      return json({ error: 'forbidden' }, 403, origin);
    }
    const rolesList = Array.isArray(prof.roles) ? prof.roles : [prof.role];
    if (!rolesList.includes('super_admin')) {
      // Non-admins can only trigger a sync if the latest sync is older than 55 minutes
      const { data: latest } = await admin
        .from('placement_jobs')
        .select('synced_at')
        .neq('source', 'manual')
        .order('synced_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latest?.synced_at) {
        const ageMs = Date.now() - new Date(latest.synced_at as string).getTime();
        if (ageMs < 55 * 60 * 1000) {
          return json({ ok: true, skipped: true, synced_at: latest.synced_at }, 200, origin);
        }
      }
    }
  }

  const nowIso = new Date().toISOString();
  const [remotive, arbeitnow, themuse] = await Promise.all([
    fetchRemotive(nowIso),
    fetchArbeitnow(nowIso),
    fetchTheMuse(nowIso),
  ]);

  const all = [...remotive, ...arbeitnow, ...themuse];
  if (all.length > 0) {
    const { error: upErr } = await admin
      .from('placement_jobs')
      .upsert(all, { onConflict: 'source,external_id' });
    if (upErr) {
      return json({ error: 'sync_upsert_failed' }, 500, origin);
    }
  }

  return json(
    {
      ok: true,
      synced: all.length,
      by_source: {
        remotive: remotive.length,
        arbeitnow: arbeitnow.length,
        themuse: themuse.length,
      },
      synced_at: nowIso,
    },
    200,
    origin,
  );
}));
