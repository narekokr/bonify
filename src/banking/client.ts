import { z } from 'zod';
import type { IsoDate } from '../dates';
import { AppError } from '../errors';

const text = z.string().min(1);

const BankAccountSchema = z.object({
  id: text,
  type: text,
  currency: text,
  balance: z.number(),
});

const BankTransactionSchema = z.object({
  id: text,
  account_id: text,
  amount: z.number(),
  currency: text,
  date: z.iso.date(),
  merchant_category_code: text,
});

const MerchantCategorySchema = z.object({
  code: text,
  name: text,
  group: text,
});

const AccountsResponse = z.object({ accounts: z.array(BankAccountSchema) });
const CategoriesResponse = z.object({ categories: z.array(MerchantCategorySchema) });
const TransactionsPage = z.object({
  transactions: z.array(BankTransactionSchema),
  next_cursor: text.nullish(),
});

export type BankAccount = z.infer<typeof BankAccountSchema>;
export type BankTransaction = z.infer<typeof BankTransactionSchema>;
export type MerchantCategory = z.infer<typeof MerchantCategorySchema>;

export interface DateRange {
  from: IsoDate;
  to: IsoDate;
}

export interface BankingApi {
  getAccounts(userId: string): Promise<BankAccount[]>;
  getTransactions(accountId: string, range: DateRange): Promise<BankTransaction[]>;
  getMerchantCategories(): Promise<MerchantCategory[]>;
}

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_PAGES = 2_000;

export class HttpBankingApi implements BankingApi {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async getAccounts(userId: string): Promise<BankAccount[]> {
    const res = await this.request(`/users/${encodeURIComponent(userId)}/accounts`);
    if (res.status === 404) {
      throw new AppError(404, 'user_not_found', `Banking API has no user ${userId}`);
    }
    return (await this.parse(res, AccountsResponse)).accounts;
  }

  async getTransactions(accountId: string, range: DateRange): Promise<BankTransaction[]> {
    const transactions: BankTransaction[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | null = null;

    for (let page = 0; page < MAX_PAGES; page++) {
      const query = new URLSearchParams({ from: range.from, to: range.to });
      if (cursor) query.set('cursor', cursor);
      const res = await this.request(`/accounts/${encodeURIComponent(accountId)}/transactions?${query}`);
      const body = await this.parse(res, TransactionsPage);
      transactions.push(...body.transactions);

      const next = body.next_cursor ?? null;
      if (next === null) return transactions;
      if (seenCursors.has(next)) throw new AppError(502, 'banking_api_error', 'Banking API returned a repeated cursor');
      seenCursors.add(next);
      cursor = next;
    }
    throw new AppError(502, 'banking_api_error', `Banking API pagination exceeded ${MAX_PAGES} pages`);
  }

  async getMerchantCategories(): Promise<MerchantCategory[]> {
    const res = await this.request('/dictionaries/merchant-categories');
    return (await this.parse(res, CategoriesResponse)).categories;
  }

  private async request(path: string): Promise<Response> {
    try {
      return await this.fetchFn(`${this.baseUrl}${path}`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (cause) {
      throw new AppError(502, 'banking_api_error', `Banking API request failed: ${(cause as Error).message}`);
    }
  }

  private async parse<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
    if (!res.ok) throw new AppError(502, 'banking_api_error', `Banking API responded with HTTP ${res.status}`);
    const body: unknown = await res.json().catch(() => undefined);
    const result = schema.safeParse(body);
    if (!result.success) {
      const issue = result.error.issues[0];
      throw new AppError(
        502,
        'banking_api_error',
        `Banking API returned an unexpected payload at "${issue?.path.join('.')}": ${issue?.message}`,
      );
    }
    return result.data;
  }
}
