import type { BankAccount, DateRange, MerchantCategory } from './banking/client';
import type { IsoDate } from './dates';

export interface StoredTransaction {
  id: string;
  userId: string;
  accountId: string;
  amountCents: number; // negative = debit
  date: IsoDate;
  categoryCode: string;
}

export interface CompletedSync extends DateRange {
  completedAt: string;
}

export class InMemoryStore {
  private readonly transactions = new Map<string, StoredTransaction>();
  private readonly accounts = new Map<string, BankAccount[]>();
  private readonly syncs = new Map<string, CompletedSync[]>();
  private categories: MerchantCategory[] = [];

  addTransaction(transaction: StoredTransaction): boolean {
    if (this.transactions.has(transaction.id)) return false;
    this.transactions.set(transaction.id, transaction);
    return true;
  }

  transactionsFor(userId: string): StoredTransaction[] {
    return [...this.transactions.values()].filter((t) => t.userId === userId);
  }

  saveAccounts(userId: string, accounts: BankAccount[]): void {
    this.accounts.set(userId, accounts);
  }

  accountsFor(userId: string): BankAccount[] {
    return this.accounts.get(userId) ?? [];
  }

  saveCategories(categories: MerchantCategory[]): void {
    this.categories = categories;
  }

  getCategories(): MerchantCategory[] {
    return this.categories;
  }

  recordSync(userId: string, sync: CompletedSync): void {
    this.syncs.set(userId, [...this.syncsFor(userId), sync]);
  }

  syncsFor(userId: string): CompletedSync[] {
    return this.syncs.get(userId) ?? [];
  }
}
