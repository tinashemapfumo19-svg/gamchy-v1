import { createServer } from 'node:http';
import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { Hub } from './realtime/hub.js';
import { startRelay } from './realtime/relay.js';
import { attachWebSocket } from './realtime/ws.js';
import { createProvider } from './notifications/index.js';
import { startNotificationWorker } from './notifications/worker.js';

const app = createApp();
const server = createServer(app);
const hub = new Hub();
const wss = attachWebSocket(server, hub);

const stops: Array<() => void> = [];
if (config.WORKERS_ENABLED) {
  stops.push(startRelay(hub));
  const provider = createProvider();
  stops.push(startNotificationWorker(provider));
  console.log(`workers started (outbox relay, notifications via ${provider.name} provider)`);
}

server.listen(config.PORT, () => {
  console.log(`Gamchy API listening on port ${config.PORT} (${config.NODE_ENV}); WebSocket at /ws`);
  if (config.EXPOSE_DEV_PAYOUT_CODES) console.warn('EXPOSE_DEV_PAYOUT_CODES is on: payout codes appear in API responses');
});

async function shutdown(signal: string) {
  console.log(`${signal} received, shutting down`);
  for (const stop of stops) stop();
  for (const client of wss.clients) client.close(1001, 'Server shutting down');
  server.close(() => void pool.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
