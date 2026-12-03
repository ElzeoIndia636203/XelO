import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertsAndOtpModal, type InAppOtpRow } from './AlertsAndOtpModal';
import { formatTimeIst } from '../lib/format';
import { useSession } from '../lib/session';
import { fetchAll, rpc, supabase } from '../lib/supabase';
import type { NotificationRow } from '../lib/types';

function normalizeAppRoute(link: string): string | null {
  const trimmed = link.trim();
  if (!trimmed.startsWith('/')) return null;
  if (trimmed === '/app') return '/';
  if (trimmed.startsWith('/app/')) return trimmed.slice(4);
  return trimmed;
}

export function NotificationBell({
  variant = 'light',
  align = 'right',
}: {
  variant?: 'dark' | 'light';
  align?: 'left' | 'right';
}) {
  const { profile } = useSession();
  const navigate = useNavigate();
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [pendingOtps, setPendingOtps] = useState<InAppOtpRow[]>([]);
  const [otpMatchCodes, setOtpMatchCodes] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(false);
  const [alertsModalOpen, setAlertsModalOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const profileId = profile?.id;

  const pullNotifications = async (uid: string) =>
    fetchAll<NotificationRow>((from, to) =>
      supabase
        .from('notifications')
        .select('*')
        .eq('user_id', uid)
        .order('created_at', { ascending: false })
        .range(from, to),
    ).catch(() => [] as NotificationRow[]);

  useEffect(() => {
    if (!profileId) return;
    let alive = true;
    void fetchAll<NotificationRow>((from, to) =>
      supabase
        .from('notifications')
        .select('*')
        .eq('user_id', profileId)
        .order('created_at', { ascending: false })
        .range(from, to),
    )
      .then((rows) => {
        if (alive) setNotifications(rows);
      })
      .catch(() => {});

    const pullOtps = () =>
      rpc<InAppOtpRow[]>('list_my_pending_otps', {})
        .then((rows) => {
          if (alive) setPendingOtps(rows ?? []);
        })
        .catch(() => {});

    void pullOtps();

    const channel = supabase
      .channel(`bell-notif-${profileId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${profileId}` },
        (payload) => {
          void pullNotifications(profileId).then((rows) => {
            if (alive) setNotifications(rows);
          });
          if (
            payload.eventType === 'INSERT' &&
            typeof window !== 'undefined' &&
            'Notification' in window &&
            window.Notification.permission === 'granted'
          ) {
            const rec = payload.new as Partial<NotificationRow>;
            if (rec.title) {
              new window.Notification(rec.title, { body: rec.body ?? '' });
            }
          }
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'in_app_otps', filter: `user_id=eq.${profileId}` },
        (payload) => {
          void pullOtps();
          if (
            payload.eventType === 'INSERT' &&
            typeof window !== 'undefined' &&
            'Notification' in window &&
            window.Notification.permission === 'granted'
          ) {
            const rec = payload.new as Partial<InAppOtpRow>;
            if (rec.display_code) {
              new window.Notification(`XeIO OTP: ${rec.display_code}`, {
                body: rec.context_label || 'Open XeIO to approve or enter this code.',
              });
            }
          }
        },
      )
      .subscribe();

    return () => {
      alive = false;
      void supabase.removeChannel(channel);
    };
  }, [profileId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (wrapRef.current && target && !wrapRef.current.contains(target)) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [open]);

  async function markAllRead() {
    if (!profileId) return;
    await supabase
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('user_id', profileId)
      .is('read_at', null);
    const rows = await pullNotifications(profileId);
    setNotifications(rows);
  }

  async function deleteNotification(id: string) {
    if (!profileId) return;
    setNotifications((prev) => prev.filter((row) => row.id !== id));
    await supabase
      .from('notifications')
      .delete()
      .eq('id', id)
      .eq('user_id', profileId);
  }

  async function clearAllNotifications() {
    if (!profileId) return;
    setNotifications([]);
    await supabase
      .from('notifications')
      .delete()
      .eq('user_id', profileId);
  }

  async function openNotification(n: NotificationRow) {
    if (profileId && !n.read_at) {
      await supabase
        .from('notifications')
        .update({ read_at: new Date().toISOString() })
        .eq('id', n.id);
      setNotifications((prev) =>
        prev.map((row) =>
          row.id === n.id ? { ...row, read_at: new Date().toISOString() } : row,
        ),
      );
    }
    setOpen(false);
    const dest = normalizeAppRoute(n.link);
    if (dest) {
      void navigate(dest);
    }
  }

  const unreadCount = notifications.filter((n) => !n.read_at).length + pendingOtps.length;

  return (
    <div ref={wrapRef} className="bell-wrap" style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        className="btn field-sm"
        aria-expanded={open}
        aria-label={`Notifications (${unreadCount} unread)`}
        onClick={() => setOpen((prev) => !prev)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          ...(variant === 'dark'
            ? { background: '#2C2B28', color: '#FFFFFF', borderColor: '#3E3D39' }
            : {}),
        }}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {unreadCount > 0 ? (
          <span
            style={{
              marginLeft: 5,
              padding: '0 5px',
              minWidth: 16,
              height: 16,
              borderRadius: 999,
              background: '#D97706',
              color: '#FFFFFF',
              fontSize: 11,
              fontWeight: 600,
              lineHeight: '16px',
              textAlign: 'center',
            }}
          >
            {unreadCount}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Notifications"
          className="bell-popover"
          style={{
            position: 'absolute',
            ...(align === 'left' ? { left: 0 } : { right: 0 }),
            top: 40,
            width: 360,
            maxHeight: 480,
            overflowY: 'auto',
            background: '#FFFFFF',
            color: '#141413',
            border: '1px solid #D6D3C9',
            borderRadius: 6,
            padding: 12,
            zIndex: 60,
            boxShadow: '0 10px 30px rgba(20, 20, 19, 0.14)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <strong style={{ fontSize: 13, color: '#141413' }}>
              Notifications
              {notifications.length > 0 && (
                <span style={{ fontWeight: 400, color: '#6B6A63', marginLeft: 4 }}>· {notifications.length}</span>
              )}
            </strong>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setAlertsModalOpen(true);
                }}
                style={{
                  minHeight: 28,
                  padding: '0 8px',
                  borderRadius: 4,
                  border: '1px solid #D6D3C9',
                  background: '#FBFAF7',
                  color: '#0E5E52',
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Alerts &amp; OTP
              </button>
              <button
                type="button"
                onClick={() => void markAllRead()}
                disabled={unreadCount === 0}
                style={{
                  minHeight: 28,
                  padding: '0 8px',
                  borderRadius: 4,
                  border: '1px solid #D6D3C9',
                  background: '#FBFAF7',
                  color: unreadCount === 0 ? '#8F8D85' : '#141413',
                  fontSize: 11.5,
                  cursor: unreadCount === 0 ? 'default' : 'pointer',
                }}
              >
                Mark all read
              </button>
              <button
                type="button"
                onClick={() => void clearAllNotifications()}
                disabled={notifications.length === 0}
                style={{
                  minHeight: 28,
                  padding: '0 8px',
                  borderRadius: 4,
                  border: '1px solid #D6D3C9',
                  background: '#FBFAF7',
                  color: notifications.length === 0 ? '#8F8D85' : '#991B1B',
                  fontSize: 11.5,
                  cursor: notifications.length === 0 ? 'default' : 'pointer',
                }}
              >
                Clear all
              </button>
            </div>
          </div>

          {pendingOtps.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, borderRadius: 6, border: '1px solid #0E5E52', background: '#E6F0EC' }}>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#0E5E52' }}>
                XeIO Authenticator Request
              </div>
              {pendingOtps.map((otp) => (
                <div key={otp.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    {otp.display_code ? (
                      <div className="mono" style={{ fontSize: 16, fontWeight: 700, letterSpacing: 2 }}>
                        {otp.display_code}
                      </div>
                    ) : null}
                    <div style={{ fontSize: 11, color: '#55544F' }}>
                      {otp.context_label || otp.purpose} · #{otp.id.slice(0, 8)} · {formatTimeIst(otp.created_at)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {otp.approval_match_code ? (
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={2}
                        aria-label={`Confirmation number for request ${otp.id.slice(0, 8)}`}
                        placeholder="##"
                        className="mono"
                        value={otpMatchCodes[otp.id] ?? ''}
                        onChange={(e) =>
                          setOtpMatchCodes((prev) => ({ ...prev, [otp.id]: e.target.value }))
                        }
                        style={{
                          width: 44,
                          minHeight: 28,
                          padding: '0 6px',
                          borderRadius: 4,
                          border: '1px solid #0E5E52',
                          fontSize: 12,
                          textAlign: 'center',
                        }}
                      />
                    ) : null}
                    <button
                      type="button"
                      disabled={Boolean(otp.approval_match_code) && !(otpMatchCodes[otp.id] ?? '').trim()}
                      onClick={() => {
                        const matchCode = otp.approval_match_code
                          ? (otpMatchCodes[otp.id] ?? '').trim()
                          : null;
                        void rpc('approve_in_app_otp', { p_otp_id: otp.id, p_match_code: matchCode }).then(() =>
                          setPendingOtps((prev) => prev.filter((x) => x.id !== otp.id)),
                        );
                      }}
                    style={{
                      minHeight: 28,
                      padding: '0 10px',
                      borderRadius: 4,
                      border: 0,
                      background: '#0E5E52',
                      color: '#FFFFFF',
                      fontSize: 11.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Approve
                  </button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {notifications.length === 0 ? (
            <div style={{ fontSize: 12, color: '#6B6A63', padding: '8px 0' }}>No notifications yet.</div>
          ) : (
            notifications.map((n) => {
              const hasDest = Boolean(normalizeAppRoute(n.link));
              return (
                <div
                  key={n.id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 6,
                    padding: 8,
                    borderRadius: 5,
                    border: '1px solid #EFEDE6',
                    background: n.read_at ? '#FFFFFF' : '#FFF4EC',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => void openNotification(n)}
                    style={{
                      flex: 1,
                      textAlign: 'left',
                      background: 'transparent',
                      border: 0,
                      padding: 0,
                      color: '#141413',
                      fontSize: 12,
                      cursor: hasDest ? 'pointer' : 'default',
                    }}
                  >
                    <div style={{ fontWeight: 600, color: '#141413' }}>{n.title}</div>
                    {n.body ? <div style={{ marginTop: 2, color: '#3D3C38' }}>{n.body}</div> : null}
                    <div className="mono" style={{ marginTop: 4, fontSize: 10, color: '#6B6A63' }}>
                      {formatTimeIst(n.created_at)}
                    </div>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete notification ${n.title}`}
                    title="Delete notification"
                    onClick={() => void deleteNotification(n.id)}
                    style={{
                      border: 0,
                      background: 'transparent',
                      color: '#6B6A63',
                      fontSize: 14,
                      lineHeight: 1,
                      padding: '2px 4px',
                      cursor: 'pointer',
                    }}
                  >
                    ×
                  </button>
                </div>
              );
            })
          )}
          {notifications.length > 10 && (
            <div style={{ fontSize: 10.5, color: '#8F8D85', textAlign: 'center', paddingTop: 4, flexShrink: 0 }}>
              Showing all {notifications.length} notifications · Scroll to see more
            </div>
          )}
        </div>
      ) : null}

      <AlertsAndOtpModal open={alertsModalOpen} onClose={() => setAlertsModalOpen(false)} />
    </div>
  );
}
