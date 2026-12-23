import type { BankingApi, BankTransaction, DateRange } from './banking/client';
import { AppError } from './errors';
import type { InMemoryStore } from './store';

const SUPPORTED_CURRENCY = 'EUR';

export interface SyncSummary {
  user_id: string;
  synced_accounts: number;
  new_transactions: number;
  duplicate_transactions: number;
  synced_from: string;
  synced_to: string;
}

// fetch everything first, write only if all Banking API calls succeeded,
// otherwise a failed sync could record coverage it doesn't have
export async function syncUser(
  banking: BankingApi,
  store: InMemoryStore,
  userId: string,
  range: DateRange,
  now: Date,
): Promise<SyncSummary> {
  const accounts = await banking.getAccounts(userId);
  const categories = await banking.getMerchantCategories();

  const fetched: BankTransaction[] = [];
  for (const account of accounts) {
    fetched.push(...(await banking.getTransactions(account.id, range)));
  }

  const currencies = [...accounts, ...fetched].map((item) => item.currency);
  const unsupported = currencies.find((currency) => currency !== SUPPORTED_CURRENCY);
  if (unsupported) {
    throw new AppError(422, 'unsupported_currency', `Only EUR is supported, got ${unsupported}`);
  }

  store.saveCategories(categories);
  store.saveAccounts(userId, accounts);

  let newTransactions = 0;
  for (const tx of fetched) {
    const added = store.addTransaction({
      id: tx.id,
      userId,
      accountId: tx.account_id,
      amountCents: Math.round(tx.amount * 100),
      date: tx.date,
      categoryCode: tx.merchant_category_code,
    });
    if (added) newTransactions++;
  }

  store.recordSync(userId, { ...range, completedAt: now.toISOString() });

  return {
    user_id: userId,
    synced_accounts: accounts.length,
    new_transactions: newTransactions,
    duplicate_transactions: fetched.length - newTransactions,
    synced_from: range.from,
    synced_to: range.to,
  };
}
