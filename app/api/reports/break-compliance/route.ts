import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/middleware/auth';
import { getReportScope, reportScopeSql } from '@/lib/report-scope';
import { db, ensureInitialized } from '@/lib/db-sqlite';
import { getBrandFeatures, getBreakTrackingConfig } from '@/lib/brand-features';
import { checkBreakCompliance, type BreakEntry } from '@/lib/break-tracking';

export const dynamic = 'force-dynamic';

const BREAK_LABELS: Record<string, string> = {
  break_1: 'Break 1',
  lunch: 'Lunch',
  break_2: 'Break 2',
};

export async function GET(request: NextRequest) {
  try {
    // Ensure DB migrations (including compliance_override column) have run
    await ensureInitialized();

    const authUser = await getAuthUser(request);
    if (!authUser) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Check if break tracking is enabled
    const brandFeatures = await getBrandFeatures();
    const breakConfig = getBreakTrackingConfig(brandFeatures);
    if (!breakConfig) {
      return NextResponse.json(
        { error: 'Break tracking is not enabled' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get('employeeId') || 'all';
    const groupId = searchParams.get('groupId') || 'all';
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');
    // Only master-group users may pull inactive (former) employees into a report
    const showInactive = searchParams.get('inactive') === 'true' && authUser.group?.is_master === 1;

    if (!startDate || !endDate) {
      return NextResponse.json(
        { error: 'Start date and end date are required' },
        { status: 400 }
      );
    }

    // Admins see everyone; managers their readable groups; employees only themselves
    const scope = await getReportScope(authUser);

    let sql = `
      SELECT
        e.first_name || ' ' || e.last_name AS employee_name,
        b.employee_id,
        b.entry_date,
        b.break_type,
        b.start_time,
        b.end_time,
        b.duration_minutes,
        b.notes,
        b.compliance_override
      FROM break_entries b
      JOIN employees e ON b.employee_id = e.id
      WHERE b.entry_date >= ? AND b.entry_date <= ?
        AND e.is_active = ?
    `;

    const args: any[] = [startDate, endDate, showInactive ? 0 : 1];

    const scoped = reportScopeSql(scope, 'e');
    sql += scoped.sql;
    args.push(...scoped.args);

    if (employeeId !== 'all') {
      sql += ' AND b.employee_id = ?';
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

    sql += ' ORDER BY b.entry_date, employee_name, b.break_type';

    const result = await db.execute({ sql, args });

    // Compute compliance for each row
    const graceMinutes = breakConfig.graceMinutes ?? 0;

    const rows = result.rows.map((row: any) => {
      const breakType = String(row.break_type);
      const breakWindow = breakConfig.breaks[breakType as keyof typeof breakConfig.breaks];

      const hasOverride = Number(row.compliance_override || 0) === 1;

      // Build a BreakEntry object for compliance check
      const entry: BreakEntry = {
        id: 0,
        employee_id: Number(row.employee_id),
        entry_date: String(row.entry_date),
        break_type: breakType,
        start_time: row.start_time ? String(row.start_time) : null,
        end_time: row.end_time ? String(row.end_time) : null,
        duration_minutes: Number(row.duration_minutes),
        notes: row.notes ? String(row.notes) : null,
        compliance_override: hasOverride ? 1 : 0,
        created_at: '',
        updated_at: '',
      };

      let compliant = 'N/A';
      let reason = 'No window configured';
      let requiredDuration = '-';

      if (hasOverride) {
        compliant = 'Yes (Override)';
        reason = 'Employee confirmed compliance';
        requiredDuration = breakWindow ? String(breakWindow.duration) : '-';
      } else if (breakWindow) {
        const compliance = checkBreakCompliance(entry, breakWindow, graceMinutes);
        compliant = compliance.compliant ? 'Yes' : 'No';
        reason = compliance.reason;
        requiredDuration = String(breakWindow.duration);
      }

      return {
        employee_name: String(row.employee_name),
        entry_date: String(row.entry_date),
        break_type_label: BREAK_LABELS[breakType] || breakType,
        start_time: row.start_time ? String(row.start_time) : '-',
        duration_minutes: Number(row.duration_minutes),
        required_duration: requiredDuration,
        compliant,
        reason,
      };
    });

    return NextResponse.json(rows);
  } catch (error) {
    console.error('Error fetching break compliance report:', error);
    return NextResponse.json(
      { error: 'Failed to fetch break compliance report' },
      { status: 500 }
    );
  }
}
