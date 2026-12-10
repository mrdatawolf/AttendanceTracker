import { db } from './db-sqlite';
import { getBrandFeatures, isAutoGenerateAbbreviation } from './brand-features';
import { generateUniqueAbbreviation } from './abbreviation';

/**
 * All abbreviations currently held by any employee (active or inactive),
 * uppercased. Inactive employees are included because the employee API
 * refuses to save an abbreviation that an inactive employee still holds.
 */
export async function getTakenAbbreviations(excludeEmployeeId?: number): Promise<Set<string>> {
  const result = excludeEmployeeId
    ? await db.execute({
        sql: "SELECT abbreviation FROM employees WHERE abbreviation IS NOT NULL AND abbreviation != '' AND id != ?",
        args: [excludeEmployeeId],
      })
    : await db.execute({
        sql: "SELECT abbreviation FROM employees WHERE abbreviation IS NOT NULL AND abbreviation != ''",
        args: [],
      });
  return new Set((result.rows as any[]).map(r => String(r.abbreviation).toUpperCase()));
}

/**
 * Return the employee's abbreviation, generating and saving one first when
 * the brand has autogenerateNameAbbreviation on and the employee has none.
 * Returns undefined if the employee doesn't exist, the feature is off and
 * none is set, or generation fails (logged, never thrown).
 */
export async function ensureEmployeeAbbreviation(employeeId: number): Promise<string | undefined> {
  try {
    const empResult = await db.execute({
      sql: 'SELECT abbreviation, first_name, last_name FROM employees WHERE id = ?',
      args: [employeeId],
    });
    const emp = empResult.rows[0] as any;
    if (!emp) return undefined;
    if (emp.abbreviation) return String(emp.abbreviation);

    const brandFeatures = await getBrandFeatures();
    if (!isAutoGenerateAbbreviation(brandFeatures)) return undefined;

    const taken = await getTakenAbbreviations(employeeId);
    const abbr = generateUniqueAbbreviation(emp.first_name || '', emp.last_name || '', taken);
    if (!abbr) {
      console.warn(`[abbreviation] Could not generate an abbreviation for employee ${employeeId} (${emp.first_name} ${emp.last_name})`);
      return undefined;
    }

    // Only fill if still empty, in case a concurrent request already set one
    await db.execute({
      sql: "UPDATE employees SET abbreviation = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND (abbreviation IS NULL OR abbreviation = '')",
      args: [abbr, employeeId],
    });
    const after = await db.execute({
      sql: 'SELECT abbreviation FROM employees WHERE id = ?',
      args: [employeeId],
    });
    const saved = (after.rows[0] as any)?.abbreviation;
    if (saved) console.log(`[abbreviation] Assigned ${saved} to employee ${employeeId}`);
    return saved ? String(saved) : undefined;
  } catch (error) {
    console.error(`[abbreviation] Failed to ensure abbreviation for employee ${employeeId}:`, error);
    return undefined;
  }
}
