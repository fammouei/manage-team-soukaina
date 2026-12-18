import React, { useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Trash2, UserPlus } from 'lucide-react';
import {
  createWorker,
  deleteWorkerRecord,
  updateWorkerProfile,
} from '../../lib/firestoreService';
import type { TaskAssignment, Worker } from '../../types';

interface AdminWorkerManagerProps {
  workers: Worker[];
  assignments: TaskAssignment[];
}

export const AdminWorkerManager: React.FC<AdminWorkerManagerProps> = ({
  workers,
  assignments,
}) => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Worker | null>(null);
  const [deleting, setDeleting] = useState(false);

  const workerStats = useMemo(() => {
    const map = new Map<string, { assigned: number; completed: number; errors: number }>();
    for (const a of assignments) {
      const cur = map.get(a.workerId) || { assigned: 0, completed: 0, errors: 0 };
      cur.assigned += 1;
      if (a.status === 'completed') cur.completed += 1;
      if (a.status === 'error') cur.errors += 1;
      map.set(a.workerId, cur);
    }
    return map;
  }, [assignments]);

  const handleAddWorker = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setSubmitting(true);
    try {
      const created = await createWorker(name, email);
      setName('');
      setEmail('');
      setNotice({
        type: 'success',
        message: `Added ${created.name} (${created.email}). They can now sign in with Google to access their assigned posts.`,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to add worker.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (worker: Worker) => {
    setNotice(null);
    try {
      await updateWorkerProfile(worker.id, { active: !worker.active });
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update worker status.',
      });
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteWorkerRecord(deleteTarget.id);
      setDeleteTarget(null);
      setNotice({ type: 'success', message: `Removed ${deleteTarget.name} from the roster.` });
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to remove worker.',
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-slate-900">Worker Management</h2>
        <p className="text-sm text-slate-500 mt-1">
          Register workers by Google email so you can distribute daily batches to them. Workers only see their own assigned posts and never gain access to your spreadsheet or Drive.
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

      {/* Add Worker Form */}
      <form
        onSubmit={handleAddWorker}
        className="bg-white border border-slate-200 rounded-xl p-6"
      >
        <h3 className="text-base font-semibold text-slate-900 mb-4">Add Worker Account</h3>
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
          <div className="md:col-span-4">
            <label htmlFor="worker-name" className="block text-xs font-medium text-slate-600 mb-1.5">
              Worker Display Name
            </label>
            <input
              id="worker-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Worker 01"
              required
              maxLength={120}
              className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
          <div className="md:col-span-5">
            <label htmlFor="worker-email" className="block text-xs font-medium text-slate-600 mb-1.5">
              Worker Google Email
            </label>
            <input
              id="worker-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="worker01@gmail.com"
              required
              maxLength={254}
              className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
          <div className="md:col-span-3">
            <button
              type="submit"
              disabled={submitting}
              className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <UserPlus className="w-4 h-4" />
              {submitting ? 'Adding...' : 'Add Worker'}
            </button>
          </div>
        </div>
      </form>

      {/* Workers Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="text-base font-semibold text-slate-900">
            Registered Workers ({workers.length})
          </h3>
        </div>
        {workers.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No workers registered yet. Add your first worker above.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Worker Name</th>
                  <th className="py-3 px-4">Google Email</th>
                  <th className="py-3 px-4">Sign-In Status</th>
                  <th className="py-3 px-4 text-right">Total Assigned</th>
                  <th className="py-3 px-4 text-right">Completed</th>
                  <th className="py-3 px-4">Availability</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {workers.map((w) => {
                  const st = workerStats.get(w.id) || { assigned: 0, completed: 0, errors: 0 };
                  return (
                    <tr key={w.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-5 font-medium text-slate-900 whitespace-nowrap">
                        {w.name}
                      </td>
                      <td className="py-3 px-4 text-slate-600">{w.email}</td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        <span className={w.authUid ? 'text-emerald-700 font-medium' : 'text-slate-500'}>
                          {w.authUid ? 'Account Linked' : 'Awaiting First Sign-In'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                        {st.assigned}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                        {st.completed}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => void handleToggleActive(w)}
                          className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors ${
                            w.active
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                              : 'border-slate-200 bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          {w.active ? 'Active' : 'Inactive'}
                        </button>
                      </td>
                      <td className="py-3 px-5 text-right">
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(w)}
                          title={`Remove ${w.name}`}
                          className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900">Remove Worker?</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Remove <strong>{deleteTarget.name}</strong> ({deleteTarget.email}) from the active worker roster? Existing completion history will be preserved.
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
                onClick={() => void confirmDelete()}
                disabled={deleting}
                className="h-9 px-4 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-50"
              >
                {deleting ? 'Removing...' : 'Remove Worker'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
