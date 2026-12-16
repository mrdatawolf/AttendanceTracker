import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/middleware/auth';
import { getGroupById } from '@/lib/queries-auth';
import { reportScopeIncludes, getReportScope } from '@/lib/report-scope';
import { db } from '@/lib/db-sqlite';
import { getBrandFeatures, getLeaveBalanceSummaryConfig } from '@/lib/brand-features';
import { getBrandTimeCodes } from '@/lib/brand-time-codes';
import { calculateAccrual, type AccrualResult, type AccrualRule } from '@/lib/accrual-calculations';
import { getEmployeeAccrualRules } from '@/lib/employee-accrual-rules';
import { getBenefitYearStart, getRollingWindowStart, splitHoursAtReset, splitRollingWindow } from '@/lib/rolling-period';

export const dynamic = 'force-dynamic';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DEFAULT_HOURS_PER_DAY = 8;

function toDateString(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The benefit year an accrual result was calculated for, if the rule has one. */
function getAccrualWindow(result: AccrualResult): { startDate: string; endDate: string } | null {
  const tiered = result.tieredSeniorityDetails;
  if (tiered) return { startDate: toDateString(tiered.periodStart), endDate: toDateString(tiered.periodEnd) };
  const grant = result.annualGrantDetails;
  if (grant) return { startDate: toDateString(grant.benefitYearStart), endDate: toDateString(grant.benefitYearEnd) };
  return null;
}

// Salaried employees get a calculated PSL balance instead of "Check ADP" — see
// is_salaried_psl on the employees table and Phase NFL-3.
function getSpecialAvailability(brandFeatures: any, isSalariedPsl: boolean): Record<string, { text: string; usageLimit: number | null }> {
  const result: Record<string, { text: string; usageLimit: number | null }> = {};
  const leaveTypes = brandFeatures?.features?.leaveManagement?.leaveTypes;
  if (!leaveTypes) return result;

  for (const [key, config] of Object.entries(leaveTypes) as [string, any][]) {
    if (key === 'sickLeave' && isSalariedPsl) continue;
    if (config?.enabled && config?.timeCode && config?.availableBalanceText) {
      result[config.timeCode] = {
        text: config.availableBalanceText,
        usageLimit: config.annualUsageLimit ?? null,
      };
    }
  }
  return result;
}

export async function GET(request: NextRequest) {
  try {
    const authUser = await getAuthUser(request);
    if (!authUser) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get('employeeId');
    const endDate = searchParams.get('endDate');
    // 12 Month Rolling view: the dates are the 12 months ending on the End Date,
    // and any startDate sent is ignored
    const isRolling = searchParams.get('view') === 'rolling12';
    if (isRolling && endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return NextResponse.json({ error: 'End date must be YYYY-MM-DD' }, { status: 400 });
    }
    const startDate = isRolling && endDate ? getRollingWindowStart(endDate) : searchParams.get('startDate');

    if (!employeeId || employeeId === 'all') {
      return NextResponse.json({ error: 'A specific employee must be selected' }, { status: 400 });
    }
    if (!startDate || !endDate) {
      return NextResponse.json({ error: 'Start date and end date are required' }, { status: 400 });
    }

    const empId = parseInt(employeeId);

    const brandFeatures = await getBrandFeatures();

    // Get employee details. Inactive (former) employees are allowed here since this
    // endpoint always targets one explicitly-selected employee by id.
    const empResult = await db.execute({
      sql: 'SELECT id, first_name, last_name, group_id, date_of_hire, rehire_date, employment_type, is_salaried_psl, is_active FROM employees WHERE id = ?',
      args: [empId],
    });
    const employee = empResult.rows[0] as unknown as {
      id: number;
      first_name: string;
      last_name: string;
      group_id: number | null;
      date_of_hire: string | null;
      rehire_date: string | null;
      employment_type: 'full_time' | 'part_time' | null;
      is_salaried_psl: number | null;
      is_active: number;
    } | undefined;

    if (!employee) {
      return NextResponse.json({ error: 'Employee not found' }, { status: 404 });
    }

    // Only master-group users may pull up an inactive (former) employee
    if (employee.is_active === 0 && authUser.group?.is_master !== 1) {
      return NextResponse.json({ error: 'Employee not found' }, { status: 404 });
    }

    // Admins see everyone; managers their readable groups; employees only themselves
    if (!reportScopeIncludes(await getReportScope(authUser), employee)) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 });
    }

    const brandTimeCodes = getBrandTimeCodes() || [];
    const activeTimeCodes = brandTimeCodes.filter(tc => tc.is_active === 1);

    const timeCodeOrder = brandFeatures.features.attendanceManagement?.timeCodeOrder;
    if (timeCodeOrder && timeCodeOrder.length > 0) {
      activeTimeCodes.sort((a, b) => {
        const aIdx = timeCodeOrder.indexOf(a.code);
        const bIdx = timeCodeOrder.indexOf(b.code);
        const aOrder = aIdx === -1 ? timeCodeOrder.length : aIdx;
        const bOrder = bIdx === -1 ? timeCodeOrder.length : bIdx;
        return aOrder - bOrder;
      });
    }

    // Balances are "as of the End Date": the allowance and its benefit year are the
    // ones containing the End Date. If the range spans two benefit years, only the
    // later one counts.
    const asOfDate = new Date(endDate + 'T00:00:00');
    const year = asOfDate.getFullYear();
    const [groupResult, allocResult, entriesResult, employeeAccrualRuleRows] = await Promise.all([
      employee.group_id ? getGroupById(employee.group_id) : Promise.resolve(null),
      db.execute({
        sql: 'SELECT time_code, allocated_hours FROM employee_time_allocations WHERE employee_id = ? AND year = ?',
        args: [empId, year],
      }),
      db.execute({
        sql: `
          SELECT te.entry_date, te.time_code, te.hours, te.notes
          FROM attendance_entries te
          WHERE te.employee_id = ? AND te.entry_date >= ? AND te.entry_date <= ?
          ORDER BY te.entry_date
        `,
        args: [empId, startDate, endDate],
      }),
      getEmployeeAccrualRules(empId),
    ]);

    const department = groupResult?.name || 'Unassigned';

    const allocOverrides = new Map<string, number>();
    for (const row of allocResult.rows as unknown as Array<{ time_code: string; allocated_hours: number }>) {
      allocOverrides.set(row.time_code, row.allocated_hours);
    }
    const employeeAccrualRules = new Map(employeeAccrualRuleRows.map(r => [r.time_code, r.rule as AccrualRule]));

    // Resolve allocations: overrides > employee-specific accrual rule > brand accrual rules > default_allocation
    const accrualCalc = brandFeatures?.features?.accrualCalculations as any;
    const accrualRules = accrualCalc?.enabled ? (accrualCalc.rules || {}) : {};
    const allocations = new Map<string, number>();
    // Benefit year (start) per code; codes without one use the calendar year of the End Date
    const balanceWindowStart = new Map<string, string>();
    for (const tc of activeTimeCodes) {
      const accrualRule = employeeAccrualRules.get(tc.code) || accrualRules[tc.code];
      if (accrualRule && employee.date_of_hire) {
        // Rules that reset on rehire (e.g. floating holiday) anchor to the
        // rehire date instead of the original hire date.
        const anchorDate = (accrualRule as AccrualRule).resetOnRehire && employee.rehire_date
          ? employee.rehire_date
          : employee.date_of_hire;
        const result = calculateAccrual(anchorDate, year, asOfDate, accrualRule as AccrualRule, employee.employment_type ?? undefined);
        allocations.set(tc.code, result.accruedHours);
        // Benefit year applies even when the amount is manually overridden below
        const window = getAccrualWindow(result);
        if (window) balanceWindowStart.set(tc.code, window.startDate);
      }
      // A manually entered allowance wins over the calculated amount
      if (allocOverrides.has(tc.code)) {
        allocations.set(tc.code, allocOverrides.get(tc.code)!);
      }
    }
    const entries = entriesResult.rows as unknown as Array<{
      entry_date: string;
      time_code: string;
      hours: number;
      notes: string | null;
    }>;

    const amConfig = brandFeatures.features.attendanceManagement;
    const hoursPerDay = amConfig?.hoursPerDay && amConfig.hoursPerDay > 0 ? amConfig.hoursPerDay : DEFAULT_HOURS_PER_DAY;
    const occurrenceCodes = new Set(amConfig?.occurrenceCodes ?? []);
    const specialAvailability = getSpecialAvailability(brandFeatures, !!employee.is_salaried_psl);

    // Usage within the selected dates (also feeds the weekday panel and detail list)
    const rangeUsage = new Map<string, { occurrences: number; hours: number }>();
    for (const entry of entries) {
      const u = rangeUsage.get(entry.time_code) ?? { occurrences: 0, hours: 0 };
      u.occurrences += 1;
      u.hours += Number(entry.hours) || 0;
      rangeUsage.set(entry.time_code, u);
    }

    const round2 = (n: number) => Math.round(n * 100) / 100;

    // Rolling view: the column dates split at the brand's vacation benefit year
    const vacationCode = (brandFeatures.features.leaveManagement as any)?.leaveTypes?.vacation?.timeCode;
    const brandResetDate = getBenefitYearStart(accrualRules[vacationCode], endDate);

    const summary = await Promise.all(activeTimeCodes.map(async tc => {
      const special = specialAvailability[tc.code];
      const totalHours: number | null = special
        ? null
        : allocations.has(tc.code)
          ? allocations.get(tc.code)!
          : tc.default_allocation ?? null;

      // Codes with an allowance: usage from the start of the benefit year that
      // contains the End Date, through the End Date. Others: the selected dates.
      let hoursUsed: number;
      let occurrences: number;
      let usagePeriod: { startDate: string; endDate: string };
      if (totalHours !== null) {
        const windowStart = balanceWindowStart.get(tc.code) ?? `${year}-01-01`;
        usagePeriod = { startDate: windowStart, endDate };
        const usage = await db.execute({
          sql: `SELECT COUNT(*) AS occurrences, COALESCE(SUM(hours), 0) AS hours
                FROM attendance_entries
                WHERE employee_id = ? AND time_code = ? AND entry_date >= ? AND entry_date <= ?`,
          args: [empId, tc.code, windowStart, endDate],
        });
        const row = usage.rows[0] as any;
        hoursUsed = Number(row?.hours || 0);
        occurrences = Number(row?.occurrences || 0);
      } else {
        usagePeriod = { startDate, endDate };
        const u = rangeUsage.get(tc.code);
        hoursUsed = u?.hours ?? 0;
        occurrences = u?.occurrences ?? 0;
      }

      // Rolling view: rows with an allowance split where their own balance resets, so
      // Total - current period = Avail. Others split at the brand's benefit year.
      let rolling: { priorHours: number; totalHours: number; resetDate: string } | undefined;
      if (isRolling) {
        const resetDate = totalHours !== null ? usagePeriod.startDate : brandResetDate;
        const split = splitHoursAtReset(entries.filter(e => e.time_code === tc.code), resetDate);
        if (totalHours === null) {
          hoursUsed = split.current;
          usagePeriod = { startDate: resetDate, endDate };
        }
        rolling = { priorHours: round2(split.prior), totalHours: round2(split.total), resetDate };
      }

      return {
        timeCode: tc.code,
        description: tc.description,
        totalHours,
        hoursUsed: round2(hoursUsed),
        daysUsed: round2(hoursUsed / hoursPerDay),
        occurrences,
        countsOccurrences: occurrenceCodes.has(tc.code),
        hoursAvail: totalHours !== null ? round2(totalHours - hoursUsed) : null,
        availText: special?.text ?? null,
        usageLimit: special?.usageLimit ?? null,
        usagePeriod,
        ...(rolling && { rolling }),
      };
    }));

    // Build day-of-week breakdown
    const dayOfWeekBreakdown: Record<string, number> = {
      Monday: 0,
      Tuesday: 0,
      Wednesday: 0,
      Thursday: 0,
      Friday: 0,
      Saturday: 0,
      Sunday: 0,
    };
    for (const entry of entries) {
      const date = new Date(entry.entry_date + 'T00:00:00');
      const dayName = DAY_NAMES[date.getDay()];
      dayOfWeekBreakdown[dayName] += 1;
    }

    const tcDescriptions = new Map<string, string>();
    for (const tc of activeTimeCodes) {
      tcDescriptions.set(tc.code, tc.description);
    }

    const details = entries.map(entry => {
      const date = new Date(entry.entry_date + 'T00:00:00');
      return {
        date: entry.entry_date,
        dayOfWeek: DAY_NAMES[date.getDay()],
        type: tcDescriptions.get(entry.time_code) || entry.time_code,
        time: entry.hours,
        reasonGiven: entry.notes || '',
      };
    });

    return NextResponse.json({
      header: {
        employeeName: `${employee.last_name}, ${employee.first_name}`,
        department,
        startDate,
        endDate,
      },
      summary,
      ...(isRolling && {
        rolling: { resetDate: brandResetDate, periods: splitRollingWindow(startDate, endDate, brandResetDate) },
      }),
      hoursPerDay,
      balanceThresholds: (() => {
        const c = getLeaveBalanceSummaryConfig(brandFeatures);
        return { warning: c.warningThreshold, critical: c.criticalThreshold };
      })(),
      dayOfWeekBreakdown,
      details,
    });
  } catch (error) {
    console.error('Error fetching attendance management report:', error);
    return NextResponse.json({ error: 'Failed to fetch report data' }, { status: 500 });
  }
}
