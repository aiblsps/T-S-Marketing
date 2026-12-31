import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  User,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  BOOTSTRAP_ADMIN_EMAIL,
  db,
  ensurePersistentAuth,
  googleProvider,
  handleFirestoreError,
  isTransientNetworkError,
  OperationType,
} from '../lib/firebase';
import { bootstrapSuperAdminProfile, syncOwnPhoneLoginAlias } from '../services/ledgerService';
import { UserInvite, UserProfile } from '../types';
import { identifierToEmail, normalizeLoginPhone, toEnglishDigits } from '../utils/format';

const CACHED_PROFILE_KEY = 'lenden_cached_profile_v1';

function readCachedProfile(): UserProfile | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(CACHED_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserProfile;
    if (parsed && typeof parsed.uid === 'string' && parsed.status === 'active') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedProfile(profile: UserProfile | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (!profile || profile.status !== 'active') {
      window.localStorage.removeItem(CACHED_PROFILE_KEY);
      return;
    }
    const compact: UserProfile = {
      uid: profile.uid,
      name: profile.name,
      email: profile.email,
      authEmail: profile.authEmail,
      phone: profile.phone,
      role: profile.role,
      shopId: profile.shopId,
      shopName: profile.shopName || '',
      status: profile.status,
    };
    window.localStorage.setItem(CACHED_PROFILE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function clearAllSessionCaches(uid?: string): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(CACHED_PROFILE_KEY);
    if (uid) {
      window.localStorage.removeItem(`lenden_cached_data_v1_${uid}`);
    }
  } catch {
    // Ignore
  }
}

interface AuthContextValue {
  firebaseUser: User | null;
  profile: UserProfile | null;
  authReady: boolean;
  authLoading: boolean;
  unassignedAccount: boolean;
  loginWithIdentifier: (identifier: string, password: string) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  sendResetEmail: (identifier: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const initialCached = readCachedProfile();
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(initialCached);
  const [authReady, setAuthReady] = useState(false);
  // If a cached active profile exists, render immediately without blocking on a full splash screen
  const [authLoading, setAuthLoading] = useState<boolean>(!initialCached);
  const [unassignedAccount, setUnassignedAccount] = useState(false);

  useEffect(() => {
    let unsubProfile: (() => void) | null = null;
    let active = true;

    const unsubAuth = onAuthStateChanged(auth, (user) => {
      if (!active) return;
      if (unsubProfile) {
        unsubProfile();
        unsubProfile = null;
      }

      setFirebaseUser(user);
      setAuthReady(true);

      if (!user) {
        // Only clear cached profile once Firebase Auth has definitively confirmed no signed-in user
        const prevCached = readCachedProfile();
        clearAllSessionCaches(prevCached?.uid);
        setProfile(null);
        setUnassignedAccount(false);
        setAuthLoading(false);
        return;
      }

      const cached = readCachedProfile();
      if (cached && cached.uid === user.uid) {
        setProfile(cached);
        setAuthLoading(false);
      } else {
        setAuthLoading(true);
      }

      const userRef = doc(db, 'users', user.uid);
      let provisioningAttempted = false;

      const tryProvisionProfile = async () => {
        if (provisioningAttempted) return;
        provisioningAttempted = true;
        try {
          const snap = await getDoc(userRef);
          if (snap.exists()) return;

          const userEmail = (user.email || '').toLowerCase();
          if (userEmail === BOOTSTRAP_ADMIN_EMAIL && user.emailVerified) {
            await bootstrapSuperAdminProfile(
              user.uid,
              user.displayName || 'Super Admin',
              userEmail
            );
          } else if (userEmail && user.emailVerified) {
            const invQuery = query(
              collection(db, 'invites'),
              where('email', '==', userEmail),
              where('status', '==', 'pending')
            );
            const invSnap = await getDocs(invQuery);
            if (!invSnap.empty) {
              const invite = invSnap.docs[0].data() as UserInvite;
              const batch = writeBatch(db);
              batch.set(userRef, {
                uid: user.uid,
                name: invite.name || user.displayName || 'User',
                email: userEmail,
                phone: invite.phone || '',
                role: invite.role,
                shopId: invite.role === 'shopkeeper' ? invite.shopId : '',
                status: 'active',
                inviteId: invite.inviteId,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
              batch.update(doc(db, 'invites', invite.inviteId), {
                status: 'claimed',
                updatedAt: serverTimestamp(),
              });
              await batch.commit();
            }
          }
        } catch (error) {
          if (isTransientNetworkError(error)) {
            provisioningAttempted = false;
            return;
          }
          handleFirestoreError(error, OperationType.GET, `users/${user.uid}`);
        }
      };

      unsubProfile = onSnapshot(
        userRef,
        (docSnap) => {
          if (!active) return;
          if (docSnap.exists()) {
            const nextProfile = docSnap.data() as UserProfile;
            setProfile(nextProfile);
            writeCachedProfile(nextProfile);
            setUnassignedAccount(false);
            setAuthLoading(false);
            if (!docSnap.metadata.fromCache && user.email && nextProfile.phone) {
              void syncOwnPhoneLoginAlias(user.uid, nextProfile.phone, user.email.toLowerCase());
            }
          } else if (!docSnap.metadata.fromCache) {
            void tryProvisionProfile().finally(() => {
              if (active) setAuthLoading(false);
            });
            writeCachedProfile(null);
            setProfile(null);
            setUnassignedAccount(true);
          }
        },
        (error) => {
          if (isTransientNetworkError(error)) {
            if (active) setAuthLoading(false);
            return;
          }
          if (active) setAuthLoading(false);
          handleFirestoreError(error, OperationType.GET, `users/${user.uid}`);
        }
      );
    });

    return () => {
      active = false;
      unsubAuth();
      if (unsubProfile) unsubProfile();
    };
  }, []);

  const loginWithIdentifier = async (identifier: string, password: string) => {
    await ensurePersistentAuth();
    const trimmed = identifier.trim();
    const candidates: string[] = [];
    const pushUnique = (email: string) => {
      const lower = (email || '').trim().toLowerCase();
      if (lower && lower.includes('@') && !candidates.includes(lower)) {
        candidates.push(lower);
      }
    };

    if (trimmed.includes('@')) {
      pushUnique(trimmed);
    } else {
      const normalizedPhone = normalizeLoginPhone(trimmed);
      const rawDigits = toEnglishDigits(trimmed).replace(/\D/g, '');
      const lookupKeys = Array.from(new Set([normalizedPhone, rawDigits].filter((k) => k.length >= 6 && k.length <= 20)));

      for (const key of lookupKeys) {
        try {
          const aliasSnap = await getDoc(doc(db, 'phone_login_map', key));
          if (aliasSnap.exists()) {
            const data = aliasSnap.data() as { loginId?: string };
            if (typeof data.loginId === 'string' && data.loginId.includes('@')) {
              pushUnique(data.loginId);
            }
          }
        } catch {
          // Non-fatal: continue with direct email candidate fallback
        }
      }

      if (normalizedPhone) {
        pushUnique(`${normalizedPhone}@tarekhisab.app`);
      }
      if (rawDigits && rawDigits !== normalizedPhone) {
        pushUnique(`${rawDigits}@tarekhisab.app`);
      }
      if (candidates.length === 0) {
        pushUnique(identifierToEmail(trimmed));
      }
    }

    let lastError: unknown = null;
    for (const candidateEmail of candidates) {
      try {
        await signInWithEmailAndPassword(auth, candidateEmail, password);
        return;
      } catch (err) {
        lastError = err;
        const code = (err as { code?: string })?.code || '';
        const isRetryableCredError =
          code === 'auth/invalid-credential' ||
          code === 'auth/user-not-found' ||
          code === 'auth/wrong-password';
        if (!isRetryableCredError) {
          throw err;
        }
      }
    }

    throw lastError || new Error('Invalid phone number or password.');
  };

  const loginWithGoogle = async () => {
    await ensurePersistentAuth();
    await signInWithPopup(auth, googleProvider);
  };

  const sendResetEmail = async (identifier: string) => {
    const email = identifierToEmail(identifier);
    await sendPasswordResetEmail(auth, email);
  };

  const logout = async () => {
    clearAllSessionCaches(profile?.uid);
    setProfile(null);
    await firebaseSignOut(auth);
  };

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        authReady,
        authLoading,
        unassignedAccount,
        loginWithIdentifier,
        loginWithGoogle,
        sendResetEmail,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
