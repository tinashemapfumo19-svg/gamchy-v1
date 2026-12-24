import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { authenticateToken } from '../auth/middleware.js';
import type { AuthContext } from '../auth/context.js';
import type { Hub } from './hub.js';
import { allowedTopics, canSubscribe, eventsAfter } from './events.js';

const REVALIDATE_MS = 60_000;
const PING_MS = 30_000;

const clientMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe'),
    branchIds: z.array(z.string().uuid()).optional(),
    /** Replay events after this seq before switching to live delivery. */
    afterSeq: z.string().regex(/^\d+$/).optional(),
  }),
  z.object({ type: z.literal('ping') }),
]);

/** Bearer token from the Authorization header (native clients) or ?token= (browsers cannot set headers). */
function tokenFrom(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  const m = header ? /^Bearer\s+(.+)$/i.exec(header) : null;
  if (m) return m[1];
  const url = new URL(req.url ?? '/', 'http://localhost');
  return url.searchParams.get('token');
}

/**
 * WebSocket endpoint /ws.
 *  - Authenticated at upgrade time; refused with HTTP 401 otherwise.
 *  - On connect the client is subscribed to every branch it may see; a `subscribe` message can
 *    narrow that and ask for replay (`afterSeq`). Branches outside the user's scope are ignored.
 *  - The session is re-checked every minute; a revoked session or deactivated user is disconnected (4401).
 *  - Messages: {type:"ready",topics,all} | {type:"event",seq,topic,eventType,payload,createdAt} | {type:"error",message}
 */
export function attachWebSocket(server: Server, hub: Hub) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const token = tokenFrom(req);
    void (async () => {
      const ctx = token ? await authenticateToken(token).catch(() => null) : null;
      if (!ctx || ctx.mustChangePassword || !canSubscribe(ctx)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, ctx, token!, hub));
    })();
  });

  return wss;
}

function onConnection(ws: WebSocket, initial: AuthContext, token: string, hub: Hub) {
  let ctx = initial;
  let scope = allowedTopics(ctx);
  let replaying = false;
  const buffered: Parameters<typeof send>[0][] = [];
  const sent = new Set<string>();

  function send(msg: { type: string; seq?: string; [k: string]: unknown }) {
    if (ws.readyState !== ws.OPEN) return;
    ws.send(JSON.stringify(msg));
  }

  const subscriber = {
    get topics() { return scope.topics; },
    get all() { return scope.all; },
    send(e: { seq: string; topic: string; eventType: string; payload: unknown; createdAt: Date }) {
      const msg = { type: 'event', ...e };
      if (replaying) buffered.push(msg);
      else if (!sent.has(e.seq)) { sent.add(e.seq); send(msg); }
    },
  };
  const remove = hub.add(subscriber);

  const ready = () => send({ type: 'ready', all: scope.all, topics: [...scope.topics] });
  ready();

  ws.on('message', (raw) => {
    void (async () => {
      let parsed;
      try {
        parsed = clientMessage.parse(JSON.parse(raw.toString()));
      } catch {
        send({ type: 'error', message: 'Invalid message' });
        return;
      }
      if (parsed.type === 'ping') {
        send({ type: 'pong' });
        return;
      }
      scope = allowedTopics(ctx, parsed.branchIds);
      if (parsed.afterSeq !== undefined) {
        // Buffer live events during replay, then flush them in order without duplicates.
        replaying = true;
        try {
          let after = parsed.afterSeq;
          for (;;) {
            const batch = await eventsAfter(scope, after, 500);
            for (const e of batch) {
              if (!sent.has(e.seq)) { sent.add(e.seq); send({ type: 'event', ...e }); }
            }
            if (batch.length < 500) break;
            after = batch[batch.length - 1].seq;
          }
        } finally {
          replaying = false;
          for (const msg of buffered.splice(0)) {
            if (msg.seq && !sent.has(msg.seq)) { sent.add(msg.seq); send(msg); }
          }
        }
      }
      ready();
    })();
  });

  const ping = setInterval(() => { if (ws.readyState === ws.OPEN) ws.ping(); }, PING_MS);
  const revalidate = setInterval(() => {
    void authenticateToken(token).then((fresh) => {
      if (!fresh || fresh.mustChangePassword || !canSubscribe(fresh)) {
        ws.close(4401, 'Session ended');
        return;
      }
      ctx = fresh; // picks up branch reassignments
    }).catch(() => undefined);
  }, REVALIDATE_MS);

  // Bound memory for the de-duplication set.
  const trim = setInterval(() => { if (sent.size > 10_000) sent.clear(); }, PING_MS);

  ws.on('close', () => {
    remove();
    clearInterval(ping);
    clearInterval(revalidate);
    clearInterval(trim);
  });
}
