import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  History,
  KeyRound,
  Lock,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Settings,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { connectAdminGoogleWorkspace } from '../lib/firebase';
import {
  addSharedStorySheet,
  createAdminWorker,
  deleteAdminWorker,
  deleteSharedStorySheet,
  fetchAdminArticleConfig,
  fetchAdminWorkers,
  importAdminArticleConfigCsv,
  logoutAdmin,
  pushAdminArticleConfigToSheet,
  replaceSharedStorySheet,
  rotateWorkerLink,
  saveAdminArticleConfig,
  syncAdminArticleConfigFromSheet,
  syncAdminWorker,
  syncAllAdminWorkers,
  updateAdminTimezone,
  updateAdminWorker,
  type AdminArticleConfig,
  type AdminWorkerSummary,
  type ServiceAccountStatus,
  type SharedStorySheetSummary,
} from '../lib/workflowApi';

interface AdminPanelProps {
  onOpenWorkerPreview: (workerToken: string) => void;
  onLocked: () => void;
}

const COMMON_TIMEZONES = [
  'Africa/Casablanca',
  'UTC',
  'Europe/London',
  'Europe/Paris',
  'Europe/Madrid',
  'Asia/Riyadh',
  'Asia/Dubai',
  'America/New_York',
  'America/Los_Angeles',
];

export const AdminPanel: React.FC<AdminPanelProps> = ({
  onOpenWorkerPreview,
  onLocked,
}) => {
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [serverToday, setServerToday] = useState<string>('');
  const [timezone, setTimezone] = useState<string>('Africa/Casablanca');
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [workers, setWorkers] = useState<AdminWorkerSummary[]>([]);
  const [sharedSheets, setSharedSheets] = useState<SharedStorySheetSummary[]>([]);
  const [serviceAccount, setServiceAccount] = useState<ServiceAccountStatus>({
    configured: false,
    clientEmail: null,
    projectId: null,
  });
  const [copiedSaEmail, setCopiedSaEmail] = useState(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncingAll, setSyncingAll] = useState<boolean>(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [rotatingId, setRotatingId] = useState<string | null>(null);

  // Add / Edit Worker form (personal Google Sheet is optional when using Shared Story Database Sheets)
  const [showAddForm, setShowAddForm] = useState<boolean>(false);
  const [editingWorker, setEditingWorker] = useState<AdminWorkerSummary | null>(null);
  const [formName, setFormName] = useState('');
  const [formSheetUrl, setFormSheetUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Shared Story Database Sheet modals (Add auto-split / Instant Replace / Remove)
  const [showAddStorySheet, setShowAddStorySheet] = useState(false);
  const [storySheetUrl, setStorySheetUrl] = useState('');
  const [submittingStorySheet, setSubmittingStorySheet] = useState(false);
  const [storySheetModalError, setStorySheetModalError] = useState<{
    message: string;
    needsPrivateAuth?: boolean;
  } | null>(null);
  const [addedSheetResult, setAddedSheetResult] = useState<{
    sheetName: string;
    totalPosts: number;
    workerBreakdown: Array<{
      workerId: string;
      workerName: string;
      assignedCount: number;
      totalStockAfter: number;
    }>;
  } | null>(null);

  const [replaceTargetSheet, setReplaceTargetSheet] = useState<SharedStorySheetSummary | null>(null);
  const [replaceSheetUrl, setReplaceSheetUrl] = useState('');
  const [replacingSheet, setReplacingSheet] = useState(false);
  const [replaceModalError, setReplaceModalError] = useState<{
    message: string;
    needsPrivateAuth?: boolean;
  } | null>(null);

  const [deleteSheetTarget, setDeleteSheetTarget] = useState<SharedStorySheetSummary | null>(null);
  const [deletingSheet, setDeletingSheet] = useState(false);

  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    message: string;
    needsPrivateAuth?: boolean;
    breakdown?: Array<{
      workerId: string;
      workerName: string;
      assignedCount: number;
    }>;
  } | null>(null);
  const [copiedWorkerId, setCopiedWorkerId] = useState<string | null>(null);
  const [historyWorker, setHistoryWorker] = useState<AdminWorkerSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminWorkerSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [authorizingGoogle, setAuthorizingGoogle] = useState(false);
  const prevServerTodayRef = useRef<string>('');

  // Article & Ads Config modal state (OpenAI model, Config Sheet sync, AdSense Codes 1-4)
  const [showArticleConfig, setShowArticleConfig] = useState(false);
  const [articleConfig, setArticleConfig] = useState<AdminArticleConfig | null>(null);
  const [configSheetUrlInput, setConfigSheetUrlInput] = useState('');
  const [configModelInput, setConfigModelInput] = useState<'gpt-4o-mini' | 'gpt-4o' | 'gpt-4.1-mini'>('gpt-4o-mini');
  const [adsenseInputs, setAdsenseInputs] = useState<[string, string, string, string]>(['', '', '', '']);
  const [loadingArticleConfig, setLoadingArticleConfig] = useState(false);
  const [savingArticleConfig, setSavingArticleConfig] = useState(false);
  const [syncingArticleConfig, setSyncingArticleConfig] = useState(false);
  const [pushingConfigSheet, setPushingConfigSheet] = useState(false);
  const [articleConfigNotice, setArticleConfigNotice] = useState<{
    type: 'success' | 'error';
    message: string;
    needsPrivateAuth?: boolean;
  } | null>(null);

  const timezoneOptions = useMemo(() => {
    const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const set = new Set<string>(COMMON_TIMEZONES);
    if (localTz) set.add(localTz);
    if (timezone) set.add(timezone);
    return Array.from(set);
  }, [timezone]);

  const handleAuthError = useCallback(
    (err: unknown): boolean => {
      const status = (err as Error & { status?: number })?.status;
      if (status === 401) {
        onLocked();
        return true;
      }
      return false;
    },
    [onLocked]
  );

  const loadWorkers = useCallback(
    async (targetDate?: string, silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await fetchAdminWorkers(targetDate || undefined);
        const rolledOver =
          Boolean(prevServerTodayRef.current) &&
          prevServerTodayRef.current !== data.serverToday;
        const wasViewingPreviousToday =
          !targetDate || targetDate === prevServerTodayRef.current;

        prevServerTodayRef.current = data.serverToday;
        setServerToday(data.serverToday);
        setTimezone(data.timezone);
        setAvailableDates(data.availableDates);

        if (rolledOver && wasViewingPreviousToday && data.date !== data.serverToday) {
          setSelectedDate(data.serverToday);
          const fresh = await fetchAdminWorkers(data.serverToday);
          setWorkers(fresh.workers);
          setSharedSheets(fresh.sharedSheets || []);
          if (fresh.serviceAccount) setServiceAccount(fresh.serviceAccount);
          setAvailableDates(fresh.availableDates);
          return;
        }

        setSelectedDate(data.date);
        setWorkers(data.workers);
        setSharedSheets(data.sharedSheets || []);
        if (data.serviceAccount) setServiceAccount(data.serviceAccount);
      } catch (err) {
        if (handleAuthError(err)) return;
        if (!silent) {
          setNotice({
            type: 'error',
            message: err instanceof Error ? err.message : 'Unable to load workers.',
          });
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [handleAuthError]
  );

  useEffect(() => {
    void loadWorkers(selectedDate || undefined);
  }, [selectedDate, loadWorkers]);

  // Live daily tracking refresh every 15s (also auto-switches at 00:00 rollover)
  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadWorkers(selectedDate || undefined, true);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [selectedDate, loadWorkers]);

  const kpis = useMemo(() => {
    const totalWorkers = workers.length;
    const activeWorkers = workers.filter((w) => w.active).length;
    const totalAssigned = workers.reduce((s, w) => s + w.today.total, 0);
    const totalValidated = workers.reduce((s, w) => s + w.today.validated, 0);
    const totalRemaining = Math.max(0, totalAssigned - totalValidated);
    const completedWorkers = workers.filter(
      (w) => w.today.total > 0 && w.today.validated === w.today.total
    ).length;
    const pct = totalAssigned > 0 ? Math.round((totalValidated / totalAssigned) * 100) : 0;

    return {
      totalWorkers,
      activeWorkers,
      totalAssigned,
      totalValidated,
      totalRemaining,
      completedWorkers,
      pct,
    };
  }, [workers]);

  const openAddModal = () => {
    setEditingWorker(null);
    setFormName('');
    setFormSheetUrl('');
    setShowAddForm(true);
    setNotice(null);
  };

  const openEditModal = (worker: AdminWorkerSummary) => {
    setEditingWorker(worker);
    setFormName(worker.name);
    setFormSheetUrl(worker.sheetUrl || '');
    setShowAddForm(true);
    setNotice(null);
  };

  const applyArticleConfigState = (cfg: AdminArticleConfig) => {
    setArticleConfig(cfg);
    setConfigSheetUrlInput(cfg.configSheetUrl || '');
    setConfigModelInput(cfg.openaiModel || 'gpt-4o-mini');
    setAdsenseInputs([
      cfg.adsenseCodes[0] || '',
      cfg.adsenseCodes[1] || '',
      cfg.adsenseCodes[2] || '',
      cfg.adsenseCodes[3] || '',
    ]);
  };

  const openArticleConfigModal = async () => {
    setShowArticleConfig(true);
    setArticleConfigNotice(null);
    setLoadingArticleConfig(true);
    try {
      const res = await fetchAdminArticleConfig();
      applyArticleConfigState(res.config);
    } catch (err) {
      if (handleAuthError(err)) return;
      setArticleConfigNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to load Article & Ads config.',
      });
    } finally {
      setLoadingArticleConfig(false);
    }
  };

  const handleSaveArticleConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingArticleConfig(true);
    setArticleConfigNotice(null);
    try {
      const res = await saveAdminArticleConfig({
        configSheetUrl: configSheetUrlInput.trim(),
        openaiModel: configModelInput,
        adsenseCodes: adsenseInputs,
      });
      applyArticleConfigState(res.config);
      setArticleConfigNotice({
        type: 'success',
        message: 'Article & Ads configuration saved.',
      });
    } catch (err) {
      if (handleAuthError(err)) return;
      setArticleConfigNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save configuration.',
      });
    } finally {
      setSavingArticleConfig(false);
    }
  };

  const handleSyncConfigSheet = async () => {
    setSyncingArticleConfig(true);
    setArticleConfigNotice(null);
    try {
      const res = await syncAdminArticleConfigFromSheet(configSheetUrlInput.trim() || undefined);
      applyArticleConfigState(res.config);
      setArticleConfigNotice({
        type: 'success',
        message: `Synced ${res.populatedFieldsCount} field${res.populatedFieldsCount === 1 ? '' : 's'} (OpenAI & AdSense Codes 1–4) from "${res.targetSheet}".`,
      });
    } catch (err) {
      if (handleAuthError(err)) return;
      const code = (err as Error & { code?: string })?.code;
      setArticleConfigNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to sync Config Sheet.',
        needsPrivateAuth: code === 'SHEET_PRIVATE',
      });
    } finally {
      setSyncingArticleConfig(false);
    }
  };

  const handlePushConfigSheet = async () => {
    setPushingConfigSheet(true);
    setArticleConfigNotice(null);
    try {
      const res = await pushAdminArticleConfigToSheet({
        configSheetUrl: configSheetUrlInput.trim() || undefined,
        adsenseCodes: adsenseInputs,
      });
      applyArticleConfigState(res.config);
      setArticleConfigNotice({
        type: 'success',
        message: `Wrote ${res.updatedCount} AdSense field${res.updatedCount === 1 ? '' : 's'} directly to "${res.targetSheet}".`,
      });
    } catch (err) {
      if (handleAuthError(err)) return;
      setArticleConfigNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to write to Config Sheet.',
      });
    } finally {
      setPushingConfigSheet(false);
    }
  };

  const handleCopyServiceAccountEmail = async () => {
    if (!serviceAccount.clientEmail) return;
    try {
      await navigator.clipboard.writeText(serviceAccount.clientEmail);
      setCopiedSaEmail(true);
      window.setTimeout(() => setCopiedSaEmail(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleImportConfigCsvFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSyncingArticleConfig(true);
    setArticleConfigNotice(null);
    try {
      const csvText = await file.text();
      const res = await importAdminArticleConfigCsv(csvText);
      applyArticleConfigState(res.config);
      const ignoredNote =
        res.ignoredKeys.length > 0 ? ` (Ignored: ${res.ignoredKeys.join(', ')})` : '';
      setArticleConfigNotice({
        type: 'success',
        message: `Imported ${res.populatedFieldsCount} field${res.populatedFieldsCount === 1 ? '' : 's'} from CSV.${ignoredNote}`,
      });
    } catch (err) {
      if (handleAuthError(err)) return;
      setArticleConfigNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to import Config CSV.',
      });
    } finally {
      setSyncingArticleConfig(false);
    }
  };

  const openAddStorySheetModal = () => {
    setStorySheetUrl('');
    setStorySheetModalError(null);
    setAddedSheetResult(null);
    setShowAddStorySheet(true);
    setNotice(null);
  };

  const openReplaceStorySheetModal = (sheet: SharedStorySheetSummary) => {
    setReplaceTargetSheet(sheet);
    setReplaceSheetUrl('');
    setReplaceModalError(null);
    setNotice(null);
  };

  const handleSubmitStorySheet = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingStorySheet(true);
    setStorySheetModalError(null);
    try {
      const res = await addSharedStorySheet({
        sheetUrl: storySheetUrl.trim(),
      });
      setWorkers(res.workers);
      setSharedSheets(res.sharedSheets);
      setStorySheetUrl('');

      const stockByWorkerId = new Map(
        res.workers.map((w) => [w.id, w.lastSyncStats.remainingFreshPosts])
      );
      const breakdownWithStock = res.sheet.workerBreakdown.map((wb) => ({
        workerId: wb.workerId,
        workerName: wb.workerName,
        assignedCount: wb.assignedCount,
        totalStockAfter: stockByWorkerId.get(wb.workerId) ?? wb.remainingCount,
      }));

      setAddedSheetResult({
        sheetName: res.sheet.name,
        totalPosts: res.sheet.totalPosts,
        workerBreakdown: breakdownWithStock,
      });

      const teamCount = res.sheet.workerBreakdown.length;
      setNotice({
        type: 'success',
        message: `Added "${res.sheet.name}" (${res.sheet.totalPosts} links) across ${teamCount} active worker${teamCount === 1 ? '' : 's'}:`,
        breakdown: res.sheet.workerBreakdown.map((wb) => ({
          workerId: wb.workerId,
          workerName: wb.workerName,
          assignedCount: wb.assignedCount,
        })),
      });
    } catch (err) {
      if (handleAuthError(err)) return;
      const code = (err as Error & { code?: string })?.code;
      setStorySheetModalError({
        message: err instanceof Error ? err.message : 'Unable to add Story Sheet.',
        needsPrivateAuth: code === 'SHEET_PRIVATE',
      });
    } finally {
      setSubmittingStorySheet(false);
    }
  };

  const handleConfirmReplaceSheet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!replaceTargetSheet) return;
    setReplacingSheet(true);
    setReplaceModalError(null);
    try {
      const res = await replaceSharedStorySheet(replaceTargetSheet.id, {
        sheetUrl: replaceSheetUrl.trim(),
      });
      setWorkers(res.workers);
      setSharedSheets(res.sharedSheets);
      setReplaceTargetSheet(null);
      setReplaceSheetUrl('');
      setNotice({
        type: 'success',
        message: `Replaced "${res.sheet.name}" (${res.sheet.totalPosts} links) instantly across all active workers${
          res.replacedInTodayCount > 0
            ? ` (${res.replacedInTodayCount} unvalidated post${res.replacedInTodayCount === 1 ? '' : 's'} swapped directly in today’s batches)`
            : ''
        }:`,
        breakdown: res.sheet.workerBreakdown.map((wb) => ({
          workerId: wb.workerId,
          workerName: wb.workerName,
          assignedCount: wb.assignedCount,
        })),
      });
    } catch (err) {
      if (handleAuthError(err)) return;
      const code = (err as Error & { code?: string })?.code;
      setReplaceModalError({
        message: err instanceof Error ? err.message : 'Unable to replace Story Sheet.',
        needsPrivateAuth: code === 'SHEET_PRIVATE',
      });
    } finally {
      setReplacingSheet(false);
    }
  };

  const handleConfirmDeleteStorySheet = async () => {
    if (!deleteSheetTarget) return;
    setDeletingSheet(true);
    try {
      const res = await deleteSharedStorySheet(deleteSheetTarget.id);
      setWorkers(res.workers);
      setSharedSheets(res.sharedSheets);
      const removedName = deleteSheetTarget.name;
      setDeleteSheetTarget(null);
      setNotice({
        type: 'success',
        message: `Removed "${removedName}". Unvalidated queued posts from this sheet were cleared across the team while validated posts remain locked.`,
      });
    } catch (err) {
      if (handleAuthError(err)) return;
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to remove Story Sheet.',
      });
    } finally {
      setDeletingSheet(false);
    }
  };

  const handleSubmitWorker = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setNotice(null);

    const trimmedSheet = formSheetUrl.trim();
    try {
      if (editingWorker) {
        const res = await updateAdminWorker(editingWorker.id, {
          name: formName,
          sheetUrl: trimmedSheet,
          syncNow: true,
        });
        setShowAddForm(false);
        setEditingWorker(null);
        await loadWorkers(selectedDate || undefined, true);
        setNotice({
          type: 'success',
          message: `Updated ${res.worker.name}: ${res.worker.today.uniquePostCount} daily posts → ${res.worker.today.total} dashboard steps (List A 1→20 & List B 20→1).`,
        });
      } else {
        const res = await createAdminWorker({
          name: formName,
          sheetUrl: trimmedSheet || undefined,
        });
        setShowAddForm(false);
        setSelectedDate(res.worker.today.date);
        await loadWorkers(res.worker.today.date, true);
        setNotice({
          type: 'success',
          message: trimmedSheet
            ? `Added ${res.worker.name}: ${res.worker.today.uniquePostCount} fresh posts loaded (${res.worker.today.total} steps). Copy their Private Link to share ONLY their dashboard.`
            : `Added ${res.worker.name}. They will automatically receive their share whenever you click Add Story Sheet.`,
        });
      }
    } catch (err) {
      if (handleAuthError(err)) return;
      const code = (err as Error & { code?: string })?.code;
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to save worker.',
        needsPrivateAuth: code === 'SHEET_PRIVATE',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSyncOne = async (worker: AdminWorkerSummary) => {
    setSyncingId(worker.id);
    setNotice(null);
    try {
      const res = await syncAdminWorker(worker.id, selectedDate || undefined);
      await loadWorkers(selectedDate || undefined, true);
      setNotice({
        type: 'success',
        message:
          res.addedCount > 0
            ? `Synced ${worker.name}: added ${res.addedCount} new unique post${res.addedCount === 1 ? '' : 's'} (${res.totalToday} steps ready for ${selectedDate || serverToday}).`
            : `${worker.name} already has ${res.totalToday} steps ready for ${selectedDate || serverToday} (zero repeats).`,
      });
    } catch (err) {
      if (handleAuthError(err)) return;
      const code = (err as Error & { code?: string })?.code;
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Sync failed.',
        needsPrivateAuth: code === 'SHEET_PRIVATE',
      });
    } finally {
      setSyncingId(null);
    }
  };

  const handleSyncAll = async () => {
    setSyncingAll(true);
    setNotice(null);
    try {
      const res = await syncAllAdminWorkers();
      setSelectedDate(res.date);
      setServerToday(res.serverToday);
      setWorkers(res.workers);
      setSharedSheets(res.sharedSheets || []);
      const okCount = res.results.filter((r) => r.ok).length;
      const failCount = res.results.filter((r) => !r.ok).length;
      setNotice({
        type: failCount > 0 ? 'error' : 'success',
        message: `Synced ${okCount} active worker${okCount === 1 ? '' : 's'} for today${
          failCount > 0 ? ` (${failCount} had errors — check rows below)` : ''
        }.`,
      });
    } catch (err) {
      if (handleAuthError(err)) return;
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Sync all failed.',
      });
    } finally {
      setSyncingAll(false);
    }
  };

  const handleToggleActive = async (worker: AdminWorkerSummary) => {
    try {
      await updateAdminWorker(worker.id, { active: !worker.active });
      await loadWorkers(selectedDate || undefined, true);
    } catch (err) {
      if (handleAuthError(err)) return;
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update worker status.',
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteAdminWorker(deleteTarget.id);
      setDeleteTarget(null);
      await loadWorkers(selectedDate || undefined, true);
      setNotice({ type: 'success', message: `Removed ${deleteTarget.name}.` });
    } catch (err) {
      if (handleAuthError(err)) return;
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to delete worker.',
      });
    } finally {
      setDeleting(false);
    }
  };

  const getWorkerShareUrl = (accessToken: string): string => {
    const url = new URL(window.location.href);
    url.searchParams.delete('worker');
    url.searchParams.set('w', accessToken);
    return url.toString();
  };

  const handleCopyWorkerLink = async (worker: AdminWorkerSummary) => {
    try {
      await navigator.clipboard.writeText(getWorkerShareUrl(worker.accessToken));
      setCopiedWorkerId(worker.id);
      window.setTimeout(() => setCopiedWorkerId(null), 1800);
    } catch {
      // ignore
    }
  };

  const handleRotateWorkerLink = async (worker: AdminWorkerSummary) => {
    setRotatingId(worker.id);
    setNotice(null);
    try {
      const res = await rotateWorkerLink(worker.id);
      await loadWorkers(selectedDate || undefined, true);
      try {
        await navigator.clipboard.writeText(getWorkerShareUrl(res.worker.accessToken));
      } catch {
        // ignore
      }
      setNotice({
        type: 'success',
        message: `Generated a new private link for ${worker.name} and copied it. Their old link is now revoked.`,
      });
    } catch (err) {
      if (handleAuthError(err)) return;
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to regenerate link.',
      });
    } finally {
      setRotatingId(null);
    }
  };

  const handleChangeTimezone = async (nextTz: string) => {
    try {
      const res = await updateAdminTimezone(nextTz);
      setTimezone(res.timezone);
      setServerToday(res.serverToday);
      setSelectedDate(res.serverToday);
      await loadWorkers(res.serverToday, false);
      setNotice({
        type: 'success',
        message: `Daily 00:00 auto-refresh timezone set to ${res.timezone} (Today: ${res.serverToday}).`,
      });
    } catch (err) {
      if (handleAuthError(err)) return;
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update timezone.',
      });
    }
  };

  const handleLockAdminPanel = async () => {
    await logoutAdmin();
    onLocked();
  };

  const handleAuthorizePrivate = async () => {
    setAuthorizingGoogle(true);
    try {
      await connectAdminGoogleWorkspace();
      setNotice({
        type: 'success',
        message: 'Google read-only access authorized. You can now add or sync private Google Sheets.',
      });
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Google authorization cancelled.',
      });
    } finally {
      setAuthorizingGoogle(false);
    }
  };

  const handleExportCsv = () => {
    const header = [
      'Date',
      'Worker',
      'Status',
      'Unique Daily Posts',
      'List A Done (1->20)',
      'List B Done (20->1)',
      'Total Validated',
      'Total Steps',
      'Completion %',
      'Used Posts (Locked Forever)',
      'Fresh Posts Left in Sheet',
    ];
    const rows = workers.map((w) => {
      const pct = w.today.total > 0 ? Math.round((w.today.validated / w.today.total) * 100) : 0;
      return [
        selectedDate || serverToday,
        w.name,
        w.active ? 'Active' : 'Paused',
        String(w.today.uniquePostCount),
        `${w.today.listADone}/${w.today.listATotal}`,
        `${w.today.listBDone}/${w.today.listBTotal}`,
        String(w.today.validated),
        String(w.today.total),
        `${pct}%`,
        String(w.usedPostCount),
        String(w.lastSyncStats.remainingFreshPosts),
      ];
    });
    const csv = [header, ...rows]
      .map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fahd-workflow-report-${selectedDate || serverToday}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-screen bg-[#F3F6FA] flex flex-col">
      {/* Top Bar */}
      <header className="bg-white border-b border-slate-200 px-4 sm:px-8 h-16 flex items-center justify-between gap-6">
        <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          FAHD WORKFLOW
        </span>

        <div className="hidden md:flex items-center gap-3 text-xs text-slate-500">
          <span>Admin Tracking Panel</span>
          <span aria-hidden="true">·</span>
          <span>20 New Posts/Day → 40 Steps (1→20 &amp; 20→1) · Reset 00:00</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void openArticleConfigModal()}
            className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            title="Configure AdSense Codes 1–4, Config Google Sheet, and OpenAI model"
          >
            <Settings className="w-3.5 h-3.5" />
            Ads &amp; OpenAI Config
          </button>
          <button
            type="button"
            onClick={openAddStorySheetModal}
            className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors whitespace-nowrap"
            title="Add one Story Database Google Sheet and auto-split it evenly across all active workers"
          >
            <FileSpreadsheet className="w-4 h-4" />
            Add Story Sheet
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Add Worker
          </button>
          <button
            type="button"
            onClick={() => void handleLockAdminPanel()}
            className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
            title="Lock Admin Panel"
          >
            <LogOut className="w-3.5 h-3.5" />
            Lock
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 sm:px-8 py-6 space-y-6">
        {/* Controls Row */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Team Daily Tracking</h1>
            <p className="text-sm text-slate-600 mt-0.5">
              20 posts/day → 40 steps (List A 1→20 &amp; List B 20→1). Validated posts are locked forever; unvalidated posts from days off automatically carry over at 00:00 so nothing is wasted.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Tracking Date"
              value={selectedDate || serverToday}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="h-9 px-3 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-blue-600"
            >
              {(availableDates.length > 0 ? availableDates : [serverToday]).filter(Boolean).map((d) => (
                <option key={d} value={d}>
                  {d === serverToday ? `${d} (Today)` : d}
                </option>
              ))}
            </select>

            <div className="inline-flex items-center gap-1.5 h-9 px-2.5 bg-white border border-slate-200 rounded-lg">
              <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <select
                aria-label="00:00 Reset Timezone"
                value={timezone}
                onChange={(e) => void handleChangeTimezone(e.target.value)}
                className="text-xs text-slate-700 bg-transparent focus:outline-none"
                title="Timezone used for 00:00 daily refresh"
              >
                {timezoneOptions.map((tz) => (
                  <option key={tz} value={tz}>
                    00:00 ({tz})
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => void handleSyncAll()}
              disabled={syncingAll || workers.length === 0}
              className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingAll ? 'animate-spin' : ''}`} />
              {syncingAll ? 'Syncing All...' : 'Sync All Today'}
            </button>

            {workers.length > 0 && (
              <button
                type="button"
                onClick={handleExportCsv}
                className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Export CSV
              </button>
            )}
          </div>
        </div>

        {/* Status Notice */}
        {notice && (
          <div
            className={`p-4 rounded-xl border text-sm space-y-2.5 ${
              notice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                {notice.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                )}
                <span>{notice.message}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {notice.needsPrivateAuth && (
                  <button
                    type="button"
                    onClick={() => void handleAuthorizePrivate()}
                    disabled={authorizingGoogle}
                    className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    {authorizingGoogle ? 'Connecting...' : 'Authorize Private Sheet'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  className="p-1 text-slate-400 hover:text-slate-700 rounded"
                  aria-label="Dismiss notice"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {notice.breakdown && notice.breakdown.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2 pt-1">
                {notice.breakdown.map((item) => (
                  <div
                    key={item.workerId}
                    className="px-3 py-2 rounded-lg bg-white border border-emerald-200 flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="font-semibold text-slate-800 truncate">{item.workerName}</span>
                    <span className="font-mono font-bold tabular-nums text-emerald-700 whitespace-nowrap">
                      +{item.assignedCount} links
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Daily KPI Strip */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs text-slate-500">Workers</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
              {kpis.activeWorkers}
              <span className="text-sm font-normal text-slate-400"> / {kpis.totalWorkers}</span>
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs text-slate-500">Finished 40/40</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
              {kpis.completedWorkers}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs text-slate-500">Assigned Steps</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
              {kpis.totalAssigned}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs text-slate-500">Validated Steps</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
              {kpis.totalValidated}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs text-slate-500">Remaining</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-blue-700 mt-1">
              {kpis.totalRemaining}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs text-slate-500">Daily Completion</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-violet-700 mt-1">
              {kpis.pct}%
            </div>
          </div>
        </div>

        {/* Add / Edit Worker Form */}
        {showAddForm && (
          <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
            <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {editingWorker ? `Edit Worker — ${editingWorker.name}` : 'Add Worker'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Personal Google Sheet is optional — leave it blank to feed this worker automatically from your Shared Story Database Sheets below.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
                aria-label="Close form"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitWorker} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                <div className="md:col-span-4">
                  <label htmlFor="w-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Worker Name
                  </label>
                  <input
                    id="w-name"
                    type="text"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="e.g. Ahmed / Worker 01"
                    required
                    maxLength={100}
                    className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div className="md:col-span-8">
                  <label htmlFor="w-sheet" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Personal Google Sheet Link <span className="text-slate-400 font-normal">(Optional)</span>
                  </label>
                  <input
                    id="w-sheet"
                    type="url"
                    value={formSheetUrl}
                    onChange={(e) => setFormSheetUrl(e.target.value)}
                    placeholder="Optional — leave empty if using Shared Story Sheets"
                    className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-blue-600"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <p className="text-xs text-slate-500">
                  Each active worker gets 20 daily posts (40 steps: List A 1→20 &amp; List B 20→1) with zero repeats.
                </p>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setShowAddForm(false)}
                    disabled={submitting}
                    className="h-10 px-4 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="h-10 px-5 text-sm font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    {submitting
                      ? 'Saving...'
                      : editingWorker
                      ? 'Save & Sync'
                      : formSheetUrl.trim()
                      ? 'Add Worker & Load Today'
                      : 'Add Worker'}
                  </button>
                </div>
              </div>
            </form>
          </section>
        )}

        {/* Shared Story Database Sheets (Auto-Split Across All Team + Instant Replace) */}
        <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                Story Database Sheets ({sharedSheets.length})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Add one Google Sheet of stories anytime — rows auto-split evenly across all active workers and stack behind their older stories. Use <strong>Replace Sheet</strong> to swap mistakes instantly across the whole team.
              </p>
            </div>
            <button
              type="button"
              onClick={openAddStorySheetModal}
              className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
            >
              <Plus className="w-4 h-4" />
              Add Story Sheet
            </button>
          </div>

          <div
            className={`px-5 py-2.5 border-b text-xs flex flex-wrap items-center justify-between gap-2 ${
              serviceAccount.configured
                ? 'bg-emerald-50/70 border-emerald-100 text-emerald-900'
                : 'bg-slate-50 border-slate-100 text-slate-600'
            }`}
          >
            {serviceAccount.configured ? (
              <>
                <div className="flex items-center gap-2 flex-wrap">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>
                    <strong>Google Sheets Auto-Write Connected</strong> — validated links automatically save to the <strong>URL</strong> column (plus STATUS &amp; WORKER) in your original sheet. Share each sheet as <strong>Editor</strong> with:
                  </span>
                  <code className="font-mono text-[11px] bg-white px-2 py-0.5 rounded border border-emerald-200 text-emerald-950">
                    {serviceAccount.clientEmail}
                  </code>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyServiceAccountEmail()}
                  className="h-7 px-2.5 inline-flex items-center gap-1 text-[11px] font-medium text-emerald-900 bg-white border border-emerald-200 hover:bg-emerald-100 rounded-md whitespace-nowrap"
                >
                  {copiedSaEmail ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-600" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      Copy Editor Email
                    </>
                  )}
                </button>
              </>
            ) : (
              <div className="flex items-center gap-2">
                <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>
                  To automatically save validated links into a <strong>URL</strong> column in your original Google Sheet, add your Service Account JSON as <strong>GOOGLE_SERVICE_ACCOUNT_JSON</strong> in <strong>Settings → Secrets</strong>.
                </span>
              </div>
            )}
          </div>

          {sharedSheets.length === 0 ? (
            <div className="px-6 py-8 text-center space-y-2">
              <p className="text-sm font-medium text-slate-800">No shared story sheets added yet</p>
              <p className="text-xs text-slate-500 max-w-lg mx-auto">
                Whenever you prepare a new Google Sheet of stories, click <strong>Add Story Sheet</strong>. The system splits it automatically across all active workers and queues it behind their remaining backlog so you always stay ahead.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-2.5 px-5">Story Sheet</th>
                    <th className="py-2.5 px-4">Progress &amp; Stock</th>
                    <th className="py-2.5 px-4">Auto-Split Across Team</th>
                    <th className="py-2.5 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {sharedSheets.map((sheet) => (
                    <tr key={sheet.id} className="hover:bg-slate-50/70 transition-colors align-middle">
                      <td className="py-3.5 px-5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-slate-900">{sheet.name}</span>
                          {sheet.replacedCount > 0 && (
                            <span className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                              Replaced {sheet.replacedCount}×
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-2 flex-wrap">
                          <a
                            href={sheet.sheetUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-medium"
                          >
                            Open Google Sheet
                            <ExternalLink className="w-3 h-3" />
                          </a>
                          <span aria-hidden="true">·</span>
                          <span>Updated {new Date(sheet.updatedAt).toLocaleDateString()}</span>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap text-xs font-mono tabular-nums">
                        <div className="text-slate-900 font-semibold">
                          {sheet.totalPosts} stories total
                        </div>
                        <div className="text-slate-500 mt-0.5">
                          <span className="text-emerald-700 font-medium">{sheet.validatedUnique} done</span>
                          {' · '}
                          <span className="text-blue-700 font-medium">{sheet.assignedToday} today</span>
                          {' · '}
                          <span className="text-slate-700">{sheet.queuedRemaining} queued</span>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-xs text-slate-600">
                        <div className="flex flex-wrap gap-x-3 gap-y-1 max-w-md">
                          {sheet.workerBreakdown.map((wb) => (
                            <span key={wb.workerId} className="whitespace-nowrap">
                              <strong className="text-slate-800">{wb.workerName}</strong>:{' '}
                              <span className="font-mono tabular-nums">
                                {wb.assignedCount} ({wb.remainingCount} queued)
                              </span>
                            </span>
                          ))}
                        </div>
                      </td>

                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openReplaceStorySheetModal(sheet)}
                            className="h-8 px-2.5 inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg transition-colors"
                            title="Replace this sheet immediately across the entire team (swaps all unvalidated posts)"
                          >
                            <ArrowLeftRight className="w-3.5 h-3.5" />
                            Replace Sheet
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteSheetTarget(sheet)}
                            className="h-8 w-8 inline-flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                            title="Remove unvalidated posts from this sheet"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Workers Live Tracking Table (Single clean daily group) */}
        <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Workers &amp; Daily Progress ({selectedDate || serverToday})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live progress out of 40 daily steps (20 fresh posts: List A 1→20 + List B 20→1). Copy any worker&apos;s Private Link so they only see their own today dashboard.
              </p>
            </div>
          </div>

          {loading ? (
            <div className="p-12 flex flex-col items-center justify-center gap-3">
              <div className="w-7 h-7 border-2 border-slate-200 border-t-blue-600 rounded-full animate-spin" />
              <p className="text-sm text-slate-500">Loading worker tracking panel...</p>
            </div>
          ) : workers.length === 0 ? (
            <div className="p-12 text-center space-y-3">
              <h3 className="text-base font-semibold text-slate-900">No workers added yet</h3>
              <p className="text-sm text-slate-600 max-w-md mx-auto">
                Add your first worker and paste their Google Sheet link. Every day at 00:00 they automatically get 20 brand-new posts displayed as 40 steps (1→20 and 20→1) with zero repeats.
              </p>
              <button
                type="button"
                onClick={openAddModal}
                className="mt-2 h-10 px-5 inline-flex items-center gap-2 text-sm font-semibold text-white bg-blue-600 rounded-xl hover:bg-blue-700 transition-colors"
              >
                <Plus className="w-4 h-4" />
                Add First Worker
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Worker</th>
                    <th className="py-3 px-4 w-72">Daily Progress (40 Steps)</th>
                    <th className="py-3 px-4">Sheet Stock (20 New/Day)</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {workers.map((w) => {
                    const pct =
                      w.today.total > 0 ? Math.round((w.today.validated / w.today.total) * 100) : 0;
                    const freshLeft = w.lastSyncStats.remainingFreshPosts;
                    const daysLeft = Math.floor(freshLeft / 20);
                    const isLowStock = freshLeft < 20;
                    const isDoneToday = w.today.total > 0 && w.today.validated === w.today.total;

                    return (
                      <tr key={w.id} className="hover:bg-slate-50/70 transition-colors align-middle">
                        <td className="py-3.5 px-5">
                          <div className="font-semibold text-slate-900">{w.name}</div>
                          <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleToggleActive(w)}
                              className={
                                w.active
                                  ? 'text-emerald-700 font-medium hover:underline'
                                  : 'text-slate-400 hover:underline'
                              }
                            >
                              {w.active ? 'Active' : 'Paused'}
                            </button>
                            <span aria-hidden="true">·</span>
                            <span>{w.today.uniquePostCount} posts × 2</span>
                            {w.today.carriedOverCount > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-amber-700 font-medium">
                                  {w.today.carriedOverCount} carried over
                                </span>
                              </>
                            )}
                          </div>
                          {w.lastSyncError && (
                            <div className="text-xs text-red-600 mt-1 max-w-xs truncate" title={w.lastSyncError}>
                              {w.lastSyncError}
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="flex items-center justify-between text-xs font-mono tabular-nums mb-1.5">
                            <span
                              className={
                                isDoneToday
                                  ? 'font-bold text-emerald-700'
                                  : 'font-semibold text-slate-900'
                              }
                            >
                              {w.today.validated} / {w.today.total}
                            </span>
                            <span className="text-slate-500">
                              A: {w.today.listADone}/{w.today.listATotal} · B: {w.today.listBDone}/{w.today.listBTotal} ({pct}%)
                            </span>
                          </div>
                          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full transition-all duration-300 ${
                                isDoneToday ? 'bg-emerald-600' : 'bg-violet-600'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          {w.today.errors > 0 && (
                            <div className="text-[11px] text-red-600 mt-1">
                              {w.today.errors} image error{w.today.errors === 1 ? '' : 's'}
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap text-xs">
                          <div className="font-mono tabular-nums text-slate-700">
                            Validated (locked): <strong>{w.usedPostCount}</strong> posts
                          </div>
                          <div
                            className={`font-mono tabular-nums mt-0.5 ${
                              isLowStock ? 'text-amber-700 font-semibold' : 'text-emerald-700'
                            }`}
                          >
                            Fresh left: {freshLeft} posts ({daysLeft}d)
                          </div>
                        </td>

                        <td className="py-3.5 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleCopyWorkerLink(w)}
                              className="h-8 px-2.5 inline-flex items-center gap-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
                              title="Copy private worker link (worker sees ONLY today's 40 steps, never the Admin Panel)"
                            >
                              {copiedWorkerId === w.id ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  Copied
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  Private Link
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleRotateWorkerLink(w)}
                              disabled={rotatingId === w.id}
                              className="h-8 w-8 inline-flex items-center justify-center text-slate-600 hover:text-amber-700 hover:bg-amber-50 rounded-lg transition-colors"
                              title="Regenerate & revoke old private link"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => onOpenWorkerPreview(w.accessToken)}
                              className="h-8 px-2.5 inline-flex items-center gap-1 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors"
                              title="Preview worker's 40-step dashboard"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              Open
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleSyncOne(w)}
                              disabled={syncingId === w.id}
                              className="h-8 w-8 inline-flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 rounded-lg transition-colors"
                              title="Sync today's 20 fresh posts (40 steps)"
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 ${syncingId === w.id ? 'animate-spin' : ''}`}
                              />
                            </button>

                            <button
                              type="button"
                              onClick={() => setHistoryWorker(w)}
                              className="h-8 w-8 inline-flex items-center justify-center text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                              title="Daily history"
                            >
                              <History className="w-3.5 h-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => openEditModal(w)}
                              className="h-8 w-8 inline-flex items-center justify-center text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                              title="Edit worker & sheet link"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => setDeleteTarget(w)}
                              className="h-8 w-8 inline-flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                              title="Remove worker"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>

      {/* Worker Daily History Modal */}
      {historyWorker && (
        <div
          onClick={() => setHistoryWorker(null)}
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Daily History — {historyWorker.name}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {historyWorker.usedPostCount} unique sheet posts permanently locked against repeats.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryWorker(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="max-h-96 overflow-y-auto divide-y divide-slate-100">
              {historyWorker.history.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">No daily batches yet.</div>
              ) : (
                historyWorker.history.map((h) => {
                  const pct = h.total > 0 ? Math.round((h.validated / h.total) * 100) : 0;
                  return (
                    <div key={h.date} className="px-5 py-3.5 flex items-center justify-between text-sm">
                      <div>
                        <div className="font-mono font-semibold text-slate-900">
                          {h.date} · Day {h.dayNumber}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {h.uniquePostCount} posts × 2 ·{' '}
                          {h.completedAt
                            ? `Completed ${new Date(h.completedAt).toLocaleTimeString()}`
                            : 'In progress'}
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <div
                          className={
                            h.validated === h.total && h.total > 0
                              ? 'font-bold text-emerald-700'
                              : 'font-semibold text-slate-900'
                          }
                        >
                          {h.validated} / {h.total} ({pct}%)
                        </div>
                        {h.errors > 0 && (
                          <div className="text-xs text-red-600">{h.errors} errors</div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Article & Ads Config Modal (Admin-only) */}
      {showArticleConfig && (
        <div
          onClick={() => setShowArticleConfig(false)}
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white border border-slate-200 rounded-2xl max-w-3xl w-full overflow-hidden my-auto"
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <Settings className="w-4 h-4 text-blue-600 shrink-0" />
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    Article &amp; Ads Config (OpenAI + AdSense 1–4)
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Controls the AdSense article generator, Config Google Sheet sync, and AdSense Codes 1–4.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowArticleConfig(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
                aria-label="Close config"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {loadingArticleConfig ? (
              <div className="p-10 flex items-center justify-center gap-3 text-sm text-slate-500">
                <div className="w-5 h-5 border-2 border-slate-200 border-t-blue-600 rounded-full animate-spin" />
                Loading configuration...
              </div>
            ) : (
              <form onSubmit={handleSaveArticleConfig} className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
                {articleConfigNotice && (
                  <div
                    className={`p-3.5 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
                      articleConfigNotice.type === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-900'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      {articleConfigNotice.type === 'success' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      )}
                      <span>{articleConfigNotice.message}</span>
                    </div>
                    {articleConfigNotice.needsPrivateAuth && (
                      <button
                        type="button"
                        onClick={() => void handleAuthorizePrivate()}
                        disabled={authorizingGoogle}
                        className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        {authorizingGoogle ? 'Connecting...' : 'Authorize Private Sheet'}
                      </button>
                    )}
                  </div>
                )}

                {/* OpenAI Status + Model */}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="md:col-span-8 space-y-1">
                    <div className="text-xs font-semibold text-slate-700">OpenAI Engine</div>
                    <div className="text-xs flex items-center gap-2">
                      {articleConfig?.hasOpenAiKey ? (
                        <>
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          <span className="font-medium text-emerald-800">
                            Connected server-side (
                            {articleConfig.openAiKeySource === 'env'
                              ? 'Settings > Secrets'
                              : `Synced from ${articleConfig.targetSheet || 'Config Sheet'}`}
                            )
                          </span>
                        </>
                      ) : (
                        <>
                          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                          <span className="text-amber-800">
                            Not configured yet — set <strong>OPENAI_API_KEY</strong> in Settings &gt; Secrets, or sync your Config Sheet / CSV below.
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="md:col-span-4">
                    <label
                      htmlFor="cfg-openai-model"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      OpenAI Model
                    </label>
                    <select
                      id="cfg-openai-model"
                      value={configModelInput}
                      onChange={(e) =>
                        setConfigModelInput(
                          e.target.value as 'gpt-4o-mini' | 'gpt-4o' | 'gpt-4.1-mini'
                        )
                      }
                      className="w-full h-9 px-2.5 text-xs font-mono bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-blue-600"
                    >
                      <option value="gpt-4o-mini">gpt-4o-mini (Default)</option>
                      <option value="gpt-4.1-mini">gpt-4.1-mini</option>
                      <option value="gpt-4o">gpt-4o</option>
                    </select>
                  </div>
                </div>

                {/* Config Google Sheet Sync + Import Config CSV */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="cfg-sheet-url"
                      className="text-xs font-semibold text-slate-700 flex items-center gap-1.5"
                    >
                      <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                      Config Google Sheet (OPENAI_API_KEY &amp; ADSENSE_CODE_1–4)
                    </label>
                    {configSheetUrlInput.trim() && (
                      <a
                        href={configSheetUrlInput.trim()}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline"
                      >
                        Open Config Sheet
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      id="cfg-sheet-url"
                      type="text"
                      value={configSheetUrlInput}
                      onChange={(e) => setConfigSheetUrlInput(e.target.value)}
                      placeholder="https://docs.google.com/spreadsheets/d/.../edit?gid=1703827097#gid=1703827097"
                      className="flex-1 h-9 px-3 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:bg-white focus:outline-none focus:border-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSyncConfigSheet()}
                      disabled={syncingArticleConfig || pushingConfigSheet}
                      className="h-9 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 rounded-lg disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${syncingArticleConfig ? 'animate-spin' : ''}`}
                      />
                      {syncingArticleConfig ? 'Syncing...' : 'Sync from Sheet'}
                    </button>
                    {articleConfig?.serviceAccount?.configured && (
                      <button
                        type="button"
                        onClick={() => void handlePushConfigSheet()}
                        disabled={pushingConfigSheet || syncingArticleConfig}
                        className="h-9 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-blue-900 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg disabled:opacity-50 whitespace-nowrap shrink-0"
                        title="Write ADSENSE_CODE_1–4 directly back to your Config Google Sheet"
                      >
                        <Save className="w-3.5 h-3.5" />
                        {pushingConfigSheet ? 'Writing...' : 'Push Ads to Sheet'}
                      </button>
                    )}
                    <label className="h-9 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg cursor-pointer whitespace-nowrap shrink-0">
                      <Upload className="w-3.5 h-3.5" />
                      Import CSV
                      <input
                        type="file"
                        accept=".csv,text/csv"
                        className="hidden"
                        disabled={syncingArticleConfig}
                        onChange={(e) => void handleImportConfigCsvFile(e)}
                      />
                    </label>
                  </div>
                </div>

                {/* AdSense Codes 1..4 */}
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold text-slate-700">
                    AdSense Codes (1 to 4 — injected into generated HTML)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    {adsenseInputs.map((code, idx) => (
                      <div key={idx}>
                        <label
                          htmlFor={`cfg-adsense-${idx + 1}`}
                          className="block text-[11px] font-semibold text-slate-500 mb-1"
                        >
                          ADSENSE_CODE_{idx + 1}
                        </label>
                        <textarea
                          id={`cfg-adsense-${idx + 1}`}
                          value={code}
                          onChange={(e) => {
                            const next: [string, string, string, string] = [...adsenseInputs] as [
                              string,
                              string,
                              string,
                              string,
                            ];
                            next[idx] = e.target.value;
                            setAdsenseInputs(next);
                          }}
                          placeholder={`<ins class="adsbygoogle" ...></ins>`}
                          className="w-full h-24 p-2.5 text-[11px] font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:bg-white focus:outline-none focus:border-blue-600 resize-none"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setShowArticleConfig(false)}
                    className="h-9 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={savingArticleConfig}
                    className="h-9 px-4 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {savingArticleConfig ? 'Saving...' : 'Save Config'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Add Shared Story Database Sheet Modal */}
      {showAddStorySheet && (
        <div
          onClick={() => !submittingStorySheet && setShowAddStorySheet(false)}
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    Add Story Database Sheet
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Auto-splits evenly across all active workers &amp; appends behind older stories.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !submittingStorySheet && setShowAddStorySheet(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {addedSheetResult ? (
              <div className="p-6 space-y-4">
                <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-3">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-semibold text-emerald-950">
                      {addedSheetResult.sheetName} — {addedSheetResult.totalPosts} links distributed
                    </div>
                    <p className="text-xs text-emerald-800 mt-0.5">
                      Each active team member received their share below (queued behind older stories):
                    </p>
                  </div>
                </div>

                <div className="border border-slate-200 rounded-xl overflow-hidden max-h-72 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                        <th className="py-2.5 px-4">Team Member</th>
                        <th className="py-2.5 px-4 text-right">Links Added</th>
                        <th className="py-2.5 px-4 text-right">Total Fresh Stock</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {addedSheetResult.workerBreakdown.map((wb) => (
                        <tr key={wb.workerId}>
                          <td className="py-2.5 px-4 font-semibold text-slate-900">
                            {wb.workerName}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono font-bold tabular-nums text-emerald-700">
                            +{wb.assignedCount} links
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-xs text-slate-600">
                            {wb.totalStockAfter} left ({Math.floor(wb.totalStockAfter / 20)}d)
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setAddedSheetResult(null)}
                    className="h-9 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                  >
                    Add Another Sheet
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddStorySheet(false);
                      setAddedSheetResult(null);
                    }}
                    className="h-9 px-4 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmitStorySheet} className="p-6 space-y-4">
                {storySheetModalError && (
                  <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span>{storySheetModalError.message}</span>
                    </div>
                    {storySheetModalError.needsPrivateAuth && (
                      <button
                        type="button"
                        onClick={() => void handleAuthorizePrivate()}
                        disabled={authorizingGoogle}
                        className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        {authorizingGoogle ? 'Connecting...' : 'Authorize Private Sheet'}
                      </button>
                    )}
                  </div>
                )}

                <div
                  className={`p-3.5 rounded-xl border text-xs ${
                    kpis.activeWorkers > 0
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  {kpis.activeWorkers > 0 ? (
                    <>
                      Will auto-split evenly across <strong>{kpis.activeWorkers} active worker{kpis.activeWorkers === 1 ? '' : 's'}</strong>. Older unfinished stories stay first — these new stories stack right behind them and top up any worker with fewer than 20 posts today.
                    </>
                  ) : (
                    <>
                      You have <strong>0 active workers</strong> right now. Add at least one worker first before adding a Story Sheet.
                    </>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="story-sheet-url"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Google Sheets Link (Stories Database)
                  </label>
                  <input
                    id="story-sheet-url"
                    type="url"
                    required
                    value={storySheetUrl}
                    onChange={(e) => setStorySheetUrl(e.target.value)}
                    placeholder="https://docs.google.com/spreadsheets/d/.../edit"
                    className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-emerald-600"
                  />
                  <p className="text-[11px] text-slate-500 mt-1.5">
                    Sheet name &amp; date are detected automatically from the link.
                  </p>
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowAddStorySheet(false)}
                    disabled={submittingStorySheet}
                    className="h-9 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submittingStorySheet || kpis.activeWorkers === 0}
                    className="h-9 px-4 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg disabled:opacity-50"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    {submittingStorySheet ? 'Splitting Across Team...' : 'Add & Auto-Split'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Replace Story Database Sheet Modal (Instant Team-Wide Swap) */}
      {replaceTargetSheet && (
        <div
          onClick={() => !replacingSheet && setReplaceTargetSheet(null)}
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4 text-amber-600 shrink-0" />
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    Replace Sheet — {replaceTargetSheet.name}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Swaps immediately across the entire team in place.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !replacingSheet && setReplaceTargetSheet(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmReplaceSheet} className="p-6 space-y-4">
              {replaceModalError && (
                <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <span>{replaceModalError.message}</span>
                  </div>
                  {replaceModalError.needsPrivateAuth && (
                    <button
                      type="button"
                      onClick={() => void handleAuthorizePrivate()}
                      disabled={authorizingGoogle}
                      className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0"
                    >
                      <Lock className="w-3.5 h-3.5" />
                      {authorizingGoogle ? 'Connecting...' : 'Authorize Private Sheet'}
                    </button>
                  )}
                </div>
              )}

              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed">
                <strong>Instant Team-Wide Swap:</strong> All unvalidated stories from{' '}
                <strong>{replaceTargetSheet.name}</strong> ({replaceTargetSheet.assignedToday} in today&apos;s batches, {replaceTargetSheet.queuedRemaining} in queue) will be replaced immediately across all active workers with the new sheet below. Already-validated posts ({replaceTargetSheet.validatedUnique}) remain safe and locked.
              </div>

              <div>
                <label
                  htmlFor="replace-sheet-url"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  New Replacement Google Sheets Link
                </label>
                <input
                  id="replace-sheet-url"
                  type="url"
                  required
                  value={replaceSheetUrl}
                  onChange={(e) => setReplaceSheetUrl(e.target.value)}
                  placeholder="https://docs.google.com/spreadsheets/d/.../edit"
                  className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-amber-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setReplaceTargetSheet(null)}
                  disabled={replacingSheet}
                  className="h-9 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={replacingSheet}
                  className="h-9 px-4 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-lg disabled:opacity-50"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  {replacingSheet ? 'Replacing Team-Wide...' : 'Replace Sheet Now'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Remove Story Sheet Confirmation Modal */}
      {deleteSheetTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900">Remove Story Sheet?</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Remove <strong>{deleteSheetTarget.name}</strong>? All unvalidated posts from this sheet will be removed across your team&apos;s queue and today&apos;s open slots, while already-validated posts stay safe. Your Google Sheet itself is never modified.
            </p>
            <div className="flex items-center justify-end gap-3 pt-1">
              <button
                type="button"
                onClick={() => setDeleteSheetTarget(null)}
                disabled={deletingSheet}
                className="h-9 px-4 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteStorySheet()}
                disabled={deletingSheet}
                className="h-9 px-4 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-50"
              >
                {deletingSheet ? 'Removing...' : 'Remove Sheet'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900">Remove Worker?</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Delete <strong>{deleteTarget.name}</strong> and their tracking history from the panel? Your Google Sheet will not be modified.
            </p>
            <div className="flex items-center justify-end gap-3 pt-1">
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
                onClick={() => void handleConfirmDelete()}
                disabled={deleting}
                className="h-9 px-4 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-50"
              >
                {deleting ? 'Removing...' : 'Remove'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
