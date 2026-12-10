"use client";

import { SelectGroup, SelectItem, SelectLabel, SelectSeparator } from '@/components/ui/select';

export interface LinkableEmployee {
  id: number;
  first_name: string;
  last_name: string;
  email?: string;
  employee_number?: string;
  /** Section heading from /api/user-employee-link (e.g. the user's group, "Managers", "No group") */
  link_group?: string;
}

/**
 * Renders the employees returned by GET /api/user-employee-link as SelectItems,
 * grouped under headings in the order the API returned them.
 */
export function LinkableEmployeeOptions({ employees }: { employees: LinkableEmployee[] }) {
  const sections: Array<{ label: string; items: LinkableEmployee[] }> = [];
  for (const emp of employees) {
    const label = emp.link_group || 'Employees';
    const last = sections[sections.length - 1];
    if (last && last.label === label) last.items.push(emp);
    else sections.push({ label, items: [emp] });
  }

  return (
    <>
      {sections.map((section, i) => (
        <SelectGroup key={section.label}>
          {i > 0 && <SelectSeparator />}
          {sections.length > 1 && <SelectLabel>{section.label}</SelectLabel>}
          {section.items.map((emp) => (
            <SelectItem key={emp.id} value={String(emp.id)}>
              {emp.first_name} {emp.last_name}
              {emp.employee_number ? ` (${emp.employee_number})` : ''}
            </SelectItem>
          ))}
        </SelectGroup>
      ))}
    </>
  );
}
