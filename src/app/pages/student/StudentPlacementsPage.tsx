import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Banner,
  Card,
  Chip,
  Empty,
  ErrorNote,
  Loading,
  Modal,
  PageHead,
} from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { formatDateTimeIst } from '../../../lib/format';
import { useLoad } from '../../../lib/hooks';
import {
  buildTailoredCvData,
  computeSkillMatch,
  extractSkillsFromText,
  normalizeSkillList,
  parseEarnedCerts,
  recommendCertifications,
} from '../../../lib/logic/placement';
import { useSession } from '../../../lib/session';
import { fn, rpc, supabase } from '../../../lib/supabase';
import type {
  IndustryCertification,
  JobApplication,
  PlacementJob,
  StudentCvProfile,
} from '../../../lib/types';
import { StudentShell } from './StudentShell';

const LANG_SKILL_MAP: Record<string, string> = {
  c: 'C',
  cpp: 'C++',
  java: 'Java',
  python: 'Python',
  rust: 'Rust',
  go: 'Go',
};

function cleanPlainText(raw: string): string {
  return raw
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isInternshipJob(job: PlacementJob): boolean {
  return (
    job.job_type.toLowerCase().includes('intern') ||
    /\bintern(ship)?\b|\btrainee\b|\bco-?op\b/i.test(job.title)
  );
}

function isFresherJob(job: PlacementJob): boolean {
  if (isInternshipJob(job)) return false;
  if (/\b(senior|sr\.?|staff|principal|lead|architect|manager|director|head)\b/i.test(job.title)) {
    return false;
  }
  return (
    job.experience_level === 'entry' ||
    /\bfresher\b|\bjunior\b|\bgraduate\b|\bentry\b/i.test(job.title)
  );
}

export function StudentPlacementsPage() {
  const { profile } = useSession();
  const [tab, setTab] = useState<'fresher' | 'experienced' | 'internships' | 'applications'>('fresher');
  const [search, setSearch] = useState('');
  const [fieldFilter, setFieldFilter] = useState('all');
  const [remoteFilter, setRemoteFilter] = useState<'all' | 'remote' | 'hybrid' | 'onsite'>('all');
  const [syncing, setSyncing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [meterJob, setMeterJob] = useState<PlacementJob | null>(null);
  const [cvJob, setCvJob] = useState<PlacementJob | null>(null);
  const [applying, setApplying] = useState(false);

  const { data, loading, error, reload } = useLoad(async () => {
    const [
      { data: jobs },
      { data: cv },
      { data: apps },
      { data: certs },
      { data: enr },
    ] = await Promise.all([
      supabase
        .from('placement_jobs')
        .select('*')
        .eq('active', true)
        .order('posted_at', { ascending: false })
        .limit(120),
      supabase
        .from('student_cv_profiles')
        .select('*')
        .eq('student_id', profile?.id ?? '')
        .maybeSingle(),
      supabase
        .from('job_applications')
        .select('*')
        .eq('student_id', profile?.id ?? '')
        .order('applied_at', { ascending: false }),
      supabase
        .from('industry_certifications')
        .select('*')
        .eq('active', true)
        .order('provider'),
      supabase
        .from('enrollments')
        .select('course:courses(code, title, allowed_langs)')
        .eq('student_id', profile?.id ?? ''),
    ]);

    const courses = (enr ?? [])
      .map((r) => (r as unknown as { course: { code: string; title: string; allowed_langs: string[] } | null }).course)
      .filter((c): c is { code: string; title: string; allowed_langs: string[] } => Boolean(c));

    return {
      jobs: (jobs ?? []) as PlacementJob[],
      cv: (cv as StudentCvProfile | null) ?? null,
      apps: (apps ?? []) as JobApplication[],
      certs: (certs ?? []) as IndustryCertification[],
      courses,
    };
  }, [profile?.id]);

  const verifiedLabSkills = useMemo(() => {
    const langs = (data?.courses ?? []).flatMap((c) => c.allowed_langs ?? []);
    return normalizeSkillList(langs.map((l) => LANG_SKILL_MAP[l.toLowerCase()] ?? l));
  }, [data?.courses]);

  const studentSkills = useMemo(
    () => normalizeSkillList([...(data?.cv?.skills ?? []), ...verifiedLabSkills]),
    [data?.cv?.skills, verifiedLabSkills],
  );

  const appByJobId = useMemo(() => {
    const map = new Map<string, JobApplication>();
    for (const a of data?.apps ?? []) {
      map.set(a.job_id, a);
    }
    return map;
  }, [data?.apps]);

  const latestSyncAt = useMemo(() => {
    const times = (data?.jobs ?? [])
      .map((j) => j.synced_at)
      .filter(Boolean)
      .sort()
      .reverse();
    return times[0] ?? null;
  }, [data?.jobs]);

  const fields = useMemo(() => {
    const set = new Set<string>();
    for (const j of data?.jobs ?? []) {
      if (j.field) set.add(j.field);
    }
    return Array.from(set).sort();
  }, [data?.jobs]);

  const filteredJobs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.jobs ?? []).filter((j) => {
      if (fieldFilter !== 'all' && j.field !== fieldFilter) return false;
      if (remoteFilter !== 'all' && j.remote_type !== remoteFilter) return false;
      if (!q) return true;
      return (
        j.title.toLowerCase().includes(q) ||
        j.company.toLowerCase().includes(q) ||
        j.required_skills.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [data?.jobs, search, fieldFilter, remoteFilter]);

  const internshipJobs = useMemo(() => filteredJobs.filter(isInternshipJob), [filteredJobs]);
  const fresherJobs = useMemo(() => filteredJobs.filter(isFresherJob), [filteredJobs]);
  const experiencedJobs = useMemo(
    () => filteredJobs.filter((j) => !isInternshipJob(j) && !isFresherJob(j)),
    [filteredJobs],
  );
  const activeSectionJobs =
    tab === 'internships'
      ? internshipJobs
      : tab === 'experienced'
        ? experiencedJobs
        : fresherJobs;

  async function handleRefreshFeed() {
    setSyncing(true);
    setStatusMsg(null);
    try {
      const res = await fn<{ ok: boolean; synced?: number; skipped?: boolean }>('sync-jobs', {
        source: 'student_refresh',
      });
      if (res.skipped) {
        setStatusMsg({ ok: true, text: 'Feed is already up to date (synced within the last hour).' });
      } else {
        setStatusMsg({ ok: true, text: `Synced ${res.synced ?? 0} recent jobs from public boards.` });
      }
      reload();
    } catch (err) {
      setStatusMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setSyncing(false);
    }
  }

  async function handleApply(job: PlacementJob) {
    setApplying(true);
    setStatusMsg(null);
    try {
      const jdSkills =
        job.required_skills.length > 0 ? job.required_skills : extractSkillsFromText(job.description);
      const match = computeSkillMatch(data?.cv?.skills ?? [], jdSkills, verifiedLabSkills);
      const tailored = buildTailoredCvData({
        profile,
        cvProfile: data?.cv ?? null,
        job,
        verifiedCourses: data?.courses.map((c) => ({ code: c.code, title: c.title })) ?? [],
        verifiedSkills: verifiedLabSkills,
      });

      await rpc('apply_to_job', {
        p_job_id: job.id,
        p_tailored_cv: tailored,
        p_match_score: match.scorePct,
        p_matched_skills: match.matchedSkills,
        p_missing_skills: match.missingSkills,
        p_notes: '',
      });

      setCvJob(null);
      setStatusMsg({
        ok: true,
        text: `Applied to ${job.title} at ${job.company} with your tailored CV (${match.scorePct}% skill match).`,
      });
      reload();
      if (job.apply_url) {
        window.open(job.apply_url, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setApplying(false);
    }
  }

  const meterData = useMemo(() => {
    if (!meterJob) return null;
    const jdSkills =
      meterJob.required_skills.length > 0
        ? meterJob.required_skills
        : extractSkillsFromText(meterJob.description);
    const match = computeSkillMatch(data?.cv?.skills ?? [], jdSkills, verifiedLabSkills);
    const certs = recommendCertifications(match.missingSkills, jdSkills, data?.certs ?? [], 4);
    return { job: meterJob, jdSkills, match, certs };
  }, [meterJob, data?.cv?.skills, verifiedLabSkills, data?.certs]);

  const tailoredCv = useMemo(() => {
    if (!cvJob) return null;
    return buildTailoredCvData({
      profile,
      cvProfile: data?.cv ?? null,
      job: cvJob,
      verifiedCourses: data?.courses.map((c) => ({ code: c.code, title: c.title })) ?? [],
      verifiedSkills: verifiedLabSkills,
    });
  }, [cvJob, profile, data?.cv, data?.courses, verifiedLabSkills]);

  return (
    <StudentShell activeTab="placements">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <PageHead
          kicker="PLACEMENT PORTAL · HOURLY PUBLIC SYNC"
          title="Placements & Skill Readiness"
          lead="Live jobs updated every hour, dynamic JD skill meter, tailored CVs, and FLYY4 certifications."
          actions={
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Link className="btn" to="/student/profile">
                Edit CV Profile
              </Link>
              <button
                type="button"
                className="btn btn-primary"
                disabled={syncing}
                onClick={() => void handleRefreshFeed()}
              >
                {syncing ? 'Syncing…' : 'Sync Jobs'}
              </button>
            </div>
          }
        />

        {statusMsg ? <Banner tone={statusMsg.ok ? 'ok' : 'err'}>{statusMsg.text}</Banner> : null}
        {error ? <ErrorNote message={error} /> : null}

        {!data?.cv ? (
          <Banner tone="info">
            Add your skills and projects in{' '}
            <Link to="/student/profile" style={{ textDecoration: 'underline', fontWeight: 600 }}>
              CV Profile
            </Link>{' '}
            to unlock accurate JD skill scores and tailored CVs.
          </Banner>
        ) : null}

        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`btn field-sm ${tab === 'fresher' ? 'btn-primary' : ''}`}
              onClick={() => setTab('fresher')}
            >
              Fresher Jobs ({fresherJobs.length})
            </button>
            <button
              type="button"
              className={`btn field-sm ${tab === 'experienced' ? 'btn-primary' : ''}`}
              onClick={() => setTab('experienced')}
            >
              Experienced Jobs ({experiencedJobs.length})
            </button>
            <button
              type="button"
              className={`btn field-sm ${tab === 'internships' ? 'btn-primary' : ''}`}
              onClick={() => setTab('internships')}
            >
              Internships ({internshipJobs.length})
            </button>
            <button
              type="button"
              className={`btn field-sm ${tab === 'applications' ? 'btn-primary' : ''}`}
              onClick={() => setTab('applications')}
            >
              My Applications ({data?.apps.length ?? 0})
            </button>
          </div>
          <div className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
            {latestSyncAt ? `Last synced: ${formatDateTimeIst(latestSyncAt)}` : 'Hourly sync active'}
          </div>
        </div>

        {loading && !data ? <Loading /> : null}

        {tab !== 'applications' ? (
          <>
            <Card>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                <input
                  className="field"
                  style={{ flex: '2 1 220px' }}
                  placeholder="Search role, company, or skill (e.g. Python, React, AWS)…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <select
                  className="field"
                  style={{ flex: '1 1 160px' }}
                  value={fieldFilter}
                  onChange={(e) => setFieldFilter(e.target.value)}
                >
                  <option value="all">All fields</option>
                  {fields.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
                <select
                  className="field"
                  style={{ flex: '1 1 130px' }}
                  value={remoteFilter}
                  onChange={(e) => setRemoteFilter(e.target.value as typeof remoteFilter)}
                >
                  <option value="all">All work modes</option>
                  <option value="remote">Remote</option>
                  <option value="hybrid">Hybrid</option>
                  <option value="onsite">Onsite</option>
                </select>
              </div>
            </Card>

            {activeSectionJobs.length === 0 ? (
              <Empty
                title={`No matching ${tab === 'internships' ? 'internships' : tab === 'experienced' ? 'experienced jobs' : 'fresher jobs'} yet`}
                body="Switch section tabs or click Sync Jobs above to pull the latest openings."
              />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {activeSectionJobs.map((job) => {
                  const jdSkills =
                    job.required_skills.length > 0
                      ? job.required_skills
                      : extractSkillsFromText(job.description);
                  const match = computeSkillMatch(data?.cv?.skills ?? [], jdSkills, verifiedLabSkills);
                  const existingApp = appByJobId.get(job.id);
                  const scoreTone =
                    match.band === 'strong' ? 'good' : match.band === 'moderate' ? 'warn' : 'neutral';

                  return (
                    <Card
                      key={job.id}
                      title={`${job.title} · ${job.company}`}
                      actions={
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <Chip tone={scoreTone}>{match.scorePct}% Match</Chip>
                          {existingApp && existingApp.status !== 'withdrawn' ? (
                            <Chip tone="good">{existingApp.status}</Chip>
                          ) : null}
                        </div>
                      }
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 12, color: 'var(--muted)' }}>
                          <span>{job.field}</span>
                          <span>·</span>
                          <span>{job.location}</span>
                          <span>·</span>
                          <span className="mono">{job.remote_type}</span>
                          <span>·</span>
                          <span className="mono">source: {job.source}</span>
                          {job.salary_text ? (
                            <>
                              <span>·</span>
                              <span>{job.salary_text}</span>
                            </>
                          ) : null}
                        </div>

                        {jdSkills.length > 0 ? (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {jdSkills.slice(0, 8).map((sk) => {
                              const hasSkill = studentSkills.some(
                                (s) => s.toLowerCase() === sk.toLowerCase(),
                              );
                              return (
                                <Chip key={sk} tone={hasSkill ? 'good' : 'neutral'}>
                                  {sk}
                                </Chip>
                              );
                            })}
                          </div>
                        ) : null}

                        <div style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.5 }}>
                          {(() => {
                            const plain = cleanPlainText(job.description);
                            return plain.length > 220 ? `${plain.slice(0, 220)}…` : plain;
                          })()}
                        </div>

                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                          <button
                            type="button"
                            className="btn field-sm"
                            onClick={() => setMeterJob(job)}
                          >
                            Skill Meter & FLYY4 Plan
                          </button>
                          <button
                            type="button"
                            className="btn btn-primary field-sm"
                            onClick={() => setCvJob(job)}
                          >
                            {existingApp && existingApp.status !== 'withdrawn'
                              ? 'Update CV & Re-apply'
                              : 'Tailor CV & Apply'}
                          </button>
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {(data?.apps ?? []).length === 0 ? (
              <Empty
                title="No applications yet"
                body="Open any job to check your skill meter and apply with a tailored CV."
              />
            ) : (
              (data?.apps ?? []).map((app) => {
                const job = (data?.jobs ?? []).find((j) => j.id === app.job_id);
                return (
                  <Card
                    key={app.id}
                    title={job ? `${job.title} · ${job.company}` : `Application ${app.id.slice(0, 8)}`}
                    actions={<Chip tone={app.status === 'withdrawn' ? 'neutral' : 'good'}>{app.status}</Chip>}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                        Match: {app.match_score}% · Applied {formatDateTimeIst(app.applied_at)}
                      </div>
                      {job?.apply_url ? (
                        <div>
                          <a
                            href={job.apply_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn field-sm"
                          >
                            Open Job Posting
                          </a>
                        </div>
                      ) : null}
                    </div>
                  </Card>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Dynamic Skill Meter Overlay */}
      <Modal
        open={Boolean(meterData)}
        onClose={() => setMeterJob(null)}
        title={meterData ? `Skill Meter · ${meterData.job.title}` : 'Skill Meter'}
      >
        {meterData ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 16,
                padding: 14,
                borderRadius: 8,
                background: 'var(--surface-alt)',
                border: '1px solid var(--border-soft)',
              }}
            >
              <svg width="76" height="76" viewBox="0 0 80 80" aria-label={`Skill match ${meterData.match.scorePct}%`}>
                <circle
                  cx="40"
                  cy="40"
                  r="34"
                  fill="none"
                  stroke="var(--border)"
                  strokeWidth="8"
                />
                <circle
                  cx="40"
                  cy="40"
                  r="34"
                  fill="none"
                  stroke={
                    meterData.match.band === 'strong'
                      ? 'var(--teal)'
                      : meterData.match.band === 'moderate'
                        ? 'var(--assist)'
                        : '#dc2626'
                  }
                  strokeWidth="8"
                  strokeLinecap="round"
                  strokeDasharray={`${(meterData.match.scorePct / 100) * 213.6} 213.6`}
                  transform="rotate(-90 40 40)"
                />
                <text
                  x="40"
                  y="45"
                  textAnchor="middle"
                  fontSize="16"
                  fontWeight="700"
                  fill="currentColor"
                >
                  {meterData.match.scorePct}%
                </text>
              </svg>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 15 }}>
                  {meterData.job.company} · {meterData.job.field}
                </div>
                <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>
                  {meterData.match.matchedSkills.length} of {meterData.jdSkills.length || 0} JD skills matched
                </div>
              </div>
            </div>

            <div>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>Matched Skills</div>
              {meterData.match.matchedSkills.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>None matched yet.</div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {meterData.match.matchedSkills.map((s) => (
                    <Chip key={s} tone="good">
                      {s}
                    </Chip>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>Skill Gap</div>
              {meterData.match.missingSkills.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--teal)' }}>No gaps detected for listed skills.</div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {meterData.match.missingSkills.map((s) => (
                    <Chip key={s} tone="bad">
                      {s}
                    </Chip>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>How to Proceed</div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--muted)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {meterData.match.proceedSteps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ul>
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <strong style={{ fontSize: 13 }}>Recommended FLYY4 Industry Certifications</strong>
                <a
                  href="https://flyy4.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ fontSize: 12, textDecoration: 'underline' }}
                >
                  flyy4.com
                </a>
              </div>
              {meterData.certs.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Explore career-aligned tracks on{' '}
                  <a href="https://flyy4.com" target="_blank" rel="noopener noreferrer">
                    flyy4.com
                  </a>
                  .
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {meterData.certs.map(({ certification, coveredGaps }) => (
                    <div
                      key={certification.id}
                      style={{
                        padding: 10,
                        borderRadius: 6,
                        border: '1px solid var(--border-soft)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                        <strong style={{ fontSize: 13 }}>
                          {certification.provider} · {certification.title}
                        </strong>
                        <Chip tone="good">{certification.level}</Chip>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                        {certification.description} ({certification.duration_hint})
                      </div>
                      {coveredGaps.length > 0 ? (
                        <div style={{ fontSize: 12, color: 'var(--assist)' }}>
                          Closes gaps: {coveredGaps.join(', ')}
                        </div>
                      ) : null}
                      <div>
                        <a
                          href={certification.flyy4_url || 'https://flyy4.com'}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn field-sm"
                        >
                          View on FLYY4
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Link className="btn" to="/student/profile">
                Update CV Skills
              </Link>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  const j = meterData.job;
                  setMeterJob(null);
                  setCvJob(j);
                }}
              >
                Tailor CV & Apply
              </button>
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Tailored CV Preview & Apply Modal */}
      <Modal
        open={Boolean(cvJob && tailoredCv)}
        onClose={() => setCvJob(null)}
        title={cvJob ? `Tailored CV · ${cvJob.title}` : 'Tailored CV'}
      >
        {cvJob && tailoredCv ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div
              style={{
                padding: 16,
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: 'var(--paper)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                fontSize: 13,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                <div>
                  <div style={{ fontSize: 17, fontWeight: 700 }}>{tailoredCv.fullName}</div>
                  <div style={{ color: 'var(--muted)' }}>{tailoredCv.headline}</div>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 2 }}>
                    {[tailoredCv.email, tailoredCv.phone, tailoredCv.location].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <Chip tone="good">{tailoredCv.matchScore}% JD Match</Chip>
              </div>

              <div>
                <strong>Summary:</strong> {tailoredCv.summary}
              </div>

              <div>
                <strong>Education:</strong> {tailoredCv.degreeLine}
                {tailoredCv.cgpa ? ` · CGPA ${tailoredCv.cgpa}` : ''}
                {tailoredCv.educationRecords.filter((e) => e.level === '10th' || e.level === '12th' || e.level === 'diploma').length > 0 ? (
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                    {tailoredCv.educationRecords
                      .filter((e) => e.level === '10th' || e.level === '12th' || e.level === 'diploma')
                      .map((e, idx) => (
                        <li key={idx}>
                          <strong>{e.degree}:</strong> {e.institution}
                          {e.board_group ? ` (${e.board_group}` : ''}
                          {e.specialization ? ` · ${e.specialization})` : e.board_group ? ')' : ''}
                          {e.score ? ` — ${e.score}` : ''}
                          {e.completed_year ? ` (${e.completed_year})` : ''}
                        </li>
                      ))}
                  </ul>
                ) : null}
                {tailoredCv.educationRecords.filter((e) => e.level === 'sem_cgpa').length > 0 ? (
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 4 }}>
                    Semesters:{' '}
                    {tailoredCv.educationRecords
                      .filter((e) => e.level === 'sem_cgpa')
                      .map((e) => `S${e.semester}: ${e.cgpa}`)
                      .join(' · ')}
                  </div>
                ) : null}
              </div>

              <div>
                <strong>Prioritized Skills for {tailoredCv.targetRole}:</strong>{' '}
                {[...tailoredCv.highlightedSkills, ...tailoredCv.otherSkills].join(', ') || 'Add skills in CV Profile'}
              </div>

              {tailoredCv.projects.length > 0 ? (
                <div>
                  <strong>Relevant Projects:</strong>
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                    {tailoredCv.projects.slice(0, 3).map((p, i) => (
                      <li key={i}>
                        <strong>{p.title}</strong> ({p.tech_stack.join(', ')}): {p.description}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {tailoredCv.certificationsEarned.length > 0 ? (
                <div>
                  <strong>Verified Certifications:</strong>
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                    {parseEarnedCerts(tailoredCv.certificationsEarned).map((c, i) => (
                      <li key={i}>
                        <strong>{c.title}</strong>
                        {c.issuer ? ` · ${c.issuer}` : ''}
                        {c.issued_date ? ` · Issued ${c.issued_date}` : ''}
                        {c.verified ? ' · [Verified]' : ''}
                        {c.url ? (
                          <>
                            {' — '}
                            <a href={c.url} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>
                              {c.url}
                            </a>
                          </>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {tailoredCv.languagesKnown.length > 0 ? (
                <div>
                  <strong>Languages Known:</strong>{' '}
                  {tailoredCv.languagesKnown
                    .map(
                      (l) =>
                        `${l.language} (${[l.read ? 'Read' : '', l.write ? 'Write' : '', l.speak ? 'Speak' : ''].filter(Boolean).join('/')})`,
                    )
                    .join(' · ')}
                </div>
              ) : null}

              {tailoredCv.verifiedCourses.length > 0 ? (
                <div>
                  <strong>Verified Lab Coursework:</strong>{' '}
                  {tailoredCv.verifiedCourses.map((c) => `${c.code} (${c.title})`).join(', ')}
                </div>
              ) : null}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <button type="button" className="btn" onClick={() => window.print()}>
                Print / Save PDF
              </button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setCvJob(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={applying}
                  onClick={() => void handleApply(cvJob)}
                >
                  {applying ? 'Applying…' : 'Confirm & Apply'}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </Modal>
    </StudentShell>
  );
}
