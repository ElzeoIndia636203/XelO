import { useEffect, useMemo, useRef, useState } from 'react';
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
  computeRoleReadinessTiles,
  computeSkillMatch,
  computeSkillMatchRun,
  extractSkillsFromText,
  normalizeSkillList,
  parseEarnedCerts,
  recommendCertifications,
  suggestJobsFromLikes,
} from '../../../lib/logic/placement';
import { useSession } from '../../../lib/session';
import { fn, rpc, supabase } from '../../../lib/supabase';
import type {
  CareerNewsItem,
  IndustryCertification,
  JobApplication,
  PlacementJob,
  StudentCvProfile,
  StudentJobAction,
} from '../../../lib/types';
import {
  JobInterestsSection,
  MyProfileResumeSection,
  PlacementOverviewSection,
  splitPreferredRoles,
} from './components/CareerSpotSections';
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

type CareerSpotSection =
  | 'home'
  | 'explore'
  | 'saved'
  | 'applications'
  | 'profile'
  | 'interests'
  | 'overview';

export function StudentPlacementsPage() {
  const { profile, institution } = useSession();
  const [section, setSection] = useState<CareerSpotSection>('home');
  const [exploreTab, setExploreTab] = useState<'jobs' | 'internships'>('jobs');
  const [expSubFilter, setExpSubFilter] = useState<'all' | 'fresher' | 'experienced'>('all');
  const [search, setSearch] = useState('');
  const [countryFilter, setCountryFilter] = useState('all');
  const [fieldFilter, setFieldFilter] = useState('all');
  const [remoteFilter, setRemoteFilter] = useState<'all' | 'remote' | 'hybrid' | 'onsite'>('all');
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(20);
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
      { data: actions },
      { data: news },
      engagementRows,
    ] = await Promise.all([
      supabase
        .from('placement_jobs')
        .select('*')
        .eq('active', true)
        .gte('posted_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString())
        .order('posted_at', { ascending: false })
        .limit(300),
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
      supabase
        .from('student_job_actions')
        .select('*')
        .eq('student_id', profile?.id ?? ''),
      supabase
        .from('career_news')
        .select('*')
        .eq('active', true)
        .gte('published_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
        .order('published_at', { ascending: false })
        .limit(18),
      rpc<Array<{ job_id: string; applied_count: number; liked_count: number }>>(
        'job_engagement_counts',
      ).catch(() => []),
    ]);

    const courses = (enr ?? [])
      .map((r) => (r as unknown as { course: { code: string; title: string; allowed_langs: string[] } | null }).course)
      .filter((c): c is { code: string; title: string; allowed_langs: string[] } => Boolean(c));

    const engagementMap: Record<string, { applied_count: number; liked_count: number }> = {};
    for (const row of engagementRows ?? []) {
      engagementMap[row.job_id] = {
        applied_count: Number(row.applied_count ?? 0),
        liked_count: Number(row.liked_count ?? 0),
      };
    }

    return {
      jobs: (jobs ?? []) as PlacementJob[],
      cv: (cv as StudentCvProfile | null) ?? null,
      apps: (apps ?? []) as JobApplication[],
      certs: (certs ?? []) as IndustryCertification[],
      courses,
      actions: (actions ?? []) as StudentJobAction[],
      news: (news ?? []) as CareerNewsItem[],
      engagementMap,
      loadedAtMs: Date.now(),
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
    for (const a of data?.apps ?? []) map.set(a.job_id, a);
    return map;
  }, [data?.apps]);

  const actionByJobId = useMemo(() => {
    const map = new Map<string, StudentJobAction>();
    for (const ac of data?.actions ?? []) map.set(ac.job_id, ac);
    return map;
  }, [data?.actions]);

  const likedJobIds = useMemo(() => {
    const s = new Set<string>();
    for (const ac of data?.actions ?? []) {
      if (ac.liked) s.add(ac.job_id);
    }
    return s;
  }, [data?.actions]);

  const savedJobIds = useMemo(() => {
    const s = new Set<string>();
    for (const ac of data?.actions ?? []) {
      if (ac.saved) s.add(ac.job_id);
    }
    return s;
  }, [data?.actions]);

  const roleTiles = useMemo(() => {
    const parsed = splitPreferredRoles(data?.cv?.preferred_roles ?? []);
    const roleHints = [...parsed.jobProfiles, ...parsed.domains];
    return computeRoleReadinessTiles(studentSkills, data?.jobs ?? [], roleHints);
  }, [studentSkills, data?.jobs, data?.cv?.preferred_roles]);

  const suggestedFromLikes = useMemo(
    () => suggestJobsFromLikes(data?.jobs ?? [], likedJobIds, studentSkills, 4),
    [data?.jobs, likedJobIds, studentSkills],
  );

  const latestSyncAt = useMemo(() => {
    const times = (data?.jobs ?? []).map((j) => j.synced_at).filter(Boolean).sort().reverse();
    return times[0] ?? null;
  }, [data?.jobs]);

  const countries = useMemo(() => {
    const base = [
      'India',
      'United States',
      'United Kingdom',
      'Germany',
      'Canada',
      'Singapore',
      'United Arab Emirates',
      'Australia',
      'Europe',
      'Worldwide',
      'Global',
    ];
    const set = new Set<string>(base);
    for (const j of data?.jobs ?? []) {
      if (j.country) set.add(j.country);
    }
    const extras = Array.from(set).filter((c) => !base.includes(c)).sort();
    return [...base, ...extras];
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
      if (countryFilter !== 'all' && (j.country || 'Global') !== countryFilter) return false;
      if (fieldFilter !== 'all' && j.field !== fieldFilter) return false;
      if (remoteFilter !== 'all' && j.remote_type !== remoteFilter) return false;
      if (!q) return true;
      return (
        j.title.toLowerCase().includes(q) ||
        j.company.toLowerCase().includes(q) ||
        j.location.toLowerCase().includes(q) ||
        j.required_skills.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [data?.jobs, search, countryFilter, fieldFilter, remoteFilter]);

  const regularJobs = useMemo(() => {
    const list = filteredJobs.filter((j) => !isInternshipJob(j));
    if (expSubFilter === 'fresher') return list.filter(isFresherJob);
    if (expSubFilter === 'experienced') return list.filter((j) => !isFresherJob(j));
    return list;
  }, [filteredJobs, expSubFilter]);

  const internshipJobs = useMemo(() => filteredJobs.filter(isInternshipJob), [filteredJobs]);

  const savedJobsList = useMemo(() => {
    return (data?.jobs ?? []).filter((j) => savedJobIds.has(j.id));
  }, [data?.jobs, savedJobIds]);

  const appliedJobsList = useMemo(() => {
    return (data?.jobs ?? []).filter((j) => appByJobId.has(j.id));
  }, [data?.jobs, appByJobId]);

  const activeList =
    section === 'saved'
      ? savedJobsList
      : section === 'applications'
        ? appliedJobsList
        : exploreTab === 'internships'
          ? internshipJobs
          : regularJobs;

  async function handleToggleAction(jobId: string, kind: 'liked' | 'saved') {
    const cur = actionByJobId.get(jobId);
    const nextLiked = kind === 'liked' ? !(cur?.liked ?? false) : null;
    const nextSaved = kind === 'saved' ? !(cur?.saved ?? false) : null;
    try {
      await rpc('toggle_job_action', {
        p_job_id: jobId,
        p_liked: nextLiked,
        p_saved: nextSaved,
      });
      reload();
    } catch (err) {
      setStatusMsg({ ok: false, text: errorMessage(err) });
    }
  }

  async function handleRefreshFeed() {
    setSyncing(true);
    setStatusMsg(null);
    try {
      const res = await fn<{ ok: boolean; synced?: number; skipped?: boolean }>('sync-jobs', {
        source: 'student_refresh',
        force: true,
      });
      if (res.skipped) {
        setStatusMsg({ ok: true, text: 'Feed is already up to date (synced recently).' });
      } else {
        setStatusMsg({ ok: true, text: `Synced ${res.synced ?? 0} recent jobs, internships, and career news.` });
      }
      reload();
    } catch (err) {
      setStatusMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setSyncing(false);
    }
  }

  async function handleRefreshNewsOnly(topics?: string[]) {
    setSyncing(true);
    try {
      await fn('sync-jobs', {
        mode: 'news',
        topics: topics ?? data?.cv?.news_topics ?? [],
        force: true,
      });
      reload();
    } catch (err) {
      setStatusMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setSyncing(false);
    }
  }

  const autoSyncedMissingRef = useRef(false);
  useEffect(() => {
    if (!data || autoSyncedMissingRef.current) return;
    const hasInternships = data.jobs.some(isInternshipJob);
    if (!hasInternships) {
      autoSyncedMissingRef.current = true;
      void fn('sync-jobs', { source: 'auto_fill_internships', force: true })
        .then(() => reload())
        .catch(() => {});
    }
  }, [data, reload]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void fn('sync-jobs', {
        mode: 'news',
        topics: data?.cv?.news_topics ?? [],
      }).then(() => reload()).catch(() => {});
    }, 10 * 60 * 1000);
    return () => window.clearInterval(id);
  }, [data?.cv?.news_topics, reload]);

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
        text: `Applied to ${job.title} at ${job.company} (${match.scorePct}% skill match).`,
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
    const verifiedCertCount = parseEarnedCerts(data?.cv?.certifications_earned ?? []).filter(
      (c) => c.verified || Boolean(c.url),
    ).length;
    const match = computeSkillMatchRun({
      studentSkills: data?.cv?.skills ?? [],
      jdSkills,
      verifiedLabSkills,
      projectCount: data?.cv?.projects?.length ?? 0,
      verifiedCertCount,
      roleTitle: meterJob.title,
      companyName: meterJob.company,
      field: meterJob.field,
    });
    const certs = recommendCertifications(match.missingSkills, jdSkills, data?.certs ?? [], 4);
    return { job: meterJob, jdSkills, match, certs };
  }, [meterJob, data?.cv?.skills, data?.cv?.projects, data?.cv?.certifications_earned, verifiedLabSkills, data?.certs]);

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

  const sidebarNav = [
    {
      group: 'WORKSPACE',
      items: [
        { id: 'home' as const, label: 'Home' },
        { id: 'explore' as const, label: 'Explore' },
        { id: 'saved' as const, label: 'Saved (MyJobs)', count: savedJobsList.length },
        { id: 'applications' as const, label: 'Applications', count: appliedJobsList.length },
        { id: 'profile' as const, label: 'My Profile' },
      ],
    },
    {
      group: 'PLACEMENT OFFICE',
      items: [
        { id: 'interests' as const, label: 'Job Interests' },
        { id: 'overview' as const, label: 'Placement Overview' },
      ],
    },
  ];

  return (
    <StudentShell activeTab="placements">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <PageHead
          kicker="CAREERSPOT · PROFILE-TO-INDUSTRY PORTAL"
          title="CareerSpot"
          lead="Skill readiness, job exploration, saved roles, applications, resume preview, and placement news."
          actions={
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Link className="btn" to="/student/news">
                News App
              </Link>
              <button
                type="button"
                className="btn"
                onClick={() => setSection('profile')}
              >
                Resume Preview
              </button>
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

        <div className="careerspot-shell-grid">
          {/* Left CareerSpot Sidebar */}
          <aside className="careerspot-sidebar">
            {sidebarNav.map((grp) => (
              <div key={grp.group} className="careerspot-sidebar-group">
                <div
                  className="mono careerspot-sidebar-label"
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    letterSpacing: '0.06em',
                    color: 'var(--muted)',
                    padding: '4px 10px',
                  }}
                >
                  {grp.group}
                </div>
                {grp.items.map((item) => {
                  const active = section === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="careerspot-sidebar-btn"
                      onClick={() => setSection(item.id)}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        width: '100%',
                        textAlign: 'left',
                        padding: '9px 12px',
                        borderRadius: 8,
                        border: 'none',
                        cursor: 'pointer',
                        fontSize: 13.5,
                        fontWeight: active ? 600 : 500,
                        background: active ? 'var(--accent-soft, rgba(37,99,235,0.1))' : 'transparent',
                        color: active ? 'var(--accent, #2563eb)' : 'var(--text)',
                      }}
                    >
                      <span>{item.label}</span>
                      {'count' in item && typeof item.count === 'number' ? (
                        <span className="mono" style={{ fontSize: 11.5, opacity: 0.85 }}>
                          {item.count}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </aside>

          {/* Main Section Content */}
          <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
            {loading && !data ? <Loading /> : null}

            {section === 'home' ? (
              <>
                {!data?.cv ? (
                  <Banner tone="info">
                    Complete your{' '}
                    <Link to="/student/profile" style={{ textDecoration: 'underline', fontWeight: 600 }}>
                      CV Profile
                    </Link>{' '}
                    and{' '}
                    <button
                      type="button"
                      onClick={() => setSection('interests')}
                      style={{ background: 'none', border: 'none', padding: 0, textDecoration: 'underline', fontWeight: 600, color: 'inherit', cursor: 'pointer' }}
                    >
                      Job Interests
                    </button>{' '}
                    to power your 3 role skill meters.
                  </Banner>
                ) : null}

                {/* 3 Role Readiness Skill-Meter Tiles */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                    gap: 12,
                  }}
                >
                  {roleTiles.map((tile) => {
                    const barColor =
                      tile.scorePct >= 75 ? 'var(--teal)' : tile.scorePct >= 45 ? 'var(--assist)' : '#dc2626';
                    return (
                      <Card
                        key={tile.role}
                        title={tile.role}
                        actions={
                          <span style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
                            <Chip tone={tile.scorePct >= 75 ? 'good' : tile.scorePct >= 45 ? 'warn' : 'neutral'}>
                              {tile.scorePct}% Match
                            </Chip>
                          </span>
                        }
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                          <div style={{ height: 6, background: 'var(--border)', borderRadius: 4, overflow: 'hidden' }}>
                            <div style={{ height: '100%', width: `${tile.scorePct}%`, background: barColor }} />
                          </div>
                          <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                            {tile.matchedSkills.length}/{tile.demandingSkills.length} demanding skills · {tile.openCount} {tile.openCount === 1 ? 'open role' : 'open roles'}
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                            {tile.demandingSkills.map((sk) => {
                              const has = tile.matchedSkills.some((m) => m.toLowerCase() === sk.toLowerCase());
                              return (
                                <Chip key={sk} tone={has ? 'good' : 'neutral'}>
                                  {sk}
                                </Chip>
                              );
                            })}
                          </div>
                          <div>
                            <button
                              type="button"
                              className="btn field-sm"
                              onClick={() => {
                                setSection('explore');
                                setExploreTab('jobs');
                                setFieldFilter(tile.field);
                              }}
                            >
                              Explore {tile.field}
                            </button>
                          </div>
                        </div>
                      </Card>
                    );
                  })}
                </div>

                {/* Suggested Based on Likes */}
                <Card
                  title={`Suggested Based on Your Likes (${suggestedFromLikes.length})`}
                  actions={
                    <button type="button" className="btn field-sm" onClick={() => setSection('explore')}>
                      Explore All Jobs
                    </button>
                  }
                >
                  {likedJobIds.size === 0 ? (
                    <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                      Click <strong>Like</strong> on any job or internship in Explore to build personalized suggestions here.
                    </div>
                  ) : suggestedFromLikes.length === 0 ? (
                    <div style={{ fontSize: 13, color: 'var(--muted)' }}>No additional matches found yet.</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {suggestedFromLikes.map((sj) => (
                        <div
                          key={sj.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            paddingBottom: 8,
                            borderBottom: '1px solid var(--border-soft)',
                          }}
                        >
                          <div>
                            <div style={{ fontWeight: 600, fontSize: 13 }}>{sj.title}</div>
                            <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                              {sj.company} · {sj.country || 'Global'}
                            </div>
                          </div>
                          <button type="button" className="btn field-sm" onClick={() => setMeterJob(sj)}>
                            Skill Meter
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </>
            ) : null}

            {section === 'profile' ? (
              <MyProfileResumeSection
                profile={profile}
                cvProfile={data?.cv ?? null}
                courses={data?.courses.map((c) => ({ code: c.code, title: c.title })) ?? []}
                verifiedSkills={verifiedLabSkills}
              />
            ) : null}

            {section === 'interests' ? (
              <JobInterestsSection
                studentId={profile?.id ?? ''}
                institutionId={institution?.id ?? data?.cv?.institution_id ?? profile?.institution_id ?? ''}
                cvProfile={data?.cv ?? null}
                onSaved={reload}
              />
            ) : null}

            {section === 'overview' ? (
              <PlacementOverviewSection
                studentId={profile?.id ?? ''}
                institutionId={institution?.id ?? data?.cv?.institution_id ?? profile?.institution_id ?? ''}
                initialTopics={data?.cv?.news_topics ?? []}
                jobs={data?.jobs ?? []}
                applications={data?.apps ?? []}
                news={data?.news ?? []}
                onSyncNews={(topics) => void handleRefreshNewsOnly(topics)}
                syncing={syncing}
                onTopicsUpdated={reload}
              />
            ) : null}

            {(section === 'explore' || section === 'saved' || section === 'applications') ? (
              <>
                {section === 'explore' ? (
                  <>
                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className={`btn field-sm ${exploreTab === 'jobs' ? 'btn-primary' : ''}`}
                          onClick={() => setExploreTab('jobs')}
                        >
                          Jobs ({regularJobs.length})
                        </button>
                        <button
                          type="button"
                          className={`btn field-sm ${exploreTab === 'internships' ? 'btn-primary' : ''}`}
                          onClick={() => setExploreTab('internships')}
                        >
                          Internships ({internshipJobs.length})
                        </button>
                      </div>
                      <div className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                        {latestSyncAt ? `Last synced: ${formatDateTimeIst(latestSyncAt)}` : 'Hourly sync active'}
                      </div>
                    </div>

                    <Card>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                        <input
                          className="field"
                          style={{ flex: '2 1 200px', minWidth: 160 }}
                          placeholder="Search role, company, or skill…"
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                        />
                        {exploreTab === 'jobs' ? (
                          <select
                            className="field"
                            style={{ flex: '1 1 140px', minWidth: 130 }}
                            value={expSubFilter}
                            onChange={(e) => setExpSubFilter(e.target.value as typeof expSubFilter)}
                          >
                            <option value="all">All experience</option>
                            <option value="fresher">Fresher ({filteredJobs.filter((j) => !isInternshipJob(j) && isFresherJob(j)).length})</option>
                            <option value="experienced">Experienced ({filteredJobs.filter((j) => !isInternshipJob(j) && !isFresherJob(j)).length})</option>
                          </select>
                        ) : null}
                        <select
                          className="field"
                          style={{ flex: '1 1 150px', minWidth: 140 }}
                          value={countryFilter}
                          onChange={(e) => setCountryFilter(e.target.value)}
                        >
                          <option value="all">All countries</option>
                          {countries.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                        <select
                          className="field"
                          style={{ flex: '1 1 150px', minWidth: 0 }}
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
                          style={{ flex: '1 1 120px', minWidth: 0 }}
                          value={remoteFilter}
                          onChange={(e) => setRemoteFilter(e.target.value as typeof remoteFilter)}
                        >
                          <option value="all">All modes</option>
                          <option value="remote">Remote</option>
                          <option value="hybrid">Hybrid</option>
                          <option value="onsite">Onsite</option>
                        </select>
                      </div>
                    </Card>
                  </>
                ) : null}

                {activeList.length === 0 ? (
                  <Empty
                    title={
                      section === 'saved'
                        ? 'No saved jobs yet'
                        : section === 'applications'
                          ? 'No applications submitted yet'
                          : `No matching ${exploreTab === 'internships' ? 'internships' : 'jobs'} yet`
                    }
                    body={
                      section === 'saved'
                        ? 'Click Save on any job in Explore to shortlist it here.'
                        : section === 'applications'
                          ? 'Use Tailor CV & Apply on any job to submit and track your application here.'
                          : 'Adjust filters or click Sync Jobs above to pull the latest openings.'
                    }
                  />
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    {(section === 'explore' ? activeList.slice(0, visibleCount) : activeList).map((job) => {
                      const jdSkills =
                        job.required_skills.length > 0
                          ? job.required_skills
                          : extractSkillsFromText(job.description);
                      const match = computeSkillMatchRun({
                        studentSkills: data?.cv?.skills ?? [],
                        jdSkills,
                        verifiedLabSkills,
                        projectCount: data?.cv?.projects?.length ?? 0,
                        verifiedCertCount: parseEarnedCerts(data?.cv?.certifications_earned ?? []).filter(
                          (c) => c.verified || Boolean(c.url),
                        ).length,
                        roleTitle: job.title,
                        companyName: job.company,
                        field: job.field,
                      });
                      const existingApp = appByJobId.get(job.id);
                      const isLiked = likedJobIds.has(job.id);
                      const isSaved = savedJobIds.has(job.id);
                      const isExpanded = expandedJobId === job.id;
                      const plainDesc = cleanPlainText(job.description);
                      const scoreTone =
                        match.band === 'strong' ? 'good' : match.band === 'moderate' ? 'warn' : 'neutral';

                      const rStatus = job.recruiting_status ?? (job.active ? 'actively_recruiting' : 'expired');
                      const rStatusLabel =
                        rStatus === 'trending'
                          ? 'Trending'
                          : rStatus === 'expired'
                            ? 'Expired'
                            : 'Actively recruiting';
                      const rStatusTone =
                        rStatus === 'trending' ? 'warn' : rStatus === 'expired' ? 'bad' : 'good';

                      const nowMs = data?.loadedAtMs ?? 0;
                      const daysSincePosted = nowMs
                        ? Math.max(0, Math.floor((nowMs - new Date(job.posted_at).getTime()) / (24 * 60 * 60 * 1000)))
                        : 0;
                      const deadlineDaysLeft =
                        job.apply_deadline && nowMs
                          ? Math.ceil((new Date(job.apply_deadline).getTime() - nowMs) / (24 * 60 * 60 * 1000))
                          : null;
                      const timingTag =
                        deadlineDaysLeft !== null
                          ? deadlineDaysLeft < 0
                            ? 'Application closed'
                            : deadlineDaysLeft === 0
                              ? 'Closes today'
                              : `${deadlineDaysLeft} ${deadlineDaysLeft === 1 ? 'day' : 'days'} left`
                          : daysSincePosted === 0
                            ? 'Actively recruiting · posted today'
                            : `Actively recruiting last ${daysSincePosted} ${daysSincePosted === 1 ? 'day' : 'days'}`;

                      const eng = data?.engagementMap?.[job.id];
                      const appliedCount = eng?.applied_count ?? 0;
                      const isVerifiedCompany =
                        job.source === 'company_career' || job.source === 'greenhouse' || job.source === 'lever';

                      const statusCardClass =
                        rStatus === 'trending'
                          ? 'careerspot-job-card--trending'
                          : rStatus === 'expired'
                            ? 'careerspot-job-card--expired'
                            : 'careerspot-job-card--active';

                      return (
                        <div key={job.id} className={`careerspot-job-card ${statusCardClass}`}>
                          <Card
                            title={`${job.title} · ${job.company}`}
                            actions={
                              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                                <Chip tone={rStatusTone}>{rStatusLabel}</Chip>
                                <Chip tone={scoreTone}>{match.scorePct}% Match</Chip>
                                {existingApp && existingApp.status !== 'withdrawn' ? (
                                  <Chip tone="good">{existingApp.status}</Chip>
                                ) : null}
                                {isSaved && !existingApp ? <Chip tone="warn">Saved</Chip> : null}
                              </div>
                            }
                          >
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                              <Chip tone={deadlineDaysLeft !== null && deadlineDaysLeft <= 3 ? 'warn' : 'neutral'}>
                                {timingTag}
                              </Chip>
                              <Chip tone={appliedCount > 0 ? 'good' : 'neutral'}>
                                {appliedCount === 0
                                  ? 'Be the first to apply'
                                  : `${appliedCount} ${appliedCount === 1 ? 'candidate' : 'candidates'} applied already`}
                              </Chip>
                              {isInternshipJob(job) ? (
                                <Chip tone="neutral">Internship</Chip>
                              ) : isFresherJob(job) ? (
                                <Chip tone="good">Fresher friendly</Chip>
                              ) : null}
                              <Chip tone="neutral">{job.remote_type}</Chip>
                              {isVerifiedCompany ? <Chip tone="good">Direct Company Site</Chip> : null}
                              {job.salary_text ? <Chip tone="neutral">{job.salary_text}</Chip> : null}
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 12, color: 'var(--muted)' }}>
                              <span>{job.field}</span>
                              <span>·</span>
                              <strong>{job.country || 'Global'}</strong>
                              {job.location &&
                              job.location.toLowerCase() !== (job.country || '').toLowerCase() ? (
                                <span>({job.location})</span>
                              ) : null}
                              <span>·</span>
                              <span className="mono">{job.remote_type}</span>
                              <span>·</span>
                              <span className="mono">source: {job.source}</span>
                            </div>

                            {jdSkills.length > 0 ? (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                {jdSkills.slice(0, 10).map((sk) => {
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

                            <div style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.6, whiteSpace: isExpanded ? 'pre-wrap' : 'normal' }}>
                              {isExpanded
                                ? plainDesc.replace(/\s*•\s*/g, '\n• ')
                                : plainDesc.length <= 240
                                  ? plainDesc
                                  : `${plainDesc.slice(0, 240)}…`}
                            </div>

                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                              <button
                                type="button"
                                className={`btn field-sm ${isLiked ? 'btn-primary' : ''}`}
                                onClick={() => void handleToggleAction(job.id, 'liked')}
                              >
                                {isLiked ? 'Liked' : 'Like'}
                              </button>
                              <button
                                type="button"
                                className={`btn field-sm ${isSaved ? 'btn-primary' : ''}`}
                                onClick={() => void handleToggleAction(job.id, 'saved')}
                              >
                                {isSaved ? 'Saved in MyJobs' : 'Save to MyJobs'}
                              </button>
                              <button
                                type="button"
                                className="btn field-sm"
                                onClick={() => setMeterJob(job)}
                              >
                                SkillMatch Run
                              </button>
                              {section === 'explore' ? (
                                isSaved ? (
                                  <button
                                    type="button"
                                    className="btn btn-primary field-sm"
                                    onClick={() => setSection('saved')}
                                  >
                                    Apply in MyJobs →
                                  </button>
                                ) : null
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-primary field-sm"
                                  onClick={() => setCvJob(job)}
                                >
                                  {existingApp && existingApp.status !== 'withdrawn'
                                    ? 'Update CV & Re-apply'
                                    : 'Tailor CV & Apply'}
                                </button>
                              )}
                              {plainDesc.length > 240 ? (
                                <button
                                  type="button"
                                  className="btn field-sm"
                                  onClick={() => setExpandedJobId(isExpanded ? null : job.id)}
                                >
                                  {isExpanded ? 'Show less' : 'Full details'}
                                </button>
                              ) : null}
                              {job.apply_url ? (
                                <a
                                  href={job.apply_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="btn field-sm"
                                >
                                  Source link
                                </a>
                              ) : null}
                            </div>

                            <div className="careerspot-hover-run">
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', fontSize: 12 }}>
                                <span className="mono" style={{ fontWeight: 600 }}>
                                  SkillMatch Run: {match.scorePct}% match
                                </span>
                                <span style={{ color: 'var(--muted)' }}>·</span>
                                <Chip
                                  tone={
                                    match.likelihoodLabel === 'High'
                                      ? 'good'
                                      : match.likelihoodLabel === 'Moderate'
                                        ? 'warn'
                                        : 'neutral'
                                  }
                                >
                                  {match.likelihoodLabel} chance ({match.likelihoodPct}%)
                                </Chip>
                              </div>
                            </div>
                          </div>
                        </Card>
                      </div>
                      );
                    })}
                    {section === 'explore' && activeList.length > visibleCount ? (
                      <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 8 }}>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setVisibleCount((c) => c + 20)}
                        >
                          Show more ({activeList.length - visibleCount} remaining)
                        </button>
                      </div>
                    ) : null}
                  </div>
                )}
              </>
            ) : null}
          </div>
        </div>
      </div>

      {/* Dynamic SkillMatch Run Overlay */}
      <Modal
        open={Boolean(meterData)}
        onClose={() => setMeterJob(null)}
        wide
        title={meterData ? `SkillMatch Run · ${meterData.job.title}` : 'SkillMatch Run'}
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
                <circle cx="40" cy="40" r="34" fill="none" stroke="var(--border)" strokeWidth="8" />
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
                <text x="40" y="45" textAnchor="middle" fontSize="16" fontWeight="700" fill="currentColor">
                  {meterData.match.scorePct}%
                </text>
              </svg>
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <span style={{ fontWeight: 700, fontSize: 15 }}>
                    {meterData.job.company} · {meterData.job.country || 'Global'}
                  </span>
                  <Chip
                    tone={
                      meterData.match.likelihoodLabel === 'High'
                        ? 'good'
                        : meterData.match.likelihoodLabel === 'Moderate'
                          ? 'warn'
                          : 'neutral'
                    }
                  >
                    Likelihood: {meterData.match.likelihoodLabel} ({meterData.match.likelihoodPct}%)
                  </Chip>
                </div>
                <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>
                  {meterData.match.matchedSkills.length} of {meterData.jdSkills.length || 0} JD skills matched · {meterData.match.likelihoodSummary}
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
                    <Chip key={s} tone="good">{s}</Chip>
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
                    <Chip key={s} tone="bad">{s}</Chip>
                  ))}
                </div>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
              <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--border-soft)', background: 'var(--surface-alt)' }}>
                <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>Improve Chances Before Apply</div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: 'var(--muted)', display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {meterData.match.beforeApplySuggestions.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ul>
              </div>
              <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--border-soft)', background: 'var(--surface-alt)' }}>
                <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>Improve Chances After Apply</div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: 'var(--muted)', display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {meterData.match.afterApplySuggestions.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ul>
              </div>
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <strong style={{ fontSize: 13 }}>Recommended FLYY4 Industry Certifications</strong>
                <a href="https://flyy4.com" target="_blank" rel="noopener noreferrer" style={{ fontSize: 12, textDecoration: 'underline' }}>
                  flyy4.com
                </a>
              </div>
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
        wide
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
                <span style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
                  <Chip tone="good">{tailoredCv.matchScore}% JD Match</Chip>
                </span>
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
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn" onClick={() => window.print()}>
                  Print / Save PDF
                </button>
                {cvJob.apply_url ? (
                  <a
                    href={cvJob.apply_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn"
                  >
                    Open Source Link ({cvJob.source})
                  </a>
                ) : null}
              </div>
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
