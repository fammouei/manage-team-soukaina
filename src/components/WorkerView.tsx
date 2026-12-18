import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  Link2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
} from 'lucide-react';
import {
  fetchWorkerDashboard,
  generateWorkerPostHtml,
  saveWorkerPostLink,
  updateWorkerPostState,
  type DailyAssignedPost,
  type WorkerDashboardPayload,
} from '../lib/workflowApi';
import { buildOptimizedArticleHtml } from '../lib/articleHtmlBuilder';
import { PublicDriveImage } from './PublicDriveImage';

interface WorkerViewProps {
  /** Worker's private unguessable link token (?w=<token>) */
  workerToken: string;
  /** Only provided when an Admin opens a preview inside the Admin Panel; strictly hidden for worker links */
  onBackToAdmin?: () => void;
}

function getDateStringInTimezone(timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value || '';
    const m = parts.find((p) => p.type === 'month')?.value || '';
    const d = parts.find((p) => p.type === 'day')?.value || '';
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // fallback below
  }
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

async function copyTextToClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Fallback for browsers/iframes where async clipboard activation expires
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    document.execCommand('copy');
  } finally {
    document.body.removeChild(textarea);
  }
}

export const WorkerView: React.FC<WorkerViewProps> = ({ workerToken, onBackToAdmin }) => {
  const [data, setData] = useState<WorkerDashboardPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeStep, setActiveStep] = useState<'links' | 'posting'>('links');
  const [urlIndex, setUrlIndex] = useState<number>(0);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [savingStepKey, setSavingStepKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [generatedHtmlByPostKey, setGeneratedHtmlByPostKey] = useState<Record<string, string>>({});
  const [generatedTitleByPostKey, setGeneratedTitleByPostKey] = useState<Record<string, string>>({});
  const [generatingHtmlForKey, setGeneratingHtmlForKey] = useState<string | null>(null);
  const [bulkGeneratingHtml, setBulkGeneratingHtml] = useState<boolean>(false);
  const [bulkHtmlProgress, setBulkHtmlProgress] = useState<{
    done: number;
    total: number;
    failed: number;
  } | null>(null);
  const [bulkHtmlSummary, setBulkHtmlSummary] = useState<string | null>(null);
  const [bulkActivePostKeys, setBulkActivePostKeys] = useState<Record<string, boolean>>({});
  const [bulkQueuedPostKeys, setBulkQueuedPostKeys] = useState<Record<string, boolean>>({});
  const [copyingHtmlForKey, setCopyingHtmlForKey] = useState<string | null>(null);
  const [copiedHtmlForKey, setCopiedHtmlForKey] = useState<string | null>(null);
  const [copiedTitleForKey, setCopiedTitleForKey] = useState<string | null>(null);
  const [htmlError, setHtmlError] = useState<string | null>(null);
  const [linkInput, setLinkInput] = useState<string>('');
  const [savingLink, setSavingLink] = useState<boolean>(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkSavedNotice, setLinkSavedNotice] = useState<string | null>(null);
  const [sheetSyncWarning, setSheetSyncWarning] = useState<string | null>(null);
  const [midnightTargetMs, setMidnightTargetMs] = useState<number>(0);
  const [countdownText, setCountdownText] = useState<string>('');
  const [rolloverBanner, setRolloverBanner] = useState<string | null>(null);

  const activeDateRef = useRef<string>('');
  const hasAutoResumedRef = useRef<boolean>(false);
  const cancelBulkHtmlRef = useRef<boolean>(false);

  const loadDashboard = useCallback(
    async (options?: { silent?: boolean; isRollover?: boolean }) => {
      const silent = options?.silent ?? false;
      const isRollover = options?.isRollover ?? false;
      if (!silent) {
        setLoading(true);
        setLoadError(null);
      }
      try {
        const res = await fetchWorkerDashboard(workerToken);
        const dateChanged = Boolean(activeDateRef.current && activeDateRef.current !== res.date);
        activeDateRef.current = res.date;
        setData(res);

        // Anchor exact midnight countdown to server's msUntilMidnight
        const target = Date.now() + Math.max(1000, res.msUntilMidnight || 60000);
        setMidnightTargetMs(target);
        setCountdownText(formatCountdown(target - Date.now()));

        if (dateChanged || isRollover) {
          hasAutoResumedRef.current = true;
          setUrlIndex(0);
          const firstPending = res.posts.findIndex((p) => !p.validated);
          setCurrentIndex(firstPending >= 0 ? firstPending : 0);
          setActiveStep('links');
          setRolloverBanner(
            `00:00 reached — Today’s ${res.uniquePostCount} brand-new posts (${res.posts.length} steps for ${res.date}) are now loaded.`
          );
          window.setTimeout(() => setRolloverBanner(null), 8000);
        } else if (!hasAutoResumedRef.current && res.posts.length > 0) {
          const seen = new Set<string>();
          const initialListA = res.posts.filter((p) => p.list === 'A');
          const initialUnique: DailyAssignedPost[] = [];
          for (const p of initialListA.length > 0 ? initialListA : res.posts) {
            if (!seen.has(p.postKey)) {
              seen.add(p.postKey);
              initialUnique.push(p);
            }
          }
          const firstMissingLink = initialUnique.findIndex((p) => !p.addedLink);
          setUrlIndex(firstMissingLink >= 0 ? firstMissingLink : 0);
          const firstPending = res.posts.findIndex((p) => !p.validated);
          setCurrentIndex(firstPending >= 0 ? firstPending : 0);
          setActiveStep(firstMissingLink === -1 ? 'posting' : 'links');
          hasAutoResumedRef.current = true;
        }
      } catch (err) {
        if (!silent) {
          setLoadError(
            err instanceof Error ? err.message : 'Unable to load your daily workflow.'
          );
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [workerToken]
  );

  useEffect(() => {
    hasAutoResumedRef.current = false;
    activeDateRef.current = '';
    void loadDashboard();
  }, [loadDashboard]);

  // Automatic 00:00 midnight rollover refresh + live countdown + sleep/wake detection
  useEffect(() => {
    if (!data || !midnightTargetMs) return;

    const msLeft = Math.max(1000, midnightTargetMs - Date.now());

    const rolloverTimer = window.setTimeout(() => {
      void loadDashboard({ silent: false, isRollover: true });
    }, msLeft + 1500);

    const tickInterval = window.setInterval(() => {
      const remaining = midnightTargetMs - Date.now();
      setCountdownText(formatCountdown(remaining));

      const currentTzDate = getDateStringInTimezone(data.timezone);
      if (remaining <= 0 || (activeDateRef.current && currentTzDate !== activeDateRef.current)) {
        window.clearInterval(tickInterval);
        void loadDashboard({ silent: false, isRollover: true });
      }
    }, 1000);

    const handleFocusOrVisible = () => {
      if (document.visibilityState === 'hidden') return;
      const currentTzDate = getDateStringInTimezone(data.timezone);
      if (
        Date.now() >= midnightTargetMs ||
        (activeDateRef.current && currentTzDate !== activeDateRef.current)
      ) {
        void loadDashboard({ silent: false, isRollover: true });
      } else {
        void loadDashboard({ silent: true });
      }
    };

    const liveSyncInterval = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        void loadDashboard({ silent: true });
      }
    }, 25000);

    window.addEventListener('focus', handleFocusOrVisible);
    document.addEventListener('visibilitychange', handleFocusOrVisible);

    return () => {
      window.clearTimeout(rolloverTimer);
      window.clearInterval(tickInterval);
      window.clearInterval(liveSyncInterval);
      window.removeEventListener('focus', handleFocusOrVisible);
      document.removeEventListener('visibilitychange', handleFocusOrVisible);
    };
  }, [data, midnightTargetMs, loadDashboard]);

  const posts = data?.posts || [];
  const safeIndex = Math.min(currentIndex, Math.max(0, posts.length - 1));
  const currentPost: DailyAssignedPost | null = posts[safeIndex] || null;

  const stats = useMemo(() => {
    const total = posts.length;
    const validated = posts.filter((p) => p.validated).length;
    const listA = posts.filter((p) => p.list === 'A');
    const listB = posts.filter((p) => p.list === 'B');
    const listADone = listA.filter((p) => p.validated).length;
    const listBDone = listB.filter((p) => p.validated).length;
    const pct = total > 0 ? Math.round((validated / total) * 100) : 0;

    // Deduplicate by postKey (normally 20 unique posts shared across List A 1->20 & List B 20->1)
    const seenKeys = new Set<string>();
    const uniquePosts: DailyAssignedPost[] = [];
    for (const p of listA.length > 0 ? listA : posts) {
      if (!seenKeys.has(p.postKey)) {
        seenKeys.add(p.postKey);
        uniquePosts.push(p);
      }
    }
    const htmlMissingPosts = uniquePosts.filter(
      (p) => !generatedHtmlByPostKey[p.postKey] && !p.hasGeneratedHtml
    );
    const htmlReadyCount = uniquePosts.length - htmlMissingPosts.length;
    const linksAddedCount = uniquePosts.filter((p) => Boolean(p.addedLink)).length;
    const linksPct =
      uniquePosts.length > 0 ? Math.round((linksAddedCount / uniquePosts.length) * 100) : 0;

    return {
      total,
      validated,
      remaining: Math.max(0, total - validated),
      listA,
      listB,
      listADone,
      listBDone,
      pct,
      isComplete: total > 0 && validated === total,
      uniquePosts,
      htmlReadyCount,
      htmlMissingPosts,
      linksAddedCount,
      linksPct,
      allLinksAdded: uniquePosts.length > 0 && linksAddedCount === uniquePosts.length,
    };
  }, [posts, generatedHtmlByPostKey]);

  const safeUrlIndex = Math.min(urlIndex, Math.max(0, stats.uniquePosts.length - 1));
  const activeUrlPost: DailyAssignedPost | null = stats.uniquePosts[safeUrlIndex] || null;

  useEffect(() => {
    setLinkInput(activeUrlPost?.addedLink || '');
    setLinkError(null);
    setHtmlError(null);
  }, [activeUrlPost?.postKey, activeUrlPost?.addedLink]);

  const handlePrev = useCallback(() => {
    setCurrentIndex((i) => Math.max(0, i - 1));
  }, []);

  const handleNext = useCallback(() => {
    setCurrentIndex((i) => Math.min(Math.max(0, posts.length - 1), i + 1));
  }, [posts.length]);

  const handlePrevUrl = useCallback(() => {
    setUrlIndex((i) => Math.max(0, i - 1));
  }, []);

  const handleNextUrl = useCallback(() => {
    setUrlIndex((i) => Math.min(Math.max(0, stats.uniquePosts.length - 1), i + 1));
  }, [stats.uniquePosts.length]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (activeStep === 'links') {
        if (e.key === 'ArrowLeft') handlePrevUrl();
        if (e.key === 'ArrowRight') handleNextUrl();
      } else {
        if (e.key === 'ArrowLeft') handlePrev();
        if (e.key === 'ArrowRight') handleNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeStep, handlePrev, handleNext, handlePrevUrl, handleNextUrl]);

  const mutatePost = async (action: 'validate' | 'undo') => {
    if (!data || !currentPost || savingStepKey) return;
    setSavingStepKey(currentPost.stepKey);
    setLinkError(null);
    try {
      const pendingLink =
        action === 'validate' ? currentPost.addedLink || undefined : undefined;
      const res = await updateWorkerPostState(workerToken, {
        date: data.date,
        stepKey: currentPost.stepKey,
        action,
        link: pendingLink,
      });

      const updatedMap = new Map((res.updatedPosts || [res.post]).map((u) => [u.stepKey, u]));
      const nextPosts = posts.map((p) => updatedMap.get(p.stepKey) || p);
      setData((prev) =>
        prev
          ? {
              ...prev,
              completedAt: res.completedAt,
              posts: nextPosts,
            }
          : prev
      );

      if (action === 'validate' && res.sheetWrite && !res.sheetWrite.ok && pendingLink) {
        setSheetSyncWarning(
          'Link saved in app, but Google Sheet URL write-back is not active yet. Ask Admin to configure Service Account Editor access.'
        );
      } else if (action === 'validate' && res.sheetWrite?.ok) {
        setSheetSyncWarning(null);
      }

      if (action === 'validate') {
        const nextPendingAfter = nextPosts.findIndex(
          (p, idx) => idx > safeIndex && !p.validated
        );
        if (nextPendingAfter >= 0) {
          setCurrentIndex(nextPendingAfter);
        } else {
          const anyPending = nextPosts.findIndex((p) => !p.validated);
          if (anyPending >= 0) {
            setCurrentIndex(anyPending);
          }
        }
      }
    } catch (err) {
      const code = (err as Error & { code?: string })?.code;
      if (code === 'DAY_ROLLED_OVER') {
        await loadDashboard({ silent: false, isRollover: true });
      } else {
        setLinkError(err instanceof Error ? err.message : 'Unable to save validation.');
      }
    } finally {
      setSavingStepKey(null);
    }
  };

  const handleImageError = useCallback(
    (reason: string) => {
      if (!data || !currentPost || currentPost.validated || currentPost.errorNote === reason) return;
      void updateWorkerPostState(workerToken, {
        date: data.date,
        stepKey: currentPost.stepKey,
        action: 'error',
        errorNote: reason,
      })
        .then((res) => {
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  posts: prev.posts.map((p) => (p.stepKey === res.post.stepKey ? res.post : p)),
                }
              : prev
          );
        })
        .catch(() => {});
    },
    [data, currentPost, workerToken]
  );

  const handleImageSuccess = useCallback(() => {
    if (!data || !currentPost || !currentPost.errorNote) return;
    void updateWorkerPostState(workerToken, {
      date: data.date,
      stepKey: currentPost.stepKey,
      action: 'clear_error',
    })
      .then((res) => {
        setData((prev) =>
          prev
            ? {
                ...prev,
                posts: prev.posts.map((p) => (p.stepKey === res.post.stepKey ? res.post : p)),
              }
            : prev
        );
      })
      .catch(() => {});
  }, [data, currentPost, workerToken]);

  const handleCopyComment = async () => {
    if (!currentPost?.comment) return;
    try {
      await copyTextToClipboard(currentPost.comment);
      setCopiedKey(currentPost.stepKey);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore
    }
  };

  const handleGenerateHtml = async (targetOverride?: DailyAssignedPost) => {
    const target = targetOverride || activeUrlPost || currentPost;
    if (!data || !target || generatingHtmlForKey || bulkGeneratingHtml) return;
    setGeneratingHtmlForKey(target.postKey);
    setHtmlError(null);
    setBulkHtmlSummary(null);
    try {
      const res = await generateWorkerPostHtml(workerToken, {
        date: data.date,
        stepKey: target.stepKey,
      });
      const builtHtml = buildOptimizedArticleHtml(res.article);
      if (!builtHtml.trim()) {
        throw new Error('Generated HTML was empty.');
      }
      const articleTitle = (res.article.finalTitle || '').trim();
      setGeneratedHtmlByPostKey((prev) => ({
        ...prev,
        [target.postKey]: builtHtml,
      }));
      if (articleTitle) {
        setGeneratedTitleByPostKey((prev) => ({
          ...prev,
          [target.postKey]: articleTitle,
        }));
      }
      setData((prev) =>
        prev
          ? {
              ...prev,
              posts: prev.posts.map((p) =>
                p.postKey === target.postKey
                  ? { ...p, hasGeneratedHtml: true, generatedTitle: articleTitle || p.generatedTitle }
                  : p
              ),
            }
          : prev
      );
    } catch (err) {
      const code = (err as Error & { code?: string })?.code;
      if (code === 'DAY_ROLLED_OVER') {
        await loadDashboard({ silent: false, isRollover: true });
      } else {
        setHtmlError(err instanceof Error ? err.message : 'Unable to generate HTML.');
      }
    } finally {
      setGeneratingHtmlForKey(null);
    }
  };

  const handleGenerateAllTodayHtml = async () => {
    if (!data || bulkGeneratingHtml) return;
    const queue = stats.htmlMissingPosts;
    if (queue.length === 0) return;

    cancelBulkHtmlRef.current = false;
    setBulkGeneratingHtml(true);
    setHtmlError(null);
    setBulkHtmlSummary(null);

    const initialQueued: Record<string, boolean> = {};
    for (const item of queue) {
      initialQueued[item.postKey] = true;
    }
    setBulkQueuedPostKeys(initialQueued);
    setBulkActivePostKeys({});

    const targetDate = data.date;
    const total = queue.length;
    let done = 0;
    let failed = 0;
    let firstErrorMessage: string | null = null;
    let rolledOver = false;
    setBulkHtmlProgress({ done: 0, total, failed: 0 });

    let cursor = 0;
    const concurrency = Math.min(3, total);

    const runWorker = async () => {
      while (!cancelBulkHtmlRef.current && !rolledOver) {
        const idx = cursor++;
        if (idx >= queue.length) break;
        const target = queue[idx];

        setBulkActivePostKeys((prev) => ({ ...prev, [target.postKey]: true }));
        try {
          const res = await generateWorkerPostHtml(workerToken, {
            date: targetDate,
            stepKey: target.stepKey,
          });
          const builtHtml = buildOptimizedArticleHtml(res.article);
          if (!builtHtml.trim()) {
            throw new Error('Generated HTML was empty.');
          }
          const articleTitle = (res.article.finalTitle || '').trim();
          setGeneratedHtmlByPostKey((prev) => ({
            ...prev,
            [target.postKey]: builtHtml,
          }));
          if (articleTitle) {
            setGeneratedTitleByPostKey((prev) => ({
              ...prev,
              [target.postKey]: articleTitle,
            }));
          }
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  posts: prev.posts.map((p) =>
                    p.postKey === target.postKey
                      ? { ...p, hasGeneratedHtml: true, generatedTitle: articleTitle || p.generatedTitle }
                      : p
                  ),
                }
              : prev
          );
          done += 1;
        } catch (err) {
          const code = (err as Error & { code?: string })?.code;
          if (code === 'DAY_ROLLED_OVER') {
            rolledOver = true;
            cancelBulkHtmlRef.current = true;
            break;
          }
          failed += 1;
          if (!firstErrorMessage) {
            firstErrorMessage =
              err instanceof Error ? err.message : 'Failed to generate HTML for one or more posts.';
          }
        } finally {
          setBulkActivePostKeys((prev) => {
            if (!prev[target.postKey]) return prev;
            const next = { ...prev };
            delete next[target.postKey];
            return next;
          });
          setBulkQueuedPostKeys((prev) => {
            if (!prev[target.postKey]) return prev;
            const next = { ...prev };
            delete next[target.postKey];
            return next;
          });
        }
        setBulkHtmlProgress({ done, total, failed });
      }
    };

    try {
      await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
      if (rolledOver) {
        await loadDashboard({ silent: false, isRollover: true });
        return;
      }
      if (cancelBulkHtmlRef.current) {
        setBulkHtmlSummary(
          `Stopped — generated ${done}/${total} unique HTMLs. Each finished post now has its own Title + Copy HTML.`
        );
      } else if (failed > 0) {
        setHtmlError(
          `Generated ${done}/${total} HTMLs (${failed} failed${
            firstErrorMessage ? `: ${firstErrorMessage}` : ''
          }). Click Generate All HTML to retry remaining.`
        );
      } else {
        setBulkHtmlSummary(
          `All ${stats.uniquePosts.length} unique HTMLs for today are ready (shared across List A & List B).`
        );
      }
    } finally {
      setBulkGeneratingHtml(false);
      setBulkHtmlProgress(null);
      setBulkActivePostKeys({});
      setBulkQueuedPostKeys({});
    }
  };

  const handleStopBulkHtml = () => {
    cancelBulkHtmlRef.current = true;
  };

  const handleCopyHtml = async (targetOverride?: DailyAssignedPost) => {
    const target = targetOverride || currentPost;
    if (!data || !target) return;
    const isTargetBusy =
      generatingHtmlForKey === target.postKey ||
      Boolean(bulkActivePostKeys[target.postKey]) ||
      (bulkGeneratingHtml && Boolean(bulkQueuedPostKeys[target.postKey]));
    const isTargetReady =
      !isTargetBusy &&
      (Boolean(generatedHtmlByPostKey[target.postKey]) || Boolean(target.hasGeneratedHtml));
    if (!isTargetReady || copyingHtmlForKey === target.postKey) return;
    setHtmlError(null);
    try {
      let html = generatedHtmlByPostKey[target.postKey];
      if (!html) {
        setCopyingHtmlForKey(target.postKey);
        const res = await generateWorkerPostHtml(workerToken, {
          date: data.date,
          stepKey: target.stepKey,
        });
        html = buildOptimizedArticleHtml(res.article);
        if (!html.trim()) {
          throw new Error('Generated HTML was empty.');
        }
        const articleTitle = (res.article.finalTitle || '').trim();
        setGeneratedHtmlByPostKey((prev) => ({
          ...prev,
          [target.postKey]: html,
        }));
        if (articleTitle) {
          setGeneratedTitleByPostKey((prev) => ({
            ...prev,
            [target.postKey]: articleTitle,
          }));
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  posts: prev.posts.map((p) =>
                    p.postKey === target.postKey
                      ? { ...p, hasGeneratedHtml: true, generatedTitle: articleTitle }
                      : p
                  ),
                }
              : prev
          );
        }
      }
      await copyTextToClipboard(html);
      setCopiedHtmlForKey(target.postKey);
      window.setTimeout(() => setCopiedHtmlForKey(null), 2000);
    } catch (err) {
      const code = (err as Error & { code?: string })?.code;
      if (code === 'DAY_ROLLED_OVER') {
        await loadDashboard({ silent: false, isRollover: true });
      } else {
        setHtmlError(err instanceof Error ? err.message : 'Unable to copy HTML.');
      }
    } finally {
      setCopyingHtmlForKey(null);
    }
  };

  const handleCopyTitle = async (target: DailyAssignedPost) => {
    const title = (generatedTitleByPostKey[target.postKey] || target.generatedTitle || '').trim();
    if (!title) return;
    try {
      await copyTextToClipboard(title);
      setCopiedTitleForKey(target.postKey);
      window.setTimeout(() => setCopiedTitleForKey(null), 1800);
    } catch {
      // ignore
    }
  };

  const handleValidateLink = async () => {
    const target = activeUrlPost;
    if (!data || !target || savingLink) return;
    const trimmed = linkInput.trim();
    if (!trimmed) {
      setLinkError('Paste your published blog link first.');
      return;
    }
    setSavingLink(true);
    setLinkError(null);
    setLinkSavedNotice(null);
    try {
      const res = await saveWorkerPostLink(workerToken, {
        date: data.date,
        stepKey: target.stepKey,
        link: trimmed,
      });
      const updatedMap = new Map(res.updatedPosts.map((u) => [u.stepKey, u]));
      const nextPosts = posts.map((p) => updatedMap.get(p.stepKey) || p);
      setData((prev) =>
        prev
          ? {
              ...prev,
              posts: nextPosts,
            }
          : prev
      );
      setLinkInput(res.addedLink);
      if (res.sheetWrite?.ok) {
        setSheetSyncWarning(null);
        setLinkSavedNotice(
          res.sheetWrite.rowNumber
            ? `URL #${safeUrlIndex + 1} saved to Comment & Sheet URL column (Row ${res.sheetWrite.rowNumber}).`
            : `URL #${safeUrlIndex + 1} saved to Comment & Sheet URL column.`
        );
      } else {
        setLinkSavedNotice(`URL #${safeUrlIndex + 1} saved (synced for List A & List B).`);
        if (res.sheetWrite && !res.sheetWrite.ok) {
          setSheetSyncWarning(
            'Link saved in app, but Google Sheet URL write-back is not active yet. Ask Admin to configure Service Account Editor access.'
          );
        }
      }
      window.setTimeout(() => setLinkSavedNotice(null), 4000);

      // Auto-advance to the next URL missing a link
      const nextUnique = stats.uniquePosts.map((u) => updatedMap.get(u.stepKey) || u);
      const nextPendingAfter = nextUnique.findIndex(
        (u, idx) => idx > safeUrlIndex && !u.addedLink
      );
      if (nextPendingAfter >= 0) {
        setUrlIndex(nextPendingAfter);
      } else {
        const anyPending = nextUnique.findIndex((u) => !u.addedLink);
        if (anyPending >= 0) {
          setUrlIndex(anyPending);
        }
      }
    } catch (err) {
      const code = (err as Error & { code?: string })?.code;
      if (code === 'DAY_ROLLED_OVER') {
        await loadDashboard({ silent: false, isRollover: true });
      } else {
        setLinkError(err instanceof Error ? err.message : 'Unable to save link.');
      }
    } finally {
      setSavingLink(false);
    }
  };

  const renderSlotButtons = (
    listPosts: DailyAssignedPost[],
    listOffset: number,
    startPageNumber: number
  ) => {
    const pages: Array<{ pageNumber: number; items: DailyAssignedPost[]; pageOffset: number }> = [];
    for (let start = 0; start < listPosts.length; start += 10) {
      pages.push({
        pageNumber: startPageNumber + Math.floor(start / 10),
        items: listPosts.slice(start, start + 10),
        pageOffset: listOffset + start,
      });
    }

    return (
      <div className="space-y-2">
        {pages.map((page) => (
          <div key={page.pageNumber} className="space-y-1">
            <div className="text-[11px] font-medium text-slate-400">
              Page {page.pageNumber}
            </div>
            <div className="grid grid-cols-5 sm:grid-cols-10 gap-1.5">
              {page.items.map((post, localIdx) => {
                const idx = page.pageOffset + localIdx;
                const isCurrent = idx === safeIndex;
                const isValid = post.validated;
                const hasError = Boolean(post.errorNote) && !isValid;

                let cls = 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200';
                if (isCurrent) {
                  cls = isValid
                    ? 'bg-emerald-500 text-white border-slate-900 ring-2 ring-slate-900/20 font-bold'
                    : 'bg-blue-600 text-white border-blue-700 ring-2 ring-blue-600/25 font-bold';
                } else if (isValid) {
                  cls = 'bg-emerald-500 text-white border-emerald-600 hover:bg-emerald-600 font-semibold';
                } else if (hasError) {
                  cls = 'bg-red-500 text-white border-red-600 hover:bg-red-600 font-semibold';
                }

                return (
                  <button
                    key={post.stepKey}
                    type="button"
                    onClick={() => setCurrentIndex(idx)}
                    title={`Slot ${post.slot} — Post #${post.originalIndex} (${post.postId})`}
                    aria-label={`Slot ${post.slot}, Post #${post.originalIndex}${isValid ? ' Validated' : hasError ? ' Error' : ' Waiting'}`}
                    aria-current={isCurrent ? 'step' : undefined}
                    className={`h-9 rounded-lg border text-xs font-mono tabular-nums flex items-center justify-center transition-colors ${cls}`}
                  >
                    {post.slot}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-[#F3F6FA] flex flex-col">
      {/* Top Bar — ZERO Admin Panel links when opened by a worker */}
      <header className="bg-white border-b border-slate-200 px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          {onBackToAdmin && (
            <button
              type="button"
              onClick={onBackToAdmin}
              className="h-8 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Admin Panel
            </button>
          )}
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            FAHD WORKFLOW
          </span>
        </div>

        {data && (
          <div className="hidden sm:flex items-center gap-2 text-xs text-slate-600 min-w-0">
            <span className="font-semibold text-slate-900 truncate">{data.workerName}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums whitespace-nowrap">Today: {data.date}</span>
            {countdownText && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                  <Clock className="w-3 h-3" />
                  00:00 in {countdownText}
                </span>
              </>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={() => void loadDashboard({ silent: false })}
          disabled={loading}
          className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-5 space-y-4">
        {rolloverBanner && (
          <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 text-xs font-medium text-blue-900 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0" />
            <span>{rolloverBanner}</span>
          </div>
        )}

        {loading && !data ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-12 flex flex-col items-center justify-center gap-3">
            <div className="w-8 h-8 border-2 border-slate-200 border-t-blue-600 rounded-full animate-spin" />
            <p className="text-sm text-slate-600">Loading today&apos;s posts...</p>
          </div>
        ) : loadError && !data ? (
          <div className="bg-white border border-red-200 rounded-2xl p-8 text-center space-y-3">
            <AlertCircle className="w-8 h-8 text-red-600 mx-auto" />
            <p className="text-sm font-medium text-red-900">{loadError}</p>
            <button
              type="button"
              onClick={() => void loadDashboard({ silent: false })}
              className="h-9 px-4 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700"
            >
              Try Again
            </button>
          </div>
        ) : data ? (
          <>
            {/* Mobile date & 00:00 timer line */}
            <div className="flex sm:hidden items-center justify-between text-xs text-slate-600 px-1">
              <span className="font-semibold text-slate-900 truncate">{data.workerName}</span>
              <span className="font-mono tabular-nums whitespace-nowrap">
                {data.date} · 00:00 in {countdownText}
              </span>
            </div>

            {data.syncWarning && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>{data.syncWarning}</span>
              </div>
            )}

            {posts.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-2">
                <h2 className="text-base font-semibold text-slate-900">No New Posts Left for Today</h2>
                <p className="text-sm text-slate-600 max-w-md mx-auto">
                  All rows currently in your assigned Google Sheet have already been completed. Ask the administrator to add new posts to your sheet and click Refresh.
                </p>
              </div>
            ) : (
              <>
                {/* 2-Step Workflow Switcher: Step 1 (Add 20 Links) -> Step 2 (Posting 40 Posts) */}
                <div
                  role="tablist"
                  aria-label="Daily workflow steps"
                  className="bg-white border border-slate-200 rounded-2xl p-1.5 grid grid-cols-2 gap-1.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeStep === 'links'}
                    onClick={() => setActiveStep('links')}
                    className={`h-11 px-3 sm:px-4 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${
                      activeStep === 'links'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                    }`}
                  >
                    {stats.allLinksAdded ? (
                      <CheckCircle2
                        className={`w-4 h-4 shrink-0 ${
                          activeStep === 'links' ? 'text-emerald-400' : 'text-emerald-600'
                        }`}
                      />
                    ) : (
                      <Link2 className="w-4 h-4 shrink-0" />
                    )}
                    <span>Step 1: Add Links</span>
                    <span
                      className={`font-mono tabular-nums text-xs ${
                        activeStep === 'links' ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {stats.linksAddedCount}/{stats.uniquePosts.length}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeStep === 'posting'}
                    onClick={() => setActiveStep('posting')}
                    className={`h-11 px-3 sm:px-4 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${
                      activeStep === 'posting'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                    }`}
                  >
                    <CheckCircle2
                      className={`w-4 h-4 shrink-0 ${
                        stats.isComplete
                          ? activeStep === 'posting'
                            ? 'text-emerald-400'
                            : 'text-emerald-600'
                          : ''
                      }`}
                    />
                    <span>Step 2: Posting</span>
                    <span
                      className={`font-mono tabular-nums text-xs ${
                        activeStep === 'posting' ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {stats.validated}/{stats.total}
                    </span>
                  </button>
                </div>

                {activeStep === 'links' ? (
                  <>
                    {/* Step 1 Banner when all 20 URLs are saved */}
                    {stats.allLinksAdded && (
                      <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-4 flex-wrap">
                        <div className="flex items-center gap-3">
                          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                          <div>
                            <div className="text-sm font-semibold text-emerald-950">
                              All {stats.uniquePosts.length} URLs are saved!
                            </div>
                            <div className="text-xs text-emerald-800 mt-0.5">
                              Every link is synced to all {stats.total} posts (List A &amp; List B) and your Sheet URL column.
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveStep('posting')}
                          className="h-9 px-4 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap"
                        >
                          Start Step 2: Posting
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}

                    {/* Step 1: 20-URL Selector Grid (Add URL 1 .. Add URL 20) */}
                    <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
                      <div className="flex items-center gap-4">
                        <div className="flex-1 h-2.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-emerald-500 rounded-full transition-all duration-300"
                            style={{ width: `${stats.linksPct}%` }}
                          />
                        </div>
                        <span className="text-base font-bold font-mono tabular-nums text-slate-900 whitespace-nowrap">
                          {stats.linksAddedCount} / {stats.uniquePosts.length} URLs
                        </span>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
                          <span>Add URL (1 → {stats.uniquePosts.length})</span>
                          <div className="flex items-center gap-3">
                            <span className="inline-flex items-center gap-1">
                              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" aria-hidden="true" />
                              Saved
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <span className="w-2.5 h-2.5 rounded-sm bg-blue-600" aria-hidden="true" />
                              Current
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <span className="w-2.5 h-2.5 rounded-sm bg-slate-200" aria-hidden="true" />
                              Waiting
                            </span>
                          </div>
                        </div>

                        <div className="space-y-2">
                          {[0, 10]
                            .filter((start) => start < stats.uniquePosts.length)
                            .map((start, pageIdx) => {
                              const slice = stats.uniquePosts.slice(start, start + 10);
                              return (
                                <div key={start} className="space-y-1">
                                  <div className="text-[11px] font-medium text-slate-400">
                                    Page {pageIdx + 1}
                                  </div>
                                  <div className="grid grid-cols-5 sm:grid-cols-10 gap-1.5">
                                    {slice.map((uPost, localIdx) => {
                                      const idx = start + localIdx;
                                      const isCurrent = idx === safeUrlIndex;
                                      const isSaved = Boolean(uPost.addedLink);

                                      let cls =
                                        'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200';
                                      if (isCurrent) {
                                        cls = isSaved
                                          ? 'bg-emerald-500 text-white border-slate-900 ring-2 ring-slate-900/20 font-bold'
                                          : 'bg-blue-600 text-white border-blue-700 ring-2 ring-blue-600/25 font-bold';
                                      } else if (isSaved) {
                                        cls =
                                          'bg-emerald-500 text-white border-emerald-600 hover:bg-emerald-600 font-semibold';
                                      }

                                      return (
                                        <button
                                          key={uPost.postKey}
                                          type="button"
                                          onClick={() => setUrlIndex(idx)}
                                          title={`Add URL ${idx + 1} — ${uPost.postId}${
                                            isSaved ? ' (Saved)' : ''
                                          }`}
                                          aria-label={`Add URL ${idx + 1}${
                                            isSaved ? ' Saved' : ' Waiting'
                                          }`}
                                          aria-current={isCurrent ? 'step' : undefined}
                                          className={`h-9 rounded-lg border text-xs font-mono tabular-nums flex items-center justify-center transition-colors ${cls}`}
                                        >
                                          {idx + 1}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })}
                        </div>
                      </div>
                    </section>

                    {/* Active URL Card: Add URL 1 .. Add URL 20 (HTML + Paste URL ONLY) */}
                    {activeUrlPost && (() => {
                      const isGeneratingThis =
                        generatingHtmlForKey === activeUrlPost.postKey ||
                        Boolean(bulkActivePostKeys[activeUrlPost.postKey]);
                      const isQueuedThis =
                        bulkGeneratingHtml &&
                        Boolean(bulkQueuedPostKeys[activeUrlPost.postKey]) &&
                        !isGeneratingThis;
                      const hasReadyHtml =
                        !isGeneratingThis &&
                        !isQueuedThis &&
                        (Boolean(generatedHtmlByPostKey[activeUrlPost.postKey]) ||
                          Boolean(activeUrlPost.hasGeneratedHtml));
                      const currentGeneratedTitle = (
                        generatedTitleByPostKey[activeUrlPost.postKey] ||
                        activeUrlPost.generatedTitle ||
                        ''
                      ).trim();
                      const isCopyingThis = copyingHtmlForKey === activeUrlPost.postKey;
                      const isCopiedHtml = copiedHtmlForKey === activeUrlPost.postKey;
                      const isCopiedTitle = copiedTitleForKey === activeUrlPost.postKey;

                      return (
                        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5">
                          <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-slate-100">
                            <div className="flex flex-wrap items-center gap-2.5 text-sm">
                              <span className="font-bold font-mono tabular-nums text-slate-900">
                                Add URL {safeUrlIndex + 1} / {stats.uniquePosts.length}
                              </span>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="font-mono text-xs font-semibold text-slate-700">
                                ID: {activeUrlPost.postId}
                              </span>
                            </div>

                            <div className="text-xs font-semibold">
                              {activeUrlPost.addedLink ? (
                                <span className="inline-flex items-center gap-1.5 text-emerald-700">
                                  <CheckCircle2 className="w-4 h-4" />
                                  URL Saved
                                </span>
                              ) : (
                                <span className="text-blue-700">Add URL {safeUrlIndex + 1}</span>
                              )}
                            </div>
                          </div>

                          {/* Blog HTML Generator for THIS URL only (100% completion gate) */}
                          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2.5">
                              <div className="flex items-center gap-2 flex-wrap">
                                <Code2 className="w-4 h-4 text-blue-600 shrink-0" />
                                <span className="text-xs font-semibold text-slate-700">
                                  Blog HTML — URL #{safeUrlIndex + 1}
                                </span>
                                {stats.uniquePosts.length > 0 && (
                                  <span className="text-[11px] font-mono tabular-nums text-slate-500">
                                    ({stats.htmlReadyCount}/{stats.uniquePosts.length} Ready)
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                {!hasReadyHtml && (
                                  <button
                                    type="button"
                                    onClick={() => void handleGenerateHtml(activeUrlPost)}
                                    disabled={isGeneratingThis || isQueuedThis || bulkGeneratingHtml}
                                    className="h-9 px-4 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap disabled:opacity-60"
                                  >
                                    {isGeneratingThis ? (
                                      <>
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        Generating URL #{safeUrlIndex + 1}...
                                      </>
                                    ) : isQueuedThis ? (
                                      <>
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        Waiting for URL #{safeUrlIndex + 1}...
                                      </>
                                    ) : (
                                      <>
                                        <Code2 className="w-3.5 h-3.5" />
                                        Generate HTML
                                      </>
                                    )}
                                  </button>
                                )}

                                {bulkGeneratingHtml ? (
                                  <button
                                    type="button"
                                    onClick={handleStopBulkHtml}
                                    className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg transition-colors whitespace-nowrap"
                                  >
                                    <Square className="w-3 h-3 fill-current" />
                                    Stop ({bulkHtmlProgress ? `${bulkHtmlProgress.done}/${bulkHtmlProgress.total}` : '...'})
                                  </button>
                                ) : stats.htmlMissingPosts.length > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => void handleGenerateAllTodayHtml()}
                                    disabled={Boolean(generatingHtmlForKey)}
                                    className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-violet-600 hover:bg-violet-700 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
                                    title="Generate HTML once for all 20 unique posts of today"
                                  >
                                    <Sparkles className="w-3.5 h-3.5" />
                                    Generate All HTML ({stats.htmlMissingPosts.length})
                                  </button>
                                ) : stats.uniquePosts.length > 0 ? (
                                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 px-1.5">
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    All {stats.uniquePosts.length} Ready
                                  </span>
                                ) : null}
                              </div>
                            </div>

                            {/* Shown ONLY when THIS URL's HTML is 100% finished */}
                            {hasReadyHtml && (
                              <div className="p-3 rounded-lg bg-white border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                                <div className="min-w-0">
                                  <div className="text-[11px] font-mono font-semibold text-slate-500">
                                    URL #{safeUrlIndex + 1} · {activeUrlPost.postId} — HTML Title
                                  </div>
                                  <div className="text-xs sm:text-sm font-semibold text-slate-900 mt-0.5 break-words">
                                    {currentGeneratedTitle || 'HTML Ready'}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {currentGeneratedTitle && (
                                    <button
                                      type="button"
                                      onClick={() => void handleCopyTitle(activeUrlPost)}
                                      className={`h-8 px-2.5 inline-flex items-center gap-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                                        isCopiedTitle
                                          ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                          : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                                      }`}
                                    >
                                      {isCopiedTitle ? (
                                        <>
                                          <Check className="w-3 h-3" />
                                          Copied Title
                                        </>
                                      ) : (
                                        <>
                                          <Copy className="w-3 h-3" />
                                          Copy Title
                                        </>
                                      )}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyHtml(activeUrlPost)}
                                    disabled={isCopyingThis}
                                    className={`h-8 px-3 inline-flex items-center gap-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap disabled:opacity-50 ${
                                      isCopiedHtml
                                        ? 'bg-emerald-600 text-white'
                                        : 'bg-slate-900 hover:bg-slate-800 text-white'
                                    }`}
                                  >
                                    {isCopyingThis ? (
                                      <>
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        Copying...
                                      </>
                                    ) : isCopiedHtml ? (
                                      <>
                                        <Check className="w-3.5 h-3.5" />
                                        Copied HTML!
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="w-3.5 h-3.5" />
                                        Copy HTML
                                      </>
                                    )}
                                  </button>
                                </div>
                              </div>
                            )}

                            {bulkGeneratingHtml && bulkHtmlProgress && (
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between text-[11px] text-violet-800 font-medium">
                                  <span className="inline-flex items-center gap-1.5">
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                    Generating HTMLs for today ({bulkHtmlProgress.done} / {bulkHtmlProgress.total})...
                                  </span>
                                  <span className="font-mono tabular-nums font-bold">
                                    {bulkHtmlProgress.total > 0
                                      ? Math.round(
                                          ((bulkHtmlProgress.done + bulkHtmlProgress.failed) /
                                            bulkHtmlProgress.total) *
                                            100
                                        )
                                      : 0}
                                    %
                                  </span>
                                </div>
                                <div className="w-full h-1.5 bg-violet-100 rounded-full overflow-hidden">
                                  <div
                                    className="h-full bg-violet-600 transition-all duration-300"
                                    style={{
                                      width: `${
                                        bulkHtmlProgress.total > 0
                                          ? Math.round(
                                              ((bulkHtmlProgress.done + bulkHtmlProgress.failed) /
                                                bulkHtmlProgress.total) *
                                                100
                                            )
                                          : 0
                                      }%`,
                                    }}
                                  />
                                </div>
                              </div>
                            )}

                            {bulkHtmlSummary && !bulkGeneratingHtml && (
                              <p className="text-xs font-medium text-emerald-700 flex items-center gap-1.5">
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                <span>{bulkHtmlSummary}</span>
                              </p>
                            )}

                            {htmlError && (
                              <p className="text-xs text-red-600 flex items-center gap-1.5">
                                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                <span>{htmlError}</span>
                              </p>
                            )}
                          </div>

                          {/* Paste URL input + Save Link & Next URL */}
                          <div className="space-y-2.5">
                            <label
                              htmlFor="worker-url-input"
                              className="block text-xs font-semibold text-slate-600"
                            >
                              Add URL {safeUrlIndex + 1} (Published Blog Link)
                            </label>
                            <div className="flex flex-col sm:flex-row gap-2">
                              <input
                                id="worker-url-input"
                                type="url"
                                value={linkInput}
                                onChange={(e) => {
                                  setLinkInput(e.target.value);
                                  if (linkError) setLinkError(null);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void handleValidateLink();
                                  }
                                }}
                                placeholder={`Paste blog link for URL #${safeUrlIndex + 1} (https://...)`}
                                className="flex-1 h-11 px-3.5 text-sm bg-white border border-slate-200 rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                              />
                              <button
                                type="button"
                                onClick={() => void handleValidateLink()}
                                disabled={savingLink || !linkInput.trim()}
                                className="h-11 px-5 inline-flex items-center justify-center gap-1.5 text-xs sm:text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                              >
                                {savingLink ? (
                                  <>
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                    Saving...
                                  </>
                                ) : (
                                  <>
                                    <Check className="w-4 h-4" />
                                    {safeUrlIndex < stats.uniquePosts.length - 1
                                      ? 'Valid Link & Next'
                                      : 'Valid Link'}
                                  </>
                                )}
                              </button>
                            </div>

                            {linkError && (
                              <p className="text-xs text-red-600 flex items-center gap-1.5">
                                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                <span>{linkError}</span>
                              </p>
                            )}

                            {linkSavedNotice && !linkError && (
                              <p className="text-xs font-medium text-emerald-700 flex items-center gap-1.5">
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                <span>{linkSavedNotice}</span>
                              </p>
                            )}

                            {activeUrlPost.addedLink && !linkSavedNotice && !linkError && (
                              <p className="text-xs font-medium text-emerald-700 flex items-center gap-1.5">
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  URL #{safeUrlIndex + 1} saved (ready in Step 2 Posting for List A &amp; List B).
                                </span>
                              </p>
                            )}

                            {sheetSyncWarning && (
                              <p className="text-xs font-medium text-amber-700 flex items-center gap-1.5">
                                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                <span>{sheetSyncWarning}</span>
                              </p>
                            )}
                          </div>

                          {/* URL Navigation Controls */}
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                            <button
                              type="button"
                              onClick={handlePrevUrl}
                              disabled={safeUrlIndex === 0}
                              className="h-11 px-3 inline-flex items-center justify-center gap-1.5 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl disabled:opacity-40 transition-colors whitespace-nowrap"
                            >
                              <ChevronLeft className="w-4 h-4" />
                              Previous URL
                            </button>

                            <button
                              type="button"
                              onClick={handleNextUrl}
                              disabled={safeUrlIndex >= stats.uniquePosts.length - 1}
                              className="h-11 px-3 inline-flex items-center justify-center gap-1.5 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl disabled:opacity-40 transition-colors whitespace-nowrap"
                            >
                              Next URL
                              <ChevronRight className="w-4 h-4" />
                            </button>

                            <button
                              type="button"
                              onClick={() => setActiveStep('posting')}
                              className="col-span-2 sm:col-span-1 h-11 px-3 inline-flex items-center justify-center gap-1.5 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap"
                            >
                              Step 2: Posting
                              <ArrowRight className="w-4 h-4" />
                            </button>
                          </div>
                        </section>
                      );
                    })()}
                  </>
                ) : (
                  <>
                    {/* Step 2: Posting — Exact Same 40-Post Summary, 4-Page Grid, Image + Comment + Validation */}
                    <div className="grid grid-cols-3 gap-3">
                      <div className="bg-white border border-slate-200 rounded-2xl p-3.5 text-center">
                        <div className="text-xs font-medium text-slate-600 truncate">
                          List A (1 → {stats.listA.length || 20})
                        </div>
                        <div className="text-sm font-bold font-mono tabular-nums text-emerald-700 mt-1">
                          {stats.listADone} / {stats.listA.length}
                        </div>
                        <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden mt-2">
                          <div
                            className="h-full bg-emerald-500 transition-all duration-300"
                            style={{
                              width: `${stats.listA.length > 0 ? Math.round((stats.listADone / stats.listA.length) * 100) : 0}%`,
                            }}
                          />
                        </div>
                      </div>

                      <div className="bg-white border border-slate-200 rounded-2xl p-3.5 text-center">
                        <div className="text-xs font-medium text-slate-600 truncate">
                          List B ({stats.listB.length || 20} → 1)
                        </div>
                        <div className="text-sm font-bold font-mono tabular-nums text-blue-700 mt-1">
                          {stats.listBDone} / {stats.listB.length}
                        </div>
                        <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden mt-2">
                          <div
                            className="h-full bg-blue-600 transition-all duration-300"
                            style={{
                              width: `${stats.listB.length > 0 ? Math.round((stats.listBDone / stats.listB.length) * 100) : 0}%`,
                            }}
                          />
                        </div>
                      </div>

                      <div className="bg-white border border-violet-300 rounded-2xl p-3.5 text-center">
                        <div className="text-xs font-semibold text-violet-900 truncate">
                          Today Total
                        </div>
                        <div className="text-sm font-bold font-mono tabular-nums text-violet-700 mt-1">
                          {stats.validated} / {stats.total}
                        </div>
                        <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden mt-2">
                          <div
                            className="h-full bg-violet-600 transition-all duration-300"
                            style={{ width: `${stats.pct}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    {stats.isComplete && (
                      <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-4 flex-wrap">
                        <div className="flex items-center gap-3">
                          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                          <div>
                            <div className="text-sm font-semibold text-emerald-950">
                              All {stats.total} steps completed for today ({data.date})!
                            </div>
                            <div className="text-xs text-emerald-800 mt-0.5">
                              Next day&apos;s 20 brand-new posts (40 steps) will automatically refresh here at 00:00.
                            </div>
                          </div>
                        </div>
                        {countdownText && (
                          <div className="text-xs font-mono tabular-nums font-semibold text-emerald-900 bg-white border border-emerald-200 rounded-lg px-3 py-1.5 whitespace-nowrap">
                            Next refresh at 00:00 ({countdownText})
                          </div>
                        )}
                      </div>
                    )}

                    {/* 40-Step Numbered Grid Card (List A: 1->20 & List B: 20->1 — 4 Pages) */}
                    <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
                      <div className="flex items-center gap-4">
                        <div className="flex-1 h-2.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-violet-600 rounded-full transition-all duration-300"
                            style={{ width: `${stats.pct}%` }}
                          />
                        </div>
                        <span className="text-base font-bold font-mono tabular-nums text-slate-900 whitespace-nowrap">
                          {stats.validated} / {stats.total}
                        </span>
                      </div>

                      {/* List A: 1 -> 20 */}
                      {stats.listA.length > 0 && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
                            <span>List A (1 → {stats.listA.length})</span>
                            <div className="flex items-center gap-3">
                              <span className="inline-flex items-center gap-1">
                                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" aria-hidden="true" />
                                Valid
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <span className="w-2.5 h-2.5 rounded-sm bg-blue-600" aria-hidden="true" />
                                Current
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <span className="w-2.5 h-2.5 rounded-sm bg-slate-200" aria-hidden="true" />
                                Waiting
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <span className="w-2.5 h-2.5 rounded-sm bg-red-500" aria-hidden="true" />
                                Error
                              </span>
                            </div>
                          </div>
                          {renderSlotButtons(stats.listA, 0, 1)}
                        </div>
                      )}

                      {/* List B: 20 -> 1 */}
                      {stats.listB.length > 0 && (
                        <div className="space-y-2 pt-1">
                          <div className="text-[11px] font-medium text-slate-500">
                            List B ({stats.listB.length} → 1 · Reverse Order)
                          </div>
                          {renderSlotButtons(stats.listB, stats.listA.length, 3)}
                        </div>
                      )}
                    </section>

                    {/* Single Post Card — Original Image + Exact Comment + Validation */}
                    {currentPost && (
                      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5">
                        <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-slate-100">
                          <div className="flex flex-wrap items-center gap-2.5 text-sm">
                            <span className="font-bold font-mono tabular-nums text-slate-900">
                              {currentPost.slot} / {stats.total}
                            </span>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span className="font-mono text-xs font-semibold text-blue-700">
                              Post #{currentPost.originalIndex}
                            </span>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span className="font-mono text-xs font-semibold text-slate-700">
                              ID: {currentPost.postId}
                            </span>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span className="text-xs font-medium text-slate-500">
                              {currentPost.listLabel}
                            </span>
                          </div>

                          <div className="text-xs font-semibold">
                            {currentPost.validated ? (
                              <span className="inline-flex items-center gap-1.5 text-emerald-700">
                                <CheckCircle2 className="w-4 h-4" />
                                Valid
                              </span>
                            ) : currentPost.errorNote ? (
                              <span className="inline-flex items-center gap-1.5 text-red-600">
                                <AlertCircle className="w-4 h-4" />
                                Image Error
                              </span>
                            ) : (
                              <span className="text-blue-700">Current Post</span>
                            )}
                          </div>
                        </div>

                        {!currentPost.addedLink && (
                          <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-3 flex-wrap text-xs">
                            <span className="text-amber-900 font-medium inline-flex items-center gap-1.5">
                              <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                              No URL added for Post #{currentPost.originalIndex} yet.
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                const matchIdx = stats.uniquePosts.findIndex(
                                  (u) => u.postKey === currentPost.postKey
                                );
                                if (matchIdx >= 0) setUrlIndex(matchIdx);
                                setActiveStep('links');
                              }}
                              className="h-7 px-2.5 inline-flex items-center gap-1 text-xs font-semibold text-amber-950 bg-white hover:bg-amber-100 border border-amber-300 rounded-md transition-colors whitespace-nowrap"
                            >
                              Add URL #{currentPost.originalIndex}
                              <ArrowRight className="w-3 h-3" />
                            </button>
                          </div>
                        )}

                        {/* Original Image */}
                        <div className="space-y-2">
                          <div className="text-xs font-semibold text-slate-500">Post Image</div>
                          <PublicDriveImage
                            key={currentPost.stepKey}
                            driveFileId={currentPost.driveFileId}
                            imageRaw={currentPost.imageRaw}
                            postId={currentPost.postId}
                            onImageError={handleImageError}
                            onImageSuccess={handleImageSuccess}
                          />
                        </div>

                        {/* Exact Comment + Copy Button */}
                        <div className="space-y-2.5">
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-xs font-semibold text-slate-500">Comment</span>
                            {currentPost.comment && (
                              <button
                                type="button"
                                onClick={() => void handleCopyComment()}
                                className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
                              >
                                {copiedKey === currentPost.stepKey ? (
                                  <>
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                    Copied!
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

                          <div className="p-4 sm:p-5 rounded-xl bg-slate-50 border border-slate-200 min-h-[140px]">
                            {currentPost.comment ? (
                              <p className="text-[15px] text-slate-900 leading-relaxed whitespace-pre-wrap break-words">
                                {currentPost.comment}
                              </p>
                            ) : (
                              <p className="text-sm text-amber-700">
                                No comment text was found for this post in the COMMENT or Split Part 1 column.
                              </p>
                            )}
                          </div>
                        </div>

                        {linkError && (
                          <p className="text-xs text-red-600 flex items-center gap-1.5">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>{linkError}</span>
                          </p>
                        )}

                        {sheetSyncWarning && (
                          <p className="text-xs font-medium text-amber-700 flex items-center gap-1.5">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>{sheetSyncWarning}</span>
                          </p>
                        )}

                        {/* Validation & Navigation Controls */}
                        <div className="space-y-3 pt-1">
                          {currentPost.validated ? (
                            <div className="w-full h-12 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-800 text-sm font-semibold flex items-center justify-center gap-2">
                              <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                              Post Validated
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void mutatePost('validate')}
                              disabled={savingStepKey === currentPost.stepKey}
                              className="w-full h-12 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                            >
                              <CheckCircle2 className="w-5 h-5" />
                              {savingStepKey === currentPost.stepKey
                                ? 'Saving...'
                                : 'Valid & Next Post'}
                            </button>
                          )}

                          <div className="grid grid-cols-3 gap-2.5">
                            <button
                              type="button"
                              onClick={handlePrev}
                              disabled={safeIndex === 0}
                              className="h-11 px-3 inline-flex items-center justify-center gap-1.5 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl disabled:opacity-40 transition-colors whitespace-nowrap"
                            >
                              <ChevronLeft className="w-4 h-4" />
                              Previous
                            </button>

                            <button
                              type="button"
                              onClick={() => void mutatePost('undo')}
                              disabled={!currentPost.validated || savingStepKey === currentPost.stepKey}
                              className="h-11 px-3 inline-flex items-center justify-center gap-1.5 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl disabled:opacity-40 transition-colors whitespace-nowrap"
                            >
                              <RotateCcw className="w-4 h-4" />
                              Undo
                            </button>

                            <button
                              type="button"
                              onClick={handleNext}
                              disabled={safeIndex >= posts.length - 1}
                              className="h-11 px-3 inline-flex items-center justify-center gap-1.5 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl disabled:opacity-40 transition-colors whitespace-nowrap"
                            >
                              Next
                              <ChevronRight className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </section>
                    )}
                  </>
                )}
              </>
            )}
          </>
        ) : null}
      </main>
    </div>
  );
};
