import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppLoadingScreen } from './components/AppLoadingScreen';
import { CommunicationHubModal } from './components/CommunicationHubModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ExitConfirmModal } from './components/ExitConfirmModal';
import { FloatingCallButton } from './components/FloatingCallButton';
import { Navigation } from './components/Navigation';
import { NotificationsModal, SuperAdminNotifTab } from './components/NotificationsModal';
import { ProfileModal } from './components/ProfileModal';
import { OfflineBanner, ToastBanner, ToastMessage } from './components/ToastBanner';
import { TransactionDetailDrawer } from './components/TransactionDetailDrawer';
import { VoiceCallOverlay } from './components/VoiceCallOverlay';
import { VoucherModal } from './components/VoucherModal';
import { useAppData } from './hooks/useAppData';
import { AuthProvider, useAuth } from './hooks/useAuthContext';
import { isContactOnline, useCommunication } from './hooks/useCommunication';
import { AuditLogsPage } from './pages/AuditLogsPage';
import { CashPage } from './pages/CashPage';
import { DashboardPage } from './pages/DashboardPage';
import { LoginPage } from './pages/LoginPage';
import { ReportsPage } from './pages/ReportsPage';
import { RequestsPage } from './pages/RequestsPage';
import { ShopDetailsPage } from './pages/ShopDetailsPage';
import { ShopsPage } from './pages/ShopsPage';
import { SystemSettingsPage } from './pages/SystemSettingsPage';
import { TarekPaymentPage } from './pages/TarekPaymentPage';
import { TransactionsPage } from './pages/TransactionsPage';
import { UsersPage } from './pages/UsersPage';
import {
  cancelTransaction,
  deleteTransaction,
  markDispatchAdminRead,
  updateTransaction,
} from './services/ledgerService';
import { AppPage, Transaction } from './types';
import {
  confirmAndExitApp,
  installBackButtonBridge,
  useBackHandler,
} from './utils/backNavigation';
import {
  cancelAllNativeRepeatingReminders,
  cancelNativeRepeatingReminders,
  isCapacitorNative,
  REPEAT_REMINDER_INTERVAL_MS,
  requestFirstLaunchNotificationPermission,
  scheduleNativeRepeatingReminders,
  sendAppPopupNotification,
  subscribeNativeNotificationTap,
} from './utils/capacitorBridge';
import { formatTaka, getPaymentMethodLabel, toBanglaDigits } from './utils/format';
import {
  requestNativeBatteryExemptionOnce,
  startNativeBackgroundWatcher,
  stopNativeBackgroundWatcher,
} from './utils/fcmPushBridge';
import { initSafeAreaDetection } from './utils/safeArea';
import { VoucherData } from './utils/voucher';

const AppContent: React.FC = () => {
  const { firebaseUser, profile, authReady, authLoading, logout } = useAuth();
  const isAuthedReady = Boolean(authReady && firebaseUser);
  const data = useAppData(profile, isAuthedReady);

  const [currentPage, setCurrentPage] = useState<AppPage>('dashboard');
  const [pageHistory, setPageHistory] = useState<AppPage[]>([]);
  const [selectedShopFilter, setSelectedShopFilter] = useState<string>('all');
  const [detailShopId, setDetailShopId] = useState<string>('');
  const [selectedTransaction, setSelectedTransaction] = useState<Transaction | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notifInitialTab, setNotifInitialTab] = useState<SuperAdminNotifTab | undefined>(undefined);
  const [notifVoucher, setNotifVoucher] = useState<VoucherData | null>(null);
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);
  const [commHubOpen, setCommHubOpen] = useState(false);
  const [activeChatUid, setActiveChatUid] = useState<string | null>(null);

  const knownAlertKeysRef = useRef<Set<string> | null>(null);
  const activeRemindersRef = useRef<
    Map<
      string,
      {
        notifTitle: string;
        notifBody: string;
        summaryText: string;
        targetPage: AppPage;
        nextReminderAt: number;
      }
    >
  >(new Map());

  const isSuperAdmin = profile?.role === 'super_admin';
  const isTarek = profile?.role === 'tarek';
  const isShopkeeper = profile?.role === 'shopkeeper';

  const notify = useCallback((type: 'success' | 'error' | 'warning', text: string) => {
    const id = Date.now();
    setToast({ id, type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.id === id ? null : prev));
    }, 4500);
  }, []);

  const comm = useCommunication(
    profile,
    isAuthedReady,
    data.users,
    data.shops,
    notify,
    activeChatUid,
    commHubOpen
  );

  const onlineContactCount = useMemo(
    () => comm.contacts.filter((c) => isContactOnline(c, comm.nowTick)).length,
    [comm.contacts, comm.nowTick]
  );

  // Automatic safe-area detection for modern Android phones (e.g., Redmi Note 13 Pro+, Capacitor APK)
  useEffect(() => {
    return initSafeAreaDetection();
  }, []);

  // Ask for notification permission automatically on the very first app open after install
  useEffect(() => {
    void requestFirstLaunchNotificationPermission();
  }, []);

  // Install global mobile back button bridge (Capacitor hardware back + browser popstate sentinel)
  useEffect(() => {
    return installBackButtonBridge(() => {
      setExitConfirmOpen(true);
    });
  }, []);

  // Sync native Android background watcher so calls, chats & requests notify even outside the app
  useEffect(() => {
    if (!isCapacitorNative()) return;
    if (!isAuthedReady || !firebaseUser || !profile || profile.status !== 'active') {
      if (authReady && !firebaseUser) {
        void stopNativeBackgroundWatcher();
      }
      return;
    }

    const watcherProfile = { role: profile.role, shopId: profile.shopId || '' };
    void startNativeBackgroundWatcher(firebaseUser, watcherProfile);

    const batteryTimer = window.setTimeout(() => {
      void requestNativeBatteryExemptionOnce();
    }, 1500);

    // Refresh native ID token periodically while the app is open
    const refreshTimer = window.setInterval(() => {
      void startNativeBackgroundWatcher(firebaseUser, watcherProfile);
    }, 35 * 60 * 1000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void startNativeBackgroundWatcher(firebaseUser, watcherProfile);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearTimeout(batteryTimer);
      window.clearInterval(refreshTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [authReady, isAuthedReady, firebaseUser, profile]);

  const navigateTo = useCallback((nextPage: AppPage) => {
    setCurrentPage((prev) => {
      if (nextPage === prev) return prev;
      if (nextPage === 'dashboard') {
        setPageHistory([]);
      } else {
        setPageHistory((hist) => {
          const updated = hist[hist.length - 1] === prev ? hist : [...hist, prev];
          return updated.slice(-20);
        });
      }
      return nextPage;
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Reset history & notification tracking on user account change
  useEffect(() => {
    setCurrentPage('dashboard');
    setPageHistory([]);
    setNotificationsOpen(false);
    setProfileOpen(false);
    setCommHubOpen(false);
    setActiveChatUid(null);
    setSelectedTransaction(null);
    setNotifVoucher(null);
    knownAlertKeysRef.current = null;
    if (activeRemindersRef.current.size > 0) {
      const prevKeys = Array.from(activeRemindersRef.current.keys());
      activeRemindersRef.current.clear();
      void cancelAllNativeRepeatingReminders(prevKeys);
    }
  }, [profile?.uid]);

  // Native notification tap listener for all active users
  useEffect(() => {
    if (!profile || profile.status !== 'active') return;
    const unsubTap = subscribeNativeNotificationTap(() => {
      setNotificationsOpen(false);
      navigateTo(profile.role === 'tarek' ? 'transactions' : 'requests');
    });
    return () => {
      unsubTap();
    };
  }, [profile, navigateTo]);

  // Real-time multi-role mobile notification watcher (Super Admin, Admin, Shopkeeper):
  // Delivers notifications directly to the phone (Capacitor LocalNotifications / OS Web Notification)
  // without floating any in-app popup over the screen
  useEffect(() => {
    if (!profile || profile.status !== 'active' || data.loading) return;

    type LiveAlertEntry = {
      key: string;
      notifTitle: string;
      notifBody: string;
      summaryText: string;
      targetPage: AppPage;
      markReadDispatchId?: string;
    };

    const currentEntries: LiveAlertEntry[] = [];

    if (isSuperAdmin) {
      // 1. Existing Shopkeeper transaction requests
      data.requests
        .filter((r) => r.status === 'pending')
        .forEach((req) => {
          currentEntries.push({
            key: `req:${req.requestId}`,
            notifTitle: `Send Money Request • ${formatTaka(req.amount)}`,
            notifBody: `${req.shopName} • ${toBanglaDigits(req.customerNumber)} (${getPaymentMethodLabel(req.paymentMethod)})`,
            summaryText: '',
            targetPage: 'requests',
          });
        });

      // 2. Admin dispatch requests waiting for Super Admin forward
      data.dispatchRequests
        .filter((d) => d.status === 'pending_forward')
        .forEach((disp) => {
          currentEntries.push({
            key: `disp_fwd:${disp.dispatchId}`,
            notifTitle: `Send Money Request • ${formatTaka(disp.amount)}`,
            notifBody: `${disp.createdByName} • ${toBanglaDigits(disp.customerNumber)} (${getPaymentMethodLabel(disp.paymentMethod)})`,
            summaryText: '',
            targetPage: 'requests',
          });
        });

      // 3. Shopkeeper submitted sender number waiting for Super Admin approval
      data.dispatchRequests
        .filter((d) => d.status === 'submitted')
        .forEach((disp) => {
          const senderSummary =
            disp.senderSplits && disp.senderSplits.length > 1
              ? `${toBanglaDigits(disp.senderSplits.length)} senders`
              : toBanglaDigits(disp.senderNumber);
          currentEntries.push({
            key: `disp_sub:${disp.dispatchId}`,
            notifTitle: `Approval Needed • ${formatTaka(disp.amount)}`,
            notifBody: `${disp.shopName} • ${senderSummary}`,
            summaryText: '',
            targetPage: 'requests',
          });
        });
    } else if (isShopkeeper) {
      // Forwarded dispatch requests assigned to this specific shop
      data.dispatchRequests
        .filter((d) => d.shopId === profile.shopId && d.status === 'forwarded')
        .forEach((disp) => {
          currentEntries.push({
            key: `shop_fwd:${disp.dispatchId}`,
            notifTitle: `Send Money Request • ${formatTaka(disp.amount)}`,
            notifBody: `${toBanglaDigits(disp.customerNumber)} (${getPaymentMethodLabel(disp.paymentMethod)})`,
            summaryText: '',
            targetPage: 'requests',
          });
        });
    } else if (isTarek) {
      // Approved / Rejected dispatch notifications for Admin's own sent requests
      data.dispatchRequests
        .filter(
          (d) =>
            d.createdBy === profile.uid &&
            (d.status === 'approved' || d.status === 'rejected') &&
            !d.adminNotifiedRead
        )
        .forEach((disp) => {
          const isApproved = disp.status === 'approved';
          currentEntries.push({
            key: `admin_done:${disp.dispatchId}:${disp.status}`,
            notifTitle: isApproved
              ? `Completed • ${formatTaka(disp.amount)}`
              : `Rejected • ${formatTaka(disp.amount)}`,
            notifBody: `${toBanglaDigits(disp.customerNumber)} (${getPaymentMethodLabel(disp.paymentMethod)})${disp.shopName ? ` • ${disp.shopName}` : ''}`,
            summaryText: '',
            targetPage: isApproved ? 'transactions' : 'requests',
            markReadDispatchId: disp.dispatchId,
          });
        });
    }

    const currentKeySet = new Set(currentEntries.map((e) => e.key));

    // Sync 2-minute repeating phone reminders for Super Admin & Shopkeeper ONLY
    const shouldRepeatReminders = isSuperAdmin || isShopkeeper;
    if (shouldRepeatReminders) {
      // Cancel reminders for any request that has been updated/completed
      for (const existingKey of Array.from(activeRemindersRef.current.keys())) {
        if (!currentKeySet.has(existingKey)) {
          activeRemindersRef.current.delete(existingKey);
          void cancelNativeRepeatingReminders(existingKey);
        }
      }

      // Register & schedule 2-minute phone reminders for every currently unresolved actionable item
      const nowMs = Date.now();
      for (const entry of currentEntries) {
        const existing = activeRemindersRef.current.get(entry.key);
        if (!existing) {
          activeRemindersRef.current.set(entry.key, {
            notifTitle: entry.notifTitle,
            notifBody: entry.notifBody,
            summaryText: entry.summaryText,
            targetPage: entry.targetPage,
            nextReminderAt: nowMs + REPEAT_REMINDER_INTERVAL_MS,
          });
          void scheduleNativeRepeatingReminders({
            id: entry.key,
            title: entry.notifTitle,
            body: entry.notifBody,
            summaryText: entry.summaryText,
            page: entry.targetPage,
          });
        } else {
          existing.notifTitle = entry.notifTitle;
          existing.notifBody = entry.notifBody;
          existing.summaryText = entry.summaryText;
          existing.targetPage = entry.targetPage;
        }
      }
    }

    if (knownAlertKeysRef.current === null) {
      knownAlertKeysRef.current = currentKeySet;
      return;
    }

    const newlyArrived = currentEntries.filter((e) => !knownAlertKeysRef.current!.has(e.key));
    knownAlertKeysRef.current = currentKeySet;

    if (newlyArrived.length > 0) {
      for (const entry of newlyArrived) {
        void sendAppPopupNotification(
          {
            id: entry.key,
            title: entry.notifTitle,
            body: entry.notifBody,
            summaryText: entry.summaryText,
            page: entry.targetPage,
          },
          () => {
            if (entry.markReadDispatchId) {
              void markDispatchAdminRead(entry.markReadDispatchId);
            }
            navigateTo(entry.targetPage);
          }
        );
      }
    }
  }, [
    profile,
    isSuperAdmin,
    isTarek,
    isShopkeeper,
    data.loading,
    data.requests,
    data.dispatchRequests,
    navigateTo,
  ]);

  // Foreground 2-minute repeating phone reminder loop for Super Admin & Shopkeeper until resolved
  useEffect(() => {
    if (!profile || profile.status !== 'active' || (!isSuperAdmin && !isShopkeeper)) return;

    const timer = window.setInterval(() => {
      const now = Date.now();
      const dueItems: Array<{
        key: string;
        item: {
          notifTitle: string;
          notifBody: string;
          summaryText: string;
          targetPage: AppPage;
          nextReminderAt: number;
        };
      }> = [];

      activeRemindersRef.current.forEach((item, key) => {
        if (now >= item.nextReminderAt) {
          item.nextReminderAt = now + REPEAT_REMINDER_INTERVAL_MS;
          dueItems.push({ key, item });
        }
      });

      if (dueItems.length === 0) return;

      if (isCapacitorNative()) {
        // Native AlarmManager / LocalNotifications rings on pending_requests_channel_v2 with phone's default tone
        return;
      }

      for (const { key, item } of dueItems) {
        void sendAppPopupNotification(
          {
            id: `${key}_rem_${Math.floor(now / REPEAT_REMINDER_INTERVAL_MS)}`,
            title: item.notifTitle,
            body: item.notifBody,
            page: item.targetPage,
          },
          () => {
            navigateTo(item.targetPage);
          }
        );
      }
    }, 15000);

    return () => {
      window.clearInterval(timer);
    };
  }, [profile, isSuperAdmin, isShopkeeper, navigateTo]);

  const pendingCount = useMemo(() => {
    if (isSuperAdmin) {
      const pendingShopReqs = data.requests.filter((r) => r.status === 'pending').length;
      const pendingDispatches = data.dispatchRequests.filter(
        (d) => d.status === 'pending_forward' || d.status === 'submitted'
      ).length;
      return pendingShopReqs + pendingDispatches;
    }
    if (isTarek && profile) {
      return data.dispatchRequests.filter(
        (d) =>
          d.createdBy === profile.uid &&
          (d.status === 'pending_forward' ||
            d.status === 'forwarded' ||
            d.status === 'submitted')
      ).length;
    }
    if (isShopkeeper && profile) {
      return data.dispatchRequests.filter(
        (d) => d.shopId === profile.shopId && d.status === 'forwarded'
      ).length;
    }
    return 0;
  }, [isSuperAdmin, isTarek, isShopkeeper, profile, data.requests, data.dispatchRequests]);

  const hasUnreadNotifications = Boolean((isSuperAdmin || isTarek) && pendingCount > 0);

  const handleOpenNotifications = () => {
    if (!isSuperAdmin && !isTarek) return;
    setNotifInitialTab(undefined);
    setNotificationsOpen(true);
  };

  // Register back handlers for top-level modals & drawers (priority 90)
  useBackHandler(notifVoucher !== null, () => setNotifVoucher(null), 90);
  useBackHandler(selectedTransaction !== null, () => setSelectedTransaction(null), 90);
  useBackHandler(notificationsOpen, () => setNotificationsOpen(false), 90);
  useBackHandler(profileOpen, () => setProfileOpen(false), 90);

  // Page-level back navigation history (priority 20)
  useBackHandler(
    Boolean(profile && profile.status === 'active' && !data.loading),
    () => {
      if (pageHistory.length > 0) {
        const previousPage = pageHistory[pageHistory.length - 1];
        setPageHistory((hist) => hist.slice(0, -1));
        setCurrentPage(previousPage);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return true;
      }
      if (currentPage !== 'dashboard') {
        setCurrentPage('dashboard');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return true;
      }
      // Already on Home with empty history -> pass through to ExitConfirmModal
      return false;
    },
    20
  );

  if (authLoading) {
    return <AppLoadingScreen message="Verifying account..." />;
  }

  if (!profile || profile.status !== 'active') {
    return (
      <>
        <LoginPage />
        <ExitConfirmModal
          open={exitConfirmOpen}
          onCancel={() => setExitConfirmOpen(false)}
          onConfirmExit={() => {
            setExitConfirmOpen(false);
            confirmAndExitApp();
          }}
        />
      </>
    );
  }

  if (data.loading) {
    return <AppLoadingScreen message="Loading your workspace..." />;
  }

  const safePage: AppPage = (() => {
    if (
      isShopkeeper &&
      ['shops', 'shop_details', 'tarek_payment', 'audit_logs', 'users', 'settings'].includes(
        currentPage
      )
    ) {
      return 'dashboard';
    }
    if (isTarek && currentPage === 'settings') {
      return 'dashboard';
    }
    return currentPage;
  })();

  const handleOpenShopDetails = (shopId: string) => {
    setDetailShopId(shopId);
    navigateTo('shop_details');
  };

  const handleNavigateWithShop = (page: AppPage, shopId: string) => {
    setSelectedShopFilter(shopId);
    navigateTo(page);
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      <ToastBanner toast={toast} onDismiss={() => setToast(null)} />

      <Navigation
        profile={profile}
        currentPage={safePage}
        pendingCount={pendingCount}
        hasUnreadNotifications={hasUnreadNotifications}
        onNavigate={navigateTo}
        onOpenProfile={() => setProfileOpen(true)}
        onOpenNotifications={handleOpenNotifications}
        onLogout={logout}
      />

      <div className="lg:pl-64 pb-[calc(var(--app-bottom-nav-height,70px)+12px)] lg:pb-8 min-h-screen flex flex-col">
        <OfflineBanner />

        {data.loading ? (
          <div className="flex-1 flex items-center justify-center py-16 text-sm text-[#64748B]">
            Loading data...
          </div>
        ) : (
          <main className="flex-1 w-full">
            {safePage === 'dashboard' && (
              <DashboardPage
                profile={profile}
                shops={data.shops}
                users={data.users}
                transactions={data.transactions}
                cashReceipts={data.cashReceipts}
                requests={data.requests}
                dispatchRequests={data.dispatchRequests}
                settings={data.settings}
                selectedShopFilter={selectedShopFilter}
                onShopFilterChange={setSelectedShopFilter}
                onNavigate={navigateTo}
                onOpenShopDetails={handleOpenShopDetails}
                onSelectTransaction={setSelectedTransaction}
                onNotify={notify}
              />
            )}

            {safePage === 'shops' && !isShopkeeper && (
              <ShopsPage
                profile={profile}
                shops={data.shops}
                users={data.users}
                transactions={data.transactions}
                cashReceipts={data.cashReceipts}
                requests={data.requests}
                onOpenShopDetails={handleOpenShopDetails}
                onNotify={notify}
              />
            )}

            {safePage === 'shop_details' && !isShopkeeper && (
              <ShopDetailsPage
                profile={profile}
                shop={data.shops.find((s) => s.shopId === detailShopId)}
                transactions={data.transactions}
                cashReceipts={data.cashReceipts}
                requests={data.requests}
                onBack={() => navigateTo('shops')}
                onNavigateWithShop={handleNavigateWithShop}
                onSelectTransaction={setSelectedTransaction}
                onNotify={notify}
              />
            )}

            {safePage === 'transactions' && (
              <TransactionsPage
                profile={profile}
                shops={data.shops}
                transactions={data.transactions}
                settings={data.settings}
                selectedShopFilter={selectedShopFilter}
                onShopFilterChange={setSelectedShopFilter}
                onSelectTransaction={setSelectedTransaction}
                onNotify={notify}
              />
            )}

            {safePage === 'requests' && (
              <RequestsPage
                profile={profile}
                shops={data.shops}
                requests={data.requests}
                dispatchRequests={data.dispatchRequests}
                settings={data.settings}
                selectedShopFilter={selectedShopFilter}
                onShopFilterChange={setSelectedShopFilter}
                onNotify={notify}
              />
            )}

            {safePage === 'cash' && (
              <CashPage
                profile={profile}
                shops={data.shops}
                cashReceipts={data.cashReceipts}
                settings={data.settings}
                selectedShopFilter={selectedShopFilter}
                onShopFilterChange={setSelectedShopFilter}
                onNotify={notify}
              />
            )}

            {safePage === 'reports' && (
              <ReportsPage
                profile={profile}
                shops={data.shops}
                transactions={data.transactions}
                cashReceipts={data.cashReceipts}
                requests={data.requests}
                settings={data.settings}
                selectedShopFilter={selectedShopFilter}
                onShopFilterChange={setSelectedShopFilter}
              />
            )}

            {safePage === 'tarek_payment' && !isShopkeeper && (
              <TarekPaymentPage
                profile={profile}
                shops={data.shops}
                submissions={data.paymentSubmissions}
                selectedShopFilter={selectedShopFilter}
                onShopFilterChange={setSelectedShopFilter}
                onNotify={notify}
              />
            )}

            {safePage === 'audit_logs' && (isSuperAdmin || isTarek) && (
              <AuditLogsPage
                logs={data.auditLogs}
                shops={data.shops}
                isSuperAdmin={isSuperAdmin}
                onNotify={notify}
              />
            )}

            {safePage === 'users' && (isSuperAdmin || isTarek) && (
              <UsersPage
                profile={profile}
                users={data.users}
                invites={data.invites}
                shops={data.shops}
                onNotify={notify}
              />
            )}

            {safePage === 'settings' && isSuperAdmin && (
              <SystemSettingsPage
                profile={profile}
                settings={data.settings}
                shops={data.shops}
                transactions={data.transactions}
                cashReceipts={data.cashReceipts}
                onNotify={notify}
              />
            )}
          </main>
        )}
      </div>

      <TransactionDetailDrawer
        transaction={selectedTransaction}
        userUid={profile.uid}
        canEdit={isSuperAdmin || (isTarek && data.settings.allowTarekEditTransactions)}
        canCancel={isSuperAdmin}
        canDelete={isSuperAdmin}
        onClose={() => setSelectedTransaction(null)}
        onUpdate={async (trx, updates) => {
          await updateTransaction({ uid: profile.uid, name: profile.name }, trx, updates);
          notify('success', 'Transaction updated successfully.');
          setSelectedTransaction(null);
        }}
        onCancel={async (trx, reason) => {
          await cancelTransaction({ uid: profile.uid, name: profile.name }, trx, reason);
          notify('success', 'Transaction cancelled.');
        }}
        onDelete={async (trx) => {
          await deleteTransaction({ uid: profile.uid, name: profile.name }, trx);
          notify('success', 'Transaction permanently deleted.');
          setSelectedTransaction(null);
        }}
      />

      <ProfileModal
        open={profileOpen}
        profile={profile}
        shopName={
          data.shops.find((s) => s.shopId === profile.shopId)?.shopName || profile.shopName || ''
        }
        onClose={() => setProfileOpen(false)}
        onNotify={notify}
      />

      {(isSuperAdmin || isTarek) && (
        <NotificationsModal
          open={notificationsOpen}
          profile={profile}
          shops={data.shops}
          requests={data.requests}
          dispatchRequests={data.dispatchRequests}
          initialSuperAdminTab={notifInitialTab}
          onClose={() => {
            setNotificationsOpen(false);
            setNotifInitialTab(undefined);
          }}
          onNavigate={navigateTo}
          onNotify={notify}
          onOpenVoucher={setNotifVoucher}
        />
      )}

      <VoucherModal
        data={notifVoucher}
        onClose={() => setNotifVoucher(null)}
        onNotify={notify}
      />

      {/* Floating WhatsApp-style animated & draggable Call & Message button — Home page only */}
      {safePage === 'dashboard' && (
        <FloatingCallButton
          unreadCount={comm.totalUnreadMessages}
          onlineCount={onlineContactCount}
          onClick={() => {
            setActiveChatUid(null);
            setCommHubOpen(true);
          }}
        />
      )}

      <CommunicationHubModal
        open={commHubOpen}
        profile={profile}
        contacts={comm.contacts}
        nowTick={comm.nowTick}
        unreadByContact={comm.unreadByContact}
        lastMessageByContact={comm.lastMessageByContact}
        activeChatUid={activeChatUid}
        onSelectChatUid={setActiveChatUid}
        getThreadMessages={comm.getThreadMessages}
        onSendText={comm.sendText}
        onSendVoice={comm.sendVoice}
        onMarkThreadRead={comm.markThreadRead}
        onDeleteMessages={comm.deleteMessages}
        onStartCall={async (contact) => {
          setActiveChatUid(null);
          setCommHubOpen(false);
          await comm.startCall(contact);
        }}
        onClose={() => {
          setCommHubOpen(false);
          setActiveChatUid(null);
        }}
        onNotify={notify}
      />

      <VoiceCallOverlay
        callState={comm.callState}
        remoteStream={comm.remoteStream}
        onAccept={() => void comm.acceptIncomingCall()}
        onReject={() => void comm.rejectIncomingCall()}
        onEnd={() => void comm.endCurrentCall()}
        onToggleMute={comm.toggleMute}
        onToggleSpeaker={comm.toggleSpeaker}
      />

      <ExitConfirmModal
        open={exitConfirmOpen}
        onCancel={() => setExitConfirmOpen(false)}
        onConfirmExit={() => {
          setExitConfirmOpen(false);
          confirmAndExitApp();
        }}
      />
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <AppContent />
      </AuthProvider>
    </ErrorBoundary>
  );
}
