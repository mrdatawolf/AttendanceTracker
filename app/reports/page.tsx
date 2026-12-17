"use client";

import { useEffect, useRef, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';
import { config } from '@/lib/config';
import { useHelp } from '@/lib/help-context';
import { useAuth } from '@/lib/auth-context';
import { ReportFilters } from '@/components/reports/report-filters';
import { ReportTable } from '@/components/reports/report-table';
import { ReportExport } from '@/components/reports/report-export';
import { PrintReportButton } from '@/components/reports/print-report-button';
import { LeaveBalanceSummary } from '@/components/reports/leave-balance-summary';
import { LeaveBalanceExport } from '@/components/reports/leave-balance-export';
import { AttendanceManagementReport, type AttendanceManagementData } from '@/components/reports/attendance-management-report';
import { AttendanceManagementExport } from '@/components/reports/attendance-management-export';
import { VacationTransparencyReport, type VacationTransparencyData } from '@/components/reports/vacation-transparency-report';
import { VacationTransparencyExport } from '@/components/reports/vacation-transparency-export';
import { TeamAttendanceReport, getTeamAttendanceCsvRows, type TeamAttendanceData } from '@/components/reports/team-attendance-report';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { formatDateStr } from '@/lib/date-helpers';
import { getRollingWindowStart } from '@/lib/rolling-period';
import { PageLoading } from '@/components/page-loading';
import { getCachedData, setCachedData } from '@/lib/client-cache';

interface Employee {
  id: number;
  first_name: string;
  last_name: string;
  group_id?: number;
  is_active?: number;
}

interface Group {
  id: number;
  name: string;
  is_master?: number;
}

interface TimeCode {
  id: number;
  code: string;
  description: string;
}

interface ReportEntry {
  employee_name: string;
  entry_date: string;
  time_code: string;
  hours: number;
  notes: string;
}

interface ReportColumn {
  key: string;
  header: string;
}

interface ReportDefinition {
  id: string;
  name: string;
  description: string;
  apiEndpoint: string;
  type?: string;
  isDefault?: boolean;
  requiredFeature?: string;
  columns?: ReportColumn[];
  export: {
    csv: boolean;
    pdf: boolean;
    filename: string;
  };
}

interface LeaveBalanceSummaryData {
  employees: Array<{
    id: number;
    name: string;
    balances: Array<{
      timeCode: string;
      label: string;
      used: number;
      allocated: number | null;
      hasAllocation: boolean;
    }>;
  }>;
  columns: Array<{
    timeCode: string;
    label: string;
    hasAllocation: boolean;
  }>;
  config: {
    warningThreshold: number;
    criticalThreshold: number;
  };
  year: number;
}

const DEFAULT_COLUMNS: ReportColumn[] = [
  { key: 'employee_name', header: 'Employee' },
  { key: 'entry_date', header: 'Date' },
  { key: 'time_code', header: 'Time Code' },
  { key: 'hours', header: 'Hours' },
  { key: 'notes', header: 'Notes' },
];

export default function ReportsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const { isAuthenticated, isLoading: authLoading, authFetch, isMaster, isAdministrator, isManager } = useAuth();
  const canSeeInactive = isMaster || isAdministrator || isManager;
  const { setCurrentScreen } = useHelp();

  // Report definitions
  const [reportDefinitions, setReportDefinitions] = useState<ReportDefinition[]>([]);
  const [selectedReportId, setSelectedReportId] = useState<string>('');

  // Attendance Summary state
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [timeCodes, setTimeCodes] = useState<TimeCode[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('all');
  const [selectedInactive, setSelectedInactive] = useState(false);
  const [inactiveEmployees, setInactiveEmployees] = useState<Employee[]>([]);
  const [attendanceData, setAttendanceData] = useState<ReportEntry[]>([]);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('all');
  const [selectedTimeCode, setSelectedTimeCode] = useState<string>('all');
  const [startDate, setStartDate] = useState<Date | undefined>(new Date(new Date().getFullYear(), 0, 1));
  const [endDate, setEndDate] = useState<Date | undefined>(new Date(new Date().getFullYear(), 11, 31));

  // Leave Balance Summary state
  const [leaveBalanceData, setLeaveBalanceData] = useState<LeaveBalanceSummaryData | null>(null);

  // Attendance Management Report state
  const [attendanceManagementData, setAttendanceManagementData] = useState<AttendanceManagementData | null>(null);

  // Team Attendance Summary state
  const [teamAttendanceData, setTeamAttendanceData] = useState<TeamAttendanceData | null>(null);

  // 12 Month Rolling switch (off by default, and again whenever the report changes)
  const [rolling12, setRolling12] = useState(false);
  // The End Date to go back to when the switch replaced a future one with today
  const endDateBeforeRolling = useRef<Date | undefined>(undefined);

  // Vacation Transparency Report state
  const [vacationTransparencyData, setVacationTransparencyData] = useState<VacationTransparencyData | null>(null);

  // Loading states
  const [initialLoading, setInitialLoading] = useState(true);
  const [reportLoading, setReportLoading] = useState(false);

  useEffect(() => {
    setCurrentScreen('reports');
  }, [setCurrentScreen]);

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      router.push('/login');
    }
  }, [isAuthenticated, authLoading, router]);

  useEffect(() => {
    if (isAuthenticated) {
      loadInitialData();
    }
  }, [isAuthenticated]);

  // Lazily fetch inactive employees when the "Inactive" group filter is selected
  useEffect(() => {
    if (!selectedInactive || !isAuthenticated || !canSeeInactive) return;

    (async () => {
      try {
        const res = await authFetch('/api/employees?includeInactive=true');
        if (res.status === 401) return;
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data)) {
            setInactiveEmployees(data.filter((e: Employee) => e.is_active === 0));
          }
        }
      } catch (error) {
        console.error('Failed to load inactive employees:', error);
      }
    })();
  }, [selectedInactive, isAuthenticated, canSeeInactive]);

  // Auto-generate report when selection changes or on initial load
  useEffect(() => {
    if (!selectedReportId || !isAuthenticated || initialLoading) return;

    if (selectedReportId === 'leave-balance-summary') {
      loadLeaveBalanceSummary();
    } else if (selectedReportId === 'vacation-transparency') {
      loadVacationTransparency();
    } else if (selectedReportId === 'attendance-management') {
      const now = new Date();
      const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const prevMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0);
      setStartDate(prevMonthStart);
      setEndDate(prevMonthEnd);
      setSelectedEmployeeId('');
      setRolling12(false);
      endDateBeforeRolling.current = undefined;
      setAttendanceManagementData(null);
    } else {
      // Table-based reports default to "all employees"
      const end = getEndDateForRolling(false);
      setSelectedEmployeeId('all');
      setRolling12(false);
      setEndDate(end);
      setAttendanceData([]);
      setTeamAttendanceData(null);
      loadDateRangeReport({ employeeId: 'all', rolling: false, end });
    }
  }, [selectedReportId, isAuthenticated, initialLoading]);

  const loadInitialData = async () => {
    const cachedReports = getCachedData<{
      employees: Employee[];
      timeCodes: TimeCode[];
      groups: Group[];
      reportDefinitions: ReportDefinition[];
      selectedReportId: string;
    }>('reports:initial');
    if (cachedReports) {
      setEmployees(cachedReports.employees);
      setTimeCodes(cachedReports.timeCodes);
      setGroups(cachedReports.groups ?? []);
      setReportDefinitions(cachedReports.reportDefinitions);
      setSelectedReportId(cachedReports.selectedReportId);
      setInitialLoading(false);
    }

    try {
      const [employeesRes, timeCodesRes, groupsRes, reportDefsRes] = await Promise.all([
        authFetch('/api/employees'),
        authFetch('/api/time-codes'),
        authFetch('/api/groups?readable=1'),
        authFetch('/api/report-definitions'),
      ]);

      if (employeesRes.status === 401 || timeCodesRes.status === 401) {
        return;
      }

      const employeesData = await employeesRes.json();
      const timeCodesData = await timeCodesRes.json();
      const groupsData = groupsRes.ok ? await groupsRes.json() : [];

      if (Array.isArray(employeesData)) {
        setEmployees(employeesData);
      }

      if (Array.isArray(timeCodesData)) {
        setTimeCodes(timeCodesData);
      }

      if (Array.isArray(groupsData)) {
        setGroups(groupsData.filter((g: Group) => !g.is_master));
      }

      let nextReportDefinitions: ReportDefinition[] = [];
      let nextSelectedReportId = '';

      // Load all report definitions
      if (reportDefsRes.ok) {
        const reportDefsData = await reportDefsRes.json();
        // API returns array directly
        if (Array.isArray(reportDefsData)) {
          nextReportDefinitions = reportDefsData;
          setReportDefinitions(reportDefsData);
          // Select the default report or first one
          const defaultReport = reportDefsData.find((r: ReportDefinition) => r.isDefault);
          nextSelectedReportId = defaultReport?.id || reportDefsData[0]?.id || '';
          setSelectedReportId(nextSelectedReportId);
        }
      }

      setCachedData('reports:initial', {
        employees: Array.isArray(employeesData) ? employeesData : [],
        timeCodes: Array.isArray(timeCodesData) ? timeCodesData : [],
        groups: Array.isArray(groupsData) ? groupsData.filter((g: Group) => !g.is_master) : [],
        reportDefinitions: nextReportDefinitions,
        selectedReportId: nextSelectedReportId,
      });
    } catch (error) {
      console.error('Failed to load initial data:', error);
    } finally {
      setInitialLoading(false);
    }
  };

  const loadLeaveBalanceSummary = async () => {
    setReportLoading(true);
    try {
      const res = await authFetch('/api/reports/leave-balance-summary');

      if (res.status === 401) {
        return;
      }

      if (res.ok) {
        const data = await res.json();
        setLeaveBalanceData(data);
      } else {
        console.error('Failed to load leave balance summary');
        setLeaveBalanceData(null);
      }
    } catch (error) {
      console.error('Failed to load leave balance summary:', error);
      setLeaveBalanceData(null);
    } finally {
      setReportLoading(false);
    }
  };

  const loadVacationTransparency = async () => {
    setReportLoading(true);
    try {
      const res = await authFetch('/api/reports/vacation-transparency');

      if (res.status === 401) {
        return;
      }

      if (res.ok) {
        const data = await res.json();
        setVacationTransparencyData(data);
      } else {
        console.error('Failed to load vacation transparency report');
        setVacationTransparencyData(null);
      }
    } catch (error) {
      console.error('Failed to load vacation transparency report:', error);
      setVacationTransparencyData(null);
    } finally {
      setReportLoading(false);
    }
  };

  const loadAttendanceManagement = async (rolling = rolling12) => {
    if (!selectedEmployeeId || selectedEmployeeId === 'all') {
      setAttendanceManagementData(null);
      return;
    }
    setReportLoading(true);
    try {
      const params = new URLSearchParams({
        employeeId: selectedEmployeeId,
        startDate: formatDateForApi(startDate),
        endDate: formatDateForApi(endDate),
      });
      if (rolling) params.set('view', 'rolling12');
      const res = await authFetch(`/api/reports/attendance-management?${params.toString()}`);

      if (res.status === 401) {
        return;
      }

      if (res.ok) {
        const data = await res.json();
        setAttendanceManagementData(data);
      } else {
        console.error('Failed to load attendance management report');
        setAttendanceManagementData(null);
      }
    } catch (error) {
      console.error('Failed to load attendance management report:', error);
      setAttendanceManagementData(null);
    } finally {
      setReportLoading(false);
    }
  };

  const handleRolling12Change = (value: boolean) => {
    setRolling12(value);
    // Refresh a report already on screen so it matches the switch
    if (isAttendanceManagement) {
      if (attendanceManagementData) loadAttendanceManagement(value);
      return;
    }
    const end = getEndDateForRolling(value);
    setEndDate(end);
    loadDateRangeReport({ rolling: value, end });
  };

  /**
   * End Date to use when the rolling switch is turned on or off. These reports start
   * out ending on December 31, which would make "the last 12 months" the calendar
   * year, so a future End Date becomes today, and comes back when the switch goes off.
   */
  const getEndDateForRolling = (rolling: boolean): Date | undefined => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (rolling) {
      if (endDate && endDate <= today) return endDate;
      endDateBeforeRolling.current = endDate;
      return today;
    }
    const previous = endDateBeforeRolling.current;
    endDateBeforeRolling.current = undefined;
    // Keep an End Date picked while the switch was on
    return previous && endDate?.getTime() === today.getTime() ? previous : endDate;
  };

  const formatDateForApi = (date: Date | undefined): string => {
    if (!date) return '';
    return formatDateStr(date);
  };

  /** Start of the dates a report covers: the Start Date, or 12 months back from the end when rolling. */
  const getRangeStart = (rolling: boolean, end: Date | undefined): string =>
    rolling && end ? getRollingWindowStart(formatDateStr(end)) : formatDateForApi(startDate);

  // Attendance Summary, Break Compliance and Team Attendance Summary. Callers that
  // change a filter and reload at once pass the new value, since state updates later.
  const loadDateRangeReport = async ({
    employeeId = selectedEmployeeId,
    rolling = rolling12,
    end = endDate,
  }: { employeeId?: string; rolling?: boolean; end?: Date } = {}) => {
    setReportLoading(true);
    try {
      const params = new URLSearchParams({
        employeeId,
        groupId: selectedGroupId,
        inactive: selectedInactive ? 'true' : 'false',
        startDate: getRangeStart(rolling, end),
        endDate: formatDateForApi(end),
      });

      // Only include timeCode for reports that use it
      if (selectedReportId !== 'break-compliance') {
        params.set('timeCode', selectedTimeCode);
      }

      // Use the apiEndpoint from the selected report definition
      const endpoint = selectedReport?.apiEndpoint || '/api/reports';
      const res = await authFetch(`${endpoint}?${params.toString()}`);

      if (res.status === 401) {
        return;
      }

      const data = await res.json();

      if (isTeamAttendance) {
        setTeamAttendanceData(res.ok ? data : null);
      } else if (Array.isArray(data)) {
        setAttendanceData(data);
      } else {
        setAttendanceData([]);
      }
    } catch (error) {
      console.error('Failed to generate report:', error);
      setAttendanceData([]);
      setTeamAttendanceData(null);
    } finally {
      setReportLoading(false);
    }
  };

  const selectedReport = reportDefinitions.find(r => r.id === selectedReportId);
  const isLeaveBalanceSummary = selectedReportId === 'leave-balance-summary';
  const isVacationTransparency = selectedReportId === 'vacation-transparency';
  const isAttendanceManagement = selectedReportId === 'attendance-management';
  const isBreakCompliance = selectedReportId === 'break-compliance';
  const isTeamAttendance = selectedReportId === 'team-attendance';

  // Use report definition values or fall back to defaults
  const columns = selectedReport?.columns || DEFAULT_COLUMNS;
  const exportFilename = selectedReport?.export?.filename
    ? `${selectedReport.export.filename}.csv`
    : 'report.csv';

  // Labels for the print-only filter summary on the generic Attendance Summary report
  const printEmployeeLabel = selectedEmployeeId === 'all' || !selectedEmployeeId
    ? 'All Employees'
    : (() => {
        const emp = (selectedInactive ? inactiveEmployees : employees).find(e => e.id.toString() === selectedEmployeeId);
        return emp ? `${emp.last_name}, ${emp.first_name}` : 'All Employees';
      })();
  const printGroupLabel = selectedInactive
    ? 'Inactive'
    : selectedGroupId === 'all'
      ? 'All Groups'
      : (groups.find(g => g.id.toString() === selectedGroupId)?.name || 'All Groups');
  const printTimeCodeLabel = selectedTimeCode === 'all' ? 'All Time Codes' : selectedTimeCode;

  if (!config.features.enableReports) {
    return (
      <div className="min-h-screen flex items-center justify-center p-8">
        <div className="max-w-md text-center space-y-4">
          <h1 className="text-2xl font-bold">Reports Disabled</h1>
          <p className="text-muted-foreground">
            The reports feature is currently disabled. Edit{' '}
            <code className="text-sm bg-muted px-2 py-1 rounded">lib/config.ts</code> and set{' '}
            <code className="text-sm bg-muted px-2 py-1 rounded">features.enableReports</code> to{' '}
            <code className="text-sm bg-muted px-2 py-1 rounded">true</code>.
          </p>
          <Link href="/attendance" className="inline-block text-blue-600 hover:underline">
            &larr; Go back to Attendance
          </Link>
        </div>
      </div>
    );
  }

  if (authLoading || initialLoading) {
    return (
      <div className="min-h-screen p-3">
        <PageLoading label="Loading reports..." />
      </div>
    );
  }

  return (
    <div className="min-h-screen p-3">
      <div className="max-w-full mx-auto space-y-4">
        {/* Header with Report Selector */}
        <div className="flex items-center justify-between flex-wrap gap-4 print:hidden">
          <h1 className="text-2xl font-bold">Reports</h1>

          {reportDefinitions.length > 1 && (
            <div className="flex items-center gap-2">
              <Label htmlFor="report-select" className="text-sm font-medium">Report:</Label>
              <Select value={selectedReportId} onValueChange={setSelectedReportId}>
                <SelectTrigger id="report-select" className="w-64">
                  <SelectValue placeholder="Select report..." />
                </SelectTrigger>
                <SelectContent>
                  {reportDefinitions.map(report => (
                    <SelectItem key={report.id} value={report.id}>
                      {report.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        {/* Print-only title (shows the actual selected report instead of the generic page header) */}
        {selectedReport && (
          <h1 className="hidden print:block text-2xl font-bold">{selectedReport.name}</h1>
        )}

        {/* Report Description */}
        {selectedReport?.description && (
          <p className="text-sm text-muted-foreground">{selectedReport.description}</p>
        )}

        {/* Conditional Report Content */}
        {isLeaveBalanceSummary ? (
          /* Leave Balance Summary Report */
          <div className="space-y-4">
            <div className="flex items-center justify-between p-2 border rounded-lg bg-muted">
              <h2 className="text-lg font-semibold">
                {leaveBalanceData?.year || new Date().getFullYear()} Leave Balances
              </h2>
              <div className="flex items-center gap-2 print:hidden">
                <Button
                  variant="outline"
                  onClick={loadLeaveBalanceSummary}
                  disabled={reportLoading}
                >
                  {reportLoading ? 'Loading...' : 'Refresh'}
                </Button>
                <PrintReportButton disabled={reportLoading || !leaveBalanceData || leaveBalanceData.employees.length === 0} />
                <LeaveBalanceExport
                  data={leaveBalanceData}
                  filename={exportFilename}
                />
              </div>
            </div>

            <div className="w-4/5 mx-auto space-y-2 [&_td]:py-1 [&_th]:py-1 [&_th]:h-auto print:w-full">
              <LeaveBalanceSummary
                data={leaveBalanceData}
                loading={reportLoading}
              />
            </div>
          </div>
        ) : isVacationTransparency ? (
          /* Vacation Transparency Report */
          <div className="space-y-4">
            <div className="flex items-center justify-between p-2 border rounded-lg bg-muted">
              <h2 className="text-lg font-semibold">
                {vacationTransparencyData?.year || new Date().getFullYear()} Vacation Calculations
              </h2>
              <div className="flex items-center gap-2 print:hidden">
                <Button
                  variant="outline"
                  onClick={loadVacationTransparency}
                  disabled={reportLoading}
                >
                  {reportLoading ? 'Loading...' : 'Refresh'}
                </Button>
                <PrintReportButton disabled={reportLoading || !vacationTransparencyData || vacationTransparencyData.employees.length === 0} />
                <VacationTransparencyExport
                  data={vacationTransparencyData}
                  filename={exportFilename}
                />
              </div>
            </div>

            <VacationTransparencyReport
              data={vacationTransparencyData}
              loading={reportLoading}
            />
          </div>
        ) : isAttendanceManagement ? (
          /* Attendance Management Report (per-employee) */
          <>
            <ReportFilters
              employees={employees}
              inactiveEmployees={inactiveEmployees}
              timeCodes={timeCodes}
              groups={groups}
              selectedGroupId={selectedGroupId}
              onGroupChange={setSelectedGroupId}
              isMasterUser={canSeeInactive}
              selectedInactive={selectedInactive}
              onInactiveChange={setSelectedInactive}
              selectedEmployeeId={selectedEmployeeId}
              onEmployeeChange={setSelectedEmployeeId}
              selectedTimeCode={selectedTimeCode}
              onTimeCodeChange={setSelectedTimeCode}
              startDate={startDate}
              onStartDateChange={setStartDate}
              endDate={endDate}
              onEndDateChange={setEndDate}
              onGenerate={() => loadAttendanceManagement()}
              rolling12={rolling12}
              onRolling12Change={handleRolling12Change}
              loading={reportLoading}
              hideTimeCode={true}
              requireEmployee={true}
              actionButtons={
                <>
                  <PrintReportButton disabled={reportLoading || !attendanceManagementData} />
                  <AttendanceManagementExport
                    data={attendanceManagementData}
                    filename={exportFilename}
                  />
                </>
              }
            />

            <div className={`${attendanceManagementData?.rolling ? 'w-4/5' : 'w-3/5'} mx-auto space-y-2 [&_td]:py-1 [&_th]:py-1 [&_th]:h-auto print:w-full print:space-y-1 print:[&_td]:py-0.5 print:[&_th]:py-0.5 print:[&_td]:px-2 print:[&_th]:px-2`}>
              <AttendanceManagementReport
                data={attendanceManagementData}
                loading={reportLoading}
              />
            </div>
          </>
        ) : (
          /* Attendance Summary, Team Attendance Summary and other date-range reports */
          <>
            <ReportFilters
              employees={employees}
              inactiveEmployees={inactiveEmployees}
              timeCodes={timeCodes}
              groups={groups}
              selectedGroupId={selectedGroupId}
              onGroupChange={setSelectedGroupId}
              isMasterUser={canSeeInactive}
              selectedInactive={selectedInactive}
              onInactiveChange={setSelectedInactive}
              selectedEmployeeId={selectedEmployeeId}
              onEmployeeChange={setSelectedEmployeeId}
              selectedTimeCode={selectedTimeCode}
              onTimeCodeChange={setSelectedTimeCode}
              startDate={startDate}
              onStartDateChange={setStartDate}
              endDate={endDate}
              onEndDateChange={setEndDate}
              onGenerate={() => loadDateRangeReport()}
              rolling12={rolling12}
              onRolling12Change={handleRolling12Change}
              loading={reportLoading}
              hideTimeCode={isBreakCompliance || isTeamAttendance}
              hideEmployee={isTeamAttendance}
              actionButtons={
                <>
                  <PrintReportButton disabled={reportLoading || (isTeamAttendance ? !teamAttendanceData?.employees.length : attendanceData.length === 0)} />
                  <ReportExport
                    data={isTeamAttendance ? getTeamAttendanceCsvRows(teamAttendanceData) : attendanceData}
                    filename={exportFilename}
                  />
                </>
              }
            />

            {/* Print-only filter summary — the filter bar above is hidden when printing */}
            <div className="hidden print:block text-sm space-y-0.5">
              <div><strong>Date Range:</strong> {getRangeStart(rolling12, endDate) || '—'} to {endDate ? formatDateStr(endDate) : '—'}</div>
              <div>
                {!isTeamAttendance && <><strong>Employee:</strong> {printEmployeeLabel}&nbsp;&nbsp;</>}
                {(groups.length > 1 || isMaster) && <><strong>Group:</strong> {printGroupLabel}&nbsp;&nbsp;</>}
                {!isBreakCompliance && !isTeamAttendance && <><strong>Time Code:</strong> {printTimeCodeLabel}</>}
              </div>
            </div>

            <div className="w-4/5 mx-auto space-y-2 [&_td]:py-1 [&_th]:py-1 [&_th]:h-auto print:w-full">
              {isTeamAttendance ? (
                <TeamAttendanceReport data={teamAttendanceData} loading={reportLoading} />
              ) : (
                <ReportTable
                  columns={columns}
                  data={attendanceData}
                  loading={reportLoading}
                />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
