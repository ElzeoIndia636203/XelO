# Security & Correctness Hardening Changelog

This changelog summarizes the 8-phase security and correctness hardening completed locally in the XeIO repository.

## Phase 1 — Server-side Exam Time Limits (HIGH)
- **What changed:** Enforced instant-test deadlines server-side from `instant_test_attempts.started_at + instant_tests.total_duration_minutes` (and per-question durations when `same_duration_per_q = false`). Added server deadline enforcement and automatic `submitted_at` / `ended_reason = 'time_expired'` closing in `run-code`, `student_get_instant_attempt`, `student_save_instant_draft`, `student_submit_instant_pretest`, and `student_submit_instant_test`. Removed `xeio_q_timer_*` `localStorage` timer authority from the student instant-test UI so the countdown derives from server-provided `deadline` / `remaining_seconds`.
- **Migrations added:** `supabase/migrations/0086_instant_test_server_deadline.sql`
- **Files touched:**
  - `supabase/functions/run-code/index.ts`
  - `src/app/pages/student/StudentInstantTestPage.tsx`
  - `src/lib/errors.ts`
- **Tests added:** `tests/db/instant_deadline.test.ts`, `tests/unit/instant-deadline.test.ts`

## Phase 2 — Login OTP Hardening (HIGH)
- **What changed:** Made OTP attempt counting (max 5) and OTP consumption atomic via `SELECT ... FOR UPDATE` and single-step SQL functions (`login_otp_verify_and_consume`, `login_otp_poll_and_consume`). Added 2-digit number matching (`approval_match_code`), request ID, and request timestamp to the trusted-device approval flow. Added per-IP rate limiting (`otp_ip_rate_limits` / `check_otp_ip_rate_limit`) and `(user_id, request_ip)` scoped cooldowns so attackers cannot lock out a victim across IPs. Standardized anti-enumeration responses for unknown, not-onboarded, and deactivated emails. Replaced `.ilike()` with `.eq()` on lowercased emails, and stored SHA-256 `code_hash` (clearing `display_code` on consume/expiry/lock and keeping `display_code = ''` for WhatsApp).
- **Migrations added:** `supabase/migrations/0087_login_otp_hardening.sql`
- **Files touched:**
  - `supabase/functions/_shared/loginOtp.ts`
  - `supabase/functions/login-otp/index.ts`
  - `src/components/AlertsAndOtpModal.tsx`
  - `src/components/NotificationBell.tsx`
  - `src/lib/errors.ts`
- **Tests added:** `tests/db/login_otp.test.ts`, `tests/unit/login-otp.test.ts`

## Phase 3 — Prevent Faculty Takeover of Student Accounts (HIGH)
- **What changed:** Blocked faculty from editing `email` or `phone` on activated students (`last_sign_in_at IS NOT NULL`); only `super_admin` may change an activated student's email, with verification required (removed `email_confirm: true`) and existing sessions revoked via `revoke_user_sessions`. Enforced phone uniqueness, masked old/new phone values in `audit_log` (`mask_phone_audit`), made DB updates atomic (`update_course_student_records`) with auth email rollback on failure, replaced `.ilike()` with `.eq()` on lowercased emails, and checked/restricted invite updates to the exact row.
- **Migrations added:** `supabase/migrations/0088_faculty_student_edit_hardening.sql`
- **Files touched:**
  - `supabase/functions/_shared/studentEdit.ts`
  - `supabase/functions/update-course-student/index.ts`
  - `src/lib/errors.ts`
- **Tests added:** `tests/db/update_course_student.test.ts`, `tests/unit/update-course-student.test.ts`

## Phase 4 — `run-code` Instant-Test Fixes (MEDIUM)
- **What changed:** Enforced strict `status = 'active'` check for instant tests, applied atomic 20/min/user rate limiting (`run_code_rate_limits` / `check_run_code_rate_limit`) to both `instant` and `lab/exam` branches, replaced read-modify-write answer updates with atomic `record_instant_question_submission` (`jsonb_set` under `FOR UPDATE`, recomputing `coding_score` and `final_score` while preserving `pretest_score`, `viva_score`, and `coding_override_score`), and mapped raw `authorize_run` errors to fixed error codes (`mapAuthorizeRunError`).
- **Migrations added:** `supabase/migrations/0089_run_code_instant_atomics.sql`
- **Files touched:**
  - `supabase/functions/_shared/judge.ts`
  - `supabase/functions/run-code/index.ts`
- **Tests added:** `tests/db/run_code_instant.test.ts`, `tests/unit/run-code-scoring.test.ts`

## Phase 5 — Notifications Scoping & Webhook Hardening (MEDIUM)
- **What changed:** Required active callers and institution/course-enrollment target scoping in `send-push` (`filter_push_target_users`) with a per-caller rate limit (`check_push_rate_limit`) and same-origin `/app` URL validation (`validateSafeAppPath`). Denied `send-whatsapp` when a non-`super_admin` caller has no `institution_id`. Added same-origin `/app` URL validation in `public/sw.js` before `navigate`/`openWindow`. Used constant-time comparison (`timingSafeEqual`) for `NOTIFICATION_WEBHOOK_SECRET` and `SUPABASE_SERVICE_ROLE_KEY` in `send-notification-email` and `send-notification-whatsapp`, and stopped echoing Brevo error details to callers.
- **Migrations added:** `supabase/migrations/0090_notification_scoping_and_rate_limits.sql`
- **Files touched:**
  - `supabase/functions/_shared/security.ts`
  - `supabase/functions/send-push/index.ts`
  - `supabase/functions/send-whatsapp/index.ts`
  - `supabase/functions/send-notification-email/index.ts`
  - `supabase/functions/send-notification-whatsapp/index.ts`
  - `public/sw.js`
- **Tests added:** `tests/db/notifications_scoping.test.ts`, `tests/unit/notifications-security.test.ts`

## Phase 6 — Least-Privilege Data Access (MEDIUM)
- **What changed:** Narrowed `profiles_read`, `invites_read`, `approvals_read`, and `subscription_requests_read` RLS policies so faculty only read students enrolled in courses they teach plus their own row. Revoked table-wide `SELECT` on `public.profiles` from `authenticated` and granted column-level `SELECT` excluding `phone` and `whatsapp_opt_in`; added `get_my_contact_preferences()` for self-service contact settings and updated `faculty_list_course_students` to redact `phone` and `whatsapp_opt_in` unless `is_super_admin()`. Updated frontend queries to select explicit safe columns or use the scoped RPCs.
- **Migrations added:** `supabase/migrations/0091_least_privilege_rls.sql`
- **Files touched:**
  - `src/lib/session.tsx`
  - `src/app/pages/admin/AdminConsole.tsx`
  - `src/app/pages/faculty/FacultyWorkspace.tsx`
  - `src/lib/api/report.ts`
  - `src/components/AlertsAndOtpModal.tsx`
  - `tests/db/foundation.test.ts`
- **Tests added:** `tests/db/least_privilege.test.ts`

## Phase 7 — Server-Side Session Limits (MEDIUM)
- **What changed:** Documented the required Supabase Pro Auth server-side session timebox (`43200` s / 12 h) and inactivity timeout (`28800` s / 8 h) settings in `DEPLOY.md` (§3), and marked client-side timers in `src/lib/session.tsx` as UX convenience only.
- **Files touched:**
  - `DEPLOY.md`
  - `src/lib/session.tsx`

## Phase 8 — Repository Hygiene & Config (LOW)
- **What changed:**
  - Added `supabase/.temp/` to `.gitignore` and untracked `supabase/.temp/` from the git index (`git rm -r --cached supabase/.temp`). Note: git history still contains prior commits touching `supabase/.temp/` and should be scrubbed separately if needed.
  - Replaced the hardcoded protected email in `assert_can_modify_super_admin_target` with a role/flag-based rule (`profiles.is_protected` + active `super_admin` / last-`super_admin` guard) and added `is_protected` to `guard_profiles_update()`.
  - Removed hardcoded `dev.elzeo@flyy4.com`, `xelo.dev-elzeo.workers.dev`, and `127.0.0.1:5173` fallbacks in `send-invites`, `send-notification-email`, and `send-notification-whatsapp`; all three now fail closed (`500 server_misconfigured`) when `SITE_URL`, `BREVO_SENDER_EMAIL`, or `NOTIFICATION_WEBHOOK_SECRET` is missing.
  - Added a `DO NOT APPLY TO PRODUCTION` guard header to `supabase/seed.sql` and release-gate checks in `scripts/postbuild-check.mjs` so `superadmin@elzeo.in` / seed markers never ship in `dist/`.
  - Restructured `public/_headers` so `Permissions-Policy` is defined per path (`/`, `/index.html`, `/app/*`) rather than on `/*`, and extended `scripts/postbuild-check.mjs` to fail on conflicting or missing `Permissions-Policy` rules.
  - Aligned `SECURITY.md` with reality: updated pinned `@supabase/supabase-js` edge version (`2.49.4`), hosting region (`ap-southeast-1`, Singapore, with DPDP `ap-south-1` migration note), exam-clock/rate-limit coverage, client-side proctor detection status, and Supabase Pro dependency for server-side session limits.
- **Migrations added:** `supabase/migrations/0092_phase8_protected_super_admin.sql`
- **Files touched:**
  - `.gitignore`
  - `supabase/functions/send-invites/index.ts`
  - `supabase/functions/send-notification-email/index.ts`
  - `supabase/functions/send-notification-whatsapp/index.ts`
  - `supabase/seed.sql`
  - `public/_headers`
  - `scripts/postbuild-check.mjs`
  - `SECURITY.md`
- **Tests added:** `tests/db/protected_super_admin.test.ts`
