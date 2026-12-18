import crypto from 'crypto';

const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const SHEETS_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.readonly',
].join(' ');
const VALID_SPREADSHEET_ID_REGEX = /^[a-zA-Z0-9_-]{10,128}$/;

interface ServiceAccountCredentials {
  client_email: string;
  private_key: string;
  project_id?: string;
}

export interface ServiceAccountStatus {
  configured: boolean;
  clientEmail: string | null;
  projectId: string | null;
}

let cachedToken: {
  token: string;
  expiresAtMs: number;
  fingerprint: string;
} | null = null;

function parseServiceAccountFromEnv(): ServiceAccountCredentials | null {
  let raw = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;

  // Unwrap accidental surrounding quotes if pasted with quotes in Secrets UI
  if (
    (raw.startsWith("'") && raw.endsWith("'")) ||
    (raw.startsWith('"') && raw.endsWith('"'))
  ) {
    raw = raw.slice(1, -1).trim();
  }

  // Support optional base64-encoded service account JSON
  if (!raw.startsWith('{')) {
    try {
      const decoded = Buffer.from(raw, 'base64').toString('utf8').trim();
      if (decoded.startsWith('{')) raw = decoded;
    } catch {
      // ignore
    }
  }

  try {
    const parsed = JSON.parse(raw) as Partial<ServiceAccountCredentials>;
    if (
      typeof parsed.client_email !== 'string' ||
      !parsed.client_email.includes('@') ||
      typeof parsed.private_key !== 'string' ||
      !parsed.private_key.includes('PRIVATE KEY')
    ) {
      return null;
    }

    return {
      client_email: parsed.client_email.trim(),
      private_key: parsed.private_key.replace(/\\n/g, '\n'),
      project_id: typeof parsed.project_id === 'string' ? parsed.project_id.trim() : undefined,
    };
  } catch {
    return null;
  }
}

export function getServiceAccountStatus(): ServiceAccountStatus {
  const creds = parseServiceAccountFromEnv();
  if (!creds) {
    return { configured: false, clientEmail: null, projectId: null };
  }
  return {
    configured: true,
    clientEmail: creds.client_email,
    projectId: creds.project_id || null,
  };
}

/**
 * Exchanges server-side process.env.GOOGLE_SERVICE_ACCOUNT_JSON for a short-lived
 * Google OAuth2 Bearer token with Google Sheets (read/write) & Drive (read-only) scopes.
 * Uses Node's native crypto module with in-memory caching.
 */
export async function getServiceAccountAccessToken(): Promise<string | null> {
  const creds = parseServiceAccountFromEnv();
  if (!creds) return null;

  const fingerprint = crypto
    .createHash('sha256')
    .update(`${creds.client_email}:${creds.private_key.slice(0, 64)}`)
    .digest('hex')
    .slice(0, 16);

  const nowMs = Date.now();
  if (cachedToken && cachedToken.fingerprint === fingerprint && cachedToken.expiresAtMs > nowMs + 60_000) {
    return cachedToken.token;
  }

  try {
    const nowSec = Math.floor(nowMs / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const claim = Buffer.from(
      JSON.stringify({
        iss: creds.client_email,
        scope: SHEETS_SCOPES,
        aud: GOOGLE_TOKEN_URI,
        iat: nowSec,
        exp: nowSec + 3600,
      })
    ).toString('base64url');

    const signingInput = `${header}.${claim}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(signingInput);
    signer.end();
    const signature = signer.sign(creds.private_key).toString('base64url');

    const tokenRes = await fetch(GOOGLE_TOKEN_URI, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${signingInput}.${signature}`,
      }),
    });

    if (!tokenRes.ok) {
      return null;
    }

    const tokenJson = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
    if (!tokenJson.access_token) return null;

    const ttlMs = Math.max(300, Number(tokenJson.expires_in || 3600) - 300) * 1000;
    cachedToken = {
      token: tokenJson.access_token,
      expiresAtMs: nowMs + ttlMs,
      fingerprint,
    };
    return cachedToken.token;
  } catch {
    return null;
  }
}

export function extractSpreadsheetIdAndGid(rawInput: string): {
  spreadsheetId: string;
  gid: string;
} {
  const trimmed = String(rawInput || '').trim();
  const idMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,128})/);
  const spreadsheetId = idMatch
    ? idMatch[1]
    : VALID_SPREADSHEET_ID_REGEX.test(trimmed)
    ? trimmed
    : '';
  const gidMatch = trimmed.match(/[?&#]gid=([0-9]{1,20})/);
  const gid = gidMatch ? gidMatch[1] : '';
  return { spreadsheetId, gid };
}

export function columnIndexToA1(index: number): string {
  let n = index + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result || 'A';
}

interface SheetTabInfo {
  sheetId: number;
  title: string;
  columnCount: number;
}

async function resolveSheetTabInfo(
  spreadsheetId: string,
  gid: string,
  accessToken: string
): Promise<SheetTabInfo | null> {
  const metaRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}?fields=sheets(properties(sheetId,title,gridProperties(columnCount)))`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!metaRes.ok) return null;

  const meta = (await metaRes.json()) as {
    sheets?: Array<{
      properties?: {
        sheetId?: number;
        title?: string;
        gridProperties?: { columnCount?: number };
      };
    }>;
  };
  const sheets = meta.sheets || [];
  let chosen = sheets[0];
  if (gid) {
    const found = sheets.find((s) => String(s.properties?.sheetId ?? '') === gid);
    if (found) chosen = found;
  }
  if (!chosen?.properties?.title) return null;
  return {
    sheetId: Number(chosen.properties.sheetId ?? 0),
    title: chosen.properties.title,
    columnCount: Number(chosen.properties.gridProperties?.columnCount ?? 26),
  };
}

async function resolveSheetTabTitle(
  spreadsheetId: string,
  gid: string,
  accessToken: string
): Promise<string | null> {
  const info = await resolveSheetTabInfo(spreadsheetId, gid, accessToken);
  return info?.title || null;
}

/**
 * Reads the Google Spreadsheet document title (properties.title) using either the
 * passed OAuth token or the configured Service Account token.
 */
export async function fetchSpreadsheetTitle(
  sheetUrl: string,
  googleToken = ''
): Promise<string | null> {
  const { spreadsheetId } = extractSpreadsheetIdAndGid(sheetUrl);
  if (!spreadsheetId || !VALID_SPREADSHEET_ID_REGEX.test(spreadsheetId)) {
    return null;
  }

  const token = (googleToken || '').trim() || (await getServiceAccountAccessToken()) || '';
  if (!token) return null;

  try {
    const res = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}?fields=properties.title`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { properties?: { title?: string } };
    const title = String(json.properties?.title || '').trim();
    return title ? title.slice(0, 100) : null;
  } catch {
    return null;
  }
}

async function ensureSheetColumnCapacity(
  spreadsheetId: string,
  tabInfo: SheetTabInfo,
  neededColumnCount: number,
  accessToken: string
): Promise<void> {
  if (neededColumnCount <= tabInfo.columnCount) return;
  const extraCols = neededColumnCount - tabInfo.columnCount;
  await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requests: [
          {
            appendDimension: {
              sheetId: tabInfo.sheetId,
              dimension: 'COLUMNS',
              length: extraCols,
            },
          },
        ],
      }),
    }
  );
}

/**
 * Non-destructive check to confirm the Service Account can read and write (Editor role)
 * to the target Google Sheet.
 */
export async function testSheetWriteAccess(sheetUrl: string): Promise<{
  ok: boolean;
  canRead: boolean;
  canEdit: boolean;
  sheetTitle: string | null;
  clientEmail: string | null;
  error?: string;
}> {
  const status = getServiceAccountStatus();
  if (!status.configured) {
    return {
      ok: false,
      canRead: false,
      canEdit: false,
      sheetTitle: null,
      clientEmail: null,
      error: 'GOOGLE_SERVICE_ACCOUNT_JSON is not configured in Settings > Secrets.',
    };
  }

  const { spreadsheetId } = extractSpreadsheetIdAndGid(sheetUrl);
  if (!spreadsheetId || !VALID_SPREADSHEET_ID_REGEX.test(spreadsheetId)) {
    return {
      ok: false,
      canRead: false,
      canEdit: false,
      sheetTitle: null,
      clientEmail: status.clientEmail,
      error: 'Invalid Google Sheets link.',
    };
  }

  const token = await getServiceAccountAccessToken();
  if (!token) {
    return {
      ok: false,
      canRead: false,
      canEdit: false,
      sheetTitle: null,
      clientEmail: status.clientEmail,
      error: 'Unable to authenticate with Google using GOOGLE_SERVICE_ACCOUNT_JSON.',
    };
  }

  const driveRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      spreadsheetId
    )}?fields=name,capabilities(canEdit)&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${token}` } }
  );

  if (!driveRes.ok) {
    return {
      ok: false,
      canRead: false,
      canEdit: false,
      sheetTitle: null,
      clientEmail: status.clientEmail,
      error: `Service account cannot access this sheet yet. Share the sheet as Editor with ${status.clientEmail}.`,
    };
  }

  const info = (await driveRes.json()) as {
    name?: string;
    capabilities?: { canEdit?: boolean };
  };
  const canEdit = Boolean(info.capabilities?.canEdit);

  return {
    ok: canEdit,
    canRead: true,
    canEdit,
    sheetTitle: info.name || null,
    clientEmail: status.clientEmail,
    error: canEdit
      ? undefined
      : `Read-only access only. Change ${status.clientEmail} to Editor on this sheet to enable write-back.`,
  };
}

/**
 * Writes a worker's validated link (in an exact "URL" column, created automatically if missing)
 * and optional progress fields (STATUS, WORKER, VALIDATED_AT) back to the matching story row
 * in its original Google Sheet using valueInputOption=RAW.
 * Never overwrites existing source columns (ID, IMAGE, IMAGE URL, COMMENT, TITLE, STORY).
 */
export async function writePostProgressToGoogleSheet(params: {
  sheetUrl: string;
  postId: string;
  sourceRowNumber?: number | null;
  imageRaw?: string;
  comment?: string;
  status?: string;
  workerName?: string;
  blogLink?: string | null;
  validatedAt?: string | null;
}): Promise<{ ok: boolean; rowNumber?: number; error?: string }> {
  const token = await getServiceAccountAccessToken();
  if (!token) {
    return { ok: false, error: 'Service account not configured.' };
  }

  const { spreadsheetId, gid } = extractSpreadsheetIdAndGid(params.sheetUrl);
  if (!spreadsheetId || !VALID_SPREADSHEET_ID_REGEX.test(spreadsheetId)) {
    return { ok: false, error: 'Invalid sheet URL.' };
  }

  try {
    const tabInfo = await resolveSheetTabInfo(spreadsheetId, gid, token);
    if (!tabInfo) {
      return { ok: false, error: 'Could not read spreadsheet metadata.' };
    }

    const escapedTab = `'${tabInfo.title.replace(/'/g, "''")}'`;
    const valRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${encodeURIComponent(`${escapedTab}!A1:ZZ`)}?valueRenderOption=FORMATTED_VALUE`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!valRes.ok) {
      return { ok: false, error: `Read failed (HTTP ${valRes.status}).` };
    }

    const valJson = (await valRes.json()) as { values?: string[][] };
    const rows = valJson.values || [];
    if (rows.length === 0) {
      return { ok: false, error: 'Sheet is empty.' };
    }

    const headers = rows[0].map((h) => String(h ?? '').trim());
    const findHeaderIdx = (candidates: string[], exactOnly = false): number => {
      const lower = headers.map((h) => h.toLowerCase());
      for (const c of candidates) {
        const exact = lower.indexOf(c);
        if (exact !== -1) return exact;
      }
      if (exactOnly) return -1;
      for (const c of candidates) {
        const partial = lower.findIndex((h) => h.includes(c));
        if (partial !== -1) return partial;
      }
      return -1;
    };

    const norm = (val: unknown): string => String(val ?? '').trim().toLowerCase();
    const normText = (val: unknown): string =>
      String(val ?? '')
        .replace(/\r\n/g, '\n')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    const extractDriveId = (raw: string): string => {
      const s = String(raw || '').trim();
      if (!s) return '';
      const m1 = s.match(/\/file\/d\/([a-zA-Z0-9_-]{10,128})/);
      if (m1) return m1[1];
      const m2 = s.match(/[?&]id=([a-zA-Z0-9_-]{10,128})/);
      if (m2) return m2[1];
      return '';
    };

    const idIdx = findHeaderIdx(['id', 'post id', 'post_id', 'record id', 'record_id']);
    const imageIdx = findHeaderIdx([
      'image url',
      'image_url',
      'image link',
      'image',
      'drive image',
      'drive',
      'photo',
      'picture',
      'img',
    ]);
    const primaryCommentIdx = findHeaderIdx([
      'comment',
      'comments',
      'caption',
      'post comment',
      'post_comment',
    ]);
    const splitPart1Idx = findHeaderIdx([
      'split part 1',
      'split_part_1',
      'split part1',
      'splitpart1',
    ]);
    const commentIdx = primaryCommentIdx !== -1 ? primaryCommentIdx : splitPart1Idx;

    const targetIdLower = norm(params.postId);
    const targetImageLower = norm(params.imageRaw);
    const targetDriveId = extractDriveId(params.imageRaw || '');
    const targetCommentNorm = normText(params.comment);
    const hintedRow =
      typeof params.sourceRowNumber === 'number' &&
      Number.isInteger(params.sourceRowNumber) &&
      params.sourceRowNumber >= 2 &&
      params.sourceRowNumber <= rows.length
        ? params.sourceRowNumber
        : -1;

    const rowMatchesImage = (rowIdx: number): boolean => {
      if (imageIdx === -1 || !targetImageLower) return false;
      const cellRaw = String(rows[rowIdx]?.[imageIdx] ?? '').trim();
      if (!cellRaw) return false;
      if (cellRaw.toLowerCase() === targetImageLower) return true;
      if (targetDriveId) {
        const cellDriveId = extractDriveId(cellRaw);
        if (cellDriveId && cellDriveId === targetDriveId) return true;
      }
      return false;
    };

    const rowMatchesComment = (rowIdx: number): boolean => {
      if (!targetCommentNorm) return false;
      if (primaryCommentIdx !== -1) {
        const cellNorm = normText(rows[rowIdx]?.[primaryCommentIdx]);
        if (cellNorm && cellNorm === targetCommentNorm) return true;
      }
      if (splitPart1Idx !== -1) {
        const splitNorm = normText(rows[rowIdx]?.[splitPart1Idx]);
        if (splitNorm && splitNorm === targetCommentNorm) return true;
      }
      return false;
    };

    let targetRowNumber = -1;

    // 1. Exact ID match: verify hinted sourceRowNumber first, then scan all rows
    if (idIdx !== -1 && targetIdLower) {
      if (hintedRow !== -1 && norm(rows[hintedRow - 1]?.[idIdx]) === targetIdLower) {
        targetRowNumber = hintedRow;
      } else {
        for (let i = 1; i < rows.length; i++) {
          if (norm(rows[i]?.[idIdx]) === targetIdLower) {
            targetRowNumber = i + 1;
            break;
          }
        }
      }
    }

    // 2. Verify hinted sourceRowNumber against image or comment (handles sheets without ID column or formatted IDs)
    if (targetRowNumber === -1 && hintedRow !== -1) {
      if (rowMatchesImage(hintedRow - 1) || rowMatchesComment(hintedRow - 1)) {
        targetRowNumber = hintedRow;
      }
    }

    // 3. Scan all rows for exact image / Drive file ID match
    if (targetRowNumber === -1 && imageIdx !== -1 && targetImageLower) {
      for (let i = 1; i < rows.length; i++) {
        if (rowMatchesImage(i)) {
          targetRowNumber = i + 1;
          break;
        }
      }
    }

    // 4. Scan all rows for exact comment match
    if (targetRowNumber === -1 && commentIdx !== -1 && targetCommentNorm) {
      for (let i = 1; i < rows.length; i++) {
        if (rowMatchesComment(i)) {
          targetRowNumber = i + 1;
          break;
        }
      }
    }

    // 5. Fallback: explicit ROW-N synthetic postId or stored sourceRowNumber when sheet has no ID column
    if (targetRowNumber === -1) {
      const rowMatch = /^row-(\d+)$/i.exec(targetIdLower);
      if (rowMatch) {
        const parsedRow = parseInt(rowMatch[1], 10);
        if (parsedRow >= 2 && parsedRow <= rows.length) {
          targetRowNumber = parsedRow;
        }
      } else if (hintedRow !== -1 && idIdx === -1) {
        targetRowNumber = hintedRow;
      }
    }

    if (targetRowNumber === -1) {
      return { ok: false, error: `Post ID "${params.postId}" not found in sheet.` };
    }

    let nextCol = headers.length;
    const headerUpdates: Array<{ range: string; values: string[][] }> = [];

    const ensureColumn = (
      candidates: string[],
      defaultHeader: string,
      exactOnly = false
    ): number => {
      const existing = findHeaderIdx(candidates, exactOnly);
      if (existing !== -1) return existing;
      const col = nextCol++;
      headers[col] = defaultHeader;
      headerUpdates.push({
        range: `${escapedTab}!${columnIndexToA1(col)}1`,
        values: [[defaultHeader]],
      });
      return col;
    };

    // Always ensure the exact "URL" column first when writing a validated link (never collides with "IMAGE URL")
    const urlCol =
      params.blogLink !== undefined ? ensureColumn(['url'], 'URL', true) : -1;
    const statusCol =
      params.status !== undefined
        ? ensureColumn(['status', 'workflow status', 'workflow_status'], 'STATUS')
        : -1;
    const workerCol =
      params.workerName !== undefined
        ? ensureColumn(['worker', 'assigned worker', 'assigned_to'], 'WORKER')
        : -1;
    const validatedAtCol =
      params.validatedAt !== undefined
        ? ensureColumn(['validated_at', 'validated at', 'done_at'], 'VALIDATED_AT')
        : -1;

    // Expand sheet columns automatically if adding new header columns exceeds current grid columnCount
    await ensureSheetColumnCapacity(spreadsheetId, tabInfo, nextCol, token);

    const dataUpdates: Array<{ range: string; values: string[][] }> = [...headerUpdates];

    if (urlCol !== -1 && params.blogLink !== undefined) {
      dataUpdates.push({
        range: `${escapedTab}!${columnIndexToA1(urlCol)}${targetRowNumber}`,
        values: [[params.blogLink || '']],
      });
    }

    if (statusCol !== -1 && params.status !== undefined) {
      dataUpdates.push({
        range: `${escapedTab}!${columnIndexToA1(statusCol)}${targetRowNumber}`,
        values: [[params.status]],
      });
    }

    if (workerCol !== -1 && params.workerName !== undefined) {
      dataUpdates.push({
        range: `${escapedTab}!${columnIndexToA1(workerCol)}${targetRowNumber}`,
        values: [[params.workerName]],
      });
    }

    if (validatedAtCol !== -1 && params.validatedAt !== undefined) {
      dataUpdates.push({
        range: `${escapedTab}!${columnIndexToA1(validatedAtCol)}${targetRowNumber}`,
        values: [[params.validatedAt || '']],
      });
    }

    if (dataUpdates.length === 0) {
      return { ok: true, rowNumber: targetRowNumber };
    }

    const writeRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          valueInputOption: 'RAW',
          data: dataUpdates,
        }),
      }
    );

    if (!writeRes.ok) {
      let detail = `Write failed (HTTP ${writeRes.status}).`;
      try {
        const errJson = (await writeRes.json()) as { error?: { message?: string } };
        if (errJson?.error?.message) {
          detail = errJson.error.message;
        }
      } catch {
        // ignore
      }
      if (writeRes.status === 403) {
        const status = getServiceAccountStatus();
        detail = `No Editor permission on Google Sheet. Share it as Editor with ${status.clientEmail || 'your Service Account'}.`;
      }
      return { ok: false, error: detail };
    }

    return { ok: true, rowNumber: targetRowNumber };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Google Sheet write-back failed.',
    };
  }
}

/**
 * Proactively ensures an exact "URL" column exists in row 1 of the target Story Database Sheet
 * (without colliding with "IMAGE URL"). Safe no-op if already present or read-only.
 */
export async function ensureUrlColumnInGoogleSheet(
  sheetUrl: string
): Promise<{ ok: boolean; created?: boolean; error?: string }> {
  const token = await getServiceAccountAccessToken();
  if (!token) {
    return { ok: false, error: 'Service account not configured.' };
  }

  const { spreadsheetId, gid } = extractSpreadsheetIdAndGid(sheetUrl);
  if (!spreadsheetId || !VALID_SPREADSHEET_ID_REGEX.test(spreadsheetId)) {
    return { ok: false, error: 'Invalid sheet URL.' };
  }

  try {
    const tabInfo = await resolveSheetTabInfo(spreadsheetId, gid, token);
    if (!tabInfo) return { ok: false, error: 'Could not read spreadsheet metadata.' };

    const escapedTab = `'${tabInfo.title.replace(/'/g, "''")}'`;
    const valRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${encodeURIComponent(`${escapedTab}!1:1`)}?valueRenderOption=FORMATTED_VALUE`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!valRes.ok) return { ok: false, error: `Read failed (HTTP ${valRes.status}).` };

    const valJson = (await valRes.json()) as { values?: string[][] };
    const headers = (valJson.values?.[0] || []).map((h) => String(h ?? '').trim());
    if (headers.some((h) => h.toLowerCase() === 'url')) {
      return { ok: true, created: false };
    }

    const colIdx = headers.length;
    await ensureSheetColumnCapacity(spreadsheetId, tabInfo, colIdx + 1, token);

    const writeRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          valueInputOption: 'RAW',
          data: [
            {
              range: `${escapedTab}!${columnIndexToA1(colIdx)}1`,
              values: [['URL']],
            },
          ],
        }),
      }
    );
    if (!writeRes.ok) {
      return { ok: false, error: `Write failed (HTTP ${writeRes.status}).` };
    }
    return { ok: true, created: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to ensure URL column.',
    };
  }
}

/**
 * Ensures the original Google Sheet has a column named "URL" and writes the worker's
 * validated link directly into that exact story's row.
 */
export async function writePostUrlToGoogleSheet(params: {
  sheetUrl: string;
  postId: string;
  url: string;
  sourceRowNumber?: number | null;
  imageRaw?: string;
  comment?: string;
}): Promise<{ ok: boolean; rowNumber?: number; error?: string }> {
  return writePostProgressToGoogleSheet({
    sheetUrl: params.sheetUrl,
    postId: params.postId,
    sourceRowNumber: params.sourceRowNumber,
    imageRaw: params.imageRaw,
    comment: params.comment,
    blogLink: params.url,
  });
}

/**
 * Writes updated AdSense Codes 1..4 back to the Config Google Sheet (matching key rows
 * in column A and writing values to column B with valueInputOption=RAW).
 */
export async function writeAdsenseConfigToGoogleSheet(params: {
  sheetUrl: string;
  defaultGid?: number;
  adsenseCodes: [string, string, string, string];
  matchKeyFn: (raw: string) => string | null;
}): Promise<{ targetSheet: string; updatedCount: number }> {
  const status = getServiceAccountStatus();
  if (!status.configured) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not configured in Settings > Secrets.');
  }

  const token = await getServiceAccountAccessToken();
  if (!token) {
    throw new Error('Unable to authenticate with Google Service Account.');
  }

  const { spreadsheetId, gid } = extractSpreadsheetIdAndGid(params.sheetUrl);
  if (!spreadsheetId || !VALID_SPREADSHEET_ID_REGEX.test(spreadsheetId)) {
    throw new Error('Invalid Config Google Sheet URL.');
  }

  const tabTitle = await resolveSheetTabTitle(
    spreadsheetId,
    gid || (params.defaultGid !== undefined ? String(params.defaultGid) : ''),
    token
  );
  if (!tabTitle) {
    throw new Error(
      `Unable to open Config Sheet. Share it as Editor with ${status.clientEmail}.`
    );
  }

  const escapedTab = `'${tabTitle.replace(/'/g, "''")}'`;
  const valRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(`${escapedTab}!A:Z`)}?valueRenderOption=FORMATTED_VALUE`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!valRes.ok) {
    throw new Error(
      `Cannot read Config Sheet (HTTP ${valRes.status}). Make sure ${status.clientEmail} has Editor access.`
    );
  }

  const valJson = (await valRes.json()) as { values?: string[][] };
  const rows = valJson.values || [];

  const desiredEntries: Array<{ key: string; value: string }> = [
    { key: 'ADSENSE_CODE_1', value: params.adsenseCodes[0] || '' },
    { key: 'ADSENSE_CODE_2', value: params.adsenseCodes[1] || '' },
    { key: 'ADSENSE_CODE_3', value: params.adsenseCodes[2] || '' },
    { key: 'ADSENSE_CODE_4', value: params.adsenseCodes[3] || '' },
  ];

  const keyRowMap = new Map<string, { rowNumber: number; valueCol: number }>();
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] || [];
    for (let c = 0; c < row.length; c++) {
      const matched = params.matchKeyFn(String(row[c] ?? ''));
      if (matched && !keyRowMap.has(matched)) {
        keyRowMap.set(matched, { rowNumber: r + 1, valueCol: c + 1 });
      }
    }
  }

  const updates: Array<{ range: string; values: string[][] }> = [];
  const toAppend: string[][] = [];

  for (const entry of desiredEntries) {
    const existing = keyRowMap.get(entry.key);
    if (existing) {
      updates.push({
        range: `${escapedTab}!${columnIndexToA1(existing.valueCol)}${existing.rowNumber}`,
        values: [[entry.value]],
      });
    } else if (entry.value.trim()) {
      toAppend.push([entry.key, entry.value]);
    }
  }

  if (updates.length > 0) {
    const batchRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          valueInputOption: 'RAW',
          data: updates,
        }),
      }
    );
    if (!batchRes.ok) {
      throw new Error(
        `Write failed (HTTP ${batchRes.status}). Make sure ${status.clientEmail} has Editor permission on the Config Sheet.`
      );
    }
  }

  if (toAppend.length > 0) {
    const appendRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${encodeURIComponent(`${escapedTab}!A:B`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ values: toAppend }),
      }
    );
    if (!appendRes.ok) {
      throw new Error(
        `Append failed (HTTP ${appendRes.status}). Make sure ${status.clientEmail} has Editor permission on the Config Sheet.`
      );
    }
  }

  return { targetSheet: tabTitle, updatedCount: updates.length + toAppend.length };
}
