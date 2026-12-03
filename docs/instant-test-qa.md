# Instant Coding Test — Student Flow QA Checklist

## 1. Server-Owned Progress & Deadlines
- [x] `instant_tests` validates `total_duration_minutes >= question_count` on create/update (`duration_too_short_for_questions`).
- [x] `instant_question_durations(p_test_id)` returns per-question seconds summing to `<= total_duration_minutes * 60`.
- [x] `student_lock_instant_question` enforces `auth.uid()` ownership, sequential order (`cannot_skip_question`), and idempotency (`FOR UPDATE`).
- [x] `advance_expired_instant_questions` lazily advances expired questions and auto-submits expired attempts.
- [x] `run-code` instant branch enforces 10s submit grace and calls `record_instant_submission` atomically.

## 2. Client State Machine & Timer Isolation
- [x] Timeout on Q1 submits ONLY Q1 with its own code and advances to Q2 without locking Q2 or closing the test.
- [x] Timeout on the last question awaits `submitQuestionById` before `student_submit_instant_test`.
- [x] Browser refresh during Q2 restores `activeIdx=1`, `lockedIndices={0}`, and server-synced remaining time.
- [x] `QuestionTimer` isolates 1-second ticks so `Workbench` does not re-render every second.

## 3. Proctoring Integration
- [x] `proctor_config` is delivered inside `student_get_instant_attempt` (students cannot `SELECT` from `instant_tests`).
- [x] First malpractice warning opens once on `0 -> 1` transition (`lastSeenWarningRef`), locks current question on consent, and does not submit the whole test on the last question.
- [x] 2nd consecutive breach retries `student_submit_instant_test` (3x) and shows a retry banner on failure.
- [x] Hold overlay includes "Re-check camera and microphone" + browser permission instructions.
- [x] `ProctorBar` displays `"Connection lost — retrying…"` after >3 consecutive flush failures or >30s queued events.

## 4. Submission & Save Reliability
- [x] Exit button is labeled `"Submit test and exit"` and opens an accessible confirmation dialog (`"You cannot re-enter after submitting"`).
- [x] Submission failures show `"Not submitted yet. Check your connection and retry."` with a working Retry button.
- [x] `Workbench` autosaves with 2s debounce (10s max), `sessionStorage` backup, and flushes on question change, `visibilitychange`, `pagehide`, and unmount.
- [x] Pre-test MCQs support debounced server draft persistence (`student_save_instant_pretest_draft`) and submit confirmation.

## 5. Student Flow Friction
- [x] Attendance gate auto-advances via Supabase Realtime + 10s visible-tab poll + `"Refresh status"` fallback.
- [x] `student_request_join_instant_test` syncs `roll_no`/`full_name` from `profiles` and prompts once for Roll No / PRN if empty (`roll_no_required`).
