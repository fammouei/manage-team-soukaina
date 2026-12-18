import {
  clearWorkspaceAccessToken,
  getFirebaseIdToken,
  getWorkspaceAccessToken,
} from './firebase';
import type {
  GoogleSpreadsheetSummary,
  GoogleWorksheetInfo,
  SyncedRowPayload,
} from '../types';

export class GoogleAuthExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GoogleAuthExpiredError';
  }
}

async function adminGoogleFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const firebaseToken = await getFirebaseIdToken();
  const googleToken = getWorkspaceAccessToken();
  if (!googleToken) {
    throw new GoogleAuthExpiredError(
      'Google Sheets & Drive account is not connected. Click "Connect Google Account" to authorize read-only access.'
    );
  }

  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${firebaseToken}`,
      'X-Google-Access-Token': googleToken,
      ...(init?.headers || {}),
    },
  });

  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
  } & T;

  if (!res.ok) {
    if (res.status === 401 && (data.code === 'GOOGLE_TOKEN_EXPIRED' || data.code === 'MISSING_GOOGLE_TOKEN')) {
      clearWorkspaceAccessToken();
      throw new GoogleAuthExpiredError(
        data.error || 'Google authorization expired. Please reconnect your Google account.'
      );
    }
    throw new Error(data.error || `Request failed with HTTP ${res.status}.`);
  }

  return data;
}

export async function listGoogleSpreadsheets(query = ''): Promise<GoogleSpreadsheetSummary[]> {
  const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
  const data = await adminGoogleFetch<{ spreadsheets: GoogleSpreadsheetSummary[] }>(
    `/api/google/spreadsheets${qs}`
  );
  return data.spreadsheets || [];
}

export async function fetchSpreadsheetMetadata(spreadsheetId: string): Promise<{
  spreadsheetId: string;
  spreadsheetName: string;
  worksheets: GoogleWorksheetInfo[];
}> {
  return adminGoogleFetch(
    `/api/google/spreadsheets/${encodeURIComponent(spreadsheetId)}/metadata`
  );
}

export async function previewWorksheetColumns(
  spreadsheetId: string,
  sheetName: string
): Promise<{
  headers: string[];
  idColumn: string;
  imageColumn: string;
  commentColumn: string;
  excludedColumns: string[];
}> {
  return adminGoogleFetch('/api/google/sheets/preview-columns', {
    method: 'POST',
    body: JSON.stringify({ spreadsheetId, sheetName }),
  });
}

export interface SheetSyncResult {
  headers: string[];
  detectedColumns: {
    idColumn: string;
    imageColumn: string;
    commentColumn: string;
    excludedColumns: string[];
  };
  records: SyncedRowPayload[];
  stats: {
    totalRows: number;
    parsedRecords: number;
    cachedImages: number;
    imageErrors: number;
    missingImages: number;
    missingComments: number;
    duplicateIdsSkipped: number;
  };
}

export async function syncSpreadsheetFromGoogle(params: {
  spreadsheetId: string;
  sheetName: string;
  idColumn?: string;
  imageColumn?: string;
  commentColumn?: string;
}): Promise<SheetSyncResult> {
  return adminGoogleFetch<SheetSyncResult>('/api/google/sheets/sync', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}
