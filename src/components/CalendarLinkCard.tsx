import { useState } from 'react';
import { Card } from './ui';
import { errorMessage } from '../lib/errors';
import { safeGetItem, safeSetItem } from '../lib/safeStorage';
import { useSession } from '../lib/session';
import { rpc } from '../lib/supabase';

const SYNC_EMAIL_KEY = 'xeio_calendar_sync_email';

function buildCalendarFeedUrl(token: string): string {
  const baseUrl = import.meta.env.VITE_SUPABASE_URL || 'http://127.0.0.1:54321';
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return `${cleanBase}/functions/v1/calendar?t=${encodeURIComponent(token)}`;
}

function toWebcalUrl(feedUrl: string): string {
  return feedUrl.replace(/^https?:\/\//i, 'webcal://');
}

function buildGoogleCalendarUrl(feedUrl: string, email: string): string {
  const cid = encodeURIComponent(toWebcalUrl(feedUrl));
  const auth = email ? `&authuser=${encodeURIComponent(email)}` : '';
  return `https://calendar.google.com/calendar/r?cid=${cid}${auth}`;
}

function buildOutlookCalendarUrl(feedUrl: string, email: string): string {
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  const isPersonal = ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'].includes(domain);
  const host = isPersonal ? 'outlook.live.com' : 'outlook.office.com';
  return `https://${host}/calendar/0/addfromweb?url=${encodeURIComponent(feedUrl)}&name=${encodeURIComponent('XeIO Lab Schedule')}`;
}

export function CalendarLinkCard() {
  const { profile, reloadSession } = useSession();
  const [overrideToken, setOverrideToken] = useState<string | null>(null);
  const [email, setEmail] = useState<string>(() => safeGetItem(SYNC_EMAIL_KEY) || profile?.email || '');
  const [syncedEmail, setSyncedEmail] = useState<string>(() => safeGetItem(SYNC_EMAIL_KEY) || '');
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const token = overrideToken ?? profile?.calendar_token ?? '';
  const feedUrl = token ? buildCalendarFeedUrl(token) : '';
  const effectiveEmail = (email || profile?.email || '').trim();

  function handleSync() {
    if (!feedUrl) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(effectiveEmail)) {
      setStatus({ text: 'Enter a valid email address to link your calendar.', ok: false });
      return;
    }
    safeSetItem(SYNC_EMAIL_KEY, effectiveEmail);
    setSyncedEmail(effectiveEmail);
    const domain = effectiveEmail.split('@')[1]?.toLowerCase() ?? '';
    const isOutlook = ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'].includes(domain);
    const targetUrl = isOutlook
      ? buildOutlookCalendarUrl(feedUrl, effectiveEmail)
      : buildGoogleCalendarUrl(feedUrl, effectiveEmail);
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
    setStatus({
      text: `Opened ${isOutlook ? 'Outlook' : 'Google Calendar'} for ${effectiveEmail}. Confirm "Add" to sync your labs & meetings.`,
      ok: true,
    });
  }

  async function handleCopy() {
    if (!feedUrl) return;
    try {
      await navigator.clipboard?.writeText(feedUrl);
      setStatus({ text: 'Calendar link copied to clipboard.', ok: true });
    } catch {
      setStatus({ text: 'Could not copy automatically. Use the Google/Outlook sync buttons.', ok: false });
    }
  }

  async function handleReset() {
    setBusy(true);
    setStatus(null);
    try {
      const next = await rpc<string>('rotate_calendar_token');
      setOverrideToken(next);
      await reloadSession();
      setStatus({ text: 'Generated a fresh calendar link. Previous link is now revoked.', ok: true });
    } catch (err) {
      setStatus({ text: errorMessage(err), ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="Personal calendar feed"
      actions={<span style={{ fontSize: 12, color: 'var(--muted)' }}>ICS · IST</span>}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
          Enter your email to link your XeIO labs and meetings directly to your Google, Outlook, or device calendar.
        </div>
        <input type="hidden" aria-label="Personal calendar feed URL" value={feedUrl} readOnly />
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            handleSync();
          }}
          style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}
        >
          <input
            type="email"
            aria-label="Calendar email"
            className="field field-sm"
            placeholder="you@sanjivani.edu.in"
            value={effectiveEmail}
            onChange={(ev) => setEmail(ev.target.value)}
            style={{ flex: '1 1 220px', minWidth: 0 }}
          />
          <button
            type="submit"
            className="btn btn-primary field-sm"
            disabled={!feedUrl}
          >
            Sync to calendar
          </button>
        </form>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          {feedUrl ? (
            <>
              <a
                className="btn field-sm"
                href={buildGoogleCalendarUrl(feedUrl, effectiveEmail)}
                target="_blank"
                rel="noopener noreferrer"
              >
                Google Calendar
              </a>
              <a
                className="btn field-sm"
                href={buildOutlookCalendarUrl(feedUrl, effectiveEmail)}
                target="_blank"
                rel="noopener noreferrer"
              >
                Outlook
              </a>
              <a
                className="btn field-sm"
                href={toWebcalUrl(feedUrl)}
              >
                Device Calendar
              </a>
            </>
          ) : null}
          <button
            type="button"
            className="btn field-sm"
            disabled={!feedUrl}
            onClick={() => void handleCopy()}
          >
            Copy link
          </button>
          <button
            type="button"
            className="btn field-sm"
            disabled={busy}
            onClick={() => void handleReset()}
          >
            {busy ? 'Resetting…' : 'Reset link'}
          </button>
        </div>
        {syncedEmail ? (
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>
            Linked email: <strong style={{ color: 'var(--ink)' }}>{syncedEmail}</strong>
          </div>
        ) : null}
        {status ? (
          <div role="status" style={{ fontSize: 12, color: status.ok ? 'var(--teal)' : 'var(--danger)' }}>
            {status.text}
          </div>
        ) : null}
      </div>
    </Card>
  );
}
