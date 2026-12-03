# Changelog — Instant Coding Test Student Flow Fixes

## Database Migrations
- `0100_instant_test_server_progress.sql`: Added server-owned `current_idx`, `locked_idx`, `question_started_at`, `pretest_draft` on `instant_test_attempts`; `validate_instant_test_durations` trigger; `instant_question_durations`, `advance_expired_instant_questions`, `student_lock_instant_question`, `record_instant_submission`, optional `pg_cron` `auto_submit_expired_instant_attempts`; updated `student_get_instant_attempt` (returns `server_now`, `progress`, `pretest_draft`, sanitized `proctor_config`) and `student_save_instant_draft` (non-throwing `{ saved, reason }` with 5s grace).
- `0101_instant_pretest_draft.sql`: Added `student_save_instant_pretest_draft` RPC (owner-only, rejected after submit).
- `0102_instant_join_profile_sync.sql`: Updated `student_request_join_instant_test` to read `roll_no`/`full_name` from `profiles` (prompting once via `roll_no_required` if empty) and added `instant_test_participants` & `instant_tests` to `supabase_realtime`.

## Edge Functions & Errors
- `supabase/functions/run-code/index.ts`: Instant branch now calls `advance_expired_instant_questions`, enforces `question_locked` / `question_time_over` (10s grace), and records submissions atomically via `record_instant_submission`.
- `src/lib/errors.ts`: Added friendly messages for `duration_too_short_for_questions`, `question_locked`, `question_time_over`, `cannot_skip_question`, and `roll_no_required`.

## Frontend & Tests
- `src/lib/logic/instantProgress.ts`: Pure server-clock-offset and progress derivation helpers (`tests/unit/instant-progress.test.ts`).
- `src/components/QuestionTimer.tsx`: Memoized 1s countdown component isolating timer ticks from `Workbench` (`tests/unit/instant-timer-perf.test.tsx`).
- `src/components/Workbench.tsx`: Added `WorkbenchHandle` (`submitQuestionById`, `flushDraft`), `timerSlot`, `exitLabel`, and 2s-debounce/10s-max autosave with `sessionStorage` backup and lifecycle flushes.
- `src/components/ProctorBar.tsx` & `src/lib/proctor-engine.ts`: Added connection-lost indicator after >3 consecutive flush failures or >30s queue age.
- `src/app/pages/student/StudentInstantTestPage.tsx` & `StudentHomePage.tsx`: Single-flight `finishQuestion`, one-shot first-warning tracking (`lastSeenWarningRef`), camera/mic re-check in hold overlay, exit confirmation, retryable submit/offline banners, pre-test draft + confirm, attendance Realtime + 10s poll, and one-time Roll No prompt.
- Tests: `tests/unit/instant-test-repro.test.tsx` (8/8), `tests/db/instant_server_progress.test.ts`, `tests/e2e/instant_test.spec.ts`, and `docs/instant-test-qa.md`.
