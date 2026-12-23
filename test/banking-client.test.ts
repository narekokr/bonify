import { describe, expect, it } from 'vitest';
import { HttpBankingApi } from '../src/banking/client';

const tx = (id: string) => ({
  id,
  account_id: 'acc_1',
  amount: -10,
  currency: 'EUR',
  date: '2026-01-15',
  merchant_category_code: '5411',
});

function fakeFetch(pages: Record<string, unknown>, status = 200) {
  const urls: URL[] = [];
  const fetchFn = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    urls.push(url);
    const body = pages[url.searchParams.get('cursor') ?? 'first'];
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { fetchFn, urls };
}

const range = { from: '2025-09-01', to: '2026-02-20' };

describe('HttpBankingApi.getTransactions', () => {
  it('follows cursors until next_cursor is null and returns every page', async () => {
    const { fetchFn, urls } = fakeFetch({
      first: { transactions: [tx('t1'), tx('t2')], next_cursor: 'c1' },
      c1: { transactions: [tx('t3')], next_cursor: 'c2' },
      c2: { transactions: [tx('t4')], next_cursor: null },
    });

    const result = await new HttpBankingApi('http://bank', 'key', fetchFn).getTransactions('acc_1', range);

    expect(result.map((t) => t.id)).toEqual(['t1', 't2', 't3', 't4']);
    expect(urls).toHaveLength(3);
    expect(urls[0]?.searchParams.get('from')).toBe('2025-09-01');
    expect(urls[2]?.searchParams.get('to')).toBe('2026-02-20');
  });

  it('fails instead of looping when the cursor repeats', async () => {
    const { fetchFn } = fakeFetch({
      first: { transactions: [tx('t1')], next_cursor: 'c1' },
      c1: { transactions: [tx('t2')], next_cursor: 'c1' },
    });

    await expect(
      new HttpBankingApi('http://bank', 'key', fetchFn).getTransactions('acc_1', range),
    ).rejects.toMatchObject({ status: 502, code: 'banking_api_error' });
  });

  it('rejects a malformed transaction rather than storing it', async () => {
    const { fetchFn } = fakeFetch({
      first: { transactions: [{ ...tx('t1'), date: '2026-02-30' }], next_cursor: null },
    });

    await expect(
      new HttpBankingApi('http://bank', 'key', fetchFn).getTransactions('acc_1', range),
    ).rejects.toMatchObject({ code: 'banking_api_error' });
  });
});
