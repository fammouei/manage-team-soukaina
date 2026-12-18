import React, { useMemo, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { SecureDriveImage } from '../SecureDriveImage';
import type { SheetRecord } from '../../types';

interface AdminSyncedPoolProps {
  records: SheetRecord[];
  googleConnected: boolean;
  syncing: boolean;
  onSyncNow: () => void;
  onOpenSettings: () => void;
}

type PoolFilter = 'all' | 'available' | 'batched' | 'image_issue' | 'empty_comment';

export const AdminSyncedPool: React.FC<AdminSyncedPoolProps> = ({
  records,
  googleConnected,
  syncing,
  onSyncNow,
  onOpenSettings,
}) => {
  const [filter, setFilter] = useState<PoolFilter>('all');
  const [queryText, setQueryText] = useState('');

  const filteredRecords = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    return records.filter((rec) => {
      if (filter === 'available' && rec.usedInBatchId) return false;
      if (filter === 'batched' && !rec.usedInBatchId) return false;
      if (filter === 'image_issue' && rec.imageStatus !== 'error' && rec.imageStatus !== 'missing') return false;
      if (filter === 'empty_comment' && !rec.commentMissing) return false;
      if (q) {
        return (
          rec.sheetRowId.toLowerCase().includes(q) ||
          rec.comment.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [records, filter, queryText]);

  const counts = useMemo(
    () => ({
      all: records.length,
      available: records.filter((r) => !r.usedInBatchId).length,
      batched: records.filter((r) => Boolean(r.usedInBatchId)).length,
      image_issue: records.filter((r) => r.imageStatus === 'error' || r.imageStatus === 'missing').length,
      empty_comment: records.filter((r) => r.commentMissing).length,
    }),
    [records]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">Synchronized Posts Pool</h2>
          <p className="text-sm text-slate-500 mt-1">
            Records synced from Google Sheets containing strictly internal ID, original Drive image, and exact comment text.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          {!googleConnected ? (
            <button
              type="button"
              onClick={onOpenSettings}
              className="h-9 px-4 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap"
            >
              Connect Google Sheets
            </button>
          ) : (
            <button
              type="button"
              onClick={onSyncNow}
              disabled={syncing}
              className="h-9 px-4 inline-flex items-center gap-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing...' : 'Sync Now'}
            </button>
          )}
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {(
            [
              ['all', `All (${counts.all})`],
              ['available', `Unassigned (${counts.available})`],
              ['batched', `In Batch (${counts.batched})`],
              ['image_issue', `Image Issues (${counts.image_issue})`],
              ['empty_comment', `Empty Comment (${counts.empty_comment})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                filter === key
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative w-full lg:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="Search by ID or comment..."
            className="w-full h-9 pl-9 pr-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
          />
        </div>
      </div>

      {/* Records Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {records.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm text-slate-600">
              No spreadsheet records have been synchronized yet.
            </p>
            <button
              type="button"
              onClick={onOpenSettings}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
            >
              Configure Google Sheets &amp; Sync
            </button>
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No synchronized posts match the current filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Row / ID</th>
                  <th className="py-3 px-4">Original Image</th>
                  <th className="py-3 px-4">Comment Text</th>
                  <th className="py-3 px-4">Image Status</th>
                  <th className="py-3 px-5">Batch Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm align-top">
                {filteredRecords.map((rec) => (
                  <tr key={rec.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3 px-5 whitespace-nowrap">
                      <div className="font-mono tabular-nums font-medium text-slate-900">
                        {rec.sheetRowId}
                      </div>
                      <div className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                        Row {rec.rowNumber}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <SecureDriveImage
                        driveFileId={rec.driveFileId}
                        imageRaw={rec.imageRaw}
                        imageStatus={rec.imageStatus}
                        imageError={rec.imageError}
                        postId={rec.sheetRowId}
                        compact
                      />
                    </td>
                    <td className="py-3 px-4 max-w-md">
                      {rec.commentMissing ? (
                        <span className="text-xs text-amber-700">Empty comment cell</span>
                      ) : (
                        <p className="text-sm text-slate-700 line-clamp-3 whitespace-pre-wrap">
                          {rec.comment}
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div
                        className={`text-xs font-medium ${
                          rec.imageStatus === 'cached' || rec.imageStatus === 'external_url'
                            ? 'text-emerald-700'
                            : rec.imageStatus === 'missing'
                            ? 'text-amber-700'
                            : 'text-red-600'
                        }`}
                      >
                        {rec.imageStatus === 'cached'
                          ? 'Drive Cached'
                          : rec.imageStatus === 'external_url'
                          ? 'HTTPS Image'
                          : rec.imageStatus === 'missing'
                          ? 'Missing Image'
                          : 'Retrieval Error'}
                      </div>
                      {rec.imageError && (
                        <p className="text-xs text-red-600 max-w-xs whitespace-normal mt-0.5">
                          {rec.imageError}
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-5 whitespace-nowrap text-xs">
                      {rec.usedInBatchId ? (
                        <span className="text-slate-700 font-mono">{rec.usedInBatchId}</span>
                      ) : (
                        <span className="text-blue-700 font-medium">Available</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
