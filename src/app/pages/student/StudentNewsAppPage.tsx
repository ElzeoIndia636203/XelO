import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Banner, Card, Chip, Empty, Loading, PageHead } from '../../../components/ui';
import { formatDateTimeIst } from '../../../lib/format';
import { useSession } from '../../../lib/session';
import { fn, supabase } from '../../../lib/supabase';
import type { CareerNewsItem, StudentCvProfile } from '../../../lib/types';
import { StudentShell } from './StudentShell';

export const NEWS_TOPIC_PRESETS = [
  'programming',
  'ai',
  'webdev',
  'python',
  'javascript',
  'devops',
  'cloud',
  'cybersecurity',
  'datascience',
  'react',
  'career',
  'interview',
] as const;

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const TEN_MIN_MS = 10 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export function StudentNewsAppPage() {
  const { profile, institution } = useSession();
  const uid = profile?.id ?? '';
  const instId = institution?.id ?? profile?.institution_id ?? '';

  const [topics, setTopics] = useState<string[]>(['programming', 'ai', 'webdev', 'devops']);
  const [customTopic, setCustomTopic] = useState('');
  const [news, setNews] = useState<CareerNewsItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [savingTopics, setSavingTopics] = useState(false);
  const [activeFilter, setActiveFilter] = useState<string>('all');
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showInstallGuide, setShowInstallGuide] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  // Swap manifest link to dedicated Newsfeed PWA manifest while on /student/news
  useEffect(() => {
    const manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    const prevHref = manifestLink?.getAttribute('href') ?? '/manifest.webmanifest?v=2';
    if (manifestLink) {
      manifestLink.setAttribute('href', '/news-manifest.webmanifest?v=1');
    }
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      if (manifestLink) {
        manifestLink.setAttribute('href', prevHref);
      }
    };
  }, []);

  const loadFeed = useCallback(
    async (triggerRemoteSync = false, overrideTopics?: string[]) => {
      if (!uid) return;
      if (triggerRemoteSync) setSyncing(true);
      try {
        const [{ data: cv }, { data: rows }] = await Promise.all([
          supabase.from('student_cv_profiles').select('news_topics').eq('student_id', uid).maybeSingle(),
          supabase
            .from('career_news')
            .select('*')
            .eq('active', true)
            .gte('published_at', new Date(Date.now() - ONE_DAY_MS).toISOString())
            .order('published_at', { ascending: false })
            .limit(24),
        ]);

        const savedTopics =
          Array.isArray((cv as Partial<StudentCvProfile> | null)?.news_topics) &&
          (cv as Partial<StudentCvProfile>).news_topics!.length > 0
            ? (cv as Partial<StudentCvProfile>).news_topics!
            : ['programming', 'ai', 'webdev', 'devops'];
        const activeTopics = overrideTopics ?? savedTopics;
        if (!overrideTopics) setTopics(savedTopics);

        const freshRows = (rows ?? []) as CareerNewsItem[];
        setNews(freshRows);
        setLastUpdatedAt(new Date().toISOString());

        const latestSync = freshRows[0]?.synced_at ? new Date(freshRows[0].synced_at).getTime() : 0;
        const isStale = !latestSync || Date.now() - latestSync >= TEN_MIN_MS;
        if (triggerRemoteSync || isStale) {
          await fn('sync-jobs', {
            mode: 'news',
            topics: activeTopics,
            force: triggerRemoteSync,
          });
          const { data: refreshed } = await supabase
            .from('career_news')
            .select('*')
            .eq('active', true)
            .gte('published_at', new Date(Date.now() - ONE_DAY_MS).toISOString())
            .order('published_at', { ascending: false })
            .limit(24);
          setNews((refreshed ?? []) as CareerNewsItem[]);
          setLastUpdatedAt(new Date().toISOString());
        }
      } catch {
        // Keep last loaded news if offline
      } finally {
        setLoading(false);
        setSyncing(false);
      }
    },
    [uid],
  );

  useEffect(() => {
    const initTimer = window.setTimeout(() => {
      void loadFeed(false);
    }, 0);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadFeed(true);
      }
    }, TEN_MIN_MS);
    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(id);
    };
  }, [loadFeed]);

  async function saveTopics(nextTopics: string[]) {
    if (!uid || !instId) return;
    setSavingTopics(true);
    setStatusMsg(null);
    try {
      const { error } = await supabase.from('student_cv_profiles').upsert(
        {
          student_id: uid,
          institution_id: instId,
          news_topics: nextTopics,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'student_id' },
      );
      if (error) throw error;
      setTopics(nextTopics);
      setStatusMsg({ ok: true, text: 'Topics saved. Refreshing 24h newsfeed…' });
      await loadFeed(true, nextTopics);
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to save topics.' });
    } finally {
      setSavingTopics(false);
    }
  }

  function toggleTopic(tag: string) {
    const clean = tag.trim().toLowerCase();
    const next = topics.includes(clean) ? topics.filter((t) => t !== clean) : [...topics, clean];
    if (next.length === 0) return;
    void saveTopics(next);
  }

  function handleAddCustomTopic() {
    const clean = customTopic.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (!clean) return;
    setCustomTopic('');
    if (topics.includes(clean)) return;
    void saveTopics([...topics, clean]);
  }

  async function handleInstallMobileApp() {
    if (installPrompt) {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setStatusMsg({ ok: true, text: 'CareerSpot Newsfeed app installed on your device!' });
      }
      setInstallPrompt(null);
      return;
    }
    setShowInstallGuide((v) => !v);
  }

  const visibleNews = useMemo(() => {
    if (activeFilter === 'all') return news;
    return news.filter((n) => n.topic.toLowerCase() === activeFilter.toLowerCase());
  }, [news, activeFilter]);

  return (
    <StudentShell activeTab="placements">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <PageHead
          kicker="XEIO NEWS · MOBILE NEWSFEED APP"
          title="CareerSpot Newsfeed"
          lead="Dynamic tech & placement news refreshed every 10 minutes with strict 24-hour rolling retention."
          actions={
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Link className="btn field-sm" to="/student/placements">
                Back to CareerSpot
              </Link>
              <button
                type="button"
                className="btn field-sm"
                disabled={syncing}
                onClick={() => void loadFeed(true)}
              >
                {syncing ? 'Refreshing…' : 'Refresh Now'}
              </button>
              <button
                type="button"
                className="btn btn-primary field-sm"
                onClick={() => void handleInstallMobileApp()}
              >
                {installPrompt ? 'Install Mobile App' : 'Download to Mobile'}
              </button>
            </div>
          }
        />

        {statusMsg ? <Banner tone={statusMsg.ok ? 'ok' : 'err'}>{statusMsg.text}</Banner> : null}

        {showInstallGuide ? (
          <Card
            title="Install CareerSpot Newsfeed on Your Phone"
            actions={
              <button type="button" className="btn field-sm" onClick={() => setShowInstallGuide(false)}>
                Close
              </button>
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
              <div>
                <strong>Android (Chrome / Edge):</strong> Tap the browser menu (<strong>⋮</strong>) →{' '}
                <strong>Install app</strong> or <strong>Add to Home screen</strong>. It installs as a standalone{' '}
                <strong>XeIO News</strong> app.
              </div>
              <div>
                <strong>iPhone / iPad (Safari):</strong> Tap the <strong>Share</strong> icon →{' '}
                <strong>Add to Home Screen</strong> → <strong>Add</strong>.
              </div>
              <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                Manifest: /news-manifest.webmanifest · Start URL: /app/student/news
              </div>
            </div>
          </Card>
        ) : null}

        <Card
          title="Your News Topics"
          actions={
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <Chip tone="good">Auto-sync: 10 min</Chip>
              <Chip tone="neutral">Retention: 24h</Chip>
            </div>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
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
                placeholder="Add custom topic (e.g. rust, golang, llm, embedded)"
                value={customTopic}
                onChange={(e) => setCustomTopic(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddCustomTopic();
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-primary"
                disabled={savingTopics || !customTopic.trim()}
                onClick={handleAddCustomTopic}
              >
                + Add Topic
              </button>
            </div>
          </div>
        </Card>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`btn field-sm ${activeFilter === 'all' ? 'btn-primary' : ''}`}
              onClick={() => setActiveFilter('all')}
            >
              All ({news.length})
            </button>
            {topics.map((t) => (
              <button
                key={t}
                type="button"
                className={`btn field-sm ${activeFilter === t ? 'btn-primary' : ''}`}
                onClick={() => setActiveFilter(t)}
              >
                #{t}
              </button>
            ))}
          </div>
          <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
            {lastUpdatedAt ? `Updated ${formatDateTimeIst(lastUpdatedAt)}` : 'Live 24h feed'}
          </div>
        </div>

        {loading ? <Loading /> : null}

        {!loading && visibleNews.length === 0 ? (
          <Empty
            title="No articles in the last 24 hours for this filter"
            body="Click Refresh Now or add more topics above to fetch fresh 24-hour articles."
          />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {visibleNews.map((n) => (
              <Card
                key={n.id}
                title={n.title}
                actions={<Chip tone="neutral">#{n.topic}</Chip>}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.5 }}>{n.summary}</div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                      {n.source} · {formatDateTimeIst(n.published_at)}
                    </span>
                    <a
                      href={n.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-primary field-sm"
                    >
                      Read Article
                    </a>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>
    </StudentShell>
  );
}
