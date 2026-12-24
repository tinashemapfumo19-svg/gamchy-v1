import { useEffect, useRef, useState } from 'react';
import { API_URL, tokenStore } from './api';

/** Calls onEvent for each live event; reconnects with backoff. Browsers cannot set headers, so the token goes in the query. */
export function useLive(onEvent: () => void) {
  const [connected, setConnected] = useState(false);
  const cb = useRef(onEvent);
  useEffect(() => { cb.current = onEvent; }, [onEvent]);
  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry = 0;
    let timer: number | undefined;
    let closed = false;
    const connect = () => {
      const token = tokenStore.get();
      if (!token || closed) return;
      ws = new WebSocket(`${API_URL.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(token)}`);
      ws.onopen = () => { retry = 0; setConnected(true); };
      ws.onmessage = (m) => { if (JSON.parse(m.data).type === 'event') cb.current(); };
      ws.onclose = () => {
        setConnected(false);
        if (!closed) timer = window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** retry++));
      };
    };
    connect();
    return () => { closed = true; window.clearTimeout(timer); ws?.close(); };
  }, []);
  return connected;
}
