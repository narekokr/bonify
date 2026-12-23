// YYYY-MM-DD, compared as strings so no local timezone is involved
export type IsoDate = string;

export const SCORING_WINDOW_MONTHS = 6;

export function parseIsoDate(value: unknown): IsoDate | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.getUTCFullYear() < 1970) return null;
  return parsed.toISOString().slice(0, 10) === value ? value : null;
}

export function todayUtc(now: Date): IsoDate {
  return now.toISOString().slice(0, 10);
}

export function scoringWindowStart(asOf: IsoDate): IsoDate {
  const year = Number(asOf.slice(0, 4));
  const monthIndex = Number(asOf.slice(5, 7)) - 1;
  const start = new Date(Date.UTC(year, monthIndex - (SCORING_WINDOW_MONTHS - 1), 1));
  return start.toISOString().slice(0, 10);
}

export function scoringWindowMonths(asOf: IsoDate): string[] {
  const year = Number(asOf.slice(0, 4));
  const monthIndex = Number(asOf.slice(5, 7)) - 1;
  return Array.from({ length: SCORING_WINDOW_MONTHS }, (_, i) =>
    new Date(Date.UTC(year, monthIndex - (SCORING_WINDOW_MONTHS - 1) + i, 1)).toISOString().slice(0, 7),
  );
}

export function eachDay(from: IsoDate, to: IsoDate): IsoDate[] {
  const days: IsoDate[] = [];
  const cursor = new Date(`${from}T00:00:00Z`);
  for (let day = from; day <= to; day = cursor.toISOString().slice(0, 10)) {
    days.push(day);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}
