import type { JSX, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { FeedbackGateModal } from '../../components/FeedbackGateModal';
import { NotificationBell } from '../../../components/NotificationBell';
import { Elzeo, Wordmark } from '../../../components/ui';
import { enterFullscreen } from '../../../lib/fullscreen';
import { useSession } from '../../../lib/session';
import { STUDENT_ASSESSMENT_ONLY } from '../../../lib/studentMode';

export type StudentTabId = 'home' | 'classroom' | 'lab' | 'file' | 'endsem';

/** Minimal inline SVG icons for the bottom nav */
const NAV_ICONS: Record<StudentTabId, JSX.Element> = {
  home: (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M10 2.5L2 9.5h2v8h5v-5h2v5h5v-8h2L10 2.5z" />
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
};

/** Derive initials from a full name (up to 2 chars) */
function initials(name: string | undefined): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return (parts[0]?.[0] ?? '').toUpperCase() + (parts[1]?.[0] ?? '').toUpperCase();
}

/** First name only (before first space) */
function firstName(name: string | undefined): string {
  if (!name) return '';
  return name.trim().split(/\s+/)[0] ?? name;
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

  const navItems: Array<{ id: StudentTabId; label: string; to: string; visible: boolean }> = STUDENT_ASSESSMENT_ONLY
    ? [{ id: 'endsem', label: 'Assessment', to: '/student/endsem', visible: true }]
    : [
        { id: 'home', label: 'Home', to: '/student', visible: true },
        { id: 'classroom', label: 'Courses', to: '/student/classroom', visible: true },
        {
          id: 'lab',
          label: "Today's lab",
          to: todaySessionId ? `/student/lab/${todaySessionId}` : '/student/lab',
          visible: hasTodayLab || activeTab === 'lab',
        },
        { id: 'file', label: 'Lab file', to: '/student/lab-file', visible: true },
        { id: 'endsem', label: 'End-sem', to: '/student/endsem', visible: hasScheduledExam || activeTab === 'endsem' },
      ];

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--paper)' }}>
      <header
        className="dark-surface no-print student-header"
        style={{
          minHeight: 54,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '8px 20px',
          background: 'var(--rail)',
          color: '#E8E6DF',
        }}
      >
        {/* Row 1 (mobile: Bell + XeIO + Elzeo | desktop: same, left side) */}
        <div className="student-header-row1" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <NotificationBell variant="dark" align="left" />
          <Link to={STUDENT_ASSESSMENT_ONLY ? '/student/endsem' : '/student'} style={{ textDecoration: 'none' }}>
            <Wordmark dark />
          </Link>
          <Elzeo dark />
        </div>

        <nav
          aria-label="Student navigation"
          className="no-print student-nav"
          style={{
            display: 'flex',
            flexWrap: 'nowrap',
            gap: 4,
            overflowX: 'auto',
            maxWidth: '100%',
            scrollbarWidth: 'none',
          }}
        >
          {navItems
            .filter((item) => item.visible)
            .map((item) => {
              const active = item.id === activeTab;
              return (
                <Link
                  key={item.id}
                  to={item.to}
                  aria-current={active ? 'page' : undefined}
                  onClick={item.id === 'lab' ? enterFullscreen : undefined}
                  style={{
                    minHeight: 34,
                    padding: '0 12px',
                    borderRadius: 5,
                    display: 'inline-flex',
                    flexDirection: 'row',
                    alignItems: 'center',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                    fontSize: 13,
                    textDecoration: 'none',
                    background: active ? '#2C2B28' : 'transparent',
                    color: active ? '#FFFFFF' : '#CFCDC5',
                    fontWeight: active ? 600 : 400,
                    gap: 5,
                  }}
                >
                  <span className="nav-icon" style={{ width: 18, height: 18, flexShrink: 0, display: 'inline-flex', alignItems: 'center' }}>
                    {NAV_ICONS[item.id] ?? null}
                  </span>
                  <span className="nav-label">{item.label}</span>
                </Link>
              );
            })}
        </nav>

        {/* Row 2 (mobile: Name + Sign out below row1 | desktop: right side) */}
        <div className="student-header-row2" style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
          {/* Avatar initials circle (#12) */}
          <span
            aria-hidden="true"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 28,
              height: 28,
              borderRadius: '50%',
              background: '#3E3D39',
              color: '#E8E6DF',
              fontSize: 11,
              fontWeight: 700,
              flexShrink: 0,
              letterSpacing: 0.5,
            }}
          >
            {initials(profile?.full_name)}
          </span>
          {/* #10 – first name + roll on mobile, full name on desktop */}
          <span className="mono student-user-label" style={{ color: '#CFCDC5' }}>
            <span className="mobile-first-name">{firstName(profile?.full_name)}</span>
            <span className="desktop-full-name">{profile?.full_name}</span>
            {profile?.roll_no ? ` · ${profile.roll_no}` : profile?.email ? ` · ${profile.email}` : ''}
          </span>
          <button
            type="button"
            className="btn field-sm"
            onClick={() => void signOut()}
            style={{ background: '#2C2B28', color: '#FFFFFF', borderColor: '#3E3D39' }}
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="student-main" style={{ flex: 1, width: '100%', maxWidth: 1240, margin: '0 auto', padding: '24px 20px' }}>
        {children}
      </main>
      <FeedbackGateModal />

      <footer
        className="no-print student-footer"
        style={{
          borderTop: '1px solid var(--border)',
          padding: '14px 20px',
          display: 'flex',
          flexWrap: 'wrap',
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
