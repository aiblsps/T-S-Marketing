import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
} from 'firebase/firestore';
import {
  getAuth,
  initializeAuth,
  inMemoryPersistence,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  type Auth,
} from 'firebase/auth';
import firebaseConfig from '../firebase-applet-config.json';

let app: any;
try {
  if (getApps().length > 0) {
    app = getApp();
  } else {
    app = initializeApp(firebaseConfig);
  }
} catch (err) {
  console.error("Firebase initialization error:", err);
}

// Initialize Firestore with persistent IndexedDB local cache for near-instant reads
// while preserving reliable mobile/iframe connectivity (with safe fallback to memoryLocalCache).
// Note: Firebase Auth remains strictly inMemoryPersistence so login is still required on refresh.
const databaseId = (firebaseConfig as any).firestoreDatabaseId || '(default)';
let firestoreInstance;
try {
  firestoreInstance = initializeFirestore(
    app,
    {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
      experimentalAutoDetectLongPolling: true,
    },
    databaseId
  );
} catch {
  try {
    firestoreInstance = initializeFirestore(
      app,
      {
        localCache: persistentLocalCache(),
        experimentalAutoDetectLongPolling: true,
      },
      databaseId
    );
  } catch {
    firestoreInstance = initializeFirestore(
      app,
      {
        localCache: memoryLocalCache(),
        experimentalAutoDetectLongPolling: true,
      },
      databaseId
    );
  }
}
export const db = firestoreInstance;

// Initialize Auth directly with inMemoryPersistence:
// - Strict login on every app load/refresh (zero lingering IndexedDB sessions)
// - Skips IndexedDB persistence probe, popup/redirect iframe resolver, and blocking setPersistence/signOut waits
let authInstance: Auth;
try {
  authInstance = initializeAuth(app, {
    persistence: inMemoryPersistence,
  });
} catch {
  // Safe fallback if already initialized during module re-evaluation
  authInstance = getAuth(app);
}
export const auth = authInstance;

export const ensureAuthInitialized = (): Promise<void> => Promise.resolve();

export const loginWithEmail = (email: string, password: string) => {
  return signInWithEmailAndPassword(auth, email, password);
};

export const logout = () => {
  return signOut(auth);
};

export { onAuthStateChanged };

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface SafeFirestoreErrorInfo {
  error: string;
  code: string;
  operationType: OperationType;
  path: string | null;
  isAuthenticated: boolean;
}

export function reportFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): string {
  const errObj = error as { code?: string; message?: string } | null;
  const code = typeof errObj?.code === 'string' ? errObj.code : 'unknown';
  const message =
    error instanceof Error ? error.message : typeof errObj?.message === 'string' ? errObj.message : String(error);

  const errInfo: SafeFirestoreErrorInfo = {
    error: message,
    code,
    operationType,
    path,
    isAuthenticated: Boolean(auth.currentUser),
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));

  if (code === 'permission-denied') {
    return `Permission denied while trying to access ${path || 'data'}.`;
  }
  if (code === 'unavailable' || message.toLowerCase().includes('offline')) {
    return 'Unable to reach the database. Please check your connection and try again.';
  }
  return message || `Failed to load ${path || 'data'}.`;
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const safeMessage = reportFirestoreError(error, operationType, path);
  throw new Error(safeMessage);
}

