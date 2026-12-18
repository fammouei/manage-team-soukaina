import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  getServiceAccountAccessToken,
  getServiceAccountStatus,
  writeAdsenseConfigToGoogleSheet,
  type ServiceAccountStatus,
} from './googleSheetsService';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const ARTICLE_CONFIG_FILE = path.resolve(DATA_DIR, 'article-config.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const DEFAULT_CONFIG_SPREADSHEET_ID = '10lYiw5Ek09FqphtpPr3aoRs7hTP8Zb_rsXaQIxHGaXA';
export const DEFAULT_CONFIG_GID = 1703827097;
export const DEFAULT_CONFIG_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/10lYiw5Ek09FqphtpPr3aoRs7hTP8Zb_rsXaQIxHGaXA/edit?gid=1703827097#gid=1703827097';

export const ALLOWED_OPENAI_MODELS = ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'] as const;
export type AllowedOpenAiModel = (typeof ALLOWED_OPENAI_MODELS)[number];

const CONFIG_KEYS = [
  'OPENAI_API_KEY',
  'ADSENSE_CODE_1',
  'ADSENSE_CODE_2',
  'ADSENSE_CODE_3',
  'ADSENSE_CODE_4',
] as const;

export interface StoredArticleConfig {
  version: number;
  configSheetUrl: string;
  openaiModel: AllowedOpenAiModel;
  adsenseCodes: [string, string, string, string];
  /** Server-only synced OpenAI key from Config Sheet / Config CSV (NEVER sent to browser) */
  syncedOpenAiKey: string;
  targetSheet: string | null;
  lastSyncedAt: string | null;
  updatedAt: string;
}

export interface PublicAdminArticleConfig {
  configSheetUrl: string;
  openaiModel: AllowedOpenAiModel;
  adsenseCodes: [string, string, string, string];
  hasOpenAiKey: boolean;
  openAiKeySource: 'env' | 'config_sheet' | 'none';
  targetSheet: string | null;
  lastSyncedAt: string | null;
  updatedAt: string;
  serviceAccount: ServiceAccountStatus;
}

function defaultArticleConfig(): StoredArticleConfig {
  return {
    version: 1,
    configSheetUrl: DEFAULT_CONFIG_SHEET_URL,
    openaiModel: 'gpt-4o-mini',
    adsenseCodes: ['', '', '', ''],
    syncedOpenAiKey: '',
    targetSheet: null,
    lastSyncedAt: null,
    updatedAt: new Date().toISOString(),
  };
}

export function normalizeAdsenseCodes(input: unknown): [string, string, string, string] {
  const arr = Array.isArray(input) ? input : [];
  return [
    typeof arr[0] === 'string' ? arr[0].slice(0, 20000) : '',
    typeof arr[1] === 'string' ? arr[1].slice(0, 20000) : '',
    typeof arr[2] === 'string' ? arr[2].slice(0, 20000) : '',
    typeof arr[3] === 'string' ? arr[3].slice(0, 20000) : '',
  ];
}

export function normalizeOpenAiModel(model: unknown): AllowedOpenAiModel {
  if (typeof model === 'string' && (ALLOWED_OPENAI_MODELS as readonly string[]).includes(model.trim())) {
    return model.trim() as AllowedOpenAiModel;
  }
  return 'gpt-4o-mini';
}

export function readArticleConfig(): StoredArticleConfig {
  try {
    if (fs.existsSync(ARTICLE_CONFIG_FILE)) {
      const raw = fs.readFileSync(ARTICLE_CONFIG_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<StoredArticleConfig>;
      return {
        version: 1,
        configSheetUrl:
          typeof parsed.configSheetUrl === 'string' && parsed.configSheetUrl.trim()
            ? parsed.configSheetUrl.trim()
            : DEFAULT_CONFIG_SHEET_URL,
        openaiModel: normalizeOpenAiModel(parsed.openaiModel),
        adsenseCodes: normalizeAdsenseCodes(parsed.adsenseCodes),
        syncedOpenAiKey:
          typeof parsed.syncedOpenAiKey === 'string' ? parsed.syncedOpenAiKey.trim() : '',
        targetSheet: typeof parsed.targetSheet === 'string' ? parsed.targetSheet : null,
        lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
        updatedAt:
          typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      };
    }
  } catch (err) {
    console.error('Failed to read article-config.json:', err);
  }
  const initial = defaultArticleConfig();
  writeArticleConfig(initial);
  return initial;
}

export function writeArticleConfig(config: StoredArticleConfig): void {
  const tmpFile = `${ARTICLE_CONFIG_FILE}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(config, null, 2), 'utf-8');
  fs.renameSync(tmpFile, ARTICLE_CONFIG_FILE);
}

/**
 * Resolves the OpenAI API key strictly on the server:
 * 1. Environment variable OPENAI_API_KEY (Settings > Secrets)
 * 2. Server-synced key from the Config Google Sheet / Config CSV
 */
export function resolveServerOpenAiKey(config?: StoredArticleConfig): {
  apiKey: string;
  source: 'env' | 'config_sheet' | 'none';
} {
  const envKey = (process.env.OPENAI_API_KEY || '').trim();
  if (envKey) {
    return { apiKey: envKey, source: 'env' };
  }
  const cfg = config || readArticleConfig();
  if (cfg.syncedOpenAiKey && cfg.syncedOpenAiKey.trim()) {
    return { apiKey: cfg.syncedOpenAiKey.trim(), source: 'config_sheet' };
  }
  return { apiKey: '', source: 'none' };
}

export function toPublicAdminArticleConfig(config: StoredArticleConfig): PublicAdminArticleConfig {
  const resolved = resolveServerOpenAiKey(config);
  return {
    configSheetUrl: config.configSheetUrl,
    openaiModel: config.openaiModel,
    adsenseCodes: [...config.adsenseCodes] as [string, string, string, string],
    hasOpenAiKey: Boolean(resolved.apiKey),
    openAiKeySource: resolved.source,
    targetSheet: config.targetSheet,
    lastSyncedAt: config.lastSyncedAt,
    updatedAt: config.updatedAt,
    serviceAccount: getServiceAccountStatus(),
  };
}

/**
 * Exact config key matching logic from Story to AdSense Article Converter
 * (matches OPENAI_API_KEY and ADSENSE_CODE_1..4; strictly ignores ADSENSE_CODE_5+).
 */
export function matchConfigKey(rawKey: string): (typeof CONFIG_KEYS)[number] | null {
  if (!rawKey) return null;
  const str = String(rawKey).trim();
  if (!str || str.length > 80 || str.includes('<') || str.startsWith('sk-')) return null;

  const normalized = str.toUpperCase().replace(/[\s-]+/g, '_');
  if ((CONFIG_KEYS as readonly string[]).includes(normalized)) {
    return normalized as (typeof CONFIG_KEYS)[number];
  }

  // Explicitly ignore ADSENSE_CODE_5, ADSENSE_CODE_6, ADSENSE_CODE_7, etc.
  if (/ADSENSE.*(?:[5-9]|\d{2,})|AD_?CODE.*(?:[5-9]|\d{2,})/.test(normalized)) {
    return null;
  }

  const clean = str.toUpperCase().replace(/[^A-Z0-9]/g, '');

  // Match OpenAI Key variations
  if (clean.includes('OPENAI') || clean.includes('GPT') || clean.includes('AIKEY')) {
    return 'OPENAI_API_KEY';
  }

  // Match AdSense Code variations (strictly 1 to 4 only; ignore 5, 6, 7+)
  if (
    clean.includes('ADSENSE') ||
    clean.includes('ADCODE') ||
    clean.includes('ADSCODE') ||
    clean.includes('GOOGLEAD') ||
    clean.startsWith('AD')
  ) {
    if (
      /(?:^|[^0-9])([5-9]|\d{2,})(?:[^0-9]|$)/.test(clean) ||
      clean.endsWith('FIVE') ||
      clean.endsWith('SIX') ||
      clean.endsWith('SEVEN')
    ) {
      return null;
    }
    if (/(?:^|[^0-9])1(?:[^0-9]|$)/.test(clean) || clean.endsWith('ONE')) return 'ADSENSE_CODE_1';
    if (/(?:^|[^0-9])2(?:[^0-9]|$)/.test(clean) || clean.endsWith('TWO')) return 'ADSENSE_CODE_2';
    if (/(?:^|[^0-9])3(?:[^0-9]|$)/.test(clean) || clean.endsWith('THREE')) return 'ADSENSE_CODE_3';
    if (/(?:^|[^0-9])4(?:[^0-9]|$)/.test(clean) || clean.endsWith('FOUR')) return 'ADSENSE_CODE_4';
  }

  return null;
}

export function extractConfigValuesFromMatrix(values: string[][]): {
  OPENAI_API_KEY: string;
  ADSENSE_CODE_1: string;
  ADSENSE_CODE_2: string;
  ADSENSE_CODE_3: string;
  ADSENSE_CODE_4: string;
} {
  const configMap = {
    OPENAI_API_KEY: '',
    ADSENSE_CODE_1: '',
    ADSENSE_CODE_2: '',
    ADSENSE_CODE_3: '',
    ADSENSE_CODE_4: '',
  };

  for (let r = 0; r < values.length; r++) {
    const row = values[r];
    if (!row || !Array.isArray(row)) continue;

    for (let c = 0; c < row.length; c++) {
      const cellStr = String(row[c] || '').trim();
      const matchedKey = matchConfigKey(cellStr);
      if (matchedKey && !configMap[matchedKey]) {
        // 1. Check subsequent columns on the same row
        let val = '';
        for (let nextC = c + 1; nextC < row.length; nextC++) {
          if (row[nextC] !== undefined && String(row[nextC]).trim() !== '') {
            val = String(row[nextC]).trim();
            break;
          }
        }
        // 2. Fallback: cell right below (header-column style)
        if (!val && r + 1 < values.length && values[r + 1]?.[c] !== undefined) {
          const cellBelow = String(values[r + 1][c]).trim();
          if (cellBelow && !matchConfigKey(cellBelow)) {
            val = cellBelow;
          }
        }

        if (val) {
          configMap[matchedKey] = val;
        }
      }
    }
  }

  return configMap;
}

export function parseCsvMatrix(text: string): string[][] {
  const cleanText = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const char = cleanText[i];
    const nextChar = cleanText[i + 1];

    if (char === '"') {
      if (inQuotes && nextChar === '"') {
        currentField += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if ((char === '\r' || char === '\n') && !inQuotes) {
      if (currentField || currentRow.length > 0) {
        currentRow.push(currentField.trim());
        rows.push(currentRow);
        currentField = '';
        currentRow = [];
      }
      if (char === '\r' && nextChar === '\n') i++;
    } else {
      currentField += char;
    }
  }

  if (currentField || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    rows.push(currentRow);
  }

  return rows;
}

function extractConfigSheetIdAndGid(rawInput: string): {
  spreadsheetId: string;
  gid: number | null;
} {
  const trimmed = String(rawInput || '').trim() || DEFAULT_CONFIG_SHEET_URL;
  const idMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,128})/);
  const spreadsheetId = idMatch
    ? idMatch[1]
    : /^[a-zA-Z0-9_-]{10,128}$/.test(trimmed)
    ? trimmed
    : '';
  const gidMatch = trimmed.match(/[?&#]gid=([0-9]+)/);
  let gid = gidMatch ? parseInt(gidMatch[1], 10) : null;
  if (gid === null && spreadsheetId === DEFAULT_CONFIG_SPREADSHEET_ID) {
    gid = DEFAULT_CONFIG_GID;
  }
  return { spreadsheetId, gid };
}



async function fetchConfigValuesViaSheetsApi(
  spreadsheetId: string,
  preferredGid: number | null,
  accessToken: string
): Promise<{ targetSheet: string; values: string[][] } | null> {
  const metaRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}?fields=sheets(properties(sheetId,title))`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!metaRes.ok) return null;

  const meta = (await metaRes.json()) as {
    sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
  };
  const sheetList = meta.sheets || [];

  let targetSheet = '';
  if (preferredGid !== null) {
    const match = sheetList.find((s) => s.properties?.sheetId === preferredGid);
    if (match?.properties?.title) targetSheet = match.properties.title;
  }
  if (!targetSheet) {
    const defaultGidSheet = sheetList.find((s) => s.properties?.sheetId === DEFAULT_CONFIG_GID);
    if (defaultGidSheet?.properties?.title) targetSheet = defaultGidSheet.properties.title;
  }
  if (!targetSheet) {
    const configNamed = sheetList.find(
      (s) =>
        s.properties?.title &&
        /^(config|settings|configuration|system_config|systemconfig)$/i.test(
          s.properties.title.trim()
        )
    );
    if (configNamed?.properties?.title) targetSheet = configNamed.properties.title;
  }
  if (!targetSheet) {
    targetSheet = sheetList[0]?.properties?.title || 'Config';
  }

  const escapedName = `'${targetSheet.replace(/'/g, "''")}'!A:Z`;
  const valRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(escapedName)}?valueRenderOption=FORMATTED_VALUE`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!valRes.ok) return null;
  const valJson = (await valRes.json()) as { values?: string[][] };
  return { targetSheet, values: valJson.values || [] };
}

export async function syncArticleConfigFromGoogleSheet(options?: {
  sheetUrl?: string;
  googleToken?: string;
}): Promise<{
  config: StoredArticleConfig;
  populatedFieldsCount: number;
  targetSheet: string;
}> {
  const current = readArticleConfig();
  const targetUrl = (options?.sheetUrl || current.configSheetUrl || DEFAULT_CONFIG_SHEET_URL).trim();
  const { spreadsheetId, gid } = extractConfigSheetIdAndGid(targetUrl);

  if (!spreadsheetId) {
    throw new Error('Invalid Config Google Sheet link or Spreadsheet ID.');
  }

  let matrix: string[][] | null = null;
  let targetSheet = 'Config';

  // 1. Try Admin Google OAuth token if provided
  if (options?.googleToken) {
    const apiData = await fetchConfigValuesViaSheetsApi(spreadsheetId, gid, options.googleToken);
    if (apiData) {
      matrix = apiData.values;
      targetSheet = apiData.targetSheet;
    }
  }

  // 2. Try server-side GOOGLE_SERVICE_ACCOUNT_JSON secret
  if (!matrix) {
    const saToken = await getServiceAccountAccessToken();
    if (saToken) {
      const apiData = await fetchConfigValuesViaSheetsApi(spreadsheetId, gid, saToken);
      if (apiData) {
        matrix = apiData.values;
        targetSheet = apiData.targetSheet;
      }
    }
  }

  // 3. Fallback: public CSV export ("Anyone with the link -> Viewer")
  if (!matrix) {
    const csvUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
      spreadsheetId
    )}/export?format=csv${gid !== null ? `&gid=${gid}` : ''}`;

    const csvRes = await fetch(csvUrl, {
      redirect: 'follow',
      headers: { Accept: 'text/csv,text/plain;q=0.9,*/*;q=0.8' },
    });
    const contentType = (csvRes.headers.get('content-type') || '').toLowerCase();
    const csvText = await csvRes.text();
    const looksLikeHtml =
      contentType.includes('text/html') ||
      /^\s*<!doctype\s+html/i.test(csvText) ||
      /^\s*<html/i.test(csvText);

    if (!csvRes.ok || looksLikeHtml) {
      const err = new Error(
        'Config Google Sheet is private. Click "Authorize Private Sheet", share the Config Sheet as "Anyone with the link (Viewer)", or use "Import Config CSV".'
      ) as Error & { code?: string };
      err.code = 'SHEET_PRIVATE';
      throw err;
    }

    matrix = parseCsvMatrix(csvText);
  }

  const extracted = extractConfigValuesFromMatrix(matrix);
  const nextAdsense: [string, string, string, string] = [
    extracted.ADSENSE_CODE_1 || current.adsenseCodes[0],
    extracted.ADSENSE_CODE_2 || current.adsenseCodes[1],
    extracted.ADSENSE_CODE_3 || current.adsenseCodes[2],
    extracted.ADSENSE_CODE_4 || current.adsenseCodes[3],
  ];

  const populatedFieldsCount =
    (extracted.OPENAI_API_KEY ? 1 : 0) +
    [
      extracted.ADSENSE_CODE_1,
      extracted.ADSENSE_CODE_2,
      extracted.ADSENSE_CODE_3,
      extracted.ADSENSE_CODE_4,
    ].filter((c) => c.trim().length > 0).length;

  const updated: StoredArticleConfig = {
    ...current,
    configSheetUrl: targetUrl,
    adsenseCodes: nextAdsense,
    syncedOpenAiKey: extracted.OPENAI_API_KEY || current.syncedOpenAiKey,
    targetSheet,
    lastSyncedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  writeArticleConfig(updated);
  return { config: updated, populatedFieldsCount, targetSheet };
}

export function importArticleConfigFromCsvText(csvText: string): {
  config: StoredArticleConfig;
  populatedFieldsCount: number;
  ignoredKeys: string[];
} {
  const rows = parseCsvMatrix(csvText);
  if (rows.length === 0) {
    throw new Error('Config CSV file is empty.');
  }

  const ignoredKeys: string[] = [];
  for (const row of rows) {
    if (!row || row.length < 2) continue;
    const rawKey = String(row[0] || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
    if (rawKey.startsWith('ADSENSE_CODE_') && !matchConfigKey(rawKey)) {
      ignoredKeys.push(rawKey);
    }
  }

  const extracted = extractConfigValuesFromMatrix(rows);
  const populatedFieldsCount =
    (extracted.OPENAI_API_KEY ? 1 : 0) +
    [
      extracted.ADSENSE_CODE_1,
      extracted.ADSENSE_CODE_2,
      extracted.ADSENSE_CODE_3,
      extracted.ADSENSE_CODE_4,
    ].filter((c) => c.trim().length > 0).length;

  if (populatedFieldsCount === 0) {
    throw new Error(
      'No matching configuration keys (OPENAI_API_KEY, ADSENSE_CODE_1–4) found in the CSV.'
    );
  }

  const current = readArticleConfig();
  const updated: StoredArticleConfig = {
    ...current,
    adsenseCodes: [
      extracted.ADSENSE_CODE_1 || current.adsenseCodes[0],
      extracted.ADSENSE_CODE_2 || current.adsenseCodes[1],
      extracted.ADSENSE_CODE_3 || current.adsenseCodes[2],
      extracted.ADSENSE_CODE_4 || current.adsenseCodes[3],
    ],
    syncedOpenAiKey: extracted.OPENAI_API_KEY || current.syncedOpenAiKey,
    targetSheet: 'Imported CSV',
    lastSyncedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  writeArticleConfig(updated);
  return { config: updated, populatedFieldsCount, ignoredKeys };
}

export async function pushArticleConfigToGoogleSheet(options?: {
  sheetUrl?: string;
  adsenseCodes?: [string, string, string, string];
}): Promise<{
  config: StoredArticleConfig;
  targetSheet: string;
  updatedCount: number;
}> {
  const current = readArticleConfig();
  const targetUrl = (options?.sheetUrl || current.configSheetUrl || DEFAULT_CONFIG_SHEET_URL).trim();
  const codesToWrite = options?.adsenseCodes
    ? normalizeAdsenseCodes(options.adsenseCodes)
    : current.adsenseCodes;

  const result = await writeAdsenseConfigToGoogleSheet({
    sheetUrl: targetUrl,
    defaultGid: DEFAULT_CONFIG_GID,
    adsenseCodes: codesToWrite,
    matchKeyFn: matchConfigKey,
  });

  const updated: StoredArticleConfig = {
    ...current,
    configSheetUrl: targetUrl,
    adsenseCodes: codesToWrite,
    targetSheet: result.targetSheet,
    updatedAt: new Date().toISOString(),
  };
  writeArticleConfig(updated);
  return {
    config: updated,
    targetSheet: result.targetSheet,
    updatedCount: result.updatedCount,
  };
}
