import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Banner, Card, Chip, Elzeo, ErrorNote, Loading, PageHead, Wordmark } from '../../components/ui';
import { errorMessage } from '../../lib/errors';
import { useSession } from '../../lib/session';
import { rpc, supabase } from '../../lib/supabase';

interface TotpFactor {
  id: string;
  friendly_name?: string;
  status: 'verified' | 'unverified';
}

export function MfaPage() {
  const { profile, reloadSession } = useSession();
  const [factors, setFactors] = useState<TotpFactor[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [aal, setAal] = useState<string>('aal1');

  const [enrolling, setEnrolling] = useState<{
    factorId: string;
    qrSvg: string;
    secret: string;
  } | null>(null);
  const [code, setCode] = useState('');

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const [{ data: fData, error: fErr }, { data: aalData }] = await Promise.all([
        supabase.auth.mfa.listFactors(),
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
      ]);
      if (fErr) throw fErr;
      setFactors((fData?.totp ?? []) as TotpFactor[]);
      setAal(aalData?.currentLevel ?? 'aal1');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [{ data: fData, error: fErr }, { data: aalData }] = await Promise.all([
          supabase.auth.mfa.listFactors(),
          supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        ]);
        if (fErr) throw fErr;
        if (!cancelled) {
          setFactors((fData?.totp ?? []) as TotpFactor[]);
          setAal(aalData?.currentLevel ?? 'aal1');
        }
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleStartEnroll() {
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const { data, error: enrErr } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: 'XeIO Authenticator',
      });
      if (enrErr || !data) throw enrErr ?? new Error('mfa_enroll_failed');
      setEnrolling({
        factorId: data.id,
        qrSvg: data.totp.qr_code,
        secret: data.totp.secret,
      });
      setCode('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify(factorId: string, isEnrollment: boolean) {
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const clean = code.replace(/\s+/g, '');
      if (!/^\d{6}$/.test(clean)) {
        setError('Enter the 6-digit code from your authenticator app.');
        return;
      }
      const { data: ch, error: chErr } = await supabase.auth.mfa.challenge({ factorId });
      if (chErr || !ch) throw chErr ?? new Error('mfa_challenge_failed');

      const { error: verErr } = await supabase.auth.mfa.verify({
        factorId,
        challengeId: ch.id,
        code: clean,
      });
      if (verErr) throw verErr;

      if (isEnrollment) {
        await rpc('audit_client_event', {
          p_action: 'mfa_enrolled',
          p_object_type: 'mfa',
          p_object_id: factorId,
          p_detail: { factor_type: 'totp' },
        }).catch(() => {});
        setEnrolling(null);
      }

      setCode('');
      setStatusMsg('Authenticator verified. Session upgraded to AAL2.');
      await reloadSession();
      await refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const verifiedFactor = factors.find((f) => f.status === 'verified') ?? null;

  return (
    <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', background: 'var(--paper)' }}>
      <header
        className="dark-surface"
        style={{
          minHeight: 54,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 20px',
          background: 'var(--rail)',
          color: '#E8E6DF',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <Wordmark dark />
          <Elzeo dark />
        </div>
        <Link className="btn field-sm" to="/" style={{ background: '#2C2B28', color: '#FFFFFF', borderColor: '#3E3D39' }}>
          Back to portal
        </Link>
      </header>

      <main style={{ flex: 1, maxWidth: 560, width: '100%', margin: '32px auto', padding: '0 16px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <PageHead
          kicker="STAFF SECURITY"
          title="Multi-factor authentication"
          lead={`Signed in as ${profile?.full_name ?? profile?.email ?? 'staff'} (${aal.toUpperCase()}).`}
        />

        {error ? <ErrorNote message={error} /> : null}
        {statusMsg ? <Banner tone="ok">{statusMsg}</Banner> : null}

        {loading ? (
          <Loading label="Checking authenticator status…" />
        ) : enrolling ? (
          <Card title="Scan QR code in your authenticator app">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <img
                src={enrolling.qrSvg}
                alt="TOTP QR code"
                style={{ width: 180, height: 180, borderRadius: 6, background: '#fff', padding: 6 }}
              />
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                Setup key: <span className="mono">{enrolling.secret}</span>
              </div>
              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void handleVerify(enrolling.factorId, true);
                }}
                style={{ display: 'flex', gap: 8, alignItems: 'center' }}
              >
                <input
                  className="field mono"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="6-digit code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  {busy ? 'Verifying…' : 'Verify & activate'}
                </button>
              </form>
            </div>
          </Card>
        ) : verifiedFactor ? (
          <Card
            title="Authenticator enrolled"
            actions={<Chip tone={aal === 'aal2' ? 'good' : 'warn'}>{aal.toUpperCase()}</Chip>}
          >
            {aal === 'aal2' ? (
              <p style={{ fontSize: 13.5, color: 'var(--muted)', margin: 0 }}>
                Your session is verified with TOTP MFA (AAL2). Sensitive administrative and approval actions are unlocked.
              </p>
            ) : (
              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void handleVerify(verifiedFactor.id, false);
                }}
                style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
              >
                <p style={{ fontSize: 13, color: 'var(--muted)', margin: 0 }}>
                  Enter the 6-digit code from your authenticator app to upgrade this session to AAL2.
                </p>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="field mono"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="6-digit code"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                  />
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    {busy ? 'Verifying…' : 'Verify code'}
                  </button>
                </div>
              </form>
            )}
          </Card>
        ) : (
          <Card title="Enroll authenticator app">
            <p style={{ fontSize: 13.5, color: 'var(--muted)', margin: '0 0 12px' }}>
              Protect administrative, approval, and marks-finalization actions with a TOTP authenticator app.
            </p>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleStartEnroll()}>
              {busy ? 'Preparing…' : 'Set up authenticator'}
            </button>
          </Card>
        )}
      </main>
    </div>
  );
}
export default MfaPage;
