import Fastify, { type FastifyInstance } from 'fastify';
import type { BankingApi, DateRange } from './banking/client';
import { parseIsoDate, scoringWindowStart, todayUtc } from './dates';
import { AppError } from './errors';
import { computeReliability } from './scoring';
import type { InMemoryStore } from './store';
import { syncUser } from './sync';

export function buildApp(
  banking: BankingApi,
  store: InMemoryStore,
  now: () => Date = () => new Date(),
): FastifyInstance {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test' });

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.status).send({ error: { code: error.code, message: error.message } });
    }
    app.log.error(error);
    return reply.code(500).send({ error: { code: 'internal_error', message: 'Unexpected error' } });
  });

  app.get('/health', async () => ({ status: 'ok' }));

  app.post<{ Params: { userId: string }; Querystring: { from?: string; to?: string } }>(
    '/api/users/:userId/sync',
    async (req) => {
      const today = now();
      const range = resolveSyncRange(req.query, today);
      return syncUser(banking, store, req.params.userId, range, today);
    },
  );

  app.get<{ Params: { userId: string }; Querystring: { as_of?: string } }>(
    '/api/users/:userId/reliability',
    async (req) => {
      const { userId } = req.params;
      const asOf = parseIsoDate(req.query.as_of);
      if (asOf === null) throw new AppError(400, 'invalid_date', '"as_of" must be a valid date (YYYY-MM-DD)');

      const syncs = store.syncsFor(userId);
      if (syncs.length === 0) {
        throw new AppError(404, 'user_not_synced', `User ${userId} has not been synchronized`);
      }
      const from = scoringWindowStart(asOf);
      if (!syncs.some((sync) => sync.from <= from && sync.to >= asOf)) {
        throw new AppError(
          409,
          'sync_coverage_missing',
          `No completed sync covers ${from} through ${asOf}; sync that range first`,
        );
      }

      const score = computeReliability({
        asOf,
        transactions: store.transactionsFor(userId),
        categories: store.getCategories(),
        accounts: store.accountsFor(userId),
      });
      return { user_id: userId, as_of: asOf, ...score };
    },
  );

  return app;
}

function resolveSyncRange(query: { from?: string; to?: string }, now: Date): DateRange {
  const to = query.to === undefined ? todayUtc(now) : parseIsoDate(query.to);
  if (to === null) throw new AppError(400, 'invalid_date', '"to" must be a valid date (YYYY-MM-DD)');
  const from = query.from === undefined ? scoringWindowStart(to) : parseIsoDate(query.from);
  if (from === null) throw new AppError(400, 'invalid_date', '"from" must be a valid date (YYYY-MM-DD)');
  if (from > to) {
    throw new AppError(400, 'invalid_range', '"from" must not be after "to"');
  }
  return { from, to };
}
