import type { AuthUser } from './middleware/auth';
import { getExplicitReadableGroupIds, isSuperuser } from './queries-auth';
import { getBrandFeatures, isGlobalReadAccessEnabled } from './brand-features';

/**
 * Who a user may see in reports. One rule for every report and for the
 * reports page's Group filter, matching the Attendance and Employees APIs:
 *
 *   - Everything: superusers, master-group users, roles with
 *     can_access_all_groups (Administrator), groups flagged can_view_all,
 *     or brands with globalReadAccess enabled.
 *   - Otherwise: employees in groups the user has explicit read permission
 *     on (a Manager always has their own group, see ensureManagerGroupPermissions),
 *     plus the user's own linked employee. A plain employee with no group
 *     permissions therefore sees only themselves.
 */
export type ReportScope =
  | { all: true }
  | { all: false; groupIds: number[]; employeeId: number | null };

export async function getReportScope(authUser: AuthUser): Promise<ReportScope> {
  const seesAll =
    authUser.group?.is_master === 1 ||
    authUser.group?.can_view_all === 1 ||
    authUser.role?.can_access_all_groups === 1 ||
    (await isSuperuser(authUser.id)) ||
    isGlobalReadAccessEnabled(await getBrandFeatures());
  if (seesAll) return { all: true };

  return {
    all: false,
    groupIds: await getExplicitReadableGroupIds(authUser.id),
    employeeId: authUser.employee_id ?? null,
  };
}

/**
 * SQL fragment (starting with " AND ") restricting an employees table/alias
 * to the scope. `employeeAlias` is the alias or table name, e.g. "e" or "employees".
 */
export function reportScopeSql(
  scope: ReportScope,
  employeeAlias: string
): { sql: string; args: number[] } {
  if (scope.all) return { sql: '', args: [] };

  const conditions: string[] = [];
  const args: number[] = [];
  if (scope.groupIds.length > 0) {
    conditions.push(`${employeeAlias}.group_id IN (${scope.groupIds.map(() => '?').join(', ')})`);
    args.push(...scope.groupIds);
  }
  if (scope.employeeId) {
    conditions.push(`${employeeAlias}.id = ?`);
    args.push(scope.employeeId);
  }
  if (conditions.length === 0) return { sql: ' AND 0', args: [] };
  return { sql: ` AND (${conditions.join(' OR ')})`, args };
}

/** Whether a single employee is inside the scope. */
export function reportScopeIncludes(
  scope: ReportScope,
  employee: { id: number; group_id: number | null }
): boolean {
  if (scope.all) return true;
  if (scope.employeeId && Number(employee.id) === Number(scope.employeeId)) return true;
  return employee.group_id != null && scope.groupIds.includes(Number(employee.group_id));
}
