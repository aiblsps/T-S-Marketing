const INSTANT_CACHE_PREFIX = 'ts_ic_v1_';

function buildKey(key: string, uid?: string | null): string {
  return uid ? `${INSTANT_CACHE_PREFIX}${uid}_${key}` : `${INSTANT_CACHE_PREFIX}${key}`;
}

function sanitizeValue(value: any, depth = 0): any {
  if (depth > 6 || value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1));
  }
  if (t === 'object') {
    if (typeof value.toDate === 'function') {
      try {
        return value.toDate().toISOString();
      } catch {
        return null;
      }
    }
    if (typeof value.seconds === 'number' && typeof value.nanoseconds === 'number') {
      try {
        return new Date(value.seconds * 1000).toISOString();
      } catch {
        return null;
      }
    }
    const out: Record<string, any> = {};
    for (const k of Object.keys(value)) {
      out[k] = sanitizeValue(value[k], depth + 1);
    }
    return out;
  }
  return undefined;
}

export function readInstantCache<T>(key: string, uid?: string | null): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(buildKey(key, uid));
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeInstantCache<T>(key: string, value: T, uid?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = sanitizeValue(value);
    window.localStorage.setItem(buildKey(key, uid), JSON.stringify(clean));
  } catch {
    // Ignore storage quota or privacy-mode errors safely
  }
}

export function removeInstantCache(key: string, uid?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(buildKey(key, uid));
  } catch {
    // Ignore
  }
}
