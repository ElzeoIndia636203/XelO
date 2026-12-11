import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { GlassLayer } from '../../../components/liquid-glass/GlassSurface';
import { FeedbackGateModal } from '../../components/FeedbackGateModal';
import { NotificationBell } from '../../../components/NotificationBell';
import { TopbarClock } from '../../../components/TopbarClock';
import { AppFooter, Elzeo, OfflineBanner, Wordmark } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { enterFullscreen } from '../../../lib/fullscreen';
import { useSession } from '../../../lib/session';
import { STUDENT_ASSESSMENT_ONLY } from '../../../lib/studentMode';
import { useAppTheme, type AppThemeMode } from '../../../lib/theme';

export type StudentTabId = 'home' | 'acad' | 'classroom' | 'lab' | 'practice' | 'file' | 'endsem' | 'placements' | 'profile';
export type StudentThemeMode = AppThemeMode;

/** Minimal inline SVG icons for the bottom nav */
const NAV_ICONS: Record<StudentTabId, JSX.Element> = {
  home: (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M10 2.5L2 9.5h2v8h5v-5h2v5h5v-8h2L10 2.5z" />
    </svg>
  ),
  acad: (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M10 2L1 6.5l9 4.5 7.5-3.75V14h1.5V6.5L10 2zM4 10.5v4c0 1.66 2.69 3 6 3s6-1.34 6-3v-4l-6 3-6-3z" />
    </svg>
  ),
  classroom: (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M2 5a2 2 0 012-2h12a2 2 0 012 2v8a2 2 0 01-2 2H4a2 2 0 01-2-2V5zm2 0v8h12V5H4zm2 2h8v2H6V7zm0 3h5v2H6v-2z" />
    </svg>
  ),
  lab: (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M7 2v7L3.5 15A1.5 1.5 0 005 17h10a1.5 1.5 0 001.5-2L13 9V2H7zm2 0h2v6.17l3.17 5.83H5.83L9 8.17V2z" />
    </svg>
  ),
  practice: (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M6.7 5.3a1 1 0 010 1.4L3.4 10l3.3 3.3a1 1 0 11-1.4 1.4l-4-4a1 1 0 010-1.4l4-4a1 1 0 011.4 0zm6.6 0a1 1 0 011.4 0l4 4a1 1 0 010 1.4l-4 4a1 1 0 01-1.4-1.4L16.6 10l-3.3-3.3a1 1 0 010-1.4z" />
    </svg>
  ),
  file: (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M4 2h8l4 4v12H4V2zm8 1.5V7h3.5L12 3.5zM6 10h8v1.5H6V10zm0 3h5v1.5H6V13z" />
    </svg>
  ),
  endsem: (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M10 1a9 9 0 110 18A9 9 0 0110 1zm0 1.5a7.5 7.5 0 100 15 7.5 7.5 0 000-15zm.75 3v5.19l3.28 3.27-1.06 1.06-3.72-3.72V5.5h1.5z" />
    </svg>
  ),
  placements: (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M7 3a2 2 0 00-2 2v1H3a1.5 1.5 0 00-1.5 1.5v8A1.5 1.5 0 003 17h14a1.5 1.5 0 001.5-1.5v-8A1.5 1.5 0 0017 6h-2V5a2 2 0 00-2-2H7zm0 3V5h6v1H7zm-4 1.5h14v2.75l-5.25 1.31a7 7 0 01-3.5 0L3 10.25V7.5z" />
    </svg>
  ),
  profile: (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M10 2a4 4 0 100 8 4 4 0 000-8zM4 16a6 6 0 1112 0v1H4v-1z" />
    </svg>
  ),
};

/** Derive initials from a full name (up to 2 chars) */
function initials(name: string | undefined): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return (parts[0]?.[0] ?? '').toUpperCase() + (parts[1]?.[0] ?? '').toUpperCase();
}

export function StudentShell({
  activeTab,
  hasTodayLab = false,
  hasScheduledExam = false,
  todaySessionId,
  children,
}: {
  activeTab: StudentTabId;
  hasTodayLab?: boolean;
  hasScheduledExam?: boolean;
  todaySessionId?: string | null;
  children: ReactNode;
}) {
  const { profile, signOut } = useSession();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [themeMode, setThemeMode] = useAppTheme();
  const [unhandledToast, setUnhandledToast] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onRejection = (ev: PromiseRejectionEvent) => {
      ev.preventDefault();
      setUnhandledToast(errorMessage(ev.reason));
    };
    window.addEventListener('unhandledrejection', onRejection);
    return () => window.removeEventListener('unhandledrejection', onRejection);
  }, []);

  const hideChrome =
    /^\/student\/lab(\/|$)/.test(location.pathname) ||
    /^\/student\/practice\/.+/.test(location.pathname) ||
    /^\/student\/endsem\/exam(\/|$)/.test(location.pathname) ||
    /^\/student\/instant-test(\/|$)/.test(location.pathname);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const isAcadTab =
    activeTab === 'acad' ||
    activeTab === 'classroom' ||
    activeTab === 'lab' ||
    activeTab === 'practice' ||
    activeTab === 'file' ||
    activeTab === 'endsem';

  const navItems: Array<{ id: StudentTabId; label: string; to: string; visible: boolean }> = STUDENT_ASSESSMENT_ONLY
    ? [{ id: 'endsem', label: 'Assessment', to: '/student/endsem', visible: true }]
    : [
        { id: 'home', label: 'Home', to: '/student', visible: true },
        { id: 'acad', label: 'Acad', to: '/student/acad', visible: true },
        { id: 'placements', label: 'CareerSpot', to: '/student/placements', visible: true },
      ];

  void hasTodayLab;
  void hasScheduledExam;
  void todaySessionId;

  const themeClass = themeMode === 'dark' ? ' student-theme-dark' : '';

  return (
    <div className={`student-shell-root${themeClass}`}>
      <OfflineBanner />
      {unhandledToast ? (
        <div className="global-error-toast no-print" role="alert">
          <span className="st-text-md" style={{ flex: 1 }}>{unhandledToast}</span>
          <button
            type="button"
            className="btn field-sm"
            aria-label="Dismiss error"
            onClick={() => setUnhandledToast(null)}
          >
            Dismiss
          </button>
        </div>
      ) : null}
      {!hideChrome ? (
        <header className="dark-surface no-print student-header st-header-bar">
          <div className="student-header-row1 st-header-brand">
            <Link to={STUDENT_ASSESSMENT_ONLY ? '/student/endsem' : '/student'} className="st-nav-brand">
              <Wordmark dark />
            </Link>
            <span className="student-elzeo-desktop">
              <Elzeo dark />
            </span>
          </div>

          <nav
            aria-label="Student navigation"
            className="no-print student-nav st-nav-list"
            data-glass-host=""
          >
            <GlassLayer material="clear" tint={0.14} blur={4} swell={false} pull={false} />
            {navItems
              .filter((item) => item.visible)
              .map((item) => {
                const active = item.id === activeTab || (item.id === 'acad' && isAcadTab);
                return (
                  <Link
                    key={item.id}
                    to={item.to}
                    aria-current={active ? 'page' : undefined}
                    data-glass-host={active ? '' : undefined}
                    onClick={item.id === 'lab' ? enterFullscreen : undefined}
                    className={`st-nav-link${active ? ' active' : ''}`}
                    style={{ position: 'relative', zIndex: 1, overflow: 'hidden' }}
                  >
                    {active ? <GlassLayer material="tinted" tint={0.34} blur={3} swell={false} pull={false} /> : null}
                    <span className="lg-content">
                      <span className="nav-icon st-nav-icon">{NAV_ICONS[item.id] ?? null}</span>
                      <span className="nav-label">{item.label}</span>
                    </span>
                  </Link>
                );
              })}
          </nav>

          <div className="student-header-actions st-row">
            <NotificationBell variant="dark" align="right" />
            <span className="mono student-user-label st-text-sm">
              {profile?.full_name}
              {profile?.roll_no ? ` · ${profile.roll_no}` : profile?.email ? ` · ${profile.email}` : ''}
            </span>
            <div ref={menuRef} style={{ position: 'relative' }}>
              <button
                type="button"
                aria-label={`${initials(profile?.full_name)} account menu`}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                onClick={() => setMenuOpen((o) => !o)}
                className="student-avatar-btn"
              >
                <span aria-hidden="true">{initials(profile?.full_name)}</span>
              </button>
              {menuOpen ? (
                <div role="menu" aria-label="Student account" className="student-avatar-menu">
                  <div className="st-bold st-text-md">{profile?.full_name || 'Student'}</div>
                  <div className="mono st-muted-sm">{profile?.roll_no || profile?.email || ''}</div>
                  <Link
                    to="/student/profile"
                    role="menuitem"
                    className="btn field-sm st-full-btn"
                    onClick={() => setMenuOpen(false)}
                  >
                    CV Profile
                  </Link>
                  <div className="st-theme-seg" role="group" aria-label="Theme">
                    {(['light', 'dark'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        className={`st-theme-btn${themeMode === mode ? ' active' : ''}`}
                        aria-pressed={themeMode === mode}
                        onClick={() => {
                          setThemeMode(mode);
                        }}
                      >
                        {mode === 'light' ? 'Light' : 'Dark'}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    className="btn field-sm st-full-btn"
                    onClick={() => {
                      setMenuOpen(false);
                      void signOut();
                    }}
                  >
                    Sign out
                  </button>
                </div>
              ) : null}
            </div>
            <TopbarClock variant="dark" />
          </div>
        </header>
      ) : null}

      <main className={`student-main st-main-area${hideChrome ? ' student-main-immersive' : ''}`}>
        {children}
      </main>
      <FeedbackGateModal />

      {!hideChrome ? (
        <AppFooter className="no-print student-footer" />
      ) : null}
    </div>
  );
}
