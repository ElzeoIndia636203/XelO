# Security & Privacy

## Threat Model & Rule-04 Controls Review

| Control | Status | Evidence |
|---|---|---|
| **Access Control (A01)** | Pass | RLS enabled on every table (`0002`–`0099`); `SECURITY DEFINER` helpers (`me()`, `my_role()`, `my_institution()`, `can_read_course()`) with `search_path = public`; least-privilege `profiles`, `invites`, `approvals`, and `subscription_requests` scoping plus column-level `SELECT` restrictions on `phone` and `whatsapp_opt_in` (`0091`); `anon` revoked from all public functions, tables, views, and sequences (`0096`–`0097`); `proctor` storage scoped by institution & course with 200-object cap (`0095`); students blocked from hidden tests, bank answers, class answer keys, reference solutions, and peer rows; `authorize_run` restricted to `service_role`. |
| **Authentication (A07)** | Pass (MFA gradual rollout via `app_security_config`) | No password fields; OAuth + OTP (`shouldCreateUser: false`) with atomic attempt cap, single-consume replay protection, IP rate limits, Turnstile bot verification (`preflight-sign-in`, `login-otp`), and 2-digit number matching (`0087`, `0097`); `VITE_ALLOWED_DOMAINS` + DB `auth.users` sign-up gate trigger. Staff TOTP MFA (`require_aal2()`) available via `/app/mfa` and `app_security_config.mfa_required_roles` (`0099`). Server-side session time-box (`43200` s) and inactivity timeout (`28800` s) configured in Supabase Pro Auth per `DEPLOY.md` §3. |
| **Injection & XSS (A05)** | Pass | Parameterized Supabase queries only; `.eq()` on lowercased emails (no `.ilike()` on user input); zero `dangerouslySetInnerHTML` on user/AI data; `https://` URL CHECK on `class_items.url` and client protocol guard (`isSafeHttpUrl`); Judge0 receives base64-encoded code; no shell command interpolation. |
| **Supply Chain (A03)** | Pass | Exact pinned versions in `package.json` (`@supabase/supabase-js@2.119.2`) + `package-lock.json`; `npm audit --audit-level=moderate` = 0 vulnerabilities; Edge imports pinned (`npm:zod@3.24.2`, `npm:@supabase/supabase-js@2.49.4`); fonts and MediaPipe wasm self-hosted; CI workflow runs `npm audit`, `gitleaks`, and `osv-scanner`. |
| **Headers & CSP** | Pass (local) / Pending staging grade | `public/_headers` sets HSTS (`includeSubDomains`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Opener-Policy: same-origin`, `X-Frame-Options: DENY`, per-path CSP (`/` strict vs `/app/*` with `'wasm-unsafe-eval'`, Supabase `connect-src`, and Turnstile `https://challenges.cloudflare.com`), and per-path `Permissions-Policy` (camera/mic/display-capture allowed only on `/app/*`). |
| **Edge Functions** | Pass | Allowlisted `ALLOWED_ORIGINS` CORS (no default-origin fallback for disallowed origins), `withHandler` 500 JSON `{ error: 'internal_error', request_id }`, streaming `readJsonBody` caps (64 KB default, 128 KB `run-code`/`send-invites`, 256 KB `ai-generate`), `fetchWithTimeout` on all outbound calls (Judge0 15s + circuit breaker, LLM 60s, Brevo/WhatsApp 10s), atomic `rate_limit_hit` (`0094`), token-based `verify-lab-file` (`0097`), and hidden test inputs/outputs never returned. |
| **Errors & Audit (A09, A10)** | Pass | UI displays mapped messages from `src/lib/errors.ts`; append-only `audit_log` (`trg_audit_log_immutable`, `REVOKE UPDATE, DELETE` from `PUBLIC, anon, authenticated`) records sign-up, approvals/returns, mark inputs, exam events, admin actions, role/email/phone changes, MFA enrollment, proctor purges, and exports. |
| **Exam Integrity** | Pass (client-side proctor vision) | Server-side deadlines enforced for both end-sem (`exam_papers.deadline`) and instant tests (`instant_test_deadline()`, `0086`), attendance-gated `start_exam`, remaining-time deadline for late arrivals, `end_assessment` autosubmit, 3-warning flag (`flagged = true`, never auto-terminates), and flag review gate before `add_assessment_to_file`. Proctor vision (MediaPipe FaceDetector) and tab/fullscreen/copy-paste detection run client-side in the browser and log timestamped events/snapshots. |
| **Release Gate** | Pass | `scripts/postbuild-check.mjs` fails build on secret patterns, `superadmin@elzeo.in` seed leaks, source maps, >25 MiB files, inline `<script>`, missing `_headers`/security headers/CSP directives, conflicting/missing `Permissions-Policy`, or missing `robots.txt`/`sitemap.xml`. |

## Privacy & Data Retention (DPDP Act 2023)
- **Hosting region:** `ap-south-1` (Mumbai, India) on Supabase + Cloudflare Pages edge network.
- Minimum PII collected (`full_name`, institutional `email`, `roll_no`, academic records).
- No continuous video recording during proctored exams; only proctor event metadata and event snapshots stored in the private `proctor` bucket, purged **90 days** after results are finalized by `purge-proctor-media`.

## Reporting Vulnerabilities
- Report security issues privately to `security@elzeo.in` (Elzeo Future Technologies Pvt Ltd) with reproduction steps, affected URL/function, and impact.
- Do not open public GitHub issues for undisclosed vulnerabilities. We acknowledge reports within 24 hours and target remediation within 72 hours for critical/high findings.

## Secret Rotation Procedure
1. **Supabase keys (`SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_ANON_KEY`):** Rotate in Supabase Dashboard → Project Settings → API; update Supabase Edge Secrets (`supabase secrets set`), Cloudflare Pages environment variables, and trigger a fresh Pages build.
2. **Brevo (`BREVO_API_KEY`):** Generate a new SMTP/API key in Brevo, update `supabase secrets set BREVO_API_KEY=...`, verify `send-notification-email`, and revoke the old key.
3. **WhatsApp (`WHATSAPP_TOKEN`, `OPENWA_API_KEY`):** Issue a new token in Meta Business / OpenWA, update `supabase secrets set`, verify `send-whatsapp`, and revoke the old token.
4. **Judge0 (`JUDGE0_API_KEY`):** Rotate the token on the Judge0 host / RapidAPI, update `supabase secrets set JUDGE0_API_KEY=...`, and verify `run-code`.
5. **Web Push VAPID (`VAPID_PRIVATE_KEY`, `VITE_VAPID_PUBLIC_KEY`):** Generate a new VAPID keypair (`npx web-push generate-vapid-keys`), update Supabase secrets + Cloudflare Pages env, and redeploy (clients automatically re-subscribe).
6. **Turnstile (`TURNSTILE_SECRET_KEY`, `VITE_TURNSTILE_SITE_KEY`):** Rotate in Cloudflare Turnstile dashboard, update Supabase secrets + Cloudflare Pages env, and redeploy.
7. **Webhook / Cron secret (`NOTIFICATION_WEBHOOK_SECRET`):** Generate a 32-byte random hex secret, update `supabase secrets set` and DB/scheduler headers together.

## Incident Response Checklist & CERT-In Reminder
1. **Contain:** Rotate compromised secrets (above), revoke affected user sessions (`revoke_user_sessions`), disable compromised accounts (`admin_set_active(..., false)`), or tighten `MFA_REQUIRED_ROLES`.
2. **Preserve:** Export relevant `audit_log`, Supabase Edge Function logs, and Cloudflare logs before making destructive changes.
3. **Notify (CERT-In):** Report any cyber security incident within **6 hours** of noticing or being brought to notice, in accordance with CERT-In directions (28 April 2022), and notify affected institution admins / DPDP contacts as required.
4. **Remediate & Verify:** Patch root cause, add regression tests, run `scripts/security-smoke.mjs` against staging, and document post-mortem.
