import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/middleware/auth';
import { getAllGroups } from '@/lib/queries-auth';
import { getReportScope, reportScopeSql } from '@/lib/report-scope';
import { db } from '@/lib/db-sqlite';
import { getBrandFeatures } from '@/lib/brand-features';
import { getBrandTimeCodes } from '@/lib/brand-time-codes';

export const dynamic = 'force-dynamic';

const DEFAULT_HOURS_PER_DAY = 8;

/** One row per employee, with the hours and number of entries for each time code used in the date range. */
export async function GET(request: NextRequest) {
  try {
    const authUser = await getAuthUser(request);
    if (!authUser) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const groupId = searchParams.get('groupId') || 'all';
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');
    // Same rule as the Attendance Summary: master-group users, Administrators and Managers
    const canSeeInactive = authUser.group?.is_master === 1
      || authUser.role?.can_access_all_groups === 1
      || authUser.role_id === 1
      || authUser.role_id === 2;
    const showInactive = searchParams.get('inactive') === 'true' && canSeeInactive;

    if (!startDate || !endDate) {
      return NextResponse.json({ error: 'Start date and end date are required' }, { status: 400 });
    }

    // Admins see everyone; managers their readable groups; employees only themselves
    const scoped = reportScopeSql(await getReportScope(authUser), 'e');
    let employeeFilter = `e.is_active = ?${scoped.sql}`;
    const employeeArgs: number[] = [showInactive ? 0 : 1, ...scoped.args];

    if (groupId !== 'all') {
      // The user's own linked employee stays in every group view (a manager's
      // employee record often lives in a different group than the one they manage)
      if (authUser.employee_id) {
        employeeFilter += ' AND (e.group_id = ? OR e.id = ?)';
        employeeArgs.push(parseInt(groupId), authUser.employee_id);
      } else {
        employeeFilter += ' AND e.group_id = ?';
        employeeArgs.push(parseInt(groupId));
      }
    }

    const [employeesResult, usageResult, groups, brandFeatures] = await Promise.all([
      db.execute({
        sql: `SELECT e.id, e.first_name, e.last_name, e.group_id
              FROM employees e
              WHERE ${employeeFilter}
              ORDER BY e.last_name, e.first_name`,
        args: employeeArgs,
      }),
      db.execute({
        sql: `SELECT te.employee_id, te.time_code, COALESCE(SUM(te.hours), 0) AS hours, COUNT(*) AS entries
              FROM attendance_entries te
              JOIN employees e ON te.employee_id = e.id
              WHERE te.entry_date >= ? AND te.entry_date <= ? AND ${employeeFilter}
              GROUP BY te.employee_id, te.time_code`,
        args: [startDate, endDate, ...employeeArgs],
      }),
      getAllGroups(),
      getBrandFeatures(),
    ]);

    const usageByEmployee = new Map<number, Record<string, { hours: number; entries: number }>>();
    const usedCodes = new Set<string>();
    for (const row of usageResult.rows as unknown as Array<{
      employee_id: number;
      time_code: string;
      hours: number;
      entries: number;
    }>) {
      const usage = usageByEmployee.get(row.employee_id) ?? {};
      usage[row.time_code] = { hours: Math.round(Number(row.hours) * 100) / 100, entries: Number(row.entries) };
      usageByEmployee.set(row.employee_id, usage);
      usedCodes.add(row.time_code);
    }

    // Only codes used in the range get a column, in the Attendance page's order.
    // Retired codes are included so older time is never left out.
    const amConfig = brandFeatures.features.attendanceManagement;
    const brandCodes = getBrandTimeCodes(undefined, true) || [];
    const order = [...(amConfig?.timeCodeOrder ?? []), ...brandCodes.map(tc => tc.code)];
    const position = (code: string) => {
      const index = order.indexOf(code);
      return index === -1 ? order.length : index;
    };
    const occurrenceCodes = new Set(amConfig?.occurrenceCodes ?? []);
    const columns = [...usedCodes]
      .sort((a, b) => position(a) - position(b) || a.localeCompare(b))
      .map(code => ({
        timeCode: code,
        description: brandCodes.find(tc => tc.code === code)?.description ?? code,
        countsOccurrences: occurrenceCodes.has(code),
      }));

    const groupNames = new Map(groups.map(g => [g.id, g.name]));
    const employees = (employeesResult.rows as unknown as Array<{
      id: number;
      first_name: string;
      last_name: string;
      group_id: number | null;
    }>).map(e => ({
      id: e.id,
      name: `${e.last_name}, ${e.first_name}`,
      group: (e.group_id && groupNames.get(e.group_id)) || 'Unassigned',
      usage: usageByEmployee.get(e.id) ?? {},
    }));

    return NextResponse.json({
      startDate,
      endDate,
      hoursPerDay: amConfig?.hoursPerDay && amConfig.hoursPerDay > 0 ? amConfig.hoursPerDay : DEFAULT_HOURS_PER_DAY,
      columns,
      employees,
    });
  } catch (error) {
    console.error('Error fetching team attendance report:', error);
    return NextResponse.json({ error: 'Failed to fetch report data' }, { status: 500 });
  }
}
