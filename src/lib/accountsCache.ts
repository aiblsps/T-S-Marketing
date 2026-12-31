import { collection, getDocs, getDocsFromCache, onSnapshot } from 'firebase/firestore';
import { auth, db } from '../firebase';

export interface CachedDocEntry {
  id: string;
  data: () => Record<string, any>;
}

type AccountsListener = (entries: CachedDocEntry[]) => void;

interface CacheState {
  entries: CachedDocEntry[] | null;
  fetchedAt: number;
  uid: string | null;
  inFlight: Promise<CachedDocEntry[]> | null;
  liveUnsub: (() => void) | null;
  liveUid: string | null;
  listeners: Set<AccountsListener>;
  saveTimer: number | null;
}

const DEFAULT_TTL_MS = 2 * 60 * 1000; // 2 minutes fresh window; live listener keeps cache updated automatically
const OUTLET_ACCOUNTS_STORAGE_PREFIX = 'ts_outlet_accounts_cache_v1_';
const OUTLET_ACCOUNTS_MAX_CACHE_DOCS = 2500;
const OUTLET_ACCOUNTS_SAVE_DEBOUNCE_MS = 800;

const accountsCache: CacheState = {
  entries: null,
  fetchedAt: 0,
  uid: null,
  inFlight: null,
  liveUnsub: null,
  liveUid: null,
  listeners: new Set(),
  saveTimer: null,
};

function resolveUid(explicitUid?: string | null): string | null {
  if (explicitUid) return explicitUid;
  try {
    return auth.currentUser?.uid ?? null;
  } catch {
    return null;
  }
}

function serializeTimestampLike(val: any): string | undefined {
  if (!val) return undefined;
  if (typeof val === 'string') return val;
  if (typeof val?.toDate === 'function') {
    try {
      return val.toDate().toISOString();
    } catch {
      return undefined;
    }
  }
  if (typeof val?.seconds === 'number') {
    try {
      return new Date(val.seconds * 1000).toISOString();
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function compactAccountRecord(raw: Record<string, any>): Record<string, any> {
  const compact: Record<string, any> = {
    slNo: Number(raw.slNo || 0),
    accountNo: String(raw.accountNo || '').trim(),
    accountName: String(raw.accountName || ''),
    mobileNo: String(raw.mobileNo || ''),
    openDate: String(raw.openDate || ''),
    category: raw.category || 'Deposit',
    productName: String(raw.productName || ''),
    status: String(raw.status || 'ACTIVATED'),
    archived: Boolean(raw.archived),
  };
  if (raw.bamelcoStatus) compact.bamelcoStatus = String(raw.bamelcoStatus);
  if (raw.bamelcoCompletedDate) compact.bamelcoCompletedDate = String(raw.bamelcoCompletedDate);
  if (raw.source) compact.source = String(raw.source);
  if (raw.importBatchId) compact.importBatchId = String(raw.importBatchId);
  const bamelcoUpdated = serializeTimestampLike(raw.bamelcoStatusUpdatedAt);
  if (bamelcoUpdated) compact.bamelcoStatusUpdatedAt = bamelcoUpdated;
  const createdAt = serializeTimestampLike(raw.createdAt);
  if (createdAt) compact.createdAt = createdAt;
  const updatedAt = serializeTimestampLike(raw.updatedAt);
  if (updatedAt) compact.updatedAt = updatedAt;
  const archivedAt = serializeTimestampLike(raw.archivedAt);
  if (archivedAt) compact.archivedAt = archivedAt;
  return compact;
}

function snapshotToEntries(docs: any[]): CachedDocEntry[] {
  return docs.map((d) => {
    const raw = d.data() as Record<string, any>;
    return {
      id: d.id,
      data: () => raw,
    };
  });
}

function readAccountsFromStorage(uid: string | null): CachedDocEntry[] | null {
  if (!uid || typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`${OUTLET_ACCOUNTS_STORAGE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Array<{ id: string; d: Record<string, any> }>;
    if (!Array.isArray(parsed)) return null;
    return parsed
      .filter((item) => item && typeof item.id === 'string' && item.d && typeof item.d === 'object')
      .map((item) => ({
        id: item.id,
        data: () => item.d,
      }));
  } catch {
    return null;
  }
}

let hasPersistedAccountsThisSession = false;

function ultraCompactAccountRecord(raw: Record<string, any>): Record<string, any> {
  const slim: Record<string, any> = {
    slNo: Number(raw.slNo || 0),
    accountNo: String(raw.accountNo || '').trim(),
    accountName: String(raw.accountName || ''),
    mobileNo: String(raw.mobileNo || ''),
    openDate: String(raw.openDate || ''),
    category: raw.category || 'Deposit',
    productName: String(raw.productName || ''),
    status: String(raw.status || 'ACTIVATED'),
    archived: Boolean(raw.archived),
  };
  if (raw.bamelcoStatus) slim.bamelcoStatus = String(raw.bamelcoStatus);
  if (raw.bamelcoCompletedDate) slim.bamelcoCompletedDate = String(raw.bamelcoCompletedDate);
  return slim;
}

function flushPersistAccounts(entries: CachedDocEntry[], explicitUid?: string | null): void {
  const uid = resolveUid(explicitUid ?? accountsCache.uid);
  if (!uid || typeof window === 'undefined') return;
  const key = `${OUTLET_ACCOUNTS_STORAGE_PREFIX}${uid}`;
  const slice = entries.slice(0, OUTLET_ACCOUNTS_MAX_CACHE_DOCS);
  try {
    const compactList = slice.map((entry) => ({
      id: entry.id,
      d: compactAccountRecord(entry.data()),
    }));
    window.localStorage.setItem(key, JSON.stringify(compactList));
    hasPersistedAccountsThisSession = true;
  } catch {
    try {
      // Retry with stripped essential fields so caching still succeeds near storage quota
      const slimList = slice.map((entry) => ({
        id: entry.id,
        d: ultraCompactAccountRecord(entry.data()),
      }));
      window.localStorage.setItem(key, JSON.stringify(slimList));
      hasPersistedAccountsThisSession = true;
    } catch {
      // Ignore quota or privacy-mode storage errors safely
    }
  }
}

function schedulePersistAccounts(entries: CachedDocEntry[], explicitUid?: string | null): void {
  const uid = resolveUid(explicitUid ?? accountsCache.uid);
  if (!uid || typeof window === 'undefined') return;

  if (accountsCache.saveTimer !== null) {
    window.clearTimeout(accountsCache.saveTimer);
    accountsCache.saveTimer = null;
  }

  // Persist immediately on the very first load so even a quick refresh boots in 0ms
  if (!hasPersistedAccountsThisSession) {
    flushPersistAccounts(entries, uid);
    return;
  }

  accountsCache.saveTimer = window.setTimeout(() => {
    accountsCache.saveTimer = null;
    flushPersistAccounts(entries, uid);
  }, 400);
}

if (typeof window !== 'undefined') {
  const flushOnLeave = () => {
    if (accountsCache.saveTimer !== null && accountsCache.entries) {
      window.clearTimeout(accountsCache.saveTimer);
      accountsCache.saveTimer = null;
      flushPersistAccounts(accountsCache.entries, accountsCache.uid);
    }
  };
  window.addEventListener('pagehide', flushOnLeave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushOnLeave();
  });
}

function notifyAccountsListeners(entries: CachedDocEntry[]): void {
  accountsCache.listeners.forEach((listener) => {
    try {
      listener(entries);
    } catch (err) {
      console.warn('Accounts cache listener error:', err);
    }
  });
}

function commitAccountsEntries(
  entries: CachedDocEntry[],
  explicitUid?: string | null,
  notify = true
): void {
  const uid = resolveUid(explicitUid);
  accountsCache.entries = entries;
  accountsCache.fetchedAt = Date.now();
  if (uid) accountsCache.uid = uid;
  schedulePersistAccounts(entries, uid);
  if (notify) {
    notifyAccountsListeners(entries);
  }
}

/**
 * Synchronous 0ms read for outlet_accounts (memory cache first, then UID-scoped localStorage).
 * Enables instant frame-0 rendering on Dashboard, AccountList, BamelcoManagement,
 * GenerateBamelcoReport, and AddAccount with zero blocking spinner.
 */
export function getOutletAccountsDocsSync(explicitUid?: string | null): CachedDocEntry[] | null {
  const uid = resolveUid(explicitUid);
  if (accountsCache.entries !== null) {
    if (!uid || !accountsCache.uid || accountsCache.uid === uid) {
      return accountsCache.entries;
    }
  }
  const stored = readAccountsFromStorage(uid);
  if (stored) {
    accountsCache.entries = stored;
    accountsCache.uid = uid;
    // Keep fetchedAt=0 so callers still quietly refresh in the background on cold mount
    return stored;
  }
  return null;
}

/**
 * Starts a single shared real-time Firestore listener for outlet_accounts.
 * Updates in-memory cache, debounced localStorage snapshot, and all subscribed screens live.
 */
export function ensureOutletAccountsLiveSync(explicitUid?: string | null): void {
  const uid = resolveUid(explicitUid);
  if (!uid) return;
  if (accountsCache.liveUnsub && accountsCache.liveUid === uid) return;

  if (accountsCache.liveUnsub) {
    accountsCache.liveUnsub();
    accountsCache.liveUnsub = null;
    accountsCache.liveUid = null;
  }

  // Hydrate instantly from UID-scoped localStorage before the snapshot fires
  if (accountsCache.entries === null || accountsCache.uid !== uid) {
    const stored = readAccountsFromStorage(uid);
    if (stored) {
      accountsCache.entries = stored;
      accountsCache.uid = uid;
      notifyAccountsListeners(stored);
    }
  }

  accountsCache.liveUid = uid;
  try {
    accountsCache.liveUnsub = onSnapshot(
      collection(db, 'outlet_accounts'),
      (snap) => {
        const entries = snapshotToEntries(snap.docs);
        commitAccountsEntries(entries, uid, true);
      },
      (error) => {
        const code = (error as { code?: string })?.code || '';
        if (code === 'unavailable' || code === 'cancelled' || code === 'deadline-exceeded') {
          return;
        }
        console.warn('outlet_accounts live sync warning:', error);
      }
    );
  } catch (err) {
    accountsCache.liveUnsub = null;
    accountsCache.liveUid = null;
    console.warn('Failed to start outlet_accounts live sync:', err);
  }
}

export function stopOutletAccountsLiveSync(): void {
  if (accountsCache.liveUnsub) {
    accountsCache.liveUnsub();
    accountsCache.liveUnsub = null;
  }
  accountsCache.liveUid = null;
  if (accountsCache.saveTimer !== null) {
    window.clearTimeout(accountsCache.saveTimer);
    accountsCache.saveTimer = null;
  }
}

/**
 * Subscribe a component to live outlet_accounts updates via the single shared listener.
 * Returns an unsubscribe function.
 */
export function subscribeOutletAccounts(
  listener: AccountsListener,
  explicitUid?: string | null
): () => void {
  accountsCache.listeners.add(listener);
  ensureOutletAccountsLiveSync(explicitUid);
  return () => {
    accountsCache.listeners.delete(listener);
  };
}

/**
 * Shared cache + live-sync accessor for outlet_accounts across AddAccount, AccountList,
 * BamelcoManagement, GenerateBamelcoReport, and Dashboard.
 * Never blocks on a spinner when cached data exists.
 */
export async function getOutletAccountsDocs(forceRefresh = false): Promise<CachedDocEntry[]> {
  const uid = resolveUid();
  if (uid) {
    ensureOutletAccountsLiveSync(uid);
  }

  const isFresh =
    accountsCache.entries !== null &&
    (!uid || !accountsCache.uid || accountsCache.uid === uid) &&
    Date.now() - accountsCache.fetchedAt < DEFAULT_TTL_MS;

  if (!forceRefresh && isFresh) {
    return accountsCache.entries!;
  }

  // If no in-memory entries yet, check UID-scoped localStorage first for instant hydration
  if (!forceRefresh && accountsCache.entries === null) {
    const stored = readAccountsFromStorage(uid);
    if (stored) {
      accountsCache.entries = stored;
      accountsCache.uid = uid;
      // Trigger silent background refresh without blocking caller
      if (!accountsCache.inFlight) {
        const bgReq = getDocs(collection(db, 'outlet_accounts'))
          .then((snap) => {
            const entries = snapshotToEntries(snap.docs);
            commitAccountsEntries(entries, uid, true);
            return entries;
          })
          .catch(() => stored)
          .finally(() => {
            accountsCache.inFlight = null;
          });
        accountsCache.inFlight = bgReq;
      }
      return stored;
    }
  }

  if (accountsCache.inFlight && !forceRefresh) {
    return accountsCache.inFlight;
  }

  // Warm instantly from Firestore persistent IndexedDB cache if completely cold
  if (!forceRefresh && accountsCache.entries === null) {
    getDocsFromCache(collection(db, 'outlet_accounts'))
      .then((cacheSnap) => {
        if (!cacheSnap.empty && accountsCache.entries === null) {
          const entries = snapshotToEntries(cacheSnap.docs);
          commitAccountsEntries(entries, uid, true);
        }
      })
      .catch(() => {
        // Cache miss on brand-new device is normal
      });
  }

  const request = getDocs(collection(db, 'outlet_accounts'))
    .then((snap) => {
      const entries = snapshotToEntries(snap.docs);
      commitAccountsEntries(entries, uid, true);
      return entries;
    })
    .finally(() => {
      accountsCache.inFlight = null;
    });

  accountsCache.inFlight = request;
  return request;
}

export function invalidateOutletAccountsCache(): void {
  accountsCache.entries = null;
  accountsCache.fetchedAt = 0;
  accountsCache.uid = null;
}

export function upsertOutletAccountInCache(id: string, data: Record<string, any>): void {
  if (!accountsCache.entries) return;
  const idx = accountsCache.entries.findIndex((e) => e.id === id);
  const entry: CachedDocEntry = {
    id,
    data: () => data,
  };
  const next = [...accountsCache.entries];
  if (idx >= 0) {
    next[idx] = entry;
  } else {
    next.push(entry);
  }
  commitAccountsEntries(next, accountsCache.uid, true);
}

export function patchOutletAccountsInCache(
  ids: string[] | Set<string>,
  patch: Record<string, any>
): void {
  if (!accountsCache.entries) return;
  const idSet = ids instanceof Set ? ids : new Set(ids);
  if (idSet.size === 0) return;

  const next = accountsCache.entries.map((entry) => {
    if (!idSet.has(entry.id)) return entry;
    const merged = { ...entry.data(), ...patch };
    return {
      id: entry.id,
      data: () => merged,
    };
  });
  commitAccountsEntries(next, accountsCache.uid, true);
}

// Lightweight balance cache for Dashboard (invalidated when transactions are created/updated/deleted)
const BALANCE_HINT_MAP_KEY = 'ts_dashboard_balance_map_v1';
const ROLE_HINT_MAP_KEY = 'ts_user_role_map_v1';
const BALANCE_HINT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days display hint; always verified in background on fresh load

type StoredBalanceMap = Record<string, { value: number; fetchedAt: number }>;
type StoredRoleMap = Record<string, 'super_admin' | 'admin' | 'director'>;

let cachedDashboardBalance: { value: number; fetchedAt: number; uid?: string | null } | null = null;
let dashboardBalanceInFlight: Promise<number> | null = null;

function readBalanceMap(): StoredBalanceMap {
  try {
    const raw = localStorage.getItem(BALANCE_HINT_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as StoredBalanceMap) : {};
  } catch {
    return {};
  }
}

function readBalanceHint(uid?: string | null): number | null {
  if (!uid) return null;
  const entry = readBalanceMap()[uid];
  if (
    entry &&
    typeof entry.value === 'number' &&
    Number.isFinite(entry.value) &&
    typeof entry.fetchedAt === 'number' &&
    Date.now() - entry.fetchedAt < BALANCE_HINT_MAX_AGE_MS
  ) {
    return entry.value;
  }
  return null;
}

function writeBalanceHint(value: number, uid?: string | null): void {
  if (!uid) return;
  try {
    const map = readBalanceMap();
    map[uid] = { value, fetchedAt: Date.now() };
    localStorage.setItem(BALANCE_HINT_MAP_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota/privacy errors
  }
}

export function getStoredRoleHint(uid?: string | null): 'super_admin' | 'admin' | 'director' | null {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(ROLE_HINT_MAP_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as StoredRoleMap;
    const r = map?.[uid];
    return r === 'super_admin' || r === 'admin' || r === 'director' ? r : null;
  } catch {
    return null;
  }
}

export function setStoredRoleHint(
  uid: string | null | undefined,
  role: 'super_admin' | 'admin' | 'director' | null
): void {
  if (!uid || !role) return;
  try {
    const raw = localStorage.getItem(ROLE_HINT_MAP_KEY);
    const map: StoredRoleMap = raw ? JSON.parse(raw) : {};
    if (map[uid] === role) return;
    map[uid] = role;
    localStorage.setItem(ROLE_HINT_MAP_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

export function getCachedDashboardBalance(ttlMs = 60 * 1000, uid?: string | null): number | null {
  if (!cachedDashboardBalance) return null;
  if (uid && cachedDashboardBalance.uid && cachedDashboardBalance.uid !== uid) return null;
  if (Date.now() - cachedDashboardBalance.fetchedAt > ttlMs) return null;
  return cachedDashboardBalance.value;
}

export function getInstantDashboardBalanceHint(uid?: string | null): number | null {
  if (cachedDashboardBalance && (!uid || !cachedDashboardBalance.uid || cachedDashboardBalance.uid === uid)) {
    return cachedDashboardBalance.value;
  }
  return readBalanceHint(uid);
}

export function setCachedDashboardBalance(value: number, uid?: string | null): void {
  cachedDashboardBalance = { value, fetchedAt: Date.now(), uid: uid ?? null };
  writeBalanceHint(value, uid);
}

export function invalidateDashboardBalanceCache(): void {
  cachedDashboardBalance = null;
  dashboardBalanceInFlight = null;
  try {
    localStorage.removeItem(BALANCE_HINT_MAP_KEY);
  } catch {
    // Ignore storage errors
  }
}

function computeBalanceFromDocs(docs: any[]): number {
  let totalReceive = 0;
  let totalPayment = 0;
  let totalExpense = 0;
  for (const d of docs) {
    const tx = d.data();
    const amount = parseFloat(tx.amount) || 0;
    if (tx.type === 'Receive' || tx.type === 'Cash Receive' || tx.type === 'Profit') {
      totalReceive += amount;
    } else if (tx.type === 'Payment' || tx.type === 'Cash Payment') {
      totalPayment += amount;
    } else if (tx.type === 'Expense') {
      totalExpense += amount;
    }
  }
  return totalReceive - totalPayment - totalExpense;
}

/**
 * Deduplicates simultaneous Dashboard balance queries so transactions are only read once.
 */
export async function fetchDashboardBalanceDeduplicated(uid?: string | null): Promise<number> {
  if (dashboardBalanceInFlight) {
    return dashboardBalanceInFlight;
  }

  // Warm hint instantly from persistent Firestore cache if localStorage hint is empty
  if (getInstantDashboardBalanceHint(uid) === null) {
    getDocsFromCache(collection(db, 'transactions'))
      .then((cacheSnap) => {
        if (!cacheSnap.empty && getInstantDashboardBalanceHint(uid) === null) {
          setCachedDashboardBalance(computeBalanceFromDocs(cacheSnap.docs), uid);
        }
      })
      .catch(() => {
        // Cache miss is normal on first load
      });
  }

  const request = getDocs(collection(db, 'transactions'))
    .then((txSnap) => {
      const computed = computeBalanceFromDocs(txSnap.docs);
      setCachedDashboardBalance(computed, uid);
      return computed;
    })
    .finally(() => {
      dashboardBalanceInFlight = null;
    });

  dashboardBalanceInFlight = request;
  return request;
}

/**
 * Starts refreshing the Dashboard balance in the background right when auth succeeds
 * so even on cold loads the result arrives as early as possible.
 */
export function prefetchDashboardBalance(uid?: string | null): void {
  if (dashboardBalanceInFlight) return;
  if (getCachedDashboardBalance(DEFAULT_TTL_MS, uid) !== null) return;
  fetchDashboardBalanceDeduplicated(uid).catch(() => {
    // Silent prefetch failure; Dashboard will retry when needed
  });
}

/**
 * Quietly warms the outlet_accounts live cache before the user opens an Outlet screen.
 */
export function prefetchOutletAccounts(explicitUid?: string | null): void {
  const uid = resolveUid(explicitUid);
  if (uid) {
    ensureOutletAccountsLiveSync(uid);
    return;
  }
  if (accountsCache.entries !== null && Date.now() - accountsCache.fetchedAt < DEFAULT_TTL_MS) {
    return;
  }
  if (accountsCache.inFlight) return;
  getOutletAccountsDocs(false).catch(() => {
    // Silent prefetch failure; target page will retry and display any error
  });
}

// Lightweight cache for recent BAMELCO report batches (memory + localStorage for 0ms open)
const REPORT_BATCHES_STORAGE_KEY = 'ts_report_batches_cache_v1';
let cachedReportBatches: { items: any[]; fetchedAt: number } | null = null;

export function getCachedReportBatches<T>(ttlMs = DEFAULT_TTL_MS): T[] | null {
  if (cachedReportBatches && Date.now() - cachedReportBatches.fetchedAt <= ttlMs) {
    return cachedReportBatches.items as T[];
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(REPORT_BATCHES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { items: T[]; fetchedAt: number };
        if (Array.isArray(parsed?.items)) {
          cachedReportBatches = { items: parsed.items, fetchedAt: parsed.fetchedAt || 0 };
          if (Date.now() - (parsed.fetchedAt || 0) <= ttlMs) {
            return parsed.items;
          }
        }
      }
    } catch {
      // Ignore storage errors
    }
  }
  return null;
}

export function setCachedReportBatches<T>(items: T[]): void {
  const fetchedAt = Date.now();
  cachedReportBatches = { items, fetchedAt };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(
        REPORT_BATCHES_STORAGE_KEY,
        JSON.stringify({ items: items.slice(0, 30), fetchedAt })
      );
    } catch {
      // Ignore storage errors
    }
  }
}

export function invalidateReportBatchesCache(): void {
  cachedReportBatches = null;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(REPORT_BATCHES_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
}

/**
 * Clears in-memory session caches and stops live listeners (preserves UID-scoped
 * localStorage display hints so inMemoryPersistence reloads still render in 0ms on next login).
 */
export function clearInMemoryAppCaches(): void {
  stopOutletAccountsLiveSync();
  invalidateOutletAccountsCache();
  cachedDashboardBalance = null;
  dashboardBalanceInFlight = null;
  cachedReportBatches = null;
}

export function clearAllAppCaches(): void {
  const uid = resolveUid();
  clearInMemoryAppCaches();
  invalidateDashboardBalanceCache();
  invalidateReportBatchesCache();
  if (typeof window !== 'undefined' && uid) {
    try {
      window.localStorage.removeItem(`${OUTLET_ACCOUNTS_STORAGE_PREFIX}${uid}`);
    } catch {
      // Ignore storage errors
    }
  }
}
