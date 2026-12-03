const memoryLocal = new Map<string, string>();
const memorySession = new Map<string, string>();

function pickStore(kind: 'local' | 'session'): { web: Storage | null; mem: Map<string, string> } {
  const mem = kind === 'local' ? memoryLocal : memorySession;
  if (typeof window === 'undefined') return { web: null, mem };
  try {
    const web = kind === 'local' ? window.localStorage : window.sessionStorage;
    return { web, mem };
  } catch {
    return { web: null, mem };
  }
}

export function safeGetItem(key: string, kind: 'local' | 'session' = 'local'): string | null {
  const { web, mem } = pickStore(kind);
  if (web) {
    try {
      const val = web.getItem(key);
      if (val !== null) return val;
    } catch {
      // Fall through to in-memory fallback
    }
  }
  return mem.get(key) ?? null;
}

export function safeSetItem(key: string, value: string, kind: 'local' | 'session' = 'local'): void {
  const { web, mem } = pickStore(kind);
  mem.set(key, value);
  if (web) {
    try {
      web.setItem(key, value);
    } catch {
      // Ignore quota / private-mode storage errors
    }
  }
}

export function safeRemoveItem(key: string, kind: 'local' | 'session' = 'local'): void {
  const { web, mem } = pickStore(kind);
  mem.delete(key);
  if (web) {
    try {
      web.removeItem(key);
    } catch {
      // Ignore storage errors
    }
  }
}

export function clearLegacyInstantTimers(): void {
  const { web, mem } = pickStore('local');
  for (const key of Array.from(mem.keys())) {
    if (key.startsWith('xeio_q_timer_')) mem.delete(key);
  }
  if (web) {
    try {
      const toDrop: string[] = [];
      for (let i = 0; i < web.length; i += 1) {
        const k = web.key(i);
        if (k && k.startsWith('xeio_q_timer_')) toDrop.push(k);
      }
      for (const k of toDrop) web.removeItem(k);
    } catch {
      // Ignore storage errors
    }
  }
}
