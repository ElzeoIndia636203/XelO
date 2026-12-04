import { useEffect, useState } from 'react';
import { safeGetItem, safeSetItem } from './safeStorage';

export type AppThemeMode = 'light' | 'dark' | 'system';

const THEME_KEY = 'xeio_theme';
const LEGACY_STUDENT_THEME_KEY = 'xeio_student_theme';
const THEME_EVENT = 'xeio-theme-change';

export function readAppTheme(): AppThemeMode {
  const v = safeGetItem(THEME_KEY) || safeGetItem(LEGACY_STUDENT_THEME_KEY);
  return v === 'dark' || v === 'system' ? v : 'light';
}

export function applyAppTheme(mode: AppThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.remove('app-theme-light', 'app-theme-dark', 'app-theme-system');
  root.classList.add(`app-theme-${mode}`);
}

export function saveAppTheme(mode: AppThemeMode): void {
  safeSetItem(THEME_KEY, mode);
  safeSetItem(LEGACY_STUDENT_THEME_KEY, mode);
  applyAppTheme(mode);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<AppThemeMode>(THEME_EVENT, { detail: mode }));
  }
}

export function useAppTheme(): [AppThemeMode, (mode: AppThemeMode) => void] {
  const [mode, setMode] = useState<AppThemeMode>(readAppTheme);

  useEffect(() => {
    applyAppTheme(mode);
  }, [mode]);

  useEffect(() => {
    const onChange = (ev: Event) => {
      const next = (ev as CustomEvent<AppThemeMode>).detail;
      if (next === 'light' || next === 'dark' || next === 'system') {
        setMode(next);
      }
    };
    window.addEventListener(THEME_EVENT, onChange);
    return () => window.removeEventListener(THEME_EVENT, onChange);
  }, []);

  return [
    mode,
    (next: AppThemeMode) => {
      setMode(next);
      saveAppTheme(next);
    },
  ];
}
