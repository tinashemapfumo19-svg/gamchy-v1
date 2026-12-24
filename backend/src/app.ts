import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { ZodError } from 'zod';
import { config } from './config.js';
import { AppError } from './errors.js';
import { authRouter } from './routes/auth.js';
import { healthRouter } from './routes/health.js';
import { rolesRouter, usersRouter } from './routes/users.js';
import { branchesRouter } from './routes/branches.js';
import { adminRouter } from './routes/admin.js';
import { customersRouter } from './routes/customers.js';
import { transactionsRouter } from './routes/transactions.js';
import { eventsRouter } from './routes/events.js';
import { cashRouter } from './routes/cash.js';
import { reportsRouter } from './routes/reports.js';
import { webhooksRouter } from './routes/webhooks.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind the HTTPS reverse proxy on the VPS
  app.use(helmet());
  app.use(cors({ origin: config.CORS_ORIGINS ? config.CORS_ORIGINS.split(',') : false }));
  // Webhooks need the raw body for signature verification, so they are mounted before the JSON parser.
  app.use('/api/webhooks', webhooksRouter);
  app.use(express.json({ limit: '100kb' }));

  app.use('/api/health', healthRouter);
  // Unauthenticated entry points: sign-in and hand-off redemption.
  for (const path of ['/api/auth/login', '/api/auth/handoff/redeem']) {
    app.use(path, rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false }));
  }
  app.use('/api/auth', authRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/roles', rolesRouter);
  app.use('/api/branches', branchesRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/customers', customersRouter);
  app.use('/api/transactions', transactionsRouter);
  app.use('/api/events', eventsRouter);
  app.use('/api/cash', cashRouter);
  app.use('/api/reports', reportsRouter);

  app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Route not found')));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid request', details: err.issues } });
    }
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof SyntaxError && 'body' in (err as object)) {
      return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Malformed JSON body' } });
    }
    console.error('unhandled error', err);
    res.status(500).json({ error: { code: 'INTERNAL', message: 'An unexpected error occurred' } });
  });

  return app;
}
