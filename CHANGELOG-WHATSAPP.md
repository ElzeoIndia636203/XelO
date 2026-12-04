# Changelog — WhatsApp Reliability, Health & Fallback

## Decisions Confirmed
1. **OpenWA session status:** `GET /api/sessions/{session}` returning `{ status: 'WORKING' | 'CONNECTED' }` (and `POST /api/sessions/{session}/start` for auto-restart).
2. **Health check schedule:** `pg_cron` + `pg_net` every 5 minutes (guarded when extensions/settings exist, with external cron fallback).
3. **Production direction:** Keep OpenWA for both OTPs and notifications with Meta Cloud API automatic fallback (`WHATSAPP_PROVIDER_ORDER=openwa,meta`).

## Migrations
- `supabase/migrations/0103_whatsapp_health.sql`: Added `whatsapp_health` table (RLS: `super_admin` read-only), `record_whatsapp_send_result` (3-failure degraded threshold, success reset), `mark_whatsapp_alert_sent` (1/hour atomic throttle), `whatsapp_is_available`, and guarded 5-minute `pg_cron` + `pg_net` schedule for `whatsapp-health`.

## Backend & Edge Functions
- `supabase/functions/_shared/whatsapp.ts`: Structured `{ ok, status, provider, reason, retryable }` return; E.164 normalization (`normalizeWhatsappPhone`) + masking (`maskPhone`); OpenWA & Meta error classification; masked server-side failure logging with `requestId` and 200-char body cap; `WHATSAPP_PROVIDER_ORDER` fallback; 1x timeout/5xx retry with jitter inside 15s total budget; Meta `authentication` template button component (`sub_type: 'url'`, `index: '0'`) + `WHATSAPP_OTP_TEMPLATE_LANG`.
- `supabase/functions/_shared/whatsappHealth.ts`: Updates `whatsapp_health` on every send and sends throttled Brevo emails + in-app `notify()` alerts to active `super_admin` users on `degraded` and `recovered` transitions.
- `supabase/functions/whatsapp-health/index.ts`: Scheduled health-check edge function probing OpenWA session status and attempting `/start` when disconnected.
- `supabase/functions/_shared/loginOtp.ts`, `supabase/functions/login-otp/index.ts`, `supabase/functions/send-whatsapp/index.ts`, `supabase/functions/send-notification-whatsapp/index.ts`: Added `whatsappReason`, conditional `cooldownSeconds` (120 only when `whatsappSent` is true, else 0), `action: 'status'` (`{ whatsappAvailable }`), and health tracking on every send.

## Frontend
- `src/app/pages/LoginPage.tsx`: Specific user messages per `whatsappReason`, no cooldown when nothing was sent, keeps the WhatsApp OTP button always visible (showing a fallback hint when `whatsappAvailable === false`), and clarifies that XeIO App OTP requires an already signed-in device.
- `src/app/pages/admin/AdminConsole.tsx`: Added **WhatsApp gateway health** status card for super admins.

## Docs & Tests
- `DEPLOY.md` (§13 Meta Cloud API requirements), `docs/whatsapp-ops.md`, `docker-compose.openwa.example.yml`.
- `tests/unit/whatsapp.test.ts`, `tests/unit/login-otp.test.ts`, `tests/db/whatsapp_health.test.ts`.
