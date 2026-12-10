import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Card, Chip } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { formatDateTimeIst } from '../../../lib/format';
import { fn, supabase } from '../../../lib/supabase';
import type { CompanyCareerSource } from '../../../lib/types';

function detectProviderAndSlug(rawUrl: string): {
  provider: CompanyCareerSource['provider'];
  slug: string;
} {
  const u = rawUrl.trim();
  const gh = u.match(/greenhouse\.io\/(?:v1\/boards\/)?([a-zA-Z0-9_-]+)/i);
  if (gh?.[1]) return { provider: 'greenhouse', slug: gh[1] };

  const lv = u.match(/jobs\.lever\.co\/([a-zA-Z0-9_-]+)/i);
  if (lv?.[1]) return { provider: 'lever', slug: lv[1] };

  const ash = u.match(/jobs\.ashbyhq\.com\/([a-zA-Z0-9_-]+)/i);
  if (ash?.[1]) return { provider: 'ashby', slug: ash[1] };

  return { provider: 'generic', slug: '' };
}

export function CompanyCareersCard({
  onNotify,
}: {
  onNotify: (text: string, ok: boolean) => void;
}) {
  const [sources, setSources] = useState<CompanyCareerSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [companyName, setCompanyName] = useState('');
  const [careersUrl, setCareersUrl] = useState('');
  const [country, setCountry] = useState('India');
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const loadSources = useCallback(async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('company_career_sources')
        .select('*')
        .order('created_at', { ascending: false });
      if (error) throw error;
      setSources((data ?? []) as CompanyCareerSource[]);
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    const t = window.setTimeout(() => void loadSources(), 0);
    return () => window.clearTimeout(t);
  }, [loadSources]);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    const name = companyName.trim();
    const url = careersUrl.trim();
    if (!name || !url) return;
    setSaving(true);
    try {
      const { provider, slug } = detectProviderAndSlug(url);
      const { error } = await supabase.from('company_career_sources').upsert(
        {
          company_name: name,
          careers_url: url,
          provider,
          board_slug: slug,
          country: country.trim() || 'India',
          active: true,
        },
        { onConflict: 'careers_url' },
      );
      if (error) throw error;
      setCompanyName('');
      setCareersUrl('');
      onNotify(`Added ${name} careers page (${provider}). Syncing open roles…`, true);
      await fn('sync-jobs', { source: 'admin_company_added' });
      await loadSources();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(row: CompanyCareerSource) {
    try {
      const { error } = await supabase
        .from('company_career_sources')
        .update({ active: !row.active })
        .eq('id', row.id);
      if (error) throw error;
      onNotify(`${row.company_name} ${row.active ? 'paused' : 'activated'}.`, true);
      await loadSources();
    } catch (err) {
      onNotify(errorMessage(err), false);
    }
  }

  async function handleDelete(row: CompanyCareerSource) {
    try {
      const { error } = await supabase
        .from('company_career_sources')
        .delete()
        .eq('id', row.id);
      if (error) throw error;
      onNotify(`Removed ${row.company_name} careers page.`, true);
      await loadSources();
    } catch (err) {
      onNotify(errorMessage(err), false);
    }
  }

  async function handleSyncAll() {
    setSyncing(true);
    try {
      const res = await fn<{ ok: boolean; synced?: number }>('sync-jobs', {
        source: 'admin_company_sync',
      });
      onNotify(`Synced ${res.synced ?? 0} total jobs including company career pages.`, true);
      await loadSources();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setSyncing(false);
    }
  }

  return (
    <Card
      title="Company Career Pages (Auto-Fetch)"
      actions={
        <button
          type="button"
          className="btn field-sm"
          disabled={syncing}
          onClick={() => void handleSyncAll()}
        >
          {syncing ? 'Syncing…' : 'Sync Company Pages Now'}
        </button>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ fontSize: 13, color: 'var(--muted)' }}>
          Add any company&apos;s careers page URL (Greenhouse, Lever, Ashby, or direct careers page). Future jobs posted on their site are automatically fetched and link students directly to the job profile to apply.
        </div>

        <form onSubmit={(e) => void handleAdd(e)} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <input
            className="field"
            style={{ flex: '1 1 160px', minWidth: 0 }}
            placeholder="Company name (e.g. Zomato)"
            value={companyName}
            onChange={(e) => setCompanyName(e.target.value)}
            required
          />
          <input
            className="field"
            style={{ flex: '2 1 260px', minWidth: 0 }}
            type="url"
            placeholder="Careers URL (e.g. https://boards.greenhouse.io/razorpay)"
            value={careersUrl}
            onChange={(e) => setCareersUrl(e.target.value)}
            required
          />
          <input
            className="field"
            style={{ flex: '1 1 120px', minWidth: 0 }}
            placeholder="Country (India)"
            value={country}
            onChange={(e) => setCountry(e.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Adding & Syncing…' : 'Add Career Page'}
          </button>
        </form>

        {loading && sources.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>Loading company career pages…</div>
        ) : sources.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
            No custom company career pages added yet. Add one above to start auto-fetching.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {sources.map((s) => (
              <div
                key={s.id}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px solid var(--border-soft)',
                  background: 'var(--surface-alt)',
                }}
              >
                <div style={{ minWidth: 200, flex: 1 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong>{s.company_name}</strong>
                    <Chip tone="neutral">{s.provider}</Chip>
                    <Chip tone="neutral">{s.country}</Chip>
                    <Chip tone={s.active ? 'good' : 'warn'}>{s.active ? 'Active' : 'Paused'}</Chip>
                    <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                      {s.last_job_count} jobs
                    </span>
                  </div>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 3 }}>
                    <a href={s.careers_url} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>
                      {s.careers_url}
                    </a>
                    {s.last_synced_at ? ` · Last synced ${formatDateTimeIst(s.last_synced_at)}` : ''}
                  </div>
                  {s.last_error ? (
                    <div style={{ fontSize: 11.5, color: '#dc2626', marginTop: 2 }}>Error: {s.last_error}</div>
                  ) : null}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="btn field-sm" onClick={() => void handleToggle(s)}>
                    {s.active ? 'Pause' : 'Resume'}
                  </button>
                  <button type="button" className="btn field-sm" onClick={() => void handleDelete(s)}>
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}
