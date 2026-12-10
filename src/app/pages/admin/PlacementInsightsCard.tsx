import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Card, Chip } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { formatDateTimeIst } from '../../../lib/format';
import { rpc, supabase } from '../../../lib/supabase';
import type { AdminPlacementInsights } from '../../../lib/types';

export function PlacementInsightsCard({
  onNotify,
}: {
  onNotify: (text: string, ok: boolean) => void;
}) {
  const [insights, setInsights] = useState<AdminPlacementInsights | null>(null);
  const [loading, setLoading] = useState(true);
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [showManualForm, setShowManualForm] = useState(false);

  // Manual job posting state
  const [title, setTitle] = useState('');
  const [company, setCompany] = useState('');
  const [country, setCountry] = useState('India');
  const [location, setLocation] = useState('Pune, India');
  const [remoteType, setRemoteType] = useState<'remote' | 'hybrid' | 'onsite'>('onsite');
  const [jobType, setJobType] = useState('full_time');
  const [field, setField] = useState('Software Engineering');
  const [experienceLevel, setExperienceLevel] = useState('entry');
  const [salaryText, setSalaryText] = useState('');
  const [skillsText, setSkillsText] = useState('');
  const [applyUrl, setApplyUrl] = useState('');
  const [recruitingStatus, setRecruitingStatus] = useState<'actively_recruiting' | 'trending' | 'expired'>('actively_recruiting');
  const [applyDeadline, setApplyDeadline] = useState('');
  const [description, setDescription] = useState('');
  const [posting, setPosting] = useState(false);

  const loadInsights = useCallback(async () => {
    setLoading(true);
    try {
      const data = await rpc<AdminPlacementInsights>('admin_placement_insights');
      setInsights(data);
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    const t = window.setTimeout(() => void loadInsights(), 0);
    return () => window.clearTimeout(t);
  }, [loadInsights]);

  async function handleStatusChange(
    jobId: string,
    nextStatus: 'actively_recruiting' | 'trending' | 'expired',
  ) {
    try {
      const { error } = await supabase
        .from('placement_jobs')
        .update({
          recruiting_status: nextStatus,
          active: nextStatus !== 'expired',
        })
        .eq('id', jobId);
      if (error) throw error;
      onNotify(`Updated job status to ${nextStatus.replace('_', ' ')}.`, true);
      await loadInsights();
    } catch (err) {
      onNotify(errorMessage(err), false);
    }
  }

  async function handlePostManualJob(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || !company.trim()) return;
    setPosting(true);
    try {
      const skills = skillsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const { error } = await supabase.from('placement_jobs').insert({
        external_id: `manual-${Date.now()}`,
        source: 'manual',
        title: title.trim(),
        company: company.trim(),
        country: country.trim() || 'India',
        location: location.trim() || 'India',
        remote_type: remoteType,
        job_type: jobType,
        field,
        experience_level: experienceLevel,
        salary_text: salaryText.trim(),
        required_skills: skills,
        apply_url: applyUrl.trim(),
        recruiting_status: recruitingStatus,
        apply_deadline: applyDeadline ? new Date(`${applyDeadline}T23:59:59+05:30`).toISOString() : null,
        description: description.trim() || `${title.trim()} opening at ${company.trim()}.`,
        posted_at: new Date().toISOString(),
        synced_at: new Date().toISOString(),
        active: recruitingStatus !== 'expired',
      });
      if (error) throw error;
      setTitle('');
      setCompany('');
      setSalaryText('');
      setSkillsText('');
      setApplyUrl('');
      setApplyDeadline('');
      setDescription('');
      setShowManualForm(false);
      onNotify('Manual job / campus drive posted to CareerSpot.', true);
      await loadInsights();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setPosting(false);
    }
  }

  const summary = insights?.summary;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title="Manual Job / Campus Drive Posting"
        actions={
          <button
            type="button"
            className="btn btn-primary field-sm"
            onClick={() => setShowManualForm((v) => !v)}
          >
            {showManualForm ? 'Close Form' : '+ Post Manual Job'}
          </button>
        }
      >
        {showManualForm ? (
          <form onSubmit={(e) => void handlePostManualJob(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 8 }}>
              <input className="field" placeholder="Job Title (e.g. Software Engineer)" value={title} onChange={(e) => setTitle(e.target.value)} required />
              <input className="field" placeholder="Company Name" value={company} onChange={(e) => setCompany(e.target.value)} required />
              <input className="field" placeholder="Country (India)" value={country} onChange={(e) => setCountry(e.target.value)} />
              <input className="field" placeholder="City / Location (e.g. Pune)" value={location} onChange={(e) => setLocation(e.target.value)} />
              <select className="field" value={remoteType} onChange={(e) => setRemoteType(e.target.value as typeof remoteType)}>
                <option value="onsite">Onsite</option>
                <option value="hybrid">Hybrid</option>
                <option value="remote">Remote</option>
              </select>
              <select className="field" value={jobType} onChange={(e) => setJobType(e.target.value)}>
                <option value="full_time">Full-time</option>
                <option value="internship">Internship</option>
              </select>
              <select className="field" value={field} onChange={(e) => setField(e.target.value)}>
                <option value="Software Engineering">Software Engineering</option>
                <option value="Data & AI">Data &amp; AI</option>
                <option value="Cloud & DevOps">Cloud &amp; DevOps</option>
                <option value="Cybersecurity">Cybersecurity</option>
                <option value="Frontend Engineering">Frontend Engineering</option>
                <option value="Backend Engineering">Backend Engineering</option>
                <option value="QA & Testing">QA &amp; Testing</option>
              </select>
              <select className="field" value={experienceLevel} onChange={(e) => setExperienceLevel(e.target.value)}>
                <option value="entry">Fresher / Entry</option>
                <option value="mid">Mid-level</option>
                <option value="senior">Senior</option>
              </select>
              <select className="field" value={recruitingStatus} onChange={(e) => setRecruitingStatus(e.target.value as typeof recruitingStatus)}>
                <option value="actively_recruiting">Actively recruiting</option>
                <option value="trending">Trending</option>
                <option value="expired">Expired</option>
              </select>
              <input className="field" placeholder="CTC / Stipend (e.g. ₹8 LPA)" value={salaryText} onChange={(e) => setSalaryText(e.target.value)} />
              <input className="field" placeholder="Skills (comma-separated: Python, React)" value={skillsText} onChange={(e) => setSkillsText(e.target.value)} />
              <input className="field" type="url" placeholder="Direct Apply URL (optional)" value={applyUrl} onChange={(e) => setApplyUrl(e.target.value)} />
              <input className="field" type="date" aria-label="Last date to apply" title="Last date to apply (optional)" value={applyDeadline} onChange={(e) => setApplyDeadline(e.target.value)} />
            </div>
            <textarea
              className="field"
              rows={3}
              placeholder="Job description, eligibility, and campus drive instructions…"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
            <div>
              <button type="submit" className="btn btn-primary" disabled={posting}>
                {posting ? 'Posting…' : 'Publish Manual Job'}
              </button>
            </div>
          </form>
        ) : (
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
            Manually publish campus drives or direct placement openings (retained for 30 days) with custom recruiting status.
          </div>
        )}
      </Card>

      <Card
        title="Job Insights: Likes, Saves & Applications (Last 30 Days)"
        actions={
          <button type="button" className="btn field-sm" disabled={loading} onClick={() => void loadInsights()}>
            {loading ? 'Loading…' : 'Refresh Insights'}
          </button>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {summary ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
              <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border-soft)', background: 'var(--surface-alt)' }}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>Active Jobs (30d)</div>
                <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{summary.total_active_jobs}</div>
              </div>
              <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border-soft)', background: 'var(--surface-alt)' }}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>India Jobs</div>
                <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{summary.india_jobs}</div>
              </div>
              <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border-soft)', background: 'var(--surface-alt)' }}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>Trending</div>
                <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{summary.trending_jobs}</div>
              </div>
              <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border-soft)', background: 'var(--surface-alt)' }}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>Total Likes</div>
                <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{summary.total_likes}</div>
              </div>
              <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border-soft)', background: 'var(--surface-alt)' }}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>Total Saves</div>
                <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{summary.total_saves}</div>
              </div>
              <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border-soft)', background: 'var(--surface-alt)' }}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>Applications</div>
                <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{summary.total_applications}</div>
              </div>
            </div>
          ) : null}

          {!insights || insights.jobs.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--muted)' }}>No job insights available yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {insights.jobs.map((j) => {
                const isExpanded = expandedJobId === j.job_id;
                return (
                  <div
                    key={j.job_id}
                    style={{
                      padding: 12,
                      borderRadius: 8,
                      border: '1px solid var(--border-soft)',
                      background: 'var(--surface-alt)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                          {j.title} · {j.company}
                        </div>
                        <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                          {j.country} · source: {j.source} · Likes {j.likes_count} · Saves {j.saves_count} · Applied {j.applications_count}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <select
                          className="field field-sm"
                          aria-label={`Recruiting status for ${j.title}`}
                          value={j.recruiting_status}
                          onChange={(e) =>
                            void handleStatusChange(
                              j.job_id,
                              e.target.value as 'actively_recruiting' | 'trending' | 'expired',
                            )
                          }
                        >
                          <option value="actively_recruiting">Actively recruiting</option>
                          <option value="trending">Trending</option>
                          <option value="expired">Expired</option>
                        </select>
                        <button
                          type="button"
                          className="btn field-sm"
                          onClick={() => setExpandedJobId(isExpanded ? null : j.job_id)}
                        >
                          {isExpanded ? 'Hide Students' : `Inspect (${j.likes_count + j.applications_count})`}
                        </button>
                      </div>
                    </div>

                    {isExpanded ? (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10, paddingTop: 6, borderTop: '1px solid var(--border-soft)' }}>
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 4 }}>
                            Applied Students ({j.applied_by.length})
                          </div>
                          {j.applied_by.length === 0 ? (
                            <div style={{ fontSize: 12, color: 'var(--muted)' }}>No applications yet.</div>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              {j.applied_by.map((a, idx) => (
                                <div key={idx} style={{ fontSize: 12, display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                                  <span>
                                    <strong>{a.name}</strong> ({a.email}) · {a.match_score}%
                                  </span>
                                  <Chip tone="good">{a.status}</Chip>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 4 }}>
                            Liked By ({j.liked_by.length})
                          </div>
                          {j.liked_by.length === 0 ? (
                            <div style={{ fontSize: 12, color: 'var(--muted)' }}>No likes yet.</div>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              {j.liked_by.map((l, idx) => (
                                <div key={idx} style={{ fontSize: 12 }}>
                                  <strong>{l.name}</strong> ({l.email}) ·{' '}
                                  <span className="mono" style={{ color: 'var(--muted)' }}>
                                    {formatDateTimeIst(l.updated_at)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
