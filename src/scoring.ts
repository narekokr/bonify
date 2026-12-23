import type { BankAccount, MerchantCategory } from './banking/client';
import { eachDay, type IsoDate, scoringWindowMonths, scoringWindowStart } from './dates';
import type { StoredTransaction } from './store';

export const MODEL_VERSION = '1.0.0';

export type ScoreBand = 'LOW' | 'MEDIUM' | 'HIGH';

export interface ReliabilityScore {
  model_version: string;
  window: { from: IsoDate; to: IsoDate };
  currency: 'EUR';
  reliability_index: number;
  score_band: ScoreBand;
  metrics: {
    income_regularity: number;
    income_coverage_ratio: number | null;
    essential_payments_consistency: number;
    good_months: number;
    negative_balance_days: number;
    late_fee_events: number;
    high_risk_spending_share: number;
  };
  points: {
    income_regularity: number;
    income_coverage: number;
    essential_payments_consistency: number;
    resilience: number;
  };
  drivers: string[];
}

export interface ScoringInput {
  asOf: IsoDate;
  transactions: StoredTransaction[];
  categories: MerchantCategory[];
  accounts: BankAccount[];
}

const LATE_FEE_PENALTY_PER_EVENT = 2;
const MAX_LATE_FEE_PENALTY = 5;
const HIGH_RISK_SHARE_FOR_MAX_PENALTY = 0.1;

export function computeReliability({ asOf, transactions, categories, accounts }: ScoringInput): ReliabilityScore {
  const from = scoringWindowStart(asOf);
  const months = scoringWindowMonths(asOf);
  const days = eachDay(from, asOf);
  const groupOf = new Map(categories.map((c) => [c.code, c.group]));
  const essentialCategories = categories.filter((c) => c.group === 'essential').length;
  const savingsAccounts = new Set(accounts.filter((a) => a.type === 'savings').map((a) => a.id));
  const inWindow = transactions.filter((t) => t.date >= from && t.date <= asOf);

  let incomeCents = 0;
  let essentialCents = 0;
  let spendingCents = 0;
  let highRiskCents = 0;
  let lateFeeEvents = 0;
  const incomeMonths = new Set<string>();
  const essentialCategoryMonths = new Set<string>();
  const netSavingsByMonth = new Map<string, number>();
  const netFlowByDay = new Map<IsoDate, number>();

  for (const tx of inWindow) {
    const group = groupOf.get(tx.categoryCode);
    const month = tx.date.slice(0, 7);
    const isDebit = tx.amountCents < 0;
    netFlowByDay.set(tx.date, (netFlowByDay.get(tx.date) ?? 0) + tx.amountCents);

    if (group === 'savings') {
      // credit on a savings account, or debit elsewhere towards savings = contribution
      const contribution = savingsAccounts.has(tx.accountId) ? tx.amountCents : -tx.amountCents;
      netSavingsByMonth.set(month, (netSavingsByMonth.get(month) ?? 0) + contribution);
      continue;
    }
    if (isDebit) spendingCents -= tx.amountCents;
    if (group === 'income' && !isDebit) {
      incomeCents += tx.amountCents;
      incomeMonths.add(month);
    } else if (group === 'essential' && isDebit) {
      essentialCents -= tx.amountCents;
      essentialCategoryMonths.add(`${tx.categoryCode}|${month}`);
    } else if (group === 'high_risk' && isDebit) {
      highRiskCents -= tx.amountCents;
    } else if (group === 'fees' && isDebit) {
      lateFeeEvents++;
    }
  }

  // A) Income regularity
  const incomeRegularity = incomeMonths.size / months.length;
  const regularityPoints = Math.round(incomeRegularity * 25);

  // B) Income coverage ratio
  const coverageRatio = essentialCents > 0 ? incomeCents / essentialCents : null;
  const coveragePoints = coverageRatio === null ? (incomeCents > 0 ? 25 : 0) : coveragePointsFor(coverageRatio);

  // C) Essential payments consistency
  const categoryMonthSlots = months.length * essentialCategories;
  const consistency = categoryMonthSlots > 0 ? essentialCategoryMonths.size / categoryMonthSlots : 0;
  const consistencyPoints = Math.round(consistency * 25);

  // D) Resilience adjustments
  const goodMonths = [...netSavingsByMonth.values()].filter((net) => net > 0).length;
  const savingsPoints = Math.round((goodMonths / months.length) * 25);

  const negativeBalanceDays = countNegativeBalanceDays(days, netFlowByDay);
  const negativeBalancePenalty = Math.round((negativeBalanceDays / days.length) * 10);

  const lateFeePenalty = Math.min(MAX_LATE_FEE_PENALTY, lateFeeEvents * LATE_FEE_PENALTY_PER_EVENT);

  const highRiskShare = spendingCents > 0 ? highRiskCents / spendingCents : 0;
  const highRiskPenalty = Math.round(Math.min(1, highRiskShare / HIGH_RISK_SHARE_FOR_MAX_PENALTY) * 5);

  const resiliencePoints = savingsPoints - negativeBalancePenalty - lateFeePenalty - highRiskPenalty;

  const index = clamp(regularityPoints + coveragePoints + consistencyPoints + resiliencePoints, 0, 100);

  const drivers = [
    `Income present in ${incomeMonths.size}/${months.length} months (+${regularityPoints})`,
    coverageDriver(coverageRatio, incomeCents, coveragePoints),
    `Essential payments present in ${essentialCategoryMonths.size}/${categoryMonthSlots} category-months (+${consistencyPoints})`,
    `Net savings contributions in ${goodMonths}/${months.length} months (+${savingsPoints})`,
  ];
  if (negativeBalancePenalty > 0) {
    drivers.push(
      `Estimated negative balance on ${negativeBalanceDays}/${days.length} days (-${negativeBalancePenalty})`,
    );
  }
  if (lateFeeEvents > 0) drivers.push(`${lateFeeEvents} late fee event(s) (-${lateFeePenalty})`);
  if (highRiskPenalty > 0) {
    drivers.push(`High-risk categories are ${Math.round(highRiskShare * 100)}% of spending (-${highRiskPenalty})`);
  }
  if (inWindow.length === 0) drivers.unshift('No transactions in the scoring window');

  return {
    model_version: MODEL_VERSION,
    window: { from, to: asOf },
    currency: 'EUR',
    reliability_index: index,
    score_band: bandFor(index),
    metrics: {
      income_regularity: round2(incomeRegularity),
      income_coverage_ratio: coverageRatio === null ? null : round2(coverageRatio),
      essential_payments_consistency: round2(consistency),
      good_months: goodMonths,
      negative_balance_days: negativeBalanceDays,
      late_fee_events: lateFeeEvents,
      high_risk_spending_share: round2(highRiskShare),
    },
    points: {
      income_regularity: regularityPoints,
      income_coverage: coveragePoints,
      essential_payments_consistency: consistencyPoints,
      resilience: resiliencePoints,
    },
    drivers,
  };
}

// 10 pts per 1x up to 2x, then 2.5 pts per extra 1x, capped at 25 (4x)
export function coveragePointsFor(ratio: number): number {
  if (ratio <= 2) return Math.round(ratio * 10);
  return Math.min(25, Math.round(20 + (ratio - 2) * 2.5));
}

// opening balance is unknown, so start from 0 at the window start (all accounts combined)
function countNegativeBalanceDays(days: IsoDate[], netFlowByDay: Map<IsoDate, number>): number {
  let balance = 0;
  let negativeDays = 0;
  for (const day of days) {
    balance += netFlowByDay.get(day) ?? 0;
    if (balance < 0) negativeDays++;
  }
  return negativeDays;
}

function coverageDriver(ratio: number | null, incomeCents: number, points: number): string {
  if (incomeCents === 0) return `No income in the scoring window (+${points})`;
  if (ratio === null) return `No essential expenses observed, coverage treated as full (+${points})`;
  return `Income covers essential expenses ${ratio.toFixed(2)}x (+${points})`;
}

function bandFor(index: number): ScoreBand {
  if (index >= 75) return 'HIGH';
  return index >= 50 ? 'MEDIUM' : 'LOW';
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round2 = (value: number) => Math.round(value * 100) / 100;
