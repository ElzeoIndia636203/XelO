# Student Portal Frontend & Performance Changelog (Phases 1–8)

Summary of all 8 phases of student portal improvements (mobile/tablet/desktop layout, performance, code editor usability, loading/error/offline states, accessibility, and maintainability). All changes are local; no remote Supabase migrations or production deploys were run.

---

## Phase 1 — Exam Device Gate & Fullscreen Fixes
- Added `src/lib/safeStorage.ts` (`safeGetItem`, `safeSetItem`, `safeRemoveItem` with `try/catch` and in-memory `Map` fallback).
- Added `src/lib/device.ts` (`detectExamCapability()` checking `isPhone`, `isTablet`, `hasCoarsePointer`, `fullscreenSupported`, `cameraSupported`, `wasmSupported`).
- Updated `src/lib/fullscreen.ts`: `enterFullscreen()` returns `'entered' | 'unsupported' | 'denied'` instead of `void`.
- Updated `src/lib/proctor-engine.ts`: added `shouldEmitResizeViolation()`; skips resize/fullscreen/camera/WASM violations on touch devices or when a capability is unsupported.
- Added `src/components/ExamDeviceGate.tsx` on `StudentProctoredIdePage.tsx`, `StudentEndsemPage.tsx`, and `StudentInstantTestPage.tsx` (when `proctorConfig.level > 0`), blocking both phones and tablets from proctored exams and directing students to a laptop/desktop with Chrome or Edge.
- Tests: `tests/unit/device.test.ts`, `tests/unit/proctor-engine.test.ts`.

## Phase 2 — Home Data Efficiency
- Added migration `supabase/migrations/0093_student_home_summary.sql` (`SECURITY DEFINER` `student_home_summary()` with `SET search_path = public`), returning only summary columns needed by Student Home (never `submissions.code` or test result JSON).
- Installed `@tanstack/react-query` (exact pinned version) and configured `src/lib/queryClient.ts` (`staleTime: 30_000`, `refetchOnWindowFocus: true`, `retry: 1`) + `QueryClientProvider` in `src/app/App.tsx`.
- Migrated `StudentHomePage.tsx`, `StudentClassroomPage.tsx`, and `StudentLabFilePage.tsx` to `useQuery`, with query invalidation on join/submit in `StudentLabPage.tsx` and `StudentInstantTestPage.tsx`.
- **Home load metrics:**
  - **Before:** 13+ HTTP requests (`select('*')` including source code), 0s cache.
  - **After:** 1 RPC request (`student_home_summary`), 30s `staleTime`.
- Tests: `tests/db/student_home_summary.test.ts`, `tests/unit/student-home-summary.test.ts`.

## Phase 3 — Mobile Shell & Layout
- Updated `src/app/pages/student/StudentShell.tsx`: single compact header row at `<= 640px` (wordmark, notification bell, avatar menu with full name, roll number, theme toggle, Sign out); hides header and bottom nav on lab IDE and exam routes; safe-area bottom padding.
- Updated `src/app/components/InteractiveAcademicCalendar.tsx`: mobile agenda list (`.calendar-mobile-agenda`) grouped by date at `<= 640px`, keeping the desktop 7-column grid unchanged.
- Updated `src/styles.css`: replaced `100vh` with `100dvh`, raised minimum font size to `12px`, set `16px` input font-size on coarse pointers (`<= 640px`) to prevent iOS focus zoom, added tablet (`641px–1024px`) and landscape-phone (`max-height: 500px`) rules, and added `.responsive-table` card layout (used in `StudentEndsemPage.tsx` and `StudentLabFilePage.tsx`).
- Added `tests/e2e/ui_review.spec.ts` capturing `docs/ui-review/before/` and `docs/ui-review/after/` screenshots at `360x640`, `375x667`, `768x1024`, and `1366x768`.

## Phase 4 — Code Editor & Lab IDE
- Updated `src/components/CodeEditor.tsx`: added `closeBrackets()`, `autocompletion()`, `lineWrapping` and `fontSize` compartments, focus callbacks, and avoided trapping `Tab` on touch devices.
- Added `src/components/CodeKeysBar.tsx`: coarse-pointer toolbar positioned above the on-screen keyboard via `window.visualViewport`, with `>= 44px` buttons and `insertCodeKey()` character whitelist (compatible with proctored paste blocking).
- Updated `src/components/Workbench.tsx`: `Problem | Code | Output` mobile tabs (auto-switching to `Output` on Run/Submit), sticky mobile action bar, draggable desktop splitters persisted with `safeStorage`, `Ctrl/Cmd+Enter` (Run) and `Ctrl/Cmd+Shift+Enter` (Submit) via `matchWorkbenchShortcut()`, and `role="log" aria-live="polite"` on the console output.
- Tests: `tests/unit/workbench-editor.test.ts`.

## Phase 5 — Loading, Error, and Offline States
- Added `Skeleton` (`card`, `list`, `table`), `ErrorState`, `EmptyState`, and `OfflineBanner` to `src/components/ui.tsx`; mounted `OfflineBanner` and a global `unhandledrejection` mapped-error toast in `StudentShell.tsx`.
- Replaced plain `"Loading..."` states with `<Skeleton>` and added `<ErrorState onRetry=...>` across `StudentHomePage.tsx`, `StudentClassroomPage.tsx`, `StudentLabFilePage.tsx`, `StudentLabPage.tsx`, `StudentEndsemPage.tsx`, `StudentInstantTestPage.tsx`, `StudentProctoredIdePage.tsx`, and `TestAttemptPage.tsx`.
- Fixed null-array handling in `src/app/components/HierarchyMeetingsCard.tsx`.
- Tests: `tests/e2e/student_states.spec.ts`.

## Phase 6 — Home Page UX & Desktop Layout
- Reordered `StudentHomePage.tsx` to lead with a **Today / Next action** card, followed by a compact **Join with code** toggle panel, live tests, courses, and calendar.
- Added `>= 1024px` two-column layout (`.home-two-col`), a **"How is this calculated?"** rubric drawer reading `c.rubric`, and `<Chip tone="warn">` when attendance is below `institution.min_attendance_pct` (default 75%).

## Phase 7 — Styling Architecture, Component Extraction & Dark Mode
- Created `src/styles/student.css` (imported by `src/styles.css`) with `.st-*` layout/utility classes, `.student-theme-dark`, `.student-theme-system`, and `@media print` light-mode overrides; Light mode remains the default, with Light/Dark/Auto toggle in `StudentShell.tsx` avatar menu persisted via `safeStorage`.
- Reduced `!important` declarations in `src/styles.css` from `115` to `39` (`7` in `src/styles/student.css`).
- Extracted `src/app/pages/student/components/{JoinCodeCard,TodayActionCard,CourseSummaryCard,ClassroomCourseList}.tsx`.
- Reduced inline `style={{` across `src/app/pages/student/**/*.tsx` from `329` to `64`.
- Tests: `tests/unit/student-components.test.ts`.

## Phase 8 — Accessibility & Regression Tests
- Verified `Modal` focus trap (`Tab` / `Shift+Tab`), `Escape` close, and focus restoration in `src/components/ui.tsx`.
- Added `@media (pointer: coarse)` `min-height: 44px` touch-target sizing in `src/styles/student.css`.
- Fixed `axe-core` serious findings caught by `ui_review.spec.ts`:
  - `InteractiveAcademicCalendar.tsx`: darkened Sunday label from `#64748B` to `#475569` on `#F1F5F9` for `>= 4.5:1` contrast.
  - `StudentShell.tsx`: updated avatar button `aria-label` to include visible initials (WCAG 2.5.3 `label-content-name-mismatch`).
  - `Workbench.tsx`: added `tabIndex={0}` to the scrollable `<aside>` problem statement, `aria-pressed` on the `Wrap` toggle, and matching `aria-label`s on `A-` / `A+`.
- Extended `tests/e2e/ui_review.spec.ts` to assert `scrollWidth <= innerWidth` at `320x568`, `360x640`, `375x667`, `768x1024`, and `1366x768`, and 0 serious/critical `axe-core` violations at `375x667` and `1366x768` across all 5 student routes.

---

## Bundle & Verification Summary
- `npm run typecheck`: 0 errors
- `npm run lint`: 0 problems
- `npm test`: 32/32 unit test files passed (95/95 tests)
- `npx vitest run tests/db --maxWorkers=2`: 16/16 DB test files passed (39/39 tests)
- `npm run build`: passed, release gate passed (177 files checked); lazy chunks verified (`StudentHomePage-*.js` 22.09 kB / 6.17 kB gzip, `StudentShell-*.js` 9.79 kB / 3.79 kB gzip, `proctor-runtime-*.js` 158.77 kB / 47.31 kB gzip, `CodeEditor-*.js` 669.82 kB / 233.09 kB gzip)
- `npm audit --audit-level=moderate`: 0 vulnerabilities
- Playwright (`ui_review.spec.ts`, `student_states.spec.ts`, `bootstrap.spec.ts`): 3/3 passed (0 overflow across 320px–1366px; 0 serious/critical axe violations at 375px & 1366px)
