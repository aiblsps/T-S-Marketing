import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  addDoc,
  collection,
  doc,
  getDoc,
  setDoc,
  writeBatch,
  serverTimestamp,
} from 'firebase/firestore';
import { db, reportFirestoreError, OperationType } from './firebase';
import {
  getOutletAccountsDocs,
  getOutletAccountsDocsSync,
  invalidateOutletAccountsCache,
  subscribeOutletAccounts,
  upsertOutletAccountInCache,
  type CachedDocEntry,
} from './lib/accountsCache';
import { useAuth } from './AuthContext';
import { toast } from 'sonner';
import {
  Save,
  Upload,
  FileText,
  AlertCircle,
  CheckCircle2,
  Loader2,
  X,
  RefreshCw,
} from 'lucide-react';
import { cn } from './lib/utils';
import { cleanAccountName } from './lib/bamelco';
import type { ParsedPdfAccount } from './lib/pdfAccountParser';
import { getTodayIsoDate, isoToDisplayDate } from './lib/dateUtils';
import { SearchableSelect, SearchableSelectOption } from './components/SearchableSelect';

export type AccountCategory = 'Deposit' | 'DPS' | 'MTDR';
export type BamelcoStatus = 'PENDING' | 'COMPLETED';

const CATEGORIES: AccountCategory[] = ['Deposit', 'DPS', 'MTDR'];
const CATEGORY_OPTIONS: SearchableSelectOption[] = CATEGORIES.map((c) => ({
  value: c,
  label: c,
}));
const ADD_NEW_PRODUCT_VALUE = '__ADD_NEW_PRODUCT__';
const FIRESTORE_BATCH_LIMIT = 400;

interface OutletAccountRecord {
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
  importBatchId?: string;
}

interface MatchedProductResult {
  productName: string;
  category: AccountCategory;
  prefix: string;
  matchCount: number;
}

function buildPrefixLookupIndex(
  existingAccounts: OutletAccountRecord[]
): Map<string, MatchedProductResult> {
  const index = new Map<string, MatchedProductResult>();
  if (existingAccounts.length === 0) return index;

  for (const len of [7, 6, 5]) {
    const byPrefix = new Map<
      string,
      Map<string, { count: number; productName: string; category: AccountCategory }>
    >();

    for (const acc of existingAccounts) {
      if (!acc.productName || acc.accountNo.length < len) continue;
      const prefix = acc.accountNo.slice(0, len);
      let freq = byPrefix.get(prefix);
      if (!freq) {
        freq = new Map();
        byPrefix.set(prefix, freq);
      }
      const key = `${acc.category}|||${acc.productName}`;
      const cur = freq.get(key);
      if (cur) {
        cur.count++;
      } else {
        freq.set(key, {
          count: 1,
          productName: acc.productName,
          category: acc.category || 'Deposit',
        });
      }
    }

    for (const [prefix, freq] of byPrefix.entries()) {
      let best: { count: number; productName: string; category: AccountCategory } | null = null;
      for (const entry of freq.values()) {
        if (!best || entry.count > best.count) {
          best = entry;
        }
      }
      if (best) {
        index.set(prefix, {
          productName: best.productName,
          category: best.category,
          prefix,
          matchCount: best.count,
        });
      }
    }
  }

  return index;
}

function findProductByAccountPrefix(
  accountNo: string,
  prefixIndex: Map<string, MatchedProductResult>
): MatchedProductResult | null {
  const digits = accountNo.replace(/\D/g, '');
  if (digits.length < 5 || prefixIndex.size === 0) return null;

  // Try longest prefix first (7, 6, 5 digits) based on accounts already saved in DB
  for (const len of [7, 6, 5]) {
    if (digits.length < len) continue;
    const match = prefixIndex.get(digits.slice(0, len));
    if (match) return match;
  }

  return null;
}

export const AddAccount: React.FC = () => {
  const { user, role } = useAuth();
  const canAddAccounts = role === 'admin' || role === 'super_admin';
  const [activeTab, setActiveTab] = useState<'single' | 'pdf'>('single');
  const [existingAccounts, setExistingAccounts] = useState<OutletAccountRecord[]>(() => {
    const syncEntries = getOutletAccountsDocsSync();
    if (!syncEntries) return [];
    return syncEntries.map((d) => {
      const data = d.data() as any;
      return {
        id: d.id,
        slNo: Number(data.slNo || 0),
        accountNo: String(data.accountNo || d.id).trim(),
        accountName: String(data.accountName || ''),
        mobileNo: String(data.mobileNo || ''),
        openDate: String(data.openDate || ''),
        category: (data.category as AccountCategory) || 'Deposit',
        productName: String(data.productName || ''),
        status: String(data.status || 'ACTIVATED'),
        bamelcoStatus: data.bamelcoStatus
          ? (String(data.bamelcoStatus).trim().toUpperCase() as BamelcoStatus)
          : undefined,
      };
    });
  });
  const [loadingAccounts, setLoadingAccounts] = useState(() => !getOutletAccountsDocsSync());

  // Single Entry State
  const [accountNo, setAccountNo] = useState('');
  const [accountName, setAccountName] = useState('');
  const [mobileNo, setMobileNo] = useState('');
  const [openDate, setOpenDate] = useState<string>(getTodayIsoDate());
  const [category, setCategory] = useState<AccountCategory>('Deposit');
  const [productName, setProductName] = useState('');
  const [customProductName, setCustomProductName] = useState('');
  const [isCustomProduct, setIsCustomProduct] = useState(false);
  const [autoMatchInfo, setAutoMatchInfo] = useState<MatchedProductResult | null>(null);
  const [savingSingle, setSavingSingle] = useState(false);
  const [singleResult, setSingleResult] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // PDF Import State
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pdfCategory, setPdfCategory] = useState<AccountCategory>('Deposit');
  const [pdfFileName, setPdfFileName] = useState('');
  const [pdfPageCount, setPdfPageCount] = useState(0);
  const [pdfInternalDuplicates, setPdfInternalDuplicates] = useState(0);
  const [parsingPdf, setParsingPdf] = useState(false);
  const [parseProgress, setParseProgress] = useState({ current: 0, total: 0 });
  const [parsedRows, setParsedRows] = useState<ParsedPdfAccount[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [savingPdf, setSavingPdf] = useState(false);
  const [saveProgress, setSaveProgress] = useState({ current: 0, total: 0 });
  const [pdfResult, setPdfResult] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const mapEntries = (entries: CachedDocEntry[]): OutletAccountRecord[] =>
    entries.map((d) => {
      const data = d.data() as any;
      return {
        id: d.id,
        slNo: Number(data.slNo || 0),
        accountNo: String(data.accountNo || d.id).trim(),
        accountName: String(data.accountName || ''),
        mobileNo: String(data.mobileNo || ''),
        openDate: String(data.openDate || ''),
        category: (data.category as AccountCategory) || 'Deposit',
        productName: String(data.productName || ''),
        status: String(data.status || 'ACTIVATED'),
        bamelcoStatus: data.bamelcoStatus
          ? (String(data.bamelcoStatus).trim().toUpperCase() as BamelcoStatus)
          : undefined,
      };
    });

  const fetchExistingAccounts = async (forceRefresh = false) => {
    const hasSync = !forceRefresh && Boolean(getOutletAccountsDocsSync());
    if (!hasSync) setLoadingAccounts(true);
    try {
      const entries = await getOutletAccountsDocs(forceRefresh);
      setExistingAccounts(mapEntries(entries));
    } catch (error) {
      const msg = reportFirestoreError(error, OperationType.LIST, 'outlet_accounts');
      toast.error(msg || 'Failed to load existing accounts from database');
    } finally {
      setLoadingAccounts(false);
    }
  };

  useEffect(() => {
    const maxTimer = window.setTimeout(() => setLoadingAccounts(false), 900);
    const unsub = subscribeOutletAccounts((entries) => {
      setExistingAccounts(mapEntries(entries));
      setLoadingAccounts(false);
    });
    if (!getOutletAccountsDocsSync()) {
      fetchExistingAccounts(false);
    }
    return () => {
      window.clearTimeout(maxTimer);
      unsub();
    };
  }, []);

  // Fast lookup map of existing accounts by accountNo
  const existingAccountMap = useMemo(() => {
    const map = new Map<string, OutletAccountRecord>();
    for (const acc of existingAccounts) {
      map.set(acc.accountNo, acc);
    }
    return map;
  }, [existingAccounts]);

  // Precomputed 7/6/5-digit prefix lookup index (avoids scanning all accounts on every keystroke)
  const prefixLookupIndex = useMemo(
    () => buildPrefixLookupIndex(existingAccounts),
    [existingAccounts]
  );

  // Distinct products saved strictly under the selected category
  const categoryProducts = useMemo(() => {
    const catSet = new Set<string>();
    for (const acc of existingAccounts) {
      if (!acc.productName) continue;
      if (acc.category === category) {
        catSet.add(acc.productName);
      }
    }
    return Array.from(catSet).sort((a, b) => a.localeCompare(b));
  }, [existingAccounts, category]);

  const productSelectOptions = useMemo<SearchableSelectOption[]>(() => {
    const opts: SearchableSelectOption[] = categoryProducts.map((p) => ({
      value: p,
      label: p,
      group: `${category} Products`,
    }));
    opts.push({
      value: ADD_NEW_PRODUCT_VALUE,
      label: '+ Add New Product Name...',
      group: 'Custom',
    });
    return opts;
  }, [categoryProducts, category]);

  // Category counts for page summary line
  const categoryStats = useMemo(() => {
    const stats = { Deposit: 0, DPS: 0, MTDR: 0 };
    for (const acc of existingAccounts) {
      if (acc.category in stats) {
        stats[acc.category]++;
      }
    }
    return stats;
  }, [existingAccounts]);

  // Auto-select product (and matching category) when typing Account No.
  const handleAccountNoChange = (val: string) => {
    const cleaned = val.replace(/\s+/g, '');
    setAccountNo(cleaned);
    setSingleResult(null);

    if (cleaned.length >= 5) {
      const match = findProductByAccountPrefix(cleaned, prefixLookupIndex);
      if (match) {
        setAutoMatchInfo(match);
        setCategory(match.category);
        setProductName(match.productName);
        setIsCustomProduct(false);
        setCustomProductName('');
      } else {
        setAutoMatchInfo(null);
      }
    } else {
      setAutoMatchInfo(null);
    }
  };

  // Duplicate check for single entry
  const duplicateSingleAccount = useMemo(() => {
    const trimmed = accountNo.trim();
    if (!trimmed) return null;
    return existingAccountMap.get(trimmed) || null;
  }, [accountNo, existingAccountMap]);

  // Active product name for single entry
  const effectiveProductName = isCustomProduct ? customProductName.trim() : productName.trim();

  const handleSaveSingle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAddAccounts) {
      toast.error('Only Admin or Super Admin can add accounts');
      return;
    }
    setSingleResult(null);

    const cleanAccNo = accountNo.trim();
    const cleanName = accountName.trim().toUpperCase();
    const cleanMobile = mobileNo.trim();
    const cleanProduct = effectiveProductName;

    if (!cleanAccNo) {
      setSingleResult({ type: 'error', message: 'Please enter Account No.' });
      return;
    }
    if (!cleanName) {
      setSingleResult({ type: 'error', message: 'Please enter Account Name.' });
      return;
    }
    if (!cleanMobile) {
      setSingleResult({ type: 'error', message: 'Please enter Mobile No.' });
      return;
    }
    if (!openDate) {
      setSingleResult({ type: 'error', message: 'Please select Open Date.' });
      return;
    }
    if (!cleanProduct) {
      setSingleResult({ type: 'error', message: 'Please select or enter a Product Name.' });
      return;
    }
    if (duplicateSingleAccount) {
      setSingleResult({
        type: 'error',
        message: `Duplicate Account No.! ${cleanAccNo} already exists (${duplicateSingleAccount.accountName} - ${duplicateSingleAccount.productName}).`,
      });
      return;
    }

    setSavingSingle(true);
    try {
      const docRef = doc(db, 'outlet_accounts', cleanAccNo);
      const existingSnap = await getDoc(docRef);
      if (existingSnap.exists()) {
        const d = existingSnap.data() as any;
        setSingleResult({
          type: 'error',
          message: `Duplicate Account No.! ${cleanAccNo} already exists in database (${d.accountName || ''}).`,
        });
        toast.error('This Account No. already exists in database.');
        return;
      }

      // Compute next per-product serial (starts at 1 if product is empty; max + 1 avoids collisions/gaps)
      let maxExistingSl = 0;
      for (const a of existingAccounts) {
        if (
          a.category === category &&
          a.productName.trim().toUpperCase() === cleanProduct.toUpperCase()
        ) {
          if (a.slNo > maxExistingSl) maxExistingSl = a.slNo;
        }
      }
      const assignedSlNo = maxExistingSl + 1;

      const displayDate = isoToDisplayDate(openDate);

      const newRecord = {
        slNo: assignedSlNo,
        accountNo: cleanAccNo,
        accountName: cleanName,
        mobileNo: cleanMobile,
        openDate: displayDate,
        category,
        productName: cleanProduct,
        status: 'ACTIVATED',
        bamelcoStatus: 'PENDING' as BamelcoStatus,
        source: 'single',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      await setDoc(docRef, newRecord);

      const localEntry: OutletAccountRecord = {
        id: cleanAccNo,
        slNo: assignedSlNo,
        accountNo: cleanAccNo,
        accountName: cleanName,
        mobileNo: cleanMobile,
        openDate: displayDate,
        category,
        productName: cleanProduct,
        status: 'ACTIVATED',
        bamelcoStatus: 'PENDING',
      };
      upsertOutletAccountInCache(cleanAccNo, localEntry);
      setExistingAccounts((prev) => [...prev, localEntry]);

      const msg = `Saved! SL No. ${assignedSlNo} — ${cleanAccNo} (${cleanName}) under ${category} / ${cleanProduct}. BAMELCO Status: PENDING.`;
      setSingleResult({ type: 'success', message: msg });
      toast.success(`Account saved (SL No. ${assignedSlNo}, BAMELCO: PENDING)`);

      // Reset inputs for next entry while keeping category/product handy or clearing cleanly
      setAccountNo('');
      setAccountName('');
      setMobileNo('');
      setOpenDate(getTodayIsoDate());
      setAutoMatchInfo(null);
      if (isCustomProduct) {
        setProductName(cleanProduct);
        setIsCustomProduct(false);
        setCustomProductName('');
      }
    } catch (error) {
      console.error('Error saving single account:', error);
      setSingleResult({ type: 'error', message: 'Failed to save account. Please try again.' });
      toast.error('Failed to save account');
    } finally {
      setSavingSingle(false);
    }
  };

  // Handle PDF file parsing
  const processPdfFile = async (file: File) => {
    if (!file || (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf')) {
      toast.error('Please upload a valid PDF file.');
      return;
    }

    setParsingPdf(true);
    setPdfResult(null);
    setParsedRows([]);
    setPdfFileName(file.name);
    setPdfPageCount(0);
    setPdfInternalDuplicates(0);
    setParseProgress({ current: 0, total: 0 });

    try {
      const { parseAccountOpeningPdf } = await import('./lib/pdfAccountParser');
      const result = await parseAccountOpeningPdf(
        file,
        (cur, total) => {
          setParseProgress({ current: cur, total });
        },
        pdfCategory
      );

      setPdfPageCount(result.pageCount);
      setPdfInternalDuplicates(result.pdfInternalDuplicates);
      setParsedRows(result.accounts);

      if (result.accounts.length === 0) {
        setPdfResult({
          type: 'error',
          message: 'No account records found in this PDF. Please verify the PDF format.',
        });
      } else {
        toast.success(`Extracted ${result.accounts.length} accounts from ${result.pageCount} pages`);
      }
    } catch (error) {
      console.error('PDF parse error:', error);
      setPdfResult({
        type: 'error',
        message: 'Failed to read PDF file. Make sure it is a text-based bank register PDF.',
      });
      toast.error('Failed to parse PDF');
    } finally {
      setParsingPdf(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processPdfFile(file);
    if (e.target) e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) processPdfFile(file);
  };

  const clearPdf = () => {
    setParsedRows([]);
    setPdfFileName('');
    setPdfPageCount(0);
    setPdfInternalDuplicates(0);
    setPdfResult(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // Annotate parsed rows with duplicate status vs live DB
  const annotatedPdfRows = useMemo(() => {
    return parsedRows.map((row) => ({
      ...row,
      isDuplicate: existingAccountMap.has(row.accountNo),
    }));
  }, [parsedRows, existingAccountMap]);

  const pdfProductSummary = useMemo(() => {
    const map = new Map<string, { productName: string; total: number; newCount: number; dupCount: number }>();
    for (const row of annotatedPdfRows) {
      const existing = map.get(row.productName);
      if (existing) {
        existing.total++;
        if (row.isDuplicate) existing.dupCount++;
        else existing.newCount++;
      } else {
        map.set(row.productName, {
          productName: row.productName,
          total: 1,
          newCount: row.isDuplicate ? 0 : 1,
          dupCount: row.isDuplicate ? 1 : 0,
        });
      }
    }
    return Array.from(map.values());
  }, [annotatedPdfRows]);

  const newPdfRows = useMemo(
    () => annotatedPdfRows.filter((r) => !r.isDuplicate),
    [annotatedPdfRows]
  );

  const duplicatePdfCount = annotatedPdfRows.length - newPdfRows.length;

  const handleSavePdfAccounts = async () => {
    if (!canAddAccounts) {
      toast.error('Only Admin or Super Admin can import accounts');
      return;
    }
    if (parsedRows.length === 0) return;
    setSavingPdf(true);
    setPdfResult(null);

    try {
      // Re-fetch existing IDs and max per-product serial from Firestore right before saving
      // Account Number is the sole duplicate key; existing accounts remain completely untouched.
      const freshEntries = await getOutletAccountsDocs(true);
      const freshIdSet = new Set<string>();
      const nextSlCounter = new Map<string, number>();

      for (const d of freshEntries) {
        const data = d.data() as any;
        const accNo = String(data.accountNo || d.id).trim();
        freshIdSet.add(accNo);

        const existingCat = String(data.category || 'Deposit');
        const existingProd = String(data.productName || '').trim().toUpperCase();
        const existingSl = Number(data.slNo || 0);
        if (existingProd) {
          const pKey = `${existingCat}|||${existingProd}`;
          const prevMax = nextSlCounter.get(pKey) || 0;
          if (existingSl > prevMax) {
            nextSlCounter.set(pKey, existingSl);
          }
        }
      }

      const toSave: (ParsedPdfAccount & { assignedSlNo: number })[] = [];
      const seenBatch = new Set<string>();
      let skippedCount = 0;

      // Filter out duplicates first, then assign gap-free sequential per-product serial numbers
      for (const row of parsedRows) {
        const accNo = row.accountNo.trim();
        if (!accNo || freshIdSet.has(accNo) || seenBatch.has(accNo)) {
          skippedCount++;
          continue;
        }
        seenBatch.add(accNo);

        const pKey = `${pdfCategory}|||${row.productName.trim().toUpperCase()}`;
        const assignedSlNo = (nextSlCounter.get(pKey) || 0) + 1;
        nextSlCounter.set(pKey, assignedSlNo);

        toSave.push({
          ...row,
          assignedSlNo,
        });
      }

      const importBatchId = doc(collection(db, 'outlet_import_history')).id;

      const logImportHistory = async (payload: {
        importedCount: number;
        duplicateCount: number;
        failedCount: number;
        failedAccounts: { accountNo: string; accountName: string; reason: string }[];
        status: 'completed' | 'partial' | 'skipped' | 'failed';
      }) => {
        try {
          await setDoc(doc(db, 'outlet_import_history', importBatchId), {
            fileName: pdfFileName || 'Uploaded PDF',
            category: pdfCategory,
            pageCount: pdfPageCount,
            totalFound: parsedRows.length,
            importedCount: payload.importedCount,
            duplicateCount: payload.duplicateCount,
            internalDuplicateCount: pdfInternalDuplicates,
            failedCount: payload.failedCount,
            products: pdfProductSummary.map((p) => p.productName),
            failedAccounts: payload.failedAccounts.slice(0, 50),
            status: payload.status,
            importedBy: user?.displayName || user?.email || 'Unknown',
            createdAt: serverTimestamp(),
          });
        } catch (histErr) {
          console.warn('Could not log import history:', histErr);
        }
      };

      if (toSave.length === 0) {
        await logImportHistory({
          importedCount: 0,
          duplicateCount: skippedCount,
          failedCount: 0,
          failedAccounts: [],
          status: 'skipped',
        });
        setPdfResult({
          type: 'error',
          message: `All ${skippedCount} accounts from this PDF already exist in the database. Nothing new to save.`,
        });
        toast.info('All accounts already exist in database');
        await fetchExistingAccounts(false);
        return;
      }

      setSaveProgress({ current: 0, total: toSave.length });

      const newlyAddedRecords: OutletAccountRecord[] = [];
      const failedAccounts: { accountNo: string; accountName: string; reason: string }[] = [];
      let failedCount = 0;

      for (let i = 0; i < toSave.length; i += FIRESTORE_BATCH_LIMIT) {
        const chunk = toSave.slice(i, i + FIRESTORE_BATCH_LIMIT);
        const batch = writeBatch(db);
        const chunkRecords: OutletAccountRecord[] = [];

        for (const item of chunk) {
          const cleanedName = cleanAccountName(item.accountName, pdfCategory, item.productName);
          const ref = doc(db, 'outlet_accounts', item.accountNo);
          batch.set(ref, {
            slNo: item.assignedSlNo,
            accountNo: item.accountNo,
            accountName: cleanedName,
            mobileNo: item.mobileNo,
            openDate: item.openDate,
            category: pdfCategory,
            productName: item.productName,
            status: item.status || 'ACTIVATED',
            bamelcoStatus: 'PENDING' as BamelcoStatus,
            source: 'pdf_import',
            importBatchId,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          chunkRecords.push({
            id: item.accountNo,
            slNo: item.assignedSlNo,
            accountNo: item.accountNo,
            accountName: cleanedName,
            mobileNo: item.mobileNo,
            openDate: item.openDate,
            category: pdfCategory,
            productName: item.productName,
            status: item.status || 'ACTIVATED',
            bamelcoStatus: 'PENDING',
            importBatchId,
          });
        }

        try {
          await batch.commit();
          newlyAddedRecords.push(...chunkRecords);
        } catch (chunkError: any) {
          console.error('Batch commit failed:', chunkError);
          const reason = chunkError?.message || 'Batch save failed';
          failedCount += chunk.length;
          for (const item of chunk) {
            if (failedAccounts.length < 50) {
              failedAccounts.push({
                accountNo: item.accountNo,
                accountName: item.accountName,
                reason,
              });
            }
          }
        }
        setSaveProgress({ current: Math.min(i + chunk.length, toSave.length), total: toSave.length });
      }

      if (newlyAddedRecords.length > 0) {
        invalidateOutletAccountsCache();
        setExistingAccounts((prev) => {
          const map = new Map<string, OutletAccountRecord>();
          for (const p of prev) map.set(p.accountNo, p);
          for (const n of newlyAddedRecords) map.set(n.accountNo, n);
          return Array.from(map.values());
        });
      }

      const historyStatus: 'completed' | 'partial' | 'failed' =
        failedCount === 0
          ? 'completed'
          : newlyAddedRecords.length > 0
          ? 'partial'
          : 'failed';

      await logImportHistory({
        importedCount: newlyAddedRecords.length,
        duplicateCount: skippedCount,
        failedCount,
        failedAccounts,
        status: historyStatus,
      });

      if (newlyAddedRecords.length === 0 && failedCount > 0) {
        setPdfResult({
          type: 'error',
          message: `Failed to save ${failedCount} account(s). Please try again.`,
        });
        toast.error('Failed to save PDF accounts');
      } else if (failedCount > 0) {
        const msg = `Saved ${newlyAddedRecords.length} account(s), skipped ${skippedCount} duplicate(s), and ${failedCount} failed.`;
        setPdfResult({ type: 'error', message: msg });
        toast.warning(`Saved ${newlyAddedRecords.length}, ${failedCount} failed`);
      } else {
        const msg = `Successfully saved ${newlyAddedRecords.length} new account(s) under ${pdfCategory}. Skipped ${skippedCount} duplicate account(s).`;
        setPdfResult({ type: 'success', message: msg });
        toast.success(`Saved ${newlyAddedRecords.length} accounts (skipped ${skippedCount} duplicates)`);
      }
    } catch (error) {
      console.error('Error saving PDF accounts:', error);
      setPdfResult({
        type: 'error',
        message: 'Failed to save accounts to database. Please try again.',
      });
      toast.error('Failed to save PDF accounts');
    } finally {
      setSavingPdf(false);
    }
  };

  if (!canAddAccounts) {
    return (
      <div className="w-full py-16 text-center space-y-2">
        <h1 className="text-xl font-black text-slate-900">Access Restricted</h1>
        <p className="text-sm font-semibold text-slate-500">
          Only Admin or Super Admin can add or import accounts.
        </p>
      </div>
    );
  }

  return (
    <div className="w-full min-h-[calc(100vh-8rem)] space-y-6 pb-16">
      {/* Page Header — directly on page, no card */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-300 pb-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-black text-slate-900 tracking-tight">Add Account</h1>
          <p className="text-xs font-semibold text-slate-500">
            Register outlet accounts individually or bulk import from bank Account Opening Register PDF.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-bold text-slate-600">
          <span>
            Total Saved:{' '}
            <strong className="text-slate-900 font-black">
              {loadingAccounts ? '...' : existingAccounts.length}
            </strong>
          </span>
          <span className="text-slate-300">|</span>
          <span>
            Deposit: <strong className="text-emerald-700">{categoryStats.Deposit}</strong>
          </span>
          <span>
            DPS: <strong className="text-blue-700">{categoryStats.DPS}</strong>
          </span>
          <span>
            MTDR: <strong className="text-amber-700">{categoryStats.MTDR}</strong>
          </span>
          <button
            type="button"
            onClick={() => fetchExistingAccounts(true)}
            disabled={loadingAccounts}
            className="inline-flex items-center gap-1.5 text-slate-500 hover:text-emerald-600 transition-colors disabled:opacity-50"
            title="Refresh saved accounts"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', loadingAccounts && 'animate-spin')} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Mode Tabs — flat underline tabs directly on page */}
      <div className="flex items-center gap-8 border-b border-slate-200">
        <button
          type="button"
          onClick={() => setActiveTab('single')}
          className={cn(
            'pb-3 text-sm font-black tracking-wide border-b-2 transition-colors -mb-[1px]',
            activeTab === 'single'
              ? 'border-emerald-600 text-emerald-700'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          )}
        >
          Single Account Entry
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('pdf')}
          className={cn(
            'pb-3 text-sm font-black tracking-wide border-b-2 transition-colors -mb-[1px]',
            activeTab === 'pdf'
              ? 'border-emerald-600 text-emerald-700'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          )}
        >
          PDF Import
        </button>
      </div>

      {/* ==================== SINGLE ACCOUNT ENTRY ==================== */}
      {activeTab === 'single' && (
        <form onSubmit={handleSaveSingle} className="w-full space-y-6 pt-2">
          {singleResult && (
            <div
              className={cn(
                'flex items-start gap-3 py-3 px-4 border-l-4 text-sm font-bold',
                singleResult.type === 'success'
                  ? 'border-emerald-600 bg-emerald-50/70 text-emerald-800'
                  : 'border-rose-600 bg-rose-50/70 text-rose-800'
              )}
            >
              {singleResult.type === 'success' ? (
                <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5 text-emerald-600" />
              ) : (
                <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-rose-600" />
              )}
              <span className="flex-1">{singleResult.message}</span>
              <button
                type="button"
                onClick={() => setSingleResult(null)}
                className="text-slate-500 hover:text-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Flat Grid Form — directly on page surface */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-6">
            {/* Account No. */}
            <div className="space-y-1.5">
              <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600">
                Account No. <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                value={accountNo}
                onChange={(e) => handleAccountNoChange(e.target.value)}
                placeholder="Enter account number"
                className={cn(
                  'w-full px-3.5 py-3 bg-white border-b-2 text-sm font-bold text-slate-900 focus:outline-none transition-colors',
                  duplicateSingleAccount
                    ? 'border-rose-500 focus:border-rose-600 bg-rose-50/40'
                    : 'border-slate-300 focus:border-emerald-600'
                )}
              />
              {duplicateSingleAccount && (
                <p className="text-xs font-bold text-rose-600 flex items-center gap-1 pt-0.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Already exists: {duplicateSingleAccount.accountName} (SL #
                    {duplicateSingleAccount.slNo}, {duplicateSingleAccount.productName})
                  </span>
                </p>
              )}
              {!duplicateSingleAccount && autoMatchInfo && (
                <p className="text-xs font-semibold text-emerald-700 pt-0.5">
                  Auto-detected from prefix {autoMatchInfo.prefix}… ({autoMatchInfo.matchCount}{' '}
                  saved)
                </p>
              )}
            </div>

            {/* Account Name */}
            <div className="space-y-1.5">
              <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600">
                Account Name <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                value={accountName}
                onChange={(e) => setAccountName(e.target.value)}
                placeholder="Enter account holder name"
                className="w-full px-3.5 py-3 bg-white border-b-2 border-slate-300 focus:border-emerald-600 focus:outline-none text-sm font-bold text-slate-900 transition-colors"
              />
            </div>

            {/* Mobile No. */}
            <div className="space-y-1.5">
              <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600">
                Mobile No. <span className="text-rose-500">*</span>
              </label>
              <input
                type="tel"
                required
                value={mobileNo}
                onChange={(e) => setMobileNo(e.target.value)}
                placeholder="e.g. 017XXXXXXXX"
                className="w-full px-3.5 py-3 bg-white border-b-2 border-slate-300 focus:border-emerald-600 focus:outline-none text-sm font-bold text-slate-900 transition-colors"
              />
            </div>

            {/* Open Date */}
            <div className="space-y-1.5">
              <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600">
                Open Date <span className="text-rose-500">*</span>
              </label>
              <input
                type="date"
                required
                value={openDate}
                onChange={(e) => setOpenDate(e.target.value)}
                className="w-full px-3.5 py-3 bg-white border-b-2 border-slate-300 focus:border-emerald-600 focus:outline-none text-sm font-bold text-slate-900 transition-colors"
              />
            </div>

            {/* Category */}
            <div>
              <SearchableSelect
                label="Category"
                required
                value={category}
                onChange={(val) => {
                  const newCat = val as AccountCategory;
                  setCategory(newCat);
                  setAutoMatchInfo(null);
                  setSingleResult(null);
                  // Keep product only if it exists in the newly selected category
                  const existsInNewCat = existingAccounts.some(
                    (acc) =>
                      acc.category === newCat &&
                      acc.productName.trim().toUpperCase() === productName.trim().toUpperCase()
                  );
                  if (!existsInNewCat) {
                    setProductName('');
                    setIsCustomProduct(false);
                    setCustomProductName('');
                  }
                }}
                options={CATEGORY_OPTIONS}
                placeholder="Select Category"
                searchPlaceholder="Search category..."
              />
            </div>

            {/* Product */}
            <div>
              <SearchableSelect
                label="Product"
                required
                value={isCustomProduct ? ADD_NEW_PRODUCT_VALUE : productName}
                onChange={(val) => {
                  if (val === ADD_NEW_PRODUCT_VALUE) {
                    setIsCustomProduct(true);
                    setProductName('');
                  } else {
                    setIsCustomProduct(false);
                    setCustomProductName('');
                    setProductName(val);
                  }
                  setAutoMatchInfo(null);
                  setSingleResult(null);
                }}
                options={productSelectOptions}
                placeholder="Select Product"
                searchPlaceholder="Search product..."
                emptyText="No matching product found"
              />
              {isCustomProduct && (
                <input
                  type="text"
                  required
                  value={customProductName}
                  onChange={(e) => setCustomProductName(e.target.value)}
                  placeholder="Enter new product name"
                  className="w-full mt-2 px-3.5 py-2.5 bg-white border-b-2 border-emerald-500 focus:outline-none text-sm font-bold text-slate-900"
                />
              )}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center gap-4">
            <button
              type="submit"
              disabled={savingSingle || !!duplicateSingleAccount}
              className="inline-flex items-center gap-2 px-8 py-3 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-sm font-black transition-colors"
            >
              {savingSingle ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Save className="w-4 h-4" />
              )}
              <span>{savingSingle ? 'Saving...' : 'Save Account'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setAccountNo('');
                setAccountName('');
                setMobileNo('');
                setOpenDate(getTodayIsoDate());
                setProductName('');
                setCustomProductName('');
                setIsCustomProduct(false);
                setAutoMatchInfo(null);
                setSingleResult(null);
              }}
              className="px-6 py-3 text-sm font-bold text-slate-600 hover:text-slate-900 border border-slate-300 hover:bg-slate-100 transition-colors"
            >
              Clear Form
            </button>
          </div>
        </form>
      )}

      {/* ==================== PDF IMPORT ==================== */}
      {activeTab === 'pdf' && (
        <div className="w-full space-y-6 pt-2">
          {/* Controls Row — Category + File Importer directly on page */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-6 items-end pb-6 border-b border-slate-200">
            <div>
              <SearchableSelect
                label="Category"
                required
                value={pdfCategory}
                onChange={(val) => setPdfCategory(val as AccountCategory)}
                options={CATEGORY_OPTIONS}
                placeholder="Select Category"
                searchPlaceholder="Search category..."
              />
            </div>

            <div className="md:col-span-3">
              <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600 mb-1.5">
                Upload Account Register PDF
              </label>
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                onClick={() => !parsingPdf && !savingPdf && fileInputRef.current?.click()}
                className={cn(
                  'w-full px-5 py-3 border-2 border-dashed flex items-center justify-between gap-4 cursor-pointer transition-colors',
                  isDragging
                    ? 'border-emerald-600 bg-emerald-50'
                    : 'border-slate-300 hover:border-emerald-500 bg-white/60'
                )}
              >
                <div className="flex items-center gap-3 min-w-0">
                  {parsingPdf ? (
                    <Loader2 className="w-5 h-5 text-emerald-600 animate-spin shrink-0" />
                  ) : pdfFileName ? (
                    <FileText className="w-5 h-5 text-emerald-600 shrink-0" />
                  ) : (
                    <Upload className="w-5 h-5 text-slate-400 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-800 truncate">
                      {parsingPdf
                        ? `Reading PDF page ${parseProgress.current} of ${parseProgress.total || '...'}...`
                        : pdfFileName
                        ? `${pdfFileName} (${pdfPageCount} pages)`
                        : 'Click to select PDF or drag & drop here'}
                    </p>
                  </div>
                </div>

                <span className="text-xs font-black text-emerald-700 uppercase tracking-wider shrink-0">
                  {pdfFileName ? 'Change PDF' : 'Browse'}
                </span>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </div>
            </div>
          </div>

          {/* Parsing / Saving Progress Bar */}
          {(parsingPdf || savingPdf) && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-bold text-slate-600">
                <span>
                  {parsingPdf
                    ? `Parsing PDF pages (${parseProgress.current}/${parseProgress.total})`
                    : `Saving accounts to database (${saveProgress.current}/${saveProgress.total})`}
                </span>
                <span>
                  {parsingPdf && parseProgress.total > 0
                    ? `${Math.round((parseProgress.current / parseProgress.total) * 100)}%`
                    : savingPdf && saveProgress.total > 0
                    ? `${Math.round((saveProgress.current / saveProgress.total) * 100)}%`
                    : '0%'}
                </span>
              </div>
              <div className="w-full h-1.5 bg-slate-200 overflow-hidden">
                <div
                  className="h-full bg-emerald-600 transition-all duration-200"
                  style={{
                    width: `${
                      parsingPdf && parseProgress.total > 0
                        ? (parseProgress.current / parseProgress.total) * 100
                        : savingPdf && saveProgress.total > 0
                        ? (saveProgress.current / saveProgress.total) * 100
                        : 0
                    }%`,
                  }}
                />
              </div>
            </div>
          )}

          {/* Result Banner */}
          {pdfResult && (
            <div
              className={cn(
                'flex items-start gap-3 py-3 px-4 border-l-4 text-sm font-bold',
                pdfResult.type === 'success'
                  ? 'border-emerald-600 bg-emerald-50/70 text-emerald-800'
                  : 'border-rose-600 bg-rose-50/70 text-rose-800'
              )}
            >
              {pdfResult.type === 'success' ? (
                <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5 text-emerald-600" />
              ) : (
                <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-rose-600" />
              )}
              <span className="flex-1">{pdfResult.message}</span>
              <button
                type="button"
                onClick={() => setPdfResult(null)}
                className="text-slate-500 hover:text-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Parsed Summary & Actions */}
          {parsedRows.length > 0 && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
                <div className="flex flex-wrap items-center gap-x-8 gap-y-2 text-sm">
                  <div>
                    <span className="text-[11px] font-black uppercase tracking-wider text-slate-400 block">
                      Total Found
                    </span>
                    <span className="text-xl font-black text-slate-900">{parsedRows.length}</span>
                  </div>
                  <div>
                    <span className="text-[11px] font-black uppercase tracking-wider text-emerald-600 block">
                      New (Will Save)
                    </span>
                    <span className="text-xl font-black text-emerald-700">{newPdfRows.length}</span>
                  </div>
                  <div>
                    <span className="text-[11px] font-black uppercase tracking-wider text-amber-600 block">
                      Already Exists (Skip)
                    </span>
                    <span className="text-xl font-black text-amber-700">{duplicatePdfCount}</span>
                  </div>
                  {pdfInternalDuplicates > 0 && (
                    <div>
                      <span className="text-[11px] font-black uppercase tracking-wider text-slate-400 block">
                        Duplicate in PDF
                      </span>
                      <span className="text-xl font-black text-slate-500">
                        {pdfInternalDuplicates}
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={clearPdf}
                    disabled={savingPdf}
                    className="px-4 py-2.5 text-xs font-black uppercase tracking-wider text-slate-600 border border-slate-300 hover:bg-slate-100 disabled:opacity-50"
                  >
                    Clear PDF
                  </button>
                  <button
                    type="button"
                    onClick={handleSavePdfAccounts}
                    disabled={savingPdf || newPdfRows.length === 0}
                    className="inline-flex items-center gap-2 px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-xs font-black uppercase tracking-wider transition-colors"
                  >
                    {savingPdf ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Save className="w-4 h-4" />
                    )}
                    <span>
                      {savingPdf
                        ? 'Saving...'
                        : `Save New Accounts (${newPdfRows.length})`}
                    </span>
                  </button>
                </div>
              </div>

              {/* Products Detected Strip */}
              <div className="space-y-3">
                <p className="text-[11px] font-black uppercase tracking-wider text-slate-500">
                  Products Detected ({pdfProductSummary.length})
                </p>
                <div className="divide-y divide-slate-200 border-t border-b border-slate-200">
                  {pdfProductSummary.map((p) => (
                    <div
                      key={p.productName}
                      className="py-3 flex flex-wrap items-center justify-between gap-3 text-sm"
                    >
                      <span className="font-bold text-slate-900">{p.productName}</span>
                      <div className="flex items-center gap-4 text-xs font-bold">
                        <span className="text-slate-600">Total: {p.total}</span>
                        <span className="text-emerald-700">New: {p.newCount}</span>
                        <span className="text-amber-700">Skip: {p.dupCount}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
