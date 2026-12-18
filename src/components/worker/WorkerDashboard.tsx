import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  LayoutDashboard,
  LogOut,
} from 'lucide-react';
import {
  completeAssignedTask,
  flagAssignmentError,
  subscribeWorkerAssignments,
} from '../../lib/firestoreService';
import { getTodayDateString } from '../../lib/validation';
import { SecureDriveImage } from '../SecureDriveImage';
import type { TaskAssignment, UserProfile, Worker } from '../../types';

interface WorkerDashboardProps {
  profile: UserProfile;
  workerRecord: Worker | null;
  isAdmin: boolean;
  onLogout: () => Promise<void>;
  onSwitchToAdmin?: () => void;
}

export const WorkerDashboard: React.FC<WorkerDashboardProps> = ({
  profile,
  workerRecord,
  isAdmin,
  onLogout,
  onSwitchToAdmin,
}) => {
  const [allAssignments, setAllAssignments] = useState<TaskAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedDate, setSelectedDate] = useState<string>(getTodayDateString());
  const [currentIndex, setCurrentIndex] = useState<number>(0);

  const [completing, setCompleting] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const hasAutoResumedRef = useRef(false);

  const displayName = workerRecord?.name || profile.displayName;
  const todayDate = getTodayDateString();

  // Subscribe strictly to THIS worker's assignments (enforced by Firestore Security Rules)
  useEffect(() => {
    setLoading(true);
    const unsub = subscribeWorkerAssignments(profile.email, (items) => {
      setAllAssignments(items);
      setLoading(false);
    });
    return unsub;
  }, [profile.email]);

  const availableDates = useMemo(() => {
    const dates = new Set<string>();
    allAssignments.forEach((a) => dates.add(a.batchDate));
    return Array.from(dates).sort((a, b) => b.localeCompare(a));
  }, [allAssignments]);

  // If today has no assignments yet, smoothly select the most recent assigned batch date
  useEffect(() => {
    if (availableDates.length === 0) return;
    if (!availableDates.includes(selectedDate)) {
      if (availableDates.includes(todayDate)) {
        setSelectedDate(todayDate);
      } else {
        setSelectedDate(availableDates[0]);
      }
      hasAutoResumedRef.current = false;
    }
  }, [availableDates, selectedDate, todayDate]);

  const activeTasks = useMemo(() => {
    return allAssignments
      .filter((a) => a.batchDate === selectedDate)
      .sort((a, b) => a.sequenceNumber - b.sequenceNumber || a.id.localeCompare(b.id));
  }, [allAssignments, selectedDate]);

  // Resume automatically from the first unfinished task upon sign-in or date change
  useEffect(() => {
    if (activeTasks.length === 0) {
      setCurrentIndex(0);
      return;
    }
    if (!hasAutoResumedRef.current) {
      const firstUnfinished = activeTasks.findIndex((t) => t.status !== 'completed');
      setCurrentIndex(firstUnfinished >= 0 ? firstUnfinished : 0);
      hasAutoResumedRef.current = true;
    } else if (currentIndex >= activeTasks.length) {
      setCurrentIndex(activeTasks.length - 1);
    }
  }, [activeTasks, currentIndex]);

  const stats = useMemo(() => {
    const total = activeTasks.length;
    const completed = activeTasks.filter((t) => t.status === 'completed').length;
    const errors = activeTasks.filter((t) => t.status === 'error').length;
    const remaining = Math.max(0, total - completed);
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
    return { total, completed, remaining, errors, pct };
  }, [activeTasks]);

  const currentTask: TaskAssignment | null = activeTasks[currentIndex] || null;

  const goPrev = useCallback(() => {
    setActionError(null);
    setCurrentIndex((idx) => Math.max(0, idx - 1));
  }, []);

  const goNext = useCallback(() => {
    setActionError(null);
    setCurrentIndex((idx) => Math.min(Math.max(0, activeTasks.length - 1), idx + 1));
  }, [activeTasks.length]);

  // Keyboard navigation for fast workflow (ArrowLeft / ArrowRight)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') goPrev();
      if (e.key === 'ArrowRight') goNext();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goPrev, goNext]);

  const handleMarkCompleted = async () => {
    if (!currentTask || currentTask.status === 'completed' || completing) return;
    setCompleting(true);
    setActionError(null);
    try {
      await completeAssignedTask(currentTask);
      // Automatically advance to the next unfinished task
      const nextUnfinishedAfter = activeTasks.findIndex(
        (t, idx) => idx > currentIndex && t.status !== 'completed'
      );
      if (nextUnfinishedAfter >= 0) {
        setCurrentIndex(nextUnfinishedAfter);
      } else {
        const anyUnfinished = activeTasks.findIndex(
          (t, idx) => idx !== currentIndex && t.status !== 'completed'
        );
        if (anyUnfinished >= 0) {
          setCurrentIndex(anyUnfinished);
        }
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to save task completion. Please try again.'
      );
    } finally {
      setCompleting(false);
    }
  };

  const handleImageErrorCallback = useCallback(
    (reason: string) => {
      if (!currentTask) return;
      if (currentTask.status === 'waiting') {
        void flagAssignmentError(currentTask, reason).catch(() => {});
      }
    },
    [currentTask]
  );

  const handleCopyComment = async () => {
    if (!currentTask?.comment) return;
    try {
      await navigator.clipboard.writeText(currentTask.comment);
      setCopiedId(currentTask.id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Clipboard API may be restricted in some iframe contexts
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar (3-zone contract) */}
      <header className="bg-white border-b border-slate-200 px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
        <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          FAHD WORKFLOW
        </span>

        <div className="hidden sm:flex items-center gap-3 text-xs text-slate-600 min-w-0">
          <span className="font-semibold text-slate-900 truncate">{displayName}</span>
          <span aria-hidden="true" className="text-slate-300">·</span>
          <span className="font-mono tabular-nums whitespace-nowrap">{selectedDate}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isAdmin && onSwitchToAdmin && (
            <button
              type="button"
              onClick={onSwitchToAdmin}
              className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors whitespace-nowrap"
            >
              <LayoutDashboard className="w-3.5 h-3.5" />
              Admin Console
            </button>
          )}
          <button
            type="button"
            onClick={() => void onLogout()}
            className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 sm:px-6 py-5 sm:py-6 space-y-5">
        {/* Top Worker Progress Summary */}
        <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <h1 className="text-lg font-semibold text-slate-900">{displayName}</h1>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5">
                <span className="font-mono tabular-nums">Date: {selectedDate}</span>
                {availableDates.length > 1 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <select
                      aria-label="Select task date"
                      value={selectedDate}
                      onChange={(e) => {
                        setSelectedDate(e.target.value);
                        hasAutoResumedRef.current = false;
                      }}
                      className="text-xs font-mono text-blue-700 bg-slate-50 border border-slate-200 rounded px-2 py-0.5 focus:outline-none focus:border-blue-600"
                    >
                      {availableDates.map((d) => (
                        <option key={d} value={d}>
                          {d === todayDate ? `${d} (Today)` : d}
                        </option>
                      ))}
                    </select>
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-4 gap-3 sm:gap-6 text-left sm:text-right">
              <div>
                <div className="text-[11px] text-slate-500">Assigned</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                  {stats.total}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Completed</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-emerald-700">
                  {stats.completed}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Remaining</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                  {stats.remaining}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Progress</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-blue-700">
                  {stats.pct}%
                </div>
              </div>
            </div>
          </div>

          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-600 transition-all duration-300"
              style={{ width: `${stats.pct}%` }}
            />
          </div>
        </section>

        {loading ? (
          <div className="bg-white border border-slate-200 rounded-xl p-12 flex flex-col items-center justify-center gap-3">
            <div className="w-7 h-7 border-2 border-slate-200 border-t-blue-600 rounded-full animate-spin" />
            <p className="text-sm text-slate-500">Loading your assigned posts...</p>
          </div>
        ) : activeTasks.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-2">
            <h2 className="text-base font-semibold text-slate-900">No Assigned Posts Yet</h2>
            <p className="text-sm text-slate-600 max-w-md mx-auto">
              You currently have no tasks assigned to <span className="font-mono text-slate-800">{profile.email}</span>. Once the administrator distributes today&apos;s batch, your numbered tasks will appear here automatically.
            </p>
          </div>
        ) : (
          <>
            {/* Numbered Step Workflow Navigation (1 ... 40) */}
            <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-700">
                  Task Steps ({activeTasks.length})
                </div>
                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600" aria-hidden="true" />
                    Completed
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-blue-600" aria-hidden="true" />
                    Current
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-slate-200 border border-slate-300" aria-hidden="true" />
                    Waiting
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-red-600" aria-hidden="true" />
                    Error
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-5 sm:grid-cols-10 lg:grid-cols-20 gap-1.5">
                {activeTasks.map((task, idx) => {
                  const isCurrent = idx === currentIndex;
                  const isCompleted = task.status === 'completed';
                  const isError = task.status === 'error';

                  let styleClass =
                    'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200';
                  let stateLabel = 'Waiting';

                  if (isCurrent) {
                    styleClass =
                      'bg-blue-600 text-white border-blue-700 ring-2 ring-blue-600/25 font-semibold';
                    stateLabel = isCompleted
                      ? 'Current (Completed)'
                      : isError
                      ? 'Current (Error)'
                      : 'Current Task';
                  } else if (isCompleted) {
                    styleClass =
                      'bg-emerald-600 text-white border-emerald-700 hover:bg-emerald-700';
                    stateLabel = 'Completed';
                  } else if (isError) {
                    styleClass = 'bg-red-600 text-white border-red-700 hover:bg-red-700';
                    stateLabel = 'Error';
                  }

                  return (
                    <button
                      key={task.id}
                      type="button"
                      onClick={() => {
                        setActionError(null);
                        setCurrentIndex(idx);
                      }}
                      aria-label={`Post ${idx + 1}, ${stateLabel}`}
                      aria-current={isCurrent ? 'step' : undefined}
                      className={`h-10 min-w-[40px] rounded-lg border text-xs font-mono tabular-nums flex items-center justify-center transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 ${styleClass}`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Single-Post Workspace — ONLY Post Number/ID, Original Image, and Exact Comment */}
            {currentTask && (
              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                {/* Post Header (A. Post number and ID) */}
                <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5 text-sm">
                    <span className="font-semibold text-slate-900 font-mono tabular-nums">
                      Post #{currentIndex + 1} of {activeTasks.length}
                    </span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="font-mono text-xs text-slate-600">
                      ID: {currentTask.postId}
                    </span>
                  </div>

                  <div className="text-xs font-medium flex items-center gap-1.5">
                    {currentTask.status === 'completed' ? (
                      <span className="inline-flex items-center gap-1.5 text-emerald-700">
                        <CheckCircle2 className="w-4 h-4" />
                        Completed
                      </span>
                    ) : currentTask.status === 'error' ? (
                      <span className="inline-flex items-center gap-1.5 text-red-600">
                        <AlertTriangle className="w-4 h-4" />
                        Image Error Reported
                      </span>
                    ) : (
                      <span className="text-blue-700">In Progress</span>
                    )}
                  </div>
                </div>

                {/* Main Split: Large Original Image (Left) + Exact Original Comment & Controls (Right) */}
                <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
                  {/* B. Original Image from Google Drive */}
                  <div className="lg:col-span-7 p-5 sm:p-6 bg-slate-50/40">
                    <div className="text-xs font-medium text-slate-500 mb-3">Original Image</div>
                    <SecureDriveImage
                      key={currentTask.id}
                      driveFileId={currentTask.driveFileId}
                      imageRaw={currentTask.imageRaw}
                      imageStatus={currentTask.imageStatus}
                      imageError={currentTask.imageError}
                      assignmentId={currentTask.id}
                      postId={currentTask.postId}
                      onImageLoadError={handleImageErrorCallback}
                    />
                  </div>

                  {/* C. Exact Original Comment + D. Navigation + E. Mark as Completed */}
                  <div className="lg:col-span-5 p-5 sm:p-6 flex flex-col justify-between gap-6">
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="text-xs font-medium text-slate-500">Comment</h2>
                        {currentTask.comment && (
                          <button
                            type="button"
                            onClick={() => void handleCopyComment()}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                          >
                            {copiedId === currentTask.id ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                Copy Comment
                              </>
                            )}
                          </button>
                        )}
                      </div>

                      <div className="p-4 sm:p-5 rounded-xl bg-slate-50 border border-slate-200 min-h-[220px]">
                        {currentTask.comment ? (
                          <p className="text-base text-slate-900 leading-relaxed whitespace-pre-wrap break-words">
                            {currentTask.comment}
                          </p>
                        ) : (
                          <p className="text-sm text-amber-700">
                            No comment text was provided for this post in the spreadsheet.
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="space-y-4 pt-2 border-t border-slate-100">
                      {actionError && (
                        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                          {actionError}
                        </div>
                      )}

                      {/* E. Completion Button */}
                      {currentTask.status === 'completed' ? (
                        <div className="h-12 px-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-semibold flex items-center justify-center gap-2">
                          <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                          Task Completed
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleMarkCompleted()}
                          disabled={completing}
                          className="w-full h-12 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-5 h-5" />
                          {completing ? 'Saving Completion...' : 'Mark as Completed'}
                        </button>
                      )}

                      {/* D. Previous / Next Navigation */}
                      <div className="grid grid-cols-2 gap-3">
                        <button
                          type="button"
                          onClick={goPrev}
                          disabled={currentIndex === 0}
                          className="h-11 px-4 inline-flex items-center justify-center gap-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 disabled:opacity-40 transition-colors whitespace-nowrap"
                        >
                          <ChevronLeft className="w-4 h-4" />
                          Previous Post
                        </button>
                        <button
                          type="button"
                          onClick={goNext}
                          disabled={currentIndex >= activeTasks.length - 1}
                          className="h-11 px-4 inline-flex items-center justify-center gap-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 disabled:opacity-40 transition-colors whitespace-nowrap"
                        >
                          Next Post
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
};
