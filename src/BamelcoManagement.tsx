import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { db, reportFirestoreError, OperationType } from './firebase';
import {
  getOutletAccountsDocs,
  getOutletAccountsDocsSync,
  patchOutletAccountsInCache,
  subscribeOutletAccounts,
} from './lib/accountsCache';
import { useAuth } from './AuthContext';
import { toast } from 'sonner';
import {
  Search,
  RefreshCw,
  Check,
  Loader2,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Download,
  Printer,
  Layers,
  FileBarChart2,
  Clock,
  Eye,
  X,
} from 'lucide-react';
import { cn, getLocalDateString } from './lib/utils';
import { SearchableSelect, SearchableSelectOption } from './components/SearchableSelect';
import {
  type BamelcoStatus,
  cleanAccountName,
  displayToIsoDate,
  normalizeBamelcoStatus,
  getProductShortName,
  compareProductDuration,
  updateBamelcoStatusAtomic,
  executeBamelcoBulkUpdate,
  exportBamelcoPdfReport,
} from './lib/bamelco';
import { getDepositProductRank } from './lib/bamelcoReport';
import type { AccountCategory } from './AddAccount';

interface OutletAccount {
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
  bamelcoCompletedDate?: string | null;
  archived: boolean;
}

type MainTab = 'pending' | 'bulk' | 'reports';

const ALL_VALUE = 'ALL';
const CATEGORIES: AccountCategory[] = ['Deposit', 'DPS', 'MTDR'];

function normalizeBankStatus(status: string): string {
  const s = (status || '').trim().toUpperCase();
  if (s === 'CLOSED' || s === 'CLOSE') return 'CLOSE';
  if (s === 'DORMANT') return 'DORMANT';
  return s || 'ACTIVATED';
}

function getBankStatusClass(status: string): string {
  const s = normalizeBankStatus(status);
  if (s === 'ACTIVATED') return 'text-emerald-700';
  if (s === 'DORMANT') return 'text-amber-700';
  if (s === 'CLOSE') return 'text-rose-700';
  return 'text-slate-700';
}

function mapDocToAccount(d: any): OutletAccount {
  const data = d.data() as any;
  const openDate = String(data.openDate || '');
  const category = (CATEGORIES.includes(data.category) ? data.category : 'Deposit') as AccountCategory;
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
    bamelcoCompletedDate: data.bamelcoCompletedDate ? String(data.bamelcoCompletedDate) : null,
    archived: Boolean(data.archived),
  };
}

export const BamelcoManagement: React.FC = () => {
  const { user, role } = useAuth();
  const canManageBamelco = role === 'admin' || role === 'super_admin';
  const currentUserLabel = user?.displayName || user?.email || 'Unknown';

  const [activeTab, setActiveTab] = useState<MainTab>('pending');

  // Master active accounts from outlet_accounts (0ms instant hydration)
  const [accounts, setAccounts] = useState<OutletAccount[]>(() => {
    const syncEntries = getOutletAccountsDocsSync();
    return syncEntries ? syncEntries.map(mapDocToAccount).filter((a) => !a.archived) : [];
  });
  const [loadingAccounts, setLoadingAccounts] = useState(() => !getOutletAccountsDocsSync());
  const [loadError, setLoadError] = useState<string | null>(null);

  // Search & filters for Pending Accounts tab
  const [searchTerm, setSearchTerm] = useState('');
  const [pendingCategory, setPendingCategory] = useState<string>('Deposit');
  const [pendingProduct, setPendingProduct] = useState<string>(ALL_VALUE);

  // Pagination
  const [pageSize, setPageSize] = useState<number>(25);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Individual status confirmation dialog
  const [confirmSingle, setConfirmSingle] = useState<{
    account: OutletAccount;
    nextStatus: BamelcoStatus;
  } | null>(null);
  const [singleNote, setSingleNote] = useState('');
  const [updatingSingle, setUpdatingSingle] = useState(false);

  // Bulk update state
  const [bulkFromDate, setBulkFromDate] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return getLocalDateString(d);
  });
  const [bulkToDate, setBulkToDate] = useState(() => getLocalDateString());
  const [bulkCategory, setBulkCategory] = useState<string>('Deposit');
  const [bulkProduct, setBulkProduct] = useState<string>(ALL_VALUE);
  const [bulkNote, setBulkNote] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<{
    candidates: OutletAccount[];
    skippedCompletedCount: number;
    fromDate: string;
    toDate: string;
    category: string;
    productName: string;
  } | null>(null);
  const [bulkPreviewLimit, setBulkPreviewLimit] = useState(50);
  const [confirmBulkOpen, setConfirmBulkOpen] = useState(false);
  const [bulkExecuting, setBulkExecuting] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ processed: number; total: number }>({
    processed: 0,
    total: 0,
  });
  const [lastBulkSummary, setLastBulkSummary] = useState<{
    batchId: string;
    totalSelected: number;
    totalSuccess: number;
    totalFailed: number;
    skippedAlreadyCompleted: number;
  } | null>(null);


  // Report export state
  const [exportingPdf, setExportingPdf] = useState(false);

  // Fetch active accounts (instant from shared cache when fresh)
  const fetchAccounts = useCallback(async (forceRefresh = false) => {
    const hasSync = !forceRefresh && Boolean(getOutletAccountsDocsSync());
    if (!hasSync) setLoadingAccounts(true);
    setLoadError(null);
    try {
      const entries = await getOutletAccountsDocs(forceRefresh);
      const list = entries.map(mapDocToAccount).filter((a) => !a.archived);
      setAccounts(list);
    } catch (error) {
      const msg = reportFirestoreError(error, OperationType.LIST, 'outlet_accounts');
      setLoadError(msg || 'Failed to load accounts from database.');
    } finally {
      setLoadingAccounts(false);
    }
  }, []);

  useEffect(() => {
    const maxTimer = window.setTimeout(() => setLoadingAccounts(false), 900);
    const unsub = subscribeOutletAccounts((entries) => {
      setAccounts(entries.map(mapDocToAccount).filter((a) => !a.archived));
      setLoadingAccounts(false);
    });
    if (!getOutletAccountsDocsSync()) {
      fetchAccounts(false);
    }
    return () => {
      window.clearTimeout(maxTimer);
      unsub();
    };
  }, [fetchAccounts]);

  // Reset pagination when tab, filters, or search change
  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab, searchTerm, pendingCategory, pendingProduct, pageSize]);

  // Dashboard Summary Metrics
  const summary = useMemo(() => {
    const total = accounts.length;
    let pending = 0;
    let completed = 0;
    let notSet = 0;
    for (const acc of accounts) {
      if (acc.bamelcoStatus === 'PENDING') pending++;
      else if (acc.bamelcoStatus === 'COMPLETED') completed++;
      else notSet++;
    }
    const trackedTotal = pending + completed;
    const completionPct = trackedTotal > 0 ? (completed / trackedTotal) * 100 : 0;
    return { total, pending, completed, notSet, completionPct };
  }, [accounts]);

  // Dropdown Options
  const categoryOptions = useMemo<SearchableSelectOption[]>(
    () => CATEGORIES.map((c) => ({ value: c, label: c })),
    []
  );

  const bulkProductOptions = useMemo<SearchableSelectOption[]>(() => {
    const set = new Set<string>();
    for (const acc of accounts) {
      if (bulkCategory === ALL_VALUE || acc.category === bulkCategory) {
        if (acc.productName) set.add(acc.productName);
      }
    }
    const sorted = Array.from(set).sort((a, b) => a.localeCompare(b));
    return [
      { value: ALL_VALUE, label: 'All Products' },
      ...sorted.map((p) => ({ value: p, label: p })),
    ];
  }, [accounts, bulkCategory]);

  const getCategorySortRank = (category: string): number => {
    const c = (category || '').trim().toUpperCase();
    if (c === 'DEPOSIT') return 0;
    if (c === 'DPS' || c === 'ITD') return 1;
    if (c === 'MTDR') return 2;
    return 3;
  };

  // Short-name Deposit product options for Pending Accounts tab (hidden for DPS & MTDR)
  const pendingDepositProductOptions = useMemo<SearchableSelectOption[]>(() => {
    const shortMap = new Map<string, { shortName: string; rank: number; fullName: string }>();
    for (const acc of accounts) {
      if (acc.bamelcoStatus !== 'PENDING' || acc.category !== 'Deposit') continue;
      const shortName = getProductShortName(acc.category, acc.productName);
      if (!shortName || shortName === '—') continue;
      const rank = getDepositProductRank(acc.productName);
      const existing = shortMap.get(shortName);
      if (!existing || rank < existing.rank) {
        shortMap.set(shortName, { shortName, rank, fullName: acc.productName });
      }
    }
    const sorted = Array.from(shortMap.values()).sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.shortName.localeCompare(b.shortName);
    });
    return [
      { value: ALL_VALUE, label: 'All Products' },
      ...sorted.map((p) => ({ value: p.shortName, label: p.shortName })),
    ];
  }, [accounts]);

  const handlePendingCategoryChange = (val: string) => {
    setPendingCategory(val);
    setPendingProduct(ALL_VALUE);
  };

  // Filtered Pending Accounts — filtered by Category (default Deposit), optional Deposit Product short name, and search
  const filteredAccounts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();

    return accounts
      .filter((acc) => {
        if (acc.bamelcoStatus !== 'PENDING') return false;
        if (acc.category !== pendingCategory) return false;
        if (pendingCategory === 'Deposit' && pendingProduct !== ALL_VALUE) {
          const shortName = getProductShortName(acc.category, acc.productName);
          if (shortName !== pendingProduct) return false;
        }
        if (q) {
          const shortName = getProductShortName(acc.category, acc.productName).toLowerCase();
          const hit =
            acc.accountNo.toLowerCase().includes(q) ||
            acc.accountName.toLowerCase().includes(q) ||
            acc.mobileNo.toLowerCase().includes(q) ||
            shortName.includes(q);
          if (!hit) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const catDiff = getCategorySortRank(a.category) - getCategorySortRank(b.category);
        if (catDiff !== 0) return catDiff;
        if (getCategorySortRank(a.category) === 0) {
          const rankDiff = getDepositProductRank(a.productName) - getDepositProductRank(b.productName);
          if (rankDiff !== 0) return rankDiff;
        } else if (getCategorySortRank(a.category) === 2) {
          const durDiff = compareProductDuration(a.productName, b.productName);
          if (durDiff !== 0) return durDiff;
        }
        const slDiff = (a.slNo || 0) - (b.slNo || 0);
        if (slDiff !== 0) return slDiff;
        return a.accountNo.localeCompare(b.accountNo);
      });
  }, [accounts, searchTerm, pendingCategory, pendingProduct]);

  const totalPages = Math.max(1, Math.ceil(filteredAccounts.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const paginatedRows = useMemo(
    () => filteredAccounts.slice(startIndex, startIndex + pageSize),
    [filteredAccounts, startIndex, pageSize]
  );

  // Individual Status Update
  const handleConfirmSingleUpdate = async () => {
    if (!confirmSingle || !canManageBamelco) return;
    const { account, nextStatus } = confirmSingle;
    setUpdatingSingle(true);
    try {
      const res = await updateBamelcoStatusAtomic({
        accountId: account.id,
        accountNo: account.accountNo,
        accountName: account.accountName,
        productName: account.productName,
        category: account.category,
        newStatus: nextStatus,
        updatedBy: currentUserLabel,
        note: singleNote,
        updateMethod: 'Individual',
      });

      patchOutletAccountsInCache([account.id], {
        bamelcoStatus: nextStatus,
        bamelcoCompletedDate: res.completionDate,
      });
      setAccounts((prev) =>
        prev.map((item) =>
          item.id === account.id
            ? {
                ...item,
                bamelcoStatus: nextStatus,
                bamelcoCompletedDate: res.completionDate,
              }
            : item
        )
      );
      toast.success(`${account.accountNo} marked as ${nextStatus}`);
      setConfirmSingle(null);
      setSingleNote('');
    } catch (err: any) {
      console.error('Failed to update BAMELCO status:', err);
      toast.error(err?.message || 'Failed to update status. Previous status preserved.');
    } finally {
      setUpdatingSingle(false);
    }
  };

  // Bulk Update: Live Database Preview
  const handlePreviewBulk = async () => {
    if (!bulkFromDate || !bulkToDate) {
      toast.error('Please select both From Date and To Date');
      return;
    }
    if (bulkFromDate > bulkToDate) {
      toast.error('From Date cannot be later than To Date');
      return;
    }

    setPreviewLoading(true);
    setPreviewError(null);
    setLastBulkSummary(null);
    try {
      const freshEntries = await getOutletAccountsDocs(true);
      const freshAccounts = freshEntries.map(mapDocToAccount).filter((a) => !a.archived);
      setAccounts(freshAccounts);

      const candidates: OutletAccount[] = [];
      let skippedCompletedCount = 0;

      for (const acc of freshAccounts) {
        if (!acc.openDateIso || acc.openDateIso < bulkFromDate || acc.openDateIso > bulkToDate) {
          continue;
        }
        if (bulkCategory !== ALL_VALUE && acc.category !== bulkCategory) continue;
        if (bulkProduct !== ALL_VALUE && acc.productName !== bulkProduct) continue;

        if (acc.bamelcoStatus === 'PENDING') {
          candidates.push(acc);
        } else if (acc.bamelcoStatus === 'COMPLETED') {
          skippedCompletedCount++;
        }
      }

      candidates.sort((a, b) => {
        const od = a.openDateIso.localeCompare(b.openDateIso);
        if (od !== 0) return od;
        return a.accountNo.localeCompare(b.accountNo);
      });

      setBulkPreviewLimit(50);
      setPreviewResult({
        candidates,
        skippedCompletedCount,
        fromDate: bulkFromDate,
        toDate: bulkToDate,
        category: bulkCategory,
        productName: bulkProduct,
      });

      if (candidates.length === 0) {
        toast.info('No PENDING accounts found in the selected date range.');
      }
    } catch (error) {
      console.error('Error previewing bulk accounts:', error);
      setPreviewError('Failed to fetch live accounts for preview.');
      toast.error('Failed to preview accounts');
    } finally {
      setPreviewLoading(false);
    }
  };

  // Clear preview if filters change
  useEffect(() => {
    setPreviewResult(null);
  }, [bulkFromDate, bulkToDate, bulkCategory, bulkProduct]);

  // Bulk Update: Execute with live re-verification
  const handleConfirmBulkUpdate = async () => {
    if (!previewResult || previewResult.candidates.length === 0 || !canManageBamelco) return;
    setConfirmBulkOpen(false);
    setBulkExecuting(true);
    setBulkProgress({ processed: 0, total: previewResult.candidates.length });

    try {
      const result = await executeBamelcoBulkUpdate({
        candidateAccountIds: previewResult.candidates.map((c) => c.id),
        fromDate: previewResult.fromDate,
        toDate: previewResult.toDate,
        category: previewResult.category,
        productName: previewResult.productName,
        note: bulkNote,
        updatedBy: currentUserLabel,
        onProgress: (processed, total) => setBulkProgress({ processed, total }),
      });

      setLastBulkSummary({
        batchId: result.batchId,
        totalSelected: result.totalSelected,
        totalSuccess: result.totalSuccess,
        totalFailed: result.totalFailed,
        skippedAlreadyCompleted: result.skippedAlreadyCompleted,
      });
      setPreviewResult(null);
      setBulkNote('');

      if (result.totalFailed === 0) {
        toast.success(
          `Bulk update complete: ${result.totalSuccess} account(s) marked COMPLETED.`
        );
      } else {
        toast.warning(
          `Completed with issues: ${result.totalSuccess} succeeded, ${result.totalFailed} failed.`
        );
      }

      // Update local state directly from the committed IDs (shared cache already patched)
      if (result.updatedIds.length > 0) {
        const updatedSet = new Set(result.updatedIds);
        setAccounts((prev) =>
          prev.map((item) =>
            updatedSet.has(item.id)
              ? {
                  ...item,
                  bamelcoStatus: 'COMPLETED',
                  bamelcoCompletedDate: result.completionDate,
                }
              : item
          )
        );
      }
    } catch (err: any) {
      console.error('Bulk update failed:', err);
      toast.error(err?.message || 'Bulk update failed.');
    } finally {
      setBulkExecuting(false);
    }
  };

  // Reports Aggregations (computed only when Reports tab is active)
  const productReportRows = useMemo(() => {
    if (activeTab !== 'reports') return [];
    const map = new Map<
      string,
      { category: string; productName: string; total: number; pending: number; completed: number }
    >();
    for (const acc of accounts) {
      const key = `${acc.category}||${acc.productName || 'UNKNOWN PRODUCT'}`;
      let row = map.get(key);
      if (!row) {
        row = {
          category: acc.category,
          productName: acc.productName || 'UNKNOWN PRODUCT',
          total: 0,
          pending: 0,
          completed: 0,
        };
        map.set(key, row);
      }
      row.total++;
      if (acc.bamelcoStatus === 'PENDING') row.pending++;
      else if (acc.bamelcoStatus === 'COMPLETED') row.completed++;
    }
    return Array.from(map.values())
      .map((r) => {
        const tracked = r.pending + r.completed;
        return {
          ...r,
          completionPct: tracked > 0 ? (r.completed / tracked) * 100 : 0,
        };
      })
      .sort((a, b) => {
        const c = a.category.localeCompare(b.category);
        if (c !== 0) return c;
        return a.productName.localeCompare(b.productName);
      });
  }, [activeTab, accounts]);

  const dateReportRows = useMemo(() => {
    if (activeTab !== 'reports') return [];
    const map = new Map<string, { date: string; count: number; products: Map<string, number> }>();
    for (const acc of accounts) {
      if (acc.bamelcoStatus !== 'COMPLETED') continue;
      const dateKey = acc.bamelcoCompletedDate || 'Undated (Legacy)';
      let entry = map.get(dateKey);
      if (!entry) {
        entry = { date: dateKey, count: 0, products: new Map() };
        map.set(dateKey, entry);
      }
      entry.count++;
      const pName = acc.productName || 'UNKNOWN';
      entry.products.set(pName, (entry.products.get(pName) || 0) + 1);
    }
    return Array.from(map.values())
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((e) => ({
        date: e.date,
        count: e.count,
        productsSummary: Array.from(e.products.entries())
          .map(([name, cnt]) => `${name} (${cnt})`)
          .join(', '),
      }));
  }, [activeTab, accounts]);

  // Flat pending count by product short name, ordered Deposit -> ITD (DPS) -> MTDR
  const pendingByProduct = useMemo(() => {
    const prodMap = new Map<
      string,
      { shortName: string; category: string; count: number; fullNames: Set<string> }
    >();

    for (const acc of accounts) {
      if (acc.bamelcoStatus !== 'PENDING') continue;
      const shortName = getProductShortName(acc.category, acc.productName);
      let entry = prodMap.get(shortName);
      if (!entry) {
        entry = { shortName, category: acc.category, count: 0, fullNames: new Set() };
        prodMap.set(shortName, entry);
      }
      entry.count++;
      if (acc.productName) entry.fullNames.add(acc.productName);
    }

    return Array.from(prodMap.values())
      .sort((a, b) => {
        const catDiff = getCategorySortRank(a.category) - getCategorySortRank(b.category);
        if (catDiff !== 0) return catDiff;
        if (getCategorySortRank(a.category) === 2) {
          return compareProductDuration(a.shortName, b.shortName);
        }
        return a.shortName.localeCompare(b.shortName);
      })
      .map((p) => ({
        shortName: p.shortName,
        category: p.category,
        count: p.count,
        fullTitle: Array.from(p.fullNames).join(', '),
      }));
  }, [accounts]);

  const handleExportPdf = async () => {
    setExportingPdf(true);
    try {
      await exportBamelcoPdfReport({
        summary,
        productRows: productReportRows,
        dateRows: dateReportRows,
        generatedBy: currentUserLabel,
      });
      toast.success('PDF report downloaded');
    } catch (err) {
      console.error('PDF export failed:', err);
      toast.error('Failed to export PDF report');
    } finally {
      setExportingPdf(false);
    }
  };

  const progressPercent =
    bulkProgress.total > 0 ? Math.round((bulkProgress.processed / bulkProgress.total) * 100) : 0;

  return (
    <div className="w-full min-h-[calc(100vh-8rem)] space-y-5 pb-16 print:min-h-0 print:space-y-0 print:pb-0">
      {/* Main Underline Tabs — placed at the very top */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-300 print:hidden">
        <div className="flex items-center gap-0 sm:gap-4 min-w-0 flex-1 overflow-x-auto no-scrollbar">
          {(
            [
              { key: 'pending', label: 'Pending Accounts', mobileLabel: 'Pending', icon: Clock, count: summary.pending },
              { key: 'bulk', label: 'Bulk Update', mobileLabel: 'Bulk', icon: Layers },
              { key: 'reports', label: 'Reports', mobileLabel: 'Reports', icon: FileBarChart2 },
            ] as { key: MainTab; label: string; mobileLabel: string; icon: React.ElementType; count?: number }[]
          ).map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={cn(
                  'relative flex items-center gap-1.5 px-2.5 sm:px-3 py-3 text-xs sm:text-sm font-black whitespace-nowrap border-b-2 transition-colors shrink-0',
                  isActive
                    ? tab.key === 'pending'
                      ? 'border-amber-600 text-amber-700'
                      : 'border-emerald-600 text-emerald-700'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                )}
              >
                <Icon className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                <span className="sm:hidden">{tab.mobileLabel}</span>
                <span className="hidden sm:inline">{tab.label}</span>
                {typeof tab.count === 'number' && (
                  <span
                    className={cn(
                      'text-[11px] font-black tabular-nums',
                      isActive
                        ? tab.key === 'pending'
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                        : 'text-slate-400'
                    )}
                  >
                    ({tab.count})
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => fetchAccounts(true)}
          disabled={loadingAccounts}
          aria-label="Refresh accounts"
          title="Refresh"
          className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 mb-1 border border-slate-300 bg-white hover:bg-slate-50 text-xs font-black text-slate-700 disabled:opacity-50 transition-colors shrink-0"
        >
          <RefreshCw className={cn('w-3.5 h-3.5', loadingAccounts && 'animate-spin')} />
          <span className="hidden sm:inline">Refresh</span>
        </button>
      </div>

      {/* Load Error */}
      {loadError && (
        <div className="flex items-center gap-3 py-3 px-4 border border-rose-200 bg-rose-50/70 text-rose-800 text-sm font-bold print:hidden">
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

      {/* ==================== PENDING ACCOUNTS TAB ==================== */}
      {activeTab === 'pending' && (
        <div className="space-y-5">
          {/* Flat product-wise pending counts ending with Total */}
          {!loadingAccounts && pendingByProduct.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-3 border-b border-slate-300 text-xs tabular-nums">
              {pendingByProduct.map((prod) => {
                const isActiveFilter =
                  prod.category === 'Deposit'
                    ? pendingCategory === 'Deposit' && pendingProduct === prod.shortName
                    : prod.category === 'DPS'
                    ? pendingCategory === 'DPS' && searchTerm.trim() === ''
                    : pendingCategory === 'MTDR' &&
                      searchTerm.trim().toLowerCase() === prod.shortName.toLowerCase();
                return (
                  <button
                    key={prod.shortName}
                    type="button"
                    title={prod.fullTitle || prod.shortName}
                    onClick={() => {
                      if (prod.category === 'Deposit') {
                        setPendingCategory('Deposit');
                        setPendingProduct(isActiveFilter ? ALL_VALUE : prod.shortName);
                        setSearchTerm('');
                      } else if (prod.category === 'DPS') {
                        setPendingCategory('DPS');
                        setPendingProduct(ALL_VALUE);
                        setSearchTerm('');
                      } else {
                        setPendingCategory(prod.category);
                        setPendingProduct(ALL_VALUE);
                        setSearchTerm(isActiveFilter ? '' : prod.shortName);
                      }
                    }}
                    className={cn(
                      'inline-flex items-baseline gap-1.5 transition-colors',
                      isActiveFilter
                        ? 'text-emerald-700 underline underline-offset-4 font-black'
                        : 'text-slate-700 hover:text-emerald-700'
                    )}
                  >
                    <span className="font-bold">{prod.shortName}</span>
                    <span className="font-black text-amber-600">{prod.count}</span>
                  </button>
                );
              })}
              <span className="text-slate-300" aria-hidden="true">|</span>
              <span className="inline-flex items-baseline gap-1.5 font-black text-slate-900">
                <span>Total</span>
                <span className="text-amber-700">{summary.pending}</span>
              </span>
            </div>
          )}

          {/* Search & Category / Deposit Product Filters */}
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
            <div
              className={cn(
                'grid grid-cols-1 gap-3 flex-1 items-end',
                pendingCategory === 'Deposit'
                  ? 'sm:grid-cols-3 lg:max-w-3xl'
                  : 'sm:grid-cols-2 lg:max-w-xl'
              )}
            >
              <div className="relative pt-2">
                <span className="absolute top-0 left-3 z-10 px-1.5 bg-slate-50 text-[10px] font-black uppercase tracking-wider leading-none text-slate-500 pointer-events-none">
                  Search
                </span>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Account No, Name, Mobile or Product"
                    className="w-full py-3 pl-9 pr-9 bg-white border border-slate-300 rounded-xl text-sm font-bold text-slate-900 placeholder:text-slate-400 placeholder:font-medium focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15 transition-colors"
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
                value={pendingCategory}
                onChange={handlePendingCategoryChange}
                options={categoryOptions}
                placeholder="Select Category"
                searchPlaceholder="Search category..."
              />

              {pendingCategory === 'Deposit' && (
                <SearchableSelect
                  label="Product"
                  value={pendingProduct}
                  onChange={setPendingProduct}
                  options={pendingDepositProductOptions}
                  placeholder="All Products"
                  searchPlaceholder="Search product..."
                  emptyText="No pending Deposit products"
                />
              )}
            </div>

            <div className="flex items-center gap-3 h-[46px] shrink-0">
              <span className="text-xs font-black text-slate-600 tabular-nums">
                {filteredAccounts.length} pending
              </span>
              {(searchTerm.trim() !== '' ||
                (pendingCategory === 'Deposit' && pendingProduct !== ALL_VALUE)) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchTerm('');
                    setPendingProduct(ALL_VALUE);
                  }}
                  className="text-xs font-black text-rose-600 hover:text-rose-800 underline"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {!canManageBamelco && (
            <p className="text-xs font-semibold text-slate-500 border-l-2 border-amber-500 pl-3 py-1">
              You have read-only access. Only Admin or Super Admin can change BAMELCO status.
            </p>
          )}

          {/* Table */}
          {loadingAccounts ? (
            <div className="divide-y divide-slate-200 border-t border-b border-slate-200">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="py-4 px-2 flex items-center gap-4 animate-pulse">
                  <div className="h-3.5 w-28 bg-slate-200 rounded" />
                  <div className="h-3.5 flex-1 bg-slate-200 rounded max-w-xs" />
                  <div className="h-3.5 w-20 bg-slate-200 rounded" />
                </div>
              ))}
            </div>
          ) : paginatedRows.length === 0 ? (
            <div className="py-16 text-center border-t border-b border-slate-200 space-y-2">
              <p className="text-sm font-black text-slate-800">
                No PENDING BAMELCO accounts found
              </p>
              <p className="text-xs font-medium text-slate-500">
                {searchTerm.trim() !== ''
                  ? 'Try adjusting or clearing your search.'
                  : 'All tracked accounts are completed.'}
              </p>
            </div>
          ) : (
            <>
              <div className="w-full max-h-[68vh] overflow-x-auto overflow-y-auto bg-white print:max-h-none print:overflow-visible">
                <table className="w-auto min-w-full border-collapse text-xs">
                  <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_#cbd5e1]">
                    <tr className="bg-slate-50 border-b border-slate-300 text-[11px] font-black uppercase tracking-wider text-slate-800">
                      <th className="py-2.5 px-3 border-r border-slate-300 text-center whitespace-nowrap">SL</th>
                      <th className="py-2.5 px-3 border-r border-slate-300 text-center whitespace-nowrap">Account No.</th>
                      <th className="py-2.5 px-3 border-r border-slate-300 text-center whitespace-nowrap">Account Name</th>
                      <th className="py-2.5 px-3 border-r border-slate-300 text-center whitespace-nowrap">Category</th>
                      <th className="py-2.5 px-3 border-r border-slate-300 text-center whitespace-nowrap">Product Name</th>
                      <th className="py-2.5 px-3 border-r border-slate-300 text-center whitespace-nowrap">Mobile No.</th>
                      <th className="py-2.5 px-3 border-r border-slate-300 text-center whitespace-nowrap">Open Date</th>
                      <th className="py-2.5 px-3 border-r border-slate-300 text-center whitespace-nowrap">
                        Bank Status
                      </th>
                      <th className="py-2.5 px-3 border-r border-slate-300 text-center whitespace-nowrap">
                        BAMELCO
                      </th>
                      {canManageBamelco && (
                        <th className="py-2.5 px-3 text-center whitespace-nowrap">Action</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-300">
                    {paginatedRows.map((acc) => (
                      <tr key={acc.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-2.5 px-3 border-r border-slate-300 text-center font-mono font-bold text-slate-700 whitespace-nowrap tabular-nums">
                          {acc.slNo || '—'}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-300 text-center font-mono font-black text-slate-900 whitespace-nowrap tabular-nums">
                          {acc.accountNo}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-300 text-left font-bold text-slate-900 whitespace-nowrap">
                          {acc.accountName}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-300 text-center font-semibold text-slate-700 whitespace-nowrap">
                          {acc.category}
                        </td>
                        <td
                          title={acc.productName}
                          className="py-2.5 px-3 border-r border-slate-300 text-center font-bold text-slate-800 whitespace-nowrap"
                        >
                          {getProductShortName(acc.category, acc.productName)}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-300 text-center font-mono font-semibold text-slate-700 whitespace-nowrap tabular-nums">
                          {acc.mobileNo || '—'}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-300 text-center font-mono font-semibold text-slate-700 whitespace-nowrap tabular-nums">
                          {acc.openDate || '—'}
                        </td>
                        <td
                          className={cn(
                            'py-2.5 px-3 border-r border-slate-300 text-center font-black whitespace-nowrap',
                            getBankStatusClass(acc.status)
                          )}
                        >
                          {normalizeBankStatus(acc.status)}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-300 text-center font-black whitespace-nowrap text-amber-600">
                          {acc.bamelcoStatus}
                        </td>
                        {canManageBamelco && (
                          <td className="py-2 px-3 text-center whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => {
                                setSingleNote('');
                                setConfirmSingle({ account: acc, nextStatus: 'COMPLETED' });
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black transition-colors whitespace-nowrap"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Mark Completed</span>
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-bold text-slate-600 tabular-nums">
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
                    className="p-2 border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <ChevronsLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={safePage <= 1}
                    aria-label="Previous page"
                    className="p-2 border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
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
                    className="p-2 border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurrentPage(totalPages)}
                    disabled={safePage >= totalPages}
                    aria-label="Last page"
                    className="p-2 border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <ChevronsRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ==================== BULK UPDATE TAB ==================== */}
      {activeTab === 'bulk' && (
        <div className="space-y-6">
          <div className="space-y-1">
            <h2 className="text-lg font-black text-slate-900">
              Date Range Based Bulk Completion
            </h2>
            <p className="text-xs font-medium text-slate-500">
              Select an Account Opening Date range to preview all matching{' '}
              <strong className="text-amber-700">PENDING</strong> accounts and mark them as{' '}
              <strong className="text-emerald-700">COMPLETED</strong> in one audited batch.
            </p>
          </div>

          {!canManageBamelco ? (
            <div className="py-6 px-4 border border-amber-300 bg-amber-50/70 text-amber-800 text-sm font-bold">
              Only Admin or Super Admin users can execute BAMELCO bulk updates.
            </div>
          ) : (
            <>
              {/* Criteria Inputs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end">
                <div>
                  <label className="block text-[10px] font-black uppercase tracking-wider text-slate-600 mb-1">
                    From Date (Open Date) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="date"
                    value={bulkFromDate}
                    onChange={(e) => setBulkFromDate(e.target.value)}
                    disabled={bulkExecuting}
                    className="w-full h-[46px] px-3 bg-white border border-slate-300 text-sm font-semibold text-slate-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-black uppercase tracking-wider text-slate-600 mb-1">
                    To Date (Open Date) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="date"
                    value={bulkToDate}
                    onChange={(e) => setBulkToDate(e.target.value)}
                    disabled={bulkExecuting}
                    className="w-full h-[46px] px-3 bg-white border border-slate-300 text-sm font-semibold text-slate-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <SearchableSelect
                  label="Category"
                  labelBgClassName="bg-slate-50"
                  value={bulkCategory}
                  onChange={(val) => {
                    setBulkCategory(val);
                    setBulkProduct(ALL_VALUE);
                  }}
                  options={categoryOptions}
                  placeholder="Select Category"
                />
                <SearchableSelect
                  label="Product Name (Optional)"
                  labelBgClassName="bg-slate-50"
                  value={bulkProduct}
                  onChange={setBulkProduct}
                  options={bulkProductOptions}
                  placeholder="All Products"
                  searchPlaceholder="Search product..."
                />
              </div>

              <div className="flex flex-col sm:flex-row sm:items-end gap-4">
                <div className="flex-1">
                  <label className="block text-[10px] font-black uppercase tracking-wider text-slate-600 mb-1">
                    Batch Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={bulkNote}
                    onChange={(e) => setBulkNote(e.target.value)}
                    disabled={bulkExecuting}
                    placeholder="e.g. Forms signed and submitted to Link Branch"
                    className="w-full h-[46px] px-3 bg-white border border-slate-300 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <button
                  type="button"
                  onClick={handlePreviewBulk}
                  disabled={previewLoading || bulkExecuting}
                  className="h-[46px] inline-flex items-center justify-center gap-2 px-6 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-black transition-colors shrink-0"
                >
                  {previewLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                  <span>{previewLoading ? 'Checking Database...' : 'Preview Accounts'}</span>
                </button>
              </div>

              {/* Error */}
              {previewError && (
                <div className="flex items-center gap-2 py-3 px-4 border border-rose-200 bg-rose-50 text-rose-800 text-xs font-bold">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{previewError}</span>
                </div>
              )}

              {/* Live Progress Bar */}
              {bulkExecuting && (
                <div className="py-5 border-t border-b border-emerald-300 space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-black text-emerald-800 tabular-nums">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Updating BAMELCO status atomically...</span>
                    </span>
                    <span>
                      {bulkProgress.processed} / {bulkProgress.total} ({progressPercent}%)
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-emerald-100 overflow-hidden">
                    <div
                      className="h-full bg-emerald-600 transition-all duration-200"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Last Bulk Summary */}
              {lastBulkSummary && !bulkExecuting && (
                <div className="py-4 px-4 border border-emerald-400 bg-emerald-50/70 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-black text-emerald-800">
                      Bulk Update Finished — Batch ID: <span className="font-mono">{lastBulkSummary.batchId}</span>
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-x-6 gap-y-1 font-bold tabular-nums text-slate-700">
                    <span>Selected: {lastBulkSummary.totalSelected}</span>
                    <span className="text-emerald-700">Succeeded: {lastBulkSummary.totalSuccess}</span>
                    <span className="text-amber-700">
                      Skipped (Already Completed): {lastBulkSummary.skippedAlreadyCompleted}
                    </span>
                    <span className={lastBulkSummary.totalFailed > 0 ? 'text-rose-700' : 'text-slate-500'}>
                      Failed: {lastBulkSummary.totalFailed}
                    </span>
                  </div>
                </div>
              )}

              {/* Preview Table */}
              {previewResult && (
                <div className="space-y-4 pt-2 border-t border-slate-300">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-0.5 text-xs">
                      <p className="font-black text-slate-900 tabular-nums">
                        {previewResult.candidates.length} PENDING account(s) matched ({previewResult.fromDate} to{' '}
                        {previewResult.toDate})
                      </p>
                      <p className="text-slate-500 font-semibold">
                        Category: {previewResult.category} · Product: {previewResult.productName}
                        {previewResult.skippedCompletedCount > 0 &&
                          ` · ${previewResult.skippedCompletedCount} already COMPLETED will be skipped`}
                      </p>
                    </div>
                    {previewResult.candidates.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setConfirmBulkOpen(true)}
                        disabled={bulkExecuting}
                        className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black transition-colors shrink-0"
                      >
                        <Check className="w-4 h-4" />
                        <span>Confirm Bulk Update ({previewResult.candidates.length})</span>
                      </button>
                    )}
                  </div>

                  {previewResult.candidates.length > 0 && (
                    <div className="w-full overflow-x-auto bg-white border-t border-b border-slate-200 max-h-[460px] overflow-y-auto">
                      <table className="w-auto min-w-full border-collapse text-xs">
                        <thead className="sticky top-0 bg-slate-50 z-10 shadow-[0_1px_0_0_#cbd5e1]">
                          <tr className="border-b border-slate-300 text-[11px] font-black uppercase tracking-wider text-slate-800">
                            <th className="py-2 px-3 border-r border-slate-300 text-center whitespace-nowrap">SL</th>
                            <th className="py-2 px-3 border-r border-slate-300 text-center whitespace-nowrap">Account No.</th>
                            <th className="py-2 px-3 border-r border-slate-300 text-center whitespace-nowrap">Account Name</th>
                            <th className="py-2 px-3 border-r border-slate-300 text-center whitespace-nowrap">Category</th>
                            <th className="py-2 px-3 border-r border-slate-300 text-center whitespace-nowrap">Product Name</th>
                            <th className="py-2 px-3 border-r border-slate-300 text-center whitespace-nowrap">Mobile No.</th>
                            <th className="py-2 px-3 text-center whitespace-nowrap">Open Date</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-300">
                          {previewResult.candidates.slice(0, bulkPreviewLimit).map((acc) => (
                            <tr key={acc.id} className="hover:bg-slate-50">
                              <td className="py-2 px-3 border-r border-slate-300 text-center font-mono font-bold text-slate-700 whitespace-nowrap tabular-nums">
                                {acc.slNo || '—'}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-300 text-center font-mono font-black text-slate-900 whitespace-nowrap tabular-nums">
                                {acc.accountNo}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-300 text-left font-bold text-slate-900 whitespace-nowrap">
                                {acc.accountName}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-300 text-center font-semibold text-slate-700 whitespace-nowrap">
                                {acc.category}
                              </td>
                              <td
                                title={acc.productName}
                                className="py-2 px-3 border-r border-slate-300 text-center font-bold text-slate-800 whitespace-nowrap"
                              >
                                {getProductShortName(acc.category, acc.productName)}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-300 text-center font-mono font-semibold text-slate-700 whitespace-nowrap tabular-nums">
                                {acc.mobileNo || '—'}
                              </td>
                              <td className="py-2 px-3 text-center font-mono font-semibold text-slate-700 whitespace-nowrap tabular-nums">
                                {acc.openDate || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {previewResult.candidates.length > bulkPreviewLimit && (
                        <div className="p-3 bg-slate-50 border-t border-slate-300 flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-600">
                            Showing {bulkPreviewLimit} of {previewResult.candidates.length} accounts
                          </span>
                          <button
                            type="button"
                            onClick={() => setBulkPreviewLimit((n) => n + 50)}
                            className="px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 font-black text-slate-800"
                          >
                            Show 50 more
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}



      {/* ==================== REPORTS TAB ==================== */}
      {activeTab === 'reports' && (
        <div className="space-y-8 print:space-y-4">
          {/* Action bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
            <h2 className="text-lg font-black text-slate-900">BAMELCO Summary & Analytics Report</h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportPdf}
                disabled={exportingPdf || loadingAccounts}
                className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black transition-colors"
              >
                {exportingPdf ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                <span>{exportingPdf ? 'Exporting...' : 'Export PDF'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  window.focus();
                  window.print();
                }}
                className="inline-flex items-center gap-2 px-4 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-black transition-colors"
              >
                <Printer className="w-4 h-4" />
                <span>Print</span>
              </button>
            </div>
          </div>

          {/* Print Header */}
          <div className="hidden print:block text-center border-b-2 border-slate-900 pb-3 space-y-0.5">
            <h1 className="text-lg font-black text-slate-900">Al-Arafah Islami Bank PLC</h1>
            <h2 className="text-sm font-bold text-slate-800">SPS Bazar Outlet — BAMELCO Management Report</h2>
            <p className="text-[11px] text-slate-600">
              Generated: {new Date().toLocaleString('en-GB')} · By {currentUserLabel}
            </p>
          </div>

          {/* Summary Table */}
          <div className="space-y-2">
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-700">
              Overall Summary
            </h3>
            <div className="w-full overflow-x-auto bg-white border-t border-b border-slate-300">
              <table className="w-full border-collapse text-center text-xs min-w-[520px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-300 text-[11px] font-black uppercase tracking-wider text-slate-800">
                    <th className="py-2.5 px-3 border-r border-slate-300">Total Accounts</th>
                    <th className="py-2.5 px-3 border-r border-slate-300">Total Pending</th>
                    <th className="py-2.5 px-3 border-r border-slate-300">Total Completed</th>
                    <th className="py-2.5 px-3 border-r border-slate-300">Completion %</th>
                    <th className="py-2.5 px-3">Not Set (Legacy)</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="text-sm font-black tabular-nums">
                    <td className="py-3 px-3 border-r border-slate-300 text-slate-900">{summary.total}</td>
                    <td className="py-3 px-3 border-r border-slate-300 text-amber-600">{summary.pending}</td>
                    <td className="py-3 px-3 border-r border-slate-300 text-emerald-700">{summary.completed}</td>
                    <td className="py-3 px-3 border-r border-slate-300 text-slate-900">
                      {summary.completionPct.toFixed(1)}%
                    </td>
                    <td className="py-3 px-3 text-slate-500">{summary.notSet}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Product-wise Report */}
          <div className="space-y-2">
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-700">
              Product-wise Pending & Completed Breakdown
            </h3>
            <div className="w-full overflow-x-auto bg-white border-t border-b border-slate-300">
              <table className="w-full border-collapse text-left text-xs min-w-[680px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-300 text-[11px] font-black uppercase tracking-wider text-slate-800">
                    <th className="py-2.5 px-3 border-r border-slate-300">Category</th>
                    <th className="py-2.5 px-3 border-r border-slate-300">Product Name</th>
                    <th className="py-2.5 px-3 border-r border-slate-300 text-center">Total</th>
                    <th className="py-2.5 px-3 border-r border-slate-300 text-center">Pending</th>
                    <th className="py-2.5 px-3 border-r border-slate-300 text-center">Completed</th>
                    <th className="py-2.5 px-3 text-center">Completion %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-300">
                  {productReportRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500 font-semibold">
                        No account data available.
                      </td>
                    </tr>
                  ) : (
                    productReportRows.map((r) => (
                      <tr key={`${r.category}-${r.productName}`} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 border-r border-slate-300 font-bold text-slate-700">
                          {r.category}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-300 font-bold text-slate-900">
                          {r.productName}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-300 text-center font-black tabular-nums text-slate-900">
                          {r.total}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-300 text-center font-black tabular-nums text-amber-600">
                          {r.pending}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-300 text-center font-black tabular-nums text-emerald-700">
                          {r.completed}
                        </td>
                        <td className="py-2.5 px-3 text-center font-black tabular-nums text-slate-800">
                          {r.completionPct.toFixed(1)}%
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Date-wise Completion Report */}
          <div className="space-y-2">
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-700">
              Date-wise Completion Report
            </h3>
            <div className="w-full overflow-x-auto bg-white border-t border-b border-slate-300">
              <table className="w-full border-collapse text-left text-xs min-w-[560px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-300 text-[11px] font-black uppercase tracking-wider text-slate-800">
                    <th className="py-2.5 px-3 border-r border-slate-300 text-center w-40">
                      Completion Date
                    </th>
                    <th className="py-2.5 px-3 border-r border-slate-300 text-center w-36">
                      Completed Count
                    </th>
                    <th className="py-2.5 px-3">Products</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-300">
                  {dateReportRows.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="py-8 text-center text-slate-500 font-semibold">
                        No completed accounts recorded yet.
                      </td>
                    </tr>
                  ) : (
                    dateReportRows.map((r) => (
                      <tr key={r.date} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 border-r border-slate-300 text-center font-mono font-bold text-slate-900 tabular-nums">
                          {r.date}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-300 text-center font-black text-emerald-700 tabular-nums">
                          {r.count}
                        </td>
                        <td className="py-2.5 px-3 font-medium text-slate-700">
                          {r.productsSummary}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== SINGLE UPDATE CONFIRMATION DIALOG ==================== */}
      {confirmSingle && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
          <div
            onClick={() => !updatingSingle && setConfirmSingle(null)}
            className="absolute inset-0 bg-slate-900/50"
          />
          <div className="relative w-full max-w-sm bg-white p-6 shadow-2xl space-y-4">
            <h3 className="text-lg font-black text-slate-900">
              {confirmSingle.nextStatus === 'COMPLETED'
                ? 'Mark BAMELCO Completed?'
                : 'Revert to PENDING?'}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Update{' '}
              <strong className="text-slate-900">{confirmSingle.account.accountName}</strong> (
              <span className="font-mono font-bold text-slate-900">
                {confirmSingle.account.accountNo}
              </span>
              ) to{' '}
              <strong
                className={
                  confirmSingle.nextStatus === 'COMPLETED' ? 'text-emerald-700' : 'text-amber-600'
                }
              >
                {confirmSingle.nextStatus}
              </strong>
              ? This change will be permanently logged in BAMELCO History.
            </p>
            <div className="space-y-1">
              <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500">
                Note (Optional)
              </label>
              <input
                type="text"
                value={singleNote}
                onChange={(e) => setSingleNote(e.target.value)}
                disabled={updatingSingle}
                placeholder="e.g. Form submitted to Link Branch"
                className="w-full px-3 py-2 border border-slate-300 text-xs font-medium text-slate-900 focus:outline-none focus:border-emerald-600"
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmSingle(null)}
                disabled={updatingSingle}
                className="px-4 py-2 border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmSingleUpdate}
                disabled={updatingSingle}
                className={cn(
                  'inline-flex items-center gap-1.5 px-4 py-2 text-white text-xs font-black disabled:opacity-50',
                  confirmSingle.nextStatus === 'COMPLETED'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-amber-600 hover:bg-amber-700'
                )}
              >
                {updatingSingle && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Confirm</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== BULK UPDATE CONFIRMATION DIALOG ==================== */}
      {confirmBulkOpen && previewResult && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
          <div
            onClick={() => setConfirmBulkOpen(false)}
            className="absolute inset-0 bg-slate-900/50"
          />
          <div className="relative w-full max-w-md bg-white p-6 shadow-2xl space-y-4">
            <h3 className="text-lg font-black text-slate-900">Confirm Bulk BAMELCO Update</h3>
            <div className="text-xs text-slate-600 space-y-1.5 leading-relaxed">
              <p>
                You are about to mark{' '}
                <strong className="text-emerald-700">{previewResult.candidates.length}</strong>{' '}
                PENDING account(s) as <strong className="text-emerald-700">COMPLETED</strong>.
              </p>
              <p className="font-semibold text-slate-700">
                Date Range: {previewResult.fromDate} to {previewResult.toDate}
                <br />
                Category: {previewResult.category} · Product: {previewResult.productName}
              </p>
              <p>
                The system will re-verify live status before updating and skip any account already
                marked COMPLETED. Each update writes to BAMELCO History atomically.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmBulkOpen(false)}
                className="px-4 py-2 border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmBulkUpdate}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Execute Bulk Update</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
