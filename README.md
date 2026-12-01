<div align="center">
  <img src="public/brand/xeio-192.png" alt="XeIO" width="84" />
  <h1>XeIO — The AI Faculty Assistant for Programming Labs</h1>
  <p>
    <strong>Plan, run, evaluate, and report every programming lab — from course setup to the 14-section NBA/NAAC Course File.</strong>
  </p>
  <p>
    <a href="https://xelo.dev-elzeo.workers.dev">Live App</a> ·
    <a href="#product-showcase">Screenshots</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#local-development">Setup</a> ·
    <a href="#verification--quality-gate">Quality Gate</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/React-19-141413?style=flat-square&logo=react" alt="React 19" />
    <img src="https://img.shields.io/badge/TypeScript-Strict-1F5FE0?style=flat-square&logo=typescript" alt="TypeScript Strict" />
    <img src="https://img.shields.io/badge/Supabase-Postgres%20%2B%20RLS-0E5E52?style=flat-square&logo=supabase" alt="Supabase" />
    <img src="https://img.shields.io/badge/Code%20Runner-Judge0-C2410C?style=flat-square" alt="Judge0" />
    <img src="https://img.shields.io/badge/Hosting-Cloudflare%20Pages-141413?style=flat-square&logo=cloudflare" alt="Cloudflare Pages" />
  </p>
  <br />
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/elzeo-full-dark.png" />
    <img src="public/brand/elzeo-full-light.png" alt="Elzeo Future Technologies — Innovate | Transform" width="180" />
  </picture>
</div>

---

## Why XeIO?

Programming lab faculty spend most of their non-teaching time authoring lab questions, manually checking code, keeping attendance registers, and assembling NBA/NAAC accreditation files. **XeIO** replaces scattered spreadsheets and paper registers with one ordered workflow:

> **`Plan → Prepare → Run → Complete`**

- **AI drafts, people approve.** **Assist** (XeIO's AI) drafts outcomes, coding questions, test cases, and MCQ banks — nothing reaches a student without faculty approval. Course plans, end-sem papers, and final marks require **HOD approval**, and final marks require **CoE acceptance**.
- **Every mark is traceable** to a rubric line, automated test case, attendance row, or viva entry with a timestamp.
- **The server decides.** Every workflow transition is validated by Postgres `SECURITY DEFINER` functions, Row-Level Security (RLS), and Deno Edge Functions.
- **Accreditation by design.** CO–PO mapping, CO attainment (`L1`/`L2`/`L3`), and the 14-section NBA/NAAC course file are generated automatically as a side effect of running the lab.

---

## Product Showcase

<table>
  <tr>
    <td width="50%">
      <img src="public/landing/faculty-live.webp" alt="Faculty Live Lab Monitor" />
      <p align="center"><strong>Faculty Live Lab Monitor</strong> — Real-time attendance, student coding progress, alerts, hints &amp; Assist actions.</p>
    </td>
    <td width="50%">
      <img src="public/landing/student-ide.webp" alt="Student Coding IDE" />
      <p align="center"><strong>Student Coding IDE</strong> — CodeMirror 6 workspace in C, C++, Java, Python, Rust &amp; Go with &lt;10s Judge0 feedback.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="public/landing/endsem-approve.webp" alt="End-Sem Paper Approval" />
      <p align="center"><strong>End-Sem Practicals</strong> — Assist drafts 40 questions, faculty approves 30 (≥4/CO) with HOD sign-off &amp; proctored IDE.</p>
    </td>
    <td width="50%">
      <img src="public/landing/attainment.webp" alt="CO Attainment and Course File" />
      <p align="center"><strong>Accreditation Reports</strong> — Automated CO–PO attainment (0.4×Internal + 0.6×End-Sem) &amp; 14-section course file.</p>
    </td>
  </tr>
</table>

<details>
  <summary><strong>More Console Screenshots (HOD, Dean/CoE Oversight, Super Admin &amp; Course File)</strong></summary>
  <br />
  <table>
    <tr>
      <td width="50%">
        <img src="docs/ui/shots/actual/h1-hod-overview-1440.png" alt="HOD Overview Console" />
        <p align="center"><strong>HOD Console</strong> — Department KPIs, approval queue &amp; at-risk students.</p>
      </td>
      <td width="50%">
        <img src="docs/ui/shots/actual/o1-oversight-monitor-1440.png" alt="Dean CoE VC Oversight" />
        <p align="center"><strong>Dean / CoE / VC Oversight</strong> — University-wide monitor &amp; internals acceptance.</p>
      </td>
    </tr>
    <tr>
      <td width="50%">
        <img src="docs/ui/shots/actual/f9a-course-file-1440.png" alt="14-Section NBA NAAC Course File" />
        <p align="center"><strong>14-Section Course File</strong> — Ready for NBA/NAAC audits with QR-verified student lab files.</p>
      </td>
      <td width="50%">
        <img src="docs/ui/shots/actual/a1-admin-users-1440.png" alt="Super Admin Console" />
        <p align="center"><strong>Super Admin Console</strong> — Institutions, subscriptions, AI credit quotas &amp; audit logs.</p>
      </td>
    </tr>
  </table>
</details>

---

## Role-Based Portals

Single invite-only sign-in (`/app/login`) with institutional domain enforcement and automatic role routing:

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

- **Plan & Batch Management:** COs, CO–PO map, 50-mark session rubric (reported `/100`), automatic `≤ 65` batch splitting sorted by PRN last 4 digits, CSV/XLSX import, inline student detail & email editing, and interactive academic calendar.
- **Prepare (AI + Validation):** Assist generates 4 candidates per session (2 visible + 3 hidden tests + reference solutions); reference solutions are validated via Judge0 across all allowed languages before approval. Separate `15E + 15M + 15H` Pre and Post MCQ banks.
- **Run (Labs & Instant Tests):** Single-attempt Pre-test (`2E+2M+1H`), full-screen CodeMirror 6 IDE with server-side hidden tests, auto-unlocked Post-test (`1E+2M+2H`) when all hidden tests pass, Faculty Live Monitor with hints & viva, plus standalone Instant Coding Tests.
- **End-Sem Practicals:** Strict 6-stage state machine (`Rules → 40→30 Approval → HOD → Schedule → Proctored Exam → Marks & Attainment`) with self-hosted **MediaPipe FaceDetector** WASM (event snapshots only, no continuous video) and server-side deadline clock.
- **Multi-Channel Real-Time Notifications:**
  - **In-App Bell & Realtime** for all lab, classroom, test, exam, and marks events
  - **Email** via Brevo (`send-notification-email` DB webhook) + Supabase Auth
  - **WhatsApp** via OpenWA / Meta Cloud API (`send-notification-whatsapp` DB webhook) + 2-minute OTPs (`send-whatsapp`)
  - **Web Push** (`send-push`) & tokenized `.ics` calendar feeds (`calendar`)

---

## Architecture

```mermaid
flowchart LR
  U["Users (7 Roles)"] --> CF["Cloudflare Pages\nReact 19 + CodeMirror 6 + MediaPipe WASM"]
  CF --> SB["Supabase\nAuth · Postgres + RLS · Realtime · Storage"]
  SB --> EF["Deno Edge Functions"]
  EF --> J0["Judge0 Sandbox"]
  EF --> LLM["LLM JSON Assist"]
  SB -- "DB Webhooks" --> NOTIF["Brevo Email · OpenWA WhatsApp · Web Push"]
```

### Edge Functions (`supabase/functions/`)

| Function | Purpose |
|---|---|
| `run-code` | Executes student code via Judge0; hidden tests never leave the server |
| `validate-question` | Validates reference solutions across all allowed course languages |
| `ai-generate` | Drafts lab questions, MCQ banks, end-sem sets, tasks, and outcomes with credit accounting |
| `send-invites` | Sends institutional/student invites with domain & role validation |
| `update-course-student` | Updates student details & login email across Auth, profiles & invites |
| `send-notification-email` | Dispatches HTML notification cards via Brevo on `notifications` insert |
| `send-notification-whatsapp` | Dispatches WhatsApp alerts via OpenWA / Meta API for opted-in users |
| `send-whatsapp` / `send-push` | Delivers 2-minute action OTPs & browser push notifications |
| `login-otp` / `calendar` | Sign-in OTP helpers & tokenized `.ics` personal calendar feeds |

---

## Repository Map

```text
src/
  landing/            Static marketing landing page (auto-redirects active sessions to /app)
  app/                /app SPA, role portals (admin, faculty, hod, oversight, student)
  components/         Shared UI kit, CodeEditor, NotificationBell, InteractiveAcademicCalendar
  lib/                Supabase client helpers, session, error mapping, pure logic (src/lib/logic/)
  proctor/            Browser MediaPipe face detector & exam lockdown runtime
supabase/
  migrations/         Ordered Postgres schema, RLS, guards & workflows (0001–0085)
  functions/          11 Deno Edge Functions + shared helpers (_shared/)
tests/
  unit/               Vitest unit tests (22 files, 68 tests)
  db/                 PGlite database, RLS & workflow tests (8 files, 31 tests)
  e2e/                Playwright end-to-end & axe accessibility tests
scripts/              Vendor copy, postbuild release gate, UI screen checks
docs/                 PRD, UI canvas references, screens checklist, architecture decisions
```

---

## Local Development

```bash
npm ci
cp .env.example .env   # Set VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_SITE_URL, VITE_ALLOWED_DOMAINS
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

- **Row-Level Security** on every table; hidden test cases, bank answers, and reference solutions are strictly inaccessible to students.
- **Append-only `audit_log`** for sign-ups, approvals, mark entries, exam events, and admin/roster updates.
- **Per-path CSP** in `public/_headers` + build-time release gate (`scripts/postbuild-check.mjs`) blocking secrets, source maps, or inline scripts in `dist/`.
- **DPDP Act 2023 aligned:** India-region hosting, invite-only access, and no continuous proctoring video storage.

---

<p align="center">
  Designed and maintained by <strong>Elzeo Future Technologies Pvt Ltd, India</strong>.
</p>
