import { useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { API_URL, getSessionToken } from './api';

export interface LiveEvent {
  seq: string;
  topic: string;
  eventType: string;
  payload: { transactionId: string; reference: string; status: string; [k: string]: unknown };
  createdAt: string;
}

const WS_URL = API_URL.replace(/^http/, 'ws') + '/ws';

/**
 * Live transaction events for the given branch.
 * - Authenticates with the session token (Authorization header on Android).
 * - Reconnects with exponential backoff (1s → 30s) and when the app returns to the foreground.
 * - On every (re)connect asks the server to replay everything after the last seq seen,
 *   so nothing published while offline is missed. Duplicate seqs are ignored.
 */
export function useLiveEvents(branchId: string | null, onEvent: (e: LiveEvent) => void) {
  const [connected, setConnected] = useState(false);
  const lastSeq = useRef<string | null>(null);
  const seen = useRef(new Set<string>());
  const handler = useRef(onEvent);
  useEffect(() => { handler.current = onEvent; });

  useEffect(() => {
    if (!branchId) return;
    let ws: WebSocket | null = null;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;

    const connect = () => {
      const token = getSessionToken();
      if (!token || closed) return;
      // React Native's WebSocket accepts headers as a third argument (not available in browsers).
      const RNWebSocket = WebSocket as unknown as new (url: string, protocols: string[] | null, options: { headers: Record<string, string> }) => WebSocket;
      // Browsers cannot set headers on a WebSocket, so the web preview uses the server's ?token= fallback.
      ws = Platform.OS === 'web'
        ? new WebSocket(`${WS_URL}?token=${encodeURIComponent(token)}`)
        : new RNWebSocket(WS_URL, null, { headers: { Authorization: `Bearer ${token}` } });
      ws.onopen = () => {
        retry = 0;
        setConnected(true);
        ws?.send(JSON.stringify({ type: 'subscribe', branchIds: [branchId], ...(lastSeq.current ? { afterSeq: lastSeq.current } : {}) }));
      };
      ws.onmessage = (msg) => {
        const data = JSON.parse(String(msg.data));
        if (data.type !== 'event' || seen.current.has(data.seq)) return;
        seen.current.add(data.seq);
        if (!lastSeq.current || BigInt(data.seq) > BigInt(lastSeq.current)) lastSeq.current = data.seq;
        handler.current(data as LiveEvent);
      };
      ws.onclose = () => {
        setConnected(false);
        if (closed) return;
        const delay = Math.min(30_000, 1000 * 2 ** retry++);
        timer = setTimeout(connect, delay);
      };
      ws.onerror = () => ws?.close();
    };

    connect();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && ws && ws.readyState !== WebSocket.OPEN && ws.readyState !== WebSocket.CONNECTING) {
        if (timer) clearTimeout(timer);
        retry = 0;
        connect();
      }
    });
    return () => {
      closed = true;
      sub.remove();
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }, [branchId]);

  return { connected };
}
