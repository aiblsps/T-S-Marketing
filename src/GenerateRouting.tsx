import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Search, Printer, Download, X, Loader2, ArrowRight } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from './AuthContext';
import { getOutletAccountsDocs } from './lib/accountsCache';
import { cn } from './lib/utils';
import aibAgentLogo from '@/src/assets/aib-agent-logo.webp';

interface RoutingAccount {
  id: string;
  accountNo: string;
  accountName: string;
  mobileNo: string;
  category: string;
  productName: string;
}

const FIXED_BANK_NAME = 'Al-Arafah Islami Bank Plc.';
const FIXED_BRANCH_NAME = 'Agent Banking';
const FIXED_ROUTING_NO = '015270609';
const FIXED_SWIFT_CODE = 'ALARBDDH';

function normalizeDigits(value: string): string {
  return (value || '').replace(/\D/g, '');
}

let cachedLogoDataUrl: string | null = null;
async function getLogoDataUrl(): Promise<string> {
  if (cachedLogoDataUrl) return cachedLogoDataUrl;
  try {
    const res = await fetch(aibAgentLogo);
    if (!res.ok) return aibAgentLogo;
    const blob = await res.blob();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || aibAgentLogo));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    cachedLogoDataUrl = dataUrl;
    return dataUrl;
  } catch {
    return aibAgentLogo;
  }
}

/**
 * Bank security-slip background inspired by the Al-Arafah Islami Bank PLC
 * Agent Banking reference slip, paired with the user's real optimized transparent logo (26 KB WebP).
 */
const RoutingSlipVisual: React.FC<{
  account: RoutingAccount;
  logoSrc: string;
  fixedExportWidth?: boolean;
}> = ({ account, logoSrc, fixedExportWidth = false }) => {
  const patternId = fixedExportWidth ? 'aib-arch-export' : 'aib-arch-preview';
  const displayName = (account.accountName || '').trim().toUpperCase();
  const displayAccountNo = (account.accountNo || '').trim();
  const displayMobile = (account.mobileNo || '').trim();

  return (
    <div
      className={cn(
        'relative overflow-hidden select-text bg-[#f2f6f7] text-[#000000]',
        fixedExportWidth
          ? 'w-[660px]'
          : 'w-full max-w-[660px] border border-[#c9d7d4]'
      )}
      style={{
        fontFamily: "'SolaimanLipi', system-ui, -apple-system, sans-serif",
      }}
    >
      {/* Subtle repeating geometric Islamic arch security pattern */}
      <svg
        aria-hidden="true"
        className="absolute inset-0 w-full h-full pointer-events-none"
        preserveAspectRatio="none"
      >
        <defs>
          <pattern
            id={patternId}
            width="22"
            height="22"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M11 3 C15.2 6.2 17.5 9.8 17.5 14 L17.5 19 L4.5 19 L4.5 14 C4.5 9.8 6.8 6.2 11 3 Z"
              fill="none"
              stroke="#6c8d84"
              strokeOpacity="0.16"
              strokeWidth="0.9"
            />
            <path
              d="M11 7.2 C13.6 9.3 14.8 11.4 14.8 14.2 L14.8 17.2 L7.2 17.2 L7.2 14.2 C7.2 11.4 8.4 9.3 11 7.2 Z"
              fill="#6c8d84"
              fillOpacity="0.06"
            />
          </pattern>
          <linearGradient id={`${patternId}-wash`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#e8f1f2" stopOpacity="0.88" />
            <stop offset="55%" stopColor="#f4f8f8" stopOpacity="0.72" />
            <stop offset="100%" stopColor="#e3eeed" stopOpacity="0.9" />
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${patternId}-wash)`} />
        <rect width="100%" height="100%" fill={`url(#${patternId})`} />
      </svg>

      {/* Main Content — tightly cropped to data height */}
      <div
        className={cn(
          'relative z-10 flex',
          fixedExportWidth
            ? 'flex-row items-center justify-between gap-6 px-8 py-6'
            : 'flex-col sm:flex-row sm:items-center sm:justify-between gap-4 px-5 sm:px-7 py-5'
        )}
      >
        {/* Left: Bold Routing Information (exact requested fields) */}
        <div
          className={cn(
            'font-bold text-black text-left tracking-[0.01em] break-words',
            fixedExportWidth
              ? 'text-[16px] leading-[1.7]'
              : 'text-[14px] sm:text-[15.5px] leading-[1.7]'
          )}
        >
          <div>NAME: {displayName || '—'}</div>
          <div className="tabular-nums">AC NO: {displayAccountNo || '—'}</div>
          <div>Bank Name: {FIXED_BANK_NAME}</div>
          <div>Branch Name: {FIXED_BRANCH_NAME}</div>
          <div className="tabular-nums">Routing No: {FIXED_ROUTING_NO}</div>
          <div>SWIFT CODE -- {FIXED_SWIFT_CODE}</div>
          <div className="tabular-nums">Mobile- {displayMobile || '—'}</div>
        </div>

        {/* Right: User's Real Optimized Logo (26 KB transparent WebP) */}
        <div
          className={cn(
            'shrink-0 flex',
            fixedExportWidth ? 'justify-end' : 'justify-start sm:justify-end'
          )}
        >
          <img
            src={logoSrc}
            alt="Al-Arafah Islami Bank PLC Agent Banking"
            loading={fixedExportWidth ? 'eager' : 'lazy'}
            decoding="async"
            className={cn(
              'object-contain select-none pointer-events-none',
              fixedExportWidth ? 'w-[185px] h-auto' : 'w-[140px] sm:w-[170px] h-auto'
            )}
          />
        </div>
      </div>

      {/* Deep Forest-Green Bottom Band (matches reference slip edge) */}
      <div
        className="relative z-10 h-3 w-full"
        style={{
          background:
            'linear-gradient(90deg, #1b4a38 0%, #245f48 45%, #194534 100%)',
        }}
      >
        <div
          className="absolute inset-0 opacity-20"
          style={{
            backgroundImage:
              'repeating-linear-gradient(45deg, transparent, transparent 4px, rgba(255,255,255,0.22) 4px, rgba(255,255,255,0.22) 5px)',
          }}
        />
      </div>
    </div>
  );
};

export const GenerateRouting: React.FC = () => {
  const { appSettings } = useAuth();

  const [allAccounts, setAllAccounts] = useState<RoutingAccount[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [queryInput, setQueryInput] = useState('');
  const [hasSearched, setHasSearched] = useState(false);
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [results, setResults] = useState<RoutingAccount[]>([]);

  const [selectedAccount, setSelectedAccount] = useState<RoutingAccount | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [exportLogoSrc, setExportLogoSrc] = useState<string>(aibAgentLogo);

  const exportRef = useRef<HTMLDivElement | null>(null);
  const slipSectionRef = useRef<HTMLDivElement | null>(null);

  const loadAccounts = useCallback(async (forceRefresh = false): Promise<RoutingAccount[]> => {
    setLoadingAccounts(true);
    setLoadError(null);
    try {
      const entries = await getOutletAccountsDocs(forceRefresh);
      const parsed: RoutingAccount[] = [];
      for (const d of entries) {
        const data = d.data();
        if (Boolean(data.archived)) continue;
        parsed.push({
          id: d.id,
          accountNo: String(data.accountNo || d.id).trim(),
          accountName: String(data.accountName || '').trim(),
          mobileNo: String(data.mobileNo || '').trim(),
          category: String(data.category || 'Deposit').trim(),
          productName: String(data.productName || '').trim(),
        });
      }
      parsed.sort((a, b) => a.accountName.localeCompare(b.accountName));
      setAllAccounts(parsed);
      setAccountsLoaded(true);
      return parsed;
    } catch (err: any) {
      const msg = err?.message || 'Failed to load accounts.';
      setLoadError(msg);
      throw err;
    } finally {
      setLoadingAccounts(false);
    }
  }, []);

  // Quietly warm accounts cache on mount so clicking Search responds immediately
  useEffect(() => {
    loadAccounts(false).catch(() => {
      // Error surfaced cleanly when user searches or retries
    });
  }, [loadAccounts]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = queryInput.trim();
    if (!raw) {
      setHasSearched(false);
      setSubmittedQuery('');
      setResults([]);
      setSelectedAccount(null);
      toast.info('Please enter a mobile number, name, or account number.');
      return;
    }

    let source = allAccounts;
    if (!accountsLoaded) {
      try {
        source = await loadAccounts(false);
      } catch {
        toast.error('Unable to load accounts. Please try again.');
        return;
      }
    }

    const qLower = raw.toLowerCase();
    const qDigits = normalizeDigits(raw);

    const matched = source.filter((acc) => {
      const isDeposit = acc.category.trim().toLowerCase() === 'deposit';
      const accNoLower = acc.accountNo.toLowerCase();
      const accNameLower = acc.accountName.toLowerCase();
      const accMobDigits = normalizeDigits(acc.mobileNo);
      const accNoDigits = normalizeDigits(acc.accountNo);

      const isExactAccountNo =
        accNoLower === qLower || (qDigits.length >= 6 && accNoDigits === qDigits);
      const isPartialAccountNo =
        accNoLower.includes(qLower) || (qDigits.length >= 3 && accNoDigits.includes(qDigits));
      const isMobileMatch = qDigits.length >= 3 && accMobDigits.includes(qDigits);
      const isNameMatch = accNameLower.includes(qLower);

      // Mobile & name searches return Deposit category accounts only;
      // exact account number search also finds the exact account regardless of category.
      if (isDeposit && (isPartialAccountNo || isMobileMatch || isNameMatch)) {
        return true;
      }
      if (isExactAccountNo) {
        return true;
      }
      return false;
    });

    setSubmittedQuery(raw);
    setHasSearched(true);
    setResults(matched);
    setSelectedAccount(null);
  };

  const handleClearSearch = () => {
    setQueryInput('');
    setSubmittedQuery('');
    setHasSearched(false);
    setResults([]);
    setSelectedAccount(null);
  };

  const handleSelectAccount = (acc: RoutingAccount) => {
    setSelectedAccount(acc);
    window.setTimeout(() => {
      slipSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 40);
  };

  const handlePrint = () => {
    if (!selectedAccount) return;
    window.focus();
    window.print();
  };

  const handleDownloadImage = async () => {
    if (!selectedAccount || !exportRef.current || downloading) return;
    setDownloading(true);
    try {
      const [{ toPng }, dataUrlLogo] = await Promise.all([
        import('html-to-image'),
        getLogoDataUrl(),
      ]);

      // Ensure embedded data-URI logo is painted and decoded before capture
      setExportLogoSrc(dataUrlLogo);
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });

      const imgEl = exportRef.current.querySelector('img');
      if (imgEl && !imgEl.complete) {
        await new Promise<void>((resolve) => {
          imgEl.onload = () => resolve();
          imgEl.onerror = () => resolve();
        });
      }
      if (imgEl && typeof imgEl.decode === 'function') {
        try {
          await imgEl.decode();
        } catch {
          // Proceed even if decode() throws
        }
      }

      if (typeof document !== 'undefined' && (document as any).fonts?.ready) {
        try {
          await (document as any).fonts.ready;
        } catch {
          // Proceed if fonts API throws
        }
      }

      const dataUrl = await toPng(exportRef.current, {
        backgroundColor: '#f2f6f7',
        pixelRatio: 4,
        cacheBust: false,
        style: {
          textRendering: 'geometricPrecision',
        },
      });

      const safeNo = (selectedAccount.accountNo || 'account').replace(/[^a-zA-Z0-9_-]/g, '');
      const link = document.createElement('a');
      link.download = `Routing-${safeNo}.png`;
      link.href = dataUrl;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      toast.success('Routing image downloaded.');
    } catch (err) {
      console.error('Routing image download error:', err);
      toast.error('Failed to download image.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      {/* Flat Page Layout (NO cards, NO modal) — hidden only during print */}
      <div className="max-w-5xl mx-auto space-y-6 pb-24 print:hidden">
        {/* Outlet Header (matches Dashboard styling) */}
        <div className="text-center space-y-1 pt-2">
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

        {/* Modern Search Bar directly on the page */}
        <div className="space-y-2.5 pt-2">
          <h3 className="text-base font-bold text-black text-center sm:text-left">
            Generate Routing
          </h3>
          <form
            onSubmit={handleSearch}
            className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
          >
            <div className="relative flex-1 min-w-0">
              <Search
                className="w-5 h-5 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="Mobile number, name, or account number..."
                aria-label="Search account by mobile number, name, or account number"
                className="w-full h-12 pl-11 pr-10 bg-white border border-slate-300 rounded-xl text-[15px] text-black placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition-colors"
              />
              {queryInput && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-black rounded-lg touch-manipulation"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={loadingAccounts && !accountsLoaded}
              className="h-12 px-7 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 touch-manipulation disabled:opacity-60"
            >
              {loadingAccounts && !accountsLoaded ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Search className="w-4 h-4" />
              )}
              <span>Search</span>
            </button>
          </form>
        </div>

        {/* Error State */}
        {loadError && (
          <div className="py-3 border-t border-b border-red-200 flex items-center justify-between gap-4">
            <p className="text-sm font-medium text-red-700">{loadError}</p>
            <button
              type="button"
              onClick={() => loadAccounts(true).catch(() => {})}
              className="px-4 py-1.5 text-xs font-semibold text-red-700 border border-red-300 rounded-lg hover:bg-red-50 whitespace-nowrap shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        {/* Selected Account Routing Preview — directly on the page (NO modal/card) */}
        {selectedAccount && (
          <div ref={slipSectionRef} className="pt-4 border-t border-slate-200 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h4 className="text-sm font-bold text-black">Routing Information</h4>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handlePrint}
                  title="Print"
                  aria-label="Print routing information"
                  className="w-10 h-10 rounded-lg border border-slate-300 bg-white text-black hover:bg-slate-100 inline-flex items-center justify-center transition-colors touch-manipulation"
                >
                  <Printer className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleDownloadImage}
                  disabled={downloading}
                  title="Download Image"
                  aria-label="Download routing information image"
                  className="w-10 h-10 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center justify-center transition-colors disabled:opacity-60 touch-manipulation"
                >
                  {downloading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedAccount(null)}
                  title="Close"
                  aria-label="Close routing preview"
                  className="w-10 h-10 rounded-lg text-black hover:bg-slate-200 inline-flex items-center justify-center transition-colors touch-manipulation"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <RoutingSlipVisual account={selectedAccount} logoSrc={aibAgentLogo} />
          </div>
        )}

        {/* Search Results directly on the page — hidden when a routing slip is open */}
        {hasSearched && !selectedAccount && (
          <div className="pt-4 border-t border-slate-200 space-y-3">
            <div className="flex items-center justify-between gap-3 text-sm text-black">
              <div className="min-w-0 truncate">
                <span className="font-bold tabular-nums">{results.length}</span>{' '}
                {results.length === 1 ? 'account' : 'accounts'} found for{' '}
                <span className="font-bold">"{submittedQuery}"</span>
              </div>
              <span className="text-xs font-medium text-black whitespace-nowrap shrink-0">
                Deposit accounts
              </span>
            </div>

            {results.length === 0 ? (
              <p className="py-8 text-center text-sm font-medium text-black">
                No matching deposit account found.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-sm text-black">
                  <thead>
                    <tr className="border-t border-b border-slate-400">
                      <th className="py-3 px-2 sm:px-3 text-center font-bold text-black whitespace-nowrap">
                        Account NO.
                      </th>
                      <th className="py-3 px-2 sm:px-3 text-center font-bold text-black">
                        Account Name
                      </th>
                      <th className="py-3 px-2 sm:px-3 text-center font-bold text-black whitespace-nowrap">
                        Mobile No.
                      </th>
                      <th className="py-3 px-2 sm:px-3 text-center font-bold text-black whitespace-nowrap">
                        Action
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 border-b border-slate-300">
                    {results.map((acc) => {
                      const isSelected = selectedAccount?.id === acc.id;
                      return (
                        <tr
                          key={acc.id}
                          className={cn(
                            'transition-colors',
                            isSelected ? 'bg-emerald-50/70' : 'hover:bg-slate-100/70'
                          )}
                        >
                          <td className="py-3 px-2 sm:px-3 text-center text-black font-semibold tabular-nums whitespace-nowrap">
                            {acc.accountNo}
                          </td>
                          <td className="py-3 px-2 sm:px-3 text-center text-black font-medium">
                            {acc.accountName || '—'}
                          </td>
                          <td className="py-3 px-2 sm:px-3 text-center text-black tabular-nums whitespace-nowrap">
                            {acc.mobileNo || '—'}
                          </td>
                          <td className="py-3 px-2 sm:px-3 text-center whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleSelectAccount(acc)}
                              className={cn(
                                'inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 touch-manipulation',
                                isSelected
                                  ? 'bg-emerald-700 text-white'
                                  : 'bg-slate-900 hover:bg-emerald-700 text-white'
                              )}
                            >
                              <span>Routing</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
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

        {/* Off-screen fixed-width capture surface so downloaded PNG is ALWAYS crisp & tightly cropped even on narrow mobile screens */}
        {selectedAccount && (
          <div
            aria-hidden="true"
            className="fixed left-[-99999px] top-0 pointer-events-none"
          >
            <div ref={exportRef}>
              <RoutingSlipVisual
                account={selectedAccount}
                logoSrc={exportLogoSrc}
                fixedExportWidth
              />
            </div>
          </div>
        )}
      </div>

      {/* Print-Only Sheet: A4 Portrait, Top 0.5", Left 1", Right 1", Bottom 1", Top-Left Bold Black */}
      {selectedAccount && (
        <>
          <style media="print">{`@page { size: A4 portrait; margin: 0.5in 1in 1in 1in; }`}</style>
          <div className="routing-print-sheet">
            <div
              style={{
                fontSize: '15pt',
                lineHeight: 1.65,
                fontWeight: 700,
                color: '#000000',
                textAlign: 'left',
                fontFamily: 'system-ui, -apple-system, sans-serif',
              }}
            >
              <div>NAME: {(selectedAccount.accountName || '').trim().toUpperCase()}</div>
              <div>AC NO: {(selectedAccount.accountNo || '').trim()}</div>
              <div>Bank Name: {FIXED_BANK_NAME}</div>
              <div>Branch Name: {FIXED_BRANCH_NAME}</div>
              <div>Routing No: {FIXED_ROUTING_NO}</div>
              <div>SWIFT CODE -- {FIXED_SWIFT_CODE}</div>
              <div>Mobile- {(selectedAccount.mobileNo || '').trim()}</div>
            </div>
          </div>
        </>
      )}
    </>
  );
};
