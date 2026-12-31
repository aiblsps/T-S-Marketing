import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, reportFirestoreError, OperationType } from './firebase';
import {
  getOutletAccountsDocs,
  getOutletAccountsDocsSync,
  invalidateOutletAccountsCache,
  invalidateReportBatchesCache,
  patchOutletAccountsInCache,
  subscribeOutletAccounts,
  type CachedDocEntry,
} from './lib/accountsCache';
import { useAuth } from './AuthContext';
import { toast } from 'sonner';
import {
  Search,
  RefreshCw,
  Eye,
  Pencil,
  Archive,
  ArchiveRestore,
  Trash2,
  X,
  Copy,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Loader2,
  UserPlus,
  FileText,
  ChevronDown,
  ChevronUp,
  AlertCircle,
} from 'lucide-react';
import { cn } from './lib/utils';
import { isoToDisplayDate } from './lib/dateUtils';
import {
  cleanAccountName,
  fetchAccountBamelcoHistory,
  updateBamelcoStatusAtomic,
  type BamelcoHistoryRecord,
  formatBamelcoTimestamp,
} from './lib/bamelco';
import {
  getCategoryOrder,
  getDepositProductRank,
  normalizeProductKey,
  parseDurationInfo,
} from './lib/bamelcoReport';
import { SearchableSelect, SearchableSelectOption } from './components/SearchableSelect';
import type { AccountCategory, BamelcoStatus } from './AddAccount';

interface OutletAccount {
  id: string;
  slNo: number;
  accountNo: string;
  accountName: string;
  mobileNo: string;
  openDate: string;
  category: AccountCategory;
  productName: string;
  status: string;
  bamelcoStatus?: BamelcoStatus;
  bamelcoCompletedDate?: string | null;
  bamelcoStatusUpdatedAt?: any;
  source?: string;
  importBatchId?: string;
  archived?: boolean;
  createdAt?: any;
  updatedAt?: any;
  archivedAt?: any;
}

interface FailedImportRecord {
  accountNo: string;
  accountName: string;
  reason: string;
}

interface ImportHistoryBatch {
  id: string;
  fileName: string;
  category: AccountCategory | string;
  pageCount: number;
  totalFound: number;
  importedCount: number;
  duplicateCount: number;
  internalDuplicateCount: number;
  failedCount: number;
  products: string[];
  failedAccounts: FailedImportRecord[];
  status: 'completed' | 'partial' | 'skipped' | 'failed';
  importedBy: string;
  createdAt?: any;
}

type SortField = 'slNo' | 'accountNo' | 'accountName' | 'openDate';
type SortDir = 'asc' | 'desc';

const ALL_VALUE = 'ALL';
const ADD_NEW_PRODUCT_VALUE = '__ADD_NEW_PRODUCT__';
const CATEGORIES: AccountCategory[] = ['Deposit', 'DPS', 'MTDR'];
const STATUS_OPTIONS_LIST = ['ACTIVATED', 'DORMANT', 'CLOSE'] as const;

const CATEGORY_FILTER_OPTIONS: SearchableSelectOption[] = CATEGORIES.map((c) => ({
  value: c,
  label: c,
}));

const EDIT_CATEGORY_OPTIONS: SearchableSelectOption[] = CATEGORIES.map((c) => ({
  value: c,
  label: c,
}));

const STATUS_FILTER_OPTIONS: SearchableSelectOption[] = [
  { value: ALL_VALUE, label: 'All Statuses' },
  { value: 'ACTIVATED', label: 'ACTIVATED' },
  { value: 'DORMANT', label: 'DORMANT' },
  { value: 'CLOSE', label: 'CLOSE' },
];

const EDIT_STATUS_OPTIONS: SearchableSelectOption[] = STATUS_OPTIONS_LIST.map((s) => ({
  value: s,
  label: s,
}));

const NOT_SET_VALUE = 'NOT_SET';

const BAMELCO_FILTER_OPTIONS: SearchableSelectOption[] = [
  { value: ALL_VALUE, label: 'All BAMELCO' },
  { value: 'PENDING', label: 'PENDING' },
  { value: 'COMPLETED', label: 'COMPLETED' },
  { value: NOT_SET_VALUE, label: 'Not Set (Legacy)' },
];

const EDIT_BAMELCO_OPTIONS: SearchableSelectOption[] = [
  { value: 'PENDING', label: 'PENDING' },
  { value: 'COMPLETED', label: 'COMPLETED' },
];

const HISTORY_STATUS_FILTER_OPTIONS: SearchableSelectOption[] = [
  { value: ALL_VALUE, label: 'All Statuses' },
  { value: 'completed', label: 'Completed' },
  { value: 'partial', label: 'Partial' },
  { value: 'skipped', label: 'All Duplicates' },
  { value: 'failed', label: 'Failed' },
];

const PAGE_SIZE_OPTIONS: SearchableSelectOption[] = [
  { value: '25', label: '25 rows' },
  { value: '50', label: '50 rows' },
  { value: '100', label: '100 rows' },
];

function normalizeStatus(status: string): string {
  const s = (status || '').trim().toUpperCase();
  if (s === 'CLOSED') return 'CLOSE';
  if (s === 'ACTIVE') return 'ACTIVATED';
  return s || 'ACTIVATED';
}

function getStatusTextClass(status: string): string {
  const norm = normalizeStatus(status);
  if (norm === 'ACTIVATED') return 'text-emerald-700';
  if (norm === 'DORMANT') return 'text-amber-700';
  if (norm === 'CLOSE') return 'text-rose-700';
  return 'text-slate-600';
}

function normalizeBamelcoStatus(status?: string): BamelcoStatus | undefined {
  const s = (status || '').trim().toUpperCase();
  if (s === 'PENDING') return 'PENDING';
  if (s === 'COMPLETED') return 'COMPLETED';
  return undefined;
}

function getBamelcoTextClass(status?: BamelcoStatus): string {
  if (status === 'COMPLETED') return 'text-emerald-700';
  if (status === 'PENDING') return 'text-amber-700';
  return 'text-slate-400';
}

function displayToIsoDate(display: string): string {
  if (!display) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(display)) return display;
  const parts = display.split(/[/-]/);
  if (parts.length !== 3) return '';
  if (parts[0].length === 4) return `${parts[0]}-${parts[1]}-${parts[2]}`;
  return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
}

function parseDisplayDateForSort(display: string): number {
  const iso = displayToIsoDate(display);
  if (!iso) return 0;
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? 0 : ts;
}

function formatTimestamp(ts: any): string {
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

function getImportStatusLabel(status: ImportHistoryBatch['status']): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'completed':
      return { label: 'Completed', className: 'text-emerald-700' };
    case 'partial':
      return { label: 'Partial', className: 'text-amber-700' };
    case 'skipped':
      return { label: 'All Duplicates', className: 'text-slate-600' };
    case 'failed':
      return { label: 'Failed', className: 'text-rose-700' };
    default:
      return { label: 'Recorded', className: 'text-slate-600' };
  }
}

export const AccountList: React.FC = () => {
  const navigate = useNavigate();
  const { user, role } = useAuth();
  const isSuperAdmin = role === 'super_admin';
  const canAddAccounts = role === 'admin' || role === 'super_admin';
  const canManageBamelco = role === 'admin' || role === 'super_admin';

  // Tabs: Accounts (active), Archived, Import History
  const [activeTab, setActiveTab] = useState<'accounts' | 'archived' | 'history'>('accounts');

  // Accounts Data (0ms instant hydration from memory/localStorage cache)
  const [accounts, setAccounts] = useState<OutletAccount[]>(() => {
    const syncEntries = getOutletAccountsDocsSync();
    if (!syncEntries) return [];
    return syncEntries.map((d) => {
      const data = d.data() as any;
      const category = (CATEGORIES.includes(data.category) ? data.category : 'Deposit') as AccountCategory;
      const productName = String(data.productName || '');
      return {
        id: d.id,
        slNo: Number(data.slNo || 0),
        accountNo: String(data.accountNo || d.id).trim(),
        accountName: cleanAccountName(String(data.accountName || ''), category, productName),
        mobileNo: String(data.mobileNo || ''),
        openDate: String(data.openDate || ''),
        category,
        productName,
        status: String(data.status || 'ACTIVATED').toUpperCase(),
        bamelcoStatus: normalizeBamelcoStatus(data.bamelcoStatus),
        bamelcoCompletedDate: data.bamelcoCompletedDate ? String(data.bamelcoCompletedDate) : null,
        bamelcoStatusUpdatedAt: data.bamelcoStatusUpdatedAt,
        source: data.source ? String(data.source) : undefined,
        importBatchId: data.importBatchId ? String(data.importBatchId) : undefined,
        archived: Boolean(data.archived),
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
        archivedAt: data.archivedAt,
      };
    });
  });
  const [loadingAccounts, setLoadingAccounts] = useState(() => !getOutletAccountsDocsSync());
  const [loadError, setLoadError] = useState<string | null>(null);

  // Import History Data (lazy-loaded on tab open)
  const [history, setHistory] = useState<ImportHistoryBatch[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [expandedBatchId, setExpandedBatchId] = useState<string | null>(null);
  const [historySearch, setHistorySearch] = useState('');
  const [historyCategoryFilter, setHistoryCategoryFilter] = useState<string>('Deposit');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<string>(ALL_VALUE);
  const [historyPageSize, setHistoryPageSize] = useState<number>(25);
  const [historyCurrentPage, setHistoryCurrentPage] = useState<number>(1);

  // Filters & Search
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('Deposit');
  const [productFilter, setProductFilter] = useState<string>(ALL_VALUE);
  const [statusFilter, setStatusFilter] = useState<string>(ALL_VALUE);
  const [bamelcoFilter, setBamelcoFilter] = useState<string>(ALL_VALUE);

  // Sorting & Pagination
  const [sortField, setSortField] = useState<SortField>('slNo');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const [pageSize, setPageSize] = useState<number>(25);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Drawers / Dialogs
  const [detailAccount, setDetailAccount] = useState<OutletAccount | null>(null);
  const [copiedAccNo, setCopiedAccNo] = useState(false);
  const [bamelcoHistory, setBamelcoHistory] = useState<BamelcoHistoryRecord[]>([]);
  const [loadingBamelcoHistory, setLoadingBamelcoHistory] = useState(false);
  const [bamelcoNote, setBamelcoNote] = useState('');
  const [updatingBamelco, setUpdatingBamelco] = useState(false);

  const [editingAccount, setEditingAccount] = useState<OutletAccount | null>(null);
  const [editName, setEditName] = useState('');
  const [editMobile, setEditMobile] = useState('');
  const [editOpenDate, setEditOpenDate] = useState('');
  const [editCategory, setEditCategory] = useState<AccountCategory>('Deposit');
  const [editProduct, setEditProduct] = useState('');
  const [editIsCustomProduct, setEditIsCustomProduct] = useState(false);
  const [editCustomProduct, setEditCustomProduct] = useState('');
  const [editStatus, setEditStatus] = useState('ACTIVATED');
  const [editBamelcoStatus, setEditBamelcoStatus] = useState<string>('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [confirmAction, setConfirmAction] = useState<{
    type: 'archive' | 'restore' | 'delete';
    account: OutletAccount;
  } | null>(null);
  const [processingAction, setProcessingAction] = useState(false);
  const [confirmDeleteBatch, setConfirmDeleteBatch] = useState<ImportHistoryBatch | null>(null);
  const [deletingBatch, setDeletingBatch] = useState(false);

  const mapEntriesToAccounts = useCallback((entries: CachedDocEntry[]): OutletAccount[] => {
    return entries.map((d) => {
      const data = d.data() as any;
      const category = (CATEGORIES.includes(data.category) ? data.category : 'Deposit') as AccountCategory;
      const productName = String(data.productName || '');
      return {
        id: d.id,
        slNo: Number(data.slNo || 0),
        accountNo: String(data.accountNo || d.id).trim(),
        accountName: cleanAccountName(String(data.accountName || ''), category, productName),
        mobileNo: String(data.mobileNo || ''),
        openDate: String(data.openDate || ''),
        category,
        productName,
        status: String(data.status || 'ACTIVATED').toUpperCase(),
        bamelcoStatus: normalizeBamelcoStatus(data.bamelcoStatus),
        bamelcoCompletedDate: data.bamelcoCompletedDate ? String(data.bamelcoCompletedDate) : null,
        bamelcoStatusUpdatedAt: data.bamelcoStatusUpdatedAt,
        source: data.source ? String(data.source) : undefined,
        importBatchId: data.importBatchId ? String(data.importBatchId) : undefined,
        archived: Boolean(data.archived),
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
        archivedAt: data.archivedAt,
      };
    });
  }, []);

  const fetchAccounts = useCallback(async (forceRefresh = false) => {
    const hasSync = !forceRefresh && Boolean(getOutletAccountsDocsSync());
    if (!hasSync) setLoadingAccounts(true);
    setLoadError(null);
    try {
      const entries = await getOutletAccountsDocs(forceRefresh);
      setAccounts(mapEntriesToAccounts(entries));
    } catch (error) {
      const msg = reportFirestoreError(error, OperationType.LIST, 'outlet_accounts');
      setLoadError(msg || 'Failed to load accounts from database.');
    } finally {
      setLoadingAccounts(false);
    }
  }, [mapEntriesToAccounts]);

  const fetchHistory = useCallback(async () => {
    setLoadingHistory(true);
    setHistoryError(null);
    try {
      const q = query(
        collection(db, 'outlet_import_history'),
        orderBy('createdAt', 'desc'),
        limit(100)
      );
      const snap = await getDocs(q);
      const rows: ImportHistoryBatch[] = snap.docs.map((d) => {
        const data = d.data() as any;
        return {
          id: d.id,
          fileName: String(data.fileName || 'PDF Import'),
          category: String(data.category || 'Deposit'),
          pageCount: Number(data.pageCount || 0),
          totalFound: Number(data.totalFound || 0),
          importedCount: Number(data.importedCount || 0),
          duplicateCount: Number(data.duplicateCount || 0),
          internalDuplicateCount: Number(data.internalDuplicateCount || 0),
          failedCount: Number(data.failedCount || 0),
          products: Array.isArray(data.products) ? data.products : [],
          failedAccounts: Array.isArray(data.failedAccounts) ? data.failedAccounts : [],
          status: (data.status as ImportHistoryBatch['status']) || 'completed',
          importedBy: String(data.importedBy || 'Unknown'),
          createdAt: data.createdAt,
        };
      });
      setHistory(rows);
      setHistoryLoaded(true);
    } catch (error) {
      console.error('Error loading outlet_import_history:', error);
      setHistoryError('Failed to load import history.');
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  const handleDeleteImportBatch = async () => {
    if (!isSuperAdmin || !confirmDeleteBatch || deletingBatch) return;
    const batchTarget = confirmDeleteBatch;
    setDeletingBatch(true);

    try {
      const linkedSnap = await getDocs(
        query(collection(db, 'outlet_accounts'), where('importBatchId', '==', batchTarget.id))
      );

      const deletedAccountNos: string[] = [];
      const affectedProductKeys = new Set<string>();
      linkedSnap.docs.forEach((d) => {
        const data = d.data() as any;
        const accNo = String(data.accountNo || d.id).trim();
        if (accNo) deletedAccountNos.push(accNo);
        const cat = String(data.category || 'Deposit');
        const prod = String(data.productName || '').trim().toUpperCase();
        if (prod) affectedProductKeys.add(`${cat}|||${prod}`);
      });

      const CHUNK_SIZE = 400;
      // 1. Delete all accounts created by this specific import batch
      for (let i = 0; i < linkedSnap.docs.length; i += CHUNK_SIZE) {
        const wb = writeBatch(db);
        linkedSnap.docs.slice(i, i + CHUNK_SIZE).forEach((d) => wb.delete(d.ref));
        await wb.commit();
      }

      // 2. Clean up BAMELCO status history rows referencing the deleted accounts
      if (deletedAccountNos.length > 0) {
        try {
          const histRefs: any[] = [];
          for (let i = 0; i < deletedAccountNos.length; i += 30) {
            const slice = deletedAccountNos.slice(i, i + 30);
            const hSnap = await getDocs(
              query(collection(db, 'bamelco_status_history'), where('accountNo', 'in', slice))
            );
            hSnap.docs.forEach((hd) => histRefs.push(hd.ref));
          }
          for (let i = 0; i < histRefs.length; i += CHUNK_SIZE) {
            const wb = writeBatch(db);
            histRefs.slice(i, i + CHUNK_SIZE).forEach((ref) => wb.delete(ref));
            await wb.commit();
          }
        } catch (histCleanupErr) {
          console.warn('Could not clean up BAMELCO history for deleted batch:', histCleanupErr);
        }
      }

      // 3. Re-index slNo for remaining accounts in the affected category+product groups so older deletions leave zero gaps
      if (affectedProductKeys.size > 0) {
        const remainingEntries = await getOutletAccountsDocs(true);
        const groups = new Map<string, { id: string; slNo: number; accountNo: string; openDate: string }[]>();

        for (const entry of remainingEntries) {
          const data = entry.data() as any;
          const cat = String(data.category || 'Deposit');
          const prod = String(data.productName || '').trim().toUpperCase();
          const key = `${cat}|||${prod}`;
          if (!affectedProductKeys.has(key)) continue;
          const list = groups.get(key) || [];
          list.push({
            id: entry.id,
            slNo: Number(data.slNo || 0),
            accountNo: String(data.accountNo || entry.id),
            openDate: String(data.openDate || ''),
          });
          groups.set(key, list);
        }

        const slUpdates: { id: string; newSlNo: number }[] = [];
        for (const list of groups.values()) {
          list.sort((a, b) => {
            if (a.slNo !== b.slNo) return a.slNo - b.slNo;
            if (a.openDate !== b.openDate) return a.openDate.localeCompare(b.openDate);
            return a.accountNo.localeCompare(b.accountNo);
          });
          list.forEach((item, idx) => {
            const nextSl = idx + 1;
            if (item.slNo !== nextSl) {
              slUpdates.push({ id: item.id, newSlNo: nextSl });
            }
          });
        }

        for (let i = 0; i < slUpdates.length; i += CHUNK_SIZE) {
          const wb = writeBatch(db);
          slUpdates.slice(i, i + CHUNK_SIZE).forEach((u) => {
            wb.update(doc(db, 'outlet_accounts', u.id), {
              slNo: u.newSlNo,
              updatedAt: serverTimestamp(),
            });
          });
          await wb.commit();
        }
      }

      // 4. Delete the import history document itself
      await deleteDoc(doc(db, 'outlet_import_history', batchTarget.id));

      invalidateOutletAccountsCache();
      invalidateReportBatchesCache();
      setHistory((prev) => prev.filter((b) => b.id !== batchTarget.id));
      setExpandedBatchId((prev) => (prev === batchTarget.id ? null : prev));
      setConfirmDeleteBatch(null);
      await fetchAccounts(true);

      if (linkedSnap.size > 0) {
        toast.success(
          `Deleted import batch "${batchTarget.fileName}" and ${linkedSnap.size} account(s).`
        );
      } else {
        toast.success(`Deleted import history record "${batchTarget.fileName}".`);
      }
    } catch (error) {
      const msg = reportFirestoreError(error, OperationType.DELETE, 'outlet_import_history');
      toast.error(msg || 'Failed to delete import batch.');
    } finally {
      setDeletingBatch(false);
    }
  };

  useEffect(() => {
    const maxTimer = window.setTimeout(() => setLoadingAccounts(false), 900);
    const unsub = subscribeOutletAccounts((entries) => {
      setAccounts(mapEntriesToAccounts(entries));
      setLoadingAccounts(false);
    });
    if (!getOutletAccountsDocsSync()) {
      fetchAccounts(false);
    }
    return () => {
      window.clearTimeout(maxTimer);
      unsub();
    };
  }, [fetchAccounts, mapEntriesToAccounts]);

  useEffect(() => {
    if (activeTab === 'history' && !historyLoaded && !loadingHistory) {
      fetchHistory();
    }
  }, [activeTab, historyLoaded, loadingHistory, fetchHistory]);

  // Split active vs archived records
  const activeAccounts = useMemo(() => accounts.filter((a) => !a.archived), [accounts]);
  const archivedAccounts = useMemo(() => accounts.filter((a) => a.archived), [accounts]);

  const tabSourceAccounts = activeTab === 'archived' ? archivedAccounts : activeAccounts;

  // Header summary counts (from active accounts)
  const categoryStats = useMemo(() => {
    const stats = { Deposit: 0, DPS: 0, MTDR: 0 };
    for (const acc of activeAccounts) {
      if (acc.category in stats) stats[acc.category]++;
    }
    return stats;
  }, [activeAccounts]);

  // Dynamic Product filter options strictly based on selected Category
  const productFilterOptions = useMemo<SearchableSelectOption[]>(() => {
    const map = new Map<string, Set<string>>();
    for (const acc of tabSourceAccounts) {
      if (!acc.productName) continue;
      if (categoryFilter !== ALL_VALUE && acc.category !== categoryFilter) continue;
      if (!map.has(acc.category)) map.set(acc.category, new Set());
      map.get(acc.category)!.add(acc.productName);
    }

    const opts: SearchableSelectOption[] = [{ value: ALL_VALUE, label: 'All Products' }];
    const catsToShow =
      categoryFilter !== ALL_VALUE ? [categoryFilter] : CATEGORIES.filter((c) => map.has(c));

    for (const cat of catsToShow) {
      const set = map.get(cat);
      if (!set) continue;
      const catRank = getCategoryOrder(cat);
      const sorted = Array.from(set).sort((a, b) => {
        if (catRank === 0) {
          const rankDiff = getDepositProductRank(a) - getDepositProductRank(b);
          if (rankDiff !== 0) return rankDiff;
        } else if (catRank === 1 || catRank === 2) {
          const durA = parseDurationInfo(a);
          const durB = parseDurationInfo(b);
          if (durA.unitRank !== durB.unitRank) return durA.unitRank - durB.unitRank;
          if (durA.value !== durB.value) return durA.value - durB.value;
        }
        return normalizeProductKey(a).localeCompare(normalizeProductKey(b));
      });
      for (const p of sorted) {
        opts.push({
          value: p,
          label: p,
          group: categoryFilter === ALL_VALUE ? `${cat} Products` : undefined,
        });
      }
    }
    return opts;
  }, [tabSourceAccounts, categoryFilter]);

  // Product options for Edit Drawer strictly based on editCategory
  const editProductOptions = useMemo<SearchableSelectOption[]>(() => {
    const set = new Set<string>();
    for (const acc of accounts) {
      if (acc.productName && acc.category === editCategory) {
        set.add(acc.productName);
      }
    }
    const opts: SearchableSelectOption[] = Array.from(set)
      .sort((a, b) => a.localeCompare(b))
      .map((p) => ({
        value: p,
        label: p,
        group: `${editCategory} Products`,
      }));
    opts.push({
      value: ADD_NEW_PRODUCT_VALUE,
      label: '+ Add New Product Name...',
      group: 'Custom',
    });
    return opts;
  }, [accounts, editCategory]);

  // Filtered & sorted list
  const filteredAccounts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();

    const filtered = tabSourceAccounts.filter((acc) => {
      if (categoryFilter !== ALL_VALUE && acc.category !== categoryFilter) return false;
      if (productFilter !== ALL_VALUE && acc.productName !== productFilter) return false;
      if (statusFilter !== ALL_VALUE && normalizeStatus(acc.status) !== statusFilter) return false;
      if (bamelcoFilter !== ALL_VALUE) {
        if (bamelcoFilter === NOT_SET_VALUE) {
          if (acc.bamelcoStatus) return false;
        } else if (acc.bamelcoStatus !== bamelcoFilter) {
          return false;
        }
      }
      if (q) {
        const hayNo = acc.accountNo.toLowerCase();
        const hayName = acc.accountName.toLowerCase();
        const hayMob = acc.mobileNo.toLowerCase();
        if (!hayNo.includes(q) && !hayName.includes(q) && !hayMob.includes(q)) return false;
      }
      return true;
    });

    const mult = sortDir === 'asc' ? 1 : -1;
    const compareProductSerial = (a: OutletAccount, b: OutletAccount) => {
      const catA = getCategoryOrder(a.category);
      const catB = getCategoryOrder(b.category);
      if (catA !== catB) return catA - catB;

      if (catA === 0) {
        const rankDiff = getDepositProductRank(a.productName) - getDepositProductRank(b.productName);
        if (rankDiff !== 0) return rankDiff;
      } else if (catA === 1 || catA === 2) {
        const durA = parseDurationInfo(a.productName);
        const durB = parseDurationInfo(b.productName);
        if (durA.unitRank !== durB.unitRank) return durA.unitRank - durB.unitRank;
        if (durA.value !== durB.value) return durA.value - durB.value;
      }

      return normalizeProductKey(a.productName).localeCompare(normalizeProductKey(b.productName));
    };

    const compareAccountSerialAsc = (a: OutletAccount, b: OutletAccount) => {
      const slA = Number.isFinite(a.slNo) && a.slNo > 0 ? a.slNo : Number.MAX_SAFE_INTEGER;
      const slB = Number.isFinite(b.slNo) && b.slNo > 0 ? b.slNo : Number.MAX_SAFE_INTEGER;
      if (slA !== slB) return slA - slB;
      const dateDiff = parseDisplayDateForSort(a.openDate) - parseDisplayDateForSort(b.openDate);
      if (dateDiff !== 0) return dateDiff;
      return a.accountNo.localeCompare(b.accountNo);
    };

    return filtered.sort((a, b) => {
      switch (sortField) {
        case 'slNo': {
          const prodDiff = compareProductSerial(a, b);
          if (prodDiff !== 0) return prodDiff;
          return compareAccountSerialAsc(a, b) * mult;
        }
        case 'accountNo':
          return a.accountNo.localeCompare(b.accountNo) * mult;
        case 'accountName':
          return a.accountName.localeCompare(b.accountName) * mult;
        case 'openDate':
          return (parseDisplayDateForSort(a.openDate) - parseDisplayDateForSort(b.openDate)) * mult;
        default:
          return 0;
      }
    });
  }, [tabSourceAccounts, categoryFilter, productFilter, statusFilter, bamelcoFilter, searchTerm, sortField, sortDir]);

  // Sequential per-product display serial numbers (1, 2, 3... with 1 at the top in ascending order)
  const displaySerialById = useMemo(() => {
    const map = new Map<string, number>();
    const counters = new Map<string, number>();
    const orderedForSerial = [...filteredAccounts].sort((a, b) => {
      const catA = getCategoryOrder(a.category);
      const catB = getCategoryOrder(b.category);
      if (catA !== catB) return catA - catB;
      if (catA === 0) {
        const rankDiff = getDepositProductRank(a.productName) - getDepositProductRank(b.productName);
        if (rankDiff !== 0) return rankDiff;
      } else if (catA === 1 || catA === 2) {
        const durA = parseDurationInfo(a.productName);
        const durB = parseDurationInfo(b.productName);
        if (durA.unitRank !== durB.unitRank) return durA.unitRank - durB.unitRank;
        if (durA.value !== durB.value) return durA.value - durB.value;
      }
      const prodCmp = normalizeProductKey(a.productName).localeCompare(normalizeProductKey(b.productName));
      if (prodCmp !== 0) return prodCmp;
      const slA = Number.isFinite(a.slNo) && a.slNo > 0 ? a.slNo : Number.MAX_SAFE_INTEGER;
      const slB = Number.isFinite(b.slNo) && b.slNo > 0 ? b.slNo : Number.MAX_SAFE_INTEGER;
      if (slA !== slB) return slA - slB;
      const dateDiff = parseDisplayDateForSort(a.openDate) - parseDisplayDateForSort(b.openDate);
      if (dateDiff !== 0) return dateDiff;
      return a.accountNo.localeCompare(b.accountNo);
    });
    for (const acc of orderedForSerial) {
      const pKey = `${acc.category}|||${normalizeProductKey(acc.productName || 'UNKNOWN PRODUCT')}`;
      const next = (counters.get(pKey) || 0) + 1;
      counters.set(pKey, next);
      map.set(acc.id, next);
    }
    return map;
  }, [filteredAccounts]);

  // Reset pagination whenever filters/tab/sort/pageSize change
  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab, categoryFilter, productFilter, statusFilter, bamelcoFilter, searchTerm, sortField, sortDir, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filteredAccounts.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const paginatedAccounts = useMemo(
    () => filteredAccounts.slice(startIndex, startIndex + pageSize),
    [filteredAccounts, startIndex, pageSize]
  );

  // Filtered & paginated Import History
  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return history.filter((batch) => {
      if (batch.category !== historyCategoryFilter) return false;
      if (historyStatusFilter !== ALL_VALUE && batch.status !== historyStatusFilter) return false;
      if (q) {
        const inFile = batch.fileName.toLowerCase().includes(q);
        const inBy = batch.importedBy.toLowerCase().includes(q);
        const inCat = batch.category.toLowerCase().includes(q);
        const inProducts = batch.products.some((p) => p.toLowerCase().includes(q));
        const inFailed = batch.failedAccounts.some(
          (f) => f.accountNo.toLowerCase().includes(q) || f.accountName.toLowerCase().includes(q)
        );
        if (!inFile && !inBy && !inCat && !inProducts && !inFailed) return false;
      }
      return true;
    });
  }, [history, historySearch, historyCategoryFilter, historyStatusFilter]);

  useEffect(() => {
    setHistoryCurrentPage(1);
  }, [historySearch, historyCategoryFilter, historyStatusFilter, historyPageSize]);

  const historyTotalPages = Math.max(1, Math.ceil(filteredHistory.length / historyPageSize));
  const safeHistoryPage = Math.min(historyCurrentPage, historyTotalPages);
  const historyStartIndex = (safeHistoryPage - 1) * historyPageSize;
  const paginatedHistory = useMemo(
    () => filteredHistory.slice(historyStartIndex, historyStartIndex + historyPageSize),
    [filteredHistory, historyStartIndex, historyPageSize]
  );

  const hasActiveHistoryFilters =
    historySearch.trim() !== '' ||
    historyCategoryFilter !== 'Deposit' ||
    historyStatusFilter !== ALL_VALUE;

  const clearHistoryFilters = () => {
    setHistorySearch('');
    setHistoryCategoryFilter('Deposit');
    setHistoryStatusFilter(ALL_VALUE);
  };

  // Full filtered counts per product (matching "Product Total A/C : X" in the PDF)
  const productTotalMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const acc of filteredAccounts) {
      const key = acc.productName || 'UNKNOWN PRODUCT';
      map.set(key, (map.get(key) || 0) + 1);
    }
    return map;
  }, [filteredAccounts]);

  // Group current page rows by Product Name in order of appearance (like MSD-1.pdf)
  const groupedPageTables = useMemo(() => {
    const groups: { productName: string; rows: OutletAccount[] }[] = [];
    for (const acc of paginatedAccounts) {
      const pName = acc.productName || 'UNKNOWN PRODUCT';
      const existing = groups.find((g) => g.productName === pName);
      if (existing) {
        existing.rows.push(acc);
      } else {
        groups.push({ productName: pName, rows: [acc] });
      }
    }
    return groups;
  }, [paginatedAccounts]);

  const hasActiveFilters =
    searchTerm.trim() !== '' ||
    categoryFilter !== 'Deposit' ||
    productFilter !== ALL_VALUE ||
    statusFilter !== ALL_VALUE ||
    bamelcoFilter !== ALL_VALUE;

  const clearFilters = () => {
    setSearchTerm('');
    setCategoryFilter('Deposit');
    setProductFilter(ALL_VALUE);
    setStatusFilter(ALL_VALUE);
    setBamelcoFilter(ALL_VALUE);
  };

  const handleCategoryChange = (val: string) => {
    setCategoryFilter(val);
    if (val === ALL_VALUE) return;
    if (productFilter !== ALL_VALUE) {
      const existsInCat = tabSourceAccounts.some(
        (acc) => acc.category === val && acc.productName === productFilter
      );
      if (!existsInCat) setProductFilter(ALL_VALUE);
    }
  };

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) return <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />;
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3.5 h-3.5 text-emerald-600" />
    ) : (
      <ArrowDown className="w-3.5 h-3.5 text-emerald-600" />
    );
  };

  const handleCopyAccountNo = async (accNo: string) => {
    try {
      await navigator.clipboard.writeText(accNo);
      setCopiedAccNo(true);
      toast.success('Account number copied');
      window.setTimeout(() => setCopiedAccNo(false), 1800);
    } catch {
      toast.error('Could not copy account number');
    }
  };

  // Lazy-load BAMELCO status change history when opening Account Details drawer
  useEffect(() => {
    if (!detailAccount) {
      setBamelcoHistory([]);
      setBamelcoNote('');
      return;
    }

    let cancelled = false;
    const loadHistory = async () => {
      setLoadingBamelcoHistory(true);
      try {
        const list = await fetchAccountBamelcoHistory(detailAccount.id);
        if (cancelled) return;
        setBamelcoHistory(list);
      } catch (err) {
        console.warn('Could not load BAMELCO history:', err);
        if (!cancelled) setBamelcoHistory([]);
      } finally {
        if (!cancelled) setLoadingBamelcoHistory(false);
      }
    };

    loadHistory();
    return () => {
      cancelled = true;
    };
  }, [detailAccount?.id]);

  const handleQuickBamelcoUpdate = async (account: OutletAccount, nextStatus: BamelcoStatus) => {
    if (!canManageBamelco) {
      toast.error('Only Admin or Super Admin can update BAMELCO Status');
      return;
    }
    if (account.bamelcoStatus === nextStatus) return;
    setUpdatingBamelco(true);
    try {
      const updatedBy = user?.displayName || user?.email || 'Unknown';
      const result = await updateBamelcoStatusAtomic({
        accountId: account.id,
        accountNo: account.accountNo,
        accountName: account.accountName,
        productName: account.productName,
        category: account.category,
        newStatus: nextStatus,
        updatedBy,
        note: bamelcoNote,
        updateMethod: 'Individual',
      });

      patchOutletAccountsInCache([account.id], {
        bamelcoStatus: nextStatus,
        bamelcoCompletedDate: result.completionDate,
        bamelcoStatusUpdatedAt: new Date(),
        updatedAt: new Date(),
      });
      setAccounts((prev) =>
        prev.map((item) =>
          item.id === account.id
            ? {
                ...item,
                bamelcoStatus: nextStatus,
                bamelcoCompletedDate: result.completionDate,
                bamelcoStatusUpdatedAt: new Date(),
                updatedAt: new Date(),
              }
            : item
        )
      );
      setDetailAccount((prev) =>
        prev && prev.id === account.id
          ? {
              ...prev,
              bamelcoStatus: nextStatus,
              bamelcoCompletedDate: result.completionDate,
              bamelcoStatusUpdatedAt: new Date(),
              updatedAt: new Date(),
            }
          : prev
      );
      setBamelcoHistory((prev) => [result.historyEntry, ...prev]);
      setBamelcoNote('');
      toast.success(`BAMELCO Status updated to ${nextStatus}`);
    } catch (error: any) {
      console.error('Error updating BAMELCO status:', error);
      toast.error(error?.message || 'Failed to update BAMELCO Status');
    } finally {
      setUpdatingBamelco(false);
    }
  };

  const openEditDrawer = (acc: OutletAccount) => {
    if (!isSuperAdmin) return;
    setDetailAccount(null);
    setEditingAccount(acc);
    setEditName(acc.accountName);
    setEditMobile(acc.mobileNo);
    setEditOpenDate(displayToIsoDate(acc.openDate));
    setEditCategory(acc.category);
    setEditProduct(acc.productName);
    setEditIsCustomProduct(false);
    setEditCustomProduct('');
    setEditStatus(normalizeStatus(acc.status));
    setEditBamelcoStatus(acc.bamelcoStatus || '');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin || !editingAccount) return;

    const cleanName = editName.trim().toUpperCase();
    const cleanMobile = editMobile.trim();
    const cleanProduct = editIsCustomProduct ? editCustomProduct.trim() : editProduct.trim();
    const displayDate = editOpenDate ? isoToDisplayDate(editOpenDate) : editingAccount.openDate;
    const nextBamelco = normalizeBamelcoStatus(editBamelcoStatus);
    const bamelcoChanged =
      nextBamelco !== undefined && nextBamelco !== editingAccount.bamelcoStatus;

    if (!cleanName) {
      toast.error('Account Name is required');
      return;
    }
    if (!cleanMobile) {
      toast.error('Mobile No. is required');
      return;
    }
    if (!cleanProduct) {
      toast.error('Product Name is required');
      return;
    }

    setSavingEdit(true);
    try {
      const ref = doc(db, 'outlet_accounts', editingAccount.id);
      const updates: Record<string, any> = {
        accountName: cleanName,
        mobileNo: cleanMobile,
        openDate: displayDate,
        category: editCategory,
        productName: cleanProduct,
        status: editStatus,
        updatedAt: serverTimestamp(),
      };
      await updateDoc(ref, updates);

      let completionDate = editingAccount.bamelcoCompletedDate;
      let bamelcoUpdated = false;
      if (bamelcoChanged && nextBamelco && canManageBamelco) {
        const res = await updateBamelcoStatusAtomic({
          accountId: editingAccount.id,
          accountNo: editingAccount.accountNo,
          accountName: cleanName,
          productName: cleanProduct,
          category: editCategory,
          newStatus: nextBamelco,
          updatedBy: user?.displayName || user?.email || 'Unknown',
          note: 'Updated via Edit Account',
          updateMethod: 'Individual',
        });
        completionDate = res.completionDate;
        bamelcoUpdated = true;
      }

      patchOutletAccountsInCache([editingAccount.id], {
        accountName: cleanName,
        mobileNo: cleanMobile,
        openDate: displayDate,
        category: editCategory,
        productName: cleanProduct,
        status: editStatus,
        ...(bamelcoUpdated && nextBamelco
          ? {
              bamelcoStatus: nextBamelco,
              bamelcoCompletedDate: completionDate,
              bamelcoStatusUpdatedAt: new Date(),
            }
          : {}),
        updatedAt: new Date(),
      });
      setAccounts((prev) =>
        prev.map((item) =>
          item.id === editingAccount.id
            ? {
                ...item,
                accountName: cleanName,
                mobileNo: cleanMobile,
                openDate: displayDate,
                category: editCategory,
                productName: cleanProduct,
                status: editStatus,
                ...(bamelcoUpdated && nextBamelco
                  ? {
                      bamelcoStatus: nextBamelco,
                      bamelcoCompletedDate: completionDate,
                      bamelcoStatusUpdatedAt: new Date(),
                    }
                  : {}),
                updatedAt: new Date(),
              }
            : item
        )
      );
      toast.success('Account updated');
      setEditingAccount(null);
    } catch (error) {
      console.error('Error updating account:', error);
      toast.error('Failed to update account');
    } finally {
      setSavingEdit(false);
    }
  };

  const executeConfirmAction = async () => {
    if (!isSuperAdmin || !confirmAction) return;
    const { type, account } = confirmAction;
    setProcessingAction(true);

    try {
      const ref = doc(db, 'outlet_accounts', account.id);
      if (type === 'archive') {
        await updateDoc(ref, {
          archived: true,
          status: 'CLOSE',
          archivedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        patchOutletAccountsInCache([account.id], {
          archived: true,
          status: 'CLOSE',
          archivedAt: new Date(),
          updatedAt: new Date(),
        });
        invalidateReportBatchesCache();
        setAccounts((prev) =>
          prev.map((item) =>
            item.id === account.id
              ? { ...item, archived: true, status: 'CLOSE', archivedAt: new Date(), updatedAt: new Date() }
              : item
          )
        );
        toast.success('Account archived');
      } else if (type === 'restore') {
        await updateDoc(ref, {
          archived: false,
          status: 'ACTIVATED',
          archivedAt: null,
          updatedAt: serverTimestamp(),
        });
        patchOutletAccountsInCache([account.id], {
          archived: false,
          status: 'ACTIVATED',
          archivedAt: null,
          updatedAt: new Date(),
        });
        invalidateReportBatchesCache();
        setAccounts((prev) =>
          prev.map((item) =>
            item.id === account.id
              ? { ...item, archived: false, status: 'ACTIVATED', archivedAt: null, updatedAt: new Date() }
              : item
          )
        );
        toast.success('Account restored');
      } else if (type === 'delete') {
        await deleteDoc(ref);
        invalidateOutletAccountsCache();
        invalidateReportBatchesCache();
        setAccounts((prev) => prev.filter((item) => item.id !== account.id));
        toast.success('Account deleted');
      }

      if (detailAccount?.id === account.id) setDetailAccount(null);
      setConfirmAction(null);
    } catch (error) {
      console.error(`Error performing ${type}:`, error);
      toast.error(`Failed to ${type} account`);
    } finally {
      setProcessingAction(false);
    }
  };

  const handleRefresh = () => {
    if (activeTab === 'history') {
      fetchHistory();
    } else {
      fetchAccounts(true);
    }
  };

  return (
    <div className="w-full min-h-[calc(100vh-8rem)] space-y-6 pb-16">
      {/* Page Header — directly on page, strictly no card */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-300 pb-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-black text-slate-900 tracking-tight">Account List</h1>
          <p className="text-xs font-semibold text-slate-500">
            Browse, filter, inspect, edit, archive, and review PDF import batches for outlet accounts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-bold text-slate-600">
          <span className="tabular-nums">
            Total <strong className="text-slate-900 font-black">{loadingAccounts ? '—' : activeAccounts.length}</strong>
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="tabular-nums">
            Deposit <strong className="text-emerald-700">{categoryStats.Deposit}</strong>
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="tabular-nums">
            DPS <strong className="text-slate-800">{categoryStats.DPS}</strong>
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="tabular-nums">
            MTDR <strong className="text-amber-700">{categoryStats.MTDR}</strong>
          </span>
          <span className="text-slate-300 hidden sm:inline" aria-hidden="true">|</span>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={loadingAccounts || loadingHistory}
            className="inline-flex items-center gap-1.5 text-slate-600 hover:text-emerald-700 transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', (loadingAccounts || loadingHistory) && 'animate-spin')} />
            <span>Refresh</span>
          </button>
          {canAddAccounts && (
            <button
              type="button"
              onClick={() => navigate('/outlet/add-account')}
              className="inline-flex items-center gap-1.5 text-emerald-700 hover:text-emerald-800 font-black transition-colors whitespace-nowrap"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Add Account</span>
            </button>
          )}
        </div>
      </div>

      {/* Mode Tabs — flat underline tabs matching Add Account */}
      <div className="flex items-center gap-6 sm:gap-8 border-b border-slate-200 overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveTab('accounts')}
          className={cn(
            'pb-3 text-sm font-black tracking-wide border-b-2 transition-colors -mb-[1px] whitespace-nowrap shrink-0 tabular-nums',
            activeTab === 'accounts'
              ? 'border-emerald-600 text-emerald-700'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          )}
        >
          Accounts ({loadingAccounts ? '—' : activeAccounts.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('archived')}
          className={cn(
            'pb-3 text-sm font-black tracking-wide border-b-2 transition-colors -mb-[1px] whitespace-nowrap shrink-0 tabular-nums',
            activeTab === 'archived'
              ? 'border-emerald-600 text-emerald-700'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          )}
        >
          Archived ({loadingAccounts ? '—' : archivedAccounts.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('history')}
          className={cn(
            'pb-3 text-sm font-black tracking-wide border-b-2 transition-colors -mb-[1px] whitespace-nowrap shrink-0 tabular-nums',
            activeTab === 'history'
              ? 'border-emerald-600 text-emerald-700'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          )}
        >
          Import History{historyLoaded ? ` (${history.length})` : ''}
        </button>
      </div>

      {/* ==================== ACCOUNTS & ARCHIVED TABS ==================== */}
      {(activeTab === 'accounts' || activeTab === 'archived') && (
        <div className="space-y-4">
          {/* Filter & Search Row — directly on page surface, no card wrapper */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 items-end pb-4 border-b border-slate-200">
            {/* Search input styled consistently with notched dropdown label */}
            <div className="relative pt-2">
              <span className="absolute top-0 left-3 z-10 px-1.5 bg-slate-50 text-[10px] font-black uppercase tracking-wider leading-none text-slate-500 pointer-events-none">
                Search
              </span>
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Account no, name or mobile"
                  className="w-full pl-10 pr-9 py-3 bg-white border border-slate-300 rounded-xl text-sm font-bold text-slate-900 placeholder:text-slate-400 placeholder:font-medium focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15 transition-colors"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    aria-label="Clear search"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            <SearchableSelect
              label="Category"
              value={categoryFilter}
              onChange={handleCategoryChange}
              options={CATEGORY_FILTER_OPTIONS}
              placeholder="Select Category"
              searchPlaceholder="Search category..."
            />

            <SearchableSelect
              label="Product"
              value={productFilter}
              onChange={setProductFilter}
              options={productFilterOptions}
              placeholder="All Products"
              searchPlaceholder="Search product..."
              emptyText="No products in this category"
            />

            <SearchableSelect
              label="Status"
              value={statusFilter}
              onChange={setStatusFilter}
              options={STATUS_FILTER_OPTIONS}
              placeholder="All Statuses"
              searchPlaceholder="Search status..."
            />

            <SearchableSelect
              label="BAMELCO Status"
              value={bamelcoFilter}
              onChange={setBamelcoFilter}
              options={BAMELCO_FILTER_OPTIONS}
              placeholder="All BAMELCO"
              searchPlaceholder="Search BAMELCO..."
            />
          </div>

          {/* Result summary & page size control */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs font-bold text-slate-600">
            <div className="flex flex-wrap items-center gap-3 tabular-nums">
              <span>
                Showing <strong className="text-slate-900">{filteredAccounts.length}</strong> of{' '}
                <strong className="text-slate-900">{tabSourceAccounts.length}</strong>{' '}
                {activeTab === 'archived' ? 'archived' : 'saved'} accounts
              </span>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="text-emerald-700 hover:text-emerald-800 underline underline-offset-2 font-black"
                >
                  Clear filters
                </button>
              )}
            </div>

            <div className="w-36">
              <SearchableSelect
                label="Per Page"
                value={String(pageSize)}
                onChange={(val) => setPageSize(Number(val) || 25)}
                options={PAGE_SIZE_OPTIONS}
                searchPlaceholder="Rows..."
              />
            </div>
          </div>

          {/* Error state */}
          {loadError && (
            <div className="flex items-center gap-3 py-3 px-4 border border-rose-200 bg-rose-50/70 text-rose-800 text-sm font-bold">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
              <span className="flex-1">{loadError}</span>
              <button
                type="button"
                onClick={() => fetchAccounts(true)}
                className="text-rose-700 underline text-xs font-black"
              >
                Retry
              </button>
            </div>
          )}

          {/* Loading state — flat hairline skeleton rows */}
          {loadingAccounts ? (
            <div className="divide-y divide-slate-200 border-t border-b border-slate-200">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="py-4 px-2 flex items-center gap-4 animate-pulse">
                  <div className="h-3.5 w-8 bg-slate-200 rounded" />
                  <div className="h-3.5 w-32 bg-slate-200 rounded" />
                  <div className="h-3.5 flex-1 bg-slate-200 rounded max-w-xs" />
                  <div className="h-3.5 w-24 bg-slate-200 rounded hidden sm:block" />
                  <div className="h-3.5 w-20 bg-slate-200 rounded hidden md:block" />
                </div>
              ))}
            </div>
          ) : paginatedAccounts.length === 0 ? (
            <div className="py-16 text-center border-t border-b border-slate-200 space-y-3">
              <p className="text-sm font-black text-slate-800">
                {activeTab === 'archived'
                  ? 'No archived accounts found'
                  : hasActiveFilters
                  ? 'No accounts match your current filters'
                  : 'No accounts saved yet'}
              </p>
              <p className="text-xs font-medium text-slate-500">
                {hasActiveFilters
                  ? 'Try clearing search or changing category, product, or status.'
                  : activeTab === 'archived'
                  ? 'Archived accounts will appear here so you can restore or delete them.'
                  : 'Add accounts individually or import from a bank register PDF.'}
              </p>
              {hasActiveFilters ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="px-5 py-2.5 border border-slate-300 text-xs font-black text-slate-700 hover:bg-slate-100 transition-colors"
                >
                  Clear Filters
                </button>
              ) : (
                activeTab === 'accounts' && (
                  <button
                    type="button"
                    onClick={() => navigate('/outlet/add-account')}
                    className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition-colors"
                  >
                    <UserPlus className="w-4 h-4" />
                    <span>Add First Account</span>
                  </button>
                )
              )}
            </div>
          ) : (
            <>
              {/* PDF-Style Account Opening Register Tables (grouped by Product Name, responsive on mobile & desktop) */}
              <div className="space-y-6">
                {groupedPageTables.map((group) => {
                  const totalForProduct = productTotalMap.get(group.productName) || group.rows.length;
                  return (
                    <div key={group.productName} className="space-y-1.5">
                      {/* Product Name Heading — matches PDF */}
                      <div className="flex flex-wrap items-baseline justify-between gap-2 px-0.5">
                        <div className="text-xs sm:text-sm font-black text-slate-900">
                          <span className="font-bold text-slate-700 mr-2">Product Name :</span>
                          <span>{group.productName}</span>
                        </div>
                      </div>

                      {/* Crisp Bordered Register Table — matches MSD-1.pdf */}
                      <div className="w-full max-h-[68vh] overflow-x-auto overflow-y-auto bg-white print:max-h-none print:overflow-visible">
                        <table className="w-full min-w-[860px] border-collapse text-xs">
                          <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_#cbd5e1]">
                            <tr className="bg-slate-50 border-b border-slate-300 text-slate-800 font-bold">
                              <th className="py-2.5 px-2 border-r border-slate-300 text-center whitespace-nowrap w-14">
                                <button
                                  type="button"
                                  onClick={() => handleSort('slNo')}
                                  className="inline-flex items-center justify-center gap-1 hover:text-emerald-700 font-bold"
                                >
                                  <span>SL No.</span>
                                  {renderSortIcon('slNo')}
                                </button>
                              </th>
                              <th className="py-2.5 px-2.5 border-r border-slate-300 text-center whitespace-nowrap w-36">
                                <button
                                  type="button"
                                  onClick={() => handleSort('accountNo')}
                                  className="inline-flex items-center justify-center gap-1 hover:text-emerald-700 font-bold"
                                >
                                  <span>Account No.</span>
                                  {renderSortIcon('accountNo')}
                                </button>
                              </th>
                              <th className="py-2.5 px-3 border-r border-slate-300 text-center whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => handleSort('accountName')}
                                  className="inline-flex items-center justify-center gap-1 hover:text-emerald-700 font-bold"
                                >
                                  <span>Account Name</span>
                                  {renderSortIcon('accountName')}
                                </button>
                              </th>
                              <th className="py-2.5 px-2.5 border-r border-slate-300 text-center whitespace-nowrap w-28 font-bold">
                                Mobile No.
                              </th>
                              <th className="py-2.5 px-2.5 border-r border-slate-300 text-center whitespace-nowrap w-24">
                                <button
                                  type="button"
                                  onClick={() => handleSort('openDate')}
                                  className="inline-flex items-center justify-center gap-1 hover:text-emerald-700 font-bold"
                                >
                                  <span>Open Date</span>
                                  {renderSortIcon('openDate')}
                                </button>
                              </th>
                              <th className="py-2.5 px-2.5 border-r border-slate-300 text-center whitespace-nowrap w-24 font-bold">
                                Status
                              </th>
                              <th className="py-2.5 px-2.5 border-r border-slate-300 text-center whitespace-nowrap w-28 font-bold">
                                BAMELCO Status
                              </th>
                              <th className="py-2.5 px-2 text-center whitespace-nowrap w-28 font-bold">
                                Action
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-300">
                            {group.rows.map((acc) => (
                              <tr
                                key={acc.id}
                                className="hover:bg-slate-50/80 transition-colors"
                              >
                                <td className="py-2 px-2 border-r border-slate-300 text-center font-mono tabular-nums text-slate-900 whitespace-nowrap">
                                  {displaySerialById.get(acc.id) ?? acc.slNo}
                                </td>
                                <td className="py-2 px-2.5 border-r border-slate-300 text-center whitespace-nowrap">
                                  <button
                                    type="button"
                                    onClick={() => setDetailAccount(acc)}
                                    className="font-mono tabular-nums text-slate-900 hover:text-emerald-700 hover:underline underline-offset-2 transition-colors"
                                  >
                                    {acc.accountNo}
                                  </button>
                                </td>
                                <td className="py-2 px-3 border-r border-slate-300 text-left">
                                  <button
                                    type="button"
                                    onClick={() => setDetailAccount(acc)}
                                    className="text-slate-900 hover:text-emerald-700 transition-colors text-left whitespace-nowrap"
                                    title={acc.accountName}
                                  >
                                    {acc.accountName}
                                  </button>
                                </td>
                                <td className="py-2 px-2.5 border-r border-slate-300 text-center font-mono tabular-nums text-slate-900 whitespace-nowrap">
                                  {acc.mobileNo || '—'}
                                </td>
                                <td className="py-2 px-2.5 border-r border-slate-300 text-center font-mono tabular-nums text-slate-900 whitespace-nowrap">
                                  {acc.openDate || '—'}
                                </td>
                                <td className="py-2 px-2.5 border-r border-slate-300 text-center whitespace-nowrap">
                                  <span
                                    className={cn(
                                      'font-semibold uppercase text-[11px]',
                                      getStatusTextClass(acc.status)
                                    )}
                                  >
                                    {normalizeStatus(acc.status)}
                                  </span>
                                </td>
                                <td className="py-2 px-2.5 border-r border-slate-300 text-center whitespace-nowrap">
                                  <span
                                    className={cn(
                                      'font-semibold uppercase text-[11px]',
                                      getBamelcoTextClass(acc.bamelcoStatus)
                                    )}
                                  >
                                    {acc.bamelcoStatus || '—'}
                                  </span>
                                </td>
                                <td className="px-1.5 py-1 text-center whitespace-nowrap">
                                  <div className="inline-flex items-center justify-center gap-0.5">
                                    <button
                                      type="button"
                                      onClick={() => setDetailAccount(acc)}
                                      title="View details"
                                      aria-label="View account details"
                                      className="p-1.5 text-slate-600 hover:text-emerald-700 hover:bg-emerald-50 rounded transition-colors"
                                    >
                                      <Eye className="w-3.5 h-3.5" />
                                    </button>
                                    {isSuperAdmin && (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() => openEditDrawer(acc)}
                                          title="Edit account"
                                          aria-label="Edit account"
                                          className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-200/70 rounded transition-colors"
                                        >
                                          <Pencil className="w-3.5 h-3.5" />
                                        </button>
                                        {acc.archived ? (
                                          <button
                                            type="button"
                                            onClick={() => setConfirmAction({ type: 'restore', account: acc })}
                                            title="Restore account"
                                            aria-label="Restore account"
                                            className="p-1.5 text-slate-600 hover:text-emerald-700 hover:bg-emerald-50 rounded transition-colors"
                                          >
                                            <ArchiveRestore className="w-3.5 h-3.5" />
                                          </button>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() => setConfirmAction({ type: 'archive', account: acc })}
                                            title="Archive account"
                                            aria-label="Archive account"
                                            className="p-1.5 text-slate-600 hover:text-amber-700 hover:bg-amber-50 rounded transition-colors"
                                          >
                                            <Archive className="w-3.5 h-3.5" />
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => setConfirmAction({ type: 'delete', account: acc })}
                                          title="Delete account"
                                          aria-label="Delete account"
                                          className="p-1.5 text-slate-600 hover:text-rose-700 hover:bg-rose-50 rounded transition-colors"
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {/* Product Total Row — matches PDF */}
                      <div className="flex items-center justify-between px-1 pt-0.5 text-xs font-black text-slate-900 tabular-nums">
                        <span>
                          Product Total A/C : {totalForProduct}
                          {totalForProduct > group.rows.length && (
                            <span className="font-semibold text-slate-500 ml-1.5">
                              (Showing {group.rows.length} on this page)
                            </span>
                          )}
                        </span>
                      </div>
                    </div>
                  );
                })}

                {/* Grand Total Line — matches bottom of PDF */}
                <div className="pt-2 border-t border-slate-400 flex flex-wrap items-center justify-between gap-2 text-xs font-black text-slate-900 tabular-nums">
                  <span>Grand Total A/C : {filteredAccounts.length}</span>
                  {categoryFilter !== ALL_VALUE && (
                    <span className="text-slate-600 font-bold">Category : {categoryFilter}</span>
                  )}
                </div>
              </div>

              {/* Pagination */}
              <div className="pt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-bold text-slate-600 tabular-nums">
                <div>
                  Showing <strong className="text-slate-900">{startIndex + 1}</strong>–
                  <strong className="text-slate-900">
                    {Math.min(startIndex + pageSize, filteredAccounts.length)}
                  </strong>{' '}
                  of <strong className="text-slate-900">{filteredAccounts.length}</strong>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCurrentPage(1)}
                    disabled={safePage <= 1}
                    aria-label="First page"
                    className="p-2 border border-slate-300 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronsLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={safePage <= 1}
                    aria-label="Previous page"
                    className="p-2 border border-slate-300 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="px-3 text-xs font-black text-slate-800 whitespace-nowrap">
                    Page {safePage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    disabled={safePage >= totalPages}
                    aria-label="Next page"
                    className="p-2 border border-slate-300 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurrentPage(totalPages)}
                    disabled={safePage >= totalPages}
                    aria-label="Last page"
                    className="p-2 border border-slate-300 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronsRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ==================== IMPORT HISTORY TAB ==================== */}
      {activeTab === 'history' && (
        <div className="space-y-4">
          {/* Filter & Search Row — matching Account List */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end pb-4 border-b border-slate-200">
            <div className="relative pt-2 sm:col-span-2">
              <span className="absolute top-0 left-3 z-10 px-1.5 bg-slate-50 text-[10px] font-black uppercase tracking-wider leading-none text-slate-500 pointer-events-none">
                Search
              </span>
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="File name, product, user or failed account"
                  className="w-full h-[46px] pl-10 pr-9 bg-white border border-slate-300 text-sm font-semibold text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600"
                />
                {historySearch && (
                  <button
                    type="button"
                    onClick={() => setHistorySearch('')}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            <SearchableSelect
              label="Category"
              value={historyCategoryFilter}
              onChange={setHistoryCategoryFilter}
              options={CATEGORY_FILTER_OPTIONS}
              placeholder="Select Category"
              searchPlaceholder="Search category..."
            />

            <SearchableSelect
              label="Status"
              value={historyStatusFilter}
              onChange={setHistoryStatusFilter}
              options={HISTORY_STATUS_FILTER_OPTIONS}
              placeholder="All Statuses"
              searchPlaceholder="Search status..."
            />
          </div>

          {/* Result summary & page size control — matching Account List */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs font-bold text-slate-600">
            <div className="flex flex-wrap items-center gap-3 tabular-nums">
              <span>
                Showing <strong className="text-slate-900">{filteredHistory.length}</strong> of{' '}
                <strong className="text-slate-900">{history.length}</strong> import batches
              </span>
              {hasActiveHistoryFilters && (
                <button
                  type="button"
                  onClick={clearHistoryFilters}
                  className="text-emerald-700 hover:text-emerald-800 underline underline-offset-2 font-black"
                >
                  Clear filters
                </button>
              )}
            </div>

            <div className="w-36">
              <SearchableSelect
                label="Per Page"
                value={String(historyPageSize)}
                onChange={(val) => setHistoryPageSize(Number(val) || 25)}
                options={PAGE_SIZE_OPTIONS}
                searchPlaceholder="Rows..."
              />
            </div>
          </div>

          {historyError && (
            <div className="flex items-center gap-3 py-3 px-4 border border-rose-200 bg-rose-50/70 text-rose-800 text-sm font-bold">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
              <span className="flex-1">{historyError}</span>
              <button
                type="button"
                onClick={fetchHistory}
                className="text-rose-700 underline text-xs font-black"
              >
                Retry
              </button>
            </div>
          )}

          {loadingHistory ? (
            <div className="divide-y divide-slate-200 border-t border-b border-slate-200">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="py-4 px-2 flex items-center gap-4 animate-pulse">
                  <div className="h-3.5 w-32 bg-slate-200 rounded" />
                  <div className="h-3.5 flex-1 bg-slate-200 rounded max-w-xs" />
                  <div className="h-3.5 w-20 bg-slate-200 rounded" />
                </div>
              ))}
            </div>
          ) : history.length === 0 ? (
            <div className="py-16 text-center border-t border-b border-slate-200 space-y-3">
              <FileText className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-black text-slate-800">No PDF import batches recorded yet</p>
              <p className="text-xs font-medium text-slate-500 max-w-md mx-auto">
                Each time you save a PDF import from Add Account, the batch date, file name, imported count, skipped duplicates, and any failed records will be logged here.
              </p>
              {canAddAccounts && (
                <button
                  type="button"
                  onClick={() => navigate('/outlet/add-account')}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition-colors"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>Go to Add Account</span>
                </button>
              )}
            </div>
          ) : filteredHistory.length === 0 ? (
            <div className="py-14 text-center border-t border-b border-slate-200 space-y-3">
              <FileText className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-black text-slate-800">No import history matches these filters</p>
              <button
                type="button"
                onClick={clearHistoryFilters}
                className="inline-flex items-center gap-2 px-4 py-2 border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-black transition-colors"
              >
                Clear filters
              </button>
            </div>
          ) : (
            <>
              <div className="divide-y divide-slate-200 border-t border-b border-slate-300">
                {paginatedHistory.map((batch) => {
                  const isExpanded = expandedBatchId === batch.id;
                  const statusInfo = getImportStatusLabel(batch.status);
                  return (
                    <div key={batch.id} className="py-4 space-y-3">
                      <div className="flex items-start lg:items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setExpandedBatchId(isExpanded ? null : batch.id)}
                          className="flex-1 min-w-0 text-left flex flex-col lg:flex-row lg:items-center justify-between gap-3 group"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                              <span className="text-sm font-black text-slate-900 truncate">
                                {batch.fileName}
                              </span>
                              <span className={cn('text-xs font-black', statusInfo.className)}>
                                {statusInfo.label}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-medium text-slate-500 tabular-nums">
                              <span>{formatTimestamp(batch.createdAt)}</span>
                              <span className="text-slate-300" aria-hidden="true">·</span>
                              <span className="font-bold text-slate-700">{batch.category}</span>
                              {batch.pageCount > 0 && (
                                <>
                                  <span className="text-slate-300" aria-hidden="true">·</span>
                                  <span>{batch.pageCount} pages</span>
                                </>
                              )}
                              <span className="text-slate-300" aria-hidden="true">·</span>
                              <span>By {batch.importedBy}</span>
                            </div>
                          </div>

                          <div className="flex items-center justify-between lg:justify-end gap-5 text-xs font-bold tabular-nums shrink-0">
                            <div>
                              <span className="text-slate-400 block text-[10px] uppercase tracking-wider font-black">
                                Found
                              </span>
                              <span className="text-sm font-black text-slate-900">{batch.totalFound}</span>
                            </div>
                            <div>
                              <span className="text-emerald-600 block text-[10px] uppercase tracking-wider font-black">
                                Imported
                              </span>
                              <span className="text-sm font-black text-emerald-700">{batch.importedCount}</span>
                            </div>
                            <div>
                              <span className="text-amber-600 block text-[10px] uppercase tracking-wider font-black">
                                Duplicates
                              </span>
                              <span className="text-sm font-black text-amber-700">{batch.duplicateCount}</span>
                            </div>
                            <div>
                              <span className="text-rose-600 block text-[10px] uppercase tracking-wider font-black">
                                Failed
                              </span>
                              <span className="text-sm font-black text-rose-700">{batch.failedCount}</span>
                            </div>
                            <span className="text-slate-400 group-hover:text-slate-700 pl-1">
                              {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                            </span>
                          </div>
                        </button>

                        {isSuperAdmin && (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteBatch(batch)}
                            disabled={deletingBatch}
                            aria-label={`Delete import batch ${batch.fileName}`}
                            title="Delete batch & its accounts"
                            className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors shrink-0 disabled:opacity-40"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>

                      {isExpanded && (
                        <div className="pt-3 border-t border-slate-100 space-y-3 text-xs">
                          {batch.internalDuplicateCount > 0 && (
                            <p className="font-bold text-slate-600 tabular-nums">
                              Internal duplicates skipped inside PDF: {batch.internalDuplicateCount}
                            </p>
                          )}
                          {batch.products.length > 0 && (
                            <div className="space-y-1">
                              <div className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                                Products Included ({batch.products.length})
                              </div>
                              <p className="font-semibold text-slate-700 leading-relaxed">
                                {batch.products.join(' · ')}
                              </p>
                            </div>
                          )}
                          {batch.failedAccounts.length > 0 && (
                            <div className="space-y-1.5">
                              <div className="text-[10px] font-black uppercase tracking-wider text-rose-600">
                                Failed Records ({batch.failedCount})
                              </div>
                              <div className="divide-y divide-rose-100 border-t border-b border-rose-200 max-h-52 overflow-y-auto">
                                {batch.failedAccounts.map((f, idx) => (
                                  <div key={`${f.accountNo}-${idx}`} className="py-2 flex flex-wrap justify-between gap-2">
                                    <span className="font-mono font-bold text-slate-900 tabular-nums">
                                      {f.accountNo} — {f.accountName}
                                    </span>
                                    <span className="text-rose-700 font-semibold">{f.reason}</span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Pagination — matching Account List */}
              <div className="pt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-bold text-slate-600 tabular-nums">
                <div>
                  Showing <strong className="text-slate-900">{historyStartIndex + 1}</strong>–
                  <strong className="text-slate-900">
                    {Math.min(historyStartIndex + historyPageSize, filteredHistory.length)}
                  </strong>{' '}
                  of <strong className="text-slate-900">{filteredHistory.length}</strong>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setHistoryCurrentPage(1)}
                    disabled={safeHistoryPage <= 1}
                    aria-label="First page"
                    className="p-2 border border-slate-300 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronsLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setHistoryCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={safeHistoryPage <= 1}
                    aria-label="Previous page"
                    className="p-2 border border-slate-300 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="px-3 text-xs font-black text-slate-900">
                    Page {safeHistoryPage} / {historyTotalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setHistoryCurrentPage((p) => Math.min(historyTotalPages, p + 1))}
                    disabled={safeHistoryPage >= historyTotalPages}
                    aria-label="Next page"
                    className="p-2 border border-slate-300 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setHistoryCurrentPage(historyTotalPages)}
                    disabled={safeHistoryPage >= historyTotalPages}
                    aria-label="Last page"
                    className="p-2 border border-slate-300 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronsRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ==================== ACCOUNT DETAILS DRAWER ==================== */}
      {detailAccount && (
        <div className="fixed inset-0 z-[70] flex justify-end">
          <div
            onClick={() => setDetailAccount(null)}
            className="absolute inset-0 bg-slate-900/40"
          />
          <div className="relative w-full max-w-md bg-white h-full shadow-2xl flex flex-col">
            <div className="px-6 py-5 border-b border-slate-200 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                  Account Details
                </p>
                <h2 className="text-lg font-black text-slate-900 truncate mt-0.5">
                  {detailAccount.accountName}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setDetailAccount(null)}
                aria-label="Close details"
                className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-2 divide-y divide-slate-200 text-sm">
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500">
                  Account No.
                </span>
                <div className="flex items-center gap-2">
                  <span className="font-mono tabular-nums font-black text-slate-900">
                    {detailAccount.accountNo}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopyAccountNo(detailAccount.accountNo)}
                    className="p-1 text-slate-400 hover:text-emerald-700"
                    title="Copy account number"
                  >
                    {copiedAccNo ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500">SL No.</span>
                <span className="font-mono tabular-nums font-bold text-slate-900">{detailAccount.slNo}</span>
              </div>
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500">Mobile No.</span>
                <span className="font-mono tabular-nums font-bold text-slate-900">{detailAccount.mobileNo || '—'}</span>
              </div>
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500">Open Date</span>
                <span className="font-mono tabular-nums font-bold text-slate-900">{detailAccount.openDate || '—'}</span>
              </div>
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500">Category</span>
                <span className="font-bold text-slate-900">{detailAccount.category}</span>
              </div>
              <div className="py-3.5 flex flex-col gap-1">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500">Product</span>
                <span className="font-bold text-slate-900">{detailAccount.productName || '—'}</span>
              </div>
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500">Status</span>
                <span className={cn('font-black', getStatusTextClass(detailAccount.status))}>
                  {normalizeStatus(detailAccount.status)}
                </span>
              </div>
              <div className="py-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-xs font-black uppercase tracking-wider text-slate-500">
                    BAMELCO Status
                  </span>
                  <span className={cn('font-black', getBamelcoTextClass(detailAccount.bamelcoStatus))}>
                    {detailAccount.bamelcoStatus || 'NOT SET'}
                  </span>
                </div>
                {detailAccount.bamelcoStatus === 'COMPLETED' && detailAccount.bamelcoCompletedDate && (
                  <div className="flex items-center justify-between gap-4 text-xs">
                    <span className="font-bold text-slate-500">Completion Date</span>
                    <span className="font-mono font-bold text-emerald-700 tabular-nums">
                      {detailAccount.bamelcoCompletedDate}
                    </span>
                  </div>
                )}
                {canManageBamelco ? (
                  <>
                    <input
                      type="text"
                      value={bamelcoNote}
                      onChange={(e) => setBamelcoNote(e.target.value)}
                      placeholder="Optional note (e.g. Signature verified)"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500"
                    />
                    <div className="flex items-center gap-2">
                      {detailAccount.bamelcoStatus !== 'COMPLETED' && (
                        <button
                          type="button"
                          disabled={updatingBamelco}
                          onClick={() => handleQuickBamelcoUpdate(detailAccount, 'COMPLETED')}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black transition-colors"
                        >
                          {updatingBamelco ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Check className="w-3.5 h-3.5" />
                          )}
                          <span>Mark COMPLETED</span>
                        </button>
                      )}
                      {detailAccount.bamelcoStatus !== 'PENDING' && (
                        <button
                          type="button"
                          disabled={updatingBamelco}
                          onClick={() => handleQuickBamelcoUpdate(detailAccount, 'PENDING')}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 border border-amber-400 text-amber-700 hover:bg-amber-50 disabled:opacity-50 text-xs font-black transition-colors"
                        >
                          <span>Set PENDING</span>
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="text-[11px] font-medium text-slate-400">
                    Read-only access. Only Admin or Super Admin can update BAMELCO Status.
                  </p>
                )}
              </div>
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500">Record State</span>
                <span className="font-bold text-slate-700">
                  {detailAccount.archived ? 'Archived' : 'Active'}
                </span>
              </div>
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500">Source</span>
                <span className="font-semibold text-slate-700">
                  {detailAccount.source === 'pdf_import'
                    ? 'PDF Import'
                    : detailAccount.source === 'single'
                    ? 'Single Entry'
                    : '—'}
                </span>
              </div>
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500">Created</span>
                <span className="text-xs font-semibold text-slate-600 tabular-nums">
                  {formatTimestamp(detailAccount.createdAt)}
                </span>
              </div>
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500">Last Updated</span>
                <span className="text-xs font-semibold text-slate-600 tabular-nums">
                  {formatTimestamp(detailAccount.updatedAt)}
                </span>
              </div>
              <div className="py-3.5 space-y-2">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500 block">
                  BAMELCO Status History
                </span>
                {loadingBamelcoHistory ? (
                  <p className="text-xs text-slate-400 font-medium">Loading history...</p>
                ) : bamelcoHistory.length === 0 ? (
                  <p className="text-xs text-slate-400 font-medium">No status changes recorded yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 border-t border-b border-slate-200 max-h-48 overflow-y-auto">
                    {bamelcoHistory.map((h) => (
                      <div key={h.id} className="py-2 space-y-0.5 text-xs">
                        <div className="flex items-center justify-between gap-2 font-bold">
                          <span className="text-slate-700">
                            {h.previous_status} →{' '}
                            <span
                              className={cn(
                                h.new_status === 'COMPLETED' ? 'text-emerald-700' : 'text-amber-700'
                              )}
                            >
                              {h.new_status}
                            </span>
                            <span className="ml-1.5 text-[10px] font-black uppercase text-slate-400">
                              [{h.update_method}]
                            </span>
                          </span>
                          <span className="text-[11px] font-medium text-slate-400 tabular-nums">
                            {formatBamelcoTimestamp(h.updated_at)}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          By {h.updated_by}
                          {h.batch_id ? ` · Batch ${h.batch_id}` : ''}
                          {h.note ? ` · ${h.note}` : ''}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {isSuperAdmin && (
              <div className="px-6 py-4 border-t border-slate-200 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => openEditDrawer(detailAccount)}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition-colors"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Edit</span>
                </button>
                {detailAccount.archived ? (
                  <button
                    type="button"
                    onClick={() => setConfirmAction({ type: 'restore', account: detailAccount })}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 border border-emerald-300 text-emerald-700 hover:bg-emerald-50 text-xs font-black transition-colors"
                  >
                    <ArchiveRestore className="w-3.5 h-3.5" />
                    <span>Restore</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmAction({ type: 'archive', account: detailAccount })}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 border border-amber-300 text-amber-700 hover:bg-amber-50 text-xs font-black transition-colors"
                  >
                    <Archive className="w-3.5 h-3.5" />
                    <span>Archive</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setConfirmAction({ type: 'delete', account: detailAccount })}
                  aria-label="Delete account"
                  className="inline-flex items-center justify-center p-2.5 border border-rose-300 text-rose-700 hover:bg-rose-50 transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== EDIT ACCOUNT DRAWER ==================== */}
      {editingAccount && (
        <div className="fixed inset-0 z-[70] flex justify-end">
          <div
            onClick={() => !savingEdit && setEditingAccount(null)}
            className="absolute inset-0 bg-slate-900/40"
          />
          <form
            onSubmit={handleSaveEdit}
            className="relative w-full max-w-md bg-white h-full shadow-2xl flex flex-col"
          >
            <div className="px-6 py-5 border-b border-slate-200 flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                  Edit Account
                </p>
                <h2 className="text-lg font-mono font-black text-slate-900 tabular-nums mt-0.5">
                  {editingAccount.accountNo}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setEditingAccount(null)}
                disabled={savingEdit}
                aria-label="Close edit drawer"
                className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-6 pt-5 pb-36 space-y-5">
              <div className="space-y-1.5">
                <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600">
                  Account Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3 py-2.5 bg-white border-b-2 border-slate-300 focus:border-emerald-600 focus:outline-none text-sm font-bold text-slate-900"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600">
                  Mobile No. <span className="text-rose-500">*</span>
                </label>
                <input
                  type="tel"
                  required
                  value={editMobile}
                  onChange={(e) => setEditMobile(e.target.value)}
                  className="w-full px-3 py-2.5 bg-white border-b-2 border-slate-300 focus:border-emerald-600 focus:outline-none text-sm font-mono font-bold text-slate-900"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600">
                  Open Date <span className="text-rose-500">*</span>
                </label>
                <input
                  type="date"
                  required
                  value={editOpenDate}
                  onChange={(e) => setEditOpenDate(e.target.value)}
                  className="w-full px-3 py-2.5 bg-white border-b-2 border-slate-300 focus:border-emerald-600 focus:outline-none text-sm font-bold text-slate-900"
                />
              </div>

              <SearchableSelect
                label="Category"
                required
                labelBgClassName="bg-white"
                value={editCategory}
                onChange={(val) => {
                  const newCat = val as AccountCategory;
                  setEditCategory(newCat);
                  const exists = accounts.some(
                    (a) =>
                      a.category === newCat &&
                      a.productName.trim().toUpperCase() === editProduct.trim().toUpperCase()
                  );
                  if (!exists) {
                    setEditProduct('');
                    setEditIsCustomProduct(false);
                    setEditCustomProduct('');
                  }
                }}
                options={EDIT_CATEGORY_OPTIONS}
                placeholder="Select Category"
                searchPlaceholder="Search category..."
              />

              <div>
                <SearchableSelect
                  label="Product"
                  required
                  labelBgClassName="bg-white"
                  value={editIsCustomProduct ? ADD_NEW_PRODUCT_VALUE : editProduct}
                  onChange={(val) => {
                    if (val === ADD_NEW_PRODUCT_VALUE) {
                      setEditIsCustomProduct(true);
                      setEditProduct('');
                    } else {
                      setEditIsCustomProduct(false);
                      setEditCustomProduct('');
                      setEditProduct(val);
                    }
                  }}
                  options={editProductOptions}
                  placeholder="Select Product"
                  searchPlaceholder="Search product..."
                  emptyText="No matching product found"
                />
                {editIsCustomProduct && (
                  <input
                    type="text"
                    required
                    value={editCustomProduct}
                    onChange={(e) => setEditCustomProduct(e.target.value)}
                    placeholder="Enter new product name"
                    className="w-full mt-2 px-3 py-2.5 bg-white border-b-2 border-emerald-500 focus:outline-none text-sm font-bold text-slate-900"
                  />
                )}
              </div>

              <SearchableSelect
                label="Status"
                required
                labelBgClassName="bg-white"
                value={editStatus}
                onChange={setEditStatus}
                options={EDIT_STATUS_OPTIONS}
                placeholder="Select Status"
                searchPlaceholder="Search status..."
              />

              {canManageBamelco && (
                <SearchableSelect
                  label="BAMELCO Status"
                  labelBgClassName="bg-white"
                  value={editBamelcoStatus}
                  onChange={setEditBamelcoStatus}
                  options={EDIT_BAMELCO_OPTIONS}
                  placeholder="Not Set (leave unchanged)"
                  searchPlaceholder="Search BAMELCO..."
                />
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-200 flex items-center gap-3">
              <button
                type="submit"
                disabled={savingEdit}
                className="flex-1 inline-flex items-center justify-center gap-2 px-5 py-3 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white text-xs font-black transition-colors"
              >
                {savingEdit && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{savingEdit ? 'Saving...' : 'Save Changes'}</span>
              </button>
              <button
                type="button"
                onClick={() => setEditingAccount(null)}
                disabled={savingEdit}
                className="px-5 py-3 border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-100 transition-colors"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== CONFIRM ARCHIVE / RESTORE / DELETE ==================== */}
      {confirmAction && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
          <div
            onClick={() => !processingAction && setConfirmAction(null)}
            className="absolute inset-0 bg-slate-900/50"
          />
          <div className="relative w-full max-w-sm bg-white p-6 shadow-2xl space-y-4">
            <h3 className="text-lg font-black text-slate-900">
              {confirmAction.type === 'delete'
                ? 'Delete Account?'
                : confirmAction.type === 'archive'
                ? 'Archive Account?'
                : 'Restore Account?'}
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              {confirmAction.type === 'delete' ? (
                <>
                  Permanently delete{' '}
                  <strong className="text-slate-900">{confirmAction.account.accountName}</strong> (
                  <span className="font-mono">{confirmAction.account.accountNo}</span>)? This cannot be undone.
                </>
              ) : confirmAction.type === 'archive' ? (
                <>
                  Move{' '}
                  <strong className="text-slate-900">{confirmAction.account.accountName}</strong> (
                  <span className="font-mono">{confirmAction.account.accountNo}</span>) to Archived and mark status as{' '}
                  <strong className="text-rose-700">CLOSE</strong>? You can restore it anytime.
                </>
              ) : (
                <>
                  Restore{' '}
                  <strong className="text-slate-900">{confirmAction.account.accountName}</strong> (
                  <span className="font-mono">{confirmAction.account.accountNo}</span>) back to active accounts as{' '}
                  <strong className="text-emerald-700">ACTIVATED</strong>?
                </>
              )}
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                disabled={processingAction}
                className="px-4 py-2.5 border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executeConfirmAction}
                disabled={processingAction}
                className={cn(
                  'inline-flex items-center gap-1.5 px-5 py-2.5 text-white text-xs font-black transition-colors disabled:opacity-60',
                  confirmAction.type === 'delete'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : confirmAction.type === 'archive'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                )}
              >
                {processingAction && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {confirmAction.type === 'delete'
                    ? 'Delete'
                    : confirmAction.type === 'archive'
                    ? 'Archive'
                    : 'Restore'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== CONFIRM DELETE IMPORT BATCH ==================== */}
      {isSuperAdmin && confirmDeleteBatch && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center p-4">
          <div
            onClick={() => !deletingBatch && setConfirmDeleteBatch(null)}
            className="absolute inset-0 bg-slate-900/50"
          />
          <div className="relative w-full max-w-sm bg-white p-6 shadow-2xl space-y-4">
            <h3 className="text-lg font-black text-rose-700">Delete Import Batch?</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Delete <strong className="text-slate-900">{confirmDeleteBatch.fileName}</strong> (
              {confirmDeleteBatch.category}) and all accounts imported in this batch (
              <strong className="text-slate-900">{confirmDeleteBatch.importedCount}</strong> imported)?
              Remaining account serial numbers will stay organized automatically. This cannot be undone.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteBatch(null)}
                disabled={deletingBatch}
                className="px-4 py-2.5 border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteImportBatch}
                disabled={deletingBatch}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-black transition-colors disabled:opacity-60"
              >
                {deletingBatch && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{deletingBatch ? 'Deleting...' : 'Yes, Delete Batch'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
