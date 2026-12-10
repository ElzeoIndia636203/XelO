import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Banner, Card, Chip, Empty } from '../../../../components/ui';
import { formatDateTimeIst } from '../../../../lib/format';
import { buildTailoredCvData, parseEarnedCerts } from '../../../../lib/logic/placement';
import { fn, supabase } from '../../../../lib/supabase';
import { NEWS_TOPIC_PRESETS } from '../StudentNewsAppPage';
import type {
  CareerNewsItem,
  JobApplication,
  PlacementJob,
  Profile,
  StudentCvProfile,
} from '../../../../lib/types';

export const DOMAIN_OPTIONS = [
  'Software Engineering',
  'Data & AI',
  'Cloud & DevOps',
  'Cybersecurity',
  'Frontend Engineering',
  'Backend Engineering',
  'QA & Testing',
  'Mobile Development',
] as const;

export const PROFILE_SUGGESTIONS = [
  'Full-Stack Engineer',
  'Backend Developer',
  'Frontend Engineer',
  'Data Analyst',
  'ML Engineer',
  'Cloud & DevOps Engineer',
  'Cybersecurity Analyst',
  'QA Automation Engineer',
  'Mobile App Developer',
  'Software Development Intern',
] as const;

export function splitPreferredRoles(preferredRoles: readonly string[]) {
  const domains: string[] = [];
  const jobProfiles: string[] = [];
  for (const item of preferredRoles) {
    if (item.startsWith('domain:')) {
      const d = item.slice(7).trim();
      if (d && !domains.includes(d)) domains.push(d);
    } else if (item.trim() && !jobProfiles.includes(item.trim())) {
      jobProfiles.push(item.trim());
    }
  }
  return { domains: domains.slice(0, 3), jobProfiles };
}

export function MyProfileResumeSection({
  profile,
  cvProfile,
  courses,
  verifiedSkills,
}: {
  profile: Profile | null;
  cvProfile: StudentCvProfile | null;
  courses: Array<{ code: string; title: string }>;
  verifiedSkills: string[];
}) {
  const { domains, jobProfiles } = splitPreferredRoles(cvProfile?.preferred_roles ?? []);
  const targetRole = jobProfiles[0] || domains[0] || 'Software Engineer';

  const syntheticJob: PlacementJob = {
    id: 'resume-preview',
    external_id: 'resume-preview',
    source: 'manual',
    title: targetRole,
    company: 'CareerSpot Resume',
    location: cvProfile?.location || 'India',
    country: 'India',
    remote_type: 'remote',
    job_type: 'full_time',
    field: domains[0] || 'Software Engineering',
    experience_level: 'entry',
    salary_text: '',
    description: '',
    required_skills: cvProfile?.skills ?? [],
    apply_url: '',
    posted_at: new Date().toISOString(),
    synced_at: new Date().toISOString(),
    active: true,
  };

  const resume = buildTailoredCvData({
    profile,
    cvProfile,
    job: syntheticJob,
    verifiedCourses: courses,
    verifiedSkills,
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Card
        title="My Profile & Resume"
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Link className="btn field-sm" to="/student/profile">
              Edit Profile Details
            </Link>
            <button type="button" className="btn btn-primary field-sm" onClick={() => window.print()}>
              Download / Print Resume
            </button>
          </div>
        }
      >
        {!cvProfile ? (
          <Empty
            title="Resume details not filled yet"
            body="Add your education, skills, projects, certifications, and languages in your Profile to preview and download your resume."
          />
        ) : (
          <div
            style={{
              padding: 20,
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--paper)',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              fontSize: 13,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <div style={{ fontSize: 19, fontWeight: 700 }}>{resume.fullName}</div>
                <div style={{ color: 'var(--muted)', fontSize: 13.5 }}>{resume.headline}</div>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 3 }}>
                  {[resume.email, resume.phone, resume.location].filter(Boolean).join(' · ')}
                </div>
                {(cvProfile.linkedin_url || cvProfile.github_url || cvProfile.portfolio_url) ? (
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 2 }}>
                    {[cvProfile.linkedin_url, cvProfile.github_url, cvProfile.portfolio_url]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                ) : null}
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                {domains.map((d) => (
                  <Chip key={d} tone="neutral">
                    {d}
                  </Chip>
                ))}
              </div>
            </div>

            {resume.summary ? (
              <div>
                <strong>Summary:</strong> {resume.summary}
              </div>
            ) : null}

            <div>
              <strong>Education:</strong> {resume.degreeLine}
              {resume.cgpa ? ` · CGPA ${resume.cgpa}` : ''}
              {resume.educationRecords.filter((e) => e.level === '10th' || e.level === '12th' || e.level === 'diploma').length > 0 ? (
                <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                  {resume.educationRecords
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
              {resume.educationRecords.filter((e) => e.level === 'sem_cgpa').length > 0 ? (
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 4 }}>
                  Semester CGPA:{' '}
                  {resume.educationRecords
                    .filter((e) => e.level === 'sem_cgpa')
                    .map((e) => `S${e.semester}: ${e.cgpa}`)
                    .join(' · ')}
                </div>
              ) : null}
            </div>

            <div>
              <strong>Technical Skills:</strong>{' '}
              {[...resume.highlightedSkills, ...resume.otherSkills].join(', ') || 'No skills added yet'}
            </div>

            {resume.projects.length > 0 ? (
              <div>
                <strong>Projects:</strong>
                <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                  {resume.projects.map((p, i) => (
                    <li key={i}>
                      <strong>{p.title}</strong>
                      {p.tech_stack.length > 0 ? ` (${p.tech_stack.join(', ')})` : ''}: {p.description}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {cvProfile.experience.length > 0 ? (
              <div>
                <strong>Experience &amp; Internships:</strong>
                <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                  {cvProfile.experience.map((ex, i) => (
                    <li key={i}>
                      <strong>{ex.role}</strong> · {ex.company} ({ex.duration}): {ex.highlights}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {resume.certificationsEarned.length > 0 ? (
              <div>
                <strong>Verified Certifications:</strong>
                <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                  {parseEarnedCerts(resume.certificationsEarned).map((c, i) => (
                    <li key={i}>
                      <strong>{c.title}</strong>
                      {c.issuer ? ` · ${c.issuer}` : ''}
                      {c.issued_date ? ` · ${c.issued_date}` : ''}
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

            {resume.languagesKnown.length > 0 ? (
              <div>
                <strong>Languages Known:</strong>{' '}
                {resume.languagesKnown
                  .map(
                    (l) =>
                      `${l.language} (${[l.read ? 'Read' : '', l.write ? 'Write' : '', l.speak ? 'Speak' : ''].filter(Boolean).join('/')})`,
                  )
                  .join(' · ')}
              </div>
            ) : null}

            {cvProfile.achievements.length > 0 ? (
              <div>
                <strong>Achievements:</strong> {cvProfile.achievements.join(' · ')}
              </div>
            ) : null}

            {resume.verifiedCourses.length > 0 ? (
              <div>
                <strong>Verified Lab Coursework:</strong>{' '}
                {resume.verifiedCourses.map((c) => `${c.code} (${c.title})`).join(', ')}
              </div>
            ) : null}
          </div>
        )}
      </Card>
    </div>
  );
}

export function JobInterestsSection({
  studentId,
  institutionId,
  cvProfile,
  onSaved,
}: {
  studentId: string;
  institutionId: string;
  cvProfile: StudentCvProfile | null;
  onSaved: () => void;
}) {
  const initial = splitPreferredRoles(cvProfile?.preferred_roles ?? []);
  const [selectedDomains, setSelectedDomains] = useState<string[]>(initial.domains);
  const [selectedProfiles, setSelectedProfiles] = useState<string[]>(initial.jobProfiles);
  const [customProfile, setCustomProfile] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  function toggleDomain(domain: string) {
    setMsg(null);
    setSelectedDomains((prev) => {
      if (prev.includes(domain)) return prev.filter((d) => d !== domain);
      if (prev.length >= 3) {
        setMsg({ ok: false, text: 'You can select up to 3 domains.' });
        return prev;
      }
      return [...prev, domain];
    });
  }

  function toggleProfile(role: string) {
    setSelectedProfiles((prev) =>
      prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role],
    );
  }

  function addCustomProfile() {
    const clean = customProfile.trim();
    if (!clean) return;
    if (!selectedProfiles.some((p) => p.toLowerCase() === clean.toLowerCase())) {
      setSelectedProfiles((prev) => [...prev, clean]);
    }
    setCustomProfile('');
  }

  async function handleSave() {
    if (!studentId || !institutionId) return;
    setSaving(true);
    setMsg(null);
    const combined = [
      ...selectedProfiles,
      ...selectedDomains.map((d) => `domain:${d}`),
    ];
    try {
      const { error } = await supabase.from('student_cv_profiles').upsert(
        {
          student_id: studentId,
          institution_id: institutionId,
          preferred_roles: combined,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'student_id' },
      );
      if (error) throw error;
      setMsg({ ok: true, text: 'Job interests saved! Your Home readiness tiles and recommendations are updated.' });
      onSaved();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to save job interests.' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {msg ? <Banner tone={msg.ok ? 'ok' : 'err'}>{msg.text}</Banner> : null}

      <Card
        title="Select Up to 3 Domains"
        actions={<Chip tone={selectedDomains.length === 3 ? 'good' : 'neutral'}>{selectedDomains.length}/3 selected</Chip>}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
            Choose up to three primary domains to focus your CareerSpot feed and skill readiness meters.
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {DOMAIN_OPTIONS.map((domain) => {
              const active = selectedDomains.includes(domain);
              return (
                <button
                  key={domain}
                  type="button"
                  className={`btn field-sm ${active ? 'btn-primary' : ''}`}
                  onClick={() => toggleDomain(domain)}
                >
                  {active ? `✓ ${domain}` : domain}
                </button>
              );
            })}
          </div>
        </div>
      </Card>

      <Card title="Interested Job Profiles">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
            Pick target job titles you want to prepare for, or add your own custom profile.
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {PROFILE_SUGGESTIONS.map((role) => {
              const active = selectedProfiles.includes(role);
              return (
                <button
                  key={role}
                  type="button"
                  className={`btn field-sm ${active ? 'btn-primary' : ''}`}
                  onClick={() => toggleProfile(role)}
                >
                  {active ? `✓ ${role}` : role}
                </button>
              );
            })}
            {selectedProfiles
              .filter((p) => !PROFILE_SUGGESTIONS.includes(p as (typeof PROFILE_SUGGESTIONS)[number]))
              .map((custom) => (
                <button
                  key={custom}
                  type="button"
                  className="btn btn-primary field-sm"
                  onClick={() => toggleProfile(custom)}
                >
                  ✓ {custom}
                </button>
              ))}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              className="field"
              style={{ flex: '1 1 220px', minWidth: 0 }}
              placeholder="Add custom job profile (e.g. Site Reliability Engineer)"
              value={customProfile}
              onChange={(e) => setCustomProfile(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addCustomProfile();
                }
              }}
            />
            <button type="button" className="btn" onClick={addCustomProfile}>
              Add Profile
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? 'Saving…' : 'Save Job Interests'}
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
}

export function PlacementOverviewSection({
  studentId,
  institutionId,
  initialTopics,
  jobs,
  applications,
  news,
  onSyncNews,
  syncing,
  onTopicsUpdated,
}: {
  studentId: string;
  institutionId: string;
  initialTopics: string[];
  jobs: PlacementJob[];
  applications: JobApplication[];
  news: CareerNewsItem[];
  onSyncNews: (topics?: string[]) => void;
  syncing: boolean;
  onTopicsUpdated: () => void;
}) {
  const [topics, setTopics] = useState<string[]>(
    initialTopics.length > 0 ? initialTopics : ['programming', 'ai', 'webdev', 'devops'],
  );
  const [customTopic, setCustomTopic] = useState('');
  const [savingTopics, setSavingTopics] = useState(false);
  const [topicMsg, setTopicMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const jobById = new Map(jobs.map((j) => [j.id, j]));
  const placedOrShortlisted = applications.filter(
    (a) => a.status === 'offer' || a.status === 'shortlisted' || a.status === 'interview',
  );

  async function persistTopics(nextTopics: string[]) {
    if (!studentId || !institutionId) return;
    setSavingTopics(true);
    setTopicMsg(null);
    try {
      const { error } = await supabase.from('student_cv_profiles').upsert(
        {
          student_id: studentId,
          institution_id: institutionId,
          news_topics: nextTopics,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'student_id' },
      );
      if (error) throw error;
      setTopics(nextTopics);
      await fn('sync-jobs', { mode: 'news', topics: nextTopics, force: true });
      setTopicMsg({ ok: true, text: 'News topics updated and 24h feed refreshed.' });
      onTopicsUpdated();
    } catch (err) {
      setTopicMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to save topics.' });
    } finally {
      setSavingTopics(false);
    }
  }

  function toggleTopic(tag: string) {
    const clean = tag.trim().toLowerCase();
    const next = topics.includes(clean) ? topics.filter((t) => t !== clean) : [...topics, clean];
    if (next.length === 0) return;
    void persistTopics(next);
  }

  function addCustomTopic() {
    const clean = customTopic.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (!clean) return;
    setCustomTopic('');
    if (topics.includes(clean)) return;
    void persistTopics([...topics, clean]);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
          gap: 10,
        }}
      >
        <Card title="Active Openings">
          <div className="mono" style={{ fontSize: 22, fontWeight: 700 }}>{jobs.length}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Synced across global &amp; India feeds</div>
        </Card>
        <Card title="Your Applications">
          <div className="mono" style={{ fontSize: 22, fontWeight: 700 }}>{applications.length}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Tracked in Applications tab</div>
        </Card>
        <Card title="Shortlists &amp; Offers">
          <div className="mono" style={{ fontSize: 22, fontWeight: 700 }}>{placedOrShortlisted.length}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Portal placement milestones</div>
        </Card>
        <Card title="News Headlines">
          <div className="mono" style={{ fontSize: 22, fontWeight: 700 }}>{news.length}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Industry &amp; hiring updates</div>
        </Card>
      </div>

      <Card title="Portal Placement News Corner">
        {placedOrShortlisted.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
            Campus &amp; portal placement milestones (shortlists, interviews, and offers achieved through CareerSpot) appear here as students progress through applications.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {placedOrShortlisted.map((app) => {
              const job = jobById.get(app.job_id);
              return (
                <div
                  key={app.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                    paddingBottom: 8,
                    borderBottom: '1px solid var(--border-soft)',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                      {job ? `${job.title} at ${job.company}` : 'Portal Placement Update'}
                    </div>
                    <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                      Updated {formatDateTimeIst(app.applied_at)}
                    </div>
                  </div>
                  <Chip tone={app.status === 'offer' ? 'good' : 'warn'}>{app.status}</Chip>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card
        title="Newsfeed Mobile App &amp; Topics"
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Chip tone="good">10-min Auto-Sync</Chip>
            <Chip tone="neutral">24h Retention</Chip>
            <Link className="btn btn-primary field-sm" to="/student/news">
              Download / Open Mobile News App
            </Link>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {topicMsg ? <Banner tone={topicMsg.ok ? 'ok' : 'err'}>{topicMsg.text}</Banner> : null}
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
            Select or add topics to customize your 24-hour rolling newsfeed (refreshes every 10 minutes), or install the standalone mobile Newsfeed App.
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {Array.from(new Set([...NEWS_TOPIC_PRESETS, ...topics])).map((tag) => {
              const active = topics.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  disabled={savingTopics}
                  className={`btn field-sm ${active ? 'btn-primary' : ''}`}
                  onClick={() => toggleTopic(tag)}
                >
                  {active ? `✓ #${tag}` : `#${tag}`}
                </button>
              );
            })}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              className="field"
              style={{ flex: '1 1 200px', minWidth: 0 }}
              placeholder="Add custom topic (e.g. rust, golang, llm)"
              value={customTopic}
              onChange={(e) => setCustomTopic(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addCustomTopic();
                }
              }}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={savingTopics || !customTopic.trim()}
              onClick={addCustomTopic}
            >
              + Add Topic
            </button>
          </div>
        </div>
      </Card>

      <Card
        title="Trending Industry &amp; Career News (Last 24h)"
        actions={
          <button type="button" className="btn field-sm" disabled={syncing} onClick={() => onSyncNews(topics)}>
            {syncing ? 'Syncing…' : 'Refresh News'}
          </button>
        }
      >
        {news.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>Click Refresh News to load trending articles.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {news.map((n) => (
              <div key={n.id} style={{ paddingBottom: 8, borderBottom: '1px solid var(--border-soft)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                  <a
                    href={n.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ fontWeight: 600, fontSize: 13.5, textDecoration: 'underline' }}
                  >
                    {n.title}
                  </a>
                  <Chip tone="neutral">{n.topic}</Chip>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                  {n.source} · {n.summary}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
