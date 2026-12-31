import React, { useState, useEffect, useMemo, Suspense } from 'react';
import { useNavigate, useLocation, Outlet } from 'react-router-dom';
import { enableTableDragScroll } from './lib/tableScroll';
import {
  LayoutDashboard,
  Users,
  UserCircle,
  Receipt,
  LogOut,
  Menu,
  X,
  FileText,
  PieChart,
  ChevronRight,
  ChevronDown,
  Shield,
  ArrowLeft,
  Store,
  FileSignature,
  Banknote,
  Building2,
  UserPlus,
  List,
  ClipboardCheck,
  FileSpreadsheet,
  Landmark,
} from 'lucide-react';
import { cn } from './lib/utils';
import { useAuth } from './AuthContext';
import { useApp } from './App';
import myLogo from '@/src/assets/logo.webp';
import { prefetchRoute, prefetchPrimaryRoutes } from './lib/routePrefetch';
import { prefetchOutletAccounts } from './lib/accountsCache';

type SubMenuItem = {
  icon: React.ElementType;
  label: string;
  path: string;
  roles: string[];
};

type MenuItem = {
  icon: React.ElementType;
  label: string;
  path?: string;
  roles: string[];
  subItems?: SubMenuItem[];
};

export const Layout: React.FC = () => {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const { user, role, roleLoading, logout, appSettings } = useAuth();
  const { t } = useApp();
  const navigate = useNavigate();
  const location = useLocation();

  const isDashboard = location.pathname === '/' || location.pathname === '/dashboard';

  const menuItems = useMemo<MenuItem[]>(
    () => [
      { icon: LayoutDashboard, label: t('dashboard'), path: '/', roles: ['director', 'admin', 'super_admin'] },
      { icon: PieChart, label: t('reports'), path: '/reports', roles: ['director', 'admin', 'super_admin'] },
      { icon: Receipt, label: t('transactions'), path: '/transactions', roles: ['admin', 'super_admin'] },
      { icon: FileText, label: t('dailyReport'), path: '/daily-report', roles: ['director', 'admin', 'super_admin'] },
      { icon: Users, label: t('employee'), path: '/employees', roles: ['director', 'admin', 'super_admin'] },
      {
        icon: Store,
        label: 'Outlet',
        roles: ['director', 'admin', 'super_admin'],
        subItems: [
          { icon: UserPlus, label: 'Add Account', path: '/outlet/add-account', roles: ['admin', 'super_admin'] },
          { icon: List, label: 'Account List', path: '/outlet/account-list', roles: ['director', 'admin', 'super_admin'] },
          { icon: ClipboardCheck, label: 'BAMELCO Management', path: '/outlet/bamelco', roles: ['director', 'admin', 'super_admin'] },
          { icon: FileSpreadsheet, label: 'Generate BAMELCO Report', path: '/outlet/generate-bamelco-report', roles: ['director', 'admin', 'super_admin'] },
          { icon: Landmark, label: 'Generate Routing', path: '/outlet/generate-routing', roles: ['director', 'admin', 'super_admin'] },
        ],
      },
      {
        icon: Building2,
        label: 'Property Management',
        roles: ['director', 'admin', 'super_admin'],
        subItems: [
          { icon: Store, label: 'Landlord', path: '/landlords', roles: ['director', 'admin', 'super_admin'] },
          { icon: FileSignature, label: 'Rental Agreement', path: '/rental-agreements', roles: ['director', 'admin', 'super_admin'] },
          { icon: Banknote, label: 'Rent Payment', path: '/rent-payments', roles: ['director', 'admin', 'super_admin'] },
        ],
      },
      { icon: Shield, label: t('userManagement'), path: '/users', roles: ['super_admin'] },
    ],
    [t]
  );

  const [openSubMenus, setOpenSubMenus] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    menuItems.forEach((item) => {
      if (item.subItems?.some((sub) => sub.path === location.pathname)) {
        initial[item.label] = true;
      }
    });
    return initial;
  });

  useEffect(() => {
    for (const item of menuItems) {
      if (item.subItems?.some((sub) => sub.path === location.pathname)) {
        setOpenSubMenus((prev) => (prev[item.label] ? prev : { ...prev, [item.label]: true }));
      }
    }
  }, [location.pathname, menuItems]);

  // Close mobile drawer automatically on route change
  useEffect(() => {
    setIsMenuOpen(false);
  }, [location.pathname]);

  // Quietly preload primary routes during browser idle time after login
  useEffect(() => {
    return prefetchPrimaryRoutes();
  }, []);

  // Enable horizontal drag-to-scroll from anywhere inside all tables
  useEffect(() => {
    return enableTableDragScroll();
  }, []);

  const toggleSubMenu = (label: string) => {
    setOpenSubMenus((prev) => {
      const nextOpen = !prev[label];
      if (nextOpen && label === 'Outlet') {
        prefetchOutletAccounts();
      }
      return { ...prev, [label]: nextOpen };
    });
  };

  const filteredMenuItems = useMemo(
    () =>
      menuItems
        .filter((item) => item.roles.includes(role as any))
        .map((item) =>
          item.subItems
            ? { ...item, subItems: item.subItems.filter((sub) => sub.roles.includes(role as any)) }
            : item
        ),
    [menuItems, role]
  );

  const flatFilteredItems = useMemo(
    () => filteredMenuItems.flatMap<Pick<MenuItem, 'label' | 'path'>>((item) => (item.subItems ? item.subItems : [item])),
    [filteredMenuItems]
  );

  const currentPageLabel =
    flatFilteredItems.find((i) => i.path === location.pathname)?.label || t('profile');

  const bottomNavItems = useMemo(
    () => filteredMenuItems.filter((i) => !!i.path).slice(0, 4),
    [filteredMenuItems]
  );

  const handleLogout = async () => {
    try {
      await logout();
      navigate('/login');
    } catch (error) {
      console.error('Logout failed:', error);
    }
  };

  const renderMenuList = (isMobile = false) => {
    if (roleLoading && filteredMenuItems.length === 0) {
      return (
        <div className="space-y-2 py-2" aria-hidden="true">
          {[1, 2, 3, 4, 5].map((n) => (
            <div key={n} className="h-11 rounded-xl bg-slate-100 animate-pulse" />
          ))}
        </div>
      );
    }
    return filteredMenuItems.map((item) => {
      const Icon = item.icon;
      if (item.subItems) {
        const isChildActive = item.subItems.some((sub) => location.pathname === sub.path);
        const isOpen = !!openSubMenus[item.label];
        return (
          <div key={item.label} className="space-y-1">
            <button
              type="button"
              onMouseEnter={() => {
                if (item.label === 'Outlet') prefetchOutletAccounts();
                item.subItems?.forEach((sub) => prefetchRoute(sub.path));
              }}
              onPointerDown={() => {
                if (item.label === 'Outlet') prefetchOutletAccounts();
              }}
              onClick={() => toggleSubMenu(item.label)}
              className={cn(
                'w-full flex items-center justify-between px-4 py-3 rounded-xl transition-colors group touch-manipulation',
                isChildActive ? 'bg-emerald-50 text-emerald-600 font-semibold' : 'text-slate-600 hover:bg-slate-50'
              )}
            >
              <div className="flex items-center gap-3 min-w-0">
                <Icon
                  className={cn(
                    'w-5 h-5 shrink-0',
                    isChildActive ? 'text-emerald-600' : 'text-slate-400 group-hover:text-emerald-500'
                  )}
                />
                <span className="truncate">{item.label}</span>
              </div>
              {isOpen ? (
                <ChevronDown className="w-4 h-4 shrink-0 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 shrink-0 text-slate-400" />
              )}
            </button>
            {isOpen && (
              <div className={cn('py-1 space-y-0.5 border-l-2 border-slate-100', isMobile ? 'ml-2 pl-2 pr-0' : 'ml-3 pl-2.5 pr-1')}>
                {item.subItems.map((sub) => {
                  const SubIcon = sub.icon;
                  const isSubActive = location.pathname === sub.path;
                  return (
                    <button
                      key={sub.path}
                      type="button"
                      onMouseEnter={() => {
                        prefetchRoute(sub.path);
                        if (sub.path.startsWith('/outlet/')) prefetchOutletAccounts();
                      }}
                      onPointerDown={() => {
                        prefetchRoute(sub.path);
                        if (sub.path.startsWith('/outlet/')) prefetchOutletAccounts();
                      }}
                      onClick={() => {
                        if (isMobile) setIsMenuOpen(false);
                        navigate(sub.path);
                      }}
                      className={cn(
                        'w-full flex items-center gap-2 px-2 py-2.5 rounded-xl text-[13px] text-left transition-colors group touch-manipulation',
                        isSubActive ? 'bg-emerald-50 text-emerald-600 font-semibold' : 'text-slate-600 hover:bg-slate-50'
                      )}
                    >
                      <SubIcon
                        className={cn(
                          'w-4 h-4 shrink-0',
                          isSubActive ? 'text-emerald-600' : 'text-slate-400 group-hover:text-emerald-500'
                        )}
                      />
                      <span className="leading-snug">{sub.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      }

      const isActive = location.pathname === item.path;
      return (
        <button
          key={item.path}
          type="button"
          onMouseEnter={() => prefetchRoute(item.path)}
          onPointerDown={() => prefetchRoute(item.path)}
          onClick={() => {
            if (isMobile) setIsMenuOpen(false);
            if (item.path) navigate(item.path);
          }}
          className={cn(
            'w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors group touch-manipulation',
            isActive ? 'bg-emerald-50 text-emerald-600 font-semibold' : 'text-slate-600 hover:bg-slate-50'
          )}
        >
          <Icon
            className={cn(
              'w-5 h-5 shrink-0',
              isActive ? 'text-emerald-600' : 'text-slate-400 group-hover:text-emerald-500'
            )}
          />
          <span>{item.label}</span>
        </button>
      );
    });
  };

  return (
    <div className="flex flex-col md:flex-row h-screen bg-slate-50 overflow-hidden print:block print:h-auto print:m-0 print:p-0 print:overflow-visible print:bg-white">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex flex-col w-64 lg:w-72 bg-white border-r border-slate-200 z-50 print:hidden">
        <div className="p-6 border-b border-slate-100 bg-emerald-600 text-white">
          <div className="flex items-center gap-3">
            <img src={myLogo} alt="Logo" className="w-10 h-10 rounded-xl object-cover bg-white/20 shadow-sm" />
            <div>
              <h2 className="font-bold text-white leading-tight">{appSettings?.appName || 'T S Marketing'}</h2>
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto py-6 px-4 space-y-1">
          {renderMenuList(false)}

          <button
            type="button"
            onMouseEnter={() => prefetchRoute('/profile')}
            onPointerDown={() => prefetchRoute('/profile')}
            onClick={() => navigate('/profile')}
            className={cn(
              'w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors group touch-manipulation',
              location.pathname === '/profile' ? 'bg-emerald-50 text-emerald-600 font-semibold' : 'text-slate-600 hover:bg-slate-50'
            )}
          >
            <UserCircle
              className={cn(
                'w-5 h-5',
                location.pathname === '/profile' ? 'text-emerald-600' : 'text-slate-400 group-hover:text-emerald-500'
              )}
            />
            <span>{t('profile')}</span>
          </button>
        </div>

        <div className="p-4 border-t border-slate-100 bg-slate-50/50">
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-4 py-3 text-red-600 font-semibold hover:bg-red-50 rounded-xl transition-colors"
          >
            <LogOut className="w-5 h-5" />
            <span>{t('logout')}</span>
          </button>
        </div>
      </aside>

      {/* Mobile Header */}
      <header className="md:hidden fixed top-0 left-0 right-0 bg-white border-b border-slate-200 pt-[env(safe-area-inset-top)] z-50 print:hidden">
        <div className="px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            {!isDashboard ? (
              <button
                type="button"
                onClick={() => navigate(-1)}
                className="p-2 hover:bg-slate-100 rounded-lg transition-colors text-slate-600 touch-manipulation"
              >
                <ArrowLeft className="w-6 h-6" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setIsMenuOpen(true)}
                className="p-2 hover:bg-slate-100 rounded-lg transition-colors touch-manipulation"
                aria-label="Open menu"
              >
                <Menu className="w-6 h-6 text-slate-600" />
              </button>
            )}
            <div className="flex items-center gap-2">
              <img src={myLogo} alt="Logo" className="w-8 h-8 rounded-lg object-cover" />
              <h1 className="font-bold text-lg text-emerald-800">
                {appSettings?.appName || 'T S Marketing'}
              </h1>
            </div>
          </div>

          <button
            type="button"
            onClick={handleLogout}
            className="p-2 hover:bg-red-50 rounded-full transition-colors text-red-600 touch-manipulation"
          >
            <LogOut className="w-6 h-6" />
          </button>
        </div>
      </header>

      {/* Desktop Header */}
      <header className="hidden md:flex fixed top-0 right-0 left-64 lg:left-72 bg-white border-b border-slate-200 h-16 items-center px-8 justify-between z-40 print:hidden">
        <div className="flex items-center gap-4">
          {!isDashboard && (
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="flex items-center gap-2 text-slate-600 hover:text-emerald-600 font-semibold transition-colors"
            >
              <ArrowLeft className="w-5 h-5" />
              <span>Back</span>
            </button>
          )}
          <h2 className="font-bold text-slate-800 text-xl">{currentPageLabel}</h2>
        </div>
        <div className="flex items-center gap-4">
          <div className="text-right">
            <p className="text-sm font-bold text-slate-800">{user?.displayName || user?.email}</p>
            <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest">{role}</p>
          </div>
          <div className="w-10 h-10 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-600 font-bold border-2 border-white shadow-sm">
            {(user?.displayName || user?.email || '?')[0].toUpperCase()}
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto relative pt-[calc(env(safe-area-inset-top)+64px)] pb-[calc(env(safe-area-inset-bottom)+64px)] md:pb-0 md:pt-16 print:block print:pt-0 print:pb-0 print:m-0 print:w-full print:h-auto print:overflow-visible">
        <div className="p-4 md:p-8 max-w-7xl mx-auto print:p-0 print:m-0 print:max-w-none print:overflow-visible">
          <Suspense
            fallback={
              <div className="flex items-center justify-center min-h-[40vh]">
                <div className="animate-spin rounded-full h-9 w-9 border-b-2 border-emerald-600" />
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </div>
      </main>

      {/* Bottom Navigation */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 bg-white border-t border-slate-200 pb-[env(safe-area-inset-bottom)] z-50 print:hidden">
        <div className="flex justify-around items-center h-16 px-2">
          {bottomNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = location.pathname === item.path;
            return (
              <button
                key={item.path}
                type="button"
                onMouseEnter={() => prefetchRoute(item.path)}
                onPointerDown={() => prefetchRoute(item.path)}
                onClick={() => item.path && navigate(item.path)}
                className={cn(
                  'flex flex-col items-center justify-center flex-1 py-1 transition-colors touch-manipulation',
                  isActive ? 'text-emerald-600' : 'text-slate-500 hover:text-emerald-500'
                )}
              >
                <Icon className="w-5 h-5 mb-1" />
                <span className="text-[10px] font-bold truncate w-full text-center px-1">
                  {item.label}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            onMouseEnter={() => prefetchRoute('/profile')}
            onPointerDown={() => prefetchRoute('/profile')}
            onClick={() => navigate('/profile')}
            className={cn(
              'flex flex-col items-center justify-center flex-1 py-1 transition-colors touch-manipulation',
              location.pathname === '/profile' ? 'text-emerald-600' : 'text-slate-500 hover:text-emerald-500'
            )}
          >
            <UserCircle className="w-5 h-5 mb-1" />
            <span className="text-[10px] font-bold">{t('profile')}</span>
          </button>
        </div>
      </nav>

      {/* Instant Pre-Mounted Mobile Side Menu Drawer (GPU transform; zero remount lag, zero click blocking when closed) */}
      <div
        aria-hidden={!isMenuOpen}
        className={cn(
          'md:hidden fixed inset-0 z-[60] print:hidden transition-opacity duration-150',
          isMenuOpen ? 'opacity-100 visible pointer-events-auto' : 'opacity-0 invisible pointer-events-none'
        )}
      >
        <div
          onClick={() => setIsMenuOpen(false)}
          className="absolute inset-0 bg-slate-900/40"
        />
        <aside
          className={cn(
            'absolute inset-y-0 left-0 w-72 bg-white shadow-xl flex flex-col will-change-transform transition-transform duration-150 ease-out',
            isMenuOpen ? 'translate-x-0' : '-translate-x-full'
          )}
        >
          <div className="p-6 border-b border-slate-100 bg-emerald-600 text-white">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <img src={myLogo} alt="Logo" className="w-10 h-10 rounded-xl object-cover bg-white/20 shadow-sm" />
                <h2 className="font-bold text-white leading-tight">{appSettings?.appName || 'T S Marketing'}</h2>
              </div>
              <button
                type="button"
                onClick={() => setIsMenuOpen(false)}
                className="p-2 hover:bg-white/10 rounded-lg transition-colors touch-manipulation"
                aria-label="Close menu"
              >
                <X className="w-6 h-6 text-white" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto py-4 px-2.5 space-y-1">
            {renderMenuList(true)}
          </div>

          <div className="p-4 border-t border-slate-100 bg-slate-50/50">
            <button
              type="button"
              onClick={handleLogout}
              className="w-full flex items-center justify-center gap-2 px-4 py-3 text-red-600 font-semibold hover:bg-red-50 rounded-xl transition-colors touch-manipulation"
            >
              <LogOut className="w-5 h-5" />
              <span>{t('logout')}</span>
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
};