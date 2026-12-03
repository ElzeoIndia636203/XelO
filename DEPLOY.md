# Deployment Guide — XeIO v1.0.0

Production deployment runbook for **Supabase** + **Cloudflare Pages**.

## 1. Supabase Project
1. Create a Supabase project in an **India region** (`ap-south-1`, Mumbai) on the **Pro** plan.
2. Enable the **Supavisor** connection pooler (transaction mode).

## 2. Database Migrations
Apply migrations `0001` through `0020` in order:
```bash
supabase link --project-ref <project-ref>
supabase db push
```

## 3. Authentication Providers & URLs
1. Enable **Google** and **Azure** OAuth providers in Supabase Auth.
2. Configure **Site URL** (`https://<your-domain>/app`) and **Redirect URLs** (`https://<your-domain>/app/**`).
3. Ensure email OTP / magic link templates are configured and sign-ups remain gated (`shouldCreateUser: false` on client + `auth.users` trigger on DB).
4. **Server-Enforced Session Limits (Supabase Pro — Authentication → Sessions):**
   - **Time-box user sessions:** `12 hours` (`43200` seconds) — enforces maximum 12-hour session lifetime on the server (including students).
   - **Inactivity timeout:** `8 hours` (`28800` seconds) — enforces 8-hour idle timeout on the server for staff and inactive sessions.
   - **Refresh token reuse detection / rotation:** Enabled (default).
   - *(Client-side idle/session timers in `src/lib/session.tsx` serve as UX convenience only; Supabase Auth enforces these limits server-side.)*

## 4. Storage Buckets
Verify private buckets created by migrations `0013` and `0018`:
- `class-files` (private, 20 MiB limit)
- `proctor` (private, 5 MiB limit, configure 90-day lifecycle cleanup)

## 5. Realtime
Enable Postgres Realtime replication on:
- `notifications`
- `submissions`

## 6. Edge Functions
Deploy Edge functions (`verify_jwt = false` ONLY for `calendar`, `login-otp`, `verify-lab-file`, and `preflight-sign-in`; all others enforce JWT verification):
```bash
supabase functions deploy ai-generate
supabase functions deploy purge-proctor-media
supabase functions deploy run-code
supabase functions deploy send-invites
supabase functions deploy send-notification-email
supabase functions deploy send-notification-whatsapp
supabase functions deploy send-push
supabase functions deploy send-whatsapp
supabase functions deploy update-course-student
supabase functions deploy validate-question
supabase functions deploy calendar --no-verify-jwt
supabase functions deploy login-otp --no-verify-jwt
supabase functions deploy verify-lab-file --no-verify-jwt
supabase functions deploy preflight-sign-in --no-verify-jwt
```

## 7. Supabase Function Secrets
Set secrets in Supabase (`supabase secrets set ...`):
- `ALLOWED_ORIGINS=https://<your-domain>`
- `SITE_URL=https://<your-domain>`
- `JUDGE0_URL`
- `JUDGE0_API_KEY`
- `JUDGE0_AUTH_HEADER` (e.g. `X-Auth-Token`)
- `ANTHROPIC_API_KEY` (or chosen LLM provider key)
- `AI_MODEL`

## 8. Judge0
- Use Judge0 Cloud or self-hosted Judge0 CE/Extra.
- If self-hosting on Linux, ensure **`cgroup v1`** is enabled for Isolate sandboxed execution.

## 9. Cloudflare Pages
1. Connect the repository to **Cloudflare Pages**.
2. **Build command:** `npm run build`
3. **Build output directory:** `dist`
4. Set environment variables:
   - `VITE_SITE_URL=https://<your-domain>`
   - `VITE_SUPABASE_URL=https://<project-ref>.supabase.co`
   - `VITE_SUPABASE_ANON_KEY=<anon-key>`
   - `VITE_ALLOWED_DOMAINS=sanjivani.edu.in`
   - `VITE_TURNSTILE_SITE_KEY=<turnstile-site-key>`
5. Verify `public/_headers` and `public/_redirects` are active in `dist/` and check header grades on `securityheaders.com` and Mozilla Observatory.

## 10. Staging Security Smoke Test (STAGING ONLY)
Run `scripts/security-smoke.mjs` **against staging only** (never run `--burst` against production):
```bash
SUPABASE_URL=https://<staging-ref>.supabase.co \
SUPABASE_ANON_KEY=<staging-anon-key> \
node scripts/security-smoke.mjs --burst
```

## 10. Custom Domain
Bind your custom domain in Cloudflare Pages with Full (strict) TLS and HSTS enabled.

## 11. First Super Admin Seed
Insert the initial Elzeo super admin invite in SQL Editor before first sign-in:
```sql
INSERT INTO invites (email, institution_id, role, full_name)
VALUES ('admin@elzeo.in', NULL, 'super_admin', 'Elzeo Admin');
```

## 12. Pre-Exam Checklist
1. Place `blaze_face_short_range.tflite` in `vendor-assets/` and run `node scripts/copy-vendor.mjs` before building so `/models/blaze_face_short_range.tflite` is self-hosted.
2. Perform a live end-to-end **real-webcam face detection check** on `/app/student/endsem` (S8).
3. Configure **Safe Exam Browser (SEB)** profile pointing to `https://<your-domain>/app/student/endsem` for lab machines.

## 13. WhatsApp (Meta Cloud API & OpenWA Fallback)
Set `WHATSAPP_PROVIDER_ORDER=openwa,meta` (or `meta,openwa`) in Supabase function secrets.

### Meta Cloud API Requirements
- **Permanent System User Token:** Do **not** use the 24-hour temporary token from the Meta App Dashboard. Create a **System User** in Meta Business Suite, assign the WhatsApp Business Account with `whatsapp_business_messaging`, and generate a non-expiring System User token for `WHATSAPP_TOKEN`.
- **Template Approval:** OTPs sent outside an open user conversation require a Meta-approved template (`WHATSAPP_OTP_TEMPLATE`).
  - Set `WHATSAPP_OTP_TEMPLATE_CATEGORY=authentication` for Authentication templates (XeIO automatically includes both the `body` parameter and the required `button` `sub_type: "url"`, `index: "0"` component).
  - Set `WHATSAPP_OTP_TEMPLATE_CATEGORY=utility` for Utility templates (body parameter only).
  - Set `WHATSAPP_OTP_TEMPLATE_LANG` (default `en`).
- **Test-Number Recipient Limits:** Meta's sandbox test phone number can only message up to **5 pre-verified recipient numbers** added in the App Dashboard. Switch to a registered business phone number before pilot rollout.
- **24-Hour Messaging Window:** Free-form text messages (`send-notification-whatsapp` without a template) only succeed if the student messaged the business number within the last 24 hours. Outside the 24-hour window, Meta rejects free-form text (`131047`) unless a pre-approved template is used.
