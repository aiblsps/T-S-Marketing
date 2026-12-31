import React, { useState, useEffect } from 'react';
import { useAuth } from './AuthContext';
import { db, loginWithEmail } from './firebase';
import { doc, getDocFromCache, getDocFromServer } from 'firebase/firestore';
import { normalizeLoginId, isValidLoginId } from './lib/userLogin';
import { LogIn, HelpCircle, Eye, EyeOff } from 'lucide-react';
import { useApp } from './App';
import { formatNumber } from './lib/utils';
import { prefetchLoginWarmRoutes } from './lib/routePrefetch';
import myLogo from '@/src/assets/logo.webp'; 

export const Login = () => {
  const { t, language } = useApp();
  const { appSettings } = useAuth();
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showForgot, setShowForgot] = useState(false);

  useEffect(() => {
    return prefetchLoginWarmRoutes();
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setError('');
    setLoading(true);

    const rawUserId = userId.trim();
    const normalizedId = normalizeLoginId(rawUserId);
    const cleanPassword = password.trim();

    try {
      let resolvedEmail = '';

      if (!isValidLoginId(normalizedId)) {
        setError(t('invalidUserIdPassword'));
        setLoading(false);
        return;
      }

      const loginCacheKey = 'ts_login_id_map_v1';
      const readCachedEmail = (id: string): string | null => {
        try {
          const raw = window.localStorage.getItem(loginCacheKey);
          if (!raw) return null;
          const map = JSON.parse(raw) as Record<string, string>;
          return typeof map?.[id] === 'string' && map[id].trim() ? map[id].trim() : null;
        } catch {
          return null;
        }
      };
      const writeCachedEmail = (id: string, email: string): void => {
        try {
          const raw = window.localStorage.getItem(loginCacheKey);
          const map: Record<string, string> = raw ? JSON.parse(raw) : {};
          map[id] = email;
          window.localStorage.setItem(loginCacheKey, JSON.stringify(map));
        } catch {
          // Ignore storage errors
        }
      };
      const removeCachedEmail = (id: string): void => {
        try {
          const raw = window.localStorage.getItem(loginCacheKey);
          if (!raw) return;
          const map = JSON.parse(raw) as Record<string, string>;
          delete map[id];
          window.localStorage.setItem(loginCacheKey, JSON.stringify(map));
        } catch {
          // Ignore storage errors
        }
      };

      const fetchEmailFromServer = async (): Promise<string | null> => {
        let lookupSnap;
        try {
          lookupSnap = await getDocFromServer(doc(db, 'user_logins', normalizedId));
        } catch (lookupErr: any) {
          console.error('Login: User ID lookup error:', {
            code: lookupErr?.code,
            message: lookupErr?.message,
          });
          if (lookupErr?.code === 'permission-denied') {
            setError('Firebase Rules এখনো Publish হয়নি।');
            return '__HANDLED__';
          }
          if (lookupErr?.code === 'unavailable' || lookupErr?.code === 'failed-precondition') {
            setError(t('checkInternetConnection'));
            return '__HANDLED__';
          }
          throw lookupErr;
        }
        if (!lookupSnap.exists()) return null;
        const lookupEmail = lookupSnap.data()?.email;
        if (typeof lookupEmail !== 'string' || !lookupEmail.trim()) return null;
        const clean = lookupEmail.trim();
        writeCachedEmail(normalizedId, clean);
        return clean;
      };

      // Fast path: localStorage hint or IndexedDB cache skips blocking server lookup before Auth
      let cachedEmail = readCachedEmail(normalizedId);
      if (!cachedEmail) {
        try {
          const cacheSnap = await getDocFromCache(doc(db, 'user_logins', normalizedId));
          const em = cacheSnap.exists() ? cacheSnap.data()?.email : null;
          if (typeof em === 'string' && em.trim()) {
            cachedEmail = em.trim();
          }
        } catch {
          // Cache miss is expected on first login on a new device
        }
      }

      if (cachedEmail) {
        resolvedEmail = cachedEmail;
        try {
          await loginWithEmail(resolvedEmail, cleanPassword);
          return;
        } catch (fastErr: any) {
          const code = fastErr?.code || '';
          const shouldReverify =
            code === 'auth/user-not-found' ||
            code === 'auth/invalid-credential' ||
            code === 'auth/wrong-password';
          if (!shouldReverify) throw fastErr;
          removeCachedEmail(normalizedId);
        }
      }

      const serverEmail = await fetchEmailFromServer();
      if (serverEmail === '__HANDLED__') {
        setLoading(false);
        return;
      }
      if (!serverEmail) {
        setError(t('invalidUserIdPassword'));
        setLoading(false);
        return;
      }

      resolvedEmail = serverEmail;
      await loginWithEmail(resolvedEmail, cleanPassword);
      // App.tsx Route redirect transitions cleanly once AuthContext updates
    } catch (err: any) {
      console.error("Login: Firebase Error Detail:", {
        code: err.code,
        message: err.message,
      });
      let errorMessage = t('invalidUserIdPassword');
      
      if (err.code === 'auth/user-not-found' || err.code === 'auth/wrong-password' || err.code === 'auth/invalid-credential') {
        errorMessage = t('invalidUserIdPassword');
      } else if (err.code === 'auth/network-request-failed' || err.code === 'unavailable') {
        errorMessage = t('checkInternetConnection');
      } else if (err.code === 'auth/too-many-requests') {
        errorMessage = t('tooManyRequests');
      }
      
      setError(errorMessage);
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#5377C8] to-[#405D9A] flex items-center justify-center p-6 antialiased pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="bg-[#2B3F6E] w-full max-w-sm rounded-[2.5rem] p-8 shadow-2xl border border-white/5 flex flex-col items-center">
        <div className="flex flex-col items-center mb-6">
          <img 
            src={myLogo} 
            alt="Logo" 
            className="w-44 h-44 object-contain" 
          />
          <h2 className="text-4xl font-semibold text-[#FFFFFF] tracking-tight mt-[-15px]">
            {appSettings?.companyName || 'T S Marketing'}
          </h2>
          <p className="text-[#FFFFFF]/80 font-medium text-sm mt-1">
            {t('loginSubtitle')}
          </p>
        </div>

        <form onSubmit={handleLogin} className="space-y-4 w-full">
          <div className="relative group">
            <input 
              type="text"
              id="userId"
              placeholder=" "
              required
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              className="peer w-full px-5 py-3 bg-white/5 border-2 border-white/10 rounded-xl focus:border-white/40 focus:outline-none transition-colors text-[#FFFFFF] font-normal"
              value={userId}
              onChange={e => setUserId(e.target.value)}
            />
            <label 
              htmlFor="userId"
              className="absolute left-4 top-3 text-[#FFFFFF]/60 font-medium pointer-events-none transition-all duration-150 
              peer-focus:-top-3 peer-focus:left-3 peer-focus:text-xs peer-focus:text-[#FFFFFF] peer-focus:bg-[#2B3F6E] peer-focus:px-2
              peer-[:not(:placeholder-shown)]:-top-3 peer-[:not(:placeholder-shown)]:left-3 peer-[:not(:placeholder-shown)]:text-xs peer-[:not(:placeholder-shown)]:text-[#FFFFFF] peer-[:not(:placeholder-shown)]:bg-[#2B3F6E] peer-[:not(:placeholder-shown)]:px-2"
            >
              {t('userId')}
            </label>
          </div>

          <div className="relative group">
            <input 
              type={showPassword ? "text" : "password"}
              id="password"
              placeholder=" "
              required
              autoComplete="current-password"
              className="peer w-full px-5 py-3 bg-white/5 border-2 border-white/10 rounded-xl focus:border-white/40 focus:outline-none transition-colors text-[#FFFFFF] font-normal pr-12"
              value={password}
              onChange={e => setPassword(e.target.value)}
            />
            <label 
              htmlFor="password"
              className="absolute left-4 top-3 text-[#FFFFFF]/60 font-medium pointer-events-none transition-all duration-150 
              peer-focus:-top-3 peer-focus:left-3 peer-focus:text-xs peer-focus:text-[#FFFFFF] peer-focus:bg-[#2B3F6E] peer-focus:px-2
              peer-[:not(:placeholder-shown)]:-top-3 peer-[:not(:placeholder-shown)]:left-3 peer-[:not(:placeholder-shown)]:text-xs peer-[:not(:placeholder-shown)]:text-[#FFFFFF] peer-[:not(:placeholder-shown)]:bg-[#2B3F6E] peer-[:not(:placeholder-shown)]:px-2"
            >
              {t('password')}
            </label>
            <button 
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-4 top-1/2 -translate-y-1/2 text-white/40 hover:text-white transition-colors touch-manipulation"
            >
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>

          {error && (
            <p className="text-red-300 text-xs font-medium text-center">{error}</p>
          )}

          <div className="pt-2">
            <button 
              type="submit"
              disabled={loading}
              className="relative w-full bg-[#8EABE8] text-[#0F172A] py-3.5 rounded-xl font-bold text-lg shadow-lg flex items-center justify-center gap-2 active:scale-[0.98] transition-transform touch-manipulation disabled:opacity-80"
            >
              {loading ? (
                <div className="w-6 h-6 border-2 border-[#0F172A]/30 border-t-[#0F172A] rounded-full animate-spin"></div>
              ) : (
                <>{t('login')} <LogIn size={20} /></>
              )}
            </button>

            <button 
              type="button"
              onClick={() => setShowForgot(true)}
              className="w-full text-center text-sm font-medium text-[#FFFFFF]/70 hover:text-white mt-5 transition-colors touch-manipulation"
            >
              {t('forgotPassword')}
            </button>
          </div>
        </form>

        <div className="mt-12 text-center">
          <p className="text-[#FFFFFF]/40 text-[11px] font-medium tracking-wider">
            © {formatNumber(2026, language)} {appSettings?.companyName || 'T S Marketing'}. {t('allRightsReserved')}
          </p>
        </div>
      </div>

      {showForgot && (
        <div
          onClick={() => setShowForgot(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white p-8 rounded-3xl max-w-xs w-full text-center shadow-2xl"
          >
            <div className="w-16 h-16 bg-blue-100 text-blue-600 rounded-full flex items-center justify-center mx-auto mb-4">
              <HelpCircle size={32} />
            </div>
            <h3 className="font-bold text-slate-900 text-xl mb-2">{t('help')}</h3>
            <p className="text-sm text-slate-500 mb-8 font-medium">{t('forgotPasswordMessage')}</p>
            <button 
              type="button"
              onClick={() => setShowForgot(false)}
              className="w-full py-4 bg-slate-900 text-white font-bold rounded-xl active:scale-95 transition-transform touch-manipulation"
            >
              {t('ok')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};