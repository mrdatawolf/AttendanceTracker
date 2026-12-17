"use client";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Spinner } from '@/components/spinner';

export interface SummaryRow {
  timeCode: string;
  description: string;
  totalHours: number | null;      // Allowance for the benefit year containing the End Date
  hoursUsed: number;              // Benefit year through End Date (rows with a total) or the selected dates
  daysUsed: number;               // hoursUsed / hoursPerDay: the same time, in days
  occurrences: number;            // Number of entries
  countsOccurrences: boolean;     // Hours only, no days (e.g. Late Arrival)
  hoursAvail: number | null;      // totalHours - hoursUsed
  availText: string | null;       // e.g. "Check ADP" when the balance lives elsewhere
  usageLimit: number | null;
  usagePeriod: { startDate: string; endDate: string };
  // 12 Month Rolling view only. hoursUsed is then the time since resetDate.
  rolling?: { priorHours: number; totalHours: number; resetDate: string };
}

export interface AttendanceManagementData {
  header: {
    employeeName: string;
    department: string;
    startDate: string;
    endDate: string;
  };
  summary: SummaryRow[];
  // 12 Month Rolling view only. periods: one or two, oldest first.
  rolling?: { resetDate: string; periods: Array<{ startDate: string; endDate: string }> };
  hoursPerDay: number;
  balanceThresholds: { warning: number; critical: number };
  dayOfWeekBreakdown: Record<string, number>;
  details: Array<{
    date: string;
    dayOfWeek: string;
    type: string;
    time: number;
    reasonGiven: string;
  }>;
}

interface AttendanceManagementReportProps {
  data: AttendanceManagementData | null;
  loading: boolean;
}

export function formatDate(dateStr: string): string {
  const [year, month, day] = dateStr.split('-');
  return `${parseInt(month)}/${parseInt(day)}/${year}`;
}

/** Hours/days without trailing zeros: 40, 1.5, 0.25 */
export function formatAmount(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** Hours with the same time in days alongside, lighter: "40 (5)". Days are hours / hoursPerDay. */
export function HoursDays({ hours, hoursPerDay, muted = true }: { hours: number; hoursPerDay: number; muted?: boolean }) {
  return (
    <>
      {formatAmount(hours)}
      <span className={muted ? 'text-muted-foreground' : undefined}> ({formatAmount(hours / hoursPerDay)})</span>
    </>
  );
}

/** Used time: blank when zero; hours-only codes (e.g. Late Arrival) get no day conversion */
function UsedAmount({ hours, row, hoursPerDay }: { hours: number; row: SummaryRow; hoursPerDay: number }) {
  if (hours <= 0) return null;
  return row.countsOccurrences ? <>{formatAmount(hours)}</> : <HoursDays hours={hours} hoursPerDay={hoursPerDay} />;
}

/**
 * Heading for the rolling view's earlier column, or null when there is nothing to show.
 * When only rows with their own reset date have earlier time, no single range fits.
 */
export function getPriorPeriodLabel(data: AttendanceManagementData): string | null {
  if (!data.rolling) return null;
  const { periods } = data.rolling;
  if (periods.length > 1) return `${formatDate(periods[0].startDate)} – ${formatDate(periods[0].endDate)}`;
  return data.summary.some(row => (row.rolling?.priorHours ?? 0) > 0) ? 'Before reset' : null;
}

/** "1/1" when the row's balance resets on a different date than the column headings show */
export function getOwnResetLabel(row: SummaryRow, data: AttendanceManagementData): string | null {
  if (!data.rolling || !row.rolling || row.rolling.resetDate === data.rolling.resetDate) return null;
  const [, month, day] = row.rolling.resetDate.split('-');
  return `${parseInt(month)}/${parseInt(day)}`;
}

function availClass(row: SummaryRow, thresholds: { warning: number; critical: number }): string {
  if (row.hoursAvail == null || !row.totalHours) return '';
  if (row.hoursAvail < 0) return 'text-red-600 dark:text-red-400 font-semibold';
  const ratio = row.hoursUsed / row.totalHours;
  if (ratio >= thresholds.critical) return 'text-red-600 dark:text-red-400 font-semibold';
  if (ratio >= thresholds.warning) return 'text-amber-600 dark:text-amber-400 font-semibold';
  return '';
}

export function AttendanceManagementReport({ data, loading }: AttendanceManagementReportProps) {
  if (loading) {
    return (
      <div className="border rounded-lg p-2 flex justify-center">
        <Spinner />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="border rounded-lg p-2 text-center text-muted-foreground">
        Select an employee and click Generate Report.
      </div>
    );
  }

  const dayOrder = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const { rolling } = data;
  const priorLabel = getPriorPeriodLabel(data);
  const currentPeriod = rolling?.periods[rolling.periods.length - 1];
  const totalEntries = dayOrder.reduce((sum, day) => sum + (data.dayOfWeekBreakdown[day] || 0), 0);

  return (
    <div className="space-y-2">
      {/* Report Title */}
      {/* Hidden in print: the reports page already prints the report name as its title */}
      <h2 className="text-xl font-bold text-center print:hidden">Attendance Management Report</h2>

      {/* Header Section */}
      <div className="border rounded-lg p-2 print:py-1">
        <table className="w-auto">
          <tbody>
            <tr>
              <td className="font-semibold pr-4 py-1 print:py-0">Department:</td>
              <td className="py-1 print:py-0">{data.header.department}</td>
            </tr>
            <tr>
              <td className="font-semibold pr-4 py-1 print:py-0">Employee Name:</td>
              <td className="py-1 print:py-0">{data.header.employeeName}</td>
            </tr>
            <tr>
              <td className="font-semibold pr-4 py-1 print:py-0">Date Range From:</td>
              <td className="py-1 print:py-0">
                {formatDate(data.header.startDate)}
                <span className="mx-2 font-semibold">To:</span>
                {formatDate(data.header.endDate)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Summary Row: Time Code Summary + Day-of-Week Breakdown */}
      {/* print:flex-row keeps the panels side by side on paper (the printed page is narrower than the lg breakpoint) */}
      <div className="flex flex-col lg:flex-row print:flex-row gap-2">
        {/* Left Panel: Time Code Summary */}
        {/* The rolling view has more columns, so its print text and padding are tighter to fit a portrait page */}
        <div className={`flex-1 border rounded-lg overflow-x-auto ${rolling ? 'print:[&_table]:text-[11px] print:[&_td]:!px-1 print:[&_th]:!px-1' : ''}`}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={rolling ? 'min-w-[190px] print:min-w-0' : 'min-w-[150px]'}></TableHead>
                <TableHead className="text-center">Total Hrs(Days)&nbsp;*</TableHead>
                {priorLabel && (
                  <TableHead className="text-center leading-tight">
                    Used Hrs(Days)&nbsp;*
                    <div className="text-[10px] font-normal">{priorLabel}</div>
                  </TableHead>
                )}
                <TableHead className="text-center leading-tight">
                  Used Hrs(Days)&nbsp;*
                  {currentPeriod && (
                    <div className="text-[10px] font-normal">
                      {formatDate(currentPeriod.startDate)} – {formatDate(currentPeriod.endDate)}
                    </div>
                  )}
                </TableHead>
                <TableHead className="text-center">Avail. Hrs(Days)&nbsp;*</TableHead>
                {rolling && (
                  <TableHead className="text-center leading-tight bg-muted">12 Mo. Total Hrs(Days)&nbsp;*</TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.summary.map(row => (
                <TableRow key={row.timeCode}>
                  <TableCell className="font-medium">
                    {row.description}
                    {getOwnResetLabel(row, data) && (
                      <span className="text-[10px] font-normal text-muted-foreground whitespace-nowrap"> resets {getOwnResetLabel(row, data)}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-center">
                    {row.totalHours != null && (
                      <HoursDays hours={row.totalHours} hoursPerDay={data.hoursPerDay} />
                    )}
                  </TableCell>
                  {priorLabel && (
                    <TableCell className="text-center">
                      <UsedAmount hours={row.rolling?.priorHours ?? 0} row={row} hoursPerDay={data.hoursPerDay} />
                    </TableCell>
                  )}
                  <TableCell
                    className="text-center"
                    title={`${formatDate(row.usagePeriod.startDate)} – ${formatDate(row.usagePeriod.endDate)}`}
                  >
                    <UsedAmount hours={row.hoursUsed} row={row} hoursPerDay={data.hoursPerDay} />
                  </TableCell>
                  <TableCell className={`text-center ${availClass(row, data.balanceThresholds)}`}>
                    {row.availText ? (
                      <>
                        <div>{row.availText}</div>
                        {row.usageLimit != null && (
                          <div className="text-xs text-muted-foreground">
                            {formatAmount(row.hoursUsed)}h / {row.usageLimit}h
                          </div>
                        )}
                      </>
                    ) : row.hoursAvail != null ? (
                      // When flagged amber/red, the days take the warning colour too
                      <HoursDays
                        hours={row.hoursAvail}
                        hoursPerDay={data.hoursPerDay}
                        muted={!availClass(row, data.balanceThresholds)}
                      />
                    ) : null}
                  </TableCell>
                  {rolling && (
                    <TableCell className="text-center font-semibold bg-muted">
                      <UsedAmount hours={row.rolling?.totalHours ?? 0} row={row} hoursPerDay={data.hoursPerDay} />
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="px-3 py-1.5 text-xs text-muted-foreground border-t">
            The number in (parentheses) is the same time shown in days, not extra time.{' '}
            {rolling ? (
              <>
                Avail. is the balance as of {formatDate(data.header.endDate)}; only time used since
                the last reset counts against it. Rows marked &ldquo;resets&rdquo; split on that date
                instead of the one in the column heading.
              </>
            ) : (
              <>
                Rows with a Total show the balance as of {formatDate(data.header.endDate)} for
                the benefit year containing that date; other rows cover the selected dates.
              </>
            )}
            <br></br> 
            <span className="text-[10px] font-normal text-muted-foreground">
              * ({formatAmount(data.hoursPerDay)} hrs = 1 day)
            </span>
          </p>
        </div>

        {/* Right Panel: Day-of-Week Breakdown */}
        <div className={`w-full lg:w-64 border rounded-lg ${rolling ? 'print:w-32 print:[&_table]:text-[11px] print:[&_td]:!px-1 print:[&_th]:!px-1' : 'print:w-48'}`}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Day</TableHead>
                <TableHead className="text-center">Count</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {dayOrder.map(day => {
                const count = data.dayOfWeekBreakdown[day] || 0;
                return (
                  <TableRow key={day}>
                    <TableCell>{day}</TableCell>
                    <TableCell className="text-center">
                      {count > 0 ? count : ''}
                    </TableCell>
                  </TableRow>
                );
              })}
              <TableRow className="font-semibold border-t-2">
                <TableCell>Total</TableCell>
                <TableCell className="text-center">{totalEntries > 0 ? totalEntries : ''}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </div>

      {/* Detail Table: starts on a new printed page so long notes don't split the summary */}
      {data.details.length > 0 && (
        <div className="border rounded-lg overflow-x-auto print:overflow-visible print:break-before-page">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Day</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="text-center">Time</TableHead>
                <TableHead>Reason Given</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.details.map((entry, i) => (
                <TableRow key={i}>
                  <TableCell>{formatDate(entry.date)}</TableCell>
                  <TableCell>{entry.dayOfWeek}</TableCell>
                  <TableCell>{entry.type}</TableCell>
                  <TableCell className="text-center">{entry.time.toFixed(2)}</TableCell>
                  <TableCell>{entry.reasonGiven}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
