import { getWorkspaceAccessToken } from './firebase';
import type { GeneratedArticleData } from './articleHtmlBuilder';

const ADMIN_TOKEN_STORAGE_KEY = 'fahd_admin_session_token_v1';

export function getStoredAdminToken(): string {
  try {
    return window.sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredAdminToken(token: string | null): void {
  try {
    if (token) {
      window.sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage failures
  }
}

export interface DailyAssignedPost {
  slot: number; // 1..40
  list: 'A' | 'B';
  listLabel: string;
  originalIndex: number; // 1..20 (List A: 1->20, List B: 20->1)
  postId: string;
  postKey: string;
  stepKey: string; // Unique per slot (${postKey}::A or ${postKey}::B)
  carriedOverFromDate?: string | null;
  imageRaw: string;
  driveFileId: string;
  comment: string;
  commentMissing: boolean;
  validated: boolean;
  validatedAt: string | null;
  errorNote: string | null;
  addedLink?: string | null;
  hasGeneratedHtml?: boolean;
  generatedTitle?: string | null;
}

export interface WorkerDailyHistoryRow {
  date: string;
  dayNumber: number;
  uniquePostCount: number;
  carriedOverCount: number;
  total: number;
  validated: number;
  errors: number;
  completedAt: string | null;
}

export interface AdminWorkerSummary {
  id: string;
  accessToken: string;
  name: string;
  active: boolean;
  sheetUrl: string;
  createdAt: string;
  updatedAt: string;
  usedPostCount: number;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  lastSyncStats: {
    sheetTotalPosts: number;
    remainingFreshPosts: number;
    duplicateRowsSkipped: number;
  };
  today: {
    date: string;
    dayNumber: number | null;
    uniquePostCount: number;
    carriedOverCount: number;
    total: number;
    validated: number;
    remaining: number;
    listATotal: number;
    listADone: number;
    listBTotal: number;
    listBDone: number;
    errors: number;
    completedAt: string | null;
  };
  history: WorkerDailyHistoryRow[];
}

export interface SharedStorySheetSummary {
  id: string;
  name: string;
  sheetUrl: string;
  totalPosts: number;
  duplicateIdsSkipped: number;
  revision: number;
  replacedCount: number;
  createdAt: string;
  updatedAt: string;
  queuedRemaining: number;
  assignedToday: number;
  validatedUnique: number;
  workerBreakdown: Array<{
    workerId: string;
    workerName: string;
    assignedCount: number;
    remainingCount: number;
  }>;
}

export interface ServiceAccountStatus {
  configured: boolean;
  clientEmail: string | null;
  projectId: string | null;
}

export interface WorkerDashboardPayload {
  workerName: string;
  date: string;
  timezone: string;
  serverNowIso: string;
  msUntilMidnight: number;
  dayNumber: number;
  uniquePostCount: number;
  carriedOverCount: number;
  completedAt: string | null;
  syncWarning: string | null;
  posts: DailyAssignedPost[];
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  const googleToken = getWorkspaceAccessToken();
  if (googleToken) {
    headers['X-Google-Access-Token'] = googleToken;
  }
  const adminToken = getStoredAdminToken();
  if (adminToken) {
    headers['X-Admin-Token'] = adminToken;
  }

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });
  const data = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    code?: string;
    today?: string;
  };
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (HTTP ${res.status}).`) as Error & {
      code?: string;
      status?: number;
      today?: string;
    };
    err.code = data.code;
    err.status = res.status;
    err.today = data.today;
    throw err;
  }
  return data;
}

// =========================================================================
// ADMIN AUTH API (Strictly locks Admin Panel from Workers)
// =========================================================================

export async function fetchAdminAuthStatus(): Promise<{
  configured: boolean;
  authenticated: boolean;
}> {
  return apiFetch('/api/admin/auth/status');
}

export async function setupAdminPassword(password: string): Promise<void> {
  const res = await apiFetch<{ ok: boolean; token: string }>('/api/admin/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
  if (res.token) setStoredAdminToken(res.token);
}

export async function loginAdmin(password: string): Promise<void> {
  const res = await apiFetch<{ ok: boolean; token: string }>('/api/admin/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
  if (res.token) setStoredAdminToken(res.token);
}

export async function logoutAdmin(): Promise<void> {
  try {
    await apiFetch('/api/admin/auth/logout', { method: 'POST' });
  } finally {
    setStoredAdminToken(null);
  }
}

// =========================================================================
// ADMIN WORKER MANAGEMENT API (Single Sheet -> 20 new/day -> 40 steps)
// =========================================================================

export async function fetchAdminWorkers(date?: string): Promise<{
  date: string;
  serverToday: string;
  timezone: string;
  msUntilMidnight: number;
  availableDates: string[];
  workers: AdminWorkerSummary[];
  sharedSheets: SharedStorySheetSummary[];
  serviceAccount?: ServiceAccountStatus;
}> {
  const qs = date ? `?date=${encodeURIComponent(date)}` : '';
  return apiFetch(`/api/admin/workers${qs}`);
}

export async function updateAdminTimezone(timezone: string): Promise<{
  timezone: string;
  serverToday: string;
  msUntilMidnight: number;
}> {
  return apiFetch('/api/admin/settings', {
    method: 'PATCH',
    body: JSON.stringify({ timezone }),
  });
}

export interface AdminArticleConfig {
  configSheetUrl: string;
  openaiModel: 'gpt-4o-mini' | 'gpt-4o' | 'gpt-4.1-mini';
  adsenseCodes: [string, string, string, string];
  hasOpenAiKey: boolean;
  openAiKeySource: 'env' | 'config_sheet' | 'none';
  targetSheet: string | null;
  lastSyncedAt: string | null;
  updatedAt: string;
  serviceAccount?: ServiceAccountStatus;
}

export async function fetchAdminArticleConfig(): Promise<{ config: AdminArticleConfig }> {
  return apiFetch('/api/admin/article-config');
}

export async function saveAdminArticleConfig(payload: {
  configSheetUrl?: string;
  openaiModel?: 'gpt-4o-mini' | 'gpt-4o' | 'gpt-4.1-mini';
  adsenseCodes?: [string, string, string, string];
}): Promise<{ config: AdminArticleConfig }> {
  return apiFetch('/api/admin/article-config', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function syncAdminArticleConfigFromSheet(configSheetUrl?: string): Promise<{
  config: AdminArticleConfig;
  populatedFieldsCount: number;
  targetSheet: string;
}> {
  return apiFetch('/api/admin/article-config/sync-sheet', {
    method: 'POST',
    body: JSON.stringify({ configSheetUrl }),
  });
}

export async function importAdminArticleConfigCsv(csvText: string): Promise<{
  config: AdminArticleConfig;
  populatedFieldsCount: number;
  ignoredKeys: string[];
}> {
  return apiFetch('/api/admin/article-config/import-csv', {
    method: 'POST',
    body: JSON.stringify({ csvText }),
  });
}

export async function pushAdminArticleConfigToSheet(payload?: {
  configSheetUrl?: string;
  adsenseCodes?: [string, string, string, string];
}): Promise<{
  config: AdminArticleConfig;
  targetSheet: string;
  updatedCount: number;
}> {
  return apiFetch('/api/admin/article-config/push-sheet', {
    method: 'POST',
    body: JSON.stringify(payload || {}),
  });
}

export async function testAdminSheetWriteAccess(sheetUrl: string): Promise<{
  ok: boolean;
  canRead: boolean;
  canEdit: boolean;
  sheetTitle: string | null;
  clientEmail: string | null;
  error?: string;
}> {
  return apiFetch('/api/admin/sheets/test-access', {
    method: 'POST',
    body: JSON.stringify({ sheetUrl }),
  });
}

export async function createAdminWorker(payload: {
  name: string;
  sheetUrl?: string;
}): Promise<{ worker: AdminWorkerSummary }> {
  return apiFetch('/api/admin/workers', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateAdminWorker(
  workerId: string,
  payload: Partial<{
    name: string;
    active: boolean;
    sheetUrl: string;
    syncNow: boolean;
  }>
): Promise<{ worker: AdminWorkerSummary }> {
  return apiFetch(`/api/admin/workers/${encodeURIComponent(workerId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminWorker(workerId: string): Promise<void> {
  await apiFetch(`/api/admin/workers/${encodeURIComponent(workerId)}`, {
    method: 'DELETE',
  });
}

export async function rotateWorkerLink(
  workerId: string
): Promise<{ worker: AdminWorkerSummary }> {
  return apiFetch(`/api/admin/workers/${encodeURIComponent(workerId)}/rotate-link`, {
    method: 'POST',
  });
}

export async function syncAdminWorker(
  workerId: string,
  date?: string
): Promise<{ worker: AdminWorkerSummary; addedCount: number; totalToday: number }> {
  return apiFetch(`/api/admin/workers/${encodeURIComponent(workerId)}/sync`, {
    method: 'POST',
    body: JSON.stringify({ date }),
  });
}

export async function syncAllAdminWorkers(): Promise<{
  date: string;
  serverToday: string;
  timezone: string;
  msUntilMidnight: number;
  workers: AdminWorkerSummary[];
  sharedSheets: SharedStorySheetSummary[];
  results: Array<{ id: string; name: string; ok: boolean; error?: string; totalToday?: number }>;
}> {
  return apiFetch('/api/admin/workers/sync-all', { method: 'POST' });
}

// =========================================================================
// SHARED STORY DATABASE SHEETS API (Auto-Split Team-Wide + Instant Replace)
// =========================================================================

export async function addSharedStorySheet(payload: {
  name?: string;
  sheetUrl: string;
}): Promise<{
  sheet: SharedStorySheetSummary;
  workers: AdminWorkerSummary[];
  sharedSheets: SharedStorySheetSummary[];
}> {
  return apiFetch('/api/admin/shared-sheets', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function replaceSharedStorySheet(
  sheetId: string,
  payload: {
    sheetUrl: string;
    name?: string;
  }
): Promise<{
  sheet: SharedStorySheetSummary;
  replacedInTodayCount: number;
  workers: AdminWorkerSummary[];
  sharedSheets: SharedStorySheetSummary[];
}> {
  return apiFetch(`/api/admin/shared-sheets/${encodeURIComponent(sheetId)}/replace`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function deleteSharedStorySheet(sheetId: string): Promise<{
  ok: boolean;
  workers: AdminWorkerSummary[];
  sharedSheets: SharedStorySheetSummary[];
}> {
  return apiFetch(`/api/admin/shared-sheets/${encodeURIComponent(sheetId)}`, {
    method: 'DELETE',
  });
}

// =========================================================================
// WORKER DASHBOARD API (Private Token — Strictly Today's 40 Steps Only)
// =========================================================================

export async function fetchWorkerDashboard(
  workerToken: string
): Promise<WorkerDashboardPayload> {
  return apiFetch(`/api/worker/${encodeURIComponent(workerToken)}/dashboard`);
}

export interface SheetWriteResult {
  attempted: boolean;
  ok: boolean;
  rowNumber?: number;
  error?: string;
}

export async function updateWorkerPostState(
  workerToken: string,
  payload: {
    date: string;
    stepKey: string;
    action: 'validate' | 'undo' | 'error' | 'clear_error';
    errorNote?: string;
    link?: string;
  }
): Promise<{
  post: DailyAssignedPost;
  updatedPosts?: DailyAssignedPost[];
  completedAt: string | null;
  validatedCount: number;
  totalCount: number;
  sheetWrite?: SheetWriteResult;
}> {
  return apiFetch(`/api/worker/${encodeURIComponent(workerToken)}/post-state`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function generateWorkerPostHtml(
  workerToken: string,
  payload: {
    date: string;
    stepKey: string;
    regenerate?: boolean;
  }
): Promise<{
  article: GeneratedArticleData;
  postKey: string;
  cached: boolean;
}> {
  return apiFetch(`/api/worker/${encodeURIComponent(workerToken)}/generate-html`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function saveWorkerPostLink(
  workerToken: string,
  payload: {
    date: string;
    stepKey: string;
    link: string;
  }
): Promise<{
  addedLink: string;
  comment: string;
  updatedPosts: DailyAssignedPost[];
  sheetUrlSynced?: boolean;
  sheetWrite?: SheetWriteResult;
}> {
  return apiFetch(`/api/worker/${encodeURIComponent(workerToken)}/post-link`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
