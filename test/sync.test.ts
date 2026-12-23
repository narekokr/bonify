import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import type { BankingApi, BankTransaction, DateRange } from '../src/banking/client';
import { AppError } from '../src/errors';
import { InMemoryStore } from '../src/store';

const tx = (id: string, account_id: string, date = '2026-01-15'): BankTransaction => ({
  id,
  account_id,
  amount: -12.34,
  currency: 'EUR',
  date,
  merchant_category_code: '5411',
});

class FakeBanking implements BankingApi {
  requestedRanges: DateRange[] = [];
  failOnAccount: string | null = null;
  transactions: Record<string, BankTransaction[]> = {
    acc_chk: [tx('t1', 'acc_chk'), tx('t2', 'acc_chk')],
    acc_sav: [tx('t3', 'acc_sav')],
  };

  async getAccounts(userId: string) {
    if (userId !== 'user_1') throw new AppError(404, 'user_not_found', 'no such user');
    return Object.keys(this.transactions).map((id) => ({ id, type: 'checking', currency: 'EUR', balance: 100 }));
  }

  async getTransactions(accountId: string, range: DateRange) {
    this.requestedRanges.push(range);
    if (accountId === this.failOnAccount) throw new AppError(502, 'banking_api_error', 'boom');
    return this.transactions[accountId] ?? [];
  }

  async getMerchantCategories() {
    return [{ code: '5411', name: 'Grocery Stores', group: 'essential' }];
  }
}

function setup() {
  const banking = new FakeBanking();
  const store = new InMemoryStore();
  const app = buildApp(banking, store, () => new Date('2026-02-20T23:30:00Z'));
  const sync = (query = '') => app.inject({ method: 'POST', url: `/api/users/user_1/sync${query}` });
  return { banking, store, app, sync };
}

describe('POST /api/users/:userId/sync', () => {
  it('stores transactions from every account and returns a summary', async () => {
    const { sync, store } = setup();

    const res = await sync('?from=2025-09-01&to=2026-02-20');

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      user_id: 'user_1',
      synced_accounts: 2,
      new_transactions: 3,
      duplicate_transactions: 0,
      synced_from: '2025-09-01',
      synced_to: '2026-02-20',
    });
    expect(store.transactionsFor('user_1')).toHaveLength(3);
    expect(store.transactionsFor('user_1')[0]?.amountCents).toBe(-1234);
  });

  it('is idempotent: a re-sync adds nothing and only picks up new ids', async () => {
    const { sync, store, banking } = setup();
    await sync();

    const repeat = await sync();
    expect(repeat.json()).toMatchObject({ new_transactions: 0, duplicate_transactions: 3 });

    banking.transactions.acc_chk?.push(tx('t4', 'acc_chk'));
    const next = await sync();
    expect(next.json()).toMatchObject({ new_transactions: 1, duplicate_transactions: 3 });
    expect(store.transactionsFor('user_1')).toHaveLength(4);
  });

  it('counts an id repeated within one sync as a duplicate', async () => {
    const { sync, store, banking } = setup();
    banking.transactions.acc_sav?.push(tx('t1', 'acc_sav'));

    const res = await sync();

    expect(res.json()).toMatchObject({ new_transactions: 3, duplicate_transactions: 1 });
    expect(store.transactionsFor('user_1')).toHaveLength(3);
  });

  it('stores nothing and records no coverage when any Banking API call fails', async () => {
    const { sync, store, banking } = setup();
    banking.failOnAccount = 'acc_sav';

    const res = await sync();

    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: { code: 'banking_api_error', message: 'boom' } });
    expect(store.transactionsFor('user_1')).toHaveLength(0);
    expect(store.syncsFor('user_1')).toHaveLength(0);
  });

  it('defaults to the scoring window ending today (UTC)', async () => {
    const { sync, banking, store } = setup();

    await sync();

    expect(banking.requestedRanges[0]).toEqual({ from: '2025-09-01', to: '2026-02-20' });
    expect(store.syncsFor('user_1')).toEqual([
      { from: '2025-09-01', to: '2026-02-20', completedAt: '2026-02-20T23:30:00.000Z' },
    ]);
  });

  it.each(['?from=2026-02-30', '?to=20260220', '?from=2026-03-01&to=2026-02-01'])(
    'rejects an invalid range %s without calling the Banking API',
    async (query) => {
      const { sync, banking } = setup();

      const res = await sync(query);

      expect(res.statusCode).toBe(400);
      expect(banking.requestedRanges).toHaveLength(0);
    },
  );

  it('returns 404 for a user the Banking API does not know', async () => {
    const { app } = setup();
    const res = await app.inject({ method: 'POST', url: '/api/users/nobody/sync' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('user_not_found');
  });
});
