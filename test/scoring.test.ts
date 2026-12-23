import { describe, expect, it } from 'vitest';
import { scoringWindowMonths, scoringWindowStart } from '../src/dates';
import { computeReliability, coveragePointsFor } from '../src/scoring';
import type { StoredTransaction } from '../src/store';

const categories = [
  { code: 'RENT', name: 'Rent', group: 'essential' },
  { code: 'FOOD', name: 'Groceries', group: 'essential' },
  { code: 'PAY', name: 'Salary', group: 'income' },
  { code: 'SAVE', name: 'Savings', group: 'savings' },
  { code: 'BET', name: 'Gambling', group: 'high_risk' },
  { code: 'FEE', name: 'Late fees', group: 'fees' },
];
const accounts = [
  { id: 'chk', type: 'checking', currency: 'EUR', balance: 0 },
  { id: 'sav', type: 'savings', currency: 'EUR', balance: 0 },
];

let nextId = 0;
const tx = (date: string, euros: number, categoryCode: string, accountId = 'chk'): StoredTransaction => ({
  id: `t${nextId++}`,
  userId: 'u',
  accountId,
  amountCents: Math.round(euros * 100),
  date,
  categoryCode,
});

const score = (transactions: StoredTransaction[], asOf = '2026-02-20') =>
  computeReliability({ asOf, transactions, categories, accounts });

describe('scoring window', () => {
  it('spans the as_of month plus the five preceding months, across a year boundary', () => {
    expect(scoringWindowStart('2026-02-20')).toBe('2025-09-01');
    expect(scoringWindowMonths('2026-02-20')).toEqual([
      '2025-09',
      '2025-10',
      '2025-11',
      '2025-12',
      '2026-01',
      '2026-02',
    ]);
  });

  it('does not overflow when as_of is a day that earlier months lack', () => {
    expect(scoringWindowStart('2026-07-31')).toBe('2026-02-01');
    expect(scoringWindowStart('2026-03-31')).toBe('2025-10-01');
  });

  it('includes the first day and as_of, excludes the days just outside', () => {
    const result = score([
      tx('2025-08-31', 5000, 'PAY'),
      tx('2025-09-01', 1000, 'PAY'),
      tx('2026-02-20', 1000, 'PAY'),
      tx('2026-02-21', 5000, 'PAY'),
      tx('2025-09-01', -1000, 'RENT'),
    ]);

    expect(result.window).toEqual({ from: '2025-09-01', to: '2026-02-20' });
    expect(result.metrics.income_regularity).toBe(0.33);
    expect(result.metrics.income_coverage_ratio).toBe(2);
  });
});

describe('computeReliability', () => {
  it('scores a worked example end to end', () => {
    const months = ['2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02'];
    const result = score([
      // Salary in 5 of 6 months: regularity 5/6 -> 21 points
      ...months.slice(0, 5).map((m) => tx(`${m}-01`, 2000, 'PAY')),
      // Rent in 6 months + groceries in 3: 9/12 category-months -> 19 points
      ...months.map((m) => tx(`${m}-02`, -1000, 'RENT')),
      ...months.slice(0, 3).map((m) => tx(`${m}-10`, -250, 'FOOD')),
      // Income 10000 / essentials 6750 = 1.48x -> 15 points
      // Net-positive savings in Oct, Nov, Dec; January nets negative -> 3 good months, +13
      tx('2025-10-15', 200, 'SAVE', 'sav'),
      tx('2025-11-15', 200, 'SAVE', 'sav'),
      tx('2025-12-15', 200, 'SAVE', 'sav'),
      tx('2026-01-15', 100, 'SAVE', 'sav'),
      tx('2026-01-16', -300, 'SAVE', 'sav'),
      // One late fee -> -2; gambling is 100 / 6865 of spending -> -1
      tx('2025-12-20', -15, 'FEE'),
      tx('2025-11-20', -100, 'BET'),
    ]);

    expect(result.metrics).toEqual({
      income_regularity: 0.83,
      income_coverage_ratio: 1.48,
      essential_payments_consistency: 0.75,
      good_months: 3,
      negative_balance_days: 0,
      late_fee_events: 1,
      high_risk_spending_share: 0.01,
    });
    expect(result.points).toEqual({
      income_regularity: 21,
      income_coverage: 15,
      essential_payments_consistency: 19,
      resilience: 10,
    });
    expect(result.reliability_index).toBe(65);
    expect(result.score_band).toBe('MEDIUM');
    expect(result.drivers).toContain('Income present in 5/6 months (+21)');
    expect(result.drivers).toContain('Income covers essential expenses 1.48x (+15)');
  });

  it('counts days whose running balance (from zero at window start) is negative', () => {
    const result = score([tx('2025-09-10', -100, 'FOOD'), tx('2025-09-15', 100, 'PAY')]);
    expect(result.metrics.negative_balance_days).toBe(5);
  });

  it('treats a transfer out of checking into savings as a contribution', () => {
    const result = score([tx('2025-10-01', -300, 'SAVE', 'chk')]);
    expect(result.metrics.good_months).toBe(1);
    expect(result.metrics.high_risk_spending_share).toBe(0);
  });

  it('does not count a refunded fee as a late fee event', () => {
    const result = score([tx('2025-12-20', -15, 'FEE'), tx('2025-12-22', 15, 'FEE')]);
    expect(result.metrics.late_fee_events).toBe(1);
  });

  it('returns a zero LOW score for a synced user with no transactions', () => {
    const result = score([]);
    expect(result.reliability_index).toBe(0);
    expect(result.score_band).toBe('LOW');
    expect(result.metrics.income_coverage_ratio).toBeNull();
    expect(result.drivers[0]).toBe('No transactions in the scoring window');
  });

  it('never leaves the 0-100 range', () => {
    const allBad = score([
      tx('2025-09-01', -5000, 'BET'),
      ...['2025-09-02', '2025-09-03', '2025-09-04'].map((d) => tx(d, -30, 'FEE')),
    ]);
    expect(allBad.points.resilience).toBe(-20);
    expect(allBad.reliability_index).toBe(0);
  });
});

describe('coveragePointsFor', () => {
  it.each([
    [0, 0],
    [0.5, 5],
    [1, 10],
    [2, 20],
    [3, 23],
    [4, 25],
    [10, 25],
  ])('maps %sx coverage to %s points', (ratio, points) => {
    expect(coveragePointsFor(ratio)).toBe(points);
  });
});
