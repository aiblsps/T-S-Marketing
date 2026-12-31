import React, { useState, useMemo, useCallback, createContext, useContext, lazy, Suspense, Component } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { User as FirebaseUser } from 'firebase/auth';
import { UserProfile, Language, AppSettings } from './types';
import { translations } from './translations';
import { Toaster } from 'sonner';
import { Layout } from './Layout';
import { useAuth } from './AuthContext';
import { Login } from './Login';
import { Dashboard } from './Dashboard';
import { routeLoaders } from './lib/routePrefetch';

// Lazy-load secondary & heavyweight pages so initial login/dashboard paint is instant
const Transactions = lazy(() => routeLoaders['/transactions']().then((m) => ({ default: m.Transactions })));
const CashClosing = lazy(() => routeLoaders['/cash-closing']().then((m) => ({ default: m.CashClosing })));
const Reports = lazy(() => routeLoaders['/reports']().then((m) => ({ default: m.Reports })));
const Admin = lazy(() => routeLoaders['/users']().then((m) => ({ default: m.UserManagement })));
const Profile = lazy(() => routeLoaders['/profile']().then((m) => ({ default: m.Profile })));
const TransactionReport = lazy(() => routeLoaders['/transaction-report']().then((m) => ({ default: m.TransactionReport })));
const Outlets = lazy(() => routeLoaders['/outlets']().then((m) => ({ default: m.Outlets })));
const Employee = lazy(() => routeLoaders['/employees']().then((m) => ({ default: m.Employee })));
const Landlords = lazy(() => routeLoaders['/landlords']().then((m) => ({ default: m.Landlords })));
const RentalAgreements = lazy(() => routeLoaders['/rental-agreements']().then((m) => ({ default: m.RentalAgreements })));
const RentPayments = lazy(() => routeLoaders['/rent-payments']().then((m) => ({ default: m.RentPayments })));
const AddAccount = lazy(() => routeLoaders['/outlet/add-account']().then((m) => ({ default: m.AddAccount })));
const AccountList = lazy(() => routeLoaders['/outlet/account-list']().then((m) => ({ default: m.AccountList })));
const BamelcoManagement = lazy(() => routeLoaders['/outlet/bamelco']().then((m) => ({ default: m.BamelcoManagement })));
const GenerateBamelcoReport = lazy(() => routeLoaders['/outlet/generate-bamelco-report']().then((m) => ({ default: m.GenerateBamelcoReport })));
const GenerateRouting = lazy(() => routeLoaders['/outlet/generate-routing']().then((m) => ({ default: m.GenerateRouting })));
const ViewDailyReport = lazy(() => routeLoaders['/daily-report']().then((m) => ({ default: m.ViewDailyReport })));

interface AppContextType {
  user: FirebaseUser | null;
  profile: UserProfile | null;
  loading: boolean;
  language: Language;
  setLanguage: (lang: Language) => void;
  t: (key: string) => string;
  settings: AppSettings | null;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used within AppProvider');
  return context;
};

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class AppErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  declare props: Readonly<ErrorBoundaryProps>;
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown) {
    console.error('Unhandled UI error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex flex-col items-center justify-center min-h-[60vh] p-6 text-center">
          <p className="text-slate-700 font-bold mb-4">Something went wrong loading this page.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-5 py-2.5 bg-emerald-600 text-white font-bold rounded-xl"
          >
            Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const PageLoader = () => (
  <div className="flex items-center justify-center min-h-[40vh]">
    <div className="animate-spin rounded-full h-9 w-9 border-b-2 border-emerald-600" />
  </div>
);

export default function App() {
  const { user, loading, appSettings } = useAuth();
  const [language] = useState<Language>('en');

  const translate = useCallback((key: string) => {
    return translations['en'][key as keyof (typeof translations)['en']] || key;
  }, []);

  const appContextValue = useMemo<AppContextType>(
    () => ({
      user: user as any,
      profile: null,
      loading,
      language,
      setLanguage: () => {},
      t: translate,
      settings: appSettings as AppSettings,
    }),
    [user, loading, language, translate, appSettings]
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen bg-slate-50">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-emerald-600" />
      </div>
    );
  }

  return (
    <AppContext.Provider value={appContextValue}>
      <Router>
        <Toaster position="top-right" richColors />
        <AppErrorBoundary>
          <Suspense fallback={<PageLoader />}>
            <Routes>
              <Route path="/login" element={!user ? <Login /> : <Navigate to="/" replace />} />
              <Route element={user ? <Layout /> : <Navigate to="/login" replace />}>
                <Route path="/" element={<Dashboard />} />
                <Route path="/transactions" element={<Transactions />} />
                <Route path="/cash-closing" element={<CashClosing />} />
                <Route path="/reports" element={<Reports />} />
                <Route path="/users" element={<Admin />} />
                <Route path="/profile" element={<Profile />} />
                <Route path="/transaction-report" element={<TransactionReport />} />
                <Route path="/outlets" element={<Outlets />} />
                <Route path="/employees" element={<Employee />} />
                <Route path="/landlords" element={<Landlords />} />
                <Route path="/rental-agreements" element={<RentalAgreements />} />
                <Route path="/rent-payments" element={<RentPayments />} />
                <Route path="/outlet/add-account" element={<AddAccount />} />
                <Route path="/outlet/account-list" element={<AccountList />} />
                <Route path="/outlet/bamelco" element={<BamelcoManagement />} />
                <Route path="/outlet/generate-bamelco-report" element={<GenerateBamelcoReport />} />
                <Route path="/outlet/generate-routing" element={<GenerateRouting />} />
                <Route path="/daily-report" element={<ViewDailyReport />} />
              </Route>
            </Routes>
          </Suspense>
        </AppErrorBoundary>
      </Router>
    </AppContext.Provider>
  );
}
