/**
 * Date math for the "12 Month Rolling" view of the Attendance Management report.
 *
 * The view covers the 12 months ending on the report's End Date, split at the
 * reset date. 12 months can cross at most one reset, so there are never more
 * than two periods: before the reset, and since the reset.
 */
import type { AccrualRule } from './accrual-calculations';
import { formatDateStr, parseDateStr } from './date-helpers';

export interface DateRange {
  startDate: string;
  endDate: string;
}

/** First day of the 12 months ending on (and including) endDate. */
export function getRollingWindowStart(endDate: string): string {
  const end = parseDateStr(endDate);
  const dayAfter = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1);
  return formatDateStr(new Date(dayAfter.getFullYear() - 1, dayAfter.getMonth(), dayAfter.getDate()));
}

/** Start of the benefit year containing endDate, per the brand's rule (January 1 when the rule sets none). */
export function getBenefitYearStart(rule: AccrualRule | undefined, endDate: string): string {
  const period = rule?.benefitYear ?? (typeof rule?.period === 'object' ? rule.period : undefined);
  const month = period?.startMonth ?? 1;
  const day = period?.startDay ?? 1;
  const end = parseDateStr(endDate);
  const start = new Date(end.getFullYear(), month - 1, day);
  return formatDateStr(start > end ? new Date(end.getFullYear() - 1, month - 1, day) : start);
}

/** The window split at resetDate, oldest first: two periods, or one when nothing precedes the reset. */
export function splitRollingWindow(windowStart: string, endDate: string, resetDate: string): DateRange[] {
  if (resetDate <= windowStart) return [{ startDate: windowStart, endDate }];
  const reset = parseDateStr(resetDate);
  const dayBefore = formatDateStr(new Date(reset.getFullYear(), reset.getMonth(), reset.getDate() - 1));
  return [
    { startDate: windowStart, endDate: dayBefore },
    { startDate: resetDate, endDate },
  ];
}

/** Hours before the reset, since the reset, and in total. Entries must already be limited to the window. */
export function splitHoursAtReset(
  entries: Array<{ entry_date: string; hours: number }>,
  resetDate: string
): { prior: number; current: number; total: number } {
  let prior = 0;
  let current = 0;
  for (const entry of entries) {
    const hours = Number(entry.hours) || 0;
    if (entry.entry_date < resetDate) prior += hours;
    else current += hours;
  }
  return { prior, current, total: prior + current };
}
