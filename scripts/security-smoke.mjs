#!/usr/bin/env node
/**
 * Staging-only security smoke test against a Supabase project as the `anon` role.
 * Usage:
 *   SUPABASE_URL=https://xxx.supabase.co SUPABASE_ANON_KEY=... node scripts/security-smoke.mjs [--burst]
 *
 * NEVER run with --burst against production. Run against STAGING only.
 */

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || '';
const RUN_BURST = process.argv.includes('--burst') || process.env.SMOKE_BURST === '1';

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_ANON_KEY in environment.');
  process.exit(2);
}

const anonHeaders = {
  apikey: SUPABASE_ANON_KEY,
  Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
  'Content-Type': 'application/json',
};

const results = [];

function record(check, pass, detail) {
  results.push({ check, pass, detail });
}

async function probeRestTable(table) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=*&limit=1`, {
    headers: anonHeaders,
  });
  const text = await res.text();
  let emptyArray = false;
  try {
    const parsed = JSON.parse(text);
    emptyArray = Array.isArray(parsed) && parsed.length === 0;
  } catch {
    // not JSON
  }
  const pass = res.status === 401 || res.status === 403 || res.status === 404 || emptyArray;
  record(`REST table: ${table}`, pass, `status=${res.status}`);
}

async function probeRpc(fnName, body = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
    method: 'POST',
    headers: anonHeaders,
    body: JSON.stringify(body),
  });
  const pass = res.status === 401 || res.status === 403 || res.status === 404;
  record(`RPC (anon denied): ${fnName}`, pass, `status=${res.status}`);
}

async function probeBucketList(bucket) {
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/list/${bucket}`, {
    method: 'POST',
    headers: anonHeaders,
    body: JSON.stringify({ prefix: '', limit: 10 }),
  });
  const text = await res.text();
  let emptyArray = false;
  try {
    const parsed = JSON.parse(text);
    emptyArray = Array.isArray(parsed) && parsed.length === 0;
  } catch {
    // ignore
  }
  const pass = res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404 || emptyArray;
  record(`Storage list: ${bucket}`, pass, `status=${res.status}`);
}

async function probeBurst(fnName, payload, count = 35) {
  let got429 = false;
  let lastStatus = 0;
  for (let i = 0; i < count; i += 1) {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/${fnName}`, {
      method: 'POST',
      headers: anonHeaders,
      body: JSON.stringify(payload),
    });
    lastStatus = res.status;
    if (res.status === 429) {
      got429 = true;
      break;
    }
  }
  record(`Burst 429: ${fnName}`, got429, `lastStatus=${lastStatus}`);
}

const TABLES = [
  'profiles',
  'institutions',
  'courses',
  'enrollments',
  'submissions',
  'test_cases',
  'bank_items',
  'exam_papers',
  'proctor_events',
  'audit_log',
  'invites',
  'approvals',
  'rate_limits',
  'lab_file_verifications',
  'app_security_config',
  'dept_question_titles',
];

for (const t of TABLES) {
  await probeRestTable(t);
}

const RPCS = [
  ['me', {}],
  ['student_home_summary', {}],
  ['live_lab_stats', { p_course_ids: [] }],
  ['preflight_sign_in', { p_email: 'test@sanjivani.edu.in' }],
  ['verify_lab_file', { p_course_id: '00000000-0000-0000-0000-000000000000', p_student_id: '00000000-0000-0000-0000-000000000000' }],
  ['rate_limit_hit', { p_key: 'smoke', p_window_seconds: 60, p_max: 1 }],
  ['admin_set_active', { p_user_id: '00000000-0000-0000-0000-000000000000', p_active: false }],
];

for (const [fnName, body] of RPCS) {
  await probeRpc(fnName, body);
}

await probeBucketList('proctor');
await probeBucketList('class-files');

if (RUN_BURST) {
  await probeBurst('login-otp', { action: 'poll', otpId: '00000000-0000-0000-0000-000000000000', email: 'smoke@example.com' }, 65);
  await probeBurst('preflight-sign-in', { email: 'smoke@example.com' }, 35);
}

console.log('\n=== XeIO Staging Security Smoke Report ===');
let failed = 0;
for (const r of results) {
  const tag = r.pass ? 'PASS' : 'FAIL';
  if (!r.pass) failed += 1;
  console.log(`${tag.padEnd(6)} | ${r.check.padEnd(42)} | ${r.detail}`);
}
console.log(`\nTotal: ${results.length}, Passed: ${results.length - failed}, Failed: ${failed}`);
if (failed > 0) process.exit(1);
