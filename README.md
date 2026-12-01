# XeIO — The AI Faculty Assistant for Programming Labs

**XeIO** is an end-to-end AI faculty assistant and Lab LMS designed and maintained by **Elzeo Future Technologies Pvt Ltd, India**. It plans, runs, evaluates, and reports programming labs — from day-one course setup to the **14-section NBA/NAAC Course File** and **CO–PO attainment**.

---

## Core Principles

- **AI drafts, people approve.** XeIO's AI (**Assist**) drafts outcomes, coding questions, test cases, and MCQ banks, but nothing AI-generated reaches a student without faculty approval. Course plans, end-sem papers, and final marks require **HOD approval**, and final marks require **CoE acceptance**.
- **One ordered workflow:** `Plan → Prepare → Run → Complete`.
- **Every mark is traceable** to a rubric line, automated test case, attendance row, or viva entry with a timestamp — never stored as arbitrary edited totals.
- **The server decides.** Every state transition is enforced by Postgres `SECURITY DEFINER` functions, Row-Level Security (RLS), and authenticated Deno Edge Functions.
- **Accreditation as a side effect:** CO–PO mapping, CO attainment (`L1`/`L2`/`L3`), and the 14-section NBA/NAAC course file are generated automatically as the lab runs.

---

## Role-Based Portals

Single sign-in (`/app/login`) with invite-only onboarding and automatic role routing:

| Role | Scope | Home Route |
|---|---|---|
| `super_admin` | All institutions (users, subscriptions, AI credits, audit) | `/app/admin` |
| `vc`, `coe` | University-wide monitoring, eligibility & final marks acceptance | `/app/oversight` |
| `dean` | School-level oversight across departments | `/app/oversight` |
| `hod` | Department KPIs, approval queues, live labs, at-risk students | `/app/hod` |
| `faculty` | Course setup, batches, AI prep, live monitor, viva, reports | `/app/faculty` |
| `student` | Lab check-in, coding IDE, pre/post tests, classroom, lab file | `/app/student` |

---

## Key Capabilities

### 1. Plan & Batch Management
- Course outcomes (COs), CO–PO mapping, and 50-mark session rubric (Attendance 10, Pre-test 5, Post-test 5, Visible 10, Hidden 10, Viva 10 — reported `/100`).
- Automated batch splitting (`≤ 65` students per batch) sorted by PRN last 4 digits, CSV/XLSX roster import, batch transfers, and inline student detail/email editing.
- Interactive academic calendar with lab schedules, holidays, and meeting requests.

### 2. Prepare (AI Assist + Sandbox Validation)
- **Assist** drafts 4 coding candidates per session (2 visible + 3 hidden tests + reference solutions); faculty picks 2.
- Every question's reference solution is validated against Judge0 across all allowed languages (`C`, `C++`, `Java`, `Python`, `Rust`, `Go`) before approval.
- Non-overlapping Pre-test and Post-test MCQ banks (`15 Easy + 15 Medium + 15 Hard` each).

### 3. Run (Live Lab & Instant Coding Tests)
- **Pre-test** (`2E + 2M + 1H`, single attempt) closes automatically when attendance starts the lab.
- **Full-screen Student Coding IDE** powered by CodeMirror 6 with Judge0 execution, autosave, and hidden test cases kept strictly server-side.
- **Post-test** (`1E + 2M + 2H`) unlocks only when all hidden tests of both lab questions pass, closing at `23:59 IST`.
- **Faculty Live Monitor** with real-time student progress, instant hints, slow-learner alerts, and viva grading.
- **Instant Coding Tests** with join-code approvals, live proctoring, reset/terminate controls, and marks finalization.

### 4. End-Sem Practicals & Accreditation Reports
- Strict 6-stage state machine per batch (`Rules → Generate 40 / Approve 30 → HOD Approval → Schedule → Attendance-gated Proctored Exam → Marks & Attainment`).
- Privacy-first browser proctoring using self-hosted **MediaPipe FaceDetector** WASM (event snapshots only, no continuous video), fullscreen lockdown, and server-side deadline clock.
- Printable student lab files with **QR verification** (`/verify/...`) and the **14-section NBA/NAAC Course File**.

### 5. Multi-Channel Real-Time Notifications
- **In-App Bell & Realtime:** Instant alerts for lab start, schedule updates, attendance, post-test unlock, hints, viva, classroom items, test results, end-sem, and published marks.
- **Email:** Automated transactional HTML emails via Brevo (`send-notification-email` DB webhook) + Supabase Auth sign-in/invite emails.
- **WhatsApp:** Automated alerts for opted-in users via OpenWA or Meta WhatsApp Cloud API (`send-notification-whatsapp` DB webhook) + 2-minute action OTPs (`send-whatsapp`).
- **Web Push & ICS Calendar Feed:** Browser push (`send-push`) and tokenized personal `.ics` feed (`calendar`).

---

## Tech Stack

- **Frontend:** Vite, React 19, TypeScript (strict), React Router v7 (`/` static landing + `/app/*` SPA)
- **Editor, Vision & Docs:** CodeMirror 6, `@mediapipe/tasks-vision` (self-hosted WASM/model), `pdfjs-dist`, `qrcode-generator`, `read-excel-file`, `@fontsource/ibm-plex-*`
- **Backend:** Supabase (Postgres + RLS, `SECURITY DEFINER` workflows, Auth, Storage, Realtime, Deno Edge Functions)
- **Execution & AI:** Judge0 CE + LLM JSON generation via Edge Functions
- **Hosting & Security:** Cloudflare Pages (`public/_headers` with strict per-path CSP, `public/_redirects`)

---

## Repository Map

```text
src/
  landing/            Static marketing landing page
  app/                /app SPA, role portals (admin, faculty, hod, oversight, student)
  components/         Shared UI kit, CodeEditor, NotificationBell, InteractiveAcademicCalendar
  lib/                Supabase client helpers, session, error mapping, pure logic (src/lib/logic/)
  proctor/            Browser MediaPipe face detector & exam lockdown runtime
supabase/
  migrations/         Ordered Postgres schema, RLS, guards & workflows (0001–0085+)
  functions/          Deno Edge Functions:
                        ai-generate, calendar, login-otp, run-code, send-invites,
                        send-notification-email, send-notification-whatsapp,
                        send-push, send-whatsapp, update-course-student, validate-question
tests/
  unit/               Vitest unit tests (pure logic & edge helpers)
  db/                 PGlite database, RLS & workflow tests
  e2e/                Playwright end-to-end & axe accessibility tests
scripts/              Vendor copy, postbuild release gate, UI screen checks
docs/                 PRD, UI canvas references, screens checklist, architecture decisions
```

---

## Local Development

```bash
npm ci
cp .env.example .env   # Fill VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_SITE_URL, VITE_ALLOWED_DOMAINS
supabase start
npm run dev
```

---

## Verification & Quality Gate

```bash
npm run typecheck       # TypeScript strict check (tsc --noEmit)
npm run lint            # ESLint (typescript-eslint, react-hooks, security)
npm test                # Vitest unit tests (tests/unit)
npm run test:db         # PGlite DB + RLS workflow tests (tests/db)
npm run build           # Vendor copy + build + release gate (scripts/postbuild-check.mjs)
npm run test:e2e        # Playwright E2E + axe accessibility tests
npm run audit           # npm audit --audit-level=moderate
npm run check           # Runs all of the above
```

---

## Security & Privacy

- **Row-Level Security** enabled on all tables; hidden test cases, bank answers, and reference solutions are never readable by students.
- **Append-only `audit_log`** for sign-ups, approvals, mark entries, exam events, and admin/roster changes.
- **Per-path CSP** in `public/_headers` + build-time release gate (`scripts/postbuild-check.mjs`) blocking secrets, source maps, or inline scripts in `dist/`.
- **DPDP Act 2023 aligned:** India-region hosting, invite-only access, and no continuous proctoring video storage.

---

Built by **Elzeo Future Technologies Pvt Ltd, India**.
