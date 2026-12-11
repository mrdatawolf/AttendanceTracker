import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/middleware/auth';
import { db } from '@/lib/db-sqlite';
import { getReportScope, reportScopeSql } from '@/lib/report-scope';

export async function GET(request: NextRequest) {
  try {
    // Check authentication
    const authUser = await getAuthUser(request);
    if (!authUser) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get('employeeId') || 'all';
    const groupId = searchParams.get('groupId') || 'all';
    const timeCode = searchParams.get('timeCode') || 'all';
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');
    // Only master-group users, Administrators, or Managers may pull inactive (former) employees into a report
    const canSeeInactive = authUser.group?.is_master === 1
      || authUser.role?.can_access_all_groups === 1
      || authUser.role_id === 1
      || authUser.role_id === 2;
    const showInactive = searchParams.get('inactive') === 'true' && canSeeInactive;

    if (!startDate || !endDate) {
      return NextResponse.json({ error: 'Start date and end date are required' }, { status: 400 });
    }

    // Admins see everyone; managers their readable groups; employees only themselves
    const scope = await getReportScope(authUser);

    // Build query with permission filtering
    let sql = `
      SELECT
        e.first_name || ' ' || e.last_name AS employee_name,
        te.entry_date,
        te.time_code,
        te.hours,
        te.notes
      FROM attendance_entries te
      JOIN employees e ON te.employee_id = e.id
      WHERE te.entry_date >= ? AND te.entry_date <= ?
        AND e.is_active = ?
    `;

    const args: any[] = [startDate, endDate, showInactive ? 0 : 1];

    const scoped = reportScopeSql(scope, 'e');
    sql += scoped.sql;
    args.push(...scoped.args);

    if (employeeId !== 'all') {
      sql += ' AND te.employee_id = ?';
      args.push(parseInt(employeeId));
    }

    if (groupId !== 'all') {
      // The user's own linked employee stays in every group view (a manager's
      // employee record often lives in a different group than the one they manage)
      if (authUser.employee_id) {
        sql += ' AND (e.group_id = ? OR e.id = ?)';
        args.push(parseInt(groupId), authUser.employee_id);
      } else {
        sql += ' AND e.group_id = ?';
        args.push(parseInt(groupId));
      }
    }

    if (timeCode !== 'all') {
      sql += ' AND te.time_code = ?';
      args.push(timeCode);
    }

    sql += ' ORDER BY te.entry_date, employee_name';

    const result = await db.execute({ sql, args });

    return NextResponse.json(result.rows);
  } catch (error) {
    console.error('Error fetching report data:', error);
    return NextResponse.json({ error: 'Failed to fetch report data' }, { status: 500 });
  }
}
