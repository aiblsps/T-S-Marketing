import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { reportFirestoreError, OperationType } from './firebase';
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
  Loader2,
  AlertCircle,
  FileSpreadsheet,
  FileText,
  Printer,
  Download,
  CheckSquare,
  Square,
  ClipboardList,
  History,
  Settings2,
  X,
  Check,
  RotateCcw,
} from 'lucide-react';
import { cn, getLocalDateString } from './lib/utils';
import { SearchableSelect, SearchableSelectOption } from './components/SearchableSelect';
import {
  type BamelcoStatus,
  formatBamelcoTimestamp,
  getProductShortName,
  updateBamelcoStatusAtomic,
} from './lib/bamelco';
import {
  FIXED_BANK_NAME_BN,
  FIXED_OUTLET_NAME_BN,
  REPORT_01_DEFAULT_LINK_BRANCH,
  REPORT_01_OUTLET_LINE,
  OLD_REPORT_01_DEFAULT_INSTRUCTION,
  REPORT_01_DEFAULT_INSTRUCTION,
  REPORT_01_SIGNATURES,
  REPORT_02_MANAGER_LINE,
  REPORT_02_SUBJECT_LINE,
  REPORT_02_TYPE_HEADER,
  REPORT_02_FOOTER_LINE,
  REPORT_02_SIGNATURES,
  SUMMARY_ROW_KEYS,
  type SummaryRowKey,
  type ReportAccountItem,
  type SummaryReportRow,
  type SummaryReportTotals,
  type BamelcoReportBatchRecord,
  mapDocToReportAccount,
  deduplicateByAccountNo,
  sortAccountsForBamelcoReport,
  getDepositProductRank,
  extractProductDuration,
  getDetailedAccountTypeLabel,
  computeSummaryReportRows,
  formatBengaliDate,
  getLatestOpeningDateIso,
  formatIsoToBengaliSlashDate,
  getReport01DatesBn,
  toBanglaDigits,
  createBamelcoReportBatch,
  fetchRecentReportBatches,
  exportReportPagesToPdf,
  exportMixedOrientationPagesToPdf,
  saveBamelcoReportSettings,
} from './lib/bamelcoReport';

type PageTab = 'select' | 'reports' | 'history';
type ReportViewMode = 'both' | 'summary' | 'detailed';

// Row capacities for A4 Portrait (0.35in top/bottom, 0.4in left/right margins; ~720×1060px content area)
const DETAILED_SINGLE_PAGE_MAX = 24; // Page 1 with top header + centered footer + signing space + 4 signatures
const DETAILED_FIRST_PAGE_MAX = 32;  // Page 1 with top header only
const DETAILED_MIDDLE_PAGE_MAX = 38; // Continuation page (table header + rows only)
const DETAILED_LAST_PAGE_MAX = 30;   // Final continuation page (table header + rows + footer + 4 signatures)

const BENGALI_FONT_STYLE: React.CSSProperties = {
  fontFamily: "'SolaimanLipi', sans-serif",
  textRendering: 'geometricPrecision',
};

const DEFAULT_UNSIGNED_MAP: Record<SummaryRowKey, string> = {
  current: '0',
  snd: '0',
  savings_student: '0',
  savings_misc: '0',
  itd: '0',
  mtdr: '0',
};

function parseNonNegInt(raw: string): number {
  const bnToEn = (raw || '').replace(/[০-৯]/g, (d) =>
    String('০১২৩৪৫৬৭৮৯'.indexOf(d))
  );
  const digits = bnToEn.replace(/[^\d]/g, '');
  if (!digits) return 0;
  const n = parseInt(digits, 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function sanitizeUnsignedInput(raw: string): string {
  const bnToEn = (raw || '').replace(/[০-৯]/g, (d) =>
    String('০১২৩৪৫৬৭৮৯'.indexOf(d))
  );
  const digits = bnToEn.replace(/[^\d]/g, '');
  if (!digits) return '0';
  return String(parseInt(digits, 10));
}

function paginateDetailedAccounts<T>(items: T[]): T[][] {
  if (items.length === 0) return [[]];
  if (items.length <= DETAILED_SINGLE_PAGE_MAX) {
    return [items];
  }

  const pages: T[][] = [];
  let cursor = 0;

  // Page 1 (includes top header block, NO footer/signatures)
  const firstTake = Math.min(DETAILED_FIRST_PAGE_MAX, items.length - 1);
  pages.push(items.slice(cursor, cursor + firstTake));
  cursor += firstTake;

  // Middle & Last pages (NO top header block; repeated thead on every page)
  while (cursor < items.length) {
    const remaining = items.length - cursor;
    if (remaining <= DETAILED_LAST_PAGE_MAX) {
      pages.push(items.slice(cursor));
      break;
    }
    const take =
      remaining <= DETAILED_MIDDLE_PAGE_MAX
        ? DETAILED_LAST_PAGE_MAX
        : DETAILED_MIDDLE_PAGE_MAX;
    pages.push(items.slice(cursor, cursor + take));
    cursor += take;
  }

  return pages;
}

export const GenerateBamelcoReport: React.FC = () => {
  const { user, role, appSettings } = useAuth();
  const canManageReport = role === 'admin' || role === 'super_admin';
  const currentUserLabel = user?.displayName || user?.email || 'Unknown';

  const [activeTab, setActiveTab] = useState<PageTab>('select');
  const [reportViewMode, setReportViewMode] = useState<ReportViewMode>('both');

  // Master data from outlet_accounts (0ms instant hydration)
  const initialActiveAccounts = useMemo(() => {
    const syncEntries = getOutletAccountsDocsSync();
    if (!syncEntries) return [];
    const mapped = syncEntries.map(mapDocToReportAccount).filter((a) => !a.archived);
    return deduplicateByAccountNo<ReportAccountItem>(mapped);
  }, []);
  const [allActiveAccounts, setAllActiveAccounts] = useState<ReportAccountItem[]>(initialActiveAccounts);
  const [loading, setLoading] = useState(() => !getOutletAccountsDocsSync());
  const [loadError, setLoadError] = useState<string | null>(null);
  const didAutoSelectRef = useRef(initialActiveAccounts.length > 0);

  // Selection state (keyed by accountNo; ALL pending selected by default)
  const [selectedAccountNos, setSelectedAccountNos] = useState<Set<string>>(
    () =>
      new Set(
        initialActiveAccounts
          .filter((a) => a.bamelcoStatus === 'PENDING')
          .map((a) => a.accountNo)
      )
  );
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('Deposit');
  const [productFilter, setProductFilter] = useState<string>('ALL');

  // Editable report metadata (reads app_settings/config, never invents fake text)
  const [showSettings, setShowSettings] = useState(false);
  const [linkBranch, setLinkBranch] = useState('');
  const [instructionText, setInstructionText] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    if (appSettings?.linkBranch !== undefined) {
      setLinkBranch(appSettings.linkBranch || '');
    }
    if (appSettings?.bamelcoReportInstruction !== undefined) {
      setInstructionText(appSettings.bamelcoReportInstruction || '');
    }
  }, [appSettings?.linkBranch, appSettings?.bamelcoReportInstruction]);

  // Confirmation modal & batch creation
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [generating, setGenerating] = useState(false);

  // Active generated report batch (persists the latest generated batch until a new report is generated)
  const [activeBatch, setActiveBatch] = useState<BamelcoReportBatchRecord | null>(null);
  const [generatedDateBn, setGeneratedDateBn] = useState<string>(() => formatBengaliDate(new Date()));
  const hydratedBatchIdRef = useRef<string | null>(null);

  // Editable Report 01 unsigned form counts (default '0' on every row; subtract from signed columns)
  const [bamelcoUnsignedMap, setBamelcoUnsignedMap] = useState<Record<SummaryRowKey, string>>(
    () => ({ ...DEFAULT_UNSIGNED_MAP })
  );
  const [managerUnsignedMap, setManagerUnsignedMap] = useState<Record<SummaryRowKey, string>>(
    () => ({ ...DEFAULT_UNSIGNED_MAP })
  );

  const report01LinkBranch = linkBranch.trim() || REPORT_01_DEFAULT_LINK_BRANCH;
  const trimmedInstruction = instructionText.trim();
  const report01Instruction =
    !trimmedInstruction || trimmedInstruction === OLD_REPORT_01_DEFAULT_INSTRUCTION
      ? REPORT_01_DEFAULT_INSTRUCTION
      : trimmedInstruction;

  // Export progress & on-demand off-screen PDF container mount
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [pdfMountMode, setPdfMountMode] = useState<'both' | 'summary' | 'detailed' | null>(null);
  const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);
  const downloadMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!downloadMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (downloadMenuRef.current && !downloadMenuRef.current.contains(e.target as Node)) {
        setDownloadMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [downloadMenuOpen]);

  // Report History + selected batch + inline status toggle
  const [batches, setBatches] = useState<BamelcoReportBatchRecord[]>([]);
  const [loadingBatches, setLoadingBatches] = useState(false);
  const [selectedHistoryBatchId, setSelectedHistoryBatchId] = useState<string | null>(null);
  const [togglingAccountId, setTogglingAccountId] = useState<string | null>(null);

  // Off-screen clean A4 containers for crisp Bangla PDF capture (mounted only during export)
  const summaryPdfRef = useRef<HTMLDivElement | null>(null);
  const detailedPdfPageRefs = useRef<(HTMLDivElement | null)[]>([]);

  const mountPdfDomAndWait = useCallback(async (mode: 'both' | 'summary' | 'detailed') => {
    if (mode === 'both' || mode === 'detailed') {
      detailedPdfPageRefs.current = [];
    }
    setPdfMountMode(mode);
    // Allow React to commit the off-screen nodes and the browser to lay them out
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
    if (typeof document !== 'undefined' && (document as any).fonts?.ready) {
      try {
        await (document as any).fonts.ready;
      } catch {
        // Proceed even if fonts API throws
      }
    }
  }, []);

  const loadAccounts = useCallback(async (forceRefresh = false) => {
    const hasSync = !forceRefresh && Boolean(getOutletAccountsDocsSync());
    if (!hasSync) setLoading(true);
    setLoadError(null);
    try {
      const entries = await getOutletAccountsDocs(forceRefresh);
      const mapped = entries.map(mapDocToReportAccount).filter((a) => !a.archived);
      const deduped = deduplicateByAccountNo<ReportAccountItem>(mapped);
      setAllActiveAccounts(deduped);

      if (forceRefresh || !didAutoSelectRef.current) {
        didAutoSelectRef.current = true;
        const pendingNos = deduped
          .filter((a) => a.bamelcoStatus === 'PENDING')
          .map((a) => a.accountNo);
        setSelectedAccountNos(new Set(pendingNos));
      }
    } catch (err: any) {
      const msg = reportFirestoreError(err, OperationType.GET, 'outlet_accounts');
      setLoadError(msg || err?.message || 'Failed to load account list.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadBatches = useCallback(async (forceRefresh = false) => {
    setLoadingBatches(true);
    try {
      const list = await fetchRecentReportBatches(forceRefresh);
      setBatches(list);
    } catch (err: any) {
      console.warn('Could not load BAMELCO report batches:', err);
    } finally {
      setLoadingBatches(false);
    }
  }, []);

  useEffect(() => {
    const maxTimer = window.setTimeout(() => setLoading(false), 900);
    const unsub = subscribeOutletAccounts((entries) => {
      const mapped = entries.map(mapDocToReportAccount).filter((a) => !a.archived);
      const deduped = deduplicateByAccountNo<ReportAccountItem>(mapped);
      setAllActiveAccounts(deduped);
      setLoading(false);
      if (!didAutoSelectRef.current) {
        didAutoSelectRef.current = true;
        setSelectedAccountNos(
          new Set(
            deduped
              .filter((a) => a.bamelcoStatus === 'PENDING')
              .map((a) => a.accountNo)
          )
        );
      }
    });
    if (!getOutletAccountsDocsSync()) {
      loadAccounts(false);
    }
    loadBatches();
    return () => {
      window.clearTimeout(maxTimer);
      unsub();
    };
  }, [loadAccounts, loadBatches]);

  // All accounts indexed by accountNo for instant live lookup in History
  const accountsByNo = useMemo(() => {
    const map = new Map<string, ReportAccountItem>();
    for (const acc of allActiveAccounts) {
      map.set(acc.accountNo, acc);
    }
    return map;
  }, [allActiveAccounts]);

  // All PENDING accounts strictly sorted: Deposit (PDF order) → ITD (duration asc) → MTDR (Days→Months→Years asc) → SL asc
  const sortedPendingAccounts = useMemo(() => {
    const pending = allActiveAccounts.filter((a) => a.bamelcoStatus === 'PENDING');
    return sortAccountsForBamelcoReport(pending);
  }, [allActiveAccounts]);

  const categoryOptions = useMemo<SearchableSelectOption[]>(
    () => [
      { value: 'Deposit', label: 'Deposit' },
      { value: 'DPS', label: 'DPS' },
      { value: 'MTDR', label: 'MTDR' },
    ],
    []
  );

  const depositProductOptions = useMemo<SearchableSelectOption[]>(() => {
    const shortMap = new Map<string, { shortName: string; rank: number }>();
    for (const acc of sortedPendingAccounts) {
      if (acc.category !== 'Deposit') continue;
      const shortName = getProductShortName(acc.category, acc.productName);
      if (!shortName || shortName === '—') continue;
      const rank = getDepositProductRank(acc.productName);
      const existing = shortMap.get(shortName);
      if (!existing || rank < existing.rank) {
        shortMap.set(shortName, { shortName, rank });
      }
    }
    const sorted = Array.from(shortMap.values()).sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.shortName.localeCompare(b.shortName);
    });
    return [
      { value: 'ALL', label: 'All Products' },
      ...sorted.map((p) => ({ value: p.shortName, label: p.shortName })),
    ];
  }, [sortedPendingAccounts]);

  const handleCategoryFilterChange = (val: string) => {
    setCategoryFilter(val);
    setProductFilter('ALL');
  };

  // Category, optional Deposit short-name product & search filter strictly narrow visible rows without modifying hidden selections
  const visiblePendingAccounts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return sortedPendingAccounts.filter((a) => {
      if (a.category !== categoryFilter) return false;
      if (categoryFilter === 'Deposit' && productFilter !== 'ALL') {
        const shortName = getProductShortName(a.category, a.productName);
        if (shortName !== productFilter) return false;
      }
      if (!q) return true;
      const shortName = getProductShortName(a.category, a.productName).toLowerCase();
      return (
        a.accountNo.toLowerCase().includes(q) ||
        a.accountName.toLowerCase().includes(q) ||
        a.productName.toLowerCase().includes(q) ||
        shortName.includes(q) ||
        a.category.toLowerCase().includes(q) ||
        a.mobileNo.toLowerCase().includes(q) ||
        String(a.slNo).includes(q)
      );
    });
  }, [sortedPendingAccounts, categoryFilter, productFilter, searchTerm]);

  const totalPendingCount = sortedPendingAccounts.length;
  const selectedPendingAccounts = useMemo(
    () => sortedPendingAccounts.filter((a) => selectedAccountNos.has(a.accountNo)),
    [sortedPendingAccounts, selectedAccountNos]
  );
  const selectedCount = selectedPendingAccounts.length;
  const retainedCount = Math.max(0, totalPendingCount - selectedCount);

  // Only keep batches that still have at least 1 live (non-archived, non-deleted) account
  const visibleBatches = useMemo(() => {
    if (allActiveAccounts.length === 0) return [];
    return batches.filter((b) =>
      b.selected_account_nos.some((no) => accountsByNo.has(no))
    );
  }, [batches, allActiveAccounts.length, accountsByNo]);

  // Displayed report stays on the latest generated batch until a new report is generated.
  // If its accounts (or all accounts) were deleted, nothing is shown.
  const displayedBatch = useMemo(() => {
    if (allActiveAccounts.length === 0) return null;
    if (activeBatch) {
      const hasLiveAccount = activeBatch.selected_account_nos.some((no) =>
        accountsByNo.has(no)
      );
      if (hasLiveAccount) return activeBatch;
      return null;
    }
    return visibleBatches[0] || null;
  }, [allActiveAccounts.length, activeBatch, accountsByNo, visibleBatches]);

  const report01Dates = useMemo(
    () => getReport01DatesBn(displayedBatch?.report_date),
    [displayedBatch?.report_date]
  );

  // Sync saved unsigned counts and metadata whenever the displayed batch changes
  useEffect(() => {
    const nextId = displayedBatch?.id || null;
    if (hydratedBatchIdRef.current === nextId) return;
    hydratedBatchIdRef.current = nextId;

    if (!displayedBatch) {
      setBamelcoUnsignedMap({ ...DEFAULT_UNSIGNED_MAP });
      setManagerUnsignedMap({ ...DEFAULT_UNSIGNED_MAP });
      setGeneratedDateBn(formatBengaliDate(new Date()));
      return;
    }

    const nextBamelco: Record<SummaryRowKey, string> = { ...DEFAULT_UNSIGNED_MAP };
    const nextManager: Record<SummaryRowKey, string> = { ...DEFAULT_UNSIGNED_MAP };
    if (displayedBatch.summary_rows && displayedBatch.summary_rows.length > 0) {
      for (const row of displayedBatch.summary_rows) {
        if (SUMMARY_ROW_KEYS.includes(row.key)) {
          nextBamelco[row.key] = String(row.bamelcoUnsigned ?? 0);
          nextManager[row.key] = String(row.managerUnsigned ?? 0);
        }
      }
    }
    setBamelcoUnsignedMap(nextBamelco);
    setManagerUnsignedMap(nextManager);
    setGeneratedDateBn(displayedBatch.report_date_bn || formatBengaliDate(new Date()));
    if (displayedBatch.link_branch) setLinkBranch(displayedBatch.link_branch);
    if (
      displayedBatch.instruction_text &&
      displayedBatch.instruction_text.trim() !== OLD_REPORT_01_DEFAULT_INSTRUCTION
    ) {
      setInstructionText(displayedBatch.instruction_text);
    }
  }, [displayedBatch]);

  // Report 02 rows = strictly live existing accounts belonging to displayedBatch
  const reportSelectedAccounts = useMemo(() => {
    if (!displayedBatch || allActiveAccounts.length === 0) return [];
    const items: ReportAccountItem[] = [];
    for (const no of displayedBatch.selected_account_nos) {
      const live = accountsByNo.get(no);
      if (live) items.push(live);
    }
    return sortAccountsForBamelcoReport(items);
  }, [displayedBatch, allActiveAccounts.length, accountsByNo]);

  const hasReportData = Boolean(displayedBatch) && reportSelectedAccounts.length > 0;

  const reportSelectedNoSet = useMemo(
    () => new Set(reportSelectedAccounts.map((a) => a.accountNo)),
    [reportSelectedAccounts]
  );

  // Cutoff date = latest opening date among live accounts in the displayed report
  const activeCutoffDateIso = useMemo(
    () => getLatestOpeningDateIso(reportSelectedAccounts),
    [reportSelectedAccounts]
  );
  const cutoffDateSlashBn = useMemo(
    () => formatIsoToBengaliSlashDate(activeCutoffDateIso),
    [activeCutoffDateIso]
  );

  const needsLiveSummary =
    hasReportData &&
    (activeTab === 'reports' || pdfMountMode === 'both' || pdfMountMode === 'summary');

  // Always compute Report 01 strictly from LIVE active accounts (deleted accounts NEVER show up)
  const liveSummaryData = useMemo(
    () =>
      needsLiveSummary
        ? computeSummaryReportRows(allActiveAccounts, reportSelectedNoSet, activeCutoffDateIso, true)
        : {
            rows: [] as SummaryReportRow[],
            totals: {
              totalOpened: 0,
              sentToBranch: 0,
              completedPreviously: 0,
              selectedInBatch: 0,
              retainedInOutlet: 0,
              bamelcoSigned: 0,
              bamelcoUnsigned: 0,
              managerSigned: 0,
              managerUnsigned: 0,
            },
          },
    [needsLiveSummary, allActiveAccounts, reportSelectedNoSet, activeCutoffDateIso]
  );

  // Merge editable unsigned counts and compute exact signed values live
  const summaryData = useMemo(() => {
    const rows: SummaryReportRow[] = liveSummaryData.rows.map((r) => {
      const baseSigned = Math.max(0, r.totalOpened - r.retainedInOutlet);
      const bUnsigned = parseNonNegInt(bamelcoUnsignedMap[r.key] ?? '0');
      const mUnsigned = parseNonNegInt(managerUnsignedMap[r.key] ?? '0');
      return {
        ...r,
        bamelcoUnsigned: bUnsigned,
        bamelcoSigned: Math.max(0, baseSigned - bUnsigned),
        managerUnsigned: mUnsigned,
        managerSigned: Math.max(0, baseSigned - mUnsigned),
      };
    });

    const totals = rows.reduce(
      (acc, r) => ({
        totalOpened: acc.totalOpened + r.totalOpened,
        sentToBranch: acc.sentToBranch + r.sentToBranch,
        retainedInOutlet: acc.retainedInOutlet + r.retainedInOutlet,
        bamelcoSigned: acc.bamelcoSigned + (r.bamelcoSigned ?? 0),
        bamelcoUnsigned: acc.bamelcoUnsigned + (r.bamelcoUnsigned ?? 0),
        managerSigned: acc.managerSigned + (r.managerSigned ?? 0),
        managerUnsigned: acc.managerUnsigned + (r.managerUnsigned ?? 0),
      }),
      {
        totalOpened: 0,
        sentToBranch: 0,
        retainedInOutlet: 0,
        bamelcoSigned: 0,
        bamelcoUnsigned: 0,
        managerSigned: 0,
        managerUnsigned: 0,
      }
    );

    return { rows, totals };
  }, [liveSummaryData.rows, bamelcoUnsignedMap, managerUnsignedMap]);

  const needsDetailedPages =
    hasReportData &&
    (activeTab === 'reports' || pdfMountMode === 'both' || pdfMountMode === 'detailed');

  const detailedPages = useMemo(
    () => (needsDetailedPages ? paginateDetailedAccounts(reportSelectedAccounts) : []),
    [needsDetailedPages, reportSelectedAccounts]
  );

  // Active batch shown in History tab (only batches with live existing accounts)
  const activeHistoryBatch = useMemo(() => {
    if (visibleBatches.length === 0) return null;
    if (selectedHistoryBatchId) {
      const found = visibleBatches.find((b) => b.id === selectedHistoryBatchId);
      if (found) return found;
    }
    return visibleBatches[0];
  }, [visibleBatches, selectedHistoryBatchId]);

  const activeHistoryAccounts = useMemo(() => {
    if (!activeHistoryBatch) return [];
    const items: ReportAccountItem[] = [];
    for (const no of activeHistoryBatch.selected_account_nos) {
      const live = accountsByNo.get(no);
      if (live) items.push(live);
    }
    return sortAccountsForBamelcoReport(items);
  }, [activeHistoryBatch, accountsByNo]);

  const toggleAccountSelection = (accountNo: string) => {
    setSelectedAccountNos((prev) => {
      const next = new Set(prev);
      if (next.has(accountNo)) {
        next.delete(accountNo);
      } else {
        next.add(accountNo);
      }
      return next;
    });
  };

  const allVisibleSelected =
    visiblePendingAccounts.length > 0 &&
    visiblePendingAccounts.every((a) => selectedAccountNos.has(a.accountNo));

  const toggleSelectAllVisible = () => {
    setSelectedAccountNos((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        visiblePendingAccounts.forEach((a) => next.delete(a.accountNo));
      } else {
        visiblePendingAccounts.forEach((a) => next.add(a.accountNo));
      }
      return next;
    });
  };

  const handleSaveSettings = async () => {
    if (!canManageReport) {
      toast.error('শুধু Admin বা Super Admin সেটিংস সংরক্ষণ করতে পারবেন।');
      return;
    }
    setSavingSettings(true);
    try {
      await saveBamelcoReportSettings({
        linkBranch,
        bamelcoReportInstruction: instructionText,
      });
      toast.success('Report settings saved.');
      setShowSettings(false);
    } catch (err: any) {
      const msg = reportFirestoreError(err, OperationType.WRITE, 'app_settings/config');
      toast.error(msg || err?.message || 'Failed to save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleOpenConfirm = () => {
    if (selectedCount === 0) {
      toast.error('Please select at least one pending account.');
      return;
    }
    setConfirmOpen(true);
  };

  const handleConfirmGenerate = async () => {
    if (selectedCount === 0) return;
    setGenerating(true);
    try {
      // Snapshot BEFORE flipping selected accounts to COMPLETED so Report 01 counts remain exact
      const snapshotSelected = sortAccountsForBamelcoReport(
        deduplicateByAccountNo<ReportAccountItem>(selectedPendingAccounts)
      );
      const snapshotCutoffIso = getLatestOpeningDateIso(snapshotSelected);
      const snapshotCutoffBn = formatIsoToBengaliSlashDate(snapshotCutoffIso);
      const rawSummary = computeSummaryReportRows(
        allActiveAccounts,
        new Set(snapshotSelected.map((a) => a.accountNo)),
        snapshotCutoffIso
      );
      const snapshotRows: SummaryReportRow[] = rawSummary.rows.map((r) => {
        const baseSigned = Math.max(0, r.totalOpened - r.retainedInOutlet);
        const bUnsigned = parseNonNegInt(bamelcoUnsignedMap[r.key] ?? '0');
        const mUnsigned = parseNonNegInt(managerUnsignedMap[r.key] ?? '0');
        return {
          ...r,
          bamelcoUnsigned: bUnsigned,
          bamelcoSigned: Math.max(0, baseSigned - bUnsigned),
          managerUnsigned: mUnsigned,
          managerSigned: Math.max(0, baseSigned - mUnsigned),
        };
      });
      const snapshotTotals: SummaryReportTotals = snapshotRows.reduce(
        (acc, r) => ({
          totalOpened: acc.totalOpened + r.totalOpened,
          sentToBranch: acc.sentToBranch + r.sentToBranch,
          retainedInOutlet: acc.retainedInOutlet + r.retainedInOutlet,
          bamelcoSigned: (acc.bamelcoSigned ?? 0) + (r.bamelcoSigned ?? 0),
          bamelcoUnsigned: (acc.bamelcoUnsigned ?? 0) + (r.bamelcoUnsigned ?? 0),
          managerSigned: (acc.managerSigned ?? 0) + (r.managerSigned ?? 0),
          managerUnsigned: (acc.managerUnsigned ?? 0) + (r.managerUnsigned ?? 0),
        }),
        {
          totalOpened: 0,
          sentToBranch: 0,
          retainedInOutlet: 0,
          bamelcoSigned: 0,
          bamelcoUnsigned: 0,
          managerSigned: 0,
          managerUnsigned: 0,
        }
      );

      const now = new Date();
      let nextBatch: BamelcoReportBatchRecord;

      if (canManageReport) {
        const savedBatch = await createBamelcoReportBatch({
          selectedAccounts: snapshotSelected,
          totalPending: totalPendingCount,
          totalRetained: retainedCount,
          cutoffDateIso: snapshotCutoffIso,
          cutoffDateBn: snapshotCutoffBn,
          linkBranch: report01LinkBranch,
          instructionText: report01Instruction,
          summaryRows: snapshotRows,
          summaryTotals: snapshotTotals,
          createdBy: currentUserLabel,
        });
        nextBatch = savedBatch;

        // Update local state immediately: selected → COMPLETED, unselected remain PENDING
        const completedNos = new Set(snapshotSelected.map((a) => a.accountNo));
        setAllActiveAccounts((prev) =>
          prev.map((a) =>
            completedNos.has(a.accountNo) ? { ...a, bamelcoStatus: 'COMPLETED' } : a
          )
        );
        setSelectedAccountNos((prev) => {
          const next = new Set(prev);
          completedNos.forEach((no) => next.delete(no));
          return next;
        });
        setBatches((prev) => [savedBatch, ...prev]);
        setSelectedHistoryBatchId(savedBatch.id);
      } else {
        nextBatch = {
          id: `PREVIEW-${Date.now()}`,
          report_date: getLocalDateString(now),
          report_date_bn: formatBengaliDate(now),
          cutoff_date_iso: snapshotCutoffIso,
          cutoff_date_bn: snapshotCutoffBn,
          outlet_name: FIXED_OUTLET_NAME_BN,
          link_branch: report01LinkBranch,
          instruction_text: report01Instruction,
          total_pending: totalPendingCount,
          total_selected: snapshotSelected.length,
          total_retained: retainedCount,
          selected_account_nos: snapshotSelected.map((a) => a.accountNo),
          selected_account_ids: snapshotSelected.map((a) => a.id),
          summary_rows: snapshotRows,
          summary_totals: snapshotTotals,
          created_by: currentUserLabel,
          created_at: now,
        };
      }

      hydratedBatchIdRef.current = nextBatch.id;
      setBamelcoUnsignedMap({ ...DEFAULT_UNSIGNED_MAP });
      setManagerUnsignedMap({ ...DEFAULT_UNSIGNED_MAP });
      setActiveBatch(nextBatch);
      setGeneratedDateBn(nextBatch.report_date_bn || formatBengaliDate(now));
      setConfirmOpen(false);
      setActiveTab('reports');
      setReportViewMode('both');
      toast.success(
        canManageReport
          ? `${snapshotSelected.length} accounts marked COMPLETED and both A4 reports generated.`
          : 'Both A4 reports are ready.'
      );
    } catch (err: any) {
      console.error('Generate BAMELCO Report error:', err);
      toast.error(err?.message || 'Failed to generate report.');
    } finally {
      setGenerating(false);
    }
  };

  // Toggle status of an account right from History tab (PENDING ↔ COMPLETED)
  const handleToggleHistoryAccountStatus = async (acc: ReportAccountItem) => {
    if (!canManageReport) {
      toast.error('Only Admin or Super Admin can change status.');
      return;
    }
    const nextStatus: BamelcoStatus = acc.bamelcoStatus === 'COMPLETED' ? 'PENDING' : 'COMPLETED';
    setTogglingAccountId(acc.id);
    try {
      await updateBamelcoStatusAtomic({
        accountId: acc.id,
        accountNo: acc.accountNo,
        accountName: acc.accountName,
        productName: acc.productName,
        category: acc.category,
        newStatus: nextStatus,
        updatedBy: currentUserLabel,
        note: `Updated from BAMELCO Report History (${activeHistoryBatch?.id || ''})`,
        updateMethod: 'Individual',
      });

      patchOutletAccountsInCache([acc.id], { bamelcoStatus: nextStatus });
      setAllActiveAccounts((prev) =>
        prev.map((item) =>
          item.id === acc.id ? { ...item, bamelcoStatus: nextStatus } : item
        )
      );

      if (nextStatus === 'PENDING') {
        setSelectedAccountNos((prev) => {
          const next = new Set(prev);
          next.add(acc.accountNo);
          return next;
        });
      } else {
        setSelectedAccountNos((prev) => {
          const next = new Set(prev);
          next.delete(acc.accountNo);
          return next;
        });
      }

      toast.success(`${acc.accountNo} is now ${nextStatus}.`);
    } catch (err: any) {
      console.error('History status toggle error:', err);
      toast.error(err?.message || 'Failed to update status.');
    } finally {
      setTogglingAccountId(null);
    }
  };

  const handleOpenBatchInPreview = (batch: BamelcoReportBatchRecord) => {
    setActiveBatch(batch);
    hydratedBatchIdRef.current = null;
    setActiveTab('reports');
    setReportViewMode('both');
  };

  const handleDownloadBothPdf = async () => {
    setExportingKey('both-pdf');
    try {
      await mountPdfDomAndWait('both');
      const pages: { element: HTMLElement; orientation: 'portrait' | 'landscape' }[] = [];
      const detailEls = detailedPdfPageRefs.current.filter(
        (el): el is HTMLDivElement => el !== null
      );
      for (const el of detailEls) {
        pages.push({ element: el, orientation: 'portrait' });
      }
      if (summaryPdfRef.current) {
        pages.push({ element: summaryPdfRef.current, orientation: 'landscape' });
      }
      if (pages.length === 0) return;

      await exportMixedOrientationPagesToPdf({
        pages,
        fileName: `BAMELCO-Reports-A4-${getLocalDateString()}.pdf`,
      });
      toast.success('Both A4 reports downloaded as PDF.');
    } catch (err: any) {
      console.error('Combined PDF error:', err);
      toast.error('Failed to export PDF.');
    } finally {
      setPdfMountMode(null);
      setExportingKey(null);
    }
  };

  const handlePrintReport = () => {
    setDownloadMenuOpen(false);
    window.focus();
    window.print();
  };

  const handleDownloadSummaryPdf = async () => {
    setExportingKey('summary-pdf');
    try {
      await mountPdfDomAndWait('summary');
      if (!summaryPdfRef.current) return;
      await exportReportPagesToPdf({
        pageElements: [summaryPdfRef.current],
        orientation: 'landscape',
        fileName: `BAMELCO-Report-02-Summary-${getLocalDateString()}.pdf`,
      });
      toast.success('Report 02 PDF downloaded.');
    } catch (err: any) {
      console.error('Summary PDF error:', err);
      toast.error('Failed to export PDF.');
    } finally {
      setPdfMountMode(null);
      setExportingKey(null);
    }
  };

  const handleDownloadDetailedPdf = async () => {
    setExportingKey('detailed-pdf');
    try {
      await mountPdfDomAndWait('detailed');
      const pages = detailedPdfPageRefs.current.filter(
        (el): el is HTMLDivElement => el !== null
      );
      if (pages.length === 0) return;
      await exportReportPagesToPdf({
        pageElements: pages,
        orientation: 'portrait',
        fileName: `BAMELCO-Report-01-List-${getLocalDateString()}.pdf`,
      });
      toast.success('Report 01 PDF downloaded.');
    } catch (err: any) {
      console.error('Detailed PDF error:', err);
      toast.error('Failed to export PDF.');
    } finally {
      setPdfMountMode(null);
      setExportingKey(null);
    }
  };

  return (
    <div className="space-y-5 pb-20 print:space-y-0 print:pb-0">
      {/* Top Tab Bar — clean separation prevents ANY mobile overlap */}
      <div className="flex items-center border-b border-slate-200 gap-2 no-print">
        <div className="flex-1 min-w-0 flex items-center overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('select')}
            className={cn(
              'flex items-center gap-1.5 px-2.5 sm:px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap shrink-0 transition-colors',
              activeTab === 'select'
                ? 'border-emerald-600 text-emerald-700'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            )}
          >
            <CheckSquare className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline">Pending Selection</span>
            <span className="sm:hidden">Pending</span>
            <span className="text-[11px] opacity-75">({totalPendingCount})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('reports')}
            className={cn(
              'flex items-center gap-1.5 px-2.5 sm:px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap shrink-0 transition-colors',
              activeTab === 'reports'
                ? 'border-emerald-600 text-emerald-700'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            )}
          >
            <ClipboardList className="w-4 h-4 shrink-0" />
            <span>Reports</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={cn(
              'flex items-center gap-1.5 px-2.5 sm:px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap shrink-0 transition-colors',
              activeTab === 'history'
                ? 'border-emerald-600 text-emerald-700'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            )}
          >
            <History className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline">Report History</span>
            <span className="sm:hidden">History</span>
          </button>
        </div>

        <div className="shrink-0 flex items-center gap-1.5 pl-2 bg-slate-50/0">
          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            className="inline-flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 transition-colors"
            title="Report Settings (Link Branch & Note)"
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Settings</span>
          </button>
          <button
            type="button"
            onClick={() => {
              loadAccounts(true);
              loadBatches(true);
            }}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors"
            title="Refresh"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {/* Collapsible Report Settings */}
      {showSettings && (
        <div className="border-b border-slate-200 pb-4 space-y-3 no-print">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-800">Report Header Settings</h3>
            <button
              type="button"
              onClick={() => setShowSettings(false)}
              className="p-1 text-slate-400 hover:text-slate-600"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Link Branch
              </label>
              <input
                type="text"
                value={linkBranch}
                onChange={(e) => setLinkBranch(e.target.value)}
                placeholder="Enter link branch name"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-emerald-600"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Outlet Name
              </label>
              <input
                type="text"
                value={FIXED_OUTLET_NAME_BN}
                readOnly
                className="w-full px-3 py-2 text-sm border border-slate-200 bg-slate-50 text-slate-700 rounded-md"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Report 02 Note (Optional)
            </label>
            <textarea
              value={instructionText}
              onChange={(e) => setInstructionText(e.target.value)}
              rows={2}
              placeholder="Optional note for Report 02 header"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-emerald-600"
            />
          </div>
          {canManageReport && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleSaveSettings}
                disabled={savingSettings}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-emerald-600 rounded-md hover:bg-emerald-700 disabled:opacity-50"
              >
                {savingSettings ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                <span>Save Settings</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Loading / Error states */}
      {loading && (
        <div className="flex items-center justify-center py-16 text-slate-500 text-sm gap-2">
          <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
          <span>Loading pending accounts...</span>
        </div>
      )}

      {!loading && loadError && (
        <div className="flex items-start gap-2 p-3 border border-rose-200 bg-rose-50 text-rose-700 text-sm rounded-md">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{loadError}</span>
        </div>
      )}

      {/* TAB 1: PENDING ACCOUNT SELECTION */}
      {!loading && !loadError && activeTab === 'select' && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3 sm:gap-4 border-b border-slate-200 pb-4">
            <div>
              <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Total Pending
              </p>
              <p className="text-xl sm:text-2xl font-extrabold text-slate-900 mt-0.5">
                {totalPendingCount}
              </p>
            </div>
            <div>
              <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                Selected
              </p>
              <p className="text-xl sm:text-2xl font-extrabold text-emerald-700 mt-0.5">
                {selectedCount}
              </p>
            </div>
            <div>
              <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-amber-700">
                Unselected
              </p>
              <p className="text-xl sm:text-2xl font-extrabold text-amber-700 mt-0.5">
                {retainedCount}
              </p>
            </div>
          </div>

          {/* Search, Category, Deposit Product & quick select bar */}
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
            <div
              className={cn(
                'grid grid-cols-1 gap-3 flex-1 items-end',
                categoryFilter === 'Deposit'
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
                    placeholder="Account No, Name, Product or SL"
                    className="w-full py-3 pl-9 pr-8 text-sm font-bold text-slate-900 placeholder:text-slate-400 placeholder:font-medium bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15 transition-colors"
                  />
                  {searchTerm && (
                    <button
                      type="button"
                      onClick={() => setSearchTerm('')}
                      aria-label="Clear search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              <SearchableSelect
                label="Category"
                value={categoryFilter}
                onChange={handleCategoryFilterChange}
                options={categoryOptions}
                placeholder="Select Category"
                searchPlaceholder="Search category..."
              />

              {categoryFilter === 'Deposit' && (
                <SearchableSelect
                  label="Product"
                  value={productFilter}
                  onChange={setProductFilter}
                  options={depositProductOptions}
                  placeholder="All Products"
                  searchPlaceholder="Search product..."
                  emptyText="No pending Deposit products"
                />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs h-[46px] shrink-0">
              <button
                type="button"
                onClick={() =>
                  setSelectedAccountNos(new Set(sortedPendingAccounts.map((a) => a.accountNo)))
                }
                className="px-2.5 py-2 border border-slate-300 rounded-md font-medium text-slate-700 hover:bg-slate-50"
              >
                Select All ({totalPendingCount})
              </button>
              <button
                type="button"
                onClick={() => setSelectedAccountNos(new Set())}
                className="px-2.5 py-2 border border-slate-300 rounded-md font-medium text-slate-700 hover:bg-slate-50"
              >
                Unselect All
              </button>
            </div>
          </div>

          {/* Pending Accounts Selection Table */}
          {visiblePendingAccounts.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500 border-t border-slate-200">
              {totalPendingCount === 0
                ? 'No pending BAMELCO accounts found.'
                : 'No pending accounts match your search.'}
            </div>
          ) : (
            <div className="overflow-x-auto border-t border-b border-slate-300">
              <table className="w-max min-w-full border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-300 text-slate-700">
                    <th className="px-3 py-2.5 border-r border-slate-200 text-center w-10">
                      <button
                        type="button"
                        onClick={toggleSelectAllVisible}
                        className="inline-flex items-center justify-center text-slate-600 hover:text-emerald-700"
                        title={allVisibleSelected ? 'Unselect visible' : 'Select visible'}
                      >
                        {allVisibleSelected ? (
                          <CheckSquare className="w-4 h-4 text-emerald-600" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>
                    </th>
                    <th className="px-3 py-2.5 border-r border-slate-200 text-center font-bold whitespace-nowrap">
                      Serial No.
                    </th>
                    <th className="px-3 py-2.5 border-r border-slate-200 text-center font-bold whitespace-nowrap">
                      Account Number
                    </th>
                    <th className="px-3 py-2.5 border-r border-slate-200 text-center font-bold whitespace-nowrap">
                      Account Name
                    </th>
                    <th className="px-3 py-2.5 border-r border-slate-200 text-center font-bold whitespace-nowrap">
                      Category
                    </th>
                    <th className="px-3 py-2.5 border-r border-slate-200 text-center font-bold whitespace-nowrap">
                      Product Name
                    </th>
                    <th className="px-3 py-2.5 border-r border-slate-200 text-center font-bold whitespace-nowrap">
                      Product Duration
                    </th>
                    <th className="px-3 py-2.5 text-center font-bold whitespace-nowrap">
                      Account Opening Date
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visiblePendingAccounts.map((acc) => {
                    const checked = selectedAccountNos.has(acc.accountNo);
                    const duration = extractProductDuration(acc.category, acc.productName);
                    const catDisplay = acc.category === 'DPS' ? 'ITD' : acc.category;
                    return (
                      <tr
                        key={acc.accountNo}
                        onClick={() => toggleAccountSelection(acc.accountNo)}
                        className={cn(
                          'border-b border-slate-200 cursor-pointer transition-colors',
                          checked
                            ? 'hover:bg-emerald-50/40'
                            : 'bg-amber-50/40 text-slate-500 hover:bg-amber-50/70'
                        )}
                      >
                        <td
                          className="px-3 py-2 border-r border-slate-200 text-center"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (e.target === e.currentTarget) {
                              toggleAccountSelection(acc.accountNo);
                            }
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleAccountSelection(acc.accountNo)}
                            className="w-4 h-4 accent-emerald-600 cursor-pointer"
                          />
                        </td>
                        <td className="px-3 py-2 border-r border-slate-200 text-center font-semibold whitespace-nowrap">
                          {acc.slNo || '—'}
                        </td>
                        <td className="px-3 py-2 border-r border-slate-200 text-center font-mono whitespace-nowrap">
                          {acc.accountNo}
                        </td>
                        <td className="px-3 py-2 border-r border-slate-200 text-left font-medium text-slate-900 whitespace-nowrap">
                          {acc.accountName}
                        </td>
                        <td className="px-3 py-2 border-r border-slate-200 text-center font-medium whitespace-nowrap">
                          {catDisplay}
                        </td>
                        <td className="px-3 py-2 border-r border-slate-200 text-center whitespace-nowrap">
                          {getProductShortName(acc.category, acc.productName)}
                        </td>
                        <td className="px-3 py-2 border-r border-slate-200 text-center whitespace-nowrap">
                          {duration}
                        </td>
                        <td className="px-3 py-2 text-center whitespace-nowrap">
                          {acc.openDate || '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Bottom Generate Report Action Bar (clean, old text removed) */}
          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={handleOpenConfirm}
              disabled={selectedCount === 0}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-emerald-600 rounded-md hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>Generate Report ({selectedCount})</span>
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: GENERATED A4 REPORTS (BOTH REPORTS) */}
      {!loading && !loadError && activeTab === 'reports' && (
        <div className="space-y-4 print:space-y-0">
          <style media="print">{
            reportViewMode === 'summary'
              ? '@page { size: A4 landscape; margin: 0.5in; }'
              : '@page { size: A4 portrait; margin: 0.35in 0.4in; }'
          }</style>
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-3 no-print">
            {/* Minimal View Mode Switcher */}
            <div className="flex items-center gap-1.5 overflow-x-auto">
              <button
                type="button"
                onClick={() => setReportViewMode('both')}
                className={cn(
                  'px-3 py-1.5 text-xs font-semibold rounded-md border whitespace-nowrap transition-colors',
                  reportViewMode === 'both'
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-700'
                    : 'border-slate-300 text-slate-600 hover:bg-slate-50'
                )}
              >
                Both
              </button>
              <button
                type="button"
                onClick={() => setReportViewMode('detailed')}
                className={cn(
                  'px-3 py-1.5 text-xs font-semibold rounded-md border whitespace-nowrap transition-colors',
                  reportViewMode === 'detailed'
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-700'
                    : 'border-slate-300 text-slate-600 hover:bg-slate-50'
                )}
              >
                Report 01
              </button>
              <button
                type="button"
                onClick={() => setReportViewMode('summary')}
                className={cn(
                  'px-3 py-1.5 text-xs font-semibold rounded-md border whitespace-nowrap transition-colors',
                  reportViewMode === 'summary'
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-700'
                    : 'border-slate-300 text-slate-600 hover:bg-slate-50'
                )}
              >
                Report 02
              </button>
            </div>

            {/* Icon-only Download PDF & Print Controls */}
            <div className="flex items-center gap-2 shrink-0">
              <div className="relative" ref={downloadMenuRef}>
                <button
                  type="button"
                  onClick={() => setDownloadMenuOpen((v) => !v)}
                  disabled={exportingKey !== null || !hasReportData}
                  title="Download PDF"
                  aria-label="Download PDF"
                  className="inline-flex items-center justify-center w-9 h-9 text-white bg-emerald-600 rounded-md hover:bg-emerald-700 disabled:opacity-50 transition-colors"
                >
                  {exportingKey !== null ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                </button>

                {downloadMenuOpen && hasReportData && (
                  <div className="absolute right-0 mt-1.5 w-40 bg-white border border-slate-200 rounded-md shadow-lg py-1 z-50">
                    <button
                      type="button"
                      disabled={reportSelectedAccounts.length === 0}
                      onClick={() => {
                        setDownloadMenuOpen(false);
                        handleDownloadDetailedPdf();
                      }}
                      className="w-full text-left px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-emerald-50 hover:text-emerald-700 disabled:opacity-40 disabled:pointer-events-none"
                    >
                      Report 01
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDownloadMenuOpen(false);
                        handleDownloadSummaryPdf();
                      }}
                      className="w-full text-left px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-emerald-50 hover:text-emerald-700"
                    >
                      Report 02
                    </button>
                    <button
                      type="button"
                      disabled={reportSelectedAccounts.length === 0}
                      onClick={() => {
                        setDownloadMenuOpen(false);
                        handleDownloadBothPdf();
                      }}
                      className="w-full text-left px-3 py-2 text-xs font-semibold text-emerald-700 border-t border-slate-100 hover:bg-emerald-50 disabled:opacity-40 disabled:pointer-events-none"
                    >
                      Both Reports
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handlePrintReport}
                disabled={!hasReportData}
                title="Print"
                aria-label="Print"
                className="inline-flex items-center justify-center w-9 h-9 text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors"
              >
                <Printer className="w-4 h-4" />
              </button>
            </div>
          </div>

          {!hasReportData && (
            <div className="py-16 text-center text-sm text-slate-500 border border-slate-200 bg-white rounded-md">
              No report data available.
            </div>
          )}

          {/* REPORT 01 — LIST (MULTI-PAGE A4 PORTRAIT SHEETS; Header on Page 1 only, thead on every page, Footer+Signatures on last page only) */}
          {hasReportData && (reportViewMode === 'both' || reportViewMode === 'detailed') && (() => {
            let runningSerial = 0;
            return (
              <div className="space-y-6 print:space-y-0">
                {detailedPages.map((pageItems, pIdx) => {
                  const isFirstPage = pIdx === 0;
                  const isLastPage = pIdx === detailedPages.length - 1;
                  const startSerial = runningSerial;
                  runningSerial += pageItems.length;
                  return (
                    <div
                      key={`preview-page-${pIdx}`}
                      className={cn(
                        'bg-white border border-slate-300 p-4 sm:py-[0.35in] sm:px-[0.4in] overflow-x-auto mx-auto shadow-sm print:overflow-visible print:shadow-none print:border-0 print:p-0 print:m-0 print-page-portrait',
                        !isLastPage && 'print-break-after'
                      )}
                      style={BENGALI_FONT_STYLE}
                    >
                      <div className="min-w-[660px] max-w-[794px] print:min-w-0 print:max-w-none print:w-full mx-auto flex flex-col text-slate-900">
                        <div>
                          {isFirstPage && (
                            <>
                              <div className="text-center leading-tight">
                                <h2 className="text-xl font-bold">{FIXED_BANK_NAME_BN}</h2>
                                <p className="text-[15px] font-bold mt-0.5">{FIXED_OUTLET_NAME_BN}</p>
                              </div>

                              <p className="text-right text-[13px] mt-1.5 mb-1">তারিখঃ {generatedDateBn}</p>

                              <div className="text-left text-[13px] leading-[1.35] space-y-0.5 mb-2.5">
                                <p>{REPORT_02_MANAGER_LINE}</p>
                                <p>{FIXED_OUTLET_NAME_BN}</p>
                                <p>{REPORT_02_SUBJECT_LINE}</p>
                              </div>
                            </>
                          )}

                          <table className="w-full border-collapse border border-slate-900 text-[12.5px] leading-[1.3]">
                            <thead>
                              <tr>
                                <th className="border border-slate-900 px-1.5 py-1.5 text-center font-bold w-14">
                                  ক্রমিক নং
                                </th>
                                <th className="border border-slate-900 px-1.5 py-1.5 text-center font-bold w-24">
                                  ক্রমিক নং
                                  <br />
                                  (সফটওয়্যার)
                                </th>
                                <th className="border border-slate-900 px-1.5 py-1.5 text-center font-bold w-36">
                                  হিসাব নম্বর
                                </th>
                                <th className="border border-slate-900 px-2 py-1.5 text-center font-bold">
                                  গ্রাহকের নাম
                                </th>
                                <th className="border border-slate-900 px-1.5 py-1.5 text-center font-bold w-32">
                                  {REPORT_02_TYPE_HEADER}
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {pageItems.map((acc, idx) => (
                                <tr key={acc.accountNo}>
                                  <td className="border border-slate-900 px-1.5 py-[3px] text-center">
                                    {startSerial + idx + 1}
                                  </td>
                                  <td className="border border-slate-900 px-1.5 py-[3px] text-center">
                                    {acc.slNo || '—'}
                                  </td>
                                  <td className="border border-slate-900 px-1.5 py-[3px] text-center">
                                    {acc.accountNo}
                                  </td>
                                  <td className="border border-slate-900 px-2 py-[3px] text-left">
                                    {acc.accountName}
                                  </td>
                                  <td className="border border-slate-900 px-1.5 py-[3px] text-center">
                                    {getDetailedAccountTypeLabel(acc.category, acc.productName)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        {isLastPage && (
                          <div className="mt-8 break-inside-avoid">
                            <p className="text-center text-[14.5px] leading-[1.4] text-slate-900">
                              {REPORT_02_FOOTER_LINE}
                            </p>
                            <div className="grid grid-cols-4 gap-3 pt-[112px] pb-2 text-center text-[12px] text-slate-900">
                              {REPORT_02_SIGNATURES.map((sig) => (
                                <div key={sig} className="whitespace-nowrap">
                                  {sig}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}

          {/* REPORT 02 — SUMMARY (A4 LANDSCAPE SHEET, matches shakha_bamelco.pdf verbatim) */}
          {hasReportData && (reportViewMode === 'both' || reportViewMode === 'summary') && (
            <div
              className={cn(
                'bg-white border border-slate-300 p-5 sm:p-[0.5in] overflow-x-auto mx-auto shadow-sm print:overflow-visible print:shadow-none print:border-0 print:p-0 print:m-0',
                reportViewMode === 'both' && 'print-page-landscape'
              )}
              style={BENGALI_FONT_STYLE}
            >
              <div
                className="min-w-[880px] max-w-[1026px] min-h-[620px] sm:min-h-[698px] print:min-w-0 print:max-w-none print:w-full print:min-h-[176mm] mx-auto flex flex-col justify-between text-black bg-white"
                style={{ fontWeight: 400, ...BENGALI_FONT_STYLE }}
              >
                <div>
                  <p className="text-left text-[15px] leading-normal mb-2">
                    তারিখঃ {report01Dates.reportDateSlashBn}
                  </p>

                  <p className="text-left text-[14.5px] leading-[1.6] whitespace-pre-wrap mb-6">
                    {report01Instruction}
                  </p>

                  <div className="flex items-baseline text-[15px] leading-normal mb-4">
                    <p className="w-[52%] text-left">{REPORT_01_OUTLET_LINE}</p>
                    <p className="w-[48%] text-left">লিংক শাখাঃ {report01LinkBranch}</p>
                  </div>

                  <table
                    className="w-full border-collapse text-[13px] text-black"
                    style={{ border: '1px solid #000000', tableLayout: 'fixed' }}
                  >
                    <thead>
                      <tr>
                        <th
                          className="px-2 py-2.5 text-center align-middle font-normal leading-snug"
                          style={{ border: '1px solid #000000', width: '11%' }}
                        >
                          হিসাবের নাম
                        </th>
                        <th
                          className="px-1.5 py-2.5 text-center align-middle font-normal leading-snug"
                          style={{ border: '1px solid #000000', width: '10%' }}
                        >
                          এযাবত কাল
                          <br />
                          হিসাব খোলার
                          <br />
                          সংখ্যা
                          <br />
                          ({cutoffDateSlashBn})
                        </th>
                        <th
                          className="px-1.5 py-2.5 text-center align-middle font-normal leading-snug"
                          style={{ border: '1px solid #000000', width: '9%' }}
                        >
                          লিংক শাখায়
                          <br />
                          প্রেরিত হিসাব
                          <br />
                          সংখ্যা
                        </th>
                        <th
                          className="px-1.5 py-2.5 text-center align-middle font-normal leading-snug"
                          style={{ border: '1px solid #000000', width: '9%' }}
                        >
                          আউটলেটে
                          <br />
                          বিদ্যমান হিসাব
                          <br />
                          সংখ্যা
                        </th>
                        <th
                          className="px-1.5 py-2.5 text-center align-middle font-normal leading-snug"
                          style={{ border: '1px solid #000000', width: '14.5%' }}
                        >
                          BAMLCO কর্তৃক স্বাক্ষরিত
                          <br />
                          ফরম সংখ্যা (লিংক শাখায়
                          <br />
                          পাঠানো ফর্মে)
                        </th>
                        <th
                          className="px-1.5 py-2.5 text-center align-middle font-normal leading-snug"
                          style={{ border: '1px solid #000000', width: '14.5%' }}
                        >
                          BAMLCO কর্তৃক স্বাক্ষর
                          <br />
                          বিহীন ফরম সংখ্যা
                          <br />
                          (লিংক শাখায় পাঠানো
                          <br />
                          ফর্মে)
                        </th>
                        <th
                          className="px-1.5 py-2.5 text-center align-middle font-normal leading-snug"
                          style={{ border: '1px solid #000000', width: '16%' }}
                        >
                          শাখা ব্যবস্থাপক কর্তৃক স্বক্ষরিতফরম সংখ্যা (লিংক শাখায় পাঠানো ফর্মে)
                        </th>
                        <th
                          className="px-1.5 py-2.5 text-center align-middle font-normal leading-snug"
                          style={{ border: '1px solid #000000', width: '16%' }}
                        >
                          শাখা ব্যবস্থাপক কর্তৃক স্বক্ষরবিহীন ফরম সংখ্যা (লিংক শাখায় পাঠানো ফর্মে)
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {summaryData.rows.map((r) => (
                        <tr key={r.key}>
                          <td
                            className="px-2 py-1.5 text-left font-normal"
                            style={{ border: '1px solid #000000' }}
                          >
                            {r.label}
                          </td>
                          <td
                            className="px-1.5 py-1.5 text-center font-normal"
                            style={{ border: '1px solid #000000' }}
                          >
                            {toBanglaDigits(r.totalOpened)}
                          </td>
                          <td
                            className="px-1.5 py-1.5 text-center font-normal"
                            style={{ border: '1px solid #000000' }}
                          >
                            {toBanglaDigits(r.sentToBranch)}
                          </td>
                          <td
                            className="px-1.5 py-1.5 text-center font-normal"
                            style={{ border: '1px solid #000000' }}
                          >
                            {toBanglaDigits(r.retainedInOutlet)}
                          </td>
                          <td
                            className="px-1.5 py-1.5 text-center font-normal"
                            style={{ border: '1px solid #000000' }}
                          >
                            {toBanglaDigits(r.bamelcoSigned ?? 0)}
                          </td>
                          <td
                            className="px-1 py-1 text-center font-normal"
                            style={{ border: '1px solid #000000' }}
                          >
                            <input
                              type="text"
                              inputMode="numeric"
                              value={bamelcoUnsignedMap[r.key] ?? '0'}
                              onChange={(e) => {
                                const cleaned = sanitizeUnsignedInput(e.target.value);
                                setBamelcoUnsignedMap((prev) => ({ ...prev, [r.key]: cleaned }));
                              }}
                              aria-label={`${r.label} BAMLCO unsigned`}
                              className="w-full max-w-[64px] mx-auto text-center text-[13px] bg-transparent border border-slate-300 rounded px-1 py-0.5 focus:outline-none focus:border-emerald-600 focus:bg-emerald-50/40 print:hidden"
                              style={BENGALI_FONT_STYLE}
                            />
                            <span className="hidden print:inline">
                              {toBanglaDigits(r.bamelcoUnsigned ?? 0)}
                            </span>
                          </td>
                          <td
                            className="px-1.5 py-1.5 text-center font-normal"
                            style={{ border: '1px solid #000000' }}
                          >
                            {toBanglaDigits(r.managerSigned ?? 0)}
                          </td>
                          <td
                            className="px-1 py-1 text-center font-normal"
                            style={{ border: '1px solid #000000' }}
                          >
                            <input
                              type="text"
                              inputMode="numeric"
                              value={managerUnsignedMap[r.key] ?? '0'}
                              onChange={(e) => {
                                const cleaned = sanitizeUnsignedInput(e.target.value);
                                setManagerUnsignedMap((prev) => ({ ...prev, [r.key]: cleaned }));
                              }}
                              aria-label={`${r.label} Branch Manager unsigned`}
                              className="w-full max-w-[64px] mx-auto text-center text-[13px] bg-transparent border border-slate-300 rounded px-1 py-0.5 focus:outline-none focus:border-emerald-600 focus:bg-emerald-50/40 print:hidden"
                              style={BENGALI_FONT_STYLE}
                            />
                            <span className="hidden print:inline">
                              {toBanglaDigits(r.managerUnsigned ?? 0)}
                            </span>
                          </td>
                        </tr>
                      ))}
                      <tr>
                        <td
                          className="px-2 py-1.5 text-left font-normal"
                          style={{ border: '1px solid #000000' }}
                        >
                          মোট
                        </td>
                        <td
                          className="px-1.5 py-1.5 text-center font-normal"
                          style={{ border: '1px solid #000000' }}
                        >
                          {toBanglaDigits(summaryData.totals.totalOpened)}
                        </td>
                        <td
                          className="px-1.5 py-1.5 text-center font-normal"
                          style={{ border: '1px solid #000000' }}
                        >
                          {toBanglaDigits(summaryData.totals.sentToBranch)}
                        </td>
                        <td
                          className="px-1.5 py-1.5 text-center font-normal"
                          style={{ border: '1px solid #000000' }}
                        >
                          {toBanglaDigits(summaryData.totals.retainedInOutlet)}
                        </td>
                        <td
                          className="px-1.5 py-1.5 text-center font-normal"
                          style={{ border: '1px solid #000000' }}
                        >
                          {toBanglaDigits(summaryData.totals.bamelcoSigned)}
                        </td>
                        <td
                          className="px-1.5 py-1.5 text-center font-normal"
                          style={{ border: '1px solid #000000' }}
                        >
                          {toBanglaDigits(summaryData.totals.bamelcoUnsigned)}
                        </td>
                        <td
                          className="px-1.5 py-1.5 text-center font-normal"
                          style={{ border: '1px solid #000000' }}
                        >
                          {toBanglaDigits(summaryData.totals.managerSigned)}
                        </td>
                        <td
                          className="px-1.5 py-1.5 text-center font-normal"
                          style={{ border: '1px solid #000000' }}
                        >
                          {toBanglaDigits(summaryData.totals.managerUnsigned)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* Bottom 3-column signature block matching the PDF */}
                <div className="flex items-start pt-20 pb-2 text-[14.5px] leading-snug text-black">
                  <div className="w-[34%] text-center">
                    <div>স্বাক্ষর</div>
                    <div>{REPORT_01_SIGNATURES[0]}</div>
                  </div>
                  <div className="w-[28%] text-center">
                    <div>স্বাক্ষর</div>
                    <div>{REPORT_01_SIGNATURES[1]}</div>
                  </div>
                  <div className="w-[30%] text-center">
                    <div>স্বাক্ষর</div>
                    <div>{REPORT_01_SIGNATURES[2]}</div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: HISTORY — LATEST REPORT ACCOUNT LIST + STATUS TOGGLE + REGENERATE */}
      {!loading && !loadError && activeTab === 'history' && (
        <div className="space-y-5">
          {loadingBatches ? (
            <div className="flex items-center justify-center py-12 text-slate-500 text-sm gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
              <span>Loading report history...</span>
            </div>
          ) : visibleBatches.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500 border-t border-slate-200">
              No report batches generated yet.
            </div>
          ) : (
            <>
              {/* Batch Selector List (latest highlighted by default) */}
              <div className="space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Generated Report Batches
                </h3>
                <div className="overflow-x-auto border-t border-b border-slate-300">
                  <table className="w-max min-w-full border-collapse text-xs sm:text-sm">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-300 text-slate-700">
                        <th className="px-3 py-2 border-r border-slate-200 text-center font-bold">
                          Batch ID
                        </th>
                        <th className="px-3 py-2 border-r border-slate-200 text-center font-bold">
                          Date
                        </th>
                        <th className="px-3 py-2 border-r border-slate-200 text-center font-bold">
                          Selected
                        </th>
                        <th className="px-3 py-2 border-r border-slate-200 text-center font-bold">
                          Pending Left
                        </th>
                        <th className="px-3 py-2 border-r border-slate-200 text-center font-bold">
                          By
                        </th>
                        <th className="px-3 py-2 text-center font-bold">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleBatches.map((b, idx) => {
                        const isActive = activeHistoryBatch?.id === b.id;
                        const liveSelectedCount = b.selected_account_nos.filter((no) =>
                          accountsByNo.has(no)
                        ).length;
                        return (
                          <tr
                            key={b.id}
                            onClick={() => setSelectedHistoryBatchId(b.id)}
                            className={cn(
                              'border-b border-slate-200 cursor-pointer transition-colors',
                              isActive ? 'bg-emerald-50/70' : 'hover:bg-slate-50'
                            )}
                          >
                            <td className="px-3 py-2 border-r border-slate-200 text-center font-mono whitespace-nowrap">
                              {b.id}
                              {idx === 0 && (
                                <span className="ml-1.5 text-[10px] font-sans font-bold text-emerald-700">
                                  (Latest)
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 border-r border-slate-200 text-center whitespace-nowrap">
                              {b.report_date_bn ||
                                b.report_date ||
                                formatBamelcoTimestamp(b.created_at)}
                            </td>
                            <td className="px-3 py-2 border-r border-slate-200 text-center font-semibold text-emerald-700">
                              {liveSelectedCount}
                            </td>
                            <td className="px-3 py-2 border-r border-slate-200 text-center font-semibold text-amber-700">
                              {b.total_retained}
                            </td>
                            <td className="px-3 py-2 border-r border-slate-200 text-center whitespace-nowrap">
                              {b.created_by}
                            </td>
                            <td className="px-3 py-2 text-center whitespace-nowrap">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenBatchInPreview(b);
                                }}
                                className="text-xs font-semibold text-emerald-700 hover:underline"
                              >
                                Open A4 Reports
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Selected/Latest Batch Account List with Live Status Toggle */}
              {activeHistoryBatch && (
                <div className="space-y-3 pt-1">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">
                      Report Account List —{' '}
                      <span className="font-mono text-emerald-700">
                        {activeHistoryBatch.id}
                      </span>
                    </h3>
                    <button
                      type="button"
                      onClick={() => handleOpenBatchInPreview(activeHistoryBatch)}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 rounded-md hover:bg-emerald-700 shrink-0"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>Open A4 Reports</span>
                    </button>
                  </div>

                  {activeHistoryAccounts.length === 0 ? (
                    <div className="py-8 text-center text-sm text-slate-500 border-t border-slate-200">
                      No active accounts found in this batch.
                    </div>
                  ) : (
                    <div className="overflow-x-auto border-t border-b border-slate-300">
                      <table className="w-max min-w-full border-collapse text-xs sm:text-sm">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-300 text-slate-700">
                            <th className="px-3 py-2 border-r border-slate-200 text-center font-bold">
                              #
                            </th>
                            <th className="px-3 py-2 border-r border-slate-200 text-center font-bold">
                              SL
                            </th>
                            <th className="px-3 py-2 border-r border-slate-200 text-center font-bold">
                              Account Number
                            </th>
                            <th className="px-3 py-2 border-r border-slate-200 text-center font-bold">
                              Account Name
                            </th>
                            <th className="px-3 py-2 border-r border-slate-200 text-center font-bold">
                              Category
                            </th>
                            <th className="px-3 py-2 border-r border-slate-200 text-center font-bold">
                              Product
                            </th>
                            <th className="px-3 py-2 border-r border-slate-200 text-center font-bold">
                              Current Status
                            </th>
                            <th className="px-3 py-2 text-center font-bold">Change Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeHistoryAccounts.map((acc, idx) => {
                            const isCompleted = acc.bamelcoStatus === 'COMPLETED';
                            const isBusy = togglingAccountId === acc.id;
                            return (
                              <tr
                                key={acc.accountNo}
                                className="border-b border-slate-200 hover:bg-slate-50"
                              >
                                <td className="px-3 py-2 border-r border-slate-200 text-center font-semibold">
                                  {idx + 1}
                                </td>
                                <td className="px-3 py-2 border-r border-slate-200 text-center">
                                  {acc.slNo || '—'}
                                </td>
                                <td className="px-3 py-2 border-r border-slate-200 text-center font-mono whitespace-nowrap">
                                  {acc.accountNo}
                                </td>
                                <td className="px-3 py-2 border-r border-slate-200 text-left font-medium text-slate-900 whitespace-nowrap">
                                  {acc.accountName}
                                </td>
                                <td className="px-3 py-2 border-r border-slate-200 text-center whitespace-nowrap">
                                  {acc.category === 'DPS' ? 'ITD' : acc.category}
                                </td>
                                <td className="px-3 py-2 border-r border-slate-200 text-center whitespace-nowrap">
                                  {getProductShortName(acc.category, acc.productName)}
                                </td>
                                <td className="px-3 py-2 border-r border-slate-200 text-center font-bold whitespace-nowrap">
                                  <span
                                    className={
                                      isCompleted ? 'text-emerald-700' : 'text-amber-700'
                                    }
                                  >
                                    {acc.bamelcoStatus || 'PENDING'}
                                  </span>
                                </td>
                                <td className="px-3 py-2 text-center whitespace-nowrap">
                                  {canManageReport ? (
                                    <button
                                      type="button"
                                      onClick={() => handleToggleHistoryAccountStatus(acc)}
                                      disabled={isBusy}
                                      className={cn(
                                        'inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded border transition-colors disabled:opacity-50',
                                        isCompleted
                                          ? 'border-amber-500 text-amber-700 hover:bg-amber-50'
                                          : 'border-emerald-600 text-emerald-700 hover:bg-emerald-50'
                                      )}
                                    >
                                      {isBusy ? (
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                      ) : isCompleted ? (
                                        <RotateCcw className="w-3 h-3" />
                                      ) : (
                                        <Check className="w-3 h-3" />
                                      )}
                                      <span>
                                        {isCompleted ? 'Mark Pending' : 'Mark Completed'}
                                      </span>
                                    </button>
                                  ) : (
                                    <span className="text-xs text-slate-400">Read-only</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* CONFIRMATION DIALOG */}
      {confirmOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/45 p-4 no-print">
          <div className="bg-white w-full max-w-md rounded-lg shadow-xl border border-slate-200 p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-base font-bold text-slate-900">
                Confirm BAMELCO Report
              </h3>
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                disabled={generating}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 border-t border-b border-slate-200 py-3 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Total Pending:</span>
                <span className="font-bold text-slate-900">{totalPendingCount}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-emerald-700">Selected (COMPLETED):</span>
                <span className="font-bold text-emerald-700">{selectedCount}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-amber-700">Unselected (PENDING):</span>
                <span className="font-bold text-amber-700">{retainedCount}</span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                disabled={generating}
                className="px-4 py-2 text-xs font-semibold text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmGenerate}
                disabled={generating}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-emerald-600 rounded-md hover:bg-emerald-700 disabled:opacity-50"
              >
                {generating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Confirm & Generate</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* OFF-SCREEN A4 PRINT/PDF CONTAINERS (mounted strictly on demand during PDF export) */}
      {pdfMountMode !== null && (
      <div
        aria-hidden="true"
        className="fixed left-[-99999px] top-0 pointer-events-none no-print"
        style={BENGALI_FONT_STYLE}
      >
        {/* Report 01 Landscape A4 (matches shakha_bamelco.pdf verbatim; jsPDF applies exact 0.5in margins) */}
        {(pdfMountMode === 'both' || pdfMountMode === 'summary') && (
        <div
          ref={summaryPdfRef}
          style={{
            width: '1026px',
            minHeight: '698px',
            backgroundColor: '#ffffff',
            color: '#000000',
            padding: '0px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            fontWeight: 400,
            ...BENGALI_FONT_STYLE,
          }}
        >
          <div>
            <div style={{ textAlign: 'left', fontSize: '15.5px', marginBottom: '10px' }}>
              তারিখঃ {report01Dates.reportDateSlashBn}
            </div>
            <div
              style={{
                textAlign: 'left',
                fontSize: '15px',
                lineHeight: 1.6,
                marginBottom: '26px',
                whiteSpace: 'pre-wrap',
              }}
            >
              {report01Instruction}
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                fontSize: '15.5px',
                marginBottom: '16px',
              }}
            >
              <div style={{ width: '52%', textAlign: 'left' }}>{REPORT_01_OUTLET_LINE}</div>
              <div style={{ width: '48%', textAlign: 'left' }}>
                লিংক শাখাঃ {report01LinkBranch}
              </div>
            </div>
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                border: '1px solid #000000',
                fontSize: '13.5px',
                tableLayout: 'fixed',
              }}
            >
              <thead>
                <tr>
                  <th
                    style={{
                      border: '1px solid #000000',
                      padding: '10px 6px',
                      width: '11%',
                      textAlign: 'center',
                      fontWeight: 400,
                      verticalAlign: 'middle',
                      lineHeight: 1.35,
                    }}
                  >
                    হিসাবের নাম
                  </th>
                  <th
                    style={{
                      border: '1px solid #000000',
                      padding: '10px 5px',
                      width: '10%',
                      textAlign: 'center',
                      fontWeight: 400,
                      verticalAlign: 'middle',
                      lineHeight: 1.35,
                    }}
                  >
                    এযাবত কাল
                    <br />
                    হিসাব খোলার
                    <br />
                    সংখ্যা
                    <br />
                    ({cutoffDateSlashBn})
                  </th>
                  <th
                    style={{
                      border: '1px solid #000000',
                      padding: '10px 5px',
                      width: '9%',
                      textAlign: 'center',
                      fontWeight: 400,
                      verticalAlign: 'middle',
                      lineHeight: 1.35,
                    }}
                  >
                    লিংক শাখায়
                    <br />
                    প্রেরিত হিসাব
                    <br />
                    সংখ্যা
                  </th>
                  <th
                    style={{
                      border: '1px solid #000000',
                      padding: '10px 5px',
                      width: '9%',
                      textAlign: 'center',
                      fontWeight: 400,
                      verticalAlign: 'middle',
                      lineHeight: 1.35,
                    }}
                  >
                    আউটলেটে
                    <br />
                    বিদ্যমান হিসাব
                    <br />
                    সংখ্যা
                  </th>
                  <th
                    style={{
                      border: '1px solid #000000',
                      padding: '10px 5px',
                      width: '14.5%',
                      textAlign: 'center',
                      fontWeight: 400,
                      verticalAlign: 'middle',
                      lineHeight: 1.35,
                    }}
                  >
                    BAMLCO কর্তৃক স্বাক্ষরিত
                    <br />
                    ফরম সংখ্যা (লিংক শাখায়
                    <br />
                    পাঠানো ফর্মে)
                  </th>
                  <th
                    style={{
                      border: '1px solid #000000',
                      padding: '10px 5px',
                      width: '14.5%',
                      textAlign: 'center',
                      fontWeight: 400,
                      verticalAlign: 'middle',
                      lineHeight: 1.35,
                    }}
                  >
                    BAMLCO কর্তৃক স্বাক্ষর
                    <br />
                    বিহীন ফরম সংখ্যা
                    <br />
                    (লিংক শাখায় পাঠানো
                    <br />
                    ফর্মে)
                  </th>
                  <th
                    style={{
                      border: '1px solid #000000',
                      padding: '10px 5px',
                      width: '16%',
                      textAlign: 'center',
                      fontWeight: 400,
                      verticalAlign: 'middle',
                      lineHeight: 1.35,
                    }}
                  >
                    শাখা ব্যবস্থাপক কর্তৃক স্বক্ষরিতফরম সংখ্যা (লিংক শাখায় পাঠানো ফর্মে)
                  </th>
                  <th
                    style={{
                      border: '1px solid #000000',
                      padding: '10px 5px',
                      width: '16%',
                      textAlign: 'center',
                      fontWeight: 400,
                      verticalAlign: 'middle',
                      lineHeight: 1.35,
                    }}
                  >
                    শাখা ব্যবস্থাপক কর্তৃক স্বক্ষরবিহীন ফরম সংখ্যা (লিংক শাখায় পাঠানো ফর্মে)
                  </th>
                </tr>
              </thead>
              <tbody>
                {summaryData.rows.map((r) => (
                  <tr key={r.key}>
                    <td style={{ border: '1px solid #000000', padding: '7px 8px', textAlign: 'left', fontWeight: 400 }}>
                      {r.label}
                    </td>
                    <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                      {toBanglaDigits(r.totalOpened)}
                    </td>
                    <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                      {toBanglaDigits(r.sentToBranch)}
                    </td>
                    <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                      {toBanglaDigits(r.retainedInOutlet)}
                    </td>
                    <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                      {toBanglaDigits(r.bamelcoSigned ?? 0)}
                    </td>
                    <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                      {toBanglaDigits(r.bamelcoUnsigned ?? 0)}
                    </td>
                    <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                      {toBanglaDigits(r.managerSigned ?? 0)}
                    </td>
                    <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                      {toBanglaDigits(r.managerUnsigned ?? 0)}
                    </td>
                  </tr>
                ))}
                <tr>
                  <td style={{ border: '1px solid #000000', padding: '7px 8px', textAlign: 'left', fontWeight: 400 }}>
                    মোট
                  </td>
                  <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                    {toBanglaDigits(summaryData.totals.totalOpened)}
                  </td>
                  <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                    {toBanglaDigits(summaryData.totals.sentToBranch)}
                  </td>
                  <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                    {toBanglaDigits(summaryData.totals.retainedInOutlet)}
                  </td>
                  <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                    {toBanglaDigits(summaryData.totals.bamelcoSigned)}
                  </td>
                  <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                    {toBanglaDigits(summaryData.totals.bamelcoUnsigned)}
                  </td>
                  <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                    {toBanglaDigits(summaryData.totals.managerSigned)}
                  </td>
                  <td style={{ border: '1px solid #000000', padding: '7px 5px', textAlign: 'center', fontWeight: 400 }}>
                    {toBanglaDigits(summaryData.totals.managerUnsigned)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              marginTop: '72px',
              marginBottom: '10px',
              fontSize: '15px',
              lineHeight: 1.4,
              color: '#000000',
            }}
          >
            <div style={{ width: '34%', textAlign: 'center' }}>
              <div>স্বাক্ষর</div>
              <div>{REPORT_01_SIGNATURES[0]}</div>
            </div>
            <div style={{ width: '28%', textAlign: 'center' }}>
              <div>স্বাক্ষর</div>
              <div>{REPORT_01_SIGNATURES[1]}</div>
            </div>
            <div style={{ width: '30%', textAlign: 'center' }}>
              <div>স্বাক্ষর</div>
              <div>{REPORT_01_SIGNATURES[2]}</div>
            </div>
          </div>
        </div>
        )}

        {/* Report 02 Portrait A4 Pages (matches PDF verbatim; jsPDF applies exact 0.5in margins) */}
        {(pdfMountMode === 'both' || pdfMountMode === 'detailed') && (() => {
          let runningSerial = 0;
          return detailedPages.map((pageItems, pIdx) => {
            const isFirstPage = pIdx === 0;
            const isLastPage = pIdx === detailedPages.length - 1;
            const startSerial = runningSerial;
            runningSerial += pageItems.length;
            return (
              <div
                key={`pdf-page-${pIdx}`}
                ref={(el) => {
                  detailedPdfPageRefs.current[pIdx] = el;
                }}
                style={{
                  width: '720px',
                  backgroundColor: '#ffffff',
                  color: '#000000',
                  padding: '0px',
                  display: 'flex',
                  flexDirection: 'column',
                  ...BENGALI_FONT_STYLE,
                }}
              >
                <div>
                  {isFirstPage && (
                    <>
                      <div style={{ textAlign: 'center', lineHeight: 1.25 }}>
                        <div style={{ fontSize: '20px', fontWeight: 700 }}>{FIXED_BANK_NAME_BN}</div>
                        <div style={{ fontSize: '15px', fontWeight: 700, marginTop: '2px' }}>
                          {FIXED_OUTLET_NAME_BN}
                        </div>
                      </div>

                      <div style={{ textAlign: 'right', fontSize: '13px', marginTop: '6px', marginBottom: '4px' }}>
                        তারিখঃ {generatedDateBn}
                      </div>

                      <div style={{ textAlign: 'left', fontSize: '13px', lineHeight: 1.35, marginBottom: '10px' }}>
                        <div>{REPORT_02_MANAGER_LINE}</div>
                        <div>{FIXED_OUTLET_NAME_BN}</div>
                        <div>{REPORT_02_SUBJECT_LINE}</div>
                      </div>
                    </>
                  )}

                  <table
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      border: '1px solid #000000',
                      fontSize: '12.5px',
                      lineHeight: 1.3,
                    }}
                  >
                    <thead>
                      <tr>
                        <th style={{ border: '1px solid #000000', padding: '6px 5px', width: '56px', textAlign: 'center', fontWeight: 700 }}>
                          ক্রমিক নং
                        </th>
                        <th style={{ border: '1px solid #000000', padding: '6px 5px', width: '88px', textAlign: 'center', fontWeight: 700 }}>
                          ক্রমিক নং
                          <br />
                          (সফটওয়্যার)
                        </th>
                        <th style={{ border: '1px solid #000000', padding: '6px 5px', width: '144px', textAlign: 'center', fontWeight: 700 }}>
                          হিসাব নম্বর
                        </th>
                        <th style={{ border: '1px solid #000000', padding: '6px 8px', textAlign: 'center', fontWeight: 700 }}>
                          গ্রাহকের নাম
                        </th>
                        <th style={{ border: '1px solid #000000', padding: '6px 5px', width: '120px', textAlign: 'center', fontWeight: 700 }}>
                          {REPORT_02_TYPE_HEADER}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageItems.map((acc, idx) => (
                        <tr key={acc.accountNo}>
                          <td style={{ border: '1px solid #000000', padding: '3px 4px', textAlign: 'center' }}>
                            {startSerial + idx + 1}
                          </td>
                          <td style={{ border: '1px solid #000000', padding: '3px 4px', textAlign: 'center' }}>
                            {acc.slNo || '—'}
                          </td>
                          <td style={{ border: '1px solid #000000', padding: '3px 6px', textAlign: 'center' }}>
                            {acc.accountNo}
                          </td>
                          <td style={{ border: '1px solid #000000', padding: '3px 8px', textAlign: 'left' }}>
                            {acc.accountName}
                          </td>
                          <td style={{ border: '1px solid #000000', padding: '3px 4px', textAlign: 'center' }}>
                            {getDetailedAccountTypeLabel(acc.category, acc.productName)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {isLastPage && (
                  <div style={{ marginTop: '32px', breakInside: 'avoid' }}>
                    <div style={{ fontSize: '14.5px', lineHeight: 1.4, textAlign: 'center' }}>
                      {REPORT_02_FOOTER_LINE}
                    </div>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(4, 1fr)',
                        gap: '12px',
                        paddingTop: '112px',
                        paddingBottom: '8px',
                        textAlign: 'center',
                        fontSize: '12px',
                      }}
                    >
                      {REPORT_02_SIGNATURES.map((sig) => (
                        <div key={sig} style={{ whiteSpace: 'nowrap' }}>
                          {sig}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          });
        })()}
      </div>
      )}
    </div>
  );
};
