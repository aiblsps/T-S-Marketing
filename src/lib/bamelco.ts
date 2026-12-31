import {
  collection,
  doc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { getLocalDateString } from './utils';
import { getOutletAccountsDocs, patchOutletAccountsInCache } from './accountsCache';

export type BamelcoStatus = 'PENDING' | 'COMPLETED';
export type BamelcoUpdateMethod = 'Individual' | 'Bulk';

export interface BamelcoHistoryRecord {
  id: string;
  account_id: string;
  accountNo: string;
  accountName: string;
  productName: string;
  category: string;
  previous_status: string;
  new_status: BamelcoStatus;
  update_method: BamelcoUpdateMethod;
  batch_id: string | null;
  note?: string;
  updated_date: string;
  updated_time: string;
  updated_at?: any;
  updated_by: string;
}

export interface BamelcoBulkBatchRecord {
  id: string;
  from_date: string;
  to_date: string;
  category: string;
  product_id: string;
  total_selected: number;
  total_success: number;
  total_failed: number;
  status: 'completed' | 'partial' | 'failed';
  failed_accounts?: { accountNo: string; accountName: string; reason: string }[];
  note?: string;
  created_at?: any;
  created_by: string;
}

export function getLocalTimeString(date: Date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function generateBamelcoBatchId(): string {
  const now = new Date();
  const datePart = getLocalDateString(now).replace(/-/g, '');
  const timePart = getLocalTimeString(now).replace(/:/g, '');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `BML-${datePart}-${timePart}-${rand}`;
}

export function displayToIsoDate(display: string): string {
  if (!display) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(display)) return display;
  const parts = display.split(/[/-]/);
  if (parts.length !== 3) return '';
  if (parts[0].length === 4) {
    return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
  }
  return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
}

export function normalizeBamelcoStatus(status?: string): BamelcoStatus | undefined {
  const s = (status || '').trim().toUpperCase();
  if (s === 'PENDING') return 'PENDING';
  if (s === 'COMPLETED') return 'COMPLETED';
  return undefined;
}

export function parseProductDuration(productName: string): {
  unitRank: number;
  value: number;
  rawNum: string;
  unitLabel: string;
} {
  const raw = (productName || '').trim();
  const match = raw.match(/(\d+)\s*(DAY|DAYS|MONTH|MONTHS|YEAR|YEARS|YR|YRS|MON|MOS)\b/i);
  if (!match) {
    return { unitRank: 9, value: Number.MAX_SAFE_INTEGER, rawNum: '', unitLabel: '' };
  }
  const rawNum = match[1];
  const value = Number(rawNum);
  const unitRaw = match[2].toLowerCase();

  if (unitRaw.startsWith('day')) {
    return {
      unitRank: 0,
      value,
      rawNum,
      unitLabel: value === 1 ? 'Day' : 'Days',
    };
  }
  if (unitRaw.startsWith('mon')) {
    return {
      unitRank: 1,
      value,
      rawNum,
      unitLabel: value === 1 ? 'Month' : 'Months',
    };
  }
  if (unitRaw.startsWith('y')) {
    return {
      unitRank: 2,
      value,
      rawNum,
      unitLabel: value === 1 ? 'Year' : 'Years',
    };
  }
  return { unitRank: 9, value: Number.MAX_SAFE_INTEGER, rawNum: '', unitLabel: '' };
}

export function compareProductDuration(aName: string, bName: string): number {
  const durA = parseProductDuration(aName);
  const durB = parseProductDuration(bName);
  if (durA.unitRank !== durB.unitRank) return durA.unitRank - durB.unitRank;
  if (durA.value !== durB.value) return durA.value - durB.value;
  return (aName || '').localeCompare(bName || '');
}

export function getProductShortName(category: string, productName: string): string {
  const cat = (category || '').trim().toUpperCase();
  const raw = (productName || '').trim();
  const upper = raw.toUpperCase();

  if (!raw) return '—';

  // All DPS category products display as ITD
  if (cat === 'DPS' || cat === 'ITD') {
    return 'ITD';
  }

  // Deposit category explicit short names
  if (cat === 'DEPOSIT') {
    if (upper.includes('AL-WADEAH') || upper.includes('CURRENT DEPOSIT')) return 'AWCD';
    if (upper.includes('SHORT NOTICE') || /\bSND\b/.test(upper)) return 'SND';
    if (upper.includes('STUDENT')) return 'Student';
    if (upper.includes('MUDARABA SAVINGS DEPOSIT')) return 'MSD';
  }

  // MTDR category: duration + MTDR preserving leading zero (e.g., "100 Days MTDR", "01 Month MTDR", "01 Year MTDR")
  if (cat === 'MTDR' || upper.includes('MTDR') || upper.includes('TERM DEPOSIT')) {
    const info = parseProductDuration(raw);
    if (info.unitRank !== 9 && info.rawNum) {
      return `${info.rawNum} ${info.unitLabel} MTDR`;
    }
    return 'MTDR';
  }

  return raw.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim() || raw;
}

const DPS_MTDR_SUFFIX_KEYWORDS = new Set([
  'DAY', 'DAYS', 'MONTH', 'MONTHS', 'MON', 'MOS',
  'YEAR', 'YEARS', 'YR', 'YRS',
  'MONTHLY', 'QUARTERLY', 'YEARLY', 'WEEKLY', 'DAILY',
  'MUDARABA', 'TERM', 'DEPOSIT', 'SAVINGS', 'SCHEME', 'PENSION',
  'INSTALLMENT', 'INSTALMENT', 'DURATION', 'TENOR', 'PERIOD',
  'MATURITY', 'MTDR', 'ITD', 'DPS', 'AGB', 'ARDP', 'SND', 'AWCD',
  'ACCOUNT',
]);

const MONTH_NAME_RE =
  '(?:JANUARY|FEBRUARY|MARCH|APRIL|MAY|JUNE|JULY|AUGUST|SEPTEMBER|OCTOBER|NOVEMBER|DECEMBER|JAN|FEB|MAR|APR|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)';

const TRAILING_DURATION_RE = new RegExp(
  `(?:\\s*[-–—,/|]\\s*|\\s+)(?:\\(\\s*)?\\d+\\s*(?:DAY|DAYS|MONTH|MONTHS|MON|MOS|YEAR|YEARS|YR|YRS|D|M|Y)\\b\\.?\\s*(?:\\(S\\))?\\s*(?:\\))?\\s*$`,
  'i'
);

const TRAILING_DATE_WITH_MONTH_RE = new RegExp(
  `(?:\\s*[-–—,/|]\\s*|\\s+)(?:\\d{1,2}\\s*[-/\\s]\\s*)?${MONTH_NAME_RE}(?:\\s*[-/\\s]\\s*\\d{2,4})?\\s*$`,
  'i'
);

const TRAILING_WRAPPED_MONTH_RE = new RegExp(
  `(?:\\s*[-–—,/|]\\s*${MONTH_NAME_RE}|\\s*\\(\\s*${MONTH_NAME_RE}\\s*\\))\\s*$`,
  'i'
);

const TRAILING_PAREN_PRODUCT_TAG_RE =
  /\s*\(\s*(?:AGB|ARDP|DPS|ITD|MTDR|MONTHLY|QUARTERLY|YEARLY|S|I|\d+\s*(?:DAY|DAYS|MONTH|MONTHS|MON|MOS|YEAR|YEARS|YR|YRS))\s*\)\s*$/i;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strip leaked product name, duration, tenor, or month fragments from the end of
 * DPS/ITD and MTDR account names without affecting Deposit or normal personal names.
 */
export function cleanAccountName(
  accountName: string,
  category?: string,
  productName?: string
): string {
  const original = String(accountName || '').replace(/\s+/g, ' ').trim();
  if (!original) return '';

  const cat = String(category || '').trim().toUpperCase();
  const prod = String(productName || '').replace(/\s+/g, ' ').trim();
  const prodUpper = prod.toUpperCase();

  const isDpsOrMtdr =
    cat === 'DPS' ||
    cat === 'ITD' ||
    cat === 'MTDR' ||
    /\b(MTDR|ITD|DPS|TERM DEPOSIT|MONTHLY DEPOSIT|DEPOSIT PENSION|DEPOSIT SCHEME)\b/i.test(prodUpper) ||
    /\b\d+\s*(DAY|DAYS|MONTH|MONTHS|MON|MOS|YEAR|YEARS|YR|YRS)\b/i.test(prodUpper);

  if (!isDpsOrMtdr) return original;

  let cleaned = original;
  const prodWordSet = new Set(
    prodUpper
      .replace(/[()[\]{},.;:!?/|\\-]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
  );

  // Repeatedly trim trailing product/duration/month fragments while keeping a non-empty name
  for (let pass = 0; pass < 8; pass++) {
    const prev = cleaned;

    // 1. Exact trailing product name (plain, dashed, or parenthesized)
    if (prod.length >= 3) {
      const exactProdRe = new RegExp(
        `(?:\\s*[-–—,/|]\\s*|\\s+)(?:\\(\\s*)?${escapeRegex(prod)}(?:\\s*\\))?\\s*$`,
        'i'
      );
      const next = cleaned.replace(exactProdRe, '').trim();
      if (next.length >= 2) cleaned = next;
    }

    // 2. Trailing parenthesized product/duration tag, e.g. "(AgB)", "(03 Months)", "(MTDR)"
    {
      const next = cleaned.replace(TRAILING_PAREN_PRODUCT_TAG_RE, '').trim();
      if (next.length >= 2) cleaned = next;
    }

    // 3. Trailing numeric duration, e.g. "03 Months", "12 Month(s)", "01 Year", "100 Days", "36M"
    {
      const next = cleaned.replace(TRAILING_DURATION_RE, '').trim();
      if (next.length >= 2) cleaned = next;
    }

    // 4. Trailing date/month-with-year or wrapped/dashed month name (e.g. "- March", "(Jan)", "15-Mar-2025")
    {
      const nextWrapped = cleaned.replace(TRAILING_WRAPPED_MONTH_RE, '').trim();
      if (nextWrapped.length >= 2) cleaned = nextWrapped;
      if (/\d{2,4}\s*$/.test(cleaned)) {
        const nextDate = cleaned.replace(TRAILING_DATE_WITH_MONTH_RE, '').trim();
        if (nextDate.length >= 2) cleaned = nextDate;
      }
    }

    // 5. Trailing single word that is clearly a product/duration/month keyword belonging to productName
    {
      const parts = cleaned.split(/\s+/);
      if (parts.length >= 2) {
        const lastRaw = parts[parts.length - 1];
        const lastClean = lastRaw.replace(/^[([{-–—,/|]+|[)\]}.,;:|/-]+$/g, '').toUpperCase();
        const isProductKeyword =
          DPS_MTDR_SUFFIX_KEYWORDS.has(lastClean) &&
          (prodWordSet.size === 0 || prodWordSet.has(lastClean) || /^(MONTH|MONTHS|YEAR|YEARS|DAY|DAYS|MONTHLY|MTDR|ITD|DPS|AGB|ARDP)$/.test(lastClean));
        const isProductMonthWord =
          prodWordSet.has(lastClean) &&
          new RegExp(`^${MONTH_NAME_RE}$`, 'i').test(lastClean);

        if (isProductKeyword || isProductMonthWord) {
          const candidate = parts
            .slice(0, -1)
            .join(' ')
            .replace(/[\s\-–—,/|]+$/, '')
            .trim();
          if (candidate.length >= 2) {
            cleaned = candidate;
          }
        }
      }
    }

    // Trim dangling punctuation left after stripping
    cleaned = cleaned.replace(/[\s\-–—,/|]+$/, '').trim();
    if (cleaned === prev) break;
  }

  return cleaned || original;
}

export function formatBamelcoTimestamp(ts: any): string {
  if (!ts) return '—';
  let date: Date | null = null;
  if (typeof ts?.toDate === 'function') {
    date = ts.toDate();
  } else if (ts instanceof Date) {
    date = ts;
  } else if (typeof ts === 'string' || typeof ts === 'number') {
    const parsed = new Date(ts);
    if (!Number.isNaN(parsed.getTime())) date = parsed;
  }
  if (!date) return '—';
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

/**
 * Atomic single-account BAMELCO status update.
 * Updates outlet_accounts/{accountId} and inserts a bamelco_status_history doc
 * in the exact same Firestore transaction so status can never change without history.
 */
export async function updateBamelcoStatusAtomic(params: {
  accountId: string;
  accountNo: string;
  accountName: string;
  productName: string;
  category: string;
  newStatus: BamelcoStatus;
  updatedBy: string;
  note?: string;
  updateMethod?: BamelcoUpdateMethod;
  batchId?: string | null;
}): Promise<{
  previousStatus: string;
  completionDate: string | null;
  historyEntry: BamelcoHistoryRecord;
}> {
  const now = new Date();
  const todayIso = getLocalDateString(now);
  const timeStr = getLocalTimeString(now);
  const accountRef = doc(db, 'outlet_accounts', params.accountId);
  const historyRef = doc(collection(db, 'bamelco_status_history'));
  const method: BamelcoUpdateMethod = params.updateMethod || 'Individual';
  const completionDate = params.newStatus === 'COMPLETED' ? todayIso : null;

  let previousStatus = 'NOT SET';

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(accountRef);
    if (!snap.exists()) {
      throw new Error(`Account ${params.accountNo} does not exist.`);
    }
    const currentData = snap.data() as any;
    previousStatus = normalizeBamelcoStatus(currentData.bamelcoStatus) || 'NOT SET';

    if (previousStatus === params.newStatus) {
      throw new Error(`Account is already ${params.newStatus}.`);
    }

    const accountUpdates: Record<string, any> = {
      bamelcoStatus: params.newStatus,
      bamelcoStatusUpdatedAt: serverTimestamp(),
      bamelcoUpdatedBy: params.updatedBy,
      updatedAt: serverTimestamp(),
    };
    if (params.newStatus === 'COMPLETED') {
      accountUpdates.bamelcoCompletedDate = todayIso;
      accountUpdates.bamelcoCompletedAt = serverTimestamp();
    } else {
      accountUpdates.bamelcoCompletedDate = null;
      accountUpdates.bamelcoCompletedAt = null;
    }

    tx.update(accountRef, accountUpdates);

    tx.set(historyRef, {
      id: historyRef.id,
      account_id: params.accountId,
      accountNo: params.accountNo,
      accountName: params.accountName,
      productName: params.productName,
      category: params.category,
      previous_status: previousStatus,
      new_status: params.newStatus,
      update_method: method,
      batch_id: params.batchId ?? null,
      note: (params.note || '').trim(),
      updated_date: todayIso,
      updated_time: timeStr,
      updated_at: serverTimestamp(),
      updated_by: params.updatedBy,
    });
  });

  return {
    previousStatus,
    completionDate,
    historyEntry: {
      id: historyRef.id,
      account_id: params.accountId,
      accountNo: params.accountNo,
      accountName: params.accountName,
      productName: params.productName,
      category: params.category,
      previous_status: previousStatus,
      new_status: params.newStatus,
      update_method: method,
      batch_id: params.batchId ?? null,
      note: (params.note || '').trim() || undefined,
      updated_date: todayIso,
      updated_time: timeStr,
      updated_at: now,
      updated_by: params.updatedBy,
    },
  };
}

/**
 * Fetch BAMELCO change history for a single account from bamelco_status_history
 * without requiring a composite Firestore index.
 */
export async function fetchAccountBamelcoHistory(accountId: string): Promise<BamelcoHistoryRecord[]> {
  const q = query(
    collection(db, 'bamelco_status_history'),
    where('account_id', '==', accountId),
    limit(100)
  );
  const snap = await getDocs(q);
  const list: BamelcoHistoryRecord[] = snap.docs.map((d) => {
    const data = d.data() as any;
    return {
      id: d.id,
      account_id: String(data.account_id || accountId),
      accountNo: String(data.accountNo || accountId),
      accountName: String(data.accountName || ''),
      productName: String(data.productName || ''),
      category: String(data.category || ''),
      previous_status: String(data.previous_status || 'NOT SET'),
      new_status: (normalizeBamelcoStatus(data.new_status) || 'PENDING') as BamelcoStatus,
      update_method: data.update_method === 'Bulk' ? 'Bulk' : 'Individual',
      batch_id: data.batch_id ? String(data.batch_id) : null,
      note: data.note ? String(data.note) : undefined,
      updated_date: String(data.updated_date || ''),
      updated_time: String(data.updated_time || ''),
      updated_at: data.updated_at,
      updated_by: String(data.updated_by || 'Unknown'),
    };
  });

  return list.sort((a, b) => {
    const ta = a.updated_at?.toMillis ? a.updated_at.toMillis() : new Date(a.updated_at || 0).getTime();
    const tb = b.updated_at?.toMillis ? b.updated_at.toMillis() : new Date(b.updated_at || 0).getTime();
    return tb - ta;
  });
}

/**
 * Chunked atomic bulk update to mark PENDING accounts as COMPLETED.
 * Re-verifies every candidate against live Firestore before committing.
 * Each account update and its bamelco_status_history entry share the exact same writeBatch.
 */
export async function executeBamelcoBulkUpdate(params: {
  candidateAccountIds: string[];
  fromDate: string;
  toDate: string;
  category: string;
  productName: string;
  note?: string;
  updatedBy: string;
  onProgress?: (processed: number, total: number) => void;
}): Promise<{
  batchId: string;
  totalSelected: number;
  totalSuccess: number;
  totalFailed: number;
  skippedAlreadyCompleted: number;
  failedAccounts: { accountNo: string; accountName: string; reason: string }[];
  updatedIds: string[];
  completionDate: string;
}> {
  const batchId = generateBamelcoBatchId();
  const now = new Date();
  const todayIso = getLocalDateString(now);
  const timeStr = getLocalTimeString(now);
  const candidateSet = new Set(params.candidateAccountIds);

  // Re-verify live status right before committing (protects against stale preview)
  const freshEntries = await getOutletAccountsDocs(true);
  const eligible: {
    id: string;
    accountNo: string;
    accountName: string;
    productName: string;
    category: string;
    previousStatus: string;
  }[] = [];
  let skippedAlreadyCompleted = 0;

  for (const d of freshEntries) {
    if (!candidateSet.has(d.id)) continue;
    const data = d.data() as any;
    if (data.archived) continue;
    const curBamelco = normalizeBamelcoStatus(data.bamelcoStatus);
    if (curBamelco !== 'PENDING') {
      if (curBamelco === 'COMPLETED') skippedAlreadyCompleted++;
      continue;
    }
    const isoOpen = displayToIsoDate(String(data.openDate || ''));
    if (!isoOpen || isoOpen < params.fromDate || isoOpen > params.toDate) continue;
    if (params.category !== 'ALL' && String(data.category || '') !== params.category) continue;
    if (params.productName !== 'ALL' && String(data.productName || '') !== params.productName) continue;

    eligible.push({
      id: d.id,
      accountNo: String(data.accountNo || d.id).trim(),
      accountName: String(data.accountName || ''),
      productName: String(data.productName || ''),
      category: String(data.category || 'Deposit'),
      previousStatus: 'PENDING',
    });
  }

  const totalSelected = eligible.length;
  let totalSuccess = 0;
  let totalFailed = 0;
  const failedAccounts: { accountNo: string; accountName: string; reason: string }[] = [];
  const updatedIds: string[] = [];

  // 2 ops per account (update outlet_accounts + create bamelco_status_history) => 180 accounts = 360 ops (< 500 limit)
  const CHUNK_SIZE = 180;
  params.onProgress?.(0, totalSelected);

  for (let i = 0; i < eligible.length; i += CHUNK_SIZE) {
    const chunk = eligible.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);

    for (const acc of chunk) {
      const accRef = doc(db, 'outlet_accounts', acc.id);
      batch.update(accRef, {
        bamelcoStatus: 'COMPLETED',
        bamelcoCompletedDate: todayIso,
        bamelcoCompletedAt: serverTimestamp(),
        bamelcoStatusUpdatedAt: serverTimestamp(),
        bamelcoUpdatedBy: params.updatedBy,
        updatedAt: serverTimestamp(),
      });

      const histRef = doc(collection(db, 'bamelco_status_history'));
      batch.set(histRef, {
        id: histRef.id,
        account_id: acc.id,
        accountNo: acc.accountNo,
        accountName: acc.accountName,
        productName: acc.productName,
        category: acc.category,
        previous_status: acc.previousStatus,
        new_status: 'COMPLETED',
        update_method: 'Bulk',
        batch_id: batchId,
        note: (params.note || `Bulk completed (${params.fromDate} to ${params.toDate})`).trim(),
        updated_date: todayIso,
        updated_time: timeStr,
        updated_at: serverTimestamp(),
        updated_by: params.updatedBy,
      });
    }

    try {
      await batch.commit();
      totalSuccess += chunk.length;
      for (const acc of chunk) updatedIds.push(acc.id);
    } catch (err: any) {
      console.error('BAMELCO bulk chunk commit error:', err);
      const reason = err?.message || 'Batch commit failed';
      totalFailed += chunk.length;
      for (const acc of chunk) {
        if (failedAccounts.length < 50) {
          failedAccounts.push({
            accountNo: acc.accountNo,
            accountName: acc.accountName,
            reason,
          });
        }
      }
    }

    params.onProgress?.(Math.min(i + chunk.length, totalSelected), totalSelected);
  }

  // Record batch summary document
  const batchStatus: 'completed' | 'partial' | 'failed' =
    totalFailed === 0 ? 'completed' : totalSuccess > 0 ? 'partial' : 'failed';

  const batchRef = doc(db, 'bamelco_bulk_batches', batchId);
  await writeBatch(db)
    .set(batchRef, {
      id: batchId,
      from_date: params.fromDate,
      to_date: params.toDate,
      category: params.category,
      product_id: params.productName,
      total_selected: totalSelected,
      total_success: totalSuccess,
      total_failed: totalFailed,
      status: batchStatus,
      failed_accounts: failedAccounts.slice(0, 50),
      note: (params.note || '').trim(),
      created_at: serverTimestamp(),
      created_by: params.updatedBy,
    })
    .commit();

  if (updatedIds.length > 0) {
    patchOutletAccountsInCache(updatedIds, {
      bamelcoStatus: 'COMPLETED',
      bamelcoCompletedDate: todayIso,
      bamelcoUpdatedBy: params.updatedBy,
    });
  }

  return {
    batchId,
    totalSelected,
    totalSuccess,
    totalFailed,
    skippedAlreadyCompleted,
    failedAccounts,
    updatedIds,
    completionDate: todayIso,
  };
}

export async function exportBamelcoPdfReport(params: {
  summary: {
    total: number;
    pending: number;
    completed: number;
    notSet: number;
    completionPct: number;
  };
  productRows: {
    category: string;
    productName: string;
    total: number;
    pending: number;
    completed: number;
    completionPct: number;
  }[];
  dateRows: {
    date: string;
    count: number;
    productsSummary: string;
  }[];
  generatedBy: string;
}) {
  const { jsPDF } = await import('jspdf');
  const autoTableModule = await import('jspdf-autotable');
  const autoTable = autoTableModule.default || (autoTableModule as any);

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const printDate = new Date().toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });

  // Header matching bank register identity
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(14);
  pdf.text('Al-Arafah Islami Bank PLC', pageWidth / 2, 40, { align: 'center' });
  pdf.setFontSize(11);
  pdf.text('SPS Bazar Outlet — BAMELCO Management Report', pageWidth / 2, 57, { align: 'center' });
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(9);
  pdf.text(`Generated: ${printDate}   |   By: ${params.generatedBy}`, pageWidth / 2, 72, {
    align: 'center',
  });

  // Summary Table
  autoTable(pdf, {
    startY: 88,
    head: [['Total Accounts', 'Pending', 'Completed', 'Completion %', 'Not Set (Legacy)']],
    body: [
      [
        String(params.summary.total),
        String(params.summary.pending),
        String(params.summary.completed),
        `${params.summary.completionPct.toFixed(1)}%`,
        String(params.summary.notSet),
      ],
    ],
    theme: 'grid',
    headStyles: { fillColor: [255, 255, 255], textColor: [15, 23, 42], lineColor: [15, 23, 42], lineWidth: 0.7 },
    bodyStyles: { textColor: [15, 23, 42], lineColor: [15, 23, 42], lineWidth: 0.5, halign: 'center', fontStyle: 'bold' },
  });

  const afterSummaryY = (pdf as any).lastAutoTable.finalY + 20;
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(10);
  pdf.text('Product-wise BAMELCO Status Breakdown', 40, afterSummaryY);

  autoTable(pdf, {
    startY: afterSummaryY + 8,
    head: [['Category', 'Product Name', 'Total', 'Pending', 'Completed', 'Completion %']],
    body: params.productRows.map((r) => [
      r.category,
      r.productName,
      String(r.total),
      String(r.pending),
      String(r.completed),
      `${r.completionPct.toFixed(1)}%`,
    ]),
    theme: 'grid',
    styles: { fontSize: 8.5, lineColor: [15, 23, 42], lineWidth: 0.5, textColor: [15, 23, 42] },
    headStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontStyle: 'bold' },
    columnStyles: {
      2: { halign: 'center' },
      3: { halign: 'center' },
      4: { halign: 'center' },
      5: { halign: 'center' },
    },
  });

  const afterProductY = (pdf as any).lastAutoTable.finalY + 22;
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(10);
  pdf.text('Date-wise Completion Report', 40, afterProductY);

  autoTable(pdf, {
    startY: afterProductY + 8,
    head: [['Completion Date', 'Completed Accounts', 'Products']],
    body:
      params.dateRows.length > 0
        ? params.dateRows.map((r) => [r.date, String(r.count), r.productsSummary])
        : [['—', '0', 'No completion dates recorded yet']],
    theme: 'grid',
    styles: { fontSize: 8.5, lineColor: [15, 23, 42], lineWidth: 0.5, textColor: [15, 23, 42] },
    headStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontStyle: 'bold' },
    columnStyles: {
      0: { cellWidth: 110, halign: 'center' },
      1: { cellWidth: 110, halign: 'center' },
    },
  });

  pdf.save(`BAMELCO-Report-${getLocalDateString()}.pdf`);
}
