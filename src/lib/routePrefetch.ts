// Centralized lazy route loaders & idle/intent prefetch helpers
// so clicking any menu item or quick action opens immediately without a spinner.

type ModuleLoader = () => Promise<unknown>;

export const routeLoaders = {
  '/transactions': () => import('../Transactions'),
  '/cash-closing': () => import('../CashClosing'),
  '/reports': () => import('../Reports'),
  '/users': () => import('../UserManagement'),
  '/profile': () => import('../Profile'),
  '/transaction-report': () => import('../TransactionReport'),
  '/outlets': () => import('../Outlets'),
  '/employees': () => import('../Employee'),
  '/landlords': () => import('../Landlords'),
  '/rental-agreements': () => import('../RentalAgreements'),
  '/rent-payments': () => import('../RentPayments'),
  '/outlet/add-account': () => import('../AddAccount'),
  '/outlet/account-list': () => import('../AccountList'),
  '/outlet/bamelco': () => import('../BamelcoManagement'),
  '/outlet/generate-bamelco-report': () => import('../GenerateBamelcoReport'),
  '/outlet/generate-routing': () => import('../GenerateRouting'),
  '/daily-report': () => import('../ViewDailyReport'),
} satisfies Record<string, ModuleLoader>;

const prefetched = new Set<string>();

export function prefetchRoute(path?: string): void {
  if (!path || prefetched.has(path)) return;
  const loader = (routeLoaders as Record<string, ModuleLoader>)[path];
  if (!loader) return;
  prefetched.add(path);
  loader().catch(() => {
    // Allow retry if network failed temporarily
    prefetched.delete(path);
  });
}

const LOGIN_WARM_ROUTES: string[] = [
  '/transactions',
  '/reports',
  '/cash-closing',
  '/daily-report',
  '/users',
];

const PREFETCH_BATCHES: string[][] = [
  ['/transactions', '/reports', '/cash-closing', '/daily-report', '/users', '/profile'],
  ['/outlet/account-list', '/outlet/bamelco', '/outlet/generate-bamelco-report', '/outlet/generate-routing', '/outlet/add-account', '/employees'],
  ['/landlords', '/rental-agreements', '/rent-payments', '/outlets', '/transaction-report'],
];

/**
 * Quietly warms the most-used route chunks while the user is on the Login screen
 * so opening pages right after sign-in feels instantaneous.
 */
export function prefetchLoginWarmRoutes(): () => void {
  const timerId = window.setTimeout(() => {
    LOGIN_WARM_ROUTES.forEach((path) => prefetchRoute(path));
  }, 500);
  return () => window.clearTimeout(timerId);
}

/**
 * Preloads all commonly visited menu routes in fast parallel batches after login
 * so navigating from the menu bar feels instantaneous.
 */
export function prefetchPrimaryRoutes(): () => void {
  let cancelled = false;
  const timers: number[] = [];

  const delays = [120, 650, 1400];
  PREFETCH_BATCHES.forEach((batch, idx) => {
    const t = window.setTimeout(() => {
      if (cancelled) return;
      batch.forEach((path) => prefetchRoute(path));
    }, delays[idx] ?? 1500);
    timers.push(t);
  });

  return () => {
    cancelled = true;
    timers.forEach((t) => window.clearTimeout(t));
  };
}
