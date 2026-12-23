import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import type { BankingApi } from '../src/banking/client';
import { InMemoryStore } from '../src/store';

const banking: BankingApi = {
  getAccounts: async () => [{ id: 'chk', type: 'checking', currency: 'EUR', balance: 0 }],
  getTransactions: async () => [
    { id: 't1', account_id: 'chk', amount: 2000, currency: 'EUR', date: '2026-01-28', merchant_category_code: '9001' },
    { id: 't2', account_id: 'chk', amount: -800, currency: 'EUR', date: '2026-02-01', merchant_category_code: '6513' },
  ],
  getMerchantCategories: async () => [
    { code: '9001', name: 'Salary', group: 'income' },
    { code: '6513', name: 'Rent', group: 'essential' },
  ],
};

function setup() {
  const app = buildApp(banking, new InMemoryStore());
  const sync = (from: string, to: string) =>
    app.inject({ method: 'POST', url: `/api/users/user_1/sync?from=${from}&to=${to}` });
  const reliability = (query: string, userId = 'user_1') =>
    app.inject({ method: 'GET', url: `/api/users/${userId}/reliability${query}` });
  return { sync, reliability };
}

describe('GET /api/users/:userId/reliability', () => {
  it('returns the score once a sync covers the window', async () => {
    const { sync, reliability } = setup();
    await sync('2025-09-01', '2026-02-20');

    const res = await reliability('?as_of=2026-02-20');

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      user_id: 'user_1',
      as_of: '2026-02-20',
      window: { from: '2025-09-01', to: '2026-02-20' },
      currency: 'EUR',
      metrics: { income_regularity: 0.17, income_coverage_ratio: 2.5 },
    });
  });

  it.each([
    '',
    '?as_of=',
    '?as_of=2026-02-30',
    '?as_of=2026-2-20',
    '?as_of=20-02-2026',
    '?as_of=0050-03-10',
    '?as_of=2026-02-20T00:00:00Z',
  ])('rejects as_of "%s" with 400', async (query) => {
    const { sync, reliability } = setup();
    await sync('2025-09-01', '2026-02-20');

    const res = await reliability(query);

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('invalid_date');
  });

  it('returns 404 for a user that has not been synchronized', async () => {
    const { reliability } = setup();
    const res = await reliability('?as_of=2026-02-20');
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('user_not_synced');
  });

  it.each([
    ['starts after the window start', '2025-09-02', '2026-02-20'],
    ['ends before as_of', '2025-09-01', '2026-02-19'],
  ])('returns 409 when the sync %s', async (_case, from, to) => {
    const { sync, reliability } = setup();
    await sync(from, to);

    const res = await reliability('?as_of=2026-02-20');

    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('sync_coverage_missing');
  });

  it('requires one sync to cover the window; two partial syncs do not combine', async () => {
    const { sync, reliability } = setup();
    await sync('2025-09-01', '2025-12-31');
    await sync('2026-01-01', '2026-02-20');

    const res = await reliability('?as_of=2026-02-20');

    expect(res.statusCode).toBe(409);
  });
});
