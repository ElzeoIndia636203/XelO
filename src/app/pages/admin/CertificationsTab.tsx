import { useState, type FormEvent } from 'react';
import { Card, Chip } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { fn, rpc, supabase } from '../../../lib/supabase';
import type { IndustryCertification } from '../../../lib/types';
import { CompanyCareersCard } from './CompanyCareersCard';
import { PlacementInsightsCard } from './PlacementInsightsCard';

export function CertificationsTab({
  onNotify,
}: {
  onNotify: (text: string, ok: boolean) => void;
}) {
  const [certs, setCerts] = useState<IndustryCertification[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [crawling, setCrawling] = useState(false);
  const [crawlUrl, setCrawlUrl] = useState('https://flyy4.com');
  const [provider, setProvider] = useState('');
  const [title, setTitle] = useState('');
  const [track, setTrack] = useState('Cloud & DevOps');
  const [level, setLevel] = useState<'foundational' | 'associate' | 'professional'>('associate');
  const [skillsText, setSkillsText] = useState('');
  const [flyy4Url, setFlyy4Url] = useState('https://flyy4.com');
  const [durationHint, setDurationHint] = useState('6 weeks');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  async function loadCerts() {
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('industry_certifications')
        .select('*')
        .order('provider')
        .order('title');
      if (error) throw error;
      setCerts((data ?? []) as IndustryCertification[]);
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setLoading(false);
    }
  }

  if (certs === null && !loading) {
    void loadCerts();
  }

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const skills = skillsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await rpc('upsert_industry_certification', {
        p_id: null,
        p_provider: provider.trim(),
        p_title: title.trim(),
        p_track: track.trim(),
        p_level: level,
        p_skills: skills,
        p_flyy4_url: flyy4Url.trim() || 'https://flyy4.com',
        p_duration_hint: durationHint.trim(),
        p_description: description.trim(),
        p_active: true,
      });
      setProvider('');
      setTitle('');
      setSkillsText('');
      setDescription('');
      onNotify('Industry certification saved.', true);
      await loadCerts();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(c: IndustryCertification) {
    try {
      await rpc('upsert_industry_certification', {
        p_id: c.id,
        p_provider: c.provider,
        p_title: c.title,
        p_track: c.track,
        p_level: c.level,
        p_skills: c.skills,
        p_flyy4_url: c.flyy4_url,
        p_duration_hint: c.duration_hint,
        p_description: c.description,
        p_active: !c.active,
      });
      onNotify(`${c.title} ${c.active ? 'disabled' : 'enabled'}.`, true);
      await loadCerts();
    } catch (err) {
      onNotify(errorMessage(err), false);
    }
  }

  async function handleSyncJobs() {
    setSyncing(true);
    try {
      const res = await fn<{ ok: boolean; synced?: number }>('sync-jobs', {
        source: 'admin_manual',
      });
      onNotify(`Synced ${res.synced ?? 0} jobs from public sources.`, true);
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setSyncing(false);
    }
  }

  async function handleCrawlFlyy4() {
    setCrawling(true);
    try {
      const res = await fn<{ ok: boolean; synced?: number; pages_checked?: number; url?: string }>(
        'sync-flyy4-certs',
        { url: crawlUrl.trim() || 'https://flyy4.com', source: 'admin_manual' },
      );
      onNotify(
        `Crawled ${res.pages_checked ?? 0} page(s) from ${res.url ?? crawlUrl}; ${res.synced ?? 0} certification(s) synced.`,
        true,
      );
      await loadCerts();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setCrawling(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title="Placement Job Feed Sync"
        actions={
          <button
            type="button"
            className="btn btn-primary field-sm"
            disabled={syncing}
            onClick={() => void handleSyncJobs()}
          >
            {syncing ? 'Syncing…' : 'Sync public jobs now'}
          </button>
        }
      >
        <div style={{ fontSize: 13, color: 'var(--muted)' }}>
          Automated hourly sync pulls from Remotive, Arbeitnow, The Muse, Greenhouse, Lever, Jobicy, Himalayas, configured Company Career Pages, and optional Adzuna/Jooble/JSearch feeds.
        </div>
      </Card>

      <CompanyCareersCard onNotify={onNotify} />

      <PlacementInsightsCard onNotify={onNotify} />

      <Card
        title="FLYY4 Certifications Crawler (24h Auto + Manual Sync)"
        actions={
          <button
            type="button"
            className="btn btn-primary field-sm"
            disabled={crawling}
            onClick={() => void handleCrawlFlyy4()}
          >
            {crawling ? 'Crawling…' : 'Sync FLYY4 Certifications'}
          </button>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              className="field"
              style={{ flex: 1, minWidth: 240 }}
              placeholder="https://flyy4.com"
              value={crawlUrl}
              onChange={(e) => setCrawlUrl(e.target.value)}
            />
            <a
              href={crawlUrl.trim() || 'https://flyy4.com'}
              target="_blank"
              rel="noopener noreferrer"
              className="btn field-sm"
            >
              Open URL
            </a>
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>
            Auto-crawls every 24 hours (00:00 UTC) or on demand above.
          </div>
        </div>
      </Card>

      <Card title="Add FLYY4 Industry Certification">
        <form onSubmit={(e) => void handleAdd(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="grid-2" style={{ gap: 10 }}>
            <input
              className="field"
              placeholder="Provider (e.g. AWS, Cisco, Oracle)"
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              required
            />
            <input
              className="field"
              placeholder="Certification title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
            <input
              className="field"
              placeholder="Track (e.g. Cloud & DevOps)"
              value={track}
              onChange={(e) => setTrack(e.target.value)}
            />
            <select
              className="field"
              value={level}
              onChange={(e) => setLevel(e.target.value as typeof level)}
            >
              <option value="foundational">Foundational</option>
              <option value="associate">Associate</option>
              <option value="professional">Professional</option>
            </select>
            <input
              className="field"
              placeholder="Skills covered (comma-separated: aws, docker, python)"
              value={skillsText}
              onChange={(e) => setSkillsText(e.target.value)}
            />
            <input
              className="field"
              placeholder="FLYY4 URL (https://flyy4.com/...)"
              value={flyy4Url}
              onChange={(e) => setFlyy4Url(e.target.value)}
            />
            <input
              className="field"
              placeholder="Duration (e.g. 6–8 weeks)"
              value={durationHint}
              onChange={(e) => setDurationHint(e.target.value)}
            />
            <input
              className="field"
              placeholder="Short description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : 'Add Certification'}
            </button>
          </div>
        </form>
      </Card>

      <Card title={`FLYY4 Certifications (${certs?.length ?? 0})`}>
        {loading && !certs ? (
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>Loading…</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {(certs ?? []).map((c) => (
              <div
                key={c.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 0',
                  borderBottom: '1px solid var(--border-soft)',
                }}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>
                    {c.provider} · {c.title}
                  </div>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    {c.track} · {c.level} · {c.skills.join(', ')} ·{' '}
                    <a
                      href={c.flyy4_url || 'https://flyy4.com'}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ textDecoration: 'underline' }}
                    >
                      {c.flyy4_url || 'https://flyy4.com'}
                    </a>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <Chip tone={c.active ? 'good' : 'neutral'}>{c.active ? 'active' : 'hidden'}</Chip>
                  <button
                    type="button"
                    className="btn field-sm"
                    onClick={() => void handleToggleActive(c)}
                  >
                    {c.active ? 'Hide' : 'Enable'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
