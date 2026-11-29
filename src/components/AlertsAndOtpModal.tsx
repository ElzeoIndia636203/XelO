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
  const [otpChannel, setOtpChannel] = useState<'app' | 'whatsapp' | 'email'>('app');
  const [verifyOtpId, setVerifyOtpId] = useState<string | null>(null);
  const [emailOtpPending, setEmailOtpPending] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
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

  async function handleRequestOtp() {
    setBusy(true);
    setMsg(null);
    try {
      if (otpChannel === 'email') {
        const email = profile?.email ?? '';
        if (!email) throw new Error('not_found');
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: { shouldCreateUser: false },
        });
        if (error) throw error;
        setVerifyOtpId(null);
        setEmailOtpPending(true);
        setVerifyCode('');
        setMsg({ text: `Email OTP sent to ${email}.`, ok: true });
        return;
      }

      const res = await rpc<{ id: string; expires_at: string }>('request_in_app_otp', {
        p_purpose: 'step_up',
        p_context_label: 'XeIO Authenticator verification',
      });
      setEmailOtpPending(false);
      setVerifyOtpId(res.id);
      setVerifyCode('');
      await loadPendingOtps();

      if (otpChannel === 'whatsapp') {
        const waRes = await fn<{ ok?: boolean; skipped?: boolean; reason?: string }>('send-whatsapp', {
          kind: 'otp',
          otpId: res.id,
        }).catch(() => ({ ok: false, skipped: true, reason: 'whatsapp_not_configured' }));
        if (waRes.skipped) {
          setMsg({
            text:
              waRes.reason === 'no_phone_number'
                ? 'Save your WhatsApp number below first. In-app OTP is active meanwhile.'
                : 'WhatsApp API is not configured on the server yet. In-app OTP is active meanwhile.',
            ok: true,
          });
        } else {
          setMsg({ text: '6-digit OTP sent to your WhatsApp (and XeIO App).', ok: true });
        }
      } else {
        setMsg({ text: '6-digit XeIO App OTP generated (valid for 2 minutes).', ok: true });
      }
    } catch (err) {
      setMsg({ text: errorMessage(err), ok: false });
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveOtp(otpId: string) {
    setBusy(true);
    setMsg(null);
    try {
      await rpc('approve_in_app_otp', { p_otp_id: otpId });
      if (verifyOtpId === otpId) setVerifyOtpId(null);
      await loadPendingOtps();
      setMsg({ text: 'Verification approved.', ok: true });
    } catch (err) {
      setMsg({ text: errorMessage(err), ok: false });
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyOtp(e: FormEvent) {
    e.preventDefault();
    if (!verifyOtpId && !emailOtpPending) return;
    setBusy(true);
    setMsg(null);
    try {
      if (emailOtpPending && profile?.email) {
        const { error } = await supabase.auth.verifyOtp({
          email: profile.email,
          token: verifyCode.trim(),
          type: 'email',
        });
        if (error) throw error;
        setEmailOtpPending(false);
        setVerifyCode('');
        setMsg({ text: 'Email OTP verified successfully.', ok: true });
        return;
      }

      if (!verifyOtpId) return;
      await rpc('verify_in_app_otp', {
        p_otp_id: verifyOtpId,
        p_code: verifyCode.trim(),
      });
      setVerifyOtpId(null);
      setVerifyCode('');
      await loadPendingOtps();
      setMsg({ text: 'OTP verified successfully.', ok: true });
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

        {/* 1. Built-in XeIO Authenticator */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12, border: '1px solid var(--border)', borderRadius: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>XeIO Built-in Authenticator</div>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                Choose how to receive your 6-digit verification OTP — no third-party authenticator app needed.
              </div>
            </div>
            <button type="button" className="btn btn-primary field-sm" disabled={busy} onClick={() => void handleRequestOtp()}>
              {otpChannel === 'email' ? 'Send Email OTP' : otpChannel === 'whatsapp' ? 'Send WhatsApp OTP' : 'Generate App OTP'}
            </button>
          </div>

          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12.5 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input
                type="radio"
                name="otpChannel"
                checked={otpChannel === 'app'}
                onChange={() => setOtpChannel('app')}
              />
              XeIO App (in-app / push)
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input
                type="radio"
                name="otpChannel"
                checked={otpChannel === 'whatsapp'}
                onChange={() => setOtpChannel('whatsapp')}
              />
              WhatsApp
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input
                type="radio"
                name="otpChannel"
                checked={otpChannel === 'email'}
                onChange={() => setOtpChannel('email')}
              />
              Email ({profile?.email ?? 'institutional'})
            </label>
          </div>

          {pendingOtps.length > 0 ? (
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
                    <div className="mono" style={{ fontSize: 20, fontWeight: 700, letterSpacing: 3 }}>
                      {otp.display_code}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                      {otp.context_label || otp.purpose} · expires {formatDateTimeIst(otp.expires_at)}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary field-sm"
                    disabled={busy}
                    onClick={() => void handleApproveOtp(otp.id)}
                  >
                    1-tap approve
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {verifyOtpId || emailOtpPending ? (
            <form onSubmit={(e) => void handleVerifyOtp(e)} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
              <input
                className="field field-sm mono"
                value={verifyCode}
                onChange={(e) => setVerifyCode(e.target.value)}
                placeholder="Enter 6-digit OTP"
                maxLength={6}
                style={{ width: 160 }}
              />
              <button type="submit" className="btn field-sm" disabled={busy || verifyCode.trim().length < 6}>
                Verify code
              </button>
            </form>
          ) : null}
        </section>

        {/* 2. XeIO Device Push Notifications */}
        <section style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: 12, border: '1px solid var(--border)', borderRadius: 6 }}>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 600 }}>XeIO Critical Push Notifications</div>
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
            <div style={{ fontSize: 13.5, fontWeight: 600 }}>WhatsApp Critical Alerts &amp; OTP</div>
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
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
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
