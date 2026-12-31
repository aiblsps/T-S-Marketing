import React, { useState, useEffect, useMemo, Suspense, lazy } from 'react';
import { collection, getDocs } from 'firebase/firestore';
import { db } from './firebase';
import { useAuth } from './AuthContext';
import { useApp } from './App';
import { formatCurrency } from './lib/utils';
import { useNavigate } from 'react-router-dom';
import { Landmark, ArrowRight, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  getCachedDashboardBalance,
  getInstantDashboardBalanceHint,
  fetchDashboardBalanceDeduplicated,
  getOutletAccountsDocs,
  getOutletAccountsDocsSync,
  subscribeOutletAccounts,
  type CachedDocEntry,
} from './lib/accountsCache';
import { normalizeBamelcoStatus } from './lib/bamelco';
import { prefetchRoute } from './lib/routePrefetch';
import { readInstantCache, writeInstantCache } from './lib/instantCache';

const EmployeeTable = lazy(() =>
  import('./Employee').then((m) => ({ default: m.EmployeeTable }))
);

const DASHBOARD_BALANCE_TTL_MS = 2 * 60 * 1000;
const ACCOUNT_CATEGORIES = ['Deposit', 'DPS', 'MTDR'] as const;

interface CategoryPendingSummary {
  category: (typeof ACCOUNT_CATEGORIES)[number];
  pending: number;
  completed: number;
  total: number;
}

interface DepositSearchAccount {
  accountNo: string;
  accountName: string;
  mobileNo: string;
  bamelcoStatus?: 'PENDING' | 'COMPLETED';
}

function buildAccountSummaries(accEntries: CachedDocEntry[]): {
  rows: CategoryPendingSummary[];
  deposits: DepositSearchAccount[];
} {
  const map: Record<string, CategoryPendingSummary> = {
    Deposit: { category: 'Deposit', pending: 0, completed: 0, total: 0 },
    DPS: { category: 'DPS', pending: 0, completed: 0, total: 0 },
    MTDR: { category: 'MTDR', pending: 0, completed: 0, total: 0 },
  };
  const deposits: DepositSearchAccount[] = [];
  for (const entry of accEntries) {
    const data = entry.data();
    if (Boolean(data.archived)) continue;
    const cat =
      data.category === 'DPS' || data.category === 'MTDR' ? data.category : 'Deposit';
    const status = normalizeBamelcoStatus(data.bamelcoStatus);
    map[cat].total += 1;
    if (status === 'PENDING') {
      map[cat].pending += 1;
    } else if (status === 'COMPLETED') {
      map[cat].completed += 1;
    }
    if (cat === 'Deposit') {
      deposits.push({
        accountNo: String(data.accountNo || entry.id).trim(),
        accountName: String(data.accountName || '').trim(),
        mobileNo: String(data.mobileNo || '').trim(),
        bamelcoStatus: status,
      });
    }
  }
  return {
    rows: ACCOUNT_CATEGORIES.map((c) => map[c]),
    deposits,
  };
}

export const Dashboard = () => {
  const { user, role, appSettings, loading: authLoading } = useAuth();
  const { t, language } = useApp();
  const navigate = useNavigate();
  const uid = user?.uid ?? null;
  const initialHint = getInstantDashboardBalanceHint(uid);
  const initialAccountEntries = useMemo(() => {
    if (role !== 'admin' && role !== 'super_admin') return null;
    return getOutletAccountsDocsSync(uid);
  }, [role, uid]);
  const initialAccountSummary = useMemo(
    () => (initialAccountEntries ? buildAccountSummaries(initialAccountEntries) : null),
    [initialAccountEntries]
  );

  const [loading, setLoading] = useState(initialHint === null);
  const [totalBalance, setTotalBalance] = useState<number>(initialHint ?? 0);
  const [employees, setEmployees] = useState<any[]>(() =>
    role === 'director' ? readInstantCache<any[]>('employees', uid) || [] : []
  );
  const [pendingLoading, setPendingLoading] = useState(false);
  const [pendingRows, setPendingRows] = useState<CategoryPendingSummary[]>(
    () =>
      initialAccountSummary?.rows ||
      ACCOUNT_CATEGORIES.map((category) => ({ category, pending: 0, completed: 0, total: 0 }))
  );
  const [depositAccounts, setDepositAccounts] = useState<DepositSearchAccount[]>(
    () => initialAccountSummary?.deposits || []
  );
  const [depositSearch, setDepositSearch] = useState('');

  useEffect(() => {
    if (authLoading) return;
    if (!role) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    const freshCachedBal = getCachedDashboardBalance(DASHBOARD_BALANCE_TTL_MS, uid);
    const hintBal = freshCachedBal ?? getInstantDashboardBalanceHint(uid);
    const needsBalanceFetch = freshCachedBal === null;
    const needsEmployeesFetch = role === 'director';
    const needsPendingFetch = role === 'admin' || role === 'super_admin';

    if (hintBal !== null) {
      setTotalBalance(hintBal);
      setLoading(false);
    }

    // Hydrate Pending Accounts & Deposit search synchronously from cache (0ms)
    const syncEntries = needsPendingFetch ? getOutletAccountsDocsSync(uid) : null;
    if (syncEntries) {
      const { rows, deposits } = buildAccountSummaries(syncEntries);
      setPendingRows(rows);
      setDepositAccounts(deposits);
      setPendingLoading(false);
    } else if (needsPendingFetch) {
      setPendingLoading(true);
    }

    // Never stall on spinners longer than 900ms even on slow mobile networks
    const maxSpinnerTimer = window.setTimeout(() => {
      if (!cancelled) {
        setLoading(false);
        setPendingLoading(false);
      }
    }, 900);

    // Decoupled fetches so each card updates the instant its own data arrives
    if (needsBalanceFetch) {
      if (hintBal === null) setLoading(true);
      fetchDashboardBalanceDeduplicated(uid)
        .then((computedBalance) => {
          if (!cancelled) setTotalBalance(computedBalance);
        })
        .catch((error) => {
          console.error('Error loading dashboard balance:', error);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }

    if (needsEmployeesFetch) {
      getDocs(collection(db, 'employees'))
        .then((empSnap) => {
          if (!cancelled) {
            const list = empSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
            setEmployees(list);
            writeInstantCache('employees', list, uid);
          }
        })
        .catch((error) => {
          console.error('Error loading employees:', error);
        });
    }

    let unsubAccounts: (() => void) | null = null;
    if (needsPendingFetch) {
      unsubAccounts = subscribeOutletAccounts((entries) => {
        if (cancelled) return;
        const { rows, deposits } = buildAccountSummaries(entries);
        setPendingRows(rows);
        setDepositAccounts(deposits);
        setPendingLoading(false);
      }, uid);

      // Kick off cache-aware read if no synchronous cache existed yet
      if (!syncEntries) {
        getOutletAccountsDocs(false)
          .then((entries) => {
            if (cancelled) return;
            const { rows, deposits } = buildAccountSummaries(entries);
            setPendingRows(rows);
            setDepositAccounts(deposits);
          })
          .catch((error) => {
            console.error('Error loading outlet accounts:', error);
          })
          .finally(() => {
            if (!cancelled) setPendingLoading(false);
          });
      }
    }

    return () => {
      cancelled = true;
      window.clearTimeout(maxSpinnerTimer);
      if (unsubAccounts) unsubAccounts();
    };
  }, [role, authLoading, uid]);

  const pendingTotals = useMemo(
    () =>
      pendingRows.reduce(
        (acc, row) => ({
          pending: acc.pending + row.pending,
          completed: acc.completed + row.completed,
          total: acc.total + row.total,
        }),
        { pending: 0, completed: 0, total: 0 }
      ),
    [pendingRows]
  );

  const handleCopyText = async (value: string, label: string) => {
    const text = value.trim();
    if (!text) return;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error('Clipboard API unavailable');
      }
      toast.success(`${label} copied`);
    } catch {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.left = '-9999px';
        textarea.style.top = '-9999px';
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(textarea);
        if (copied) {
          toast.success(`${label} copied`);
        } else {
          toast.error('Copy failed');
        }
      } catch {
        toast.error('Copy failed');
      }
    }
  };

  const rawDepositSearch = depositSearch.trim();
  const compactDigitsQuery = rawDepositSearch.replace(/[\s-]/g, '');
  const isDigitsSearch = /^\d+$/.test(compactDigitsQuery);
  const isDepositSearchActive = isDigitsSearch
    ? compactDigitsQuery.length >= 4
    : rawDepositSearch.length >= 3;

  const depositSearchMatches = useMemo(() => {
    if (!isDepositSearchActive) return [];

    if (isDigitsSearch) {
      if (compactDigitsQuery.length === 4) {
        const accountSuffixMatches = depositAccounts.filter((acc) =>
          acc.accountNo.replace(/\D/g, '').endsWith(compactDigitsQuery)
        );
        if (accountSuffixMatches.length > 0) return accountSuffixMatches;

        return depositAccounts.filter((acc) => {
          const mobileDigits = acc.mobileNo.replace(/\D/g, '');
          return mobileDigits.length === 11 && mobileDigits.includes(compactDigitsQuery);
        });
      }

      const exactMatches = depositAccounts.filter((acc) => {
        const accDigits = acc.accountNo.replace(/\D/g, '');
        const mobileDigits = acc.mobileNo.replace(/\D/g, '');
        return (
          acc.accountNo === rawDepositSearch ||
          accDigits === compactDigitsQuery ||
          mobileDigits === compactDigitsQuery
        );
      });
      if (exactMatches.length > 0) return exactMatches;

      return depositAccounts.filter((acc) => {
        const accDigits = acc.accountNo.replace(/\D/g, '');
        const mobileDigits = acc.mobileNo.replace(/\D/g, '');
        return (
          accDigits.includes(compactDigitsQuery) ||
          mobileDigits.includes(compactDigitsQuery)
        );
      });
    }

    const q = rawDepositSearch.toLowerCase();
    return depositAccounts.filter(
      (acc) =>
        acc.accountName.toLowerCase().includes(q) ||
        acc.accountNo.toLowerCase().includes(q)
    );
  }, [depositAccounts, isDepositSearchActive, isDigitsSearch, compactDigitsQuery, rawDepositSearch]);

  const visibleDepositMatches = useMemo(
    () => depositSearchMatches.slice(0, 30),
    [depositSearchMatches]
  );

  const sortedEmployees = useMemo(() => {
    const getPriority = (d: string) => {
      if (d === 'Outlet Manager') return 1;
      if (d === 'Operation Manager') return 2;
      if (d === 'Teller') return 3;
      return 4;
    };
    return [...employees].sort((a: any, b: any) => {
      const diff = getPriority(a.designation) - getPriority(b.designation);
      if (diff !== 0) return diff;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
  }, [employees]);

  if (!role && !authLoading) {
    return (
      <div className="max-w-7xl mx-auto space-y-8 pb-24 px-4">
        <div className="text-center space-y-1 py-4">
          <h1 className="text-xl sm:text-2xl font-black leading-tight animate-color-run">
            {appSettings?.companyName || 'Al-Arafah Islami Bank PLC'}
          </h1>
          <h2 className="text-lg font-black animate-color-run">
            {appSettings?.appName || 'SPS Bazar Outlet'}
          </h2>
          <p className="text-xs font-bold uppercase tracking-widest animate-color-run whitespace-pre-wrap">
            {appSettings?.companyAddress || `Kayaria Lanch Ghat, Kayaria, \n Kalkini, Madaripur.`}
          </p>
        </div>

        <div className="bg-white p-8 rounded-[2.5rem] border border-slate-100 shadow-sm">
          <div className="flex flex-col md:flex-row items-center justify-between gap-6">
            <div className="flex items-center gap-4">
              <div className="p-4 bg-emerald-100 text-emerald-600 rounded-2xl">
                <Landmark size={32} />
              </div>
              <div>
                <p className="text-sm font-black text-slate-400 uppercase tracking-widest">{t('totalBalance')}</p>
                <h3 className="text-4xl font-black text-slate-800">
                  {initialHint !== null || !loading ? formatCurrency(totalBalance, language) : '...'}
                </h3>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto space-y-8 pb-24 px-4">
      {(role === 'admin' || role === 'super_admin' || role === 'director') && (
        <>
          <div className="text-center space-y-1 py-4">
            <h1 className="text-xl sm:text-2xl font-black leading-tight animate-color-run">
              {appSettings?.companyName || 'Al-Arafah Islami Bank PLC'}
            </h1>
            <h2 className="text-lg font-black animate-color-run">
              {appSettings?.appName || 'SPS Bazar Outlet'}
            </h2>
            <p className="text-xs font-bold uppercase tracking-widest animate-color-run whitespace-pre-wrap">
              {appSettings?.companyAddress || `Kayaria Lanch Ghat, Kayaria, \n Kalkini, Madaripur.`}
            </p>
          </div>

          <div className="bg-white p-8 rounded-[2.5rem] border border-slate-100 shadow-sm">
            <div className="flex flex-col md:flex-row items-center justify-between gap-6">
              <div className="flex items-center gap-4">
                <div className="p-4 bg-emerald-100 text-emerald-600 rounded-2xl">
                  <Landmark size={32} />
                </div>
                <div>
                  <p className="text-sm font-black text-slate-400 uppercase tracking-widest">{t('totalBalance')}</p>
                  <h3 className="text-4xl font-black text-slate-800">
                    {loading ? '...' : formatCurrency(totalBalance, language)}
                  </h3>
                </div>
              </div>

              <button
                type="button"
                onMouseEnter={() => prefetchRoute('/outlet/generate-routing')}
                onPointerDown={() => prefetchRoute('/outlet/generate-routing')}
                onClick={() => navigate('/outlet/generate-routing')}
                className="w-full md:w-auto inline-flex items-center justify-center gap-2 px-6 py-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-black text-sm shadow-sm transition-colors touch-manipulation whitespace-nowrap"
              >
                <Landmark className="w-4 h-4" />
                <span>Generate Routing</span>
              </button>
            </div>
          </div>
        </>
      )}

      {role === 'director' && (
        <div className="space-y-4">
          <div className="flex items-center gap-3 ml-2">
            <div className="w-2 h-8 bg-purple-500 rounded-full" />
            <h3 className="text-xl font-black text-slate-800 uppercase tracking-tight">
              {t('employeeList')}
            </h3>
          </div>
          <Suspense
            fallback={
              <div className="bg-white p-8 rounded-3xl border border-slate-100 text-center">
                <div className="w-8 h-8 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin mx-auto" />
              </div>
            }
          >
            <EmployeeTable employees={sortedEmployees} role={role} t={t} />
          </Suspense>
        </div>
      )}

      {(role === 'admin' || role === 'super_admin') && (
        <div className="space-y-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={depositSearch}
              onChange={(e) => setDepositSearch(e.target.value)}
              placeholder="Search Deposit account (Name, Mobile or Account No.)"
              className="w-full pl-11 pr-10 py-3.5 bg-white border-2 border-emerald-600 rounded-2xl text-sm font-bold text-slate-900 placeholder:text-slate-400 placeholder:font-medium shadow-sm focus:outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-500/20 transition-colors"
            />
            {depositSearch && (
              <button
                type="button"
                onClick={() => setDepositSearch('')}
                aria-label="Clear search"
                className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {isDepositSearchActive && (
            <div className="bg-white rounded-[2rem] border border-slate-100 shadow-sm overflow-hidden">
              {pendingLoading ? (
                <div className="py-6 text-center text-xs font-bold text-slate-500">
                  Loading Deposit accounts...
                </div>
              ) : depositSearchMatches.length === 0 ? (
                <div className="py-6 text-center text-xs font-bold text-slate-500">
                  No matching Deposit account found.
                </div>
              ) : (
                <>
                  <div className="overflow-x-auto max-h-[50vh] overflow-y-auto">
                    <table className="w-full text-center border-collapse text-xs sm:text-sm min-w-[520px]">
                      <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_#e2e8f0]">
                        <tr className="border-b border-slate-100 text-[11px] font-black uppercase tracking-wider text-black">
                          <th className="py-3 px-4 text-center">Account No.</th>
                          <th className="py-3 px-4 text-center">ACCOUNT NAME</th>
                          <th className="py-3 px-4 text-center">Mobile No.</th>
                          <th className="py-3 px-4 text-center">BAMELCO Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {visibleDepositMatches.map((acc) => (
                          <tr key={acc.accountNo}>
                            <td className="py-3 px-4 font-mono font-black text-slate-900 whitespace-nowrap tabular-nums text-center">
                              <button
                                type="button"
                                onClick={() => handleCopyText(acc.accountNo, 'Account No.')}
                                className="hover:text-emerald-700 hover:underline underline-offset-2 transition-colors cursor-pointer text-center"
                              >
                                {acc.accountNo}
                              </button>
                            </td>
                            <td className="py-3 px-4 font-bold text-slate-800 whitespace-nowrap text-center">
                              {acc.accountName ? (
                                <button
                                  type="button"
                                  onClick={() => handleCopyText(acc.accountName, 'Account Name')}
                                  className="hover:text-emerald-700 hover:underline underline-offset-2 transition-colors cursor-pointer text-center"
                                >
                                  {acc.accountName}
                                </button>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono font-semibold text-slate-700 whitespace-nowrap tabular-nums text-center">
                              {acc.mobileNo ? (
                                <button
                                  type="button"
                                  onClick={() => handleCopyText(acc.mobileNo, 'Mobile No.')}
                                  className="hover:text-emerald-700 hover:underline underline-offset-2 transition-colors cursor-pointer text-center"
                                >
                                  {acc.mobileNo}
                                </button>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="py-3 px-4 text-center whitespace-nowrap">
                              <span
                                className={
                                  acc.bamelcoStatus === 'PENDING'
                                    ? 'font-black text-amber-600 text-xs'
                                    : acc.bamelcoStatus === 'COMPLETED'
                                    ? 'font-black text-emerald-700 text-xs'
                                    : 'font-bold text-slate-400 text-xs'
                                }
                              >
                                {acc.bamelcoStatus || '—'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {depositSearchMatches.length > visibleDepositMatches.length && (
                    <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-100 text-[11px] font-bold text-slate-500 text-center">
                      Showing {visibleDepositMatches.length} of {depositSearchMatches.length} Deposit accounts.
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {(role === 'admin' || role === 'super_admin') && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3 px-2">
            <div className="flex items-center gap-3">
              <div className="w-2 h-8 bg-amber-500 rounded-full" />
              <h3 className="text-xl font-black text-slate-800 uppercase tracking-tight">
                Pending Accounts
              </h3>
            </div>
            <button
              type="button"
              onMouseEnter={() => prefetchRoute('/outlet/bamelco')}
              onPointerDown={() => prefetchRoute('/outlet/bamelco')}
              onClick={() => navigate('/outlet/bamelco')}
              className="inline-flex items-center gap-1 text-xs font-black text-amber-700 hover:text-amber-800 transition-colors whitespace-nowrap"
            >
              <span>Manage</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="bg-white rounded-[2rem] border border-slate-100 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-100 text-[11px] font-black uppercase tracking-wider text-slate-500">
                    <th className="py-3.5 px-5">Category</th>
                    <th className="py-3.5 px-4 text-center">Pending</th>
                    <th className="py-3.5 px-4 text-center">Completed</th>
                    <th className="py-3.5 px-5 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {pendingRows.map((row) => (
                    <tr key={row.category}>
                      <td className="py-3.5 px-5 font-black text-slate-800">
                        {row.category}
                      </td>
                      <td className="py-3.5 px-4 text-center tabular-nums">
                        <span className={row.pending > 0 ? 'font-black text-amber-700' : 'font-bold text-slate-400'}>
                          {pendingLoading ? '...' : row.pending}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-center tabular-nums font-bold text-emerald-700">
                        {pendingLoading ? '...' : row.completed}
                      </td>
                      <td className="py-3.5 px-5 text-right tabular-nums font-bold text-slate-700">
                        {pendingLoading ? '...' : row.total}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-50/80 border-t border-slate-200 text-sm font-black">
                    <td className="py-3.5 px-5 text-slate-900">Total</td>
                    <td className="py-3.5 px-4 text-center tabular-nums text-amber-700">
                      {pendingLoading ? '...' : pendingTotals.pending}
                    </td>
                    <td className="py-3.5 px-4 text-center tabular-nums text-emerald-700">
                      {pendingLoading ? '...' : pendingTotals.completed}
                    </td>
                    <td className="py-3.5 px-5 text-right tabular-nums text-slate-900">
                      {pendingLoading ? '...' : pendingTotals.total}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      )}

      {(role === 'admin' || role === 'super_admin') && (
        <div className="space-y-4">
          <div className="flex items-center gap-3 ml-2">
            <div className="w-2 h-8 bg-indigo-500 rounded-full" />
            <h3 className="text-xl font-black text-slate-800 uppercase tracking-tight">
              {t('quickActions')}
            </h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <button
              type="button"
              onMouseEnter={() => prefetchRoute('/transactions')}
              onPointerDown={() => prefetchRoute('/transactions')}
              onClick={() => navigate('/transactions', { state: { category: 'cash_closing' } })}
              className="p-6 bg-slate-900 text-white rounded-[2rem] font-black flex items-center justify-center hover:bg-black transition-colors shadow-sm touch-manipulation"
            >
              <span>{t('cashManagement')}</span>
            </button>

            <button
              type="button"
              onMouseEnter={() => prefetchRoute('/transactions')}
              onPointerDown={() => prefetchRoute('/transactions')}
              onClick={() => navigate('/transactions', { state: { category: 'general', subType: 'receive' } })}
              className="p-6 bg-emerald-600 text-white rounded-[2rem] font-black flex items-center justify-center hover:bg-emerald-700 transition-colors shadow-sm touch-manipulation"
            >
              <span>{t('receivePayment')}</span>
            </button>

            <button
              type="button"
              onMouseEnter={() => prefetchRoute('/cash-closing')}
              onPointerDown={() => prefetchRoute('/cash-closing')}
              onClick={() => navigate('/cash-closing')}
              className="p-6 bg-indigo-600 text-white rounded-[2rem] font-black flex items-center justify-center hover:bg-indigo-700 transition-colors shadow-sm touch-manipulation"
            >
              <span>{t('cashClosingPage')}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
