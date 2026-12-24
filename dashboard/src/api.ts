/** Every page reads real data from the Gamchy API. There is no mock data. */
export const API_URL = (import.meta.env.VITE_API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
/** The branch agent app (web build). Counter staff who sign in here are handed off to it. Optional. */
export const AGENT_APP_URL = (import.meta.env.VITE_AGENT_APP_URL ?? '').replace(/\/$/, '');

const TOKEN_KEY = 'gamchy.dashboard.token';
// sessionStorage: the token is gone when the browser tab closes.
export const tokenStore = {
  get: () => sessionStorage.getItem(TOKEN_KEY),
  set: (t: string) => sessionStorage.setItem(TOKEN_KEY, t),
  clear: () => sessionStorage.removeItem(TOKEN_KEY),
};

export class ApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let onUnauthorized: () => void = () => undefined;
export const setUnauthorizedHandler = (fn: () => void) => { onUnauthorized = fn; };

export async function api<T>(path: string, opts: { method?: string; body?: unknown; query?: Record<string, string | undefined>; idempotencyKey?: string } = {}): Promise<T> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== '') params.set(k, v);
  const qs = params.toString() ? `?${params}` : '';
  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = tokenStore.get();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}${qs}`, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'NETWORK', `Cannot reach the API at ${API_URL}`);
  }
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = (json as { error?: { code?: string; message?: string; details?: unknown } }).error ?? {};
    if (res.status === 401 && path !== '/api/auth/login') onUnauthorized();
    const issues = Array.isArray(e.details) ? ': ' + (e.details as Array<{ path?: unknown[]; message?: string }>).map((i) => `${(i.path ?? []).join('.')} ${i.message}`).join('; ') : '';
    throw new ApiError(res.status, e.code ?? 'ERROR', (e.message ?? `Request failed (${res.status})`) + issues, e.details);
  }
  return json as T;
}

export const newKey = () => crypto.randomUUID();

export interface Me {
  id: string; username: string; fullName: string; mustChangePassword: boolean; roles: string[]; permissions: string[];
  branchIds: string[]; globalScope: boolean;
  /** Apps this account may use and the one it starts in (decided by the server from its roles). */
  workspaces: Array<'agent' | 'dashboard'>; home: 'agent' | 'dashboard';
}

/** Reads and removes a ?handoff= code (from the agent app) from the address bar. */
export function takeHandoffCode(): string | null {
  const url = new URL(window.location.href);
  const code = url.searchParams.get('handoff');
  if (!code) return null;
  url.searchParams.delete('handoff');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  return code;
}

/** Opens the agent app already signed in, using a single-use hand-off code. */
export async function openAgentApp() {
  const { code } = await api<{ code: string }>('/api/auth/handoff', { body: { target: 'agent' } });
  window.location.assign(`${AGENT_APP_URL}/?handoff=${encodeURIComponent(code)}`);
}
export interface Branch { id: string; code: string; name: string; countryCode: string; currency: string; timezone: string; active: boolean; inScope: boolean }
export interface Party { fullName: string; phone: string; idNumberMasked: string | null }
export interface Transaction {
  id: string; reference: string; status: string; paymentStatus: string; payoutStatus: string;
  sendingBranch: { id: string; code: string; name: string }; receivingBranch: { id: string; code: string; name: string };
  sendCurrency: string; payoutCurrency: string; sendAmount: string; commissionAmount: string; totalCollectAmount: string;
  exchangeRate: string; payoutAmount: string; sender: Party | null; recipient: Party | null; feeSnapshot: Record<string, unknown>;
  rateSnapshot: Record<string, unknown>; createdAt: string; fundedAt: string | null; paidOutAt: string | null;
}
