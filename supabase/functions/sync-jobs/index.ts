import { adminClient, userClient } from '../_shared/clients.ts';
import { fetchWithTimeout, json, readJsonBody, withHandler } from '../_shared/http.ts';

interface NormalizedJob {
  external_id: string;
  source:
    | 'remotive'
    | 'arbeitnow'
    | 'themuse'
    | 'greenhouse'
    | 'lever'
    | 'jobicy'
    | 'himalayas'
    | 'adzuna'
    | 'jooble'
    | 'jsearch'
    | 'company_career';
  title: string;
  company: string;
  location: string;
  country: string;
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

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'");
}

function stripHtml(html: string): string {
  // Decode entities first in case source double-encoded HTML tags (&lt;p&gt;)
  const decoded = decodeEntities(html);
  return decodeEntities(
    decoded
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6])[^>]*>/gi, '\n')
      .replace(/<li[^>]*>/gi, '• ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/<[^>]+>/g, ' ')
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

function isEnglishTechJob(title: string, description: string, tags: string[] = []): boolean {
  const t = title.toLowerCase();
  const d = description.slice(0, 400).toLowerCase();
  // Reject obvious non-English (German/French) postings
  if (
    /\(m\/w\/d\)|\(w\/m\/d\)|\(m\/f\/d\)|werkstudent|entwickler|kaufmann|berater/.test(t) ||
    /\b(und|für|mit|wir suchen|deine aufgaben|das bringst du mit)\b/.test(d)
  ) {
    return false;
  }
  // Require tech/CS/engineering role or tech internship keywords
  const techTitle =
    /\b(software|developer|engineer|engineering|programmer|sde|swe|frontend|front-end|backend|back-end|full[- ]?stack|fullstack|devops|cloud|sre|data|ml|ai|machine learning|analytics|cyber\s?security|security|infosec|qa|sdet|test|android|ios|mobile|web|python|java|react|node|golang|rust|linux|network|sysadmin|systems|database|sql|intern(ship)?|apprentice|co-?op|tech)\b/i;
  if (techTitle.test(title)) return true;
  if (tags.some((tg) => techTitle.test(tg))) return true;
  return false;
}

function inferField(title: string, category?: string): string {
  const t = `${title} ${category ?? ''}`.toLowerCase();
  if (/\b(data|ml|ai|machine learning|analytics|scientist)\b/.test(t)) return 'Data & AI';
  if (/\b(devops|cloud|sre|platform|infra|kubernetes)\b/.test(t)) return 'Cloud & DevOps';
  if (/\b(security|cyber|soc|pentest|infosec|appsec)\b/.test(t)) return 'Cybersecurity';
  if (/\b(frontend|front-end|react|ui|ux|angular|vue)\b/.test(t)) return 'Frontend Engineering';
  if (/\b(backend|back-end|api|node|java|spring|django|golang|rust)\b/.test(t)) return 'Backend Engineering';
  if (/\b(qa|test|sdet|automation)\b/.test(t)) return 'QA & Testing';
  return 'Software Engineering';
}

function inferJobType(title: string, rawType?: string): string {
  const combined = `${title} ${rawType ?? ''}`.toLowerCase();
  if (/\bintern(ship)?\b|\btrainee\b|\bco-?op\b|\bapprentice\b/.test(combined)) return 'internship';
  return String(rawType || 'full_time').trim() || 'full_time';
}

function inferExperience(title: string, levelHint?: string): string {
  const t = `${title} ${levelHint ?? ''}`.toLowerCase();
  if (/\b(senior|sr\.?|staff|principal|lead|architect|manager|director|head)\b/.test(t)) return 'senior';
  if (/\b(intern(ship)?|trainee|graduate|fresher|junior|jr\.?|entry|associate|i\b)\b/.test(t)) return 'entry';
  return 'mid';
}

function inferCountry(location: string): string {
  const l = location.toLowerCase();
  if (/\b(india|bangalore|bengaluru|pune|hyderabad|mumbai|delhi|chennai|noida|gurugram|gurgaon|kolkata|ahmedabad|jaipur|kochi|indore)\b/.test(l)) return 'India';
  if (/\b(usa|united states|u\.s\.|california|new york|san francisco|texas|seattle|austin|boston|chicago)\b/.test(l)) return 'United States';
  if (/\b(uk|united kingdom|london|manchester|england)\b/.test(l)) return 'United Kingdom';
  if (/\b(germany|berlin|munich|hamburg|frankfurt|stuttgart|darmstadt)\b/.test(l)) return 'Germany';
  if (/\b(canada|toronto|vancouver|montreal)\b/.test(l)) return 'Canada';
  if (/\b(singapore)\b/.test(l)) return 'Singapore';
  if (/\b(dubai|uae|united arab emirates|abu dhabi)\b/.test(l)) return 'United Arab Emirates';
  if (/\b(australia|sydney|melbourne)\b/.test(l)) return 'Australia';
  if (/\b(europe|eu|emea)\b/.test(l)) return 'Europe';
  if (/\b(worldwide|anywhere|global|remote|flexible)\b/.test(l)) return 'Worldwide';
  return 'Global';
}

async function fetchCareerNews(nowIso: string, topics: string[] = []) {
  const cleanTopics = Array.from(
    new Set(
      topics
        .map((t) => t.trim().toLowerCase().replace(/[^a-z0-9-]/g, ''))
        .filter((t) => t.length >= 2 && t.length <= 24),
    ),
  ).slice(0, 5);

  const urls = [
    'https://dev.to/api/articles?top=1&per_page=10',
    ...cleanTopics.map((t) => `https://dev.to/api/articles?tag=${encodeURIComponent(t)}&top=1&per_page=4`),
  ];

  const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
  const byExtId = new Map<
    string,
    {
      external_id: string;
      title: string;
      summary: string;
      source: string;
      topic: string;
      url: string;
      published_at: string;
      synced_at: string;
      active: boolean;
    }
  >();

  await Promise.all(
    urls.map(async (url, idx) => {
      try {
        const res = await fetchWithTimeout(url, {}, 8_000);
        if (!res.ok) return;
        const items = (await res.json()) as Array<{
          id?: number;
          title?: string;
          description?: string;
          url?: string;
          published_at?: string;
          tag_list?: string[];
        }>;
        const requestedTopic = idx > 0 ? cleanTopics[idx - 1] : undefined;
        for (const a of items ?? []) {
          if (!a.id || !a.title || !a.url) continue;
          const pubDate = a.published_at ? new Date(a.published_at) : new Date(nowIso);
          if (Number.isNaN(pubDate.getTime()) || pubDate.getTime() < cutoffMs) continue;
          const extId = `devto-${a.id}`;
          if (byExtId.has(extId)) continue;
          byExtId.set(extId, {
            external_id: extId,
            title: String(a.title).trim().slice(0, 180),
            summary: String(a.description ?? '').trim().slice(0, 260),
            source: 'DEV Community',
            topic: requestedTopic || (Array.isArray(a.tag_list) && a.tag_list[0] ? a.tag_list[0] : 'Engineering'),
            url: String(a.url).trim(),
            published_at: pubDate.toISOString(),
            synced_at: nowIso,
            active: true,
          });
        }
      } catch {
        // Ignore transient feed failure
      }
    }),
  );

  return Array.from(byExtId.values()).slice(0, 18);
}

async function fetchRemotive(nowIso: string): Promise<NormalizedJob[]> {
  const urls = [
    'https://remotive.com/api/remote-jobs?category=software-dev&limit=25',
    'https://remotive.com/api/remote-jobs?category=data&limit=10',
    'https://remotive.com/api/remote-jobs?search=intern&limit=15',
  ];
  const out: NormalizedJob[] = [];
  const seenIds = new Set<string>();
  for (const url of urls) {
    try {
      const res = await fetchWithTimeout(url, {}, 12_000);
      if (!res.ok) continue;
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
      for (const j of data.jobs ?? []) {
        if (!j.id || !j.title || !j.company_name || !j.url) continue;
        const extId = String(j.id);
        if (seenIds.has(extId)) continue;
        seenIds.add(extId);
        const desc = stripHtml(j.description ?? '');
        const tags = Array.isArray(j.tags) ? j.tags : [];
        if (!isEnglishTechJob(String(j.title), desc, tags)) continue;
        const loc = String(j.candidate_required_location || 'Remote').trim();
        out.push({
          external_id: extId,
          source: 'remotive',
          title: String(j.title).trim(),
          company: String(j.company_name).trim(),
          location: loc,
          country: inferCountry(loc),
          remote_type: 'remote',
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
        });
      }
    } catch {
      // Ignore transient feed failure
    }
  }
  return out;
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
    const internships: NormalizedJob[] = [];
    const regular: NormalizedJob[] = [];
    for (const j of data.data ?? []) {
      if (!j.slug || !j.title || !j.company_name || !j.url) continue;
      const desc = stripHtml(j.description ?? '');
      const tags = Array.isArray(j.tags) ? j.tags : [];
      if (!isEnglishTechJob(String(j.title), desc, tags)) continue;
      const postedMs = typeof j.created_at === 'number' ? j.created_at * 1000 : Date.now();
      const loc = String(j.location || (j.remote ? 'Remote' : 'Europe')).trim();
      const jType = inferJobType(
        String(j.title),
        Array.isArray(j.job_types) && j.job_types[0] ? j.job_types[0] : 'full_time',
      );
      const item: NormalizedJob = {
        external_id: String(j.slug),
        source: 'arbeitnow',
        title: String(j.title).trim(),
        company: String(j.company_name).trim(),
        location: loc,
        country: inferCountry(loc),
        remote_type: j.remote ? 'remote' : 'onsite',
        job_type: jType,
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
      if (jType === 'internship') {
        if (internships.length < 15) internships.push(item);
      } else if (regular.length < 15) {
        regular.push(item);
      }
      if (internships.length >= 15 && regular.length >= 15) break;
    }
    return [...internships, ...regular];
  } catch {
    return [];
  }
}

async function fetchAshbyPublicBoards(nowIso: string): Promise<NormalizedJob[]> {
  const boards = [
    { slug: 'openai', company: 'OpenAI' },
    { slug: 'perplexity', company: 'Perplexity' },
    { slug: 'ramp', company: 'Ramp' },
    { slug: 'supabase', company: 'Supabase' },
  ];
  const cutoffMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const out: NormalizedJob[] = [];

  await Promise.all(
    boards.map(async ({ slug, company }) => {
      try {
        const res = await fetchWithTimeout(
          `https://api.ashbyhq.com/posting-api/job-board/${slug}`,
          {},
          10_000,
        );
        if (!res.ok) return;
        const data = (await res.json()) as {
          jobs?: Array<{
            id?: string;
            title?: string;
            location?: string;
            employmentType?: string;
            jobUrl?: string;
            descriptionPlain?: string;
            publishedAt?: string;
            department?: string;
          }>;
        };
        const candidates = (data.jobs ?? []).filter((j) => {
          if (!j.id || !j.title || !j.jobUrl) return false;
          if (!isEnglishTechJob(String(j.title), String(j.descriptionPlain ?? ''), [String(j.department ?? '')])) {
            return false;
          }
          const ms = j.publishedAt ? new Date(j.publishedAt).getTime() : Date.now();
          return Number.isNaN(ms) || ms >= cutoffMs;
        });

        // Prioritize internships & India roles first
        candidates.sort((a, b) => {
          const aScore =
            (/\bintern|trainee|apprentice/i.test(String(a.title)) ? 4 : 0) +
            (/\bindia|bengaluru|bangalore|pune|hyderabad|mumbai/i.test(String(a.location ?? '')) ? 2 : 0);
          const bScore =
            (/\bintern|trainee|apprentice/i.test(String(b.title)) ? 4 : 0) +
            (/\bindia|bengaluru|bangalore|pune|hyderabad|mumbai/i.test(String(b.location ?? '')) ? 2 : 0);
          return bScore - aScore;
        });

        for (const j of candidates.slice(0, 6)) {
          const desc = String(j.descriptionPlain ?? '').trim().slice(0, 8000) || `${j.title} opening at ${company}.`;
          const loc = String(j.location || 'Worldwide').trim();
          out.push({
            external_id: `ashby-${slug}-${j.id}`,
            source: 'company_career',
            title: String(j.title).trim(),
            company,
            location: loc,
            country: inferCountry(loc),
            remote_type: /remote/i.test(loc) ? 'remote' : /hybrid/i.test(loc) ? 'hybrid' : 'onsite',
            job_type: inferJobType(String(j.title), j.employmentType),
            field: inferField(String(j.title), j.department),
            experience_level: inferExperience(String(j.title)),
            salary_text: '',
            description: desc,
            required_skills: extractSkills(String(j.title), desc),
            apply_url: String(j.jobUrl).trim(),
            posted_at: j.publishedAt ? new Date(j.publishedAt).toISOString() : nowIso,
            synced_at: nowIso,
            active: true,
          });
        }
      } catch {
        // Ignore transient Ashby board failure
      }
    }),
  );

  return out;
}

async function fetchGreenhouse(nowIso: string): Promise<NormalizedJob[]> {
  const boards = [
    { slug: 'groww', company: 'Groww' },
    { slug: 'stripe', company: 'Stripe' },
    { slug: 'databricks', company: 'Databricks' },
    { slug: 'coinbase', company: 'Coinbase' },
    { slug: 'rubrik', company: 'Rubrik' },
    { slug: 'zscaler', company: 'Zscaler' },
    { slug: 'mongodb', company: 'MongoDB' },
    { slug: 'elastic', company: 'Elastic' },
    { slug: 'airbnb', company: 'Airbnb' },
    { slug: 'cloudflare', company: 'Cloudflare' },
    { slug: 'gitlab', company: 'GitLab' },
  ];
  const cutoffMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const out: NormalizedJob[] = [];

  await Promise.all(
    boards.map(async ({ slug, company }) => {
      try {
        const res = await fetchWithTimeout(
          `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`,
          {},
          10_000,
        );
        if (!res.ok) return;
        const data = (await res.json()) as {
          jobs?: Array<{
            id?: number;
            title?: string;
            absolute_url?: string;
            location?: { name?: string };
            updated_at?: string;
          }>;
        };
        const recentTech = (data.jobs ?? []).filter((j) => {
          if (!j.id || !j.title || !j.absolute_url) return false;
          if (!isEnglishTechJob(String(j.title), '')) return false;
          const ms = j.updated_at ? new Date(j.updated_at).getTime() : Date.now();
          return Number.isNaN(ms) || ms >= cutoffMs;
        });

        const internPicks = recentTech
          .filter((j) => inferJobType(String(j.title)) === 'internship')
          .slice(0, 3);
        const regularPicks = recentTech
          .filter((j) => inferJobType(String(j.title)) !== 'internship')
          .sort((a, b) => {
            const aIn = inferCountry(String(a.location?.name ?? '')) === 'India' ? 1 : 0;
            const bIn = inferCountry(String(b.location?.name ?? '')) === 'India' ? 1 : 0;
            return bIn - aIn;
          })
          .slice(0, 2);

        const picked = [...internPicks, ...regularPicks];
        await Promise.all(
          picked.map(async (j, idx) => {
            const isIntern = inferJobType(String(j.title)) === 'internship';
            let desc = `${String(j.title).trim()} at ${company} (${String(j.location?.name || 'Global').trim()}). Apply on ${company} careers portal.`;
            // Fetch full description only for internships or top role per board to stay fast in Edge Runtime
            if (isIntern || idx === 0) {
              try {
                const dRes = await fetchWithTimeout(
                  `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs/${j.id}`,
                  {},
                  5_000,
                );
                if (dRes.ok) {
                  const detail = (await dRes.json()) as { content?: string };
                  if (detail.content) {
                    const clean = stripHtml(detail.content);
                    if (clean) desc = clean;
                  }
                }
              } catch {
                // Keep compact fallback summary if detail lookup times out
              }
            }
            const loc = String(j.location?.name || 'India').trim();
            out.push({
              external_id: `${slug}-${j.id}`,
              source: 'greenhouse',
              title: String(j.title).trim(),
              company,
              location: loc,
              country: inferCountry(loc),
              remote_type: /remote/i.test(loc) ? 'remote' : /hybrid/i.test(loc) ? 'hybrid' : 'onsite',
              job_type: inferJobType(String(j.title), 'full_time'),
              field: inferField(String(j.title)),
              experience_level: inferExperience(String(j.title)),
              salary_text: '',
              description: desc,
              required_skills: extractSkills(String(j.title), desc),
              apply_url: String(j.absolute_url).trim(),
              posted_at: j.updated_at ? new Date(j.updated_at).toISOString() : nowIso,
              synced_at: nowIso,
              active: true,
            });
          }),
        );
      } catch {
        // Ignore individual ATS board failure
      }
    }),
  );
  return out;
}

async function fetchLever(nowIso: string): Promise<NormalizedJob[]> {
  const boards = [
    { slug: 'cred', company: 'CRED' },
    { slug: 'palantir', company: 'Palantir' },
  ];
  const out: NormalizedJob[] = [];
  await Promise.all(
    boards.map(async ({ slug, company }) => {
      try {
        const res = await fetchWithTimeout(`https://api.lever.co/v0/postings/${slug}?mode=json`, {}, 10_000);
        if (!res.ok) return;
        const items = (await res.json()) as Array<{
          id?: string;
          text?: string;
          hostedUrl?: string;
          applyUrl?: string;
          descriptionPlain?: string;
          createdAt?: number;
          categories?: { location?: string; commitment?: string; team?: string };
        }>;
        const valid = (items ?? []).filter((j) => {
          const url = j.hostedUrl || j.applyUrl;
          if (!j.id || !j.text || !url) return false;
          const desc = String(j.descriptionPlain ?? '').trim().slice(0, 8000);
          return isEnglishTechJob(String(j.text), desc);
        });

        const internPicks = valid
          .filter((j) => inferJobType(String(j.text), j.categories?.commitment) === 'internship')
          .slice(0, 4);
        const regularPicks = valid
          .filter((j) => inferJobType(String(j.text), j.categories?.commitment) !== 'internship')
          .slice(0, 4);

        for (const j of [...internPicks, ...regularPicks]) {
          const url = j.hostedUrl || j.applyUrl;
          const desc = String(j.descriptionPlain ?? '').trim().slice(0, 8000);
          const loc = String(j.categories?.location || 'India').trim();
          out.push({
            external_id: `${slug}-${j.id}`,
            source: 'lever',
            title: String(j.text).trim(),
            company,
            location: loc,
            country: inferCountry(loc),
            remote_type: /remote/i.test(loc) ? 'remote' : /hybrid/i.test(loc) ? 'hybrid' : 'onsite',
            job_type: inferJobType(String(j.text), j.categories?.commitment),
            field: inferField(String(j.text), j.categories?.team),
            experience_level: inferExperience(String(j.text)),
            salary_text: '',
            description: desc,
            required_skills: extractSkills(String(j.text), desc),
            apply_url: String(url).trim(),
            posted_at: j.createdAt ? new Date(j.createdAt).toISOString() : nowIso,
            synced_at: nowIso,
            active: true,
          });
        }
      } catch {
        // Ignore individual Lever board failure
      }
    }),
  );
  return out;
}

async function fetchJobicy(nowIso: string): Promise<NormalizedJob[]> {
  const urls = [
    'https://jobicy.com/api/v2/remote-jobs?count=15&geo=india',
    'https://jobicy.com/api/v2/remote-jobs?count=15&industry=engineering',
  ];
  const out: NormalizedJob[] = [];
  const seen = new Set<string>();
  for (const url of urls) {
    try {
      const res = await fetchWithTimeout(url, {}, 10_000);
      if (!res.ok) continue;
      const data = (await res.json()) as {
        jobs?: Array<{
          id?: number;
          jobTitle?: string;
          companyName?: string;
          jobGeo?: string;
          jobType?: string;
          jobLevel?: string;
          jobIndustry?: string[];
          jobExcerpt?: string;
          jobDescription?: string;
          url?: string;
          pubDate?: string;
        }>;
      };
      for (const j of data.jobs ?? []) {
        if (!j.id || !j.jobTitle || !j.companyName || !j.url) continue;
        const extId = String(j.id);
        if (seen.has(extId)) continue;
        seen.add(extId);
        const desc = stripHtml(j.jobDescription || j.jobExcerpt || '');
        if (!isEnglishTechJob(String(j.jobTitle), desc)) continue;
        const loc = String(j.jobGeo || 'Worldwide').trim();
        out.push({
          external_id: extId,
          source: 'jobicy',
          title: String(j.jobTitle).trim(),
          company: String(j.companyName).trim(),
          location: loc,
          country: inferCountry(loc),
          remote_type: 'remote',
          job_type: inferJobType(String(j.jobTitle), j.jobType),
          field: inferField(String(j.jobTitle), Array.isArray(j.jobIndustry) ? j.jobIndustry.join(' ') : ''),
          experience_level: inferExperience(String(j.jobTitle), j.jobLevel),
          salary_text: '',
          description: desc,
          required_skills: extractSkills(String(j.jobTitle), desc),
          apply_url: String(j.url).trim(),
          posted_at: j.pubDate ? new Date(j.pubDate).toISOString() : nowIso,
          synced_at: nowIso,
          active: true,
        });
      }
    } catch {
      // Ignore transient Jobicy failure
    }
  }
  return out;
}

async function fetchHimalayas(nowIso: string): Promise<NormalizedJob[]> {
  try {
    const res = await fetchWithTimeout('https://himalayas.app/jobs/api?limit=25', {}, 10_000);
    if (!res.ok) return [];
    const data = (await res.json()) as {
      jobs?: Array<{
        guid?: string;
        title?: string;
        companyName?: string;
        applicationLink?: string;
        description?: string;
        excerpt?: string;
        locationRestrictions?: string[];
        employmentType?: string;
        seniority?: string[];
        categories?: string[];
        pubDate?: number;
      }>;
    };
    const out: NormalizedJob[] = [];
    for (const j of data.jobs ?? []) {
      const url = j.applicationLink || j.guid;
      if (!j.title || !j.companyName || !url) continue;
      const desc = stripHtml(j.description || j.excerpt || '');
      if (!isEnglishTechJob(String(j.title), desc, j.categories ?? [])) continue;
      const loc = Array.isArray(j.locationRestrictions) && j.locationRestrictions.length > 0
        ? j.locationRestrictions.join(', ')
        : 'Worldwide';
      out.push({
        external_id: String(j.guid || url).slice(0, 180),
        source: 'himalayas',
        title: String(j.title).trim(),
        company: String(j.companyName).trim(),
        location: loc,
        country: inferCountry(loc),
        remote_type: 'remote',
        job_type: inferJobType(String(j.title), j.employmentType),
        field: inferField(String(j.title), Array.isArray(j.categories) ? j.categories.join(' ') : ''),
        experience_level: inferExperience(String(j.title), Array.isArray(j.seniority) ? j.seniority.join(' ') : ''),
        salary_text: '',
        description: desc,
        required_skills: extractSkills(String(j.title), desc, j.categories ?? []),
        apply_url: String(url).trim(),
        posted_at: typeof j.pubDate === 'number' ? new Date(j.pubDate * 1000).toISOString() : nowIso,
        synced_at: nowIso,
        active: true,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchAdzunaIndia(nowIso: string): Promise<NormalizedJob[]> {
  const appId = Deno.env.get('ADZUNA_APP_ID')?.trim();
  const appKey = Deno.env.get('ADZUNA_APP_KEY')?.trim();
  if (!appId || !appKey) return [];
  try {
    const url = `https://api.adzuna.com/v1/api/jobs/in/search/1?app_id=${encodeURIComponent(appId)}&app_key=${encodeURIComponent(appKey)}&results_per_page=20&what=software%20developer%20engineer&content-type=application/json`;
    const res = await fetchWithTimeout(url, {}, 10_000);
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{
        id?: string;
        title?: string;
        company?: { display_name?: string };
        location?: { display_name?: string };
        description?: string;
        redirect_url?: string;
        created?: string;
        contract_type?: string;
        salary_min?: number;
        salary_max?: number;
      }>;
    };
    const out: NormalizedJob[] = [];
    for (const j of data.results ?? []) {
      if (!j.id || !j.title || !j.redirect_url) continue;
      const desc = stripHtml(j.description ?? '');
      const loc = String(j.location?.display_name || 'India').trim();
      const salary =
        j.salary_min || j.salary_max
          ? `₹${Math.round((j.salary_min ?? j.salary_max ?? 0) / 1000)}k–₹${Math.round((j.salary_max ?? j.salary_min ?? 0) / 1000)}k`
          : '';
      out.push({
        external_id: String(j.id),
        source: 'adzuna',
        title: String(j.title).trim(),
        company: String(j.company?.display_name || 'Hiring Company').trim(),
        location: loc,
        country: 'India',
        remote_type: /remote/i.test(loc) ? 'remote' : 'onsite',
        job_type: inferJobType(String(j.title), j.contract_type),
        field: inferField(String(j.title)),
        experience_level: inferExperience(String(j.title)),
        salary_text: salary,
        description: desc,
        required_skills: extractSkills(String(j.title), desc),
        apply_url: String(j.redirect_url).trim(),
        posted_at: j.created ? new Date(j.created).toISOString() : nowIso,
        synced_at: nowIso,
        active: true,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchJoobleIndia(nowIso: string): Promise<NormalizedJob[]> {
  const apiKey = Deno.env.get('JOOBLE_API_KEY')?.trim();
  if (!apiKey) return [];
  try {
    const res = await fetchWithTimeout(
      `https://jooble.org/api/${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keywords: 'software engineer developer intern', location: 'India', page: 1 }),
      },
      10_000,
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      jobs?: Array<{
        id?: string | number;
        title?: string;
        company?: string;
        location?: string;
        snippet?: string;
        salary?: string;
        link?: string;
        type?: string;
        updated?: string;
      }>;
    };
    const out: NormalizedJob[] = [];
    for (const j of data.jobs ?? []) {
      if (!j.title || !j.link) continue;
      const desc = stripHtml(j.snippet ?? '');
      const loc = String(j.location || 'India').trim();
      out.push({
        external_id: String(j.id || j.link).slice(0, 180),
        source: 'jooble',
        title: String(j.title).trim(),
        company: String(j.company || 'Hiring Company').trim(),
        location: loc,
        country: inferCountry(loc) === 'Global' ? 'India' : inferCountry(loc),
        remote_type: /remote/i.test(loc) ? 'remote' : 'onsite',
        job_type: inferJobType(String(j.title), j.type),
        field: inferField(String(j.title)),
        experience_level: inferExperience(String(j.title)),
        salary_text: String(j.salary || '').trim(),
        description: desc,
        required_skills: extractSkills(String(j.title), desc),
        apply_url: String(j.link).trim(),
        posted_at: j.updated ? new Date(j.updated).toISOString() : nowIso,
        synced_at: nowIso,
        active: true,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchJSearchIndia(nowIso: string): Promise<NormalizedJob[]> {
  const rapidKey = Deno.env.get('JSEARCH_API_KEY')?.trim();
  if (!rapidKey) return [];
  try {
    const res = await fetchWithTimeout(
      'https://jsearch.p.rapidapi.com/search?query=software%20engineer%20developer%20intern%20in%20India&page=1&num_pages=1',
      {
        headers: {
          'x-rapidapi-key': rapidKey,
          'x-rapidapi-host': 'jsearch.p.rapidapi.com',
        },
      },
      10_000,
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      data?: Array<{
        job_id?: string;
        job_title?: string;
        employer_name?: string;
        job_city?: string;
        job_country?: string;
        job_is_remote?: boolean;
        job_employment_type?: string;
        job_description?: string;
        job_apply_link?: string;
        job_posted_at_datetime_utc?: string;
      }>;
    };
    const out: NormalizedJob[] = [];
    for (const j of data.data ?? []) {
      if (!j.job_id || !j.job_title || !j.job_apply_link) continue;
      const desc = stripHtml(j.job_description ?? '');
      const loc = [j.job_city, j.job_country].filter(Boolean).join(', ') || 'India';
      out.push({
        external_id: String(j.job_id),
        source: 'jsearch',
        title: String(j.job_title).trim(),
        company: String(j.employer_name || 'Hiring Company').trim(),
        location: loc,
        country: inferCountry(loc) === 'Global' ? 'India' : inferCountry(loc),
        remote_type: j.job_is_remote ? 'remote' : 'onsite',
        job_type: inferJobType(String(j.job_title), j.job_employment_type),
        field: inferField(String(j.job_title)),
        experience_level: inferExperience(String(j.job_title)),
        salary_text: '',
        description: desc,
        required_skills: extractSkills(String(j.job_title), desc),
        apply_url: String(j.job_apply_link).trim(),
        posted_at: j.job_posted_at_datetime_utc ? new Date(j.job_posted_at_datetime_utc).toISOString() : nowIso,
        synced_at: nowIso,
        active: true,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchCompanyCareerSources(
  admin: ReturnType<typeof adminClient>,
  nowIso: string,
): Promise<NormalizedJob[]> {
  const { data: rows, error } = await admin
    .from('company_career_sources')
    .select('id, company_name, careers_url, provider, board_slug, country')
    .eq('active', true);
  if (error || !rows || rows.length === 0) return [];

  const out: NormalizedJob[] = [];

  for (const row of rows as Array<{
    id: string;
    company_name: string;
    careers_url: string;
    provider: string;
    board_slug: string;
    country: string;
  }>) {
    const companyJobs: NormalizedJob[] = [];
    let lastError = '';
    try {
      const url = row.careers_url.trim();
      const ghMatch = url.match(/greenhouse\.io\/(?:v1\/boards\/)?([a-zA-Z0-9_-]+)/i);
      const lvMatch = url.match(/jobs\.lever\.co\/([a-zA-Z0-9_-]+)/i);
      const ashMatch = url.match(/jobs\.ashbyhq\.com\/([a-zA-Z0-9_-]+)/i);

      const effectiveProvider =
        row.provider !== 'auto'
          ? row.provider
          : ghMatch
            ? 'greenhouse'
            : lvMatch
              ? 'lever'
              : ashMatch
                ? 'ashby'
                : 'generic';

      const slug = row.board_slug || ghMatch?.[1] || lvMatch?.[1] || ashMatch?.[1] || '';

      if (effectiveProvider === 'greenhouse' && slug) {
        const res = await fetchWithTimeout(
          `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`,
          {},
          10_000,
        );
        if (!res.ok) throw new Error(`greenhouse_http_${res.status}`);
        const data = (await res.json()) as {
          jobs?: Array<{
            id?: number;
            title?: string;
            absolute_url?: string;
            location?: { name?: string };
            updated_at?: string;
            content?: string;
          }>;
        };
        for (const j of data.jobs ?? []) {
          if (!j.id || !j.title || !j.absolute_url) continue;
          const desc = stripHtml(j.content ?? '');
          const loc = String(j.location?.name || row.country || 'India').trim();
          companyJobs.push({
            external_id: `${row.id}-${j.id}`,
            source: 'company_career',
            title: String(j.title).trim(),
            company: row.company_name,
            location: loc,
            country: row.country || inferCountry(loc),
            remote_type: /remote/i.test(loc) ? 'remote' : /hybrid/i.test(loc) ? 'hybrid' : 'onsite',
            job_type: inferJobType(String(j.title), 'full_time'),
            field: inferField(String(j.title)),
            experience_level: inferExperience(String(j.title)),
            salary_text: '',
            description: desc,
            required_skills: extractSkills(String(j.title), desc),
            apply_url: String(j.absolute_url).trim(),
            posted_at: j.updated_at ? new Date(j.updated_at).toISOString() : nowIso,
            synced_at: nowIso,
            active: true,
          });
          if (companyJobs.length >= 25) break;
        }
      } else if (effectiveProvider === 'lever' && slug) {
        const res = await fetchWithTimeout(
          `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`,
          {},
          10_000,
        );
        if (!res.ok) throw new Error(`lever_http_${res.status}`);
        const items = (await res.json()) as Array<{
          id?: string;
          text?: string;
          hostedUrl?: string;
          applyUrl?: string;
          descriptionPlain?: string;
          createdAt?: number;
          categories?: { location?: string; commitment?: string; team?: string };
        }>;
        for (const j of items ?? []) {
          const applyUrl = j.hostedUrl || j.applyUrl;
          if (!j.id || !j.text || !applyUrl) continue;
          const desc = String(j.descriptionPlain ?? '').trim().slice(0, 8000);
          const loc = String(j.categories?.location || row.country || 'India').trim();
          companyJobs.push({
            external_id: `${row.id}-${j.id}`,
            source: 'company_career',
            title: String(j.text).trim(),
            company: row.company_name,
            location: loc,
            country: row.country || inferCountry(loc),
            remote_type: /remote/i.test(loc) ? 'remote' : /hybrid/i.test(loc) ? 'hybrid' : 'onsite',
            job_type: inferJobType(String(j.text), j.categories?.commitment),
            field: inferField(String(j.text), j.categories?.team),
            experience_level: inferExperience(String(j.text)),
            salary_text: '',
            description: desc,
            required_skills: extractSkills(String(j.text), desc),
            apply_url: String(applyUrl).trim(),
            posted_at: j.createdAt ? new Date(j.createdAt).toISOString() : nowIso,
            synced_at: nowIso,
            active: true,
          });
          if (companyJobs.length >= 25) break;
        }
      } else if (effectiveProvider === 'ashby' && slug) {
        const res = await fetchWithTimeout(
          `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`,
          {},
          10_000,
        );
        if (!res.ok) throw new Error(`ashby_http_${res.status}`);
        const data = (await res.json()) as {
          jobs?: Array<{
            id?: string;
            title?: string;
            location?: string;
            employmentType?: string;
            jobUrl?: string;
            descriptionPlain?: string;
            publishedAt?: string;
          }>;
        };
        for (const j of data.jobs ?? []) {
          if (!j.id || !j.title || !j.jobUrl) continue;
          const desc = String(j.descriptionPlain ?? '').trim().slice(0, 8000);
          const loc = String(j.location || row.country || 'India').trim();
          companyJobs.push({
            external_id: `${row.id}-${j.id}`,
            source: 'company_career',
            title: String(j.title).trim(),
            company: row.company_name,
            location: loc,
            country: row.country || inferCountry(loc),
            remote_type: /remote/i.test(loc) ? 'remote' : /hybrid/i.test(loc) ? 'hybrid' : 'onsite',
            job_type: inferJobType(String(j.title), j.employmentType),
            field: inferField(String(j.title)),
            experience_level: inferExperience(String(j.title)),
            salary_text: '',
            description: desc,
            required_skills: extractSkills(String(j.title), desc),
            apply_url: String(j.jobUrl).trim(),
            posted_at: j.publishedAt ? new Date(j.publishedAt).toISOString() : nowIso,
            synced_at: nowIso,
            active: true,
          });
          if (companyJobs.length >= 25) break;
        }
      } else {
        // Generic HTML careers page: extract job links matching tech/role keywords
        const res = await fetchWithTimeout(url, { headers: { 'User-Agent': 'XeIO-CareerBot/1.0' } }, 10_000);
        if (!res.ok) throw new Error(`http_${res.status}`);
        const html = await res.text();
        const linkRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
        const seenLinks = new Set<string>();
        let m: RegExpExecArray | null;
        while ((m = linkRe.exec(html)) !== null) {
          const href = m[1]?.trim() ?? '';
          const text = stripHtml(m[2] ?? '').replace(/\s+/g, ' ').trim();
          if (!href || href.startsWith('#') || href.startsWith('mailto:') || text.length < 4 || text.length > 140) {
            continue;
          }
          if (!/\b(engineer|developer|intern|analyst|scientist|architect|devops|sre|qa|product|security|full[- ]?stack|backend|frontend)\b/i.test(text)) {
            continue;
          }
          let absUrl = href;
          try {
            absUrl = new URL(href, url).toString();
          } catch {
            continue;
          }
          if (seenLinks.has(absUrl)) continue;
          seenLinks.add(absUrl);
          companyJobs.push({
            external_id: `${row.id}-${absUrl.slice(-80)}`,
            source: 'company_career',
            title: text,
            company: row.company_name,
            location: row.country || 'India',
            country: row.country || 'India',
            remote_type: /remote/i.test(text) ? 'remote' : 'onsite',
            job_type: inferJobType(text, 'full_time'),
            field: inferField(text),
            experience_level: inferExperience(text),
            salary_text: '',
            description: `Direct opening from ${row.company_name} careers portal.`,
            required_skills: extractSkills(text, ''),
            apply_url: absUrl,
            posted_at: nowIso,
            synced_at: nowIso,
            active: true,
          });
          if (companyJobs.length >= 20) break;
        }
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message.slice(0, 180) : 'sync_failed';
    }

    await admin
      .from('company_career_sources')
      .update({
        last_synced_at: nowIso,
        last_job_count: companyJobs.length,
        last_error: lastError,
      })
      .eq('id', row.id);

    out.push(...companyJobs);
  }

  return out;
}

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const body = await readJsonBody<Record<string, unknown>>(req, 64 * 1024);
  if (!body.ok) return body.res;

  const cronSecret = Deno.env.get('CRON_SECRET')?.trim();
  const reqCron = req.headers.get('x-cron-secret')?.trim();
  const isCron = Boolean(cronSecret && reqCron && reqCron === cronSecret);

  const admin = adminClient();

  const mode = body.data?.mode === 'news' ? 'news' : 'all';
  const requestedTopics = Array.isArray(body.data?.topics)
    ? body.data.topics.filter((t): t is string => typeof t === 'string')
    : [];
  const forceNews = Boolean(body.data?.force) || requestedTopics.length > 0;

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
    if (mode === 'news') {
      if (!forceNews) {
        const { data: latestNews } = await admin
          .from('career_news')
          .select('synced_at')
          .order('synced_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (latestNews?.synced_at) {
          const ageMs = Date.now() - new Date(latestNews.synced_at as string).getTime();
          if (ageMs < 10 * 60 * 1000) {
            return json({ ok: true, skipped: true, synced_at: latestNews.synced_at }, 200, origin);
          }
        }
      }
    } else if (!rolesList.includes('super_admin') && !forceNews) {
      const { data: latest } = await admin
        .from('placement_jobs')
        .select('synced_at')
        .neq('source', 'manual')
        .order('synced_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latest?.synced_at) {
        const ageMs = Date.now() - new Date(latest.synced_at as string).getTime();
        if (ageMs < 5 * 60 * 1000) {
          return json({ ok: true, skipped: true, synced_at: latest.synced_at }, 200, origin);
        }
      }
    }
  }

  const nowIso = new Date().toISOString();
  const cutoff24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  if (mode === 'news') {
    const news = await fetchCareerNews(nowIso, requestedTopics);
    await admin.from('career_news').delete().lt('published_at', cutoff24h);
    if (news.length > 0) {
      await admin.from('career_news').upsert(news, { onConflict: 'external_id' });
    }
    return json({ ok: true, news_synced: news.length, synced_at: nowIso }, 200, origin);
  }

  const [
    remotive,
    arbeitnow,
    ashby,
    greenhouse,
    lever,
    jobicy,
    himalayas,
    adzuna,
    jooble,
    jsearch,
    companyCareers,
    news,
  ] = await Promise.all([
    fetchRemotive(nowIso),
    fetchArbeitnow(nowIso),
    fetchAshbyPublicBoards(nowIso),
    fetchGreenhouse(nowIso),
    fetchLever(nowIso),
    fetchJobicy(nowIso),
    fetchHimalayas(nowIso),
    fetchAdzunaIndia(nowIso),
    fetchJoobleIndia(nowIso),
    fetchJSearchIndia(nowIso),
    fetchCompanyCareerSources(admin, nowIso),
    fetchCareerNews(nowIso, requestedTopics),
  ]);

  await admin.from('career_news').delete().lt('published_at', cutoff24h);
  if (news.length > 0) {
    await admin.from('career_news').upsert(news, { onConflict: 'external_id' });
  }

  const rawAll = [
    ...remotive,
    ...arbeitnow,
    ...ashby,
    ...greenhouse,
    ...lever,
    ...jobicy,
    ...himalayas,
    ...adzuna,
    ...jooble,
    ...jsearch,
    ...companyCareers,
  ];
  const cutoff30dMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const dedupedMap = new Map<string, NormalizedJob>();
  for (const job of rawAll) {
    if (!job.apply_url) continue;
    const postedMs = new Date(job.posted_at).getTime();
    if (!Number.isNaN(postedMs) && postedMs < cutoff30dMs) continue;
    dedupedMap.set(`${job.source}::${job.external_id}`, job);
  }
  const all = Array.from(dedupedMap.values());

  const cutoff30dIso = new Date(cutoff30dMs).toISOString();
  await admin
    .from('placement_jobs')
    .update({ active: false, recruiting_status: 'expired' })
    .lt('posted_at', cutoff30dIso);

  if (all.length > 0) {
    // Deactivate previously synced non-manual jobs that were not in this clean tech sync
    await admin
      .from('placement_jobs')
      .update({ active: false })
      .neq('source', 'manual')
      .lt('synced_at', nowIso);

    const { error: upErr } = await admin
      .from('placement_jobs')
      .upsert(all, { onConflict: 'source,external_id' });
    if (upErr) {
      console.error('[sync-jobs-upsert-error]', upErr.message);
      return json({ error: 'sync_upsert_failed', detail: upErr.message }, 500, origin);
    }
  }

  return json(
    {
      ok: true,
      synced: all.length,
      by_source: {
        remotive: remotive.length,
        arbeitnow: arbeitnow.length,
        ashby: ashby.length,
        greenhouse: greenhouse.length,
        lever: lever.length,
        jobicy: jobicy.length,
        himalayas: himalayas.length,
        adzuna: adzuna.length,
        jooble: jooble.length,
        jsearch: jsearch.length,
        company_career: companyCareers.length,
      },
      synced_at: nowIso,
    },
    200,
    origin,
  );
}));
