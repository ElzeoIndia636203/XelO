import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { TurnstileWidget } from '../../components/TurnstileWidget';
import { Loading } from '../../components/ui';
import { errorMessage } from '../../lib/errors';
import { isDomainAllowed } from '../../lib/logic/domain';
import { resolvePostLoginRoute } from '../../lib/logic/routing';
import { useSession } from '../../lib/session';
import { fn, supabase } from '../../lib/supabase';
import { applyAppTheme, readAppTheme } from '../../lib/theme';

const POST_LOGIN_FROM_KEY = 'xeio_post_login_from';
const WA_OTP_COOLDOWN_UNTIL_KEY = 'xeio_wa_otp_cooldown_until';
const EMAIL_OTP_COOLDOWN_UNTIL_KEY = 'xeio_email_otp_cooldown_until';
const WA_OTP_COOLDOWN_SEC = 120;
const EMAIL_OTP_COOLDOWN_SEC = 120;

function readRemainingCooldown(key: string): number {
  const raw = window.sessionStorage.getItem(key);
  const until = raw ? Number(raw) : 0;
  if (!Number.isFinite(until) || until <= Date.now()) return 0;
  return Math.ceil((until - Date.now()) / 1000);
}

export function LoginPage() {
  const { session, profile, restored, authError, setAuthError, reloadSession } = useSession();
  const location = useLocation();
  const stateFrom = (location.state as { from?: string } | null)?.from ?? null;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    applyAppTheme('light');
    return () => {
      applyAppTheme(readAppTheme());
    };
  }, []);
  const [busy, setBusy] = useState<null | 'google' | 'azure' | 'otp' | 'app_otp' | 'whatsapp_otp' | 'verify' | 'password' | 'reset'>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [otpSentEmail, setOtpSentEmail] = useState<string | null>(null);
  const [inAppOtpCtx, setInAppOtpCtx] = useState<{ otpId: string; email: string; channel: 'app' | 'whatsapp'; matchCode?: string | null } | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [whatsappAvailable, setWhatsappAvailable] = useState(true);
  const [showMoreOtp, setShowMoreOtp] = useState(false);
  const [waCooldownSec, setWaCooldownSec] = useState<number>(() => readRemainingCooldown(WA_OTP_COOLDOWN_UNTIL_KEY));
  const [emailCooldownSec, setEmailCooldownSec] = useState<number>(() =>
    readRemainingCooldown(EMAIL_OTP_COOLDOWN_UNTIL_KEY),
  );

  useEffect(() => {
    let alive = true;
    void fn<{ whatsappAvailable?: boolean }>('login-otp', { action: 'status' })
      .then((res) => {
        if (alive && typeof res?.whatsappAvailable === 'boolean') {
          setWhatsappAvailable(res.whatsappAvailable);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (waCooldownSec <= 0 && emailCooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      const waRem = readRemainingCooldown(WA_OTP_COOLDOWN_UNTIL_KEY);
      setWaCooldownSec(waRem);
      if (waRem <= 0) window.sessionStorage.removeItem(WA_OTP_COOLDOWN_UNTIL_KEY);

      const emailRem = readRemainingCooldown(EMAIL_OTP_COOLDOWN_UNTIL_KEY);
      setEmailCooldownSec(emailRem);
      if (emailRem <= 0) window.sessionStorage.removeItem(EMAIL_OTP_COOLDOWN_UNTIL_KEY);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [waCooldownSec, emailCooldownSec]);

  useEffect(() => {
    if (!inAppOtpCtx) return;
    let alive = true;
    const timer = window.setInterval(() => {
      void fn<{ status: string; tokenHash?: string; email?: string }>('login-otp', {
        action: 'poll',
        otpId: inAppOtpCtx.otpId,
        email: inAppOtpCtx.email,
      })
        .then(async (res) => {
          if (!alive) return;
          if (res.status === 'approved' && res.tokenHash && res.email) {
            setInAppOtpCtx(null);
            const { error } = await supabase.auth.verifyOtp({
              token_hash: res.tokenHash,
              type: 'magiclink',
            });
            if (error) {
              setLocalError(errorMessage(error));
            } else {
              await reloadSession();
            }
          }
        })
        .catch(() => {});
    }, 3000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [inAppOtpCtx, reloadSession]);

  if (!restored) {
    return (
      <main style={{ maxWidth: 480, margin: '64px auto', padding: '0 16px' }}>
        <Loading label="Restoring session…" />
      </main>
    );
  }

  if (session && profile) {
    const savedFrom = window.sessionStorage.getItem(POST_LOGIN_FROM_KEY);
    if (savedFrom) {
      window.sessionStorage.removeItem(POST_LOGIN_FROM_KEY);
    }
    const target = resolvePostLoginRoute(profile.role, stateFrom ?? savedFrom);
    return <Navigate to={target} replace />;
  }

  const activeError = localError ?? authError;

  async function validateAndPreflight(): Promise<string | null> {
    setLocalError(null);
    setAuthError(null);
    setStatusMsg(null);

    const clean = email.trim().toLowerCase();
    if (!clean || !clean.includes('@')) {
      setLocalError('Enter your email address.');
      return null;
    }

    try {
      const preflight = await fn<{ status: 'ok' | 'unavailable'; message?: string }>(
        'preflight-sign-in',
        { email: clean, turnstileToken },
      );
      if (preflight.status !== 'ok') {
        if (!isDomainAllowed(clean, import.meta.env.VITE_ALLOWED_DOMAINS)) {
          setLocalError(errorMessage('domain_mismatch'));
        } else {
          setLocalError(
            preflight.message ||
              "This email isn't onboarded yet. Ask your faculty for an invite or your admin for an account.",
          );
        }
        return null;
      }
      return clean;
    } catch (err) {
      setLocalError(errorMessage(err));
      return null;
    }
  }

  async function handleOAuth(provider: 'google' | 'azure') {
    setBusy(provider);
    try {
      const validEmail = await validateAndPreflight();
      if (!validEmail) return;

      if (stateFrom) {
        window.sessionStorage.setItem(POST_LOGIN_FROM_KEY, stateFrom);
      }

      const redirectTo = `${window.location.origin}/app/login`;
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo,
          queryParams: { login_hint: validEmail },
        },
      });
      if (error) {
        setLocalError(errorMessage(error.message));
      }
    } finally {
      setBusy(null);
    }
  }

  async function handlePasswordLogin() {
    if (!password.trim()) {
      setLocalError('Enter your password (students: enter your PRN).');
      return;
    }
    setBusy('password');
    try {
      const validEmail = await validateAndPreflight();
      if (!validEmail) return;
      if (stateFrom) {
        window.sessionStorage.setItem(POST_LOGIN_FROM_KEY, stateFrom);
      }
      try {
        const res = await fn<{ tokenHash?: string; email?: string }>('student-password-login', {
          email: validEmail,
          password: password.trim(),
          turnstileToken: turnstileToken || undefined,
        });
        if (!res.tokenHash) {
          setLocalError('Sign in failed. Please try again.');
          return;
        }
        const { error } = await supabase.auth.verifyOtp({
          token_hash: res.tokenHash,
          type: 'magiclink',
        });
        if (error) {
          setLocalError(errorMessage(error));
        } else {
          await reloadSession();
        }
      } catch (err) {
        if (err instanceof Error && err.message === 'student_password_only') {
          const { error } = await supabase.auth.signInWithPassword({
            email: validEmail,
            password: password.trim(),
          });
          if (error) {
            setLocalError(errorMessage(error.message));
          } else {
            await reloadSession();
          }
        } else {
          setLocalError(errorMessage(err));
        }
      }
    } finally {
      setBusy(null);
    }
  }

  async function handleOtp(e: FormEvent) {
    e.preventDefault();
    if (emailCooldownSec > 0) {
      setLocalError(`Please wait ${emailCooldownSec}s before requesting another email link / OTP.`);
      return;
    }
    setBusy('otp');
    try {
      const validEmail = await validateAndPreflight();
      if (!validEmail) return;

      if (stateFrom) {
        window.sessionStorage.setItem(POST_LOGIN_FROM_KEY, stateFrom);
      }

      const { error } = await supabase.auth.signInWithOtp({
        email: validEmail,
        options: {
          // Server-side signup is gated by preflight_sign_in + the auth.users BEFORE INSERT trigger
          // against public.invites; first-time invited users need shouldCreateUser: true so GoTrue
          // can issue the OTP link before their auth.users row exists.
          shouldCreateUser: true,
          emailRedirectTo: `${window.location.origin}/app/login`,
        },
      });
      if (error) {
        setLocalError(errorMessage(error.message));
      } else {
        window.sessionStorage.setItem(
          EMAIL_OTP_COOLDOWN_UNTIL_KEY,
          String(Date.now() + EMAIL_OTP_COOLDOWN_SEC * 1000),
        );
        setEmailCooldownSec(EMAIL_OTP_COOLDOWN_SEC);
        setOtpSentEmail(validEmail);
        setOtpCode('');
        setStatusMsg(`Sign-in link and code sent to ${validEmail}. Check your inbox.`);
      }
    } finally {
      setBusy(null);
    }
  }

  async function handleInAppLoginOtp(channel: 'app' | 'whatsapp') {
    if (channel === 'whatsapp' && waCooldownSec > 0) return;
    const validEmail = await validateAndPreflight();
    if (!validEmail) return;
    setBusy(channel === 'app' ? 'app_otp' : 'whatsapp_otp');
    try {
      const res = await fn<{
        otpId: string;
        expiresAt: string;
        matchCode?: string | null;
        whatsappSent: boolean;
        whatsappReason?: string | null;
        cooldownSeconds?: number;
      }>('login-otp', {
        action: 'request',
        email: validEmail,
        channel,
        turnstileToken,
      });
      setOtpSentEmail(null);
      setInAppOtpCtx({ otpId: res.otpId, email: validEmail, channel, matchCode: res.matchCode ?? null });
      setOtpCode('');
      if (channel === 'whatsapp') {
        const waitSec = res.whatsappSent ? (res.cooldownSeconds ?? WA_OTP_COOLDOWN_SEC) : 0;
        if (waitSec > 0) {
          window.sessionStorage.setItem(WA_OTP_COOLDOWN_UNTIL_KEY, String(Date.now() + waitSec * 1000));
          setWaCooldownSec(waitSec);
        }
        if (res.whatsappSent) {
          setStatusMsg('6-digit OTP sent to your WhatsApp (and XeIO App). Enter it below.');
        } else if (res.whatsappReason === 'no_phone') {
          setLocalError('No phone saved on your account. Use Email OTP.');
        } else if (res.whatsappReason === 'invalid_number') {
          setLocalError('The phone number on your account is invalid. Use Email OTP.');
        } else {
          setLocalError('WhatsApp is temporarily unavailable. Use Email OTP.');
        }
      } else {
        setStatusMsg('6-digit OTP sent to your signed-in XeIO App. Enter the code below or tap Approve on your phone.');
      }
    } catch (err) {
      if (channel === 'whatsapp' && err instanceof Error && err.message === 'whatsapp_otp_cooldown') {
        window.sessionStorage.setItem(WA_OTP_COOLDOWN_UNTIL_KEY, String(Date.now() + WA_OTP_COOLDOWN_SEC * 1000));
        setWaCooldownSec(WA_OTP_COOLDOWN_SEC);
      }
      setLocalError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleVerifyAnyOtp(e: FormEvent) {
    e.preventDefault();
    if (!otpCode.trim()) return;
    setBusy('verify');
    setLocalError(null);
    setAuthError(null);
    try {
      if (inAppOtpCtx) {
        const res = await fn<{ status: string; tokenHash?: string; email?: string }>('login-otp', {
          action: 'verify',
          otpId: inAppOtpCtx.otpId,
          email: inAppOtpCtx.email,
          code: otpCode.trim(),
        });
        if (!res.tokenHash) {
          setLocalError('Verification failed. Please try again.');
          return;
        }
        const { error } = await supabase.auth.verifyOtp({
          token_hash: res.tokenHash,
          type: 'magiclink',
        });
        if (error) {
          setLocalError(errorMessage(error));
        } else {
          setInAppOtpCtx(null);
          await reloadSession();
        }
        return;
      }

      if (!otpSentEmail) return;
      let { error } = await supabase.auth.verifyOtp({
        email: otpSentEmail,
        token: otpCode.trim(),
        type: 'email',
      });
      if (error) {
        const retry = await supabase.auth.verifyOtp({
          email: otpSentEmail,
          token: otpCode.trim(),
          type: 'signup',
        });
        error = retry.error;
      }
      if (error) {
        setLocalError(errorMessage(error.message));
      } else {
        await reloadSession();
      }
    } catch (err) {
      setLocalError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleForgotPassword() {
    setBusy('reset');
    try {
      const validEmail = await validateAndPreflight();
      if (!validEmail) return;
      const { error } = await supabase.auth.resetPasswordForEmail(validEmail, {
        redirectTo: `${window.location.origin}/app/login`,
      });
      if (error) {
        setLocalError(errorMessage(error.message));
      } else {
        setStatusMsg(`Password reset instructions sent to ${validEmail}. Or use a one-time code below.`);
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <div
      style={{
        position: 'relative',
        minHeight: '100vh',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '36px 20px 28px',
        background: '#f5f7fb',
        color: '#18243c',
        fontFamily: 'Figtree, system-ui, sans-serif',
        gap: 24,
      }}
    >
      <svg
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
      >
        <path
          d="M-40 720 C 220 640, 300 380, 520 420 S 860 700, 1040 520 S 1300 180, 1500 140"
          fill="none"
          stroke="#0a5ad4"
          strokeOpacity=".22"
          strokeWidth="1.5"
        />
        <path
          d="M-40 780 C 260 720, 340 470, 560 500 S 900 780, 1080 600 S 1320 260, 1500 220"
          fill="none"
          stroke="#18243c"
          strokeOpacity=".08"
          strokeWidth="1"
          strokeDasharray="4 8"
        />
        <circle cx="520" cy="420" r="5" fill="#0a5ad4" />
        <circle cx="1040" cy="520" r="5" fill="#0a5ad4" />
        <circle cx="1300" cy="230" r="5" fill="#0a5ad4" />
      </svg>

      <a
        href="/"
        aria-label="XeIO by Elzeo, overview"
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          textDecoration: 'none',
          color: '#18243c',
        }}
      >
        <img
          src="/assets/img/elzeo-logo-light.webp"
          alt="Elzeo"
          style={{ height: 32, width: 'auto', display: 'block' }}
        />
        <span aria-hidden="true" style={{ width: 1, height: 26, background: '#d5dce7' }} />
        <span style={{ fontSize: 24, fontWeight: 700, letterSpacing: '-0.02em' }}>
          Xe<span style={{ color: '#0a5ad4' }}>IO</span>
        </span>
      </a>

      <main
        style={{
          position: 'relative',
          width: '100%',
          maxWidth: 440,
          background: '#FFFFFF',
          border: '1px solid #e1e6ee',
          borderRadius: 32,
          boxShadow: '0 1px 2px rgba(24,36,60,.04), 0 24px 60px -20px rgba(24,36,60,.18)',
          padding: '36px 38px',
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, textAlign: 'center' }}>
          <h1 style={{ margin: 0, fontSize: 30, lineHeight: 1.2, fontWeight: 600, letterSpacing: '-0.02em', color: '#18243c' }}>
            Welcome back
          </h1>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 400, lineHeight: 1.55, color: '#4a5568' }}>
            Sign in with your institutional account.
          </h2>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleOAuth('google')}
            style={{
              height: 48,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              border: '1px solid #d5dce7',
              background: '#FFFFFF',
              borderRadius: 999,
              fontSize: 15,
              fontWeight: 500,
              color: '#18243c',
              cursor: 'pointer',
            }}
          >
            {busy === 'google' ? 'Redirecting…' : 'Continue with Google'}
          </button>

          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleOAuth('azure')}
            style={{
              height: 48,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              border: '1px solid #d5dce7',
              background: '#FFFFFF',
              borderRadius: 999,
              fontSize: 15,
              fontWeight: 500,
              color: '#18243c',
              cursor: 'pointer',
            }}
          >
            {busy === 'azure' ? 'Redirecting…' : 'Continue with Microsoft'}
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 13, color: '#5f6b7d' }}>
          <span style={{ flex: 1, height: 1, background: '#e1e6ee' }} />
          <span>or with email</span>
          <span style={{ flex: 1, height: 1, background: '#e1e6ee' }} />
        </div>

        <form onSubmit={handleOtp} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label htmlFor="email" style={{ fontSize: 14, fontWeight: 500, color: '#18243c' }}>
              Institutional email
            </label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setLocalError(null);
                setStatusMsg(null);
              }}
              placeholder="name@sanjivani.edu.in"
              style={{
                height: 50,
                padding: '0 18px',
                border: '1px solid #d5dce7',
                borderRadius: 14,
                fontSize: 15,
                background: '#FFFFFF',
                color: '#18243c',
              }}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
              <label htmlFor="password" style={{ fontSize: 14, fontWeight: 500, color: '#18243c' }}>
                Password (students: enter PRN)
              </label>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleForgotPassword()}
                style={{
                  border: 0,
                  background: 'transparent',
                  padding: 0,
                  fontSize: 13,
                  color: '#0a5ad4',
                  cursor: 'pointer',
                }}
              >
                {busy === 'reset' ? 'Sending…' : 'Forgot password?'}
              </button>
            </div>
            <div style={{ position: 'relative' }}>
              <input
                id="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setLocalError(null);
                  setStatusMsg(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handlePasswordLogin();
                  }
                }}
                placeholder="Enter password or student PRN"
                style={{
                  width: '100%',
                  height: 50,
                  padding: '0 72px 0 18px',
                  border: '1px solid #d5dce7',
                  borderRadius: 14,
                  fontSize: 15,
                  background: '#FFFFFF',
                  color: '#18243c',
                }}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                style={{
                  position: 'absolute',
                  right: 5,
                  top: 5,
                  height: 40,
                  padding: '0 14px',
                  border: 0,
                  background: 'transparent',
                  fontSize: 13,
                  fontWeight: 500,
                  color: '#0a5ad4',
                  cursor: 'pointer',
                  borderRadius: 10,
                }}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          <TurnstileWidget onToken={setTurnstileToken} />

          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handlePasswordLogin()}
            style={{
              height: 52,
              border: 0,
              borderRadius: 999,
              background: '#0a5ad4',
              color: '#FFFFFF',
              fontSize: 16,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {busy === 'password' ? 'Signing in…' : 'Sign in'}
          </button>

          <button
            type="submit"
            disabled={busy !== null || emailCooldownSec > 0}
            style={{
              height: 44,
              borderRadius: 999,
              border: '1px solid #d5dce7',
              background: '#f5f7fb',
              color: '#18243c',
              fontSize: 14,
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            {busy === 'otp'
              ? 'Sending link…'
              : emailCooldownSec > 0
                ? `Email me a sign-in link / OTP (${emailCooldownSec}s)`
                : 'Email me a sign-in link / OTP'}
          </button>

          <div>
            <button
              type="button"
              onClick={() => setShowMoreOtp((v) => !v)}
              aria-expanded={showMoreOtp || Boolean(inAppOtpCtx)}
              style={{
                background: 'none',
                border: 0,
                padding: '2px 0',
                color: 'var(--muted)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                textDecoration: 'underline',
              }}
            >
              {showMoreOtp || inAppOtpCtx
                ? 'Hide XeIO App / WhatsApp OTP options'
                : 'More OTP options (XeIO App / WhatsApp)'}
            </button>
          </div>

          {showMoreOtp || inAppOtpCtx ? (
            <>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy !== null}
                  onClick={() => void handleInAppLoginOtp('app')}
                  style={{
                    flex: 1,
                    height: 38,
                    fontSize: 12.5,
                    border: '1px solid var(--border)',
                    background: 'var(--surface-alt)',
                  }}
                >
                  {busy === 'app_otp' ? 'Sending…' : 'XeIO App OTP'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy !== null || waCooldownSec > 0}
                  onClick={() => void handleInAppLoginOtp('whatsapp')}
                  style={{
                    flex: 1,
                    height: 38,
                    fontSize: 12.5,
                    border: '1px solid var(--border)',
                    background: 'var(--surface-alt)',
                  }}
                >
                  {busy === 'whatsapp_otp'
                    ? 'Sending…'
                    : waCooldownSec > 0
                      ? `WhatsApp OTP (${waCooldownSec}s)`
                      : 'WhatsApp OTP'}
                </button>
              </div>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                {whatsappAvailable
                  ? 'XeIO App OTP works only if you are already signed in on another device.'
                  : 'WhatsApp OTP may be temporarily unavailable — if it fails, use Email OTP above (or XeIO App OTP if already signed in on another device).'}
              </div>
            </>
          ) : null}
        </form>

        {statusMsg ? (
          <div className="banner banner-ok" role="status">
            {statusMsg}
          </div>
        ) : null}

        {otpSentEmail || inAppOtpCtx ? (() => {
          const otpLen = inAppOtpCtx ? 6 : 8;
          return (
          <form onSubmit={(e) => void handleVerifyAnyOtp(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              {inAppOtpCtx
                ? 'Enter the 6-digit OTP from XeIO App / WhatsApp'
                : 'Enter the 8-digit verification code from your email'}
            </div>
            {inAppOtpCtx?.matchCode ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '8px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--teal)',
                  background: 'var(--teal-tint)',
                  fontSize: 12.5,
                }}
              >
                <span>Enter this number in XeIO App to tap Approve:</span>
                <strong className="mono" style={{ fontSize: 18, letterSpacing: 2, color: 'var(--teal)' }}>
                  {inAppOtpCtx.matchCode}
                </strong>
              </div>
            ) : null}
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <div
                role="group"
                aria-label={`${otpLen}-digit OTP code`}
                style={{ display: 'flex', gap: 6, flex: '1 1 auto' }}
              >
                {Array.from({ length: otpLen }, (_, idx) => {
                  const digit = otpCode[idx] ?? '';
                  return (
                    <input
                      key={idx}
                      id={`otp-digit-${idx}`}
                      type="text"
                      inputMode="numeric"
                      autoComplete={idx === 0 ? 'one-time-code' : 'off'}
                      maxLength={1}
                      aria-label={`OTP digit ${idx + 1}`}
                      className="field mono"
                      value={digit}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/\D/g, '');
                        const chars = otpCode.padEnd(otpLen, ' ').slice(0, otpLen).split('');
                        if (raw.length > 1) {
                          const pasted = raw.slice(0, otpLen);
                          setOtpCode(pasted);
                          const focusIdx = Math.min(pasted.length - 1, otpLen - 1);
                          document.getElementById(`otp-digit-${focusIdx}`)?.focus();
                          return;
                        }
                        chars[idx] = raw || ' ';
                        const next = chars.join('').replace(/\s+$/g, '').replace(/ /g, '');
                        setOtpCode(next);
                        if (raw && idx < otpLen - 1) {
                          document.getElementById(`otp-digit-${idx + 1}`)?.focus();
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Backspace' && !digit && idx > 0) {
                          e.preventDefault();
                          const chars = otpCode.split('');
                          chars[idx - 1] = '';
                          setOtpCode(chars.join(''));
                          document.getElementById(`otp-digit-${idx - 1}`)?.focus();
                        } else if (e.key === 'ArrowLeft' && idx > 0) {
                          document.getElementById(`otp-digit-${idx - 1}`)?.focus();
                        } else if (e.key === 'ArrowRight' && idx < otpLen - 1) {
                          document.getElementById(`otp-digit-${idx + 1}`)?.focus();
                        }
                      }}
                      onPaste={(e) => {
                        const text = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, otpLen);
                        if (!text) return;
                        e.preventDefault();
                        setOtpCode(text);
                        const focusIdx = Math.min(text.length - 1, otpLen - 1);
                        document.getElementById(`otp-digit-${focusIdx}`)?.focus();
                      }}
                      style={{
                        width: otpLen === 8 ? 36 : 40,
                        height: 44,
                        textAlign: 'center',
                        fontSize: 18,
                        fontWeight: 700,
                        padding: 0,
                        transition: 'border-color 150ms ease, box-shadow 150ms ease',
                      }}
                    />
                  );
                })}
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy !== null || otpCode.trim().length < 6}
                style={{ height: 44 }}
              >
                {busy === 'verify' ? 'Verifying…' : 'Verify code'}
              </button>
            </div>
          </form>
          );
        })() : null}

        {activeError ? (
          <div className="banner banner-err" role="alert">
            {activeError}
          </div>
        ) : null}

      </main>

      <footer
        style={{
          position: 'relative',
          textAlign: 'center',
          fontSize: 12,
          lineHeight: 1.6,
          color: '#5f6b7d',
        }}
      >
        Only institutional emails added by your super admin, or invited with a class code, can sign in.{' '}
        <a href="/" style={{ color: '#0a5ad4', fontWeight: 500 }}>
          Back to overview
        </a>
        <br />
        © 2026 Elzeo Future Technologies Pvt Ltd ·{' '}
        <a href="/privacy.html" style={{ color: '#4a5568' }}>
          Privacy
        </a>
        {' · '}
        <a href="/terms.html" style={{ color: '#4a5568' }}>
          Terms
        </a>
        {' · '}
        <a href="mailto:connect@flyy4.com" style={{ color: '#0a5ad4' }}>
          connect@flyy4.com
        </a>
      </footer>
    </div>
  );
}
