import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Linking, Platform } from 'react-native';
import { api, clearToken, DASHBOARD_URL, loadToken, saveToken, setSession, type Branch, type Me } from './api';

/** A hand-off code arrives as ?handoff=… on the web, or gamchy://…?handoff=… on a phone. */
async function initialHandoffCode(): Promise<string | null> {
  const url = Platform.OS === 'web' ? globalThis.location?.href : await Linking.getInitialURL();
  if (!url) return null;
  const code = /[?&]handoff=([^&#]+)/.exec(url)?.[1] ?? null;
  if (code && Platform.OS === 'web') {
    // Remove the code from the address bar and history straight away.
    const clean = new URL(url);
    clean.searchParams.delete('handoff');
    globalThis.history?.replaceState(null, '', clean.pathname + clean.search + clean.hash);
  }
  return code ? decodeURIComponent(code) : null;
}

interface AuthState {
  loading: boolean;
  me: Me | null;
  branches: Branch[];
  /** Branches this user works at (scope). */
  myBranches: Branch[];
  activeBranchId: string | null;
  setActiveBranchId(id: string): void;
  can(permission: string): boolean;
  login(username: string, password: string): Promise<Me>;
  /** Opens the management dashboard, already signed in, via a single-use hand-off code. */
  openDashboard(): Promise<void>;
  dashboardAvailable: boolean;
  logout(): Promise<void>;
  refresh(): Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<Me | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [activeBranchId, setActiveBranchId] = useState<string | null>(null);

  const signOutLocal = useCallback(async () => {
    setSession(null);
    await clearToken();
    setMe(null);
    setBranches([]);
    setActiveBranchId(null);
  }, []);

  const refresh = useCallback(async () => {
    const profile = await api<Me>('/api/auth/me');
    if (!profile.mustChangePassword) {
      const { branches: list } = await api<{ branches: Branch[] }>('/api/branches');
      setBranches(list);
      setActiveBranchId((cur) => cur ?? list.find((b) => b.inScope)?.id ?? null);
    }
    setMe(profile);
    return profile;
  }, []);

  const startSession = useCallback(async (token: string) => {
    await saveToken(token);
    setSession(token, () => void signOutLocal());
    return refresh();
  }, [refresh, signOutLocal]);

  useEffect(() => {
    void (async () => {
      const code = await initialHandoffCode();
      if (code) {
        try {
          const res = await api<{ token: string }>('/api/auth/handoff/redeem', { body: { code } });
          await startSession(res.token);
          setLoading(false);
          return;
        } catch {
          // Expired or used: fall through to any saved session, else the sign-in page.
        }
      }
      const token = await loadToken();
      if (token) {
        setSession(token, () => void signOutLocal());
        try {
          await refresh();
        } catch {
          await signOutLocal();
        }
      }
      setLoading(false);
    })();
  }, [refresh, signOutLocal, startSession]);

  const login = useCallback(async (username: string, password: string) => {
    const res = await api<{ token: string }>('/api/auth/login', { body: { username, password } });
    return startSession(res.token);
  }, [startSession]);

  const openDashboard = useCallback(async () => {
    const { code } = await api<{ code: string }>('/api/auth/handoff', { body: { target: 'dashboard' } });
    const url = `${DASHBOARD_URL}/?handoff=${encodeURIComponent(code)}`;
    if (Platform.OS === 'web') globalThis.location.assign(url);
    else await Linking.openURL(url);
  }, []);

  const logout = useCallback(async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    await signOutLocal();
  }, [signOutLocal]);

  const value = useMemo<AuthState>(() => ({
    loading,
    me,
    branches,
    myBranches: branches.filter((b) => b.inScope),
    activeBranchId,
    setActiveBranchId,
    can: (p) => !!me?.permissions.includes(p),
    login,
    logout,
    refresh: async () => { await refresh(); },
    openDashboard,
    dashboardAvailable: !!DASHBOARD_URL && !!me?.workspaces.includes('dashboard'),
  }), [loading, me, branches, activeBranchId, login, logout, refresh, openDashboard]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
