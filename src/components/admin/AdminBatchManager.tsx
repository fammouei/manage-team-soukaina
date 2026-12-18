import React, { useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  adminDeleteBatch,
  adminReopenAssignment,
  createDailyBatchWithAssignments,
} from '../../lib/firestoreService';
import { getTodayDateString } from '../../lib/validation';
import { SecureDriveImage } from '../SecureDriveImage';
import type { DailyBatch, SheetRecord, TaskAssignment, Worker } from '../../types';

interface AdminBatchManagerProps {
  batches: DailyBatch[];
  assignments: TaskAssignment[];
  records: SheetRecord[];
  workers: Worker[];
  onNavigateToSheets: () => void;
  onNavigateToWorkers: () => void;
}

export const AdminBatchManager: React.FC<AdminBatchManagerProps> = ({
  batches,
  assignments,
  records,
  workers,
  onNavigateToSheets,
  onNavigateToWorkers,
}) => {
  const activeWorkers = useMemo(() => workers.filter((w) => w.active), [workers]);
  const availableRecords = useMemo(() => records.filter((r) => !r.usedInBatchId), [records]);

  const [batchDate, setBatchDate] = useState(getTodayDateString());
  const [batchName, setBatchName] = useState(`Daily Batch — ${getTodayDateString()}`);
  const [postCountToTake, setPostCountToTake] = useState<number>(40);
  const [includeAlreadyBatched, setIncludeAlreadyBatched] = useState(false);
  const [allowMultiAssign, setAllowMultiAssign] = useState(false);
  const [workerCounts, setWorkerCounts] = useState<Record<string, number>>({});
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(batches[0]?.id || null);
  const [deleteTarget, setDeleteTarget] = useState<DailyBatch | null>(null);
  const [deleting, setDeleting] = useState(false);

  const candidateRecords = useMemo(() => {
    const pool = includeAlreadyBatched ? records : availableRecords;
    return pool.slice(0, Math.max(1, Math.min(500, postCountToTake)));
  }, [records, availableRecords, includeAlreadyBatched, postCountToTake]);

  const totalAllocated = useMemo(
    () =>
      activeWorkers.reduce((sum, w) => sum + Math.max(0, Number(workerCounts[w.id]) || 0), 0),
    [activeWorkers, workerCounts]
  );

  const handleDistributeEvenly = () => {
    if (activeWorkers.length === 0 || candidateRecords.length === 0) return;
    const total = candidateRecords.length;
    const base = Math.floor(total / activeWorkers.length);
    const remainder = total % activeWorkers.length;
    const next: Record<string, number> = {};
    activeWorkers.forEach((w, idx) => {
      next[w.id] = base + (idx < remainder ? 1 : 0);
    });
    setWorkerCounts(next);
  };

  const handleCreateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);

    const distribution = activeWorkers
      .map((w) => ({
        worker: w,
        count: Math.max(0, Math.floor(Number(workerCounts[w.id]) || 0)),
      }))
      .filter((item) => item.count > 0);

    if (candidateRecords.length === 0) {
      setNotice({ type: 'error', message: 'No synchronized posts available to assign.' });
      return;
    }
    if (distribution.length === 0) {
      setNotice({ type: 'error', message: 'Assign at least 1 post to at least one active worker.' });
      return;
    }
    if (!allowMultiAssign && totalAllocated > candidateRecords.length) {
      setNotice({
        type: 'error',
        message: `You allocated ${totalAllocated} posts, but only ${candidateRecords.length} posts are selected. Reduce counts or enable multi-worker assignment.`,
      });
      return;
    }

    setCreating(true);
    try {
      const res = await createDailyBatchWithAssignments({
        name: batchName,
        batchDate,
        records: candidateRecords,
        distribution,
        allowMultiAssign,
      });
      setSelectedBatchId(res.batchId);
      setWorkerCounts({});
      setNotice({
        type: 'success',
        message: `Created "${batchName}" with ${res.assignedCount} assigned posts across ${distribution.length} worker${distribution.length === 1 ? '' : 's'}.`,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to create daily batch.',
      });
    } finally {
      setCreating(false);
    }
  };

  const selectedBatch = useMemo(
    () => batches.find((b) => b.id === selectedBatchId) || batches[0] || null,
    [batches, selectedBatchId]
  );

  const selectedBatchAssignments = useMemo(() => {
    if (!selectedBatch) return [];
    return assignments
      .filter((a) => a.batchId === selectedBatch.id)
      .sort((a, b) => a.workerName.localeCompare(b.workerName) || a.sequenceNumber - b.sequenceNumber);
  }, [assignments, selectedBatch]);

  const confirmDeleteBatch = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const related = assignments.filter((a) => a.batchId === deleteTarget.id);
      await adminDeleteBatch(deleteTarget.id, related);
      setDeleteTarget(null);
      setNotice({ type: 'success', message: `Deleted batch "${deleteTarget.name}".` });
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to delete batch.',
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-xl font-semibold text-slate-900">Daily Batches &amp; Task Distribution</h2>
        <p className="text-sm text-slate-500 mt-1">
          Build daily 40-post batches from synchronized spreadsheet records and configure exact post counts per worker.
        </p>
      </div>

      {notice && (
        <div
          className={`p-4 rounded-xl border text-sm flex items-start gap-3 ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          )}
          <div>{notice.message}</div>
        </div>
      )}

      {/* Batch Creator Form */}
      <form onSubmit={handleCreateBatch} className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-4 border-b border-slate-100">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Create New Daily Batch</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Unassigned synchronized posts ready: <span className="font-mono font-semibold text-slate-800">{availableRecords.length}</span> · Total synced: <span className="font-mono text-slate-700">{records.length}</span>
            </p>
          </div>
          {records.length === 0 && (
            <button
              type="button"
              onClick={onNavigateToSheets}
              className="text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
            >
              Sync Google Sheet First
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label htmlFor="batch-date" className="block text-xs font-medium text-slate-600 mb-1.5">
              Batch Date
            </label>
            <input
              id="batch-date"
              type="date"
              value={batchDate}
              onChange={(e) => {
                setBatchDate(e.target.value);
                setBatchName(`Daily Batch — ${e.target.value}`);
              }}
              required
              className="w-full h-10 px-3 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
          <div>
            <label htmlFor="batch-name" className="block text-xs font-medium text-slate-600 mb-1.5">
              Batch Name
            </label>
            <input
              id="batch-name"
              type="text"
              value={batchName}
              onChange={(e) => setBatchName(e.target.value)}
              required
              maxLength={160}
              className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
          <div>
            <label htmlFor="batch-size" className="block text-xs font-medium text-slate-600 mb-1.5">
              Posts to Include (Default 40)
            </label>
            <input
              id="batch-size"
              type="number"
              min={1}
              max={500}
              value={postCountToTake}
              onChange={(e) => setPostCountToTake(Math.max(1, Number(e.target.value) || 1))}
              className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-6 text-sm text-slate-700">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={includeAlreadyBatched}
              onChange={(e) => setIncludeAlreadyBatched(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-blue-600"
            />
            Include posts already used in earlier batches
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={allowMultiAssign}
              onChange={(e) => setAllowMultiAssign(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-blue-600"
            />
            Allow assigning the same post to multiple workers
          </label>
        </div>

        {/* Worker Assignment Distribution Configurator */}
        <div className="space-y-3 pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-slate-900">Worker Distribution</h4>
              <p className="text-xs text-slate-500">
                Selected pool: <span className="font-mono font-medium text-slate-800">{candidateRecords.length}</span> posts · Allocated:{' '}
                <span
                  className={`font-mono font-semibold ${
                    !allowMultiAssign && totalAllocated > candidateRecords.length
                      ? 'text-red-600'
                      : 'text-blue-700'
                  }`}
                >
                  {totalAllocated}
                </span>{' '}
                posts
                {!allowMultiAssign && candidateRecords.length >= totalAllocated && (
                  <span> · Unallocated: {candidateRecords.length - totalAllocated}</span>
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={handleDistributeEvenly}
              disabled={activeWorkers.length === 0 || candidateRecords.length === 0}
              className="h-8 px-3 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              Distribute Evenly ({candidateRecords.length} / {activeWorkers.length || 1})
            </button>
          </div>

          {activeWorkers.length === 0 ? (
            <div className="p-5 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-600 flex items-center justify-between">
              <span>Add at least one active worker to distribute posts.</span>
              <button
                type="button"
                onClick={onNavigateToWorkers}
                className="text-xs font-medium text-blue-600 hover:text-blue-700"
              >
                Go to Worker Management
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {activeWorkers.map((w) => {
                const count = workerCounts[w.id] ?? 0;
                return (
                  <div
                    key={w.id}
                    className={`p-3.5 rounded-lg border flex items-center justify-between gap-3 ${
                      count > 0 ? 'border-blue-300 bg-blue-50/40' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 truncate">{w.name}</div>
                      <div className="text-xs text-slate-500 truncate">{w.email}</div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <input
                        type="number"
                        min={0}
                        max={500}
                        value={count}
                        onChange={(e) =>
                          setWorkerCounts((prev) => ({
                            ...prev,
                            [w.id]: Math.max(0, Number(e.target.value) || 0),
                          }))
                        }
                        aria-label={`Posts for ${w.name}`}
                        className="w-16 h-9 px-2 text-right font-mono tabular-nums text-sm bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-600"
                      />
                      <span className="text-xs text-slate-500">posts</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="pt-2 flex justify-end">
          <button
            type="submit"
            disabled={creating || candidateRecords.length === 0 || totalAllocated === 0}
            className="h-10 px-5 inline-flex items-center gap-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors"
          >
            <Plus className="w-4 h-4" />
            {creating ? 'Creating Batch & Assigning...' : 'Create Daily Batch'}
          </button>
        </div>
      </form>

      {/* Batches List & Live Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Batch Directory */}
        <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900">All Daily Batches</h3>
          </div>
          {batches.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No daily batches created yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {batches.map((b) => {
                const bAsgs = assignments.filter((a) => a.batchId === b.id);
                const completed = bAsgs.filter((a) => a.status === 'completed').length;
                const errors = bAsgs.filter((a) => a.status === 'error').length;
                const pct = bAsgs.length > 0 ? Math.round((completed / bAsgs.length) * 100) : 0;
                const isSelected = selectedBatch?.id === b.id;

                return (
                  <div
                    key={b.id}
                    onClick={() => setSelectedBatchId(b.id)}
                    className={`p-4 cursor-pointer transition-colors ${
                      isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 truncate">{b.name}</div>
                        <div className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                          {b.batchDate} · {bAsgs.length} assigned · {b.workerCount} workers
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteTarget(b);
                        }}
                        title="Delete batch"
                        className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="mt-3 flex items-center gap-3">
                      <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-emerald-600" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="text-xs font-mono tabular-nums text-slate-700">
                        {completed}/{bAsgs.length} ({pct}%)
                      </span>
                    </div>
                    {errors > 0 && (
                      <div className="mt-1.5 text-xs text-red-600 font-medium">
                        {errors} task{errors === 1 ? '' : 's'} flagged with errors
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right: Selected Batch Task Inspector */}
        <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                {selectedBatch ? selectedBatch.name : 'Batch Assignments'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {selectedBatch
                  ? `${selectedBatchAssignments.length} assigned tasks · Multi-assign ${
                      selectedBatch.allowMultiAssign ? 'enabled' : 'disabled'
                    }`
                  : 'Select a batch on the left to inspect worker assignments.'}
              </p>
            </div>
          </div>

          {!selectedBatch || selectedBatchAssignments.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No assignments to inspect.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 z-10">
                  <tr className="text-xs font-medium text-slate-500">
                    <th className="py-2.5 px-4">Step</th>
                    <th className="py-2.5 px-3">Image</th>
                    <th className="py-2.5 px-3">Post ID</th>
                    <th className="py-2.5 px-3">Worker</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {selectedBatchAssignments.map((asg) => (
                    <tr key={asg.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600">
                        #{asg.sequenceNumber}
                      </td>
                      <td className="py-2.5 px-3">
                        <SecureDriveImage
                          driveFileId={asg.driveFileId}
                          imageRaw={asg.imageRaw}
                          imageStatus={asg.imageStatus}
                          imageError={asg.imageError}
                          postId={asg.postId}
                          compact
                        />
                      </td>
                      <td className="py-2.5 px-3 font-mono text-xs text-slate-900">
                        {asg.postId}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-slate-700 whitespace-nowrap">
                        {asg.workerName}
                      </td>
                      <td className="py-2.5 px-3 text-xs whitespace-nowrap">
                        <span
                          className={`font-medium ${
                            asg.status === 'completed'
                              ? 'text-emerald-700'
                              : asg.status === 'error'
                              ? 'text-red-600'
                              : 'text-slate-600'
                          }`}
                        >
                          {asg.status === 'completed'
                            ? 'Completed'
                            : asg.status === 'error'
                            ? 'Error'
                            : 'Waiting'}
                        </span>
                        {asg.errorNote && (
                          <div className="text-[11px] text-red-600 max-w-[180px] truncate" title={asg.errorNote}>
                            {asg.errorNote}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        {asg.status !== 'waiting' && (
                          <button
                            type="button"
                            onClick={() => void adminReopenAssignment(asg.id)}
                            title="Reopen task as waiting"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Reopen
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900">Delete Daily Batch?</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              This will permanently remove <strong>{deleteTarget.name}</strong> and all of its worker task assignments. Your original Google Sheet will not be affected.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
                className="h-9 px-4 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void confirmDeleteBatch()}
                disabled={deleting}
                className="h-9 px-4 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Delete Batch'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
