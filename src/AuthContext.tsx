import React, { createContext, useContext, useEffect, useState, useMemo, useCallback } from 'react';
import { doc, getDoc, getDocFromCache, onSnapshot, setDoc } from 'firebase/firestore';
import { db, auth, onAuthStateChanged } from './firebase';
import { signOut } from 'firebase/auth';
import {
  clearInMemoryAppCaches,
  getStoredRoleHint,
  setStoredRoleHint,
  prefetchDashboardBalance,
  prefetchOutletAccounts,
} from './lib/accountsCache';

interface AuthContextType {
  user: any | null;
  role: 'super_admin' | 'admin' | 'director' | null;
  directorId: string | null;
  outletId: string | null;
  userId: string | null;
  customUserId: string | null;
  loading: boolean;
  roleLoading: boolean;
  logout: () => void;
  appSettings: {
    loadingLogoUrl: string;
    loadingTitle: string;
    loadingSubtitle: string;
    appName?: string;
    logoText?: string;
    logoUrl?: string;
    companyName?: string;
    companyAddress?: string;
    linkBranch?: string;
    bamelcoReportInstruction?: string;
  };
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  role: null,
  directorId: null,
  outletId: null,
  userId: null,
  customUserId: null,
  loading: false,
  roleLoading: false,
  logout: () => {},
  appSettings: {
    loadingLogoUrl: '',
    loadingTitle: 'T S Marketing',
    loadingSubtitle: 'Halal income, for a better future',
    appName: 'T S Marketing',
    logoText: 'T S Marketing'
  }
});

const SPECIAL_ADMINS = new Set([
  'aspsbazar@gmail.com',
  'cmrabbicarromking@gmail.com',
  'shanubegumts@gmail.com',
  'balkoy72@gmail.com',
  'mohammadrabbi617@gmail.com',
  'sardercreditunion@gmail.com',
]);

const APP_SETTINGS_CACHE_KEY = 'ts_app_settings_v1';

let cachedAppSettings: AuthContextType['appSettings'] | null = null;
let appSettingsInFlight: Promise<AuthContextType['appSettings']> | null = null;

const DEFAULT_APP_SETTINGS: AuthContextType['appSettings'] = {
  loadingLogoUrl: '',
  loadingTitle: 'T S Marketing',
  loadingSubtitle: 'Halal income, for a better future',
};

function readStoredAppSettings(): AuthContextType['appSettings'] | null {
  try {
    const raw = localStorage.getItem(APP_SETTINGS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? { ...DEFAULT_APP_SETTINGS, ...parsed } : null;
  } catch {
    return null;
  }
}

function writeStoredAppSettings(settings: AuthContextType['appSettings']): void {
  try {
    localStorage.setItem(APP_SETTINGS_CACHE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors
  }
}

function fetchAppSettingsOnce(): Promise<AuthContextType['appSettings']> {
  if (cachedAppSettings) return Promise.resolve(cachedAppSettings);
  if (appSettingsInFlight) return appSettingsInFlight;

  const req = Promise.all([
    getDoc(doc(db, 'app_settings', 'config')).catch(() => null),
    getDoc(doc(db, 'app_settings', 'loading_screen')).catch(() => null),
  ])
    .then(([configSnap, loadingSnap]) => {
      const next: AuthContextType['appSettings'] = { ...DEFAULT_APP_SETTINGS };
      if (configSnap && configSnap.exists()) {
        const data = configSnap.data();
        next.companyName = data.companyName;
        next.companyAddress = data.companyAddress;
        next.linkBranch = data.linkBranch;
        next.bamelcoReportInstruction = data.bamelcoReportInstruction;
      }
      if (loadingSnap && loadingSnap.exists()) {
        Object.assign(next, loadingSnap.data());
      }
      cachedAppSettings = next;
      writeStoredAppSettings(next);
      return next;
    })
    .finally(() => {
      appSettingsInFlight = null;
    });

  appSettingsInFlight = req;
  return req;
}

function buildStableUser(firebaseUser: any, profile?: Record<string, any>): Record<string, any> {
  const base: Record<string, any> = {
    uid: firebaseUser.uid,
    email: firebaseUser.email ?? null,
    displayName: firebaseUser.displayName ?? null,
    photoURL: firebaseUser.photoURL ?? null,
    phoneNumber: firebaseUser.phoneNumber ?? null,
  };
  return profile ? { ...base, ...profile } : base;
}

function areUserObjectsEqual(a: Record<string, any> | null, b: Record<string, any>): boolean {
  if (!a) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of bKeys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<any | null>(null);
  const [role, setRole] = useState<'super_admin' | 'admin' | 'director' | null>(null);
  const [directorId, setDirectorId] = useState<string | null>(null);
  const [outletId, setOutletId] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [customUserId, setCustomUserId] = useState<string | null>(null);
  const [appSettings, setAppSettings] = useState(
    () => cachedAppSettings || readStoredAppSettings() || DEFAULT_APP_SETTINGS
  );
  // inMemoryPersistence never has a persisted session on cold load, so Login renders immediately with 0ms wait
  const [loading, setLoading] = useState(false);
  const [roleLoading, setRoleLoading] = useState(false);

  useEffect(() => {
    let unsubDoc: (() => void) | null = null;
    let prefetchStarted = false;
    let resolved = false;
    let authGeneration = 0;

    // Safety fallback only if Firebase Auth hangs
    const forceLoadTimeout = setTimeout(() => {
      if (!resolved) {
        setLoading(false);
      }
    }, 2500);

    const startDeferredBalancePrefetch = (uid: string) => {
      if (prefetchStarted) return;
      prefetchStarted = true;
      prefetchDashboardBalance(uid);
    };

    const applyUserProfile = (
      firebaseUser: any,
      userData: Record<string, any>,
      isSpecialAdmin: boolean
    ) => {
      setUser((prev: any) => {
        const next = buildStableUser(firebaseUser, userData);
        return areUserObjectsEqual(prev, next) ? prev : next;
      });
      const userRole: any = isSpecialAdmin ? 'super_admin' : userData.role;
      setRole(userRole);
      setRoleLoading(false);
      if (userRole === 'super_admin' || userRole === 'admin' || userRole === 'director') {
        setStoredRoleHint(firebaseUser.uid, userRole);
      }
      setDirectorId(userData.directorId || null);
      setOutletId(userData.directorId || null);
      setUserId(userData.userId || null);
      setCustomUserId(userData.customUserId || null);
      startDeferredBalancePrefetch(firebaseUser.uid);
      if (userRole === 'admin' || userRole === 'super_admin') {
        prefetchOutletAccounts(firebaseUser.uid);
      }
    };

    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      resolved = true;
      const myGen = ++authGeneration;
      prefetchStarted = false;
      clearTimeout(forceLoadTimeout);

      if (unsubDoc) {
        unsubDoc();
        unsubDoc = null;
      }

      if (firebaseUser) {
        const emailLower = (firebaseUser.email || '').toLowerCase();
        const isSpecialAdmin = SPECIAL_ADMINS.has(emailLower);

        // Set lightweight plain user object immediately so entry is never blocked
        setUser((prev: any) => {
          const next = buildStableUser(firebaseUser);
          return areUserObjectsEqual(prev, next) && prev?.uid === firebaseUser.uid ? prev : next;
        });

        const initialRole = isSpecialAdmin ? 'super_admin' : getStoredRoleHint(firebaseUser.uid);
        if (initialRole) {
          setRole(initialRole);
          setRoleLoading(false);
          if (isSpecialAdmin) setStoredRoleHint(firebaseUser.uid, 'super_admin');
          // Role is already known instantly — safe to start balance & accounts prefetch right away
          startDeferredBalancePrefetch(firebaseUser.uid);
          if (initialRole === 'admin' || initialRole === 'super_admin') {
            prefetchOutletAccounts(firebaseUser.uid);
          }
        } else {
          // Hold balance prefetch briefly so users/{uid} wins the first network lane immediately
          setRoleLoading(true);
        }

        setLoading(false);

        const userRef = doc(db, 'users', firebaseUser.uid);

        // Fast-path 1: Check persistent IndexedDB cache (~5ms) before network finishes
        if (!initialRole) {
          getDocFromCache(userRef)
            .then((cacheSnap) => {
              if (myGen !== authGeneration || !cacheSnap.exists()) return;
              applyUserProfile(firebaseUser, cacheSnap.data(), isSpecialAdmin);
            })
            .catch(() => {
              // Cache miss on brand-new device is normal
            });
        }

        // Fast-path 2: Priority single-doc read (unblocked by full transactions collection scan)
        getDoc(userRef)
          .then((docSnap) => {
            if (myGen !== authGeneration) return;
            if (docSnap.exists()) {
              applyUserProfile(firebaseUser, docSnap.data(), isSpecialAdmin);
            } else if (isSpecialAdmin) {
              setRole('super_admin');
              setRoleLoading(false);
              setStoredRoleHint(firebaseUser.uid, 'super_admin');
              startDeferredBalancePrefetch(firebaseUser.uid);
            } else {
              setRoleLoading(false);
              startDeferredBalancePrefetch(firebaseUser.uid);
            }
          })
          .catch(() => {
            if (myGen !== authGeneration) return;
            setRoleLoading(false);
            startDeferredBalancePrefetch(firebaseUser.uid);
          });

        // Live sync for profile/role changes without blocking initial load
        unsubDoc = onSnapshot(
          userRef,
          (docSnap) => {
            if (myGen !== authGeneration) return;
            if (docSnap.exists()) {
              applyUserProfile(firebaseUser, docSnap.data(), isSpecialAdmin);
            } else if (isSpecialAdmin) {
              setRole('super_admin');
              setRoleLoading(false);
              setStoredRoleHint(firebaseUser.uid, 'super_admin');
              startDeferredBalancePrefetch(firebaseUser.uid);
              setDoc(userRef, {
                uid: firebaseUser.uid,
                email: firebaseUser.email!,
                role: 'super_admin',
                displayName: firebaseUser.displayName || 'Super Admin',
                createdAt: new Date().toISOString(),
              }).catch(console.error);
            }
          },
          (error) => {
            console.error('AuthContext: Firestore error:', error);
            if (myGen === authGeneration) {
              setRoleLoading(false);
              startDeferredBalancePrefetch(firebaseUser.uid);
            }
          }
        );
      } else {
        // Clear only in-memory caches so UID-scoped localStorage hints survive reloads/logins
        clearInMemoryAppCaches();
        setUser(null);
        setRole(null);
        setRoleLoading(false);
        setDirectorId(null);
        setOutletId(null);
        setUserId(null);
        setCustomUserId(null);
        setLoading(false);
      }
    });

    return () => {
      authGeneration++;
      clearTimeout(forceLoadTimeout);
      unsubscribe();
      if (unsubDoc) unsubDoc();
    };
  }, []);

  useEffect(() => {
    if (!db || cachedAppSettings) return;
    let cancelled = false;

    // Defer app_settings refresh so it never competes with login network requests
    const delayMs = user ? 1200 : 3000;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      fetchAppSettingsOnce()
        .then((next) => {
          if (cancelled) return;
          setAppSettings((prev) => {
            const prevKeys = Object.keys(prev);
            const nextKeys = Object.keys(next);
            if (
              prevKeys.length === nextKeys.length &&
              nextKeys.every((k) => (prev as any)[k] === (next as any)[k])
            ) {
              return prev;
            }
            return next;
          });
        })
        .catch((error) => {
          console.warn('App settings load error:', error);
        });
    }, delayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [user]);

  const logout = useCallback(async () => {
    try {
      // Preserve UID-scoped localStorage display hints so re-login renders balance in 0ms
      clearInMemoryAppCaches();
      await signOut(auth);
    } catch (error) {
      console.error('Logout error:', error);
    }
  }, []);

  const contextValue = useMemo(
    () => ({ user, role, directorId, outletId, userId, customUserId, loading, roleLoading, logout, appSettings }),
    [user, role, directorId, outletId, userId, customUserId, loading, roleLoading, logout, appSettings]
  );

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
