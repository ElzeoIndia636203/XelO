import type {
  CvEducationEntry,
  CvExperienceEntry,
  CvProjectEntry,
  IndustryCertification,
  PlacementJob,
  Profile,
  StudentCvProfile,
} from '../types';

export interface SkillMatchResult {
  scorePct: number;
  matchedSkills: string[];
  missingSkills: string[];
  extraStudentSkills: string[];
  band: 'strong' | 'moderate' | 'building';
  proceedSteps: string[];
}

export interface RecommendedCertification {
  certification: IndustryCertification;
  coveredGaps: string[];
  relevanceScore: number;
}

export interface TailoredCvData {
  fullName: string;
  email: string;
  rollNo: string | null;
  headline: string;
  summary: string;
  phone: string;
  location: string;
  links: {
    linkedin: string;
    github: string;
    portfolio: string;
  };
  degreeLine: string;
  cgpa: string;
  educationRecords: CvEducationEntry[];
  languagesKnown: Array<{ language: string; read: boolean; write: boolean; speak: boolean }>;
  targetRole: string;
  targetCompany: string;
  matchScore: number;
  highlightedSkills: string[];
  otherSkills: string[];
  projects: CvProjectEntry[];
  experience: CvExperienceEntry[];
  achievements: string[];
  certificationsEarned: string[];
  verifiedCourses: Array<{ code: string; title: string }>;
}

const KNOWN_SKILLS: Array<{ canonical: string; aliases: string[]; re: RegExp }> = [
  { canonical: 'Python', aliases: ['python', 'py'], re: /\b(?:python|py)\b/i },
  { canonical: 'Java', aliases: ['java'], re: /\bjava\b(?!script)/i },
  { canonical: 'C++', aliases: ['c++', 'cpp'], re: /\b(?:c\+\+|cpp)\b/i },
  { canonical: 'C', aliases: ['c programming', 'ansi c', 'embedded c'], re: /\b(?:c programming|ansi c|embedded c)\b/i },
  { canonical: 'JavaScript', aliases: ['javascript', 'js'], re: /\b(?:javascript|js)\b/i },
  { canonical: 'TypeScript', aliases: ['typescript', 'ts'], re: /\b(?:typescript|ts)\b/i },
  { canonical: 'React', aliases: ['react', 'reactjs', 'react.js'], re: /\b(?:react|reactjs|react\.js)\b/i },
  { canonical: 'Node.js', aliases: ['node', 'nodejs', 'node.js'], re: /\b(?:node|nodejs|node\.js)\b/i },
  { canonical: 'SQL', aliases: ['sql'], re: /\bsql\b/i },
  { canonical: 'PostgreSQL', aliases: ['postgres', 'postgresql'], re: /\b(?:postgres|postgresql)\b/i },
  { canonical: 'MongoDB', aliases: ['mongodb', 'mongo'], re: /\b(?:mongodb|mongo)\b/i },
  { canonical: 'AWS', aliases: ['aws', 'amazon web services'], re: /\b(?:aws|amazon web services)\b/i },
  { canonical: 'Azure', aliases: ['azure'], re: /\bazure\b/i },
  { canonical: 'GCP', aliases: ['gcp', 'google cloud'], re: /\b(?:gcp|google cloud)\b/i },
  { canonical: 'Docker', aliases: ['docker'], re: /\bdocker\b/i },
  { canonical: 'Kubernetes', aliases: ['kubernetes', 'k8s'], re: /\b(?:kubernetes|k8s)\b/i },
  { canonical: 'Git', aliases: ['git', 'github'], re: /\b(?:git|github)\b/i },
  { canonical: 'Linux', aliases: ['linux', 'unix'], re: /\b(?:linux|unix)\b/i },
  { canonical: 'REST API', aliases: ['rest', 'rest api', 'restful api', 'api'], re: /\b(?:rest|rest api|restful api|api)\b/i },
  { canonical: 'Spring Boot', aliases: ['spring boot', 'spring'], re: /\b(?:spring boot|spring)\b/i },
  { canonical: 'CI/CD', aliases: ['ci/cd', 'cicd', 'github actions'], re: /\b(?:ci\/cd|cicd|github actions)\b/i },
  { canonical: 'Networking', aliases: ['networking', 'tcp/ip'], re: /\b(?:networking|tcp\/ip)\b/i },
  { canonical: 'Cybersecurity', aliases: ['cybersecurity', 'security', 'owasp'], re: /\b(?:cybersecurity|security|owasp)\b/i },
  { canonical: 'Data Structures', aliases: ['data structures', 'dsa'], re: /\b(?:data structures|dsa)\b/i },
  { canonical: 'Algorithms', aliases: ['algorithms', 'algorithm'], re: /\b(?:algorithms|algorithm)\b/i },
  { canonical: 'Machine Learning', aliases: ['machine learning', 'ml', 'pytorch', 'tensorflow'], re: /\b(?:machine learning|ml|pytorch|tensorflow)\b/i },
  { canonical: 'HTML/CSS', aliases: ['html', 'css', 'tailwind'], re: /\b(?:html|css|tailwind)\b/i },
  { canonical: 'Testing', aliases: ['testing', 'unit test', 'playwright', 'jest'], re: /\b(?:testing|unit test|playwright|jest)\b/i },
];

export function normalizeSkill(raw: string): string {
  const clean = raw.trim();
  const lower = clean.toLowerCase();
  for (const item of KNOWN_SKILLS) {
    if (item.canonical.toLowerCase() === lower || item.aliases.includes(lower)) {
      return item.canonical;
    }
  }
  return clean;
}

export function normalizeSkillList(skills: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of skills) {
    const norm = normalizeSkill(s);
    if (!norm) continue;
    const key = norm.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(norm);
    }
  }
  return out;
}

/**
 * Extract canonical skills from a free-text job description.
 */
export function extractSkillsFromText(text: string): string[] {
  if (!text.trim()) return [];
  const found: string[] = [];
  for (const item of KNOWN_SKILLS) {
    if (item.re.test(text)) {
      found.push(item.canonical);
    }
  }
  return found;
}

/**
 * Compute dynamic JD vs student skill match score, gaps, and next steps.
 */
export function computeSkillMatch(
  studentSkills: readonly string[],
  jdSkills: readonly string[],
  verifiedLabSkills: readonly string[] = [],
): SkillMatchResult {
  const combinedStudent = normalizeSkillList([...studentSkills, ...verifiedLabSkills]);
  const studentSet = new Set(combinedStudent.map((s) => s.toLowerCase()));
  const jdNorm = normalizeSkillList(jdSkills);

  if (jdNorm.length === 0) {
    return {
      scorePct: combinedStudent.length > 0 ? 70 : 0,
      matchedSkills: [],
      missingSkills: [],
      extraStudentSkills: combinedStudent,
      band: combinedStudent.length > 0 ? 'moderate' : 'building',
      proceedSteps:
        combinedStudent.length > 0
          ? ['Tailor your CV summary to mirror the role title and highlight relevant projects.']
          : ['Add your core technical skills in your CV Profile to measure your readiness.'],
    };
  }

  const matchedSkills: string[] = [];
  const missingSkills: string[] = [];
  for (const req of jdNorm) {
    if (studentSet.has(req.toLowerCase())) {
      matchedSkills.push(req);
    } else {
      missingSkills.push(req);
    }
  }

  const jdSet = new Set(jdNorm.map((s) => s.toLowerCase()));
  const extraStudentSkills = combinedStudent.filter((s) => !jdSet.has(s.toLowerCase()));
  const scorePct = Math.round((matchedSkills.length / jdNorm.length) * 100);
  const band: SkillMatchResult['band'] =
    scorePct >= 75 ? 'strong' : scorePct >= 45 ? 'moderate' : 'building';

  const proceedSteps: string[] = [];
  if (missingSkills.length === 0) {
    proceedSteps.push('You meet all listed JD skills. Generate your tailored CV and apply now.');
  } else {
    proceedSteps.push(
      `Close ${missingSkills.length} gap skill${missingSkills.length > 1 ? 's' : ''}: ${missingSkills.slice(0, 4).join(', ')}.`,
    );
    proceedSteps.push(
      'Complete a recommended FLYY4 industry certification below to earn verifiable proof of work.',
    );
  }
  if (matchedSkills.length > 0) {
    proceedSteps.push(
      `Lead your CV with matching skills (${matchedSkills.slice(0, 4).join(', ')}) and a related project.`,
    );
  }

  return {
    scorePct,
    matchedSkills,
    missingSkills,
    extraStudentSkills,
    band,
    proceedSteps,
  };
}

/**
 * Rank FLYY4 industry certifications by how many JD gap skills they cover.
 */
export function recommendCertifications(
  missingSkills: readonly string[],
  jdSkills: readonly string[],
  certifications: readonly IndustryCertification[],
  limit = 4,
): RecommendedCertification[] {
  const missingSet = new Set(normalizeSkillList(missingSkills).map((s) => s.toLowerCase()));
  const jdSet = new Set(normalizeSkillList(jdSkills).map((s) => s.toLowerCase()));

  const scored: RecommendedCertification[] = [];
  for (const cert of certifications) {
    if (!cert.active) continue;
    const certSkills = normalizeSkillList(cert.skills);
    const coveredGaps = certSkills.filter((s) => missingSet.has(s.toLowerCase()));
    const jdOverlap = certSkills.filter((s) => jdSet.has(s.toLowerCase()));
    const relevanceScore = coveredGaps.length * 3 + jdOverlap.length;
    if (relevanceScore > 0 || missingSet.size === 0) {
      scored.push({
        certification: cert,
        coveredGaps,
        relevanceScore,
      });
    }
  }

  const result = scored
    .sort((a, b) => b.relevanceScore - a.relevanceScore || a.certification.title.localeCompare(b.certification.title))
    .slice(0, limit);

  if (result.length > 0) return result;

  // Fallback: always show active FLYY4 certifications so the section is never empty
  return certifications
    .filter((c) => c.active)
    .slice(0, limit)
    .map((certification) => ({
      certification,
      coveredGaps: [],
      relevanceScore: 0,
    }));
}

export interface EarnedCertItem {
  title: string;
  issuer: string;
  url: string;
  issued_date?: string;
  verified?: boolean;
  verified_at?: string;
}

export function parseEarnedCerts(raw: readonly string[]): EarnedCertItem[] {
  return raw
    .map((line): EarnedCertItem => {
      const trimmed = line.trim();
      if (trimmed.startsWith('{')) {
        try {
          const obj = JSON.parse(trimmed) as Partial<EarnedCertItem>;
          return {
            title: String(obj.title ?? '').trim(),
            issuer: String(obj.issuer ?? '').trim(),
            url: String(obj.url ?? '').trim(),
            issued_date: obj.issued_date ? String(obj.issued_date).trim() : '',
            verified: Boolean(obj.verified),
            verified_at: obj.verified_at ? String(obj.verified_at).trim() : '',
          };
        } catch {
          // Fall through to legacy pipe format
        }
      }
      const parts = trimmed.split(' | ');
      if (parts.length >= 3) {
        return {
          title: parts[0]?.trim() ?? '',
          issuer: parts[1]?.trim() ?? '',
          url: parts.slice(2).join(' | ').trim(),
        };
      }
      if (parts.length === 2) {
        return { title: parts[0]?.trim() ?? '', issuer: '', url: parts[1]?.trim() ?? '' };
      }
      return { title: trimmed, issuer: '', url: '' };
    })
    .filter((c) => c.title.length > 0 || c.url.length > 0);
}

export function serializeEarnedCert(item: EarnedCertItem): string {
  return JSON.stringify({
    title: item.title.trim(),
    issuer: item.issuer.trim(),
    url: item.url.trim(),
    issued_date: item.issued_date?.trim() || '',
    verified: Boolean(item.verified),
    verified_at: item.verified_at?.trim() || '',
  });
}

/**
 * Compute overall CGPA (2 decimals) from entered semester 1..8 CGPAs.
 */
export function computeOverallCgpaFromSems(
  entries: readonly { semester: number; cgpa: string }[],
): string {
  const nums = entries
    .map((e) => Number(e.cgpa))
    .filter((n) => Number.isFinite(n) && n > 0 && n <= 10);
  if (nums.length === 0) return '';
  const avg = nums.reduce((acc, v) => acc + v, 0) / nums.length;
  return avg.toFixed(2);
}

/**
 * Build a job-tailored CV by prioritizing matching skills and relevant projects.
 */
export function buildTailoredCvData(params: {
  profile: Profile | null;
  cvProfile: StudentCvProfile | null;
  job: PlacementJob;
  verifiedCourses?: Array<{ code: string; title: string }>;
  verifiedSkills?: string[];
}): TailoredCvData {
  const { profile, cvProfile, job, verifiedCourses = [], verifiedSkills = [] } = params;
  const allSkills = normalizeSkillList([...(cvProfile?.skills ?? []), ...verifiedSkills]);
  const jdSkills =
    job.required_skills.length > 0 ? job.required_skills : extractSkillsFromText(job.description);
  const match = computeSkillMatch(allSkills, jdSkills);

  const jdSet = new Set(jdSkills.map((s) => s.toLowerCase()));
  const rawProjects = cvProfile?.projects ?? [];
  const orderedProjects = [...rawProjects].sort((a, b) => {
    const aHits = a.tech_stack.filter((t) => jdSet.has(normalizeSkill(t).toLowerCase())).length;
    const bHits = b.tech_stack.filter((t) => jdSet.has(normalizeSkill(t).toLowerCase())).length;
    return bHits - aHits;
  });

  const degreeParts = [cvProfile?.degree || 'B.Tech', cvProfile?.branch].filter(Boolean).join(' · ');
  const gradSuffix = cvProfile?.graduation_year ? ` (${cvProfile.graduation_year})` : '';

  return {
    fullName: profile?.full_name || 'Student',
    email: profile?.email || '',
    rollNo: profile?.roll_no ?? null,
    headline: cvProfile?.headline || `${job.title} Candidate`,
    summary:
      cvProfile?.summary ||
      `Computer science student with hands-on programming lab experience targeting ${job.title} at ${job.company}.`,
    phone: cvProfile?.phone || profile?.phone || '',
    location: cvProfile?.location || '',
    links: {
      linkedin: cvProfile?.linkedin_url || '',
      github: cvProfile?.github_url || '',
      portfolio: cvProfile?.portfolio_url || '',
    },
    degreeLine: `${degreeParts}${gradSuffix}`,
    cgpa: cvProfile?.cgpa || '',
    educationRecords: Array.isArray(cvProfile?.education) ? cvProfile.education : [],
    languagesKnown: (Array.isArray(cvProfile?.education) ? cvProfile.education : [])
      .filter((e) => e.level === 'language' && e.language)
      .map((e) => ({
        language: e.language!,
        read: Boolean(e.read),
        write: Boolean(e.write),
        speak: Boolean(e.speak),
      })),
    targetRole: job.title,
    targetCompany: job.company,
    matchScore: match.scorePct,
    highlightedSkills: match.matchedSkills,
    otherSkills: match.extraStudentSkills,
    projects: orderedProjects,
    experience: cvProfile?.experience ?? [],
    achievements: cvProfile?.achievements ?? [],
    certificationsEarned: cvProfile?.certifications_earned ?? [],
    verifiedCourses,
  };
}

export interface RoleReadinessTile {
  role: string;
  field: string;
  demandingSkills: string[];
  matchedSkills: string[];
  missingSkills: string[];
  scorePct: number;
  openCount: number;
}

const DEFAULT_ROLE_TRACKS: Array<{ role: string; field: string; fallbackSkills: string[] }> = [
  {
    role: 'Full-Stack / Software Engineer',
    field: 'Software Engineering',
    fallbackSkills: ['Python', 'JavaScript', 'TypeScript', 'React', 'SQL', 'Git', 'REST API'],
  },
  {
    role: 'Cloud & DevOps Engineer',
    field: 'Cloud & DevOps',
    fallbackSkills: ['AWS', 'Docker', 'Kubernetes', 'Linux', 'CI/CD', 'Python', 'Git'],
  },
  {
    role: 'Data & AI Engineer',
    field: 'Data & AI',
    fallbackSkills: ['Python', 'SQL', 'PostgreSQL', 'Machine Learning', 'Data Structures', 'Git'],
  },
];

export function computeRoleReadinessTiles(
  studentSkills: readonly string[],
  jobs: readonly PlacementJob[],
  preferredRoles: readonly string[] = [],
): RoleReadinessTile[] {
  const tracks = DEFAULT_ROLE_TRACKS.map((t, idx) => ({
    ...t,
    role: preferredRoles[idx]?.trim() || t.role,
  }));

  return tracks.map((track) => {
    const fieldJobs = jobs.filter(
      (j) =>
        j.field.toLowerCase() === track.field.toLowerCase() ||
        j.title.toLowerCase().includes(track.role.split(' ')[0]!.toLowerCase()),
    );
    const freq = new Map<string, number>();
    for (const j of fieldJobs) {
      for (const sk of normalizeSkillList(j.required_skills)) {
        freq.set(sk, (freq.get(sk) ?? 0) + 1);
      }
    }
    const topFromJobs = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([sk]) => sk)
      .slice(0, 7);
    const demandingSkills = topFromJobs.length >= 3 ? topFromJobs : track.fallbackSkills;
    const match = computeSkillMatch(studentSkills, demandingSkills);
    return {
      role: track.role,
      field: track.field,
      demandingSkills,
      matchedSkills: match.matchedSkills,
      missingSkills: match.missingSkills,
      scorePct: match.scorePct,
      openCount: fieldJobs.length,
    };
  });
}

export function suggestJobsFromLikes(
  allJobs: readonly PlacementJob[],
  likedJobIds: ReadonlySet<string>,
  studentSkills: readonly string[],
  limit = 4,
): PlacementJob[] {
  if (likedJobIds.size === 0) return [];
  const likedJobs = allJobs.filter((j) => likedJobIds.has(j.id));
  const likedFields = new Set(likedJobs.map((j) => j.field.toLowerCase()));
  const likedSkills = new Set(
    likedJobs.flatMap((j) => normalizeSkillList(j.required_skills).map((s) => s.toLowerCase())),
  );
  const studentSet = new Set(normalizeSkillList(studentSkills).map((s) => s.toLowerCase()));

  return allJobs
    .filter((j) => !likedJobIds.has(j.id))
    .map((j) => {
      const reqs = normalizeSkillList(j.required_skills);
      let score = likedFields.has(j.field.toLowerCase()) ? 3 : 0;
      for (const r of reqs) {
        if (likedSkills.has(r.toLowerCase())) score += 2;
        if (studentSet.has(r.toLowerCase())) score += 1;
      }
      return { job: j, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.job);
}

export interface SkillMatchRunResult extends SkillMatchResult {
  likelihoodPct: number;
  likelihoodLabel: 'High' | 'Moderate' | 'Low';
  likelihoodSummary: string;
  beforeApplySuggestions: string[];
  afterApplySuggestions: string[];
}

export function computeSkillMatchRun(params: {
  studentSkills: readonly string[];
  jdSkills: readonly string[];
  verifiedLabSkills?: readonly string[];
  projectCount?: number;
  verifiedCertCount?: number;
  roleTitle?: string;
  companyName?: string;
  field?: string;
}): SkillMatchRunResult {
  const match = computeSkillMatch(
    params.studentSkills,
    params.jdSkills,
    params.verifiedLabSkills ?? [],
  );
  const projects = Math.max(0, params.projectCount ?? 0);
  const certs = Math.max(0, params.verifiedCertCount ?? 0);

  // Base likelihood from skill match (80% weight) + projects & verified certs bonus (up to +20%)
  const bonus = Math.min(12, projects * 4) + Math.min(8, certs * 4);
  const likelihoodPct = Math.min(98, Math.max(5, Math.round(match.scorePct * 0.82 + bonus)));
  const likelihoodLabel: SkillMatchRunResult['likelihoodLabel'] =
    likelihoodPct >= 70 ? 'High' : likelihoodPct >= 42 ? 'Moderate' : 'Low';

  const likelihoodSummary =
    likelihoodLabel === 'High'
      ? 'Strong profile alignment with the job requirements and verified credentials.'
      : likelihoodLabel === 'Moderate'
        ? 'Competitive baseline. Closing 1–2 missing skills or adding a targeted project will boost your odds.'
        : 'Stretch role right now. Bridge the core skill gaps first or pair your application with a focused project.';

  const beforeApplySuggestions: string[] = [];
  if (match.missingSkills.length > 0) {
    beforeApplySuggestions.push(
      `Bridge priority gap skills (${match.missingSkills.slice(0, 3).join(', ')}) via a quick FLYY4 certification or mini-project.`,
    );
  }
  if (match.matchedSkills.length > 0) {
    beforeApplySuggestions.push(
      `Move matching skills (${match.matchedSkills.slice(0, 4).join(', ')}) to the top of your Tailored CV and summary.`,
    );
  } else {
    beforeApplySuggestions.push(
      'Update your CV Profile with relevant programming languages, frameworks, and tools before submitting.',
    );
  }
  if (projects === 0) {
    beforeApplySuggestions.push(
      `Add at least 1 hands-on project demonstrating ${match.missingSkills[0] ?? match.matchedSkills[0] ?? 'core engineering'} in your Profile.`,
    );
  }
  if (certs === 0) {
    beforeApplySuggestions.push(
      'Attach a verifiable certification link in your Profile to strengthen recruiter trust.',
    );
  }

  const stackFocus =
    match.matchedSkills.slice(0, 2).join(' & ') ||
    match.missingSkills.slice(0, 2).join(' & ') ||
    'the core stack';
  const roleLabel = params.roleTitle?.trim() || 'this role';
  const companyLabel = params.companyName?.trim() || 'the hiring team';

  const afterApplySuggestions: string[] = [
    `Practice 3–5 coding & system-design questions focused on ${stackFocus} for ${roleLabel}.`,
    `Send a brief follow-up note to ${companyLabel} highlighting a concrete outcome from your projects.`,
    'Keep your GitHub / Portfolio links live and test any deployed project demos linked in your CV.',
    'Track your application stage in CareerSpot → Applications and prepare a 60-second walkthrough of your top project.',
  ];

  return {
    ...match,
    likelihoodPct,
    likelihoodLabel,
    likelihoodSummary,
    beforeApplySuggestions,
    afterApplySuggestions,
  };
}
