import {
  ALLOWED_LANGS,
  outputsMatch,
  type AllowedLang,
  type ExecutedTestOutcome,
  type TestCaseSpec,
} from './judge.ts';
import { fetchWithTimeout } from './http.ts';

export const DEFAULT_LANG_IDS: Record<AllowedLang, number> = {
  c: 50,
  cpp: 54,
  java: 91,
  python: 71,
  rust: 73,
  go: 95,
};

export const JUDGE0_LIMITS = {
  cpu_time_limit: 2,
  wall_time_limit: 5,
  memory_limit: 262144, // 256 MB in KB
  stack_limit: 65536, // 64 MB in KB
  max_file_size: 64, // 64 KB
  max_processes_and_or_threads: 64,
  enable_network: false,
} as const;

export function resolveLanguageIds(envJson?: string): Record<AllowedLang, number> {
  const idMap = new Map<AllowedLang, number>(
    Object.entries(DEFAULT_LANG_IDS) as Array<[AllowedLang, number]>,
  );
  if (!envJson || !envJson.trim()) {
    return Object.fromEntries(idMap.entries()) as Record<AllowedLang, number>;
  }
  try {
    const parsed = JSON.parse(envJson) as Record<string, unknown>;
    for (const [key, rawVal] of Object.entries(parsed)) {
      const lang = key as AllowedLang;
      const val = Number(rawVal);
      if (ALLOWED_LANGS.includes(lang) && Number.isInteger(val) && val > 0) {
        idMap.set(lang, val);
      }
    }
  } catch {
    // Keep defaults if JUDGE0_LANG_IDS env override is malformed
  }
  return Object.fromEntries(idMap.entries()) as Record<AllowedLang, number>;
}

export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chars = Array.from(bytes, (b) => String.fromCharCode(b));
  return btoa(chars.join(''));
}

export function fromBase64(b64: string | null | undefined): string {
  if (!b64) return '';
  const bin = atob(b64.replace(/\s+/g, ''));
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export interface Judge0SubmissionPayload {
  language_id: number;
  source_code: string;
  stdin: string;
  cpu_time_limit: number;
  wall_time_limit: number;
  memory_limit: number;
  stack_limit: number;
  max_file_size: number;
  max_processes_and_or_threads: number;
  enable_network: boolean;
}

export function buildSubmissionPayload(params: {
  lang: AllowedLang;
  code: string;
  stdin: string;
  langIds?: Record<AllowedLang, number>;
}): Judge0SubmissionPayload {
  const idMap = new Map<string, number>(
    Object.entries(params.langIds ?? DEFAULT_LANG_IDS),
  );
  return {
    language_id: idMap.get(params.lang) ?? DEFAULT_LANG_IDS.c,
    source_code: toBase64(params.code),
    stdin: toBase64(params.stdin),
    cpu_time_limit: JUDGE0_LIMITS.cpu_time_limit,
    wall_time_limit: JUDGE0_LIMITS.wall_time_limit,
    memory_limit: JUDGE0_LIMITS.memory_limit,
    stack_limit: JUDGE0_LIMITS.stack_limit,
    max_file_size: JUDGE0_LIMITS.max_file_size,
    max_processes_and_or_threads: JUDGE0_LIMITS.max_processes_and_or_threads,
    enable_network: JUDGE0_LIMITS.enable_network,
  };
}

export interface Judge0RunConfig {
  baseUrl: string;
  apiKey?: string;
  authHeader?: string;
  langIds?: Record<AllowedLang, number>;
  fetchFn?: typeof fetch;
}

interface Judge0ResponseJson {
  stdout?: string | null;
  stderr?: string | null;
  compile_output?: string | null;
  time?: string | null;
  memory?: number | null;
  status?: { id?: number; description?: string };
}

function mapStatus(statusId: number, matched: boolean): string {
  if (statusId === 6) return 'compile_error';
  if (statusId === 5) return 'time_limit_exceeded';
  if (statusId >= 7 && statusId <= 14) return 'runtime_error';
  if (statusId === 3) return matched ? 'accepted' : 'wrong_answer';
  return matched ? 'accepted' : 'wrong_answer';
}

export interface Judge0CircuitState {
  failures: number[];
  openUntil: number;
}

const DEFAULT_CIRCUIT: Judge0CircuitState = {
  failures: [],
  openUntil: 0,
};

export function resetJudge0Circuit(circuit: Judge0CircuitState = DEFAULT_CIRCUIT) {
  circuit.failures = [];
  circuit.openUntil = 0;
}

function isCircuitOpen(circuit: Judge0CircuitState, nowMs: number): boolean {
  return circuit.openUntil > nowMs;
}

function recordCircuitFailure(circuit: Judge0CircuitState, nowMs: number) {
  circuit.failures = circuit.failures.filter((t) => nowMs - t <= 30_000);
  circuit.failures.push(nowMs);
  if (circuit.failures.length >= 5) {
    circuit.openUntil = nowMs + 15_000;
  }
}

function recordCircuitSuccess(circuit: Judge0CircuitState) {
  circuit.failures = [];
  circuit.openUntil = 0;
}

export async function runOnJudge0(
  cfg: Judge0RunConfig & { circuit?: Judge0CircuitState; maxRetries?: number; retryBaseMs?: number },
  lang: AllowedLang,
  code: string,
  testCase: TestCaseSpec,
): Promise<ExecutedTestOutcome> {
  const circuit = cfg.circuit ?? DEFAULT_CIRCUIT;
  const nowMs = Date.now();
  if (isCircuitOpen(circuit, nowMs)) {
    throw new Error('judge_unavailable');
  }

  const fetcher = cfg.fetchFn ?? ((url: string | URL, init?: RequestInit) => fetchWithTimeout(url, init, 15_000));
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, '')}/submissions?base64_encoded=true&wait=true`;
  const headers = new Headers({
    'content-type': 'application/json',
  });
  if (cfg.apiKey) {
    const authHeader = cfg.authHeader ?? 'X-Auth-Token';
    headers.set(authHeader, cfg.apiKey);
    if (authHeader.toLowerCase() === 'x-rapidapi-key') {
      headers.set('X-RapidAPI-Host', new URL(cfg.baseUrl).host);
    }
  }

  const payload = buildSubmissionPayload({
    lang,
    code,
    stdin: testCase.input,
    langIds: cfg.langIds,
  });

  const maxRetries = cfg.maxRetries ?? 3;
  const retryBaseMs = cfg.retryBaseMs ?? 250;
  let lastErr: unknown = null;
  let data: Judge0ResponseJson | null = null;
  let sawRateLimit = false;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    let retryAfterMs = 0;
    try {
      const res = await fetcher(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });

      if (res.status === 429) {
        sawRateLimit = true;
        lastErr = new Error('judge_http_429');
        const retryAfterRaw = res.headers?.get?.('Retry-After');
        const parsedSec = retryAfterRaw ? Number(retryAfterRaw) : NaN;
        if (Number.isFinite(parsedSec) && parsedSec > 0) {
          retryAfterMs = Math.min(6_000, Math.round(parsedSec * 1000));
        } else if (cfg.retryBaseMs === undefined) {
          retryAfterMs = 650 * Math.pow(2, attempt);
        }
      } else if (res.status >= 500) {
        lastErr = new Error(`judge_http_${res.status}`);
      } else if (!res.ok) {
        throw new Error(`judge_http_${res.status}`);
      } else {
        data = (await res.json()) as Judge0ResponseJson;
        recordCircuitSuccess(circuit);
        break;
      }
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : '';
      if (msg.startsWith('judge_http_4') && msg !== 'judge_http_429') {
        throw err;
      }
    }

    if (attempt < maxRetries) {
      const jitter = Math.floor(Math.random() * 150);
      const delayMs =
        retryAfterMs > 0
          ? retryAfterMs + jitter
          : retryBaseMs * Math.pow(2, attempt) + jitter;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  if (!data) {
    if (!sawRateLimit) {
      recordCircuitFailure(circuit, Date.now());
    }
    throw lastErr instanceof Error ? lastErr : new Error('judge_unavailable');
  }
  const stdout = fromBase64(data.stdout);
  const stderr = fromBase64(data.stderr);
  const compileOut = fromBase64(data.compile_output);
  const statusId = Number(data.status?.id ?? 0);

  const timeMs = Math.max(0, Math.round(Number(data.time ?? 0) * 1000));
  const memoryKb = Math.max(0, Math.round(Number(data.memory ?? 0)));

  const compiledOk = statusId !== 6 && !compileOut.trim();
  const runtimeOk = !(statusId >= 5 && statusId <= 14);
  const passed = compiledOk && runtimeOk && outputsMatch(stdout, testCase.expected);
  const status = mapStatus(statusId, passed);

  return {
    ord: testCase.ord,
    passed,
    status,
    actual: statusId === 6 ? '' : stdout || stderr,
    expected: testCase.expected,
    input: testCase.input,
    time_ms: timeMs,
    memory_kb: memoryKb,
    compile_error: statusId === 6 ? compileOut || stderr || 'Compilation error' : undefined,
  };
}

export async function runCasesWithConcurrency(
  cfg: Judge0RunConfig & { circuit?: Judge0CircuitState; maxRetries?: number; retryBaseMs?: number },
  lang: AllowedLang,
  code: string,
  cases: TestCaseSpec[],
  concurrency = 3,
): Promise<ExecutedTestOutcome[]> {
  if (cases.length === 0) return [];
  const cap = Math.max(1, Math.min(concurrency, cases.length));
  const results: ExecutedTestOutcome[] = new Array(cases.length);
  let nextIdx = 0;

  async function worker() {
    while (true) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= cases.length) break;
      const tc = cases.at(idx);
      if (!tc) break;
      const outcome = await runOnJudge0(cfg, lang, code, tc);
      results.splice(idx, 1, outcome);
    }
  }

  await Promise.all(Array.from({ length: cap }, () => worker()));
  return results;
}
