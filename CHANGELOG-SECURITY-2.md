# Security Hardening & Resilience Changelog (Phases 0–8)

All changes were implemented and verified locally. **No remote deploys, pushes, or live Supabase migrations were executed.**

---

## Phase 0 — Verification of Earlier Security Fixes & Leftovers
- **Verified Fixed:** `login-otp` (`0087_login_otp_hardening.sql`), `update-course-student` (`0088_faculty_student_edit_hardening.sql`), server-side instant test deadlines (`0086_instant_test_server_deadline.sql`, `StudentInstantTestPage.tsx`), narrowed RLS on `profiles`/`invites`/`approvals`/`subscription_requests` (`0091_least_privilege_rls.sql`), and `supabase/.temp/` removal/gitignore.
- **Leftovers Fixed:**
  - `supabase/functions/send-whatsapp/index.ts`: added `prof.active` check and `check_push_rate_limit` on `kind === 'otp'`; added `validateSafeAppPath` for `link`, `check_push_rate_limit`, and `filter_push_target_users` course/institution scoping on `kind === 'critical_notification'`.
  - `supabase/functions/run-code/index.ts`: selected and enforced `ended_reason` on `instant_test_attempts` (alongside `submitted_at`).

---

## Phase 1 — Shared Hardening Infrastructure
- **Migration:** `supabase/migrations/0094_rate_limits.sql` (`public.rate_limits` with RLS enabled and no policies, atomic `rate_limit_hit()`, `cleanup_rate_limits()`, optional `pg_cron` hourly schedule).
- **Files:**
  - `supabase/functions/_shared/rate-limit.ts` (`extractClientIpFromHeaders`, `buildRateLimitKey`, `checkRateLimit` — fail-closed for unauthenticated endpoints, fail-open with warning for authenticated endpoints).
  - `supabase/functions/_shared/http.ts` (`withHandler`, streaming + `Content-Length` `readJsonBody`, `fetchWithTimeout`, strict `corsHeaders` omitting `Access-Control-Allow-Origin` for disallowed origins).
  - Applied `withHandler` and `readJsonBody` to all 11 edge functions (`run-code` 128 KB, `ai-generate` 256 KB, `send-invites` 128 KB, others 64 KB, `calendar` GET) and `fetchWithTimeout` to Judge0 (15s), LLM (60s), Brevo (10s), and WhatsApp (10s).
- **Tests:** `tests/db/rate_limits.test.ts`, `tests/unit/edge-http-rate.test.ts`.

---

## Phase 2 — Proctoring Images
- **Confirmed path format:** `<student_uid>/...` (`0019_endsem_access.sql`).
- **Migration:** `supabase/migrations/0095_proctor_storage_hardening.sql` (`can_read_proctor_object`, `can_upload_proctor_object` with active proctored attempt check and 200-object cap, `get_proctor_purge_candidates(90)`, `proctor` bucket MIME restriction to `image/jpeg`, `image/png`, `image/webp` at 5 MB, and updated `storage.objects` policies).
- **Edge Function:** `supabase/functions/purge-proctor-media/index.ts` (scheduled 90-day post-finalization purge via Storage API `.remove()` + `audit_log` entry + `cleanup_rate_limits`).
- **Tests:** `tests/db/proctor_storage.test.ts`.

---

## Phase 3 — Function, View & Table Exposure Lockdown
- **Migration:** `supabase/migrations/0096_function_view_table_lockdown.sql`:
  - Scoped `live_lab_stats(uuid[])` to overseen/taught courses; revoked from `PUBLIC`/`anon`.
  - Hardened `effective_roles(uuid)` and `has_role(user_role, uuid)` to block querying other users' roles unless `service_role` or `super_admin`.
  - Set `dept_question_titles` to `security_invoker = true`, `service_role` SELECT only.
  - Revoked `PUBLIC`/`anon` `EXECUTE` on all public functions (except temporary Phase 3 allowlist `preflight_sign_in`, `verify_lab_file`, revoked in Phase 4), revoked all `anon` privileges on tables/views/sequences, and locked `ALTER DEFAULT PRIVILEGES`.
- **Pre-lockdown Inventory (`freshDb()`):**
  - **Relations (`tables/views/sequences`) with `anon` privileges:** `0` (`EXPOSED_RELS_COUNT=0` in PGlite).
  - **Functions in `public` executable by `PUBLIC` or `anon`:** `197` functions (`EXPOSED_FUNCS_COUNT=197`, covering `activate_assessment` through `verify_lab_file`, including trigger functions, RLS helpers, and RPCs). Post-Phase 4 `anon` executable functions in `public`: **`0` (`[]`)**.
- **Tests:** `tests/db/exposure_lockdown.test.ts`.

---

## Phase 4 — Public Endpoints (`verify-lab-file` & `preflight-sign-in`)
- **Migration:** `supabase/migrations/0097_phase4_public_endpoints.sql` (`lab_file_verifications`, `issue_lab_file_verification`, `revoke_lab_file_verifications`, and `REVOKE EXECUTE` on `verify_lab_file(uuid,uuid)` and `preflight_sign_in(text)` from `PUBLIC`, `anon`, `authenticated`).
- **Edge Functions & Shared:**
  - `supabase/functions/verify-lab-file/index.ts` (30 req/10 min/IP, token-hash lookup, masks student name to first name + last initial, hides `roll_no` and `attendance_pct`).
  - `supabase/functions/preflight-sign-in/index.ts` (IP + email-hash rate limits, Turnstile verification, uniform generic unavailable response).
  - `supabase/functions/_shared/turnstile.ts` & `supabase/functions/_shared/verify.ts`; Turnstile + rate limit also wired into `login-otp`.
- **Frontend & CSP:**
  - `src/components/TurnstileWidget.tsx`, `src/app/pages/LoginPage.tsx`, `src/app/pages/PublicVerifyPage.tsx` (`?t=<token>`, outdated message for legacy `/verify/:courseId/:studentId` links), `src/app/pages/student/StudentLabFilePage.tsx` (32-byte base64url token QR + staff revoke button), `src/lib/logic/qr.ts`, `public/_headers`, `scripts/postbuild-check.mjs`.
- **Tests:** `tests/unit/phase4-public-endpoints.test.ts`, updated `tests/db/classroom_reports.test.ts`, `tests/db/foundation.test.ts`, `tests/db/exposure_lockdown.test.ts`.

---

## Phase 5 — Abuse & Crash Resilience
- **Migration:** `supabase/migrations/0098_timeouts_and_storage_safety.sql` (`statement_timeout` 3s `anon` / 8s `authenticated`, `idle_in_transaction_session_timeout` 15s, `import_roster` 30s, `class-files` allowed MIME types).
- **Files:**
  - `supabase/functions/_shared/judge0.ts` & `supabase/functions/run-code/index.ts`: `wall_time_limit: 5`, `max_processes_and_or_threads: 64`, `stack_limit: 65536`, 2 retries with jittered backoff, concurrency cap of 3 (`runCasesWithConcurrency`), 5-failure/30s circuit breaker returning `503 judge_unavailable` (no pending submission stored).
  - `src/lib/errors.ts`, `src/lib/logic/domain.ts` (`isSafeHttpUrl`), `src/app/pages/faculty/ClassroomStep.tsx`, `src/app/pages/student/StudentClassroomPage.tsx`, `src/app/pages/faculty/AssessmentsStep.tsx` (`.limit()` caps).
  - Phase 1 `checkRateLimit` applied to `send-invites`, `ai-generate`, `calendar`, `send-notification-email`, `send-notification-whatsapp`, and `run-code`.
- **Tests:** `tests/unit/phase5-resilience.test.ts`.

---

## Phase 6 — Staff MFA, Audit Integrity & Config
- **Migration:** `supabase/migrations/0099_mfa_and_audit_integrity.sql` (`app_security_config`, `require_aal2()`, `set_mfa_required_roles()`, `audit_client_event()`, `require_aal2()` added to `admin_set_active`, `admin_assign_roles`, `set_min_attendance`, `decide_assessment`, `schedule_assessment`, `decide_final_marks`; `REVOKE UPDATE, DELETE ON audit_log`).
- **Frontend & Config:** `src/app/pages/MfaPage.tsx`, `/app/mfa` route in `src/app/App.tsx`, `supabase/config.toml` explicit `verify_jwt` per function (`false` only for `calendar`, `login-otp`, `verify-lab-file`, `preflight-sign-in`), `DEPLOY.md`, `scripts/postbuild-check.mjs` global security header assertions.
- **Tests:** `tests/db/mfa_and_audit.test.ts`.

---

## Phase 7 — Supply Chain & Secrets
- **Files:** `.github/workflows/security.yml`, `.github/dependabot.yml`, `.gitleaks.toml`, `package.json` (`secrets` script), `SECURITY.md` (updated hosting region to `ap-south-1` Mumbai, India, added vulnerability reporting, secret rotation procedure, and incident checklist).

---

## Phase 8 — Regression Tests & Staging Smoke Script
- **Files:** `scripts/security-smoke.mjs` (staging-only `anon` probe + `--burst` check), `tests/e2e/phase8_security.spec.ts`, `DEPLOY.md` (§10 staging smoke instructions).

---

## Open Items / Production Rollout TODOs
1. **GitHub Actions Commit SHAs:** `.github/workflows/security.yml` uses version tags (`@v4`, `@v2`, `@v1`) because commit SHAs could not be looked up offline; pin each action to its full 40-char commit SHA before merging to `main`.
2. **Cloudflare Turnstile Keys:** Configure `VITE_TURNSTILE_SITE_KEY` in Cloudflare Pages and `TURNSTILE_SECRET_KEY` + `ENVIRONMENT=production` in Supabase Secrets before production launch.
3. **Gradual MFA Rollout:** `app_security_config.mfa_required_roles` defaults to `''` so existing workflows continue uninterrupted; run `SELECT public.set_mfa_required_roles('super_admin,coe,dean,vc,hod');` after target staff enroll TOTP at `/app/mfa`.
4. **Pre-existing E2E Drift:** `tests/e2e/foundation.spec.ts` (2 tests) and `tests/e2e/classroom_reports.spec.ts` (3 tests) have pre-existing UI copy/selector drift unrelated to security changes; `phase8_security.spec.ts` and `student_states.spec.ts` pass cleanly.
