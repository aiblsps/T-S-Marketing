import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import {
  db,
  handleFirestoreError,
  isTransientNetworkError,
  OperationType,
} from '../lib/firebase';
import {
  AppSettings,
  AuditLog,
  CashReceipt,
  DispatchRequest,
  PaymentSubmission,
  Shop,
  Transaction,
  TransactionRequest,
  UserInvite,
  UserProfile,
} from '../types';

const DEFAULT_SETTINGS: AppSettings = {
  allowShopkeeperCashView: true,
  allowTarekEditTransactions: false,
  requireTrxId: false,
  updatedBy: '',
};

interface CachedAppSnapshot {
  shops: Shop[];
  transactions: Transaction[];
  cashReceipts: CashReceipt[];
  requests: TransactionRequest[];
  dispatchRequests: DispatchRequest[];
  settings: AppSettings;
}

function readCachedAppData(uid: string | undefined): CachedAppSnapshot | null {
  if (!uid || typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`lenden_cached_data_v1_${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedAppSnapshot>;
    if (!Array.isArray(parsed.shops) || !Array.isArray(parsed.transactions)) {
      return null;
    }
    return {
      shops: parsed.shops,
      transactions: parsed.transactions,
      cashReceipts: Array.isArray(parsed.cashReceipts) ? parsed.cashReceipts : [],
      requests: Array.isArray(parsed.requests) ? parsed.requests : [],
      dispatchRequests: Array.isArray(parsed.dispatchRequests) ? parsed.dispatchRequests : [],
      settings: parsed.settings || DEFAULT_SETTINGS,
    };
  } catch {
    return null;
  }
}

function writeCachedAppData(uid: string, snapshot: CachedAppSnapshot): void {
  if (typeof window === 'undefined') return;
  try {
    // Strip Firestore Timestamp objects cleanly & keep cache compact so localStorage stays fast
    const payload: CachedAppSnapshot = {
      shops: snapshot.shops.slice(0, 150),
      transactions: snapshot.transactions.slice(0, 400),
      cashReceipts: snapshot.cashReceipts.slice(0, 300),
      requests: snapshot.requests.slice(0, 150),
      dispatchRequests: snapshot.dispatchRequests.slice(0, 150),
      settings: snapshot.settings,
    };
    window.localStorage.setItem(`lenden_cached_data_v1_${uid}`, JSON.stringify(payload));
  } catch {
    // Ignore storage quota exceeded errors safely
  }
}

export interface AppDataState {
  shops: Shop[];
  transactions: Transaction[];
  cashReceipts: CashReceipt[];
  requests: TransactionRequest[];
  dispatchRequests: DispatchRequest[];
  paymentSubmissions: PaymentSubmission[];
  auditLogs: AuditLog[];
  users: UserProfile[];
  invites: UserInvite[];
  settings: AppSettings;
  loading: boolean;
}

export function useAppData(profile: UserProfile | null, authReady: boolean): AppDataState {
  const initialCache = useMemo(
    () => readCachedAppData(profile?.status === 'active' ? profile.uid : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profile?.uid, profile?.status]
  );

  const [shops, setShops] = useState<Shop[]>(() => initialCache?.shops || []);
  const [transactions, setTransactions] = useState<Transaction[]>(
    () => initialCache?.transactions || []
  );
  const [cashReceipts, setCashReceipts] = useState<CashReceipt[]>(
    () => initialCache?.cashReceipts || []
  );
  const [rawRequests, setRawRequests] = useState<TransactionRequest[]>(
    () => initialCache?.requests || []
  );
  const [rawDispatchRequests, setRawDispatchRequests] = useState<DispatchRequest[]>(
    () => initialCache?.dispatchRequests || []
  );
  const [paymentSubmissions, setPaymentSubmissions] = useState<PaymentSubmission[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [invites, setInvites] = useState<UserInvite[]>([]);
  const [settings, setSettings] = useState<AppSettings>(
    () => initialCache?.settings || DEFAULT_SETTINGS
  );
  const [loading, setLoading] = useState<boolean>(() => !initialCache && Boolean(profile));
  const [transactionsLoaded, setTransactionsLoaded] = useState<boolean>(() => Boolean(initialCache));

  const saveTimerRef = useRef<number | null>(null);

  const isActive = Boolean(profile && profile.status === 'active');
  const uid = profile?.uid || '';
  const role = profile?.role;
  const shopId = profile?.shopId || '';

  // Hydrate immediately from cache when switching accounts or booting
  useEffect(() => {
    if (!isActive || !uid) {
      setShops([]);
      setTransactions([]);
      setCashReceipts([]);
      setRawRequests([]);
      setRawDispatchRequests([]);
      setPaymentSubmissions([]);
      setAuditLogs([]);
      setUsers([]);
      setInvites([]);
      setTransactionsLoaded(false);
      setLoading(false);
      return;
    }

    const cached = readCachedAppData(uid);
    if (cached) {
      setShops(cached.shops);
      setTransactions(cached.transactions);
      setCashReceipts(cached.cashReceipts);
      setRawRequests(cached.requests);
      setRawDispatchRequests(cached.dispatchRequests);
      setSettings(cached.settings);
      setTransactionsLoaded(true);
      setLoading(false);
    }
  }, [isActive, uid]);

  // Debounced background cache save for instant next-launch boot
  useEffect(() => {
    if (!isActive || !uid || !transactionsLoaded) return;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      writeCachedAppData(uid, {
        shops,
        transactions,
        cashReceipts,
        requests: rawRequests,
        dispatchRequests: rawDispatchRequests,
        settings,
      });
    }, 800);
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [
    isActive,
    uid,
    transactionsLoaded,
    shops,
    transactions,
    cashReceipts,
    rawRequests,
    rawDispatchRequests,
    settings,
  ]);

  // Attach live Firestore listeners once Firebase Auth is confirmed ready
  useEffect(() => {
    if (!isActive || !profile || !authReady) {
      return;
    }

    const hasCache = Boolean(readCachedAppData(profile.uid));
    if (!hasCache) {
      setLoading(true);
    }

    let shopsReady = false;
    let txReady = false;
    const checkLoaded = () => {
      if (shopsReady && txReady) {
        setLoading(false);
      }
    };

    // Never stall on full-screen spinner longer than 900ms even on slow 3G/4G networks
    const maxSpinnerTimer = window.setTimeout(() => {
      setLoading(false);
    }, 900);

    const unsubs: (() => void)[] = [];

    const onListenerError = (err: unknown, op: OperationType, path: string) => {
      if (isTransientNetworkError(err)) return;
      handleFirestoreError(err, op, path);
    };

    // Settings listener (all active roles)
    unsubs.push(
      onSnapshot(
        doc(db, 'settings', 'app_config'),
        (snap) => {
          if (snap.exists()) {
            setSettings(snap.data() as AppSettings);
          } else {
            setSettings(DEFAULT_SETTINGS);
          }
        },
        (err) => onListenerError(err, OperationType.GET, 'settings/app_config')
      )
    );

    if (role === 'shopkeeper') {
      if (!shopId) {
        setTransactionsLoaded(true);
        setLoading(false);
        return () => {
          window.clearTimeout(maxSpinnerTimer);
          unsubs.forEach((u) => u());
        };
      }

      unsubs.push(
        onSnapshot(
          doc(db, 'shops', shopId),
          (snap) => {
            setShops(snap.exists() ? [snap.data() as Shop] : []);
            shopsReady = true;
            checkLoaded();
          },
          (err) => onListenerError(err, OperationType.GET, `shops/${shopId}`)
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'transactions'), where('shopId', '==', shopId)),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as Transaction);
            list.sort((a, b) =>
              `${b.transactionDate} ${b.transactionTime}`.localeCompare(
                `${a.transactionDate} ${a.transactionTime}`
              )
            );
            setTransactions(list);
            setTransactionsLoaded(true);
            txReady = true;
            checkLoaded();
          },
          (err) => onListenerError(err, OperationType.LIST, 'transactions')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'transaction_requests'), where('shopId', '==', shopId)),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as TransactionRequest);
            list.sort((a, b) =>
              `${b.transactionDate} ${b.transactionTime}`.localeCompare(
                `${a.transactionDate} ${a.transactionTime}`
              )
            );
            setRawRequests(list);
          },
          (err) => onListenerError(err, OperationType.LIST, 'transaction_requests')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'dispatch_requests'), where('shopId', '==', shopId)),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as DispatchRequest);
            list.sort((a, b) => {
              const ta = (a.updatedAt as { toMillis?: () => number } | null)?.toMillis?.() ?? 0;
              const tb = (b.updatedAt as { toMillis?: () => number } | null)?.toMillis?.() ?? 0;
              if (tb !== ta) return tb - ta;
              return `${b.requestDate} ${b.requestTime}`.localeCompare(
                `${a.requestDate} ${a.requestTime}`
              );
            });
            setRawDispatchRequests(list);
          },
          (err) => onListenerError(err, OperationType.LIST, 'dispatch_requests')
        )
      );
    } else {
      // Super Admin & Tarek
      unsubs.push(
        onSnapshot(
          collection(db, 'shops'),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as Shop);
            list.sort((a, b) => a.shopName.localeCompare(b.shopName, 'bn'));
            setShops(list);
            shopsReady = true;
            checkLoaded();
          },
          (err) => onListenerError(err, OperationType.LIST, 'shops')
        )
      );

      unsubs.push(
        onSnapshot(
          collection(db, 'transactions'),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as Transaction);
            list.sort((a, b) =>
              `${b.transactionDate} ${b.transactionTime}`.localeCompare(
                `${a.transactionDate} ${a.transactionTime}`
              )
            );
            setTransactions(list);
            setTransactionsLoaded(true);
            txReady = true;
            checkLoaded();
          },
          (err) => onListenerError(err, OperationType.LIST, 'transactions')
        )
      );

      unsubs.push(
        onSnapshot(
          collection(db, 'cash_receipts'),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as CashReceipt);
            list.sort((a, b) =>
              `${b.receiptDate} ${b.receiptTime}`.localeCompare(
                `${a.receiptDate} ${a.receiptTime}`
              )
            );
            setCashReceipts(list);
          },
          (err) => onListenerError(err, OperationType.LIST, 'cash_receipts')
        )
      );

      unsubs.push(
        onSnapshot(
          collection(db, 'transaction_requests'),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as TransactionRequest);
            list.sort((a, b) =>
              `${b.transactionDate} ${b.transactionTime}`.localeCompare(
                `${a.transactionDate} ${a.transactionTime}`
              )
            );
            setRawRequests(list);
          },
          (err) => onListenerError(err, OperationType.LIST, 'transaction_requests')
        )
      );

      unsubs.push(
        onSnapshot(
          collection(db, 'dispatch_requests'),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as DispatchRequest);
            list.sort((a, b) => {
              const ta = (a.updatedAt as { toMillis?: () => number } | null)?.toMillis?.() ?? 0;
              const tb = (b.updatedAt as { toMillis?: () => number } | null)?.toMillis?.() ?? 0;
              if (tb !== ta) return tb - ta;
              return `${b.requestDate} ${b.requestTime}`.localeCompare(
                `${a.requestDate} ${a.requestTime}`
              );
            });
            setRawDispatchRequests(list);
          },
          (err) => onListenerError(err, OperationType.LIST, 'dispatch_requests')
        )
      );

      unsubs.push(
        onSnapshot(
          collection(db, 'payment_submissions'),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as PaymentSubmission);
            list.sort((a, b) =>
              `${b.paymentDate} ${b.paymentTime}`.localeCompare(
                `${a.paymentDate} ${a.paymentTime}`
              )
            );
            setPaymentSubmissions(list);
          },
          (err) => onListenerError(err, OperationType.LIST, 'payment_submissions')
        )
      );

      if (role === 'super_admin' || role === 'tarek') {
        unsubs.push(
          onSnapshot(
            collection(db, 'users'),
            (snap) => {
              const list = snap.docs.map((d) => d.data() as UserProfile);
              list.sort((a, b) => a.name.localeCompare(b.name, 'bn'));
              setUsers(list);
            },
            (err) => onListenerError(err, OperationType.LIST, 'users')
          )
        );

        unsubs.push(
          onSnapshot(
            collection(db, 'audit_logs'),
            (snap) => {
              const list = snap.docs.map((d) => d.data() as AuditLog);
              list.sort((a, b) => {
                const ta = (a.timestamp as { toMillis?: () => number } | null)?.toMillis?.() ?? 0;
                const tb = (b.timestamp as { toMillis?: () => number } | null)?.toMillis?.() ?? 0;
                return tb - ta;
              });
              setAuditLogs(list);
            },
            (err) => onListenerError(err, OperationType.LIST, 'audit_logs')
          )
        );
      }

      if (role === 'super_admin') {
        unsubs.push(
          onSnapshot(
            collection(db, 'invites'),
            (snap) => {
              setInvites(snap.docs.map((d) => d.data() as UserInvite));
            },
            (err) => onListenerError(err, OperationType.LIST, 'invites')
          )
        );
      }
    }

    return () => {
      window.clearTimeout(maxSpinnerTimer);
      unsubs.forEach((u) => u());
    };
  }, [isActive, role, shopId, profile, authReady]);

  // Separate effect for shopkeeper cash_receipts governed by allowShopkeeperCashView
  useEffect(() => {
    if (!isActive || !authReady || role !== 'shopkeeper' || !shopId) return;
    if (!settings.allowShopkeeperCashView) {
      setCashReceipts([]);
      return;
    }

    const unsub = onSnapshot(
      query(collection(db, 'cash_receipts'), where('shopId', '==', shopId)),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as CashReceipt);
        list.sort((a, b) =>
          `${b.receiptDate} ${b.receiptTime}`.localeCompare(
            `${a.receiptDate} ${a.receiptTime}`
          )
        );
        setCashReceipts(list);
      },
      (err) => {
        if (isTransientNetworkError(err)) return;
        handleFirestoreError(err, OperationType.LIST, 'cash_receipts');
      }
    );

    return () => unsub();
  }, [isActive, authReady, role, shopId, settings.allowShopkeeperCashView]);

  // Exclude approved requests whose corresponding transaction was permanently deleted
  const requests = useMemo(() => {
    if (!transactionsLoaded) return rawRequests;
    const liveTransactionIds = new Set(transactions.map((t) => t.transactionId));
    return rawRequests.filter((r) => {
      if (r.status === 'approved' && r.approvedTransactionId) {
        return liveTransactionIds.has(r.approvedTransactionId);
      }
      return true;
    });
  }, [rawRequests, transactions, transactionsLoaded]);

  const dispatchRequests = useMemo(() => {
    if (!transactionsLoaded) return rawDispatchRequests;
    const liveTransactionIds = new Set(transactions.map((t) => t.transactionId));
    return rawDispatchRequests.filter((d) => {
      if (d.status === 'approved' && d.approvedTransactionId) {
        return liveTransactionIds.has(d.approvedTransactionId);
      }
      return true;
    });
  }, [rawDispatchRequests, transactions, transactionsLoaded]);

  return {
    shops,
    transactions,
    cashReceipts,
    requests,
    dispatchRequests,
    paymentSubmissions,
    auditLogs,
    users,
    invites,
    settings,
    loading,
  };
}
