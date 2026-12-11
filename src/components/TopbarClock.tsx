import { useEffect, useState } from 'react';
import { formatTopbarDateTimeIst } from '../lib/format';
import { useAppTheme } from '../lib/theme';

export function TopbarClock({
  variant = 'auto',
}: {
  variant?: 'auto' | 'light' | 'dark';
}) {
  const [themeMode] = useAppTheme();
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    let intervalId: number | null = null;
    const msToNextMinute = Math.max(1000, 60_000 - (Date.now() % 60_000) + 50);
    const timeoutId = window.setTimeout(() => {
      setNow(new Date());
      intervalId = window.setInterval(() => {
        setNow(new Date());
      }, 60_000);
    }, msToNextMinute);

    return () => {
      window.clearTimeout(timeoutId);
      if (intervalId !== null) window.clearInterval(intervalId);
    };
  }, []);

  const isDark = variant === 'dark' || (variant === 'auto' && themeMode === 'dark');

  return (
    <time
      dateTime={now.toISOString()}
      title="Current date & time (IST)"
      className="mono topbar-clock no-print"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '4px 10px',
        borderRadius: 9999,
        fontSize: 11.5,
        fontWeight: 500,
        whiteSpace: 'nowrap',
        flexShrink: 0,
        border: `1px solid ${isDark ? 'rgba(255,255,255,0.16)' : 'var(--border)'}`,
        background: isDark ? 'rgba(255,255,255,0.08)' : 'var(--surface-alt)',
        color: isDark ? '#E2E8F0' : 'var(--ink)',
      }}
    >
      <svg
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        style={{ opacity: 0.75, flexShrink: 0 }}
      >
        <circle cx="12" cy="12" r="10" />
        <polyline points="12 6 12 12 16 14" />
      </svg>
      <span>{formatTopbarDateTimeIst(now)}</span>
    </time>
  );
}
