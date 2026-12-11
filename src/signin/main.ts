import './signin.css';
import { errorMessage } from '../lib/errors';
import { isDomainAllowed } from '../lib/logic/domain';
import { fn, supabase } from '../lib/supabase';

type Mode = 'password' | 'otp_verify' | 'reset_sent';

function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string>,
  children?: Array<Node | string | null | undefined>,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  }
  if (children) {
    for (const c of children) {
      if (c == null) continue;
      el.append(typeof c === 'string' ? document.createTextNode(c) : c);
    }
  }
  return el;
}

const root = document.getElementById('app');

if (root) {
  void supabase.auth.getSession().then(({ data }) => {
    if (data.session) {
      window.location.replace('/app');
    }
  });

  let mode: Mode = 'password';
  let email = '';
  let password = '';
  let otpCode = '';
  let showPw = false;
  let busy = false;
  let errText: string | null = null;
  let okText: string | null = null;
  let otpChannel: 'email' | 'app' | 'whatsapp' = 'email';
  let inAppOtpCtx: { otpId: string; email: string; matchCode?: string | null } | null = null;
  let pollTimer: number | null = null;

  function stopPolling(): void {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function preflightEmail(rawEmail: string): Promise<string | null> {
    const clean = rawEmail.trim().toLowerCase();
    if (!clean || !clean.includes('@')) {
      errText = 'Enter your institutional email address.';
      return null;
    }

    try {
      const preflight = await fn<{ status: 'ok' | 'unavailable'; message?: string }>(
        'preflight-sign-in',
        { email: clean },
      );
      if (preflight.status !== 'ok') {
        if (!isDomainAllowed(clean, import.meta.env.VITE_ALLOWED_DOMAINS)) {
          errText = errorMessage('domain_mismatch');
        } else {
          errText =
            preflight.message ||
            "This email isn't onboarded yet. Ask your faculty for an invite or your admin for an account.";
        }
        return null;
      }
      return clean;
    } catch (err) {
      errText = errorMessage(err);
      return null;
    }
  }

  async function signInWithOAuth(provider: 'google' | 'azure'): Promise<void> {
    errText = null;
    okText = null;
    if (email.trim()) {
      const checked = await preflightEmail(email);
      if (!checked) {
        render();
        return;
      }
    }
    busy = true;
    render();
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: `${window.location.origin}/app/login`,
          ...(email.trim() ? { queryParams: { login_hint: email.trim().toLowerCase() } } : {}),
        },
      });
      if (error) {
        errText = errorMessage(error.message);
      }
    } finally {
      busy = false;
      render();
    }
  }

  async function handlePasswordSubmit(e: Event): Promise<void> {
    e.preventDefault();
    errText = null;
    okText = null;
    if (!password.trim()) {
      errText = 'Enter your password (students: enter your PRN).';
      render();
      return;
    }
    busy = true;
    render();
    try {
      const validEmail = await preflightEmail(email);
      if (!validEmail) return;

      try {
        const res = await fn<{ tokenHash?: string }>('student-password-login', {
          email: validEmail,
          password: password.trim(),
        });
        if (!res.tokenHash) {
          errText = 'Sign in failed. Check your credentials and try again.';
          return;
        }
        const { error } = await supabase.auth.verifyOtp({
          token_hash: res.tokenHash,
          type: 'magiclink',
        });
        if (error) {
          errText = errorMessage(error);
          return;
        }
        window.location.replace('/app');
      } catch (err) {
        if (err instanceof Error && err.message === 'student_password_only') {
          const { error } = await supabase.auth.signInWithPassword({
            email: validEmail,
            password: password.trim(),
          });
          if (error) {
            errText = errorMessage(error.message);
            return;
          }
          window.location.replace('/app');
        } else {
          errText = errorMessage(err);
        }
      }
    } finally {
      busy = false;
      render();
    }
  }

  async function handleForgotPassword(): Promise<void> {
    errText = null;
    okText = null;
    busy = true;
    render();
    try {
      const validEmail = await preflightEmail(email);
      if (!validEmail) return;

      const { error } = await supabase.auth.resetPasswordForEmail(validEmail, {
        redirectTo: `${window.location.origin}/app/login`,
      });
      if (error) {
        errText = errorMessage(error.message);
      } else {
        mode = 'reset_sent';
        okText = `Password reset instructions sent to ${validEmail}. Or use a one-time code below.`;
      }
    } finally {
      busy = false;
      render();
    }
  }

  async function requestOtp(channel: 'email' | 'app' | 'whatsapp'): Promise<void> {
    errText = null;
    okText = null;
    busy = true;
    stopPolling();
    render();
    try {
      const validEmail = await preflightEmail(email);
      if (!validEmail) return;

      otpChannel = channel;
      otpCode = '';
      inAppOtpCtx = null;

      if (channel === 'email') {
        const { error } = await supabase.auth.signInWithOtp({
          email: validEmail,
          options: {
            shouldCreateUser: true,
            emailRedirectTo: `${window.location.origin}/app/login`,
          },
        });
        if (error) {
          errText = errorMessage(error.message);
          return;
        }
        mode = 'otp_verify';
        okText = `We sent a 6-digit login code and sign-in link to ${validEmail}.`;
      } else {
        const res = await fn<{ otpId: string; matchCode?: string | null }>('login-otp', {
          action: 'request',
          email: validEmail,
          channel,
        });
        inAppOtpCtx = { otpId: res.otpId, email: validEmail, matchCode: res.matchCode ?? null };
        mode = 'otp_verify';
        okText =
          channel === 'whatsapp'
            ? `WhatsApp OTP dispatched for ${validEmail}. Enter the 6-digit code below.`
            : `Approve on the XeIO App${res.matchCode ? ` (match number ${res.matchCode})` : ''} or enter the 6-digit code.`;

        pollTimer = window.setInterval(() => {
          if (!inAppOtpCtx) return;
          void fn<{ status: string; tokenHash?: string }>('login-otp', {
            action: 'poll',
            otpId: inAppOtpCtx.otpId,
            email: inAppOtpCtx.email,
          })
            .then(async (pollRes) => {
              if (pollRes.status === 'approved' && pollRes.tokenHash) {
                stopPolling();
                const { error } = await supabase.auth.verifyOtp({
                  token_hash: pollRes.tokenHash,
                  type: 'magiclink',
                });
                if (!error) window.location.replace('/app');
              }
            })
            .catch(() => {});
        }, 3000);
      }
    } catch (err) {
      errText = errorMessage(err);
    } finally {
      busy = false;
      render();
    }
  }

  async function handleVerifyOtp(e: Event): Promise<void> {
    e.preventDefault();
    errText = null;
    if (otpCode.trim().length < 6) {
      errText = 'Enter the 6-digit one-time code.';
      render();
      return;
    }
    busy = true;
    render();
    try {
      if (inAppOtpCtx) {
        const res = await fn<{ tokenHash?: string }>('login-otp', {
          action: 'verify',
          otpId: inAppOtpCtx.otpId,
          email: inAppOtpCtx.email,
          code: otpCode.trim(),
        });
        if (!res.tokenHash) {
          errText = 'Verification failed. Request a fresh code.';
          return;
        }
        const { error } = await supabase.auth.verifyOtp({
          token_hash: res.tokenHash,
          type: 'magiclink',
        });
        if (error) {
          errText = errorMessage(error.message);
          return;
        }
        stopPolling();
        window.location.replace('/app');
        return;
      }

      const cleanEmail = email.trim().toLowerCase();
      let { error } = await supabase.auth.verifyOtp({
        email: cleanEmail,
        token: otpCode.trim(),
        type: 'email',
      });
      if (error) {
        const retry = await supabase.auth.verifyOtp({
          email: cleanEmail,
          token: otpCode.trim(),
          type: 'signup',
        });
        error = retry.error;
      }
      if (error) {
        errText = errorMessage(error.message);
        return;
      }
      window.location.replace('/app');
    } catch (err) {
      errText = errorMessage(err);
    } finally {
      busy = false;
      render();
    }
  }

  function render(): void {
    const shell = node('div', { class: 'xi-shell' });

    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    bg.setAttribute('class', 'xi-bg');
    bg.setAttribute('viewBox', '0 0 1440 900');
    bg.setAttribute('preserveAspectRatio', 'xMidYMid slice');
    bg.setAttribute('aria-hidden', 'true');
    bg.innerHTML = [
      '<path class="xi-curve" d="M-40 720 C 220 640, 300 380, 520 420 S 860 700, 1040 520 S 1300 180, 1500 140" fill="none" stroke="#0a5ad4" stroke-opacity=".22" stroke-width="1.5"/>',
      '<path d="M-40 780 C 260 720, 340 470, 560 500 S 900 780, 1080 600 S 1320 260, 1500 220" fill="none" stroke="#18243c" stroke-opacity=".08" stroke-width="1" stroke-dasharray="4 8"/>',
      '<circle class="xi-pulse" cx="520" cy="420" r="5" fill="#0a5ad4"/>',
      '<circle class="xi-pulse" cx="1040" cy="520" r="5" fill="#0a5ad4"/>',
      '<circle class="xi-pulse" cx="1300" cy="230" r="5" fill="#0a5ad4"/>',
    ].join('');

    const brand = node('a', { href: '/', class: 'xi-brand', 'aria-label': 'XeIO by Elzeo, home' }, [
      node('img', { src: '/assets/img/elzeo-logo-light.webp', alt: 'Elzeo', height: '32' }),
      node('span', { class: 'xi-brand-sep', 'aria-hidden': 'true' }),
      node('span', { class: 'xi-wordmark' }, ['Xe', node('span', {}, ['IO'])]),
    ]);

    const googleBtn = node('button', { type: 'button', class: 'xi-ghost-btn' }, ['Google']);
    googleBtn.addEventListener('click', () => void signInWithOAuth('google'));

    const msBtn = node('button', { type: 'button', class: 'xi-ghost-btn' }, ['Microsoft']);
    msBtn.addEventListener('click', () => void signInWithOAuth('azure'));

    const cardChildren: Array<HTMLElement> = [
      node('div', { class: 'xi-head' }, [
        node('h1', {}, ['Welcome back']),
        node('p', {}, ['Sign in with your institutional account. Your role loads automatically.']),
      ]),
      node('div', { class: 'xi-oauth-row' }, [googleBtn, msBtn]),
      node('div', { class: 'xi-div' }, [
        node('div', { class: 'xi-div-line' }),
        'or with email',
        node('div', { class: 'xi-div-line' }),
      ]),
    ];

    if (errText) {
      cardChildren.push(node('div', { class: 'xi-banner-err', role: 'alert' }, [errText]));
    }
    if (okText) {
      cardChildren.push(node('div', { class: 'xi-banner-ok', role: 'status' }, [okText]));
    }

    const emailInput = node('input', {
      id: 'email',
      type: 'email',
      class: 'xi-input',
      autocomplete: 'username',
      placeholder: 'name@institution.edu',
      value: email,
      required: 'true',
    });
    emailInput.addEventListener('input', () => {
      email = emailInput.value;
    });

    if (mode === 'otp_verify') {
      const codeInput = node('input', {
        id: 'otp-code',
        type: 'text',
        inputmode: 'numeric',
        maxlength: '6',
        class: 'xi-input',
        placeholder: '6-digit code',
        value: otpCode,
      });
      codeInput.addEventListener('input', () => {
        otpCode = codeInput.value;
      });

      const verifyBtn = node('button', {
        type: 'submit',
        class: 'xi-primary-btn',
        ...(busy ? { disabled: 'true' } : {}),
      }, [busy ? 'Verifying…' : `Verify ${otpChannel} code`]);

      const backBtn = node('button', { type: 'button', class: 'xi-link-btn' }, ['Back to password sign in']);
      backBtn.addEventListener('click', () => {
        stopPolling();
        mode = 'password';
        errText = null;
        okText = null;
        render();
      });

      const otpForm = node('form', { class: 'xi-form' }, [
        node('div', {}, [
          node('div', { class: 'xi-label-row' }, [
            node('label', { for: 'email', class: 'xi-label' }, ['Institutional email']),
          ]),
          emailInput,
        ]),
        node('div', {}, [
          node('div', { class: 'xi-label-row' }, [
            node('label', { for: 'otp-code', class: 'xi-label' }, ['One-time code']),
            backBtn,
          ]),
          codeInput,
        ]),
        verifyBtn,
      ]);
      otpForm.addEventListener('submit', (ev) => void handleVerifyOtp(ev));
      cardChildren.push(otpForm);
    } else {
      const forgotBtn = node('button', { type: 'button', class: 'xi-link-btn' }, ['Forgot password?']);
      forgotBtn.addEventListener('click', () => void handleForgotPassword());

      const pwInput = node('input', {
        id: 'secret',
        type: showPw ? 'text' : 'password',
        class: 'xi-input xi-input-pw',
        autocomplete: 'current-password',
        placeholder: 'Enter password or student PRN',
        value: password,
      });
      pwInput.addEventListener('input', () => {
        password = pwInput.value;
      });

      const showBtn = node('button', {
        type: 'button',
        class: 'xi-show-btn',
        'aria-label': showPw ? 'Hide password' : 'Show password',
      }, [showPw ? 'Hide' : 'Show']);
      showBtn.addEventListener('click', () => {
        showPw = !showPw;
        render();
      });

      const signBtn = node('button', {
        type: 'submit',
        class: 'xi-primary-btn',
        ...(busy ? { disabled: 'true' } : {}),
      }, [busy ? 'Signing in…' : 'Sign in']);

      const pwForm = node('form', { class: 'xi-form' }, [
        node('div', {}, [
          node('div', { class: 'xi-label-row' }, [
            node('label', { for: 'email', class: 'xi-label' }, ['Institutional email']),
          ]),
          emailInput,
        ]),
        node('div', {}, [
          node('div', { class: 'xi-label-row' }, [
            node('label', { for: 'secret', class: 'xi-label' }, ['Password / PRN']),
            forgotBtn,
          ]),
          node('div', { class: 'xi-input-wrap' }, [pwInput, showBtn]),
        ]),
        signBtn,
      ]);
      pwForm.addEventListener('submit', (ev) => void handlePasswordSubmit(ev));
      cardChildren.push(pwForm);
    }

    const emailOtpBtn = node('button', { type: 'button', class: 'xi-link-btn' }, ['Email me a one-time code']);
    emailOtpBtn.addEventListener('click', () => void requestOtp('email'));

    const appOtpBtn = node('button', { type: 'button', class: 'xi-link-btn' }, ['XeIO App']);
    appOtpBtn.addEventListener('click', () => void requestOtp('app'));

    const waOtpBtn = node('button', { type: 'button', class: 'xi-link-btn' }, ['WhatsApp']);
    waOtpBtn.addEventListener('click', () => void requestOtp('whatsapp'));

    cardChildren.push(
      node('p', { class: 'xi-alt' }, [
        'No password? ',
        emailOtpBtn,
        node('br'),
        'or get it on ',
        appOtpBtn,
        ' or ',
        waOtpBtn,
      ]),
    );

    const card = node('main', { class: 'xi-card' }, cardChildren);

    const footer = node('footer', { class: 'xi-footer' }, [
      'Only institutional emails added by your super admin, or invited with a class code, can sign in. Queries: ',
      node('a', { href: 'mailto:connect@flyy4.com' }, ['connect@flyy4.com']),
      node('br'),
      '© 2026 Elzeo Future Technologies Pvt Ltd · ',
      node('a', { href: '/privacy.html' }, ['Privacy']),
      ' · ',
      node('a', { href: '/terms.html' }, ['Terms']),
    ]);

    shell.replaceChildren(bg, brand, card, footer);
    root?.replaceChildren(shell);
  }

  render();
}
