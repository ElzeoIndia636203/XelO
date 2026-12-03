import type { ReactNode } from 'react';
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { detectExamCapability, type ExamCapability } from '../lib/device';
import { Banner, Card, Chip } from './ui';

export function ExamDeviceGate({
  required = true,
  capabilityOverride,
  children,
}: {
  required?: boolean;
  capabilityOverride?: ExamCapability;
  children: ReactNode;
}) {
  const cap = useMemo(
    () => capabilityOverride ?? detectExamCapability(),
    [capabilityOverride],
  );

  if (!required || cap.allowed) {
    return <>{children}</>;
  }

  const rows: Array<{ label: string; ok: boolean; detail: string }> = [
    {
      label: 'Laptop or desktop browser',
      ok: !cap.isPhone && !cap.isTablet,
      detail: cap.isPhone
        ? 'Phones are not supported for proctored exams.'
        : cap.isTablet
          ? 'Tablets are not permitted for proctored exams.'
          : 'Desktop/laptop detected.',
    },
    {
      label: 'Fullscreen mode',
      ok: cap.fullscreenSupported,
      detail: cap.fullscreenSupported
        ? 'Browser fullscreen API is available.'
        : 'Browser fullscreen API is unsupported (use Chrome or Edge on desktop).',
    },
    {
      label: 'Camera & microphone',
      ok: cap.cameraSupported,
      detail: cap.cameraSupported
        ? 'Media capture API is available.'
        : 'Browser camera/microphone API is unavailable.',
    },
    {
      label: 'WebAssembly',
      ok: cap.wasmSupported,
      detail: cap.wasmSupported
        ? 'WebAssembly runtime is available.'
        : 'WebAssembly is required for browser-side proctor checks.',
    },
  ];

  return (
    <main style={{ maxWidth: 640, margin: '40px auto', padding: '0 16px' }}>
      <Card title="Unsupported device for proctored exam">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Banner tone="err">
            Use a laptop or desktop with Chrome or Edge to start this proctored exam.
          </Banner>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {rows.map((row) => (
              <li
                key={row.label}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                  padding: '10px 12px',
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                }}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>{row.label}</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>{row.detail}</div>
                </div>
                <Chip tone={row.ok ? 'good' : 'bad'}>{row.ok ? 'Pass' : 'Failed'}</Chip>
              </li>
            ))}
          </ul>
          <div>
            <Link className="btn" to="/student">
              Return to home
            </Link>
          </div>
        </div>
      </Card>
    </main>
  );
}
