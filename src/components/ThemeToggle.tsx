import { useAppTheme, type AppThemeMode } from '../lib/theme';

const MODES: Array<{ id: AppThemeMode; label: string }> = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'system', label: 'Auto' },
];

export function ThemeToggle({ darkHeader = false }: { darkHeader?: boolean }) {
  const [mode, setMode] = useAppTheme();

  return (
    <div
      role="group"
      aria-label="Theme"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        padding: 2,
        borderRadius: 9999,
        border: `1px solid ${darkHeader ? 'rgba(255,255,255,0.16)' : 'var(--border)'}`,
        background: darkHeader ? 'rgba(255,255,255,0.08)' : 'var(--surface-alt)',
      }}
    >
      {MODES.map((m) => {
        const active = mode === m.id;
        return (
          <button
            key={m.id}
            type="button"
            aria-pressed={active}
            onClick={() => setMode(m.id)}
            style={{
              border: 0,
              borderRadius: 9999,
              padding: '4px 10px',
              fontSize: 12,
              fontWeight: active ? 600 : 500,
              cursor: 'pointer',
              background: active
                ? darkHeader
                  ? 'rgba(255,255,255,0.22)'
                  : 'var(--surface)'
                : 'transparent',
              color: active
                ? darkHeader
                  ? '#FFFFFF'
                  : 'var(--ink)'
                : darkHeader
                  ? 'rgba(235,235,245,0.72)'
                  : 'var(--muted)',
              boxShadow: active ? '0 1px 4px rgba(0,0,0,0.16)' : 'none',
              transition: 'background 160ms ease, color 160ms ease',
            }}
          >
            {m.label}
          </button>
        );
      })}
    </div>
  );
}
