import React, { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { getTodayDateString } from '../../lib/validation';
import type { DailyBatch, TaskAssignment, Worker } from '../../types';

interface AdminOverviewProps {
  workers: Worker[];
  batches: DailyBatch[];
  assignments: TaskAssignment[];
  onNavigate: (tab: 'batches' | 'workers' | 'sheets' | 'pool') => void;
}

export const AdminOverview: React.FC<AdminOverviewProps> = ({
  workers,
  batches,
  assignments,
  onNavigate,
}) => {
  const [selectedDate, setSelectedDate] = useState<string>(getTodayDateString());

  const dateOptions = useMemo(() => {
    const set = new Set<string>([getTodayDateString()]);
    batches.forEach((b) => set.add(b.batchDate));
    assignments.forEach((a) => set.add(a.batchDate));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [batches, assignments]);

  const dateAssignments = useMemo(
    () => assignments.filter((a) => a.batchDate === selectedDate),
    [assignments, selectedDate]
  );

  const dateBatches = useMemo(
    () => batches.filter((b) => b.batchDate === selectedDate),
    [batches, selectedDate]
  );

  const metrics = useMemo(() => {
    const totalWorkers = workers.length;
    const activeWorkers = workers.filter((w) => w.active).length;
    const todaysTotalPosts = dateBatches.reduce((sum, b) => sum + b.totalPosts, 0);
    const assignedPosts = dateAssignments.length;
    const completedPosts = dateAssignments.filter((a) => a.status === 'completed').length;
    const errorPosts = dateAssignments.filter((a) => a.status === 'error').length;
    const remainingPosts = Math.max(0, assignedPosts - completedPosts);
    const pct = assignedPosts > 0 ? Math.round((completedPosts / assignedPosts) * 100) : 0;

    return {
      totalWorkers,
      activeWorkers,
      todaysTotalPosts,
      assignedPosts,
      completedPosts,
      errorPosts,
      remainingPosts,
      pct,
    };
  }, [workers, dateBatches, dateAssignments]);

  const workerProgressRows = useMemo(() => {
    return workers.map((w) => {
      const assigned = dateAssignments.filter(
        (a) => a.workerId === w.id || a.workerEmail === w.email.toLowerCase()
      );
      const completed = assigned.filter((a) => a.status === 'completed').length;
      const errors = assigned.filter((a) => a.status === 'error').length;
      const remaining = Math.max(0, assigned.length - completed);
      const pct = assigned.length > 0 ? Math.round((completed / assigned.length) * 100) : 0;
      return {
        worker: w,
        assignedCount: assigned.length,
        completedCount: completed,
        remainingCount: remaining,
        errorCount: errors,
        pct,
      };
    });
  }, [workers, dateAssignments]);

  const dailyReportRows = useMemo(() => {
    const map = new Map<
      string,
      {
        date: string;
        batchCount: number;
        totalPosts: number;
        assigned: number;
        completed: number;
        errors: number;
        workersSet: Set<string>;
      }
    >();

    for (const b of batches) {
      const entry = map.get(b.batchDate) || {
        date: b.batchDate,
        batchCount: 0,
        totalPosts: 0,
        assigned: 0,
        completed: 0,
        errors: 0,
        workersSet: new Set<string>(),
      };
      entry.batchCount += 1;
      entry.totalPosts += b.totalPosts;
      map.set(b.batchDate, entry);
    }

    for (const a of assignments) {
      const entry = map.get(a.batchDate) || {
        date: a.batchDate,
        batchCount: 0,
        totalPosts: 0,
        assigned: 0,
        completed: 0,
        errors: 0,
        workersSet: new Set<string>(),
      };
      entry.assigned += 1;
      if (a.status === 'completed') entry.completed += 1;
      if (a.status === 'error') entry.errors += 1;
      entry.workersSet.add(a.workerId);
      map.set(a.batchDate, entry);
    }

    return Array.from(map.values()).sort((a, b) => b.date.localeCompare(a.date));
  }, [batches, assignments]);

  const exportDailyCsv = () => {
    const header = ['Date', 'Batches', 'Active Workers', 'Assigned Posts', 'Completed Posts', 'Remaining Posts', 'Errors', 'Completion %'];
    const rows = dailyReportRows.map((r) => {
      const remaining = Math.max(0, r.assigned - r.completed);
      const pct = r.assigned > 0 ? Math.round((r.completed / r.assigned) * 100) : 0;
      return [
        r.date,
        String(r.batchCount),
        String(r.workersSet.size),
        String(r.assigned),
        String(r.completed),
        String(remaining),
        String(r.errors),
        `${pct}%`,
      ];
    });
    const csv = [header, ...rows].map((row) => row.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fahd-workflow-daily-report-${getTodayDateString()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-8">
      {/* Date Filter Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">Operations Overview</h2>
          <p className="text-sm text-slate-500 mt-1">
            Live task completion progress and worker throughput across daily batches.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label htmlFor="overview-date" className="text-xs font-medium text-slate-600 whitespace-nowrap">
            Reporting Date
          </label>
          <select
            id="overview-date"
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
            className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 font-mono tabular-nums focus:outline-none focus:border-blue-600"
          >
            {dateOptions.map((d) => (
              <option key={d} value={d}>
                {d === getTodayDateString() ? `${d} (Today)` : d}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* KPI Metrics Row */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Total Workers</p>
          <p className="text-2xl font-semibold text-slate-900 font-mono tabular-nums mt-1.5">
            {metrics.totalWorkers}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Active Workers</p>
          <p className="text-2xl font-semibold text-emerald-700 font-mono tabular-nums mt-1.5">
            {metrics.activeWorkers}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Daily Batch Posts</p>
          <p className="text-2xl font-semibold text-slate-900 font-mono tabular-nums mt-1.5">
            {metrics.todaysTotalPosts}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Assigned Posts</p>
          <p className="text-2xl font-semibold text-blue-700 font-mono tabular-nums mt-1.5">
            {metrics.assignedPosts}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Completed Posts</p>
          <p className="text-2xl font-semibold text-emerald-700 font-mono tabular-nums mt-1.5">
            {metrics.completedPosts}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Remaining Posts</p>
          <p className="text-2xl font-semibold text-slate-900 font-mono tabular-nums mt-1.5">
            {metrics.remainingPosts}
          </p>
        </div>
      </div>

      {/* Overall Daily Progress Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
          <div className="text-sm font-semibold text-slate-900">
            Daily Completion Progress ({selectedDate})
          </div>
          <div className="text-sm font-mono tabular-nums text-slate-700">
            {metrics.completedPosts} / {metrics.assignedPosts} completed · {metrics.pct}%
            {metrics.errorPosts > 0 && (
              <span className="text-red-600 ml-2">· {metrics.errorPosts} error{metrics.errorPosts === 1 ? '' : 's'}</span>
            )}
          </div>
        </div>
        <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
          <div
            className="h-full bg-emerald-600 transition-all duration-300"
            style={{ width: `${metrics.pct}%` }}
          />
        </div>
      </div>

      {/* Individual Worker Progress Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Individual Worker Progress</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Assignment completion breakdown per worker for {selectedDate}.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('workers')}
            className="text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
          >
            Manage Workers
          </button>
        </div>

        {workers.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm text-slate-600">No workers added yet.</p>
            <button
              type="button"
              onClick={() => onNavigate('workers')}
              className="mt-3 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
            >
              Add First Worker
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Worker</th>
                  <th className="py-3 px-4">Account</th>
                  <th className="py-3 px-4 text-right">Assigned</th>
                  <th className="py-3 px-4 text-right">Completed</th>
                  <th className="py-3 px-4 text-right">Remaining</th>
                  <th className="py-3 px-4 text-right">Errors</th>
                  <th className="py-3 px-5 w-48">Progress</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {workerProgressRows.map((row) => (
                  <tr key={row.worker.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3 px-5 font-medium text-slate-900 whitespace-nowrap">
                      {row.worker.name}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500">
                      <span>{row.worker.email}</span>
                      <span className="mx-1.5 text-slate-300">·</span>
                      <span className={row.worker.active ? 'text-emerald-700' : 'text-slate-400'}>
                        {row.worker.active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                      {row.assignedCount}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                      {row.completedCount}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600">
                      {row.remainingCount}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">
                      <span className={row.errorCount > 0 ? 'text-red-600 font-medium' : 'text-slate-400'}>
                        {row.errorCount}
                      </span>
                    </td>
                    <td className="py-3 px-5">
                      <div className="flex items-center gap-3">
                        <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-emerald-600"
                            style={{ width: `${row.pct}%` }}
                          />
                        </div>
                        <span className="text-xs font-mono tabular-nums text-slate-600 w-9 text-right">
                          {row.pct}%
                        </span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Daily Performance Reports Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Daily Performance Reports</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Historical completion totals grouped by batch date.
            </p>
          </div>
          {dailyReportRows.length > 0 && (
            <button
              type="button"
              onClick={exportDailyCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          )}
        </div>

        {dailyReportRows.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm text-slate-600">
              No daily batches have been created yet. Sync your Google Sheet and create a daily batch to start tracking performance.
            </p>
            <div className="mt-4 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate('sheets')}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
              >
                Configure Google Sheets
              </button>
              <button
                type="button"
                onClick={() => onNavigate('batches')}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
              >
                Create Daily Batch
              </button>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Batch Date</th>
                  <th className="py-3 px-4 text-right">Batches</th>
                  <th className="py-3 px-4 text-right">Workers</th>
                  <th className="py-3 px-4 text-right">Assigned</th>
                  <th className="py-3 px-4 text-right">Completed</th>
                  <th className="py-3 px-4 text-right">Remaining</th>
                  <th className="py-3 px-4 text-right">Errors</th>
                  <th className="py-3 px-5 text-right">Completion</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {dailyReportRows.map((row) => {
                  const remaining = Math.max(0, row.assigned - row.completed);
                  const pct = row.assigned > 0 ? Math.round((row.completed / row.assigned) * 100) : 0;
                  return (
                    <tr
                      key={row.date}
                      onClick={() => setSelectedDate(row.date)}
                      className={`cursor-pointer transition-colors ${
                        row.date === selectedDate ? 'bg-blue-50/50' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <td className="py-3 px-5 font-mono tabular-nums font-medium text-slate-900">
                        {row.date}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                        {row.batchCount}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                        {row.workersSet.size}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                        {row.assigned}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                        {row.completed}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600">
                        {remaining}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">
                        <span className={row.errors > 0 ? 'text-red-600' : 'text-slate-400'}>
                          {row.errors}
                        </span>
                      </td>
                      <td className="py-3 px-5 text-right font-mono tabular-nums font-medium text-slate-900">
                        {pct}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
