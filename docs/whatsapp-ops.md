# WhatsApp Operations Runbook (OpenWA & Meta Fallback)

> **Policy & Ban Risk Warning:** OpenWA is an unofficial WhatsApp Web automation gateway. Using it violates WhatsApp's Terms of Service and **can get the linked phone number temporarily or permanently banned**.
>
> **Recommendation:** Use the **official Meta WhatsApp Cloud API** or a dedicated **OTP provider (MSG91, Twilio Verify, or Gupshup)** for login OTPs, and reserve OpenWA only for non-critical notifications. *(Current production choice: OpenWA primary for both OTPs and notifications, with Meta Cloud API automatic fallback via `WHATSAPP_PROVIDER_ORDER=openwa,meta`.)*

---

## 1. Hosting & Runtime Requirements

- **No sleeping free tier:** Do **not** host OpenWA on free tiers that sleep on inactivity (Render free, Railway trial sleep, etc.). A sleeping container drops the WhatsApp Web socket and disconnects the session.
- **Persistent volume:** Always mount a persistent Docker volume for session credentials (see `docker-compose.openwa.example.yml`). Without it, every container restart forces a new QR scan.
- **Restart policy:** Use `restart: unless-stopped` and a Docker `healthcheck` probing the session status endpoint.
- **Dedicated SIM & phone:**
  - Use a dedicated SIM card exclusively for XeIO (never a personal or faculty number).
  - Keep the linked phone powered on, connected to stable Wi-Fi/mobile data, and exempt WhatsApp from aggressive battery optimization.

---

## 2. Checking Session Status

Query the session status endpoint (`OPENWA_URL`, `OPENWA_SESSION`, `OPENWA_API_KEY`):

```bash
curl -sS -H "x-api-key: $OPENWA_API_KEY" \
  "$OPENWA_URL/api/sessions/$OPENWA_SESSION"
```

Expected healthy response:
```json
{ "name": "default", "status": "WORKING" }
```
(`WORKING` or `CONNECTED` means ready to send.)

Unhealthy states:
- `SCAN_QR_CODE`: Session logged out; re-link via QR.
- `STOPPED` / `FAILED`: Attempt restart:
  ```bash
  curl -sS -X POST -H "x-api-key: $OPENWA_API_KEY" \
    "$OPENWA_URL/api/sessions/$OPENWA_SESSION/start"
  ```

The `whatsapp-health` edge function runs every 5 minutes (via `pg_cron` + `pg_net` when installed, or external cron), records failures in `public.whatsapp_health`, attempts automatic `/start`, alerts super admins (email via Brevo + in-app notification, max 1/hour), and hides the WhatsApp OTP button on `/app/login` when all configured providers are degraded.

---

## 3. Re-Linking by QR Code

1. Start or restart the session if stopped:
   ```bash
   curl -sS -X POST -H "x-api-key: $OPENWA_API_KEY" \
     "$OPENWA_URL/api/sessions/$OPENWA_SESSION/start"
   ```
2. Fetch the QR image from the gateway (`GET $OPENWA_URL/api/$OPENWA_SESSION/auth/qr` or OpenWA dashboard).
3. On the dedicated XeIO phone: open **WhatsApp → Linked Devices → Link a Device** and scan the QR code.
4. Re-run the status check until `"status": "WORKING"` is returned.
5. Verify in **Super Admin → WhatsApp gateway health** that status resets to `healthy` on the next 5-minute check or test send.

---

## 4. Rotating `OPENWA_API_KEY`

1. Generate a strong random key (at least 32 bytes hex/base64).
2. Update `OPENWA_API_KEY` in the OpenWA container `.env` and recreate the container (`docker compose up -d`).
3. Immediately update the Supabase Edge Function secret:
   ```bash
   supabase secrets set OPENWA_API_KEY="<new-key>"
   ```
4. Trigger `whatsapp-health` or check Super Admin to confirm `200 OK` (no `401 unauthorized`).
