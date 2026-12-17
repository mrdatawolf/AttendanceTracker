"use client";

import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Spinner } from '@/components/spinner';
import { formatAmount, formatDate, HoursDays } from './attendance-management-report';

export interface TeamAttendanceData {
  startDate: string;
  endDate: string;
  hoursPerDay: number;
  // Only time codes used in the date range
  columns: Array<{
    timeCode: string;
    description: string;
    countsOccurrences: boolean;  // Hours only, no days (e.g. Late Arrival)
  }>;
  employees: Array<{
    id: number;
    name: string;
    group: string;
    usage: Record<string, { hours: number; entries: number }>;  // Keyed by time code
  }>;
}

interface TeamAttendanceReportProps {
  data: TeamAttendanceData | null;
  loading: boolean;
}

const NAME = 'name';
const GROUP = 'group';

export function TeamAttendanceReport({ data, loading }: TeamAttendanceReportProps) {
  // key: NAME, GROUP or "code:<time code>"
  const [sort, setSort] = useState<{ key: string; descending: boolean }>({ key: NAME, descending: false });

  const employees = useMemo(() => {
    const direction = sort.descending ? -1 : 1;
    return [...(data?.employees ?? [])].sort((a, b) => {
      const byName = a.name.localeCompare(b.name);
      if (sort.key === NAME) return byName * direction;
      if (sort.key === GROUP) return a.group.localeCompare(b.group) * direction || byName;
      const code = sort.key.slice('code:'.length);
      return ((a.usage[code]?.hours ?? 0) - (b.usage[code]?.hours ?? 0)) * direction || byName;
    });
  }, [data, sort]);

  if (loading) {
    return (
      <div className="border rounded-lg p-2 flex justify-center">
        <Spinner />
      </div>
    );
  }

  if (!data || data.employees.length === 0) {
    return (
      <div className="border rounded-lg p-2 text-center text-muted-foreground">
        No employees found.
      </div>
    );
  }

  const sortableHead = (key: string, label: string, options: { title?: string; className?: string } = {}) => {
    const active = sort.key === key;
    const Arrow = sort.descending ? ArrowDown : ArrowUp;
    return (
      <TableHead
        key={key}
        className={options.className}
        aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : 'none'}
      >
        <button
          type="button"
          title={options.title}
          className="inline-flex items-center gap-1 hover:underline"
          // Time codes start with the most hours, names with A
          onClick={() => setSort({ key, descending: active ? !sort.descending : key.startsWith('code:') })}
        >
          {label}
          {active && <Arrow className="h-3 w-3 print:hidden" aria-hidden />}
        </button>
      </TableHead>
    );
  };

  return (
    <div className="border rounded-lg overflow-x-auto print:overflow-visible print:[&_table]:text-[11px] print:[&_td]:!px-1 print:[&_th]:!px-1">
      <Table>
        <TableHeader>
          <TableRow>
            {sortableHead(NAME, 'Employee', { className: 'sticky left-0 bg-muted z-10' })}
            {sortableHead(GROUP, 'Group')}
            {data.columns.map(col => sortableHead(`code:${col.timeCode}`, col.timeCode, {
              title: col.description,
              className: 'text-center',
            }))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {employees.map(emp => (
            <TableRow key={emp.id}>
              <TableCell className="sticky left-0 bg-background z-10 font-medium whitespace-nowrap">{emp.name}</TableCell>
              <TableCell>{emp.group}</TableCell>
              {data.columns.map(col => {
                const used = emp.usage[col.timeCode];
                return (
                  <TableCell
                    key={col.timeCode}
                    className="text-center whitespace-nowrap"
                    title={used && `${col.description}: ${used.entries} ${used.entries === 1 ? 'entry' : 'entries'}`}
                  >
                    {used && (col.countsOccurrences
                      ? formatAmount(used.hours)
                      : <HoursDays hours={used.hours} hoursPerDay={data.hoursPerDay} />)}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <div className="px-3 py-1.5 text-xs text-muted-foreground border-t space-y-0.5">
        <p>
          Hours used from {formatDate(data.startDate)} to {formatDate(data.endDate)}, with the same time in days in
          (parentheses). {formatAmount(data.hoursPerDay)} hrs = 1 day.
          <span className="print:hidden"> Click a column heading to sort.</span>
        </p>
        {data.columns.length > 0
          ? <p>{data.columns.map(col => `${col.timeCode} = ${col.description}`).join(' · ')}</p>
          : <p>No time was entered for these dates.</p>}
      </div>
    </div>
  );
}

/** Flat rows for the CSV export: hours and entry count per time code. */
export function getTeamAttendanceCsvRows(data: TeamAttendanceData | null): Array<Record<string, string | number>> {
  return (data?.employees ?? []).map(emp => {
    const row: Record<string, string | number> = { Employee: emp.name, Group: emp.group };
    for (const col of data!.columns) {
      row[`${col.timeCode} Hrs`] = emp.usage[col.timeCode]?.hours ?? 0;
      row[`${col.timeCode} Entries`] = emp.usage[col.timeCode]?.entries ?? 0;
    }
    return row;
  });
}
