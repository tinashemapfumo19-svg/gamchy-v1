import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * The app only ever talks to the Gamchy API over HTTP(S) with a session token.
 * It never holds database credentials, HMAC keys or any other server secret.
 */
const configuredUrl = (process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:3000').replace(/\/$/, '');
// 10.0.2.2 is the Android emulator's alias for the host; a browser preview reaches the host as localhost.
export const API_URL = Platform.OS === 'web' ? configuredUrl.replace('10.0.2.2', 'localhost') : configuredUrl;

/** Where managers and administrators are sent after the shared sign-in page. */
const configuredDashboard = (process.env.EXPO_PUBLIC_DASHBOARD_URL ?? '').replace(/\/$/, '');
export const DASHBOARD_URL = Platform.OS === 'web' ? configuredDashboard.replace('10.0.2.2', 'localhost') : configuredDashboard;

const TOKEN_KEY = 'gamchy.session';

// Browser preview only: SecureStore has no web implementation, so the token lives in sessionStorage
// (cleared when the tab closes). The Android app always uses the device keystore via SecureStore.
const isWeb = Platform.OS === 'web';

export async function loadToken(): Promise<string | null> {
  if (isWeb) return globalThis.sessionStorage?.getItem(TOKEN_KEY) ?? null;
  return SecureStore.getItemAsync(TOKEN_KEY);
}
export async function saveToken(token: string): Promise<void> {
  if (isWeb) return globalThis.sessionStorage?.setItem(TOKEN_KEY, token);
  await SecureStore.setItemAsync(TOKEN_KEY, token);
}
export async function clearToken(): Promise<void> {
  if (isWeb) return globalThis.sessionStorage?.removeItem(TOKEN_KEY);
  await SecureStore.deleteItemAsync(TOKEN_KEY);
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

let currentToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setSession(token: string | null, unauthorizedHandler?: () => void) {
  currentToken = token;
  if (unauthorizedHandler) onUnauthorized = unauthorizedHandler;
}

export function getSessionToken() {
  return currentToken;
}

/** Random key for Idempotency-Key headers, so a retried request never creates a duplicate transfer. */
export function newIdempotencyKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function api<T>(
  path: string,
  opts: { method?: string; body?: unknown; idempotencyKey?: string; query?: Record<string, string | undefined> } = {},
): Promise<T> {
  const qs = opts.query
    ? '?' + Object.entries(opts.query).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v!)}`).join('&')
    : '';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (currentToken) headers.Authorization = `Bearer ${currentToken}`;
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}${qs}`, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the Gamchy server. Check your connection.');
  }
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string; details?: unknown } }).error ?? {};
    if (res.status === 401 && path !== '/api/auth/login') onUnauthorized?.();
    throw new ApiError(res.status, err.code ?? 'ERROR', err.message ?? `Request failed (${res.status})`, err.details);
  }
  return json as T;
}

// ───────── API types (subset used by the app) ─────────

export interface Me {
  id: string;
  username: string;
  fullName: string;
  mustChangePassword: boolean;
  roles: string[];
  permissions: string[];
  branchIds: string[];
  globalScope: boolean;
  /** Apps this account may use, and the one it starts in (decided by the server from its roles). */
  workspaces: ('agent' | 'dashboard')[];
  home: 'agent' | 'dashboard';
}

export interface Branch {
  id: string; code: string; name: string; countryCode: string; currency: string; active: boolean; inScope: boolean;
}

export interface Party { customerId: string | null; fullName: string; phone: string; idType: string | null; idNumberMasked: string | null }

export interface Transaction {
  id: string;
  reference: string;
  status: string;
  paymentStatus: string;
  payoutStatus: string;
  sendingBranch: { id: string; code: string; name: string };
  receivingBranch: { id: string; code: string; name: string };
  sendCurrency: string;
  payoutCurrency: string;
  sendAmount: string;
  commissionAmount: string;
  totalCollectAmount: string;
  exchangeRate: string;
  payoutAmount: string;
  sender: Party | null;
  recipient: Party | null;
  createdAt: string;
  fundedAt: string | null;
  paidOutAt: string | null;
}

export interface Customer {
  id: string; fullName: string; phone: string; countryCode: string; category: string | null;
  identification: { idType: string; idNumberMasked: string } | null; whatsappOptIn: boolean;
  /** Present on name-search results only. */
  sentTransfers?: number; lastSentAt?: string | null;
}

/** Someone a sender has paid before (GET /api/customers/:id/recipients), for repeat transfers. */
export interface SavedRecipient {
  customerId: string | null; fullName: string; phone: string; countryCode: string;
  lastBranchId: string; lastBranchName: string; lastSentAt: string; transfers: number;
}

export interface Quote {
  sendCurrency: string; payoutCurrency: string; sendAmount: string; commissionAmount: string;
  totalCollectAmount: string; exchangeRate: string; payoutAmount: string;
}
