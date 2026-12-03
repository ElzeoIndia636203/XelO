import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Card, Chip, Elzeo, ErrorNote, Loading, PageHead, Wordmark } from '../../components/ui';
import { errorMessage } from '../../lib/errors';
import { useLoad } from '../../lib/hooks';
import { fn } from '../../lib/supabase';
import type { VerifyLabFileResult } from '../../lib/types';

const FINAL_STAGE_LABELS = new Map<string, string>([
  ['coe_accepted', 'CoE accepted'],
  ['hod_approved', 'HOD approved'],
  ['sent', 'Submitted to HOD'],
  ['returned', 'Returned'],
  ['none', 'In progress'],
]);

export function PublicVerifyPage() {
  const { courseId, studentId } = useParams<{ courseId: string; studentId: string }>();
  const [searchParams] = useSearchParams();
  const token = (searchParams.get('t') ?? '').trim();
  const isLegacyUrl = !token && Boolean(courseId || studentId);

  const { data, loading, error } = useLoad(async () => {
    if (isLegacyUrl) return null;
    if (!token) throw new Error('not_found');
    return fn<VerifyLabFileResult>('verify-lab-file', { token });
  }, [token, isLegacyUrl]);

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--paper)' }}>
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
        <Link className="btn field-sm" to="/login" style={{ background: '#2C2B28', color: '#FFFFFF', borderColor: '#3E3D39' }}>
          Sign in
        </Link>
      </header>

      <main style={{ flex: 1, maxWidth: 680, width: '100%', margin: '32px auto', padding: '0 16px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <PageHead
          kicker="LAB FILE VERIFICATION"
          title="Verified Laboratory Record"
          lead="Official summary fetched directly from institutional database records."
        />

        {isLegacyUrl ? (
          <Card title="Outdated verification link">
            <p style={{ fontSize: 13.5, color: 'var(--muted)', margin: 0 }}>
              This link is outdated, ask the student to reprint the lab file.
            </p>
          </Card>
        ) : null}

        {!isLegacyUrl && loading && !data ? <Loading label="Verifying record…" /> : null}
        {!isLegacyUrl && error ? <ErrorNote message={errorMessage(new Error(error))} /> : null}

        {!isLegacyUrl && data && !data.found ? (
          <Card
            title={
              data.reason === 'revoked'
                ? 'Verification link revoked'
                : data.reason === 'expired'
                  ? 'Verification link expired'
                  : 'Record not found'
            }
          >
            <p style={{ fontSize: 13, color: 'var(--muted)', margin: 0 }}>
              {data.reason === 'revoked'
                ? 'This verification link has been revoked by faculty or administration.'
                : data.reason === 'expired'
                  ? 'This verification link has expired. Ask the student to reprint the lab file.'
                  : 'No active enrolment record matches this verification link.'}
            </p>
          </Card>
        ) : null}

        {!isLegacyUrl && data && data.found ? (
          <Card
            title={`${data.course_code} · ${data.course_title}`}
            actions={<Chip tone="good">Verified record</Chip>}
          >
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>Institution</div>
                <div style={{ fontWeight: 600 }}>{data.institution_name}</div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>Student</div>
                <div style={{ fontWeight: 600 }}>{data.student_name}</div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>Semester · Year</div>
                <div>{data.semester} · {data.academic_year}</div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>Internal marks</div>
                <div className="mono" style={{ fontSize: 20, fontWeight: 600 }}>
                  {data.internal_out_of_100 ?? 0} / 100
                </div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>Verification ID</div>
                <div className="mono">{data.verification_code}</div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>Approval stage</div>
                <Chip tone={data.final_status === 'coe_accepted' ? 'good' : 'neutral'}>
                  {data.final_status
                    ? (FINAL_STAGE_LABELS.get(data.final_status) ?? data.final_status)
                    : 'In progress'}
                </Chip>
              </div>
            </div>
          </Card>
        ) : null}
      </main>

      <footer
        style={{
          borderTop: '1px solid var(--border)',
          padding: '14px 20px',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          gap: 8,
          fontSize: 11,
          color: 'var(--muted)',
        }}
      >
        <Wordmark />
        <span>· designed and maintained by</span>
        <Elzeo />
        <span>Elzeo Future Technologies Pvt Ltd, India</span>
      </footer>
    </div>
  );
}
export default PublicVerifyPage;
