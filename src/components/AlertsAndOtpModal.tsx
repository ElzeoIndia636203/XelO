import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Banner, Chip, Modal } from './ui';
import { errorMessage } from '../lib/errors';
import { formatDateTimeIst } from '../lib/format';
import { useSession } from '../lib/session';
import { fn, rpc, supabase } from '../lib/supabase';

export interface InAppOtpRow {
  id: string;
  user_id: string;
  purpose: string;
  context_label: string;
  display_code: string;
  approval_match_code?: string | null;
  status: 'pending' | 'approved' | 'expired' | 'locked';
  attempts: number;
  expires_at: string;
  created_at: string;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    output[i] = rawData.charCodeAt(i);
  }
  return output;
}

export function AlertsAndOtpModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { profile, reloadSession } = useSession();
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [whatsappOptIn, setWhatsappOptIn] = useState(Boolean(profile?.whatsapp_opt_in));
  const [pendingOtps, setPendingOtps] = useState<InAppOtpRow[]>([]);
  const [matchInputs, setMatchInputs] = useState<Record<string, string>>({});
  const [pushStatus, setPushStatus] = useState<'default' | 'granted' | 'denied' | 'unsupported'>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return window.Notification.permission;
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  const loadPendingOtps = useCallback(async () => {
    if (!profile?.id) return;
    try {
      const rows = await rpc<InAppOtpRow[]>('list_my_pending_otps', {});
      setPendingOtps(rows ?? []);
    } catch {
      setPendingOtps([]);
    }
  }, [profile?.id]);

  useEffect(() => {
    if (!open || !profile?.id) return;
    let alive = true;
    void rpc<{ phone: string | null; whatsapp_opt_in: boolean }>('get_my_contact_preferences', {})
      .then((prefs) => {
        if (!alive || !prefs) return;
        setPhone(prefs.phone ?? '');
        setWhatsappOptIn(Boolean(prefs.whatsapp_opt_in));
      })
      .catch(() => {});
    void rpc<InAppOtpRow[]>('list_my_pending_otps', {})
      .then((rows) => {
        if (alive) setPendingOtps(rows ?? []);
      })
      .catch(() => {
        if (alive) setPendingOtps([]);
      });
    return () => {
      alive = false;
    };
  }, [open, profile?.id]);

  async function saveContactPrefs(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await rpc('update_my_contact_preferences', {
        p_phone: phone.trim() || null,
        p_whatsapp_opt_in: whatsappOptIn,
      });
      await reloadSession();
      setMsg({ text: 'WhatsApp alert preferences saved.', ok: true });
    } catch (err) {
      setMsg({ text: errorMessage(err), ok: false });
    } finally {
      setBusy(false);
    }
  }

  async function enablePushNotifications() {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setPushStatus('unsupported');
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const perm = await window.Notification.requestPermission();
      setPushStatus(perm);
      if (perm !== 'granted') {
        setMsg({ text: 'Browser notification permission was not granted.', ok: false });
        return;
      }

      if ('serviceWorker' in navigator && 'PushManager' in window && profile?.id) {
        const reg = await navigator.serviceWorker.register('/sw.js');
        const vapidRes = await fn<{ publicKey: string | null }>('send-push', {
          action: 'vapid_public_key',
        }).catch(() => ({ publicKey: null }));

        if (vapidRes.publicKey) {
          const keyBytes = urlBase64ToUint8Array(vapidRes.publicKey);
          const sub =
            (await reg.pushManager.getSubscription()) ??
            (await reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: keyBytes.buffer as ArrayBuffer,
            }));
          const jsonSub = sub.toJSON();
          const p256dh = jsonSub.keys?.p256dh ?? '';
          const auth = jsonSub.keys?.auth ?? '';
          if (jsonSub.endpoint && p256dh && auth) {
            await supabase.from('push_subscriptions').upsert(
              {
                user_id: profile.id,
                endpoint: jsonSub.endpoint,
                p256dh,
                auth,
                user_agent: navigator.userAgent.slice(0, 200),
              },
              { onConflict: 'endpoint' },
            );
          }
        }
      }

      setMsg({ text: 'XeIO push notifications enabled on this device.', ok: true });
    } catch (err) {
      setMsg({ text: errorMessage(err), ok: false });
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveOtp(otp: InAppOtpRow) {
    setBusy(true);
    setMsg(null);
    try {
      const matchCode = otp.approval_match_code ? (matchInputs[otp.id] ?? '').trim() : null;
      await rpc('approve_in_app_otp', { p_otp_id: otp.id, p_match_code: matchCode });
      await loadPendingOtps();
      setMsg({ text: 'Sign-in approved.', ok: true });
    } catch (err) {
      setMsg({ text: errorMessage(err), ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title="Alerts & XeIO Authenticator" onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {msg ? <Banner tone={msg.ok ? 'ok' : 'err'}>{msg.text}</Banner> : null}

        {/* 1. Built-in XeIO Authenticator (Incoming requests from other devices) */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12, border: '1px solid var(--border)', borderRadius: 6 }}>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ink)' }}>XeIO Built-in Authenticator</div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              When you sign in on another PC using <strong>XeIO App OTP</strong>, your 6-digit code and 1-tap Approve prompt appear here and in the Bell.
            </div>
          </div>

          {pendingOtps.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>No active sign-in or verification requests right now.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
              {pendingOtps.map((otp) => (
                <div
                  key={otp.id}
                  style={{
                    padding: 10,
                    borderRadius: 6,
                    border: '1px solid var(--border)',
                    background: 'var(--bg-subtle)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    {otp.display_code ? (
                      <div className="mono" style={{ fontSize: 20, fontWeight: 700, letterSpacing: 3 }}>
                        {otp.display_code}
                      </div>
                    ) : null}
                    <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                      {otp.context_label || otp.purpose} · Req #{otp.id.slice(0, 8)} · {formatDateTimeIst(otp.created_at)} · expires {formatDateTimeIst(otp.expires_at)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {otp.approval_match_code ? (
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={2}
                        aria-label={`Confirmation number for request ${otp.id.slice(0, 8)}`}
                        placeholder="2-digit #"
                        className="field field-sm mono"
                        style={{ width: 84 }}
                        value={matchInputs[otp.id] ?? ''}
                        disabled={busy}
                        onChange={(e) =>
                          setMatchInputs((prev) => ({ ...prev, [otp.id]: e.target.value }))
                        }
                      />
                    ) : null}
                    <button
                      type="button"
                      className="btn btn-primary field-sm"
                      disabled={busy || (Boolean(otp.approval_match_code) && !(matchInputs[otp.id] ?? '').trim())}
                      onClick={() => void handleApproveOtp(otp)}
                    >
                      Approve
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 2. XeIO Device Push Notifications */}
        <section style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: 12, border: '1px solid var(--border)', borderRadius: 6 }}>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ink)' }}>XeIO Critical Push Notifications</div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Receive instant exam, attendance, and OTP alerts on this device.
            </div>
          </div>
          {pushStatus === 'granted' ? (
            <Chip tone="good">Enabled</Chip>
          ) : pushStatus === 'unsupported' ? (
            <Chip tone="neutral">Not supported</Chip>
          ) : (
            <button type="button" className="btn field-sm" disabled={busy} onClick={() => void enablePushNotifications()}>
              Enable push
            </button>
          )}
        </section>

        {/* 3. WhatsApp Notifications */}
        <form onSubmit={(e) => void saveContactPrefs(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12, border: '1px solid var(--border)', borderRadius: 6 }}>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ink)' }}>WhatsApp Critical Alerts &amp; OTP</div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Get critical exam schedules, join codes, and OTPs on WhatsApp.
            </div>
          </div>
          <label className="field-label">
            WhatsApp number (with country code, e.g. +919876543210)
            <input
              type="tel"
              className="field field-sm mono"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+919876543210"
            />
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>
            <input
              type="checkbox"
              checked={whatsappOptIn}
              onChange={(e) => setWhatsappOptIn(e.target.checked)}
            />
            Send critical XeIO notifications &amp; OTPs to my WhatsApp
          </label>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn field-sm" onClick={onClose}>
              Close
            </button>
            <button type="submit" className="btn btn-primary field-sm" disabled={busy}>
              {busy ? 'Saving…' : 'Save preferences'}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
