import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { getLocalDateString } from './utils';
import {
  getCachedReportBatches,
  invalidateReportBatchesCache,
  patchOutletAccountsInCache,
  setCachedReportBatches,
} from './accountsCache';
import {
  type BamelcoStatus,
  cleanAccountName,
  displayToIsoDate,
  getProductShortName,
  normalizeBamelcoStatus,
  getLocalTimeString,
} from './bamelco';
import type { AccountCategory } from '../AddAccount';

export const FIXED_BANK_NAME_BN = 'আল-আরাফা ইসলামি ব্যাংক পিএলসি';
export const FIXED_OUTLET_NAME_BN = 'এসপিএস বাজার আউটলেট';
export const REPORT_01_TITLE = 'শাখা বামেলকো';
export const REPORT_01_DEFAULT_LINK_BRANCH = 'মস্তফাপুর';
export const REPORT_01_OUTLET_LINE = 'আউটলেটের নামঃ এসপিএস বাজার আউটলেট।';
export const OLD_REPORT_01_DEFAULT_INSTRUCTION =
  'উদ্বধনের পর থেকে এ পর্যন্তযত গুলো হিসাব খোলা হয়েছে ঐ গুলো হিসাব ফর্ম লিংকব্রাঞ্চ-এ পাঠানো হয়েছে, প্রত্যেক আউটলেট ব্যবস্থাপক/অপারেশন ব্যবস্থাপকে উক্ত হিসাবগুলোর তথ্য নিম্নবর্ণিত ছকঅনুযায়ী এজেন্ট ব্যাংকিং ডিভিশনে সংশ্লিষ্ট মনিটরিং কর্মকর্তাকে প্রেরণ করার জন্য নির্দেশ দেওয়া হলো।';
export const REPORT_01_DEFAULT_INSTRUCTION =
  'উদ্বোধনের পর থেকে অদ্যাবধি যতগুলো হিসাব খোলা হয়েছে, সেসব হিসাবের ফরম লিংক ব্রাঞ্চে পাঠানো হয়েছে। প্রত্যেক আউটলেট ব্যবস্থাপক/অপারেশন ব্যবস্থাপককে উক্ত হিসাবগুলোর তথ্য নিম্নবর্ণিত ছক অনুযায়ী এজেন্ট ব্যাংকিং ডিভিশনের সংশ্লিষ্ট মনিটরিং কর্মকর্তার নিকট প্রেরণের জন্য নির্দেশ প্রদান করা হলো।';
export const REPORT_01_SIGNATURES = [
  'আউটলেট ম্যানেজার/অপারেশন ম্যানেজার',
  'শাখা বামেলকো',
  'শাখা ব্যবস্থাপক',
];
export const REPORT_02_TITLE = 'শাখায় পাঠানো ফরমের বিস্তারিত তালিকা';
export const REPORT_02_MANAGER_LINE = 'আউটলেট ম্যানেজার/অপারেসন ম্যানেজার';
export const REPORT_02_SUBJECT_LINE = 'বিষয়ঃ আপনাদের প্রেরিত ফরম স্বক্ষর ও সংক্ষণ প্রসঙ্গে।';
export const REPORT_02_TYPE_HEADER = 'হিসাবের ধরন';
export const REPORT_02_FOOTER_LINE =
  'আপনাদের প্রেরিত উপরোক্ত ফরম বামেলকো ও শাখা ব্যবস্থাপক কর্তৃক স্বাক্ষর ও সংরক্ষিত হয়েছে।';
export const REPORT_02_SIGNATURES = [
  'ফরম প্রদানকারির স্বাক্ষর',
  'ফরম গ্রহনকারির স্বাক্ষর',
  'শাখা কর্মকর্তার স্বাক্ষর',
  'শাখা ব্যবস্থাপকের স্বাক্ষর',
];

export const SUMMARY_ROW_KEYS = [
  'current',
  'snd',
  'savings_student',
  'savings_misc',
  'itd',
  'mtdr',
] as const;

export type SummaryRowKey = (typeof SUMMARY_ROW_KEYS)[number];

export const SUMMARY_ROW_LABELS: Record<SummaryRowKey, string> = {
  current: 'চলতি',
  snd: 'এসএনডি',
  savings_student: 'সঞ্চয়ী(স্টুডেন্ট)',
  savings_misc: 'সঞ্চয়ী (বিবিধ)',
  itd: 'আইটিডি',
  mtdr: 'এমটিডিআর',
};

/**
 * Exact Deposit product order extracted from public/assets/aistudio/MSD-1_41bcdd71.pdf
 * (Page 1 → Page 23). Any additional Deposit products appear after these in natural order.
 */
export const PDF_DEPOSIT_PRODUCT_ORDER = [
  'AL-WADEAH CURRENT DEPOSIT (AGB)',
  'MSD MEMBERSHIP ACCOUNT (ARDP)',
  'MUDARABA SAVINGS DEPOSIT (AGB)',
  'MUDARABA SAVINGS DEPOSIT (STUDENT)',
  'MUDARABA SHORT NOTICE DEPOSIT (AGB)',
];

export interface ReportAccountItem {
  id: string;
  slNo: number;
  accountNo: string;
  accountName: string;
  mobileNo: string;
  openDate: string;
  openDateIso: string;
  category: AccountCategory;
  productName: string;
  status: string;
  bamelcoStatus?: BamelcoStatus;
  archived: boolean;
}

export interface SummaryReportRow {
  key: SummaryRowKey;
  label: string;
  totalOpened: number;
  sentToBranch: number;
  completedPreviously: number;
  selectedInBatch: number;
  retainedInOutlet: number;
  bamelcoSigned?: number;
  bamelcoUnsigned?: number;
  managerSigned?: number;
  managerUnsigned?: number;
}

export interface SummaryReportTotals {
  totalOpened: number;
  sentToBranch: number;
  retainedInOutlet: number;
  bamelcoSigned?: number;
  bamelcoUnsigned?: number;
  managerSigned?: number;
  managerUnsigned?: number;
}

export interface BamelcoReportBatchRecord {
  id: string;
  report_date: string;
  report_date_bn: string;
  cutoff_date_iso?: string;
  cutoff_date_bn?: string;
  outlet_name: string;
  link_branch: string;
  instruction_text: string;
  total_pending: number;
  total_selected: number;
  total_retained: number;
  selected_account_nos: string[];
  selected_account_ids: string[];
  summary_rows?: SummaryReportRow[];
  summary_totals: SummaryReportTotals;
  created_by: string;
  created_at?: any;
}

export function normalizeProductKey(name: string): string {
  return (name || '').trim().replace(/\s+/g, ' ').toUpperCase();
}

export function toBanglaDigits(input: string | number): string {
  const map = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  return String(input).replace(/\d/g, (d) => map[Number(d)]);
}

export function formatBengaliDate(date: Date = new Date()): string {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = String(date.getFullYear());
  return toBanglaDigits(`${dd}.${mm}.${yyyy}`);
}

export function formatBengaliSlashDate(date: Date = new Date()): string {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = String(date.getFullYear());
  return toBanglaDigits(`${dd}/${mm}/${yyyy}`);
}

export function isValidIsoDate(val?: string): val is string {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val);
}

/**
 * Find the latest account opening date (YYYY-MM-DD) among the provided accounts.
 * Returns empty string if none have a valid opening date.
 */
export function getLatestOpeningDateIso(accounts: { openDateIso?: string }[]): string {
  let latest = '';
  for (const acc of accounts) {
    const iso = (acc.openDateIso || '').trim();
    if (isValidIsoDate(iso) && (!latest || iso > latest)) {
      latest = iso;
    }
  }
  return latest;
}

/**
 * Format an ISO date (YYYY-MM-DD) as dd/mm/yyyy in Bangla digits.
 * Falls back to today's date when empty or invalid.
 */
export function formatIsoToBengaliSlashDate(isoDate?: string): string {
  if (isValidIsoDate(isoDate)) {
    const [y, m, d] = isoDate.split('-');
    return toBanglaDigits(`${d}/${m}/${y}`);
  }
  return formatBengaliSlashDate(new Date());
}

export function getReport01DatesBn(isoDate?: string): {
  reportDateSlashBn: string;
  prevDateSlashBn: string;
} {
  let base = new Date();
  if (isValidIsoDate(isoDate)) {
    const [y, m, d] = isoDate.split('-').map(Number);
    base = new Date(y, m - 1, d);
  }
  const prev = new Date(base.getFullYear(), base.getMonth(), base.getDate() - 1);
  return {
    reportDateSlashBn: formatBengaliSlashDate(base),
    prevDateSlashBn: formatBengaliSlashDate(prev),
  };
}

export function formatStandardDate(date: Date = new Date()): string {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = String(date.getFullYear());
  return `${dd}/${mm}/${yyyy}`;
}

export function generateReportBatchId(): string {
  const now = new Date();
  const datePart = getLocalDateString(now).replace(/-/g, '');
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `BMLR-${datePart}-${hh}${mm}${ss}-${rand}`;
}

/**
 * Parse numeric duration and unit from a product name (used for ITD/DPS & MTDR sorting).
 * Unit rank: days = 0, months = 1, years = 2, unknown = 9.
 */
export function parseDurationInfo(productName: string): {
  unitRank: number;
  value: number;
  label: string;
} {
  const raw = (productName || '').trim();
  const match = raw.match(/(\d+)\s*(DAY|DAYS|MONTH|MONTHS|YEAR|YEARS|YR|YRS|MON|MOS)\b/i);
  if (!match) {
    return { unitRank: 9, value: Number.MAX_SAFE_INTEGER, label: '' };
  }
  const value = Number(match[1]);
  const unitRaw = match[2].toLowerCase();

  if (unitRaw.startsWith('day')) {
    return {
      unitRank: 0,
      value,
      label: value === 1 ? '1 Day' : `${value} Days`,
    };
  }
  if (unitRaw.startsWith('mon')) {
    return {
      unitRank: 1,
      value,
      label: value === 1 ? '1 Month' : `${value} Months`,
    };
  }
  if (unitRaw.startsWith('y')) {
    return {
      unitRank: 2,
      value,
      label: value === 1 ? '1 Year' : `${value} Years`,
    };
  }
  return { unitRank: 9, value: Number.MAX_SAFE_INTEGER, label: '' };
}

export function extractProductDuration(category: string, productName: string): string {
  const cat = (category || '').trim().toUpperCase();
  if (cat === 'DEPOSIT') return '—';
  const info = parseDurationInfo(productName);
  return info.label || '—';
}

/**
 * Concise account type label for Report 02 column:
 * হিসাবের ধরন সঞ্চয়ী/চলতি/এসএনডি/এমটিডিআর/আইটিডি
 */
export function getDetailedAccountTypeLabel(category: string, productName: string): string {
  return getProductShortName(category, productName);
}

export function getDepositProductRank(productName: string): number {
  const key = normalizeProductKey(productName);
  const exactIdx = PDF_DEPOSIT_PRODUCT_ORDER.indexOf(key);
  if (exactIdx !== -1) return exactIdx;

  // Safe fuzzy match if PDF formatting differs by spacing or parenthesis casing
  if (key.includes('AL-WADEAH') || key.includes('CURRENT DEPOSIT')) return 0;
  if (key.includes('MEMBERSHIP')) return 1;
  if (key.includes('MUDARABA SAVINGS DEPOSIT') && key.includes('STUDENT')) return 3;
  if (key.includes('MUDARABA SAVINGS DEPOSIT')) return 2;
  if (key.includes('SHORT NOTICE') || /\bSND\b/.test(key)) return 4;
  return 100;
}

export function getCategoryOrder(category: string): number {
  const cat = (category || '').trim().toUpperCase();
  if (cat === 'DEPOSIT') return 0;
  if (cat === 'DPS' || cat === 'ITD') return 1;
  if (cat === 'MTDR') return 2;
  return 3;
}

/**
 * Strict report sorting rules:
 * 1. Category: Deposit → ITD (DPS) → MTDR
 * 2. Deposit: exact original PDF product order, then DB product-wise slNo ascending
 * 3. ITD (DPS): duration smallest → largest (2Y, 3Y, 5Y, 8Y, 10Y...), then slNo ascending
 * 4. MTDR: Days → Months → Years (each ascending), then slNo ascending
 */
export function sortAccountsForBamelcoReport<T extends ReportAccountItem>(accounts: T[]): T[] {
  return [...accounts].sort((a, b) => {
    const catA = getCategoryOrder(a.category);
    const catB = getCategoryOrder(b.category);
    if (catA !== catB) return catA - catB;

    if (catA === 0) {
      // Deposit: exact PDF product order
      const rankA = getDepositProductRank(a.productName);
      const rankB = getDepositProductRank(b.productName);
      if (rankA !== rankB) return rankA - rankB;
      const prodCmp = normalizeProductKey(a.productName).localeCompare(normalizeProductKey(b.productName));
      if (prodCmp !== 0) return prodCmp;
    } else if (catA === 1) {
      // ITD (DPS): duration smallest to largest (typically years)
      const durA = parseDurationInfo(a.productName);
      const durB = parseDurationInfo(b.productName);
      if (durA.unitRank !== durB.unitRank) return durA.unitRank - durB.unitRank;
      if (durA.value !== durB.value) return durA.value - durB.value;
      const prodCmp = normalizeProductKey(a.productName).localeCompare(normalizeProductKey(b.productName));
      if (prodCmp !== 0) return prodCmp;
    } else if (catA === 2) {
      // MTDR: Days first → Months → Years, ascending numeric duration
      const durA = parseDurationInfo(a.productName);
      const durB = parseDurationInfo(b.productName);
      if (durA.unitRank !== durB.unitRank) return durA.unitRank - durB.unitRank;
      if (durA.value !== durB.value) return durA.value - durB.value;
      const prodCmp = normalizeProductKey(a.productName).localeCompare(normalizeProductKey(b.productName));
      if (prodCmp !== 0) return prodCmp;
    } else {
      const prodCmp = normalizeProductKey(a.productName).localeCompare(normalizeProductKey(b.productName));
      if (prodCmp !== 0) return prodCmp;
    }

    // DB product-wise serial number (ascending, never altered)
    const slA = Number.isFinite(a.slNo) && a.slNo > 0 ? a.slNo : Number.MAX_SAFE_INTEGER;
    const slB = Number.isFinite(b.slNo) && b.slNo > 0 ? b.slNo : Number.MAX_SAFE_INTEGER;
    if (slA !== slB) return slA - slB;

    return a.accountNo.localeCompare(b.accountNo);
  });
}

/**
 * Deduplicate accounts strictly by trimmed accountNo (keeping the first encountered).
 */
export function deduplicateByAccountNo<T extends { accountNo: string }>(accounts: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const acc of accounts) {
    const key = (acc.accountNo || '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(acc);
  }
  return out;
}

/**
 * Classify an account into Report 01 Sheet 1 exact row categories.
 */
export function classifySummaryRow(category: string, productName: string): SummaryRowKey {
  const cat = (category || '').trim().toUpperCase();
  const upper = normalizeProductKey(productName);

  if (cat === 'DPS' || cat === 'ITD') return 'itd';
  if (cat === 'MTDR' || upper.includes('MTDR') || upper.includes('TERM DEPOSIT')) return 'mtdr';
  if (upper.includes('AL-WADEAH') || upper.includes('CURRENT DEPOSIT')) return 'current';
  if (upper.includes('SHORT NOTICE') || /\bSND\b/.test(upper)) return 'snd';
  if (upper.includes('STUDENT')) return 'savings_student';
  return 'savings_misc';
}

/**
 * Compute real database counts for Report 01 (`শাখা বামেলকো`).
 * - totalOpened: active deduped accounts matching the row up to cutoffDateIso (inclusive).
 * - sentToBranch: checked (selected) Pending accounts being sent in this batch.
 * - retainedInOutlet: unchecked Pending accounts (and legacy unstatused) within cutoffDateIso.
 * - bamelcoSigned / managerSigned default to (totalOpened - retainedInOutlet) with unsigned = 0.
 */
export function computeSummaryReportRows(
  allActiveAccounts: ReportAccountItem[],
  selectedAccountNos: Set<string>,
  cutoffDateIso?: string,
  treatSelectedAsSent = false
): {
  rows: SummaryReportRow[];
  totals: {
    totalOpened: number;
    sentToBranch: number;
    completedPreviously: number;
    selectedInBatch: number;
    retainedInOutlet: number;
    bamelcoSigned: number;
    bamelcoUnsigned: number;
    managerSigned: number;
    managerUnsigned: number;
  };
} {
  const dedupedActive = deduplicateByAccountNo(allActiveAccounts.filter((a) => !a.archived));
  const useCutoff = isValidIsoDate(cutoffDateIso);

  const buckets: Record<SummaryRowKey, SummaryReportRow> = {
    current: { key: 'current', label: SUMMARY_ROW_LABELS.current, totalOpened: 0, sentToBranch: 0, completedPreviously: 0, selectedInBatch: 0, retainedInOutlet: 0, bamelcoSigned: 0, bamelcoUnsigned: 0, managerSigned: 0, managerUnsigned: 0 },
    snd: { key: 'snd', label: SUMMARY_ROW_LABELS.snd, totalOpened: 0, sentToBranch: 0, completedPreviously: 0, selectedInBatch: 0, retainedInOutlet: 0, bamelcoSigned: 0, bamelcoUnsigned: 0, managerSigned: 0, managerUnsigned: 0 },
    savings_student: { key: 'savings_student', label: SUMMARY_ROW_LABELS.savings_student, totalOpened: 0, sentToBranch: 0, completedPreviously: 0, selectedInBatch: 0, retainedInOutlet: 0, bamelcoSigned: 0, bamelcoUnsigned: 0, managerSigned: 0, managerUnsigned: 0 },
    savings_misc: { key: 'savings_misc', label: SUMMARY_ROW_LABELS.savings_misc, totalOpened: 0, sentToBranch: 0, completedPreviously: 0, selectedInBatch: 0, retainedInOutlet: 0, bamelcoSigned: 0, bamelcoUnsigned: 0, managerSigned: 0, managerUnsigned: 0 },
    itd: { key: 'itd', label: SUMMARY_ROW_LABELS.itd, totalOpened: 0, sentToBranch: 0, completedPreviously: 0, selectedInBatch: 0, retainedInOutlet: 0, bamelcoSigned: 0, bamelcoUnsigned: 0, managerSigned: 0, managerUnsigned: 0 },
    mtdr: { key: 'mtdr', label: SUMMARY_ROW_LABELS.mtdr, totalOpened: 0, sentToBranch: 0, completedPreviously: 0, selectedInBatch: 0, retainedInOutlet: 0, bamelcoSigned: 0, bamelcoUnsigned: 0, managerSigned: 0, managerUnsigned: 0 },
  };

  for (const acc of dedupedActive) {
    const isSelected = selectedAccountNos.has(acc.accountNo);
    if (useCutoff && !isSelected && isValidIsoDate(acc.openDateIso) && acc.openDateIso > cutoffDateIso) {
      continue;
    }

    const key = classifySummaryRow(acc.category, acc.productName);
    const row = buckets[key];
    row.totalOpened += 1;

    const status = normalizeBamelcoStatus(acc.bamelcoStatus);
    if (treatSelectedAsSent && isSelected) {
      row.selectedInBatch += 1;
      row.sentToBranch += 1;
    } else if (status === 'COMPLETED') {
      row.completedPreviously += 1;
    } else if (status === 'PENDING') {
      if (isSelected) {
        row.selectedInBatch += 1;
        row.sentToBranch += 1;
      } else {
        row.retainedInOutlet += 1;
      }
    } else {
      // Legacy account without bamelcoStatus — count as retained in outlet
      row.retainedInOutlet += 1;
    }
  }

  const rows = SUMMARY_ROW_KEYS.map((k) => {
    const row = buckets[k];
    const baseSigned = Math.max(0, row.totalOpened - row.retainedInOutlet);
    row.bamelcoUnsigned = 0;
    row.bamelcoSigned = baseSigned;
    row.managerUnsigned = 0;
    row.managerSigned = baseSigned;
    return row;
  });

  const totals = rows.reduce(
    (acc, r) => ({
      totalOpened: acc.totalOpened + r.totalOpened,
      sentToBranch: acc.sentToBranch + r.sentToBranch,
      completedPreviously: acc.completedPreviously + r.completedPreviously,
      selectedInBatch: acc.selectedInBatch + r.selectedInBatch,
      retainedInOutlet: acc.retainedInOutlet + r.retainedInOutlet,
      bamelcoSigned: acc.bamelcoSigned + (r.bamelcoSigned || 0),
      bamelcoUnsigned: acc.bamelcoUnsigned + (r.bamelcoUnsigned || 0),
      managerSigned: acc.managerSigned + (r.managerSigned || 0),
      managerUnsigned: acc.managerUnsigned + (r.managerUnsigned || 0),
    }),
    {
      totalOpened: 0,
      sentToBranch: 0,
      completedPreviously: 0,
      selectedInBatch: 0,
      retainedInOutlet: 0,
      bamelcoSigned: 0,
      bamelcoUnsigned: 0,
      managerSigned: 0,
      managerUnsigned: 0,
    }
  );

  return { rows, totals };
}

export function mapDocToReportAccount(d: any): ReportAccountItem {
  const data = d.data() as any;
  const openDate = String(data.openDate || '');
  const validCategories: AccountCategory[] = ['Deposit', 'DPS', 'MTDR'];
  const category = (validCategories.includes(data.category) ? data.category : 'Deposit') as AccountCategory;
  const productName = String(data.productName || '');
  return {
    id: d.id,
    slNo: Number(data.slNo || 0),
    accountNo: String(data.accountNo || d.id).trim(),
    accountName: cleanAccountName(String(data.accountName || ''), category, productName),
    mobileNo: String(data.mobileNo || ''),
    openDate,
    openDateIso: displayToIsoDate(openDate),
    category,
    productName,
    status: String(data.status || 'ACTIVATED').toUpperCase(),
    bamelcoStatus: normalizeBamelcoStatus(data.bamelcoStatus),
    archived: Boolean(data.archived),
  };
}

/**
 * Atomically mark all checked/selected accounts as COMPLETED (with bamelco_status_history
 * audit entries) AND save the report submission batch into bamelco_report_batches.
 * Unchecked accounts remain PENDING untouched. Rejects duplicate account numbers.
 */
export async function createBamelcoReportBatch(params: {
  selectedAccounts: ReportAccountItem[];
  totalPending: number;
  totalRetained: number;
  cutoffDateIso?: string;
  cutoffDateBn?: string;
  linkBranch: string;
  instructionText: string;
  summaryRows: SummaryReportRow[];
  summaryTotals: SummaryReportTotals;
  createdBy: string;
}): Promise<BamelcoReportBatchRecord> {
  const uniqueSelected = deduplicateByAccountNo<ReportAccountItem>(params.selectedAccounts);
  if (uniqueSelected.length === 0) {
    throw new Error('Please select at least one pending account.');
  }

  const now = new Date();
  const batchId = generateReportBatchId();
  const reportDateIso = getLocalDateString(now);
  const reportDateBn = formatBengaliDate(now);
  const timeStr = getLocalTimeString(now);

  const payload: BamelcoReportBatchRecord = {
    id: batchId,
    report_date: reportDateIso,
    report_date_bn: reportDateBn,
    ...(params.cutoffDateIso ? { cutoff_date_iso: params.cutoffDateIso } : {}),
    ...(params.cutoffDateBn ? { cutoff_date_bn: params.cutoffDateBn } : {}),
    outlet_name: FIXED_OUTLET_NAME_BN,
    link_branch: (params.linkBranch || '').trim(),
    instruction_text: (params.instructionText || '').trim(),
    total_pending: params.totalPending,
    total_selected: uniqueSelected.length,
    total_retained: params.totalRetained,
    selected_account_nos: uniqueSelected.map((a) => a.accountNo),
    selected_account_ids: uniqueSelected.map((a) => a.id),
    summary_rows: params.summaryRows,
    summary_totals: params.summaryTotals,
    created_by: params.createdBy,
    created_at: serverTimestamp(),
  };

  // 2 ops per account (update outlet_accounts + create bamelco_status_history) => 180 accounts = 360 ops (< 500 limit)
  const CHUNK_SIZE = 180;
  for (let i = 0; i < uniqueSelected.length; i += CHUNK_SIZE) {
    const chunk = uniqueSelected.slice(i, i + CHUNK_SIZE);
    const isLastChunk = i + CHUNK_SIZE >= uniqueSelected.length;
    const wb = writeBatch(db);

    for (const acc of chunk) {
      const prevStatus = normalizeBamelcoStatus(acc.bamelcoStatus) || 'PENDING';
      if (prevStatus !== 'COMPLETED') {
        const accRef = doc(db, 'outlet_accounts', acc.id);
        wb.update(accRef, {
          bamelcoStatus: 'COMPLETED',
          bamelcoCompletedDate: reportDateIso,
          bamelcoCompletedAt: serverTimestamp(),
          bamelcoStatusUpdatedAt: serverTimestamp(),
          bamelcoUpdatedBy: params.createdBy,
          updatedAt: serverTimestamp(),
        });

        const histRef = doc(collection(db, 'bamelco_status_history'));
        wb.set(histRef, {
          id: histRef.id,
          account_id: acc.id,
          accountNo: acc.accountNo,
          accountName: acc.accountName,
          productName: acc.productName,
          category: acc.category,
          previous_status: prevStatus,
          new_status: 'COMPLETED',
          update_method: 'Bulk',
          batch_id: batchId,
          note: `BAMELCO Report generated (${batchId})`,
          updated_date: reportDateIso,
          updated_time: timeStr,
          updated_at: serverTimestamp(),
          updated_by: params.createdBy,
        });
      }
    }

    // Write the batch record in the final chunk so no incomplete batch is created if earlier chunks fail
    if (isLastChunk) {
      wb.set(doc(db, 'bamelco_report_batches', batchId), payload);
    }

    await wb.commit();
  }

  patchOutletAccountsInCache(
    uniqueSelected.map((a) => a.id),
    {
      bamelcoStatus: 'COMPLETED',
      bamelcoCompletedDate: reportDateIso,
      bamelcoUpdatedBy: params.createdBy,
    }
  );
  invalidateReportBatchesCache();

  return {
    ...payload,
    created_at: now,
  };
}

export async function fetchRecentReportBatches(
  forceRefresh = false
): Promise<BamelcoReportBatchRecord[]> {
  if (!forceRefresh) {
    const cached = getCachedReportBatches<BamelcoReportBatchRecord>();
    if (cached) return cached;
  }

  let snap;
  try {
    snap = await getDocs(
      query(
        collection(db, 'bamelco_report_batches'),
        orderBy('created_at', 'desc'),
        limit(30)
      )
    );
  } catch {
    snap = await getDocs(collection(db, 'bamelco_report_batches'));
  }

  const list: BamelcoReportBatchRecord[] = snap.docs.map((d) => {
    const data = d.data() as any;
    return {
      id: d.id,
      report_date: String(data.report_date || ''),
      report_date_bn: String(data.report_date_bn || ''),
      ...(data.cutoff_date_iso ? { cutoff_date_iso: String(data.cutoff_date_iso) } : {}),
      ...(data.cutoff_date_bn ? { cutoff_date_bn: String(data.cutoff_date_bn) } : {}),
      outlet_name: String(data.outlet_name || FIXED_OUTLET_NAME_BN),
      link_branch: String(data.link_branch || ''),
      instruction_text: String(data.instruction_text || ''),
      total_pending: Number(data.total_pending || 0),
      total_selected: Number(data.total_selected || 0),
      total_retained: Number(data.total_retained || 0),
      selected_account_nos: Array.isArray(data.selected_account_nos)
        ? data.selected_account_nos.map(String)
        : [],
      selected_account_ids: Array.isArray(data.selected_account_ids)
        ? data.selected_account_ids.map(String)
        : [],
      summary_rows: Array.isArray(data.summary_rows) ? data.summary_rows : undefined,
      summary_totals: data.summary_totals || {
        totalOpened: 0,
        sentToBranch: 0,
        retainedInOutlet: 0,
      },
      created_by: String(data.created_by || 'Unknown'),
      created_at: data.created_at,
    };
  });

  const sorted = list.sort((a, b) => {
    const ta = a.created_at?.toMillis ? a.created_at.toMillis() : new Date(a.created_at || 0).getTime();
    const tb = b.created_at?.toMillis ? b.created_at.toMillis() : new Date(b.created_at || 0).getTime();
    return tb - ta;
  });

  setCachedReportBatches(sorted);
  return sorted;
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const THIN_BLACK_BORDER = {
  top: { style: 'thin' as const, color: { argb: 'FF0F172A' } },
  left: { style: 'thin' as const, color: { argb: 'FF0F172A' } },
  bottom: { style: 'thin' as const, color: { argb: 'FF0F172A' } },
  right: { style: 'thin' as const, color: { argb: 'FF0F172A' } },
};

/**
 * Export Report 01 (`শাখা বামেলকো`) as a formatted Excel (.xlsx) workbook matching the reference PDF with SolaimanLipi font.
 */
export async function exportSummaryReportExcel(params: {
  reportDateBn: string;
  cutoffDateBn?: string;
  prevDateBn?: string;
  linkBranch: string;
  instructionText: string;
  rows: SummaryReportRow[];
  totals: SummaryReportTotals;
  batchId?: string;
}) {
  const ExcelJSModule = await import('exceljs');
  const ExcelJS = ExcelJSModule.default || ExcelJSModule;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SPS Bazar Outlet';
  wb.created = new Date();

  const ws = wb.addWorksheet('শাখা বামেলকো', {
    pageSetup: {
      paperSize: 9, // A4
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 1,
      margins: { left: 0.5, right: 0.5, top: 0.5, bottom: 0.5, header: 0.25, footer: 0.25 },
    },
  });

  ws.columns = [
    { width: 17 }, // হিসাবের নাম
    { width: 14 }, // এযাবত কাল হিসাব খোলার সংখ্যা
    { width: 13 }, // লিংক শাখায় প্রেরিত হিসাব সংখ্যা
    { width: 13 }, // আউটলেটে বিদ্যমান হিসাব সংখ্যা
    { width: 22 }, // BAMLCO স্বাক্ষরিত
    { width: 22 }, // BAMLCO স্বাক্ষর বিহীন
    { width: 24 }, // শাখা ব্যবস্থাপক স্বাক্ষরিত
    { width: 24 }, // শাখা ব্যবস্থাপক স্বাক্ষর বিহীন
  ];

  const BLACK_BORDER = {
    top: { style: 'thin' as const, color: { argb: 'FF000000' } },
    left: { style: 'thin' as const, color: { argb: 'FF000000' } },
    bottom: { style: 'thin' as const, color: { argb: 'FF000000' } },
    right: { style: 'thin' as const, color: { argb: 'FF000000' } },
  };

  // Row 1: Date (left-aligned)
  ws.mergeCells('A1:H1');
  const dateCell = ws.getCell('A1');
  dateCell.value = `তারিখঃ ${params.reportDateBn}`;
  dateCell.font = { name: 'SolaimanLipi', size: 13, bold: false, color: { argb: 'FF000000' } };
  dateCell.alignment = { horizontal: 'left', vertical: 'middle' };
  ws.getRow(1).height = 24;

  // Row 2: Instruction paragraph (exact wording from PDF)
  const instText = (params.instructionText || '').trim() || REPORT_01_DEFAULT_INSTRUCTION;
  ws.mergeCells('A2:H2');
  const instCell = ws.getCell('A2');
  instCell.value = instText;
  instCell.font = { name: 'SolaimanLipi', size: 12.5, bold: false, color: { argb: 'FF000000' } };
  instCell.alignment = { horizontal: 'left', vertical: 'top', wrapText: true };
  ws.getRow(2).height = Math.max(58, Math.ceil(instText.length / 82) * 20);

  // Row 3: Blank spacer
  ws.getRow(3).height = 12;

  // Row 4: Outlet Name (left) & Link Branch (middle-right)
  ws.mergeCells('A4:D4');
  const outletCell = ws.getCell('A4');
  outletCell.value = REPORT_01_OUTLET_LINE;
  outletCell.font = { name: 'SolaimanLipi', size: 13, bold: false, color: { argb: 'FF000000' } };
  outletCell.alignment = { horizontal: 'left', vertical: 'middle' };

  ws.mergeCells('E4:H4');
  const branchCell = ws.getCell('E4');
  branchCell.value = `লিংক শাখাঃ ${(params.linkBranch || '').trim() || REPORT_01_DEFAULT_LINK_BRANCH}`;
  branchCell.font = { name: 'SolaimanLipi', size: 13, bold: false, color: { argb: 'FF000000' } };
  branchCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(4).height = 24;

  // Row 5: Blank spacer
  ws.getRow(5).height = 10;

  let curRow = 6;
  const headerCutoffDate = params.cutoffDateBn || params.prevDateBn || '';
  const cutoffDateLabel = headerCutoffDate ? ` (${headerCutoffDate})` : '';
  const headers = [
    'হিসাবের নাম',
    `এযাবত কাল\nহিসাব খোলার\nসংখ্যা\n${cutoffDateLabel.trim()}`,
    'লিংক শাখায়\nপ্রেরিত হিসাব\nসংখ্যা',
    'আউটলেটে\nবিদ্যমান হিসাব\nসংখ্যা',
    'BAMLCO কর্তৃক স্বাক্ষরিত\nফরম সংখ্যা (লিংক শাখায়\nপাঠানো ফর্মে)',
    'BAMLCO কর্তৃক স্বাক্ষর\nবিহীন ফরম সংখ্যা\n(লিংক শাখায় পাঠানো\nফর্মে)',
    'শাখা ব্যবস্থাপক কর্তৃক স্বক্ষরিতফরম সংখ্যা\n(লিংক শাখায় পাঠানো ফর্মে)',
    'শাখা ব্যবস্থাপক কর্তৃক স্বক্ষরবিহীন ফরম সংখ্যা\n(লিংক শাখায় পাঠানো ফর্মে)',
  ];

  const headerRow = ws.getRow(curRow);
  headers.forEach((h, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = h;
    cell.font = { name: 'SolaimanLipi', size: 11.5, bold: false, color: { argb: 'FF000000' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = BLACK_BORDER;
  });
  headerRow.height = 82;
  curRow += 1;

  params.rows.forEach((r) => {
    const row = ws.getRow(curRow);
    const baseSigned = Math.max(0, r.totalOpened - r.retainedInOutlet);
    const bUnsigned = r.bamelcoUnsigned ?? 0;
    const bSigned = r.bamelcoSigned ?? Math.max(0, baseSigned - bUnsigned);
    const mUnsigned = r.managerUnsigned ?? 0;
    const mSigned = r.managerSigned ?? Math.max(0, baseSigned - mUnsigned);
    const values: string[] = [
      r.label,
      toBanglaDigits(r.totalOpened),
      toBanglaDigits(r.sentToBranch),
      toBanglaDigits(r.retainedInOutlet),
      toBanglaDigits(bSigned),
      toBanglaDigits(bUnsigned),
      toBanglaDigits(mSigned),
      toBanglaDigits(mUnsigned),
    ];
    values.forEach((val, idx) => {
      const cell = row.getCell(idx + 1);
      cell.value = val;
      cell.font = {
        name: 'SolaimanLipi',
        size: 12.5,
        bold: false,
        color: { argb: 'FF000000' },
      };
      cell.alignment = {
        horizontal: idx === 0 ? 'left' : 'center',
        vertical: 'middle',
      };
      cell.border = BLACK_BORDER;
    });
    row.height = 25;
    curRow += 1;
  });

  const totalRow = ws.getRow(curRow);
  const totalBaseSigned = Math.max(0, params.totals.totalOpened - params.totals.retainedInOutlet);
  const totalVals: string[] = [
    'মোট',
    toBanglaDigits(params.totals.totalOpened),
    toBanglaDigits(params.totals.sentToBranch),
    toBanglaDigits(params.totals.retainedInOutlet),
    toBanglaDigits(params.totals.bamelcoSigned ?? totalBaseSigned),
    toBanglaDigits(params.totals.bamelcoUnsigned ?? 0),
    toBanglaDigits(params.totals.managerSigned ?? totalBaseSigned),
    toBanglaDigits(params.totals.managerUnsigned ?? 0),
  ];
  totalVals.forEach((val, idx) => {
    const cell = totalRow.getCell(idx + 1);
    cell.value = val;
    cell.font = { name: 'SolaimanLipi', size: 12.5, bold: false, color: { argb: 'FF000000' } };
    cell.alignment = {
      horizontal: idx === 0 ? 'left' : 'center',
      vertical: 'middle',
    };
    cell.border = BLACK_BORDER;
  });
  totalRow.height = 26;

  // Bottom 3-column signature block matching the PDF
  curRow += 5;
  ws.mergeCells(`A${curRow}:C${curRow}`);
  ws.getCell(`A${curRow}`).value = 'স্বাক্ষর\nআউটলেট ম্যানেজার/অপারেশন ম্যানেজার';
  ws.getCell(`A${curRow}`).font = { name: 'SolaimanLipi', size: 12, color: { argb: 'FF000000' } };
  ws.getCell(`A${curRow}`).alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };

  ws.mergeCells(`D${curRow}:E${curRow}`);
  ws.getCell(`D${curRow}`).value = 'স্বাক্ষর\nশাখা বামেলকো';
  ws.getCell(`D${curRow}`).font = { name: 'SolaimanLipi', size: 12, color: { argb: 'FF000000' } };
  ws.getCell(`D${curRow}`).alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };

  ws.mergeCells(`F${curRow}:H${curRow}`);
  ws.getCell(`F${curRow}`).value = 'স্বাক্ষর\nশাখা ব্যবস্থাপক';
  ws.getCell(`F${curRow}`).font = { name: 'SolaimanLipi', size: 12, color: { argb: 'FF000000' } };
  ws.getCell(`F${curRow}`).alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  ws.getRow(curRow).height = 40;

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerBlobDownload(blob, `Shakha-BAMELCO-Summary-${getLocalDateString()}.xlsx`);
}

/**
 * Export Report 02 (`শাখায় পাঠানো ফরমের বিস্তারিত তালিকা`) as a formatted Excel (.xlsx) workbook.
 */
export async function exportDetailedReportExcel(params: {
  reportDateBn: string;
  linkBranch: string;
  selectedAccounts: ReportAccountItem[];
  batchId?: string;
}) {
  const ExcelJSModule = await import('exceljs');
  const ExcelJS = ExcelJSModule.default || ExcelJSModule;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SPS Bazar Outlet';
  wb.created = new Date();

  const ws = wb.addWorksheet('বিস্তারিত তালিকা', {
    pageSetup: {
      paperSize: 9, // A4
      orientation: 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: '8:8',
      margins: { left: 0.5, right: 0.5, top: 0.5, bottom: 0.5, header: 0.25, footer: 0.25 },
    },
  });

  ws.columns = [
    { width: 11 }, // ক্রমিক নং
    { width: 15 }, // ক্রমিক নং (সফটওয়্যার)
    { width: 22 }, // হিসাব নম্বর
    { width: 32 }, // গ্রাহকের নাম
    { width: 20 }, // হিসাবের ধরন
  ];

  // Row 1: Bank Name
  ws.mergeCells('A1:E1');
  const bankCell = ws.getCell('A1');
  bankCell.value = FIXED_BANK_NAME_BN;
  bankCell.font = { name: 'SolaimanLipi', size: 15, bold: true, color: { argb: 'FF0F172A' } };
  bankCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 24;

  // Row 2: Outlet Name
  ws.mergeCells('A2:E2');
  const outletHeaderCell = ws.getCell('A2');
  outletHeaderCell.value = FIXED_OUTLET_NAME_BN;
  outletHeaderCell.font = { name: 'SolaimanLipi', size: 12, bold: true, color: { argb: 'FF0F172A' } };
  outletHeaderCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(2).height = 20;

  // Row 3: Date (right aligned, dot format)
  ws.mergeCells('A3:E3');
  const dateCell = ws.getCell('A3');
  dateCell.value = `তারিখঃ ${params.reportDateBn}`;
  dateCell.font = { name: 'SolaimanLipi', size: 11, color: { argb: 'FF0F172A' } };
  dateCell.alignment = { horizontal: 'right', vertical: 'middle' };
  ws.getRow(3).height = 18;

  // Row 4-6: Left-aligned recipient & subject block (exact PDF text)
  ws.mergeCells('A4:E4');
  const mgrCell = ws.getCell('A4');
  mgrCell.value = REPORT_02_MANAGER_LINE;
  mgrCell.font = { name: 'SolaimanLipi', size: 10.5, color: { argb: 'FF0F172A' } };
  mgrCell.alignment = { horizontal: 'left', vertical: 'middle' };
  ws.getRow(4).height = 17;

  ws.mergeCells('A5:E5');
  const outLineCell = ws.getCell('A5');
  outLineCell.value = FIXED_OUTLET_NAME_BN;
  outLineCell.font = { name: 'SolaimanLipi', size: 10.5, color: { argb: 'FF0F172A' } };
  outLineCell.alignment = { horizontal: 'left', vertical: 'middle' };
  ws.getRow(5).height = 17;

  ws.mergeCells('A6:E6');
  const subjCell = ws.getCell('A6');
  subjCell.value = REPORT_02_SUBJECT_LINE;
  subjCell.font = { name: 'SolaimanLipi', size: 10.5, color: { argb: 'FF0F172A' } };
  subjCell.alignment = { horizontal: 'left', vertical: 'middle' };
  ws.getRow(6).height = 18;

  // Blank spacer before table
  ws.getRow(7).height = 8;

  let curRow = 8;

  // Table Headers (exact PDF header with simplified 'হিসাবের ধরন')
  const headers = [
    'ক্রমিক নং',
    'ক্রমিক নং\n(সফটওয়্যার)',
    'হিসাব নম্বর',
    'গ্রাহকের নাম',
    REPORT_02_TYPE_HEADER,
  ];

  const headerRow = ws.getRow(curRow);
  headers.forEach((h, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = h;
    cell.font = { name: 'SolaimanLipi', size: 11, bold: true, color: { argb: 'FF0F172A' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = THIN_BLACK_BORDER;
  });
  headerRow.height = 36;
  curRow += 1;

  // Continuous rows — NO gaps between Deposit/ITD/MTDR
  params.selectedAccounts.forEach((acc, idx) => {
    const row = ws.getRow(curRow);
    const vals: (string | number)[] = [
      idx + 1,
      acc.slNo || '',
      acc.accountNo,
      acc.accountName,
      getDetailedAccountTypeLabel(acc.category, acc.productName),
    ];
    vals.forEach((val, cIdx) => {
      const cell = row.getCell(cIdx + 1);
      cell.value = val;
      if (cIdx === 2) cell.numFmt = '@';
      cell.font = {
        name: 'SolaimanLipi',
        size: 11,
        color: { argb: 'FF0F172A' },
      };
      cell.alignment = {
        horizontal: cIdx === 3 ? 'left' : 'center',
        vertical: 'middle',
        wrapText: cIdx === 3,
      };
      cell.border = THIN_BLACK_BORDER;
    });
    row.height = 20;
    curRow += 1;
  });

  // Footer statement verbatim
  curRow += 2;
  ws.mergeCells(`A${curRow}:E${curRow}`);
  const footCell = ws.getCell(`A${curRow}`);
  footCell.value = REPORT_02_FOOTER_LINE;
  footCell.font = { name: 'SolaimanLipi', size: 10.5, color: { argb: 'FF0F172A' } };
  footCell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
  ws.getRow(curRow).height = 22;

  // 4 signatures in ONE horizontal row (exact left-to-right order from PDF, no top line)
  curRow += 4;
  const sigPositions = [
    { cols: 'A', idx: 0 },
    { cols: 'B', idx: 1 },
    { cols: 'C', idx: 2 },
    { cols: 'D', idx: 3 },
  ];
  sigPositions.forEach(({ cols, idx }) => {
    const c = ws.getCell(`${cols}${curRow}`);
    c.value = REPORT_02_SIGNATURES[idx];
    c.font = { name: 'SolaimanLipi', size: 10, color: { argb: 'FF0F172A' } };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
  ws.getRow(curRow).height = 24;

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerBlobDownload(blob, `BAMELCO-Detailed-List-${getLocalDateString()}.xlsx`);
}

let cachedSolaimanFontCss: string | null = null;

/**
 * Load same-origin local SolaimanLipi woff2 fonts (400 & 700) as inline base64 data URIs
 * so html-to-image renders authentic SolaimanLipi Bangla glyphs with zero CORS errors.
 */
export async function getSafeBengaliFontEmbedCss(): Promise<string> {
  if (cachedSolaimanFontCss !== null) return cachedSolaimanFontCss;
  const loadDataUrl = async (path: string): Promise<string> => {
    const res = await fetch(path);
    if (!res.ok) return '';
    const blob = await res.blob();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ''));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  };
  try {
    const [normalUrl, boldUrl] = await Promise.all([
      loadDataUrl('/fonts/solaimanlipi-normal.woff2'),
      loadDataUrl('/fonts/solaimanlipi-bold.woff2'),
    ]);
    const parts: string[] = [];
    if (normalUrl) {
      parts.push(
        `@font-face{font-family:'SolaimanLipi';src:url('${normalUrl}') format('woff2');font-weight:400;font-style:normal;}`
      );
    }
    if (boldUrl) {
      parts.push(
        `@font-face{font-family:'SolaimanLipi';src:url('${boldUrl}') format('woff2');font-weight:700;font-style:normal;}`
      );
    }
    cachedSolaimanFontCss = parts.join('\n');
    return cachedSolaimanFontCss;
  } catch {
    cachedSolaimanFontCss = '';
    return '';
  }
}

/**
 * Compute the highest safe canvas pixelRatio for sharp zoomable PDF text
 * while respecting browser canvas area/dimension limits (especially iOS Safari).
 */
function computeSafeHighDpiPixelRatio(el: HTMLElement): number {
  const rect = el.getBoundingClientRect();
  const w = Math.max(rect.width || el.offsetWidth || 720, 1);
  const h = Math.max(rect.height || el.offsetHeight || 1020, 1);

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (typeof navigator !== 'undefined' &&
      navigator.platform === 'MacIntel' &&
      navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);

  // Target ~460–530 DPI on Android/Desktop, ~366 DPI safe ceiling on iOS
  const targetRatio = isIOS ? 3.8 : isAndroid ? 4.8 : 5.5;
  const maxCanvasPixels = isIOS ? 15_500_000 : isAndroid ? 22_000_000 : 28_000_000;
  const maxCanvasSide = isIOS ? 4096 : 8192;

  const byArea = Math.sqrt(maxCanvasPixels / (w * h));
  const bySide = Math.min(maxCanvasSide / w, maxCanvasSide / h);
  const safeMax = Math.min(targetRatio, byArea, bySide);
  return Math.max(2.5, Math.floor(safeMax * 10) / 10);
}

async function renderElementToCrispPng(
  toPngFn: (
    node: HTMLElement,
    options?: {
      backgroundColor?: string;
      pixelRatio?: number;
      cacheBust?: boolean;
      skipFonts?: boolean;
      fontEmbedCSS?: string;
      style?: Partial<CSSStyleDeclaration>;
    }
  ) => Promise<string>,
  el: HTMLElement,
  fontEmbedCSS: string
): Promise<string> {
  const primary = computeSafeHighDpiPixelRatio(el);
  const candidates = Array.from(
    new Set([primary, Math.min(primary, 3.5), 2.5].filter((r) => r >= 2.5))
  );

  let lastErr: unknown;
  for (const pixelRatio of candidates) {
    try {
      const dataUrl = await toPngFn(el, {
        backgroundColor: '#ffffff',
        pixelRatio,
        cacheBust: false,
        skipFonts: true,
        fontEmbedCSS,
        style: {
          textRendering: 'geometricPrecision',
        },
      });
      if (dataUrl && dataUrl.length > 100) {
        return dataUrl;
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error('Failed to render high-resolution report page.');
}

/**
 * Render an array of print-ready HTML page elements into a crisp multi-page PDF.
 * Uses html-to-image at ultra-high DPI (lossless PNG) so Unicode Bengali conjuncts (যুক্তবর্ণ)
 * shape flawlessly via HarfBuzz and stay razor-sharp when zoomed.
 */
export async function exportReportPagesToPdf(params: {
  pageElements: HTMLElement[];
  orientation: 'portrait' | 'landscape';
  fileName: string;
}) {
  if (params.pageElements.length === 0) return;

  if (typeof document !== 'undefined' && (document as any).fonts?.ready) {
    try {
      await (document as any).fonts.ready;
    } catch {
      // Proceed even if fonts API throws
    }
  }

  const [{ toPng }, { jsPDF }, fontEmbedCSS] = await Promise.all([
    import('html-to-image'),
    import('jspdf'),
    getSafeBengaliFontEmbedCss(),
  ]);

  const pdf = new jsPDF({
    orientation: params.orientation,
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const marginX = params.orientation === 'portrait' ? 10.16 : 12.7; // 0.4in portrait, 0.5in landscape
  const marginY = params.orientation === 'portrait' ? 8.89 : 12.7;  // 0.35in portrait, 0.5in landscape
  const maxW = pageW - marginX * 2;
  const maxH = pageH - marginY * 2;

  for (let i = 0; i < params.pageElements.length; i++) {
    const el = params.pageElements[i];
    const dataUrl = await renderElementToCrispPng(toPng, el, fontEmbedCSS);

    const img = new Image();
    img.src = dataUrl;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = (e) => reject(e);
    });

    const ratio = img.width / img.height;
    let drawW = maxW;
    let drawH = drawW / ratio;
    if (drawH > maxH) {
      drawH = maxH;
      drawW = drawH * ratio;
    }
    const offsetX = (pageW - drawW) / 2;
    const offsetY = marginY;

    if (i > 0) pdf.addPage();
    pdf.addImage(dataUrl, 'PNG', offsetX, offsetY, drawW, drawH, undefined, 'FAST');
  }

  pdf.save(params.fileName);
}

/**
 * Export both Report 01 (A4 Portrait) and Report 02 (A4 Landscape) into
 * one crisp high-DPI combined PDF file with exact per-page A4 orientation.
 */
export async function exportMixedOrientationPagesToPdf(params: {
  pages: { element: HTMLElement; orientation: 'portrait' | 'landscape' }[];
  fileName: string;
}) {
  if (params.pages.length === 0) return;

  if (typeof document !== 'undefined' && (document as any).fonts?.ready) {
    try {
      await (document as any).fonts.ready;
    } catch {
      // Proceed even if fonts API throws
    }
  }

  const [{ toPng }, { jsPDF }, fontEmbedCSS] = await Promise.all([
    import('html-to-image'),
    import('jspdf'),
    getSafeBengaliFontEmbedCss(),
  ]);

  const firstOrientation = params.pages[0].orientation;
  const pdf = new jsPDF({
    orientation: firstOrientation,
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  for (let i = 0; i < params.pages.length; i++) {
    const { element, orientation } = params.pages[i];
    if (i > 0) {
      pdf.addPage('a4', orientation);
    }

    const marginX = orientation === 'portrait' ? 10.16 : 12.7; // 0.4in portrait, 0.5in landscape
    const marginY = orientation === 'portrait' ? 8.89 : 12.7;  // 0.35in portrait, 0.5in landscape
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const maxW = pageW - marginX * 2;
    const maxH = pageH - marginY * 2;

    const dataUrl = await renderElementToCrispPng(toPng, element, fontEmbedCSS);

    const img = new Image();
    img.src = dataUrl;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = (e) => reject(e);
    });

    const ratio = img.width / img.height;
    let drawW = maxW;
    let drawH = drawW / ratio;
    if (drawH > maxH) {
      drawH = maxH;
      drawW = drawH * ratio;
    }
    const offsetX = (pageW - drawW) / 2;
    const offsetY = marginY;

    pdf.addImage(dataUrl, 'PNG', offsetX, offsetY, drawW, drawH, undefined, 'FAST');
  }

  pdf.save(params.fileName);
}

/**
 * Save Link Branch or default Report 01 instruction text to app_settings/config.
 */
export async function saveBamelcoReportSettings(updates: {
  linkBranch?: string;
  bamelcoReportInstruction?: string;
}) {
  const payload: Record<string, string> = {};
  if (typeof updates.linkBranch === 'string') {
    payload.linkBranch = updates.linkBranch.trim();
  }
  if (typeof updates.bamelcoReportInstruction === 'string') {
    payload.bamelcoReportInstruction = updates.bamelcoReportInstruction.trim();
  }
  if (Object.keys(payload).length === 0) return;
  await setDoc(doc(db, 'app_settings', 'config'), payload, { merge: true });
}
