import { describe, it, expect } from 'vitest';
import {
  getBenefitYearStart,
  getRollingWindowStart,
  splitHoursAtReset,
  splitRollingWindow,
} from '../rolling-period';
import type { AccrualRule } from '../accrual-calculations';
import nflFeatures from '../../public/NFL/brand-features.json';

const rules = nflFeatures.features.accrualCalculations.rules;
const VAC = rules.VAC as unknown as AccrualRule;
const FLH = rules.FLH as unknown as AccrualRule;

function periods(endDate: string, rule: AccrualRule | undefined = VAC) {
  return splitRollingWindow(getRollingWindowStart(endDate), endDate, getBenefitYearStart(rule, endDate));
}

describe('getRollingWindowStart', () => {
  it('covers 12 months including the end date', () => {
    expect(getRollingWindowStart('2026-11-30')).toBe('2025-12-01');
    expect(getRollingWindowStart('2026-12-16')).toBe('2025-12-17');
    expect(getRollingWindowStart('2026-12-31')).toBe('2026-01-01');
  });

  it('handles windows ending around a leap day', () => {
    expect(getRollingWindowStart('2028-02-28')).toBe('2027-03-01');
    expect(getRollingWindowStart('2028-02-29')).toBe('2027-03-01');
    expect(getRollingWindowStart('2029-02-28')).toBe('2028-03-01');
  });
});

describe('getBenefitYearStart', () => {
  it('uses the brand rule, whichever way it states the year', () => {
    expect(getBenefitYearStart(VAC, '2026-05-31')).toBe('2025-06-01');
    expect(getBenefitYearStart(VAC, '2026-06-01')).toBe('2026-06-01');
    expect(getBenefitYearStart(FLH, '2026-11-30')).toBe('2026-06-01');
  });

  it('falls back to January 1', () => {
    expect(getBenefitYearStart(undefined, '2026-11-30')).toBe('2026-01-01');
    expect(getBenefitYearStart({ type: 'hoursWorked', period: '12month' } as AccrualRule, '2026-11-30')).toBe('2026-01-01');
  });
});

describe('splitRollingWindow', () => {
  it('splits at the reset, with no gap or overlap', () => {
    expect(periods('2026-11-30')).toEqual([
      { startDate: '2025-12-01', endDate: '2026-05-31' },
      { startDate: '2026-06-01', endDate: '2026-11-30' },
    ]);
  });

  it('is one period when the end date closes the benefit year', () => {
    expect(periods('2026-05-31')).toEqual([{ startDate: '2025-06-01', endDate: '2026-05-31' }]);
  });

  it('is two periods on the reset date itself', () => {
    expect(periods('2026-06-01')).toEqual([
      { startDate: '2025-06-02', endDate: '2026-05-31' },
      { startDate: '2026-06-01', endDate: '2026-06-01' },
    ]);
  });
});

describe('splitHoursAtReset', () => {
  it('counts the reset date as the current period, and the parts add up', () => {
    const result = splitHoursAtReset(
      [
        { entry_date: '2026-05-31', hours: 8 },
        { entry_date: '2026-06-01', hours: 4 },
        { entry_date: '2026-07-01', hours: 1.5 },
      ],
      '2026-06-01'
    );
    expect(result).toEqual({ prior: 8, current: 5.5, total: 13.5 });
  });
});
