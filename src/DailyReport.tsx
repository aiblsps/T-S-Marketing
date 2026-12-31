import React, { useState, useEffect } from 'react';
import { collection, query, where, getDocs, writeBatch } from 'firebase/firestore';
import { db } from './firebase';
import { useAuth } from './AuthContext';
import { useApp } from './App';
import { CheckCircle2, AlertTriangle, Trash2 } from 'lucide-react';
import { formatCurrency, formatDate, toBengaliNumber, getLocalDateString } from './lib/utils';
import { readInstantCache, writeInstantCache } from './lib/instantCache';

interface DailySummaryRecord {
  date: string;
  previousTotal: number;
  receive: number;
  profit: number;
  payment: number;
  expense: number;
  lastBalance: number;
}

export const DailyReport = ({ date: propDate }: { date?: string; viewOnly?: boolean }) => {
  const { t, language } = useApp();
  const { role, user: currentUser, appSettings } = useAuth();
  const uid = currentUser?.uid ?? null;
  const date = propDate || getLocalDateString();

  const initialCache = readInstantCache<{ summary: DailySummaryRecord | null; hasSavedSummary: boolean }>(`daily_${date}`, uid);
  const [loading, setLoading] = useState(!initialCache);
  const [deleting, setDeleting] = useState(false);
  const [summary, setSummary] = useState<DailySummaryRecord | null>(initialCache?.summary ?? null);
  const [hasSavedSummary, setHasSavedSummary] = useState<boolean>(initialCache?.hasSavedSummary ?? false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (role !== 'super_admin' && role !== 'admin' && role !== 'director') {
      setLoading(false);
      return;
    }

    let cancelled = false;
    const cacheKey = `daily_${date}`;
    const cached = readInstantCache<{ summary: DailySummaryRecord | null; hasSavedSummary: boolean }>(cacheKey, uid);
    if (cached) {
      setSummary(cached.summary);
      setHasSavedSummary(cached.hasSavedSummary);
      setLoading(false);
    } else {
      setLoading(true);
    }

    const maxTimer = window.setTimeout(() => {
      if (!cancelled) setLoading(false);
    }, 900);

    const loadReport = async () => {
      setFeedback(null);
      try {
        const [summarySnap, closingSnap] = await Promise.all([
          getDocs(query(collection(db, 'daily_summaries'), where('date', '==', date))),
          getDocs(query(collection(db, 'cash_closings'), where('date', '==', date))),
        ]);
        if (cancelled) return;

        if (!summarySnap.empty) {
          const d = summarySnap.docs[0].data() as any;
          const nextSummary: DailySummaryRecord = {
            date: d.date || date,
            previousTotal: d.previous_days_cash_mother ?? d.previousDaysCashMother ?? 0,
            receive: d.today_receive ?? d.todayTotalReceive ?? 0,
            profit: d.today_profit ?? d.todayTotalProfit ?? 0,
            payment: d.today_payment ?? d.todayTotalPayment ?? 0,
            expense: d.today_expense ?? d.todayTotalExpense ?? 0,
            lastBalance: d.today_last_balance ?? d.todayLastBalance ?? 0,
          };
          setSummary(nextSummary);
          setHasSavedSummary(true);
          writeInstantCache(cacheKey, { summary: nextSummary, hasSavedSummary: true }, uid);
        } else if (!closingSnap.empty) {
          const c = closingSnap.docs[0].data() as any;
          const nextSummary: DailySummaryRecord = {
            date: c.date || date,
            previousTotal: c.previousDaysCashMother || 0,
            receive: c.todayTotalReceive || 0,
            profit: c.todayTotalProfit || 0,
            payment: c.todayTotalPayment || 0,
            expense: c.todayTotalExpense || 0,
            lastBalance: c.todayLastBalance || 0,
          };
          setSummary(nextSummary);
          setHasSavedSummary(false);
          writeInstantCache(cacheKey, { summary: nextSummary, hasSavedSummary: false }, uid);
        } else {
          setSummary(null);
          setHasSavedSummary(false);
          writeInstantCache(cacheKey, { summary: null, hasSavedSummary: false }, uid);
        }
      } catch (error) {
        console.error('Error loading daily report:', error);
        if (!cancelled) {
          setSummary(null);
          setFeedback({ type: 'error', text: 'Failed to load report.' });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadReport();
    return () => {
      cancelled = true;
      window.clearTimeout(maxTimer);
    };
  }, [role, date, uid]);

  const handleDelete = async () => {
    if (!window.confirm('Are you sure you want to delete this saved daily report?')) return;

    setDeleting(true);
    setFeedback(null);
    try {
      const snap = await getDocs(
        query(collection(db, 'daily_summaries'), where('date', '==', date))
      );
      const batch = writeBatch(db);
      snap.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      setHasSavedSummary(false);
      setSummary(null);
      setFeedback({ type: 'success', text: 'Saved report deleted successfully.' });
    } catch (error) {
      console.error('Error deleting report:', error);
      setFeedback({ type: 'error', text: 'Error deleting report.' });
    } finally {
      setDeleting(false);
    }
  };

  if (role !== 'super_admin' && role !== 'admin' && role !== 'director') {
    return <div className="p-8 text-center font-bold text-slate-500">{t('noPermission')}</div>;
  }

  return (
    <div className="space-y-6 pb-20">
      {feedback && (
        <div
          className={`max-w-md mx-auto p-3.5 rounded-xl border text-sm font-bold flex items-center gap-2 no-print ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
              : 'bg-rose-50 border-rose-200 text-rose-700'
          }`}
        >
          {feedback.type === 'success' ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
          <span>{feedback.text}</span>
        </div>
      )}

      {loading ? (
        <div className="bg-white p-10 rounded-[2rem] border border-slate-100 text-center">
          <div className="w-8 h-8 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin mx-auto" />
        </div>
      ) : !summary ? (
        <div className="bg-white p-10 rounded-[2rem] border border-slate-100 text-center space-y-2">
          <p className="text-slate-600 font-bold">No Daily Report found for this date.</p>
          <p className="text-xs font-semibold text-slate-400">
            Daily Report is saved automatically when Cash Closing is completed.
          </p>
        </div>
      ) : (
        <div className="max-w-md mx-auto space-y-6">
          <div className="text-center space-y-1 pb-4 border-b border-slate-200">
            <h1 className="text-xl sm:text-2xl font-black leading-tight tracking-tight animate-color-run">
              {appSettings?.companyName || 'Al-Arafah Islami Bank PLC'}
            </h1>
            <h2 className="text-lg font-black animate-color-run">
              {appSettings?.appName || 'SPS Bazar Outlet'}
            </h2>
            <p className="text-xs font-bold uppercase tracking-widest animate-color-run whitespace-pre-wrap">
              {appSettings?.companyAddress || `Kayaria Lanch Ghat, Kayaria, \n Kalkini, Madaripur.`}
            </p>
            <h3 className="text-lg font-black text-slate-800 pt-2 uppercase tracking-widest">
              {t('dailyReport')}
            </h3>
            <p className="text-slate-500 font-bold">
              {toBengaliNumber(formatDate(date, language), language)}
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex justify-between items-center p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <span className="font-bold text-slate-700">Previous Days (Cash + Mother)</span>
              <span className="font-bold text-slate-900">
                {formatCurrency(summary.previousTotal, language)}
              </span>
            </div>

            <div className="flex justify-between items-center p-3 bg-emerald-50/50 border border-emerald-100 rounded-lg">
              <span className="font-bold text-emerald-700">{t('todayTotalReceive')}</span>
              <span className="font-bold text-emerald-700">
                {formatCurrency(summary.receive, language)}
              </span>
            </div>

            <div className="flex justify-between items-center p-3 bg-emerald-50/50 border border-emerald-100 rounded-lg">
              <span className="font-bold text-emerald-700">{t('todayProfitReceive')}</span>
              <span className="font-bold text-emerald-700">
                {formatCurrency(summary.profit, language)}
              </span>
            </div>

            <div className="flex justify-between items-center p-3 bg-rose-50/50 border border-rose-100 rounded-lg">
              <span className="font-bold text-rose-700">{t('todayTotalPayment')}</span>
              <span className="font-bold text-rose-700">
                {formatCurrency(summary.payment, language)}
              </span>
            </div>

            <div className="flex justify-between items-center p-3 bg-amber-50/50 border border-amber-100 rounded-lg">
              <span className="font-bold text-amber-700">{t('todayTotalExpense')}</span>
              <span className="font-bold text-amber-700">
                {formatCurrency(summary.expense, language)}
              </span>
            </div>

            <div className="flex justify-between items-center p-4 bg-slate-900 rounded-xl shadow-sm mt-4">
              <span className="font-black text-white">{t('todayLastBalance')}</span>
              <span className="font-black text-emerald-400 text-lg">
                {formatCurrency(summary.lastBalance, language)}
              </span>
            </div>
          </div>

          {hasSavedSummary && role === 'super_admin' && (
            <div className="mt-6 no-print">
              <button
                onClick={handleDelete}
                disabled={deleting}
                className="w-full py-3.5 bg-rose-50 text-rose-600 border border-rose-200 font-black rounded-xl hover:bg-rose-100 transition-colors flex items-center justify-center gap-2"
              >
                {deleting ? (
                  <div className="w-5 h-5 border-2 border-rose-300 border-t-rose-600 rounded-full animate-spin" />
                ) : (
                  <Trash2 size={18} />
                )}
                Delete Saved Report
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
