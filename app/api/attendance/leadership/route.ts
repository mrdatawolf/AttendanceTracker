import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/middleware/auth';
import { authDb } from '@/lib/db-auth';
import { db } from '@/lib/db-sqlite';
import { MANAGER_ROLE_ID } from '@/lib/queries-auth';
import { serializeBigInt } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const ADMINISTRATOR_ROLE_ID = 1;

/**
 * GET /api/attendance/leadership?year=2026
 *
 * Read-only attendance for "leadership": every active employee linked to an
 * active user with the Manager or Administrator role. Lets managers and admins
 * line up their time off with each other, regardless of which group each
 * one's employee record lives in.
 *
 * Available to Managers, Administrators and master-group users.
 * Returns { employees, entries }.
 */
export async function GET(request: NextRequest) {
  try {
    const authUser = await getAuthUser(request);
    if (!authUser) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const allowed =
      authUser.role_id === ADMINISTRATOR_ROLE_ID ||
      authUser.role_id === MANAGER_ROLE_ID ||
      authUser.group?.is_master === 1;
    if (!allowed) {
      return NextResponse.json(
        { error: 'Forbidden: Only managers and administrators can view this' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const year = parseInt(searchParams.get('year') || new Date().getFullYear().toString());
    const startDate = `${year}-01-01`;
    const endDate = `${year}-12-31`;

    // Users and employees live in separate databases: collect the linked employee IDs first
    const usersResult = await authDb.execute({
      sql: `SELECT DISTINCT employee_id FROM users
            WHERE is_active = 1 AND employee_id IS NOT NULL AND role_id IN (?, ?)`,
      args: [ADMINISTRATOR_ROLE_ID, MANAGER_ROLE_ID],
    });
    const employeeIds = (usersResult.rows as any[]).map(r => Number(r.employee_id));

    if (employeeIds.length === 0) {
      return NextResponse.json({ employees: [], entries: [] });
    }

    const placeholders = employeeIds.map(() => '?').join(',');
    const employeesResult = await db.execute({
      sql: `SELECT id, first_name, last_name, employee_number, group_id, is_active
            FROM employees
            WHERE is_active = 1 AND id IN (${placeholders})
            ORDER BY last_name, first_name`,
      args: employeeIds,
    });
    const employees = employeesResult.rows as any[];
    const activeIds = employees.map(e => Number(e.id));

    if (activeIds.length === 0) {
      return NextResponse.json({ employees: [], entries: [] });
    }

    const entriesResult = await db.execute({
      sql: `SELECT * FROM attendance_entries
            WHERE entry_date >= ? AND entry_date <= ?
            AND employee_id IN (${activeIds.map(() => '?').join(',')})
            ORDER BY entry_date DESC`,
      args: [startDate, endDate, ...activeIds],
    });

    return NextResponse.json(serializeBigInt({ employees, entries: entriesResult.rows }));
  } catch (error) {
    console.error('Error fetching leadership attendance:', error);
    return NextResponse.json({ error: 'Failed to fetch leadership attendance' }, { status: 500 });
  }
}
