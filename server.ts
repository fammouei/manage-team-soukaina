import 'dotenv/config';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  DEFAULT_CONFIG_SHEET_URL,
  importArticleConfigFromCsvText,
  normalizeAdsenseCodes,
  normalizeOpenAiModel,
  pushArticleConfigToGoogleSheet,
  readArticleConfig,
  syncArticleConfigFromGoogleSheet,
  toPublicAdminArticleConfig,
  writeArticleConfig,
} from './server/articleConfig';
import {
  generateAdSenseArticleWithOpenAI,
  type GeneratedArticlePayload,
} from './server/articleGenerator';
import {
  ensureUrlColumnInGoogleSheet,
  fetchSpreadsheetTitle,
  getServiceAccountAccessToken,
  getServiceAccountStatus,
  testSheetWriteAccess,
  writePostProgressToGoogleSheet,
  writePostUrlToGoogleSheet,
} from './server/googleSheetsService';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, 'data');
const DRIVE_CACHE_DIR = path.resolve(DATA_DIR, 'drive-cache');
const STORE_FILE = path.resolve(DATA_DIR, 'workflow-store.json');
fs.mkdirSync(DRIVE_CACHE_DIR, { recursive: true });

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,80}$/;
const VALID_DRIVE_FILE_ID_REGEX = /^[a-zA-Z0-9_-]{10,128}$/;
const VALID_GID_REGEX = /^[0-9]{1,20}$/;
const VALID_DATE_REGEX = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
const DAILY_UNIQUE_POSTS = 20;

// =========================================================================
// DATA MODELS & ATOMIC PERSISTENT STORE
// =========================================================================

interface ParsedSheetPost {
  id: string;
  rowNumber: number;
  imageRaw: string;
  driveFileId: string;
  comment: string;
  commentMissing: boolean;
  /** Server-only source columns used strictly for AdSense HTML generation (NEVER exposed to workers) */
  sourceTitle?: string;
  sourceStory?: string;
}

interface DailyAssignedPost {
  slot: number; // 1..40 (1..20 = List A forward 1->20, 21..40 = List B reverse 20->1)
  list: 'A' | 'B';
  listLabel: string;
  originalIndex: number; // 1..20 (List A: 1..20, List B: 20..1)
  postId: string;
  postKey: string; // Base sheet post key — permanently locked once validated
  stepKey: string; // Unique per slot (${postKey}::A or ${postKey}::B) so all 40 slots validate independently
  sourceSheetId?: string | null; // Set when assigned from a Shared Story Database Sheet
  sourceRowNumber?: number | null; // Exact 1-based row number in the source Google Sheet
  carriedOverFromDate?: string | null; // Set when carried over unvalidated from a previous day
  imageRaw: string;
  driveFileId: string;
  comment: string;
  baseComment?: string; // Original COMMENT before worker appends their validated blog link
  commentMissing: boolean;
  validated: boolean;
  validatedAt: string | null;
  errorNote: string | null;
  addedLink?: string | null;
  /** Server-only cached generated article & raw source (stripped from worker dashboard payloads) */
  generatedHtml?: string | null;
  generatedArticle?: GeneratedArticlePayload | null;
  _sourceTitle?: string;
  _sourceStory?: string;
}

const FULL_STORY_FOOTER = '𝙁𝙪𝙡𝙡 𝙎𝙩𝙤𝙧𝙮 👇';

function stripCommentFooter(rawComment: string): string {
  const normalized = (rawComment || '').replace(/\r\n/g, '\n').trimEnd();
  if (!normalized) return '';

  const lines = normalized.split('\n');
  let endIdx = lines.length - 1;

  // Strip trailing empty lines, existing trailing URL lines, or existing "Full Story" footer lines
  while (endIdx >= 0) {
    const line = lines[endIdx].trim();
    if (
      line.length === 0 ||
      /^https?:\/\/\S+$/i.test(line) ||
      line === FULL_STORY_FOOTER ||
      /^(?:full\s+story|read\s+more)\s*[👇↓:]?$/i.test(line)
    ) {
      endIdx--;
      continue;
    }
    break;
  }

  return lines.slice(0, endIdx + 1).join('\n').trimEnd();
}

function formatWorkerComment(baseComment: string, linkUrl?: string | null): string {
  const cleanBase = stripCommentFooter(baseComment);
  const cleanLink = (linkUrl || '').trim();
  if (cleanBase && cleanLink) {
    return `${cleanBase}\n\n${FULL_STORY_FOOTER}\n\n${cleanLink}`;
  }
  if (cleanBase) {
    return `${cleanBase}\n\n${FULL_STORY_FOOTER}`;
  }
  if (cleanLink) {
    return `${FULL_STORY_FOOTER}\n\n${cleanLink}`;
  }
  return '';
}

function appendLinkToComment(baseComment: string, linkUrl: string): string {
  return formatWorkerComment(baseComment, linkUrl);
}

function toPublicWorkerPost(post: DailyAssignedPost) {
  const effectiveComment = formatWorkerComment(
    post.baseComment ?? post.comment,
    post.addedLink ?? null
  );
  return {
    slot: post.slot,
    list: post.list,
    listLabel: post.listLabel,
    originalIndex: post.originalIndex,
    postId: post.postId,
    postKey: post.postKey,
    stepKey: post.stepKey,
    carriedOverFromDate: post.carriedOverFromDate ?? null,
    imageRaw: post.imageRaw,
    driveFileId: post.driveFileId,
    comment: effectiveComment,
    commentMissing: effectiveComment.trim().length === 0,
    validated: post.validated,
    validatedAt: post.validatedAt,
    errorNote: post.errorNote,
    addedLink: post.addedLink ?? null,
    hasGeneratedHtml: Boolean(
      post.generatedArticle && post.generatedArticle.generatorVersion === 'openai-v1'
    ),
    generatedTitle:
      post.generatedArticle && post.generatedArticle.generatorVersion === 'openai-v1'
        ? post.generatedArticle.finalTitle || null
        : null,
  };
}


function isValidHttpUrl(raw: string): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed || trimmed.length > 2048 || /\s/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!parsed.hostname || !parsed.hostname.includes('.')) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}



interface WorkerDailyBatch {
  date: string; // YYYY-MM-DD
  dayNumber: number;
  uniquePostCount: number; // Up to 20 unique posts (unvalidated carryover + fresh sheet posts)
  carriedOverCount: number; // How many of today's posts carried over unvalidated from earlier days
  createdAt: string;
  completedAt: string | null;
  posts: DailyAssignedPost[]; // 40 steps: List A (1->20) + List B (20->1)
}

interface QueuedWorkerPost {
  sourceSheetId: string;
  sourceRowNumber?: number;
  postKey: string;
  postId: string;
  imageRaw: string;
  driveFileId: string;
  comment: string;
  commentMissing: boolean;
  sourceTitle: string;
  sourceStory: string;
  addedAt: string;
}

interface SharedStorySheetRecord {
  id: string;
  name: string;
  sheetUrl: string;
  spreadsheetId: string;
  gid: string;
  totalPosts: number;
  duplicateIdsSkipped: number;
  revision: number;
  replacedCount: number;
  createdAt: string;
  updatedAt: string;
  distribution: Record<string, { workerName: string; assignedCount: number }>;
}

interface WorkerRecord {
  id: string;
  /** Cryptographically random private token used in the worker's exclusive share link (?w=<accessToken>) */
  accessToken: string;
  name: string;
  active: boolean;
  sheetUrl: string;
  createdAt: string;
  updatedAt: string;
  /** FIFO backlog of posts distributed to this worker from Shared Story Database Sheets */
  queuedPosts: QueuedWorkerPost[];
  /** Permanent lock of every base postKey EVER VALIDATED by this worker — NEVER repeated on future days */
  validatedPostKeys: string[];
  /** Legacy mirror kept in sync with validatedPostKeys */
  usedPostKeys: string[];
  dailyBatches: Record<string, WorkerDailyBatch>;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  lastSyncStats: {
    sheetTotalPosts: number;
    remainingFreshPosts: number;
    duplicateRowsSkipped: number;
  };
}

interface AdminAuthRecord {
  passwordSalt: string;
  passwordHash: string;
  sessionSecret: string;
  createdAt: string;
}

interface WorkflowStore {
  version: number;
  timezone: string;
  adminAuth: AdminAuthRecord | null;
  sharedSheets: SharedStorySheetRecord[];
  workers: Record<string, WorkerRecord>;
}

const DEFAULT_TIMEZONE = 'Africa/Casablanca';

function isValidTimezone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function getDatePartsInTz(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const tz = isValidTimezone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || '0');
  const rawHour = get('hour');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: get('minute'),
    second: get('second'),
  };
}

function getTodayDateString(timeZone = DEFAULT_TIMEZONE): string {
  const p = getDatePartsInTz(new Date(), timeZone);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

function getMsUntilNextMidnight(timeZone = DEFAULT_TIMEZONE): number {
  const now = new Date();
  const p = getDatePartsInTz(now, timeZone);
  const secondsPassed = p.hour * 3600 + p.minute * 60 + p.second;
  const remainingSec = Math.max(1, 86400 - secondsPassed);
  return Math.max(1000, remainingSec * 1000 - now.getMilliseconds());
}

function generatePrivateToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

function hashAdminPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyAdminPassword(password: string, salt: string, expectedHashHex: string): boolean {
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

const ADMIN_SESSION_COOKIE = 'fahd_admin_session';
const ADMIN_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function createAdminSessionToken(sessionSecret: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      exp: Date.now() + ADMIN_SESSION_TTL_MS,
      nonce: crypto.randomBytes(12).toString('hex'),
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', sessionSecret)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminSessionToken(token: string, sessionSecret: string): boolean {
  if (!token || !sessionSecret) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return false;

  try {
    const expectedSig = crypto
      .createHmac('sha256', sessionSecret)
      .update(payloadB64)
      .digest();
    const providedSig = Buffer.from(sigB64, 'base64url');
    if (expectedSig.length !== providedSig.length) return false;
    if (!crypto.timingSafeEqual(expectedSig, providedSig)) return false;

    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as {
      exp?: number;
    };
    return typeof payload.exp === 'number' && payload.exp > Date.now();
  } catch {
    return false;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function extractAdminSessionToken(req: Request): string {
  const headerToken = req.headers['x-admin-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[ADMIN_SESSION_COOKIE] || '';
}

function isAdminAuthenticated(req: Request, store: WorkflowStore): boolean {
  if (!store.adminAuth) return false;
  const token = extractAdminSessionToken(req);
  return verifyAdminSessionToken(token, store.adminAuth.sessionSecret);
}

function setAdminSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const maxAge = Math.floor(ADMIN_SESSION_TTL_MS / 1000);
  const parts = [
    `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
  ];
  if (isHttps) {
    parts.push('SameSite=None', 'Secure');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearAdminSessionCookie(req: Request, res: Response): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${ADMIN_SESSION_COOKIE}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
  ];
  if (isHttps) {
    parts.push('SameSite=None', 'Secure');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function findWorkerByPrivateToken(
  store: WorkflowStore,
  token: string,
  allowAdminIdFallback = false
): WorkerRecord | null {
  const providedBuf = Buffer.from(token, 'utf-8');
  for (const w of Object.values(store.workers)) {
    if (!w.accessToken) continue;
    const expectedBuf = Buffer.from(w.accessToken, 'utf-8');
    if (
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return w;
    }
  }
  if (allowAdminIdFallback && store.workers[token]) {
    return store.workers[token];
  }
  return null;
}

function readStore(): WorkflowStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const raw = fs.readFileSync(STORE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<WorkflowStore>;
      if (parsed && typeof parsed.workers === 'object' && parsed.workers !== null) {
        let migrated = false;
        for (const w of Object.values(parsed.workers)) {
          const legacy = w as WorkerRecord & {
            group1SheetUrl?: string;
            lastSyncStats?: {
              sheetTotalPosts?: number;
              remainingFreshPosts?: number;
              group1Total?: number;
              group1RemainingFresh?: number;
              duplicateRowsSkipped?: number;
            };
          };
          if (!legacy.accessToken) {
            legacy.accessToken = generatePrivateToken();
            migrated = true;
          }
          if (typeof legacy.sheetUrl !== 'string') {
            legacy.sheetUrl = legacy.group1SheetUrl || '';
            migrated = true;
          }
          if (typeof legacy.lastSyncStats?.sheetTotalPosts !== 'number') {
            legacy.lastSyncStats = {
              sheetTotalPosts: legacy.lastSyncStats?.group1Total || 0,
              remainingFreshPosts: legacy.lastSyncStats?.group1RemainingFresh || 0,
              duplicateRowsSkipped: legacy.lastSyncStats?.duplicateRowsSkipped || 0,
            };
            migrated = true;
          }
          if (!Array.isArray(legacy.queuedPosts)) {
            legacy.queuedPosts = [];
            migrated = true;
          }
          if (!Array.isArray(legacy.validatedPostKeys)) {
            const validatedSet = new Set<string>();
            for (const batch of Object.values(legacy.dailyBatches || {})) {
              for (const step of batch.posts || []) {
                if (step.validated && step.postKey) {
                  validatedSet.add(step.postKey);
                }
              }
            }
            legacy.validatedPostKeys = Array.from(validatedSet);
            legacy.usedPostKeys = [...legacy.validatedPostKeys];
            migrated = true;
          }
        }
        const sharedSheets = Array.isArray(parsed.sharedSheets) ? parsed.sharedSheets : [];
        if (!Array.isArray(parsed.sharedSheets)) {
          migrated = true;
        }
        const store: WorkflowStore = {
          version: parsed.version || 4,
          timezone:
            typeof parsed.timezone === 'string' && isValidTimezone(parsed.timezone)
              ? parsed.timezone
              : DEFAULT_TIMEZONE,
          adminAuth: parsed.adminAuth || null,
          sharedSheets,
          workers: parsed.workers,
        };
        if (migrated) {
          writeStore(store);
        }
        return store;
      }
    }
  } catch (err) {
    console.error('Failed to read workflow store:', err);
  }
  return {
    version: 4,
    timezone: DEFAULT_TIMEZONE,
    adminAuth: null,
    sharedSheets: [],
    workers: {},
  };
}

function writeStore(store: WorkflowStore): void {
  const tmpFile = `${STORE_FILE}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(store, null, 2), 'utf-8');
  fs.renameSync(tmpFile, STORE_FILE);
}

function sanitizeSlug(input: string, prefix = 'wrk'): string {
  const clean = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const rand = Math.random().toString(36).slice(2, 6);
  return `${prefix}_${clean || 'worker'}_${rand}`;
}

// =========================================================================
// SAFE GOOGLE SHEETS & DRIVE FETCHING UTILITIES
// =========================================================================

function isAllowedGoogleHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'docs.google.com' ||
    host === 'drive.google.com' ||
    host === 'sheets.googleapis.com' ||
    host === 'www.googleapis.com' ||
    host === 'drive.usercontent.google.com' ||
    host.endsWith('.googleusercontent.com')
  );
}

function isSafePublicHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^\[?(fe80|fc00|fd)/i.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchGoogleSafe(
  initialUrl: string,
  headers: Record<string, string> = {},
  maxRedirects = 5
): Promise<globalThis.Response> {
  let currentUrl = initialUrl;
  const reqHeaders = { ...headers };
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const parsed = new URL(currentUrl);
    if (parsed.protocol !== 'https:' || !isAllowedGoogleHost(parsed.hostname)) {
      throw new Error(`Disallowed redirect host: ${parsed.hostname}`);
    }
    const res = await fetch(currentUrl, {
      headers: reqHeaders,
      redirect: 'manual',
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) return res;
      const nextUrl = new URL(location, currentUrl).toString();
      if (new URL(nextUrl).hostname.toLowerCase() === 'accounts.google.com') {
        return res;
      }
      currentUrl = nextUrl;
      if (!new URL(currentUrl).hostname.toLowerCase().endsWith('googleapis.com')) {
        delete reqHeaders.Authorization;
      }
      continue;
    }
    return res;
  }
  throw new Error('Too many redirects while contacting Google.');
}

function extractSpreadsheetInfo(input: string): { spreadsheetId: string; gid: string } {
  const trimmed = (input || '').trim();
  if (!trimmed) return { spreadsheetId: '', gid: '' };

  let spreadsheetId = '';
  const urlMatch = trimmed.match(/spreadsheets\/d\/([a-zA-Z0-9_-]{10,128})/i);
  if (urlMatch?.[1]) {
    spreadsheetId = urlMatch[1];
  } else if (VALID_DRIVE_FILE_ID_REGEX.test(trimmed)) {
    spreadsheetId = trimmed;
  }

  let gid = '';
  const gidMatch = trimmed.match(/[?&#]gid=([0-9]{1,20})/i);
  if (gidMatch?.[1] && VALID_GID_REGEX.test(gidMatch[1])) {
    gid = gidMatch[1];
  }

  return { spreadsheetId, gid };
}

function extractDriveFileIdServer(input: string): string {
  const trimmed = (input || '').trim();
  if (!trimmed) return '';
  if (/^[a-zA-Z0-9_-]{18,80}$/.test(trimmed) && !trimmed.includes('http')) {
    return trimmed;
  }
  const formulaMatch = trimmed.match(/=IMAGE\(\s*"([^"]+)"/i);
  const candidate = formulaMatch ? formulaMatch[1] : trimmed;

  const patterns = [
    /drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,128})/i,
    /drive\.google\.com\/open\?[^#]*id=([a-zA-Z0-9_-]{10,128})/i,
    /drive\.google\.com\/uc\?[^#]*id=([a-zA-Z0-9_-]{10,128})/i,
    /drive\.google\.com\/thumbnail\?[^#]*id=([a-zA-Z0-9_-]{10,128})/i,
    /docs\.google\.com\/uc\?[^#]*id=([a-zA-Z0-9_-]{10,128})/i,
    /lh3\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]{10,128})/i,
    /drive\.usercontent\.google\.com\/download\?[^#]*id=([a-zA-Z0-9_-]{10,128})/i,
    /[?&]id=([a-zA-Z0-9_-]{15,128})/i,
  ];
  for (const regex of patterns) {
    const match = candidate.match(regex);
    if (match?.[1]) return match[1];
  }
  return '';
}

function parseCsv(text: string): string[][] {
  const input = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        if (input[i + 1] === '\n') i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

function detectColumnsFromHeaders(headers: string[]): {
  idColumn: string;
  imageColumn: string;
  commentColumn: string;
  splitPart1Column: string;
  titleColumn: string;
  storyColumn: string;
} {
  const normalized = headers.map((h) => ({ raw: h, key: h.trim().toLowerCase() }));
  const findMatch = (candidates: string[]): string => {
    for (const candidate of candidates) {
      const exact = normalized.find((h) => h.key === candidate);
      if (exact) return exact.raw;
    }
    for (const candidate of candidates) {
      const partial = normalized.find((h) => h.key.includes(candidate));
      if (partial) return partial.raw;
    }
    return '';
  };

  const primaryCommentColumn = findMatch([
    'comment',
    'comments',
    'caption',
    'post comment',
    'post_comment',
  ]);
  const splitPart1Column = findMatch([
    'split part 1',
    'split_part_1',
    'split part1',
    'splitpart1',
  ]);

  return {
    idColumn: findMatch(['id', 'post id', 'post_id', 'record id', 'record_id']),
    imageColumn: findMatch(['image', 'image url', 'image link', 'drive image', 'photo', 'picture', 'img']),
    commentColumn: primaryCommentColumn || splitPart1Column,
    splitPart1Column,
    titleColumn: findMatch(['title']),
    storyColumn: findMatch(['story']),
  };
}

function extractSafePostsFromMatrix(values: string[][]): {
  posts: ParsedSheetPost[];
  duplicateIdsSkipped: number;
  error: string | null;
} {
  if (values.length < 1) {
    return { posts: [], duplicateIdsSkipped: 0, error: null };
  }

  const headers = values[0].map((h) => String(h ?? '').trim());
  const detected = detectColumnsFromHeaders(headers);

  const findIdx = (col: string) =>
    col ? headers.findIndex((h) => h.toLowerCase() === col.toLowerCase()) : -1;

  const idIdx = findIdx(detected.idColumn);
  const imageIdx = findIdx(detected.imageColumn);
  const commentIdx = findIdx(detected.commentColumn);
  const splitPart1Idx = findIdx(detected.splitPart1Column);
  const titleIdx = findIdx(detected.titleColumn);
  const storyIdx = findIdx(detected.storyColumn);

  if (imageIdx === -1 && commentIdx === -1 && splitPart1Idx === -1) {
    return {
      posts: [],
      duplicateIdsSkipped: 0,
      error: `Could not find Image or COMMENT / Split Part 1 columns. Headers found: ${headers.filter(Boolean).join(', ') || '(none)'}.`,
    };
  }

  const seenIds = new Set<string>();
  let duplicateIdsSkipped = 0;
  const posts: ParsedSheetPost[] = [];

  for (let i = 1; i < values.length; i++) {
    const row = values[i] || [];
    const rawId = idIdx >= 0 ? String(row[idIdx] ?? '').trim() : '';
    const imageRaw = imageIdx >= 0 ? String(row[imageIdx] ?? '').trim().slice(0, 2048) : '';
    const primaryCommentRaw = commentIdx >= 0 ? String(row[commentIdx] ?? '').slice(0, 10000) : '';
    const splitPart1Raw = splitPart1Idx >= 0 ? String(row[splitPart1Idx] ?? '').slice(0, 10000) : '';
    const commentRaw = primaryCommentRaw.trim() ? primaryCommentRaw : splitPart1Raw;
    const titleRaw = titleIdx >= 0 ? String(row[titleIdx] ?? '').trim().slice(0, 1000) : '';
    const storyRaw = storyIdx >= 0 ? String(row[storyIdx] ?? '').trim().slice(0, 50000) : '';

    if (!rawId && !imageRaw && !commentRaw.trim()) continue;

    const postId = (rawId || `ROW-${i + 1}`).slice(0, 128);
    const dedupKey = postId.toLowerCase();
    if (seenIds.has(dedupKey)) {
      duplicateIdsSkipped++;
      continue;
    }
    seenIds.add(dedupKey);

    posts.push({
      id: postId,
      rowNumber: i + 1,
      imageRaw,
      driveFileId: extractDriveFileIdServer(imageRaw),
      comment: commentRaw,
      commentMissing: commentRaw.trim().length === 0,
      sourceTitle: titleRaw,
      sourceStory: storyRaw,
    });
  }

  return { posts, duplicateIdsSkipped, error: null };
}

async function fetchSheetPostsFromUrl(
  rawUrl: string,
  googleToken = ''
): Promise<{
  spreadsheetId: string;
  gid: string;
  posts: ParsedSheetPost[];
  duplicateIdsSkipped: number;
}> {
  const { spreadsheetId, gid } = extractSpreadsheetInfo(rawUrl);
  if (!spreadsheetId || !VALID_DRIVE_FILE_ID_REGEX.test(spreadsheetId)) {
    throw new Error('Invalid Google Sheets link.');
  }

  // Optional authorized path for private sheets (Admin OAuth token OR server Service Account)
  const effectiveToken = googleToken || (await getServiceAccountAccessToken()) || '';
  if (effectiveToken) {
    try {
      const metaRes = await fetchGoogleSafe(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
          spreadsheetId
        )}?fields=sheets(properties(sheetId,title))`,
        { Authorization: `Bearer ${effectiveToken}` }
      );
      if (metaRes.ok) {
        const meta = (await metaRes.json()) as {
          sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
        };
        const sheets = meta.sheets || [];
        let tabTitle = sheets[0]?.properties?.title || 'Sheet1';
        if (gid) {
          const found = sheets.find((s) => String(s.properties?.sheetId ?? '') === gid);
          if (found?.properties?.title) tabTitle = found.properties.title;
        }
        const escaped = `'${tabTitle.replace(/'/g, "''")}'`;
        const valRes = await fetchGoogleSafe(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
            spreadsheetId
          )}/values/${encodeURIComponent(escaped)}?valueRenderOption=FORMATTED_VALUE`,
          { Authorization: `Bearer ${effectiveToken}` }
        );
        if (valRes.ok) {
          const valJson = (await valRes.json()) as { values?: string[][] };
          const parsed = extractSafePostsFromMatrix(valJson.values || []);
          if (parsed.error) throw new Error(parsed.error);
          return {
            spreadsheetId,
            gid,
            posts: parsed.posts,
            duplicateIdsSkipped: parsed.duplicateIdsSkipped,
          };
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Could not find')) throw err;
    }
  }

  // Direct link read for sheets shared with "Anyone with the link -> Viewer"
  const csvUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
    spreadsheetId
  )}/export?format=csv${gid ? `&gid=${encodeURIComponent(gid)}` : ''}`;

  const csvRes = await fetchGoogleSafe(csvUrl, {
    Accept: 'text/csv,text/plain;q=0.9,*/*;q=0.8',
  });
  const contentType = (csvRes.headers.get('content-type') || '').toLowerCase();

  if (
    csvRes.status === 401 ||
    csvRes.status === 403 ||
    (csvRes.status >= 300 && csvRes.status < 400) ||
    contentType.includes('text/html')
  ) {
    const err = new Error(
      'Google Sheet is private. Set Share -> "Anyone with the link (Viewer)" or authorize Google access.'
    ) as Error & { code?: string };
    err.code = 'SHEET_PRIVATE';
    throw err;
  }

  if (!csvRes.ok) {
    throw new Error(`Could not load Google Sheet (HTTP ${csvRes.status}).`);
  }

  const csvText = await csvRes.text();
  const parsed = extractSafePostsFromMatrix(parseCsv(csvText));
  if (parsed.error) {
    throw new Error(parsed.error);
  }

  return {
    spreadsheetId,
    gid,
    posts: parsed.posts,
    duplicateIdsSkipped: parsed.duplicateIdsSkipped,
  };
}

function getLockedValidatedPostKeys(worker: WorkerRecord, excludeDate?: string): Set<string> {
  const locked = new Set<string>(worker.validatedPostKeys || []);
  for (const [batchDate, batch] of Object.entries(worker.dailyBatches || {})) {
    if (excludeDate && batchDate === excludeDate) continue;
    for (const step of batch.posts || []) {
      if (step.validated && step.postKey) {
        locked.add(step.postKey);
      }
    }
  }
  return locked;
}

function isPostValidatedAnywhere(worker: WorkerRecord, postKey: string): boolean {
  for (const batch of Object.values(worker.dailyBatches || {})) {
    for (const step of batch.posts || []) {
      if (step.postKey === postKey && step.validated) {
        return true;
      }
    }
  }
  return false;
}

function isPostFromSharedSheet(
  step: { sourceSheetId?: string | null; postKey?: string },
  sheetId: string
): boolean {
  if (step.sourceSheetId === sheetId) return true;
  if (typeof step.postKey === 'string') {
    return (
      step.postKey.startsWith(`db_${sheetId}::`) ||
      step.postKey.startsWith(`db_${sheetId}_r`)
    );
  }
  return false;
}

function makeSharedPostKey(sheetId: string, revision: number, postId: string): string {
  const revPart = revision > 1 ? `_r${revision}` : '';
  return `db_${sheetId}${revPart}::${postId.trim().toLowerCase()}`;
}

function summarizeSharedSheetForAdmin(
  sheet: SharedStorySheetRecord,
  workers: Record<string, WorkerRecord>,
  date: string
) {
  let queuedRemaining = 0;
  let assignedToday = 0;
  let validatedUnique = 0;
  const workerBreakdown: Array<{
    workerId: string;
    workerName: string;
    assignedCount: number;
    remainingCount: number;
  }> = [];

  const allWorkers = Object.values(workers).sort((a, b) => a.name.localeCompare(b.name));
  for (const w of allWorkers) {
    const locked = getLockedValidatedPostKeys(w);
    const todayBatch = w.dailyBatches[date];
    const todayKeys = new Set<string>();
    const validatedHere = new Set<string>();

    for (const batch of Object.values(w.dailyBatches || {})) {
      for (const step of batch.posts || []) {
        if (!isPostFromSharedSheet(step, sheet.id)) continue;
        if (step.validated) {
          validatedHere.add(step.postKey);
        }
      }
    }
    validatedUnique += validatedHere.size;

    if (todayBatch) {
      for (const step of todayBatch.posts || []) {
        if ((step.list === 'A' || !step.list) && isPostFromSharedSheet(step, sheet.id)) {
          todayKeys.add(step.postKey);
        }
      }
    }
    assignedToday += todayKeys.size;

    const remainingForWorker = (w.queuedPosts || []).filter(
      (q) =>
        q.sourceSheetId === sheet.id &&
        !locked.has(q.postKey) &&
        !todayKeys.has(q.postKey)
    ).length;
    queuedRemaining += remainingForWorker;

    const distEntry = sheet.distribution?.[w.id];
    if (distEntry || remainingForWorker > 0 || todayKeys.size > 0) {
      workerBreakdown.push({
        workerId: w.id,
        workerName: w.name,
        assignedCount: distEntry?.assignedCount ?? remainingForWorker + todayKeys.size + validatedHere.size,
        remainingCount: remainingForWorker,
      });
    }
  }

  return {
    id: sheet.id,
    name: sheet.name,
    sheetUrl: sheet.sheetUrl,
    totalPosts: sheet.totalPosts,
    duplicateIdsSkipped: sheet.duplicateIdsSkipped,
    revision: sheet.revision || 1,
    replacedCount: sheet.replacedCount || 0,
    createdAt: sheet.createdAt,
    updatedAt: sheet.updatedAt,
    queuedRemaining,
    assignedToday,
    validatedUnique,
    workerBreakdown,
  };
}

/**
 * ZERO-WASTE + STRICT ZERO-REPEAT-VALIDATED DAILY 20->40 MIRROR ENGINE:
 * 1. STRICT LOCK ON VALIDATED POSTS: Any post that was EVER validated (List A or List B)
 *    is permanently locked in worker.validatedPostKeys and is FORBIDDEN from ever appearing again.
 * 2. ZERO-WASTE CARRYOVER: Any post from yesterday / earlier days that was NEVER validated
 *    (e.g. worker took a day off or couldn't finish all posts) automatically carries over first!
 * 3. FRESH TOP-UP: Remaining slots up to 20 are filled FIFO from the worker's Shared Story
 *    Database queue (oldest sheets first, newly added sheets stacked behind) and/or optional personal sheetUrl.
 * 4. 20 -> 40 MIRROR:
 *    - List A (Slots 1..20): Forward order 1 -> 20 (Post #1..#20)
 *    - List B (Slots 21..40): Reverse order 20 -> 1 (Post #20..#1)
 */
async function syncAndEnsureDailyBatch(
  worker: WorkerRecord,
  targetDate: string,
  googleToken = ''
): Promise<{ batch: WorkerDailyBatch; addedCount: number; carriedOverCount: number }> {
  if (!Array.isArray(worker.queuedPosts)) {
    worker.queuedPosts = [];
  }

  const hasPersonalSheet = Boolean(worker.sheetUrl && worker.sheetUrl.trim());
  let sheetData: {
    spreadsheetId: string;
    gid: string;
    posts: ParsedSheetPost[];
    duplicateIdsSkipped: number;
  } | null = null;

  if (hasPersonalSheet) {
    sheetData = await fetchSheetPostsFromUrl(worker.sheetUrl, googleToken);
  }

  const makeKey = (spreadsheetId: string, gid: string, postId: string) =>
    `${spreadsheetId}:${gid || '0'}::${postId.trim().toLowerCase()}`;

  // Build map of latest data from queued shared posts + personal sheet so carryover picks up updates
  const latestByKey = new Map<
    string,
    {
      id: string;
      sourceSheetId: string | null;
      sourceRowNumber: number | null;
      imageRaw: string;
      driveFileId: string;
      comment: string;
      commentMissing: boolean;
      sourceTitle: string;
      sourceStory: string;
    }
  >();

  for (const q of worker.queuedPosts) {
    latestByKey.set(q.postKey, {
      id: q.postId,
      sourceSheetId: q.sourceSheetId,
      sourceRowNumber: typeof q.sourceRowNumber === 'number' ? q.sourceRowNumber : null,
      imageRaw: q.imageRaw,
      driveFileId: q.driveFileId,
      comment: q.comment,
      commentMissing: q.commentMissing,
      sourceTitle: q.sourceTitle || '',
      sourceStory: q.sourceStory || '',
    });
  }

  if (sheetData) {
    for (const raw of sheetData.posts) {
      const pk = makeKey(sheetData.spreadsheetId, sheetData.gid, raw.id);
      latestByKey.set(pk, {
        id: raw.id,
        sourceSheetId: null,
        sourceRowNumber: typeof raw.rowNumber === 'number' ? raw.rowNumber : null,
        imageRaw: raw.imageRaw,
        driveFileId: raw.driveFileId,
        comment: raw.comment,
        commentMissing: raw.commentMissing,
        sourceTitle: raw.sourceTitle || '',
        sourceStory: raw.sourceStory || '',
      });
    }
  }

  // Strictly locked posts: EVERY post ever validated on past days (or permanently recorded)
  const lockedFromPastDays = getLockedValidatedPostKeys(worker, targetDate);

  let existingBatch = worker.dailyBatches[targetDate];
  const existingDayCount = Object.keys(worker.dailyBatches).length;

  if (!existingBatch) {
    existingBatch = {
      date: targetDate,
      dayNumber: existingDayCount + 1,
      uniquePostCount: 0,
      carriedOverCount: 0,
      createdAt: new Date().toISOString(),
      completedAt: null,
      posts: [],
    };
  }

  // 1. Keep posts already assigned to targetDate (preserving List A & List B validation, link, and generated article states)
  const existingStepMap = new Map<string, DailyAssignedPost>();
  const basePosts: Array<{
    postId: string;
    postKey: string;
    sourceSheetId: string | null;
    sourceRowNumber: number | null;
    carriedOverFromDate: string | null;
    imageRaw: string;
    driveFileId: string;
    comment: string;
    baseComment: string;
    commentMissing: boolean;
    addedLink: string | null;
    generatedArticle: GeneratedArticlePayload | null;
    sourceTitle: string;
    sourceStory: string;
  }> = [];
  const todayBaseKeys = new Set<string>();

  for (const step of existingBatch.posts) {
    const key = step.stepKey || `${step.postKey}::${step.list || 'A'}`;
    existingStepMap.set(key, step);

    if ((step.list === 'A' || !step.list) && !todayBaseKeys.has(step.postKey)) {
      todayBaseKeys.add(step.postKey);
      const latestRow = latestByKey.get(step.postKey);
      const rawBaseComment = step.baseComment ?? step.comment;
      const baseComment = rawBaseComment.trim()
        ? rawBaseComment
        : latestRow?.comment || rawBaseComment;
      const addedLink = step.addedLink ?? null;
      const effectiveComment = addedLink ? appendLinkToComment(baseComment, addedLink) : baseComment;
      basePosts.push({
        postId: step.postId,
        postKey: step.postKey,
        sourceSheetId: step.sourceSheetId ?? latestRow?.sourceSheetId ?? null,
        sourceRowNumber: step.sourceRowNumber ?? latestRow?.sourceRowNumber ?? null,
        carriedOverFromDate: step.carriedOverFromDate ?? null,
        imageRaw: step.imageRaw,
        driveFileId: step.driveFileId,
        comment: effectiveComment,
        baseComment,
        commentMissing: effectiveComment.trim().length === 0,
        addedLink,
        generatedArticle: step.generatedArticle ?? null,
        sourceTitle: step._sourceTitle || latestRow?.sourceTitle || '',
        sourceStory: step._sourceStory || latestRow?.sourceStory || '',
      });
    }
  }

  // 2. Gather UNVALIDATED carryover posts from previous days (date < targetDate, oldest first)
  //    STRICT RULE: If a post was EVER validated (in lockedFromPastDays), NEVER carry it over!
  const carryoverQueue: Array<{
    postId: string;
    postKey: string;
    sourceSheetId: string | null;
    sourceRowNumber: number | null;
    carriedOverFromDate: string;
    imageRaw: string;
    driveFileId: string;
    comment: string;
    baseComment: string;
    commentMissing: boolean;
    addedLink: string | null;
    generatedArticle: GeneratedArticlePayload | null;
    sourceTitle: string;
    sourceStory: string;
  }> = [];
  const carryoverKeys = new Set<string>();

  const pastDates = Object.keys(worker.dailyBatches)
    .filter((d) => d < targetDate)
    .sort((a, b) => a.localeCompare(b));

  for (const pastDate of pastDates) {
    const pastBatch = worker.dailyBatches[pastDate];
    if (!pastBatch) continue;
    for (const step of pastBatch.posts || []) {
      if (step.list && step.list !== 'A') continue;
      const pk = step.postKey;
      if (!pk) continue;
      if (lockedFromPastDays.has(pk)) continue; // FORBIDDEN: already validated!
      if (todayBaseKeys.has(pk)) continue; // Already in today's batch
      if (carryoverKeys.has(pk)) continue; // Already queued for carryover

      carryoverKeys.add(pk);
      const latestRow = latestByKey.get(pk);
      const baseComment = latestRow ? latestRow.comment : step.baseComment ?? step.comment;
      const addedLink = step.addedLink ?? null;
      const effectiveComment = addedLink ? appendLinkToComment(baseComment, addedLink) : baseComment;
      carryoverQueue.push({
        postId: latestRow?.id || step.postId,
        postKey: pk,
        sourceSheetId: step.sourceSheetId ?? latestRow?.sourceSheetId ?? null,
        sourceRowNumber: step.sourceRowNumber ?? latestRow?.sourceRowNumber ?? null,
        carriedOverFromDate: step.carriedOverFromDate || pastDate,
        imageRaw: latestRow ? latestRow.imageRaw : step.imageRaw,
        driveFileId: latestRow ? latestRow.driveFileId : step.driveFileId,
        comment: effectiveComment,
        baseComment,
        commentMissing: effectiveComment.trim().length === 0,
        addedLink,
        generatedArticle: step.generatedArticle ?? null,
        sourceTitle: latestRow?.sourceTitle || step._sourceTitle || '',
        sourceStory: latestRow?.sourceStory || step._sourceStory || '',
      });
    }
  }

  let addedCount = 0;

  // 3. First fill today's slots with unvalidated carryover posts so ZERO posts are wasted
  const needFromCarryover = Math.max(0, DAILY_UNIQUE_POSTS - basePosts.length);
  const pickedCarryover = carryoverQueue.slice(0, needFromCarryover);
  for (const item of pickedCarryover) {
    todayBaseKeys.add(item.postKey);
    basePosts.push(item);
    addedCount++;
  }

  // 4a. Fill remaining slots up to 20 from the worker's Shared Story Database queue (FIFO: older sheets first!)
  let needFresh = Math.max(0, DAILY_UNIQUE_POSTS - basePosts.length);
  if (needFresh > 0 && worker.queuedPosts.length > 0) {
    const freshQueued = worker.queuedPosts.filter((q) => {
      if (lockedFromPastDays.has(q.postKey)) return false;
      if (todayBaseKeys.has(q.postKey)) return false;
      if (carryoverKeys.has(q.postKey)) return false;
      return true;
    });

    const pickedQueued = freshQueued.slice(0, needFresh);
    for (const q of pickedQueued) {
      todayBaseKeys.add(q.postKey);
      basePosts.push({
        postId: q.postId,
        postKey: q.postKey,
        sourceSheetId: q.sourceSheetId,
        sourceRowNumber: typeof q.sourceRowNumber === 'number' ? q.sourceRowNumber : null,
        carriedOverFromDate: null,
        imageRaw: q.imageRaw,
        driveFileId: q.driveFileId,
        comment: q.comment,
        baseComment: q.comment,
        commentMissing: q.commentMissing,
        addedLink: null,
        generatedArticle: null,
        sourceTitle: q.sourceTitle || '',
        sourceStory: q.sourceStory || '',
      });
      addedCount++;
    }
  }

  // 4b. Fill any still-remaining slots up to 20 from optional personal sheetUrl (backward compatibility)
  needFresh = Math.max(0, DAILY_UNIQUE_POSTS - basePosts.length);
  if (needFresh > 0 && sheetData) {
    const freshPool = sheetData.posts.filter((p) => {
      const pk = makeKey(sheetData.spreadsheetId, sheetData.gid, p.id);
      if (lockedFromPastDays.has(pk)) return false;
      if (todayBaseKeys.has(pk)) return false;
      if (carryoverKeys.has(pk)) return false;
      return true;
    });

    const pickedFresh = freshPool.slice(0, needFresh);
    for (const raw of pickedFresh) {
      const pk = makeKey(sheetData.spreadsheetId, sheetData.gid, raw.id);
      todayBaseKeys.add(pk);
      basePosts.push({
        postId: raw.id,
        postKey: pk,
        sourceSheetId: null,
        sourceRowNumber: typeof raw.rowNumber === 'number' ? raw.rowNumber : null,
        carriedOverFromDate: null,
        imageRaw: raw.imageRaw,
        driveFileId: raw.driveFileId,
        comment: raw.comment,
        baseComment: raw.comment,
        commentMissing: raw.commentMissing,
        addedLink: null,
        generatedArticle: null,
        sourceTitle: raw.sourceTitle || '',
        sourceStory: raw.sourceStory || '',
      });
      addedCount++;
    }
  }

  const n = basePosts.length;

  // List A (Slots 1..N): Forward 1 -> N (Post 1, Post 2, ..., Post 20)
  const listA: DailyAssignedPost[] = basePosts.map((p, idx) => {
    const stepKey = `${p.postKey}::A`;
    const prev = existingStepMap.get(stepKey);
    return {
      slot: idx + 1,
      list: 'A',
      listLabel: `List A (1 → ${n})`,
      originalIndex: idx + 1,
      postId: p.postId,
      postKey: p.postKey,
      stepKey,
      sourceSheetId: p.sourceSheetId,
      sourceRowNumber: p.sourceRowNumber,
      carriedOverFromDate: p.carriedOverFromDate,
      imageRaw: p.imageRaw,
      driveFileId: p.driveFileId,
      comment: p.comment,
      baseComment: p.baseComment,
      commentMissing: p.commentMissing,
      validated: prev?.validated ?? false,
      validatedAt: prev?.validatedAt ?? null,
      errorNote: prev?.errorNote ?? null,
      addedLink: p.addedLink,
      generatedArticle: p.generatedArticle,
      _sourceTitle: p.sourceTitle,
      _sourceStory: p.sourceStory,
    };
  });

  // List B (Slots N+1..2N): Reverse N -> 1 (Post 20, Post 19, ..., Post 1)
  const listB: DailyAssignedPost[] = [...basePosts].reverse().map((p, idx) => {
    const stepKey = `${p.postKey}::B`;
    const prev = existingStepMap.get(stepKey);
    return {
      slot: n + idx + 1,
      list: 'B',
      listLabel: `List B (${n} → 1)`,
      originalIndex: n - idx,
      postId: p.postId,
      postKey: p.postKey,
      stepKey,
      sourceSheetId: p.sourceSheetId,
      sourceRowNumber: p.sourceRowNumber,
      carriedOverFromDate: p.carriedOverFromDate,
      imageRaw: p.imageRaw,
      driveFileId: p.driveFileId,
      comment: p.comment,
      baseComment: p.baseComment,
      commentMissing: p.commentMissing,
      validated: prev?.validated ?? false,
      validatedAt: prev?.validatedAt ?? null,
      errorNote: prev?.errorNote ?? null,
      addedLink: p.addedLink,
      generatedArticle: p.generatedArticle,
      _sourceTitle: p.sourceTitle,
      _sourceStory: p.sourceStory,
    };
  });

  const carriedOverCount = basePosts.filter((p) => Boolean(p.carriedOverFromDate)).length;
  existingBatch.uniquePostCount = n;
  existingBatch.carriedOverCount = carriedOverCount;
  existingBatch.posts = [...listA, ...listB];

  if (
    existingBatch.posts.length > 0 &&
    existingBatch.posts.every((p) => p.validated) &&
    !existingBatch.completedAt
  ) {
    existingBatch.completedAt = new Date().toISOString();
  } else if (existingBatch.posts.some((p) => !p.validated)) {
    existingBatch.completedAt = null;
  }

  worker.dailyBatches[targetDate] = existingBatch;
  worker.lastSyncAt = new Date().toISOString();
  worker.lastSyncError = null;

  const allLockedValidated = getLockedValidatedPostKeys(worker);
  worker.validatedPostKeys = Array.from(allLockedValidated);
  worker.usedPostKeys = [...worker.validatedPostKeys];

  const remainingQueued = worker.queuedPosts.filter(
    (q) => !allLockedValidated.has(q.postKey) && !todayBaseKeys.has(q.postKey)
  ).length;
  const remainingPersonal = sheetData
    ? sheetData.posts.filter((p) => {
        const pk = makeKey(sheetData.spreadsheetId, sheetData.gid, p.id);
        return !allLockedValidated.has(pk) && !todayBaseKeys.has(pk);
      }).length
    : 0;

  worker.lastSyncStats = {
    sheetTotalPosts: worker.queuedPosts.length + (sheetData?.posts.length || 0),
    remainingFreshPosts: remainingQueued + remainingPersonal,
    duplicateRowsSkipped: sheetData?.duplicateIdsSkipped || 0,
  };

  return { batch: existingBatch, addedCount, carriedOverCount };
}

function summarizeWorkerForAdmin(worker: WorkerRecord, date: string) {
  const batch = worker.dailyBatches[date] || null;
  const posts = batch?.posts || [];
  const validatedTotal = posts.filter((p) => p.validated).length;
  const listADone = posts.filter((p) => p.list === 'A' && p.validated).length;
  const listATotal = posts.filter((p) => p.list === 'A').length;
  const listBDone = posts.filter((p) => p.list === 'B' && p.validated).length;
  const listBTotal = posts.filter((p) => p.list === 'B').length;
  const errorCount = posts.filter((p) => Boolean(p.errorNote) && !p.validated).length;
  const lockedValidatedCount = getLockedValidatedPostKeys(worker).size;

  const history = Object.values(worker.dailyBatches)
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((b) => ({
      date: b.date,
      dayNumber: b.dayNumber,
      uniquePostCount: b.uniquePostCount || Math.ceil(b.posts.length / 2),
      carriedOverCount: b.carriedOverCount || 0,
      total: b.posts.length,
      validated: b.posts.filter((p) => p.validated).length,
      errors: b.posts.filter((p) => Boolean(p.errorNote) && !p.validated).length,
      completedAt: b.completedAt,
    }));

  return {
    id: worker.id,
    accessToken: worker.accessToken,
    name: worker.name,
    active: worker.active,
    sheetUrl: worker.sheetUrl,
    createdAt: worker.createdAt,
    updatedAt: worker.updatedAt,
    usedPostCount: lockedValidatedCount,
    lastSyncAt: worker.lastSyncAt,
    lastSyncError: worker.lastSyncError,
    lastSyncStats: worker.lastSyncStats,
    today: {
      date,
      dayNumber: batch?.dayNumber || null,
      uniquePostCount: batch?.uniquePostCount || Math.ceil(posts.length / 2),
      carriedOverCount: batch?.carriedOverCount || 0,
      total: posts.length,
      validated: validatedTotal,
      remaining: Math.max(0, posts.length - validatedTotal),
      listATotal,
      listADone,
      listBTotal,
      listBDone,
      errors: errorCount,
      completedAt: batch?.completedAt || null,
    },
    history,
  };
}

function resolveCachePaths(fileId: string): { binPath: string; metaPath: string } | null {
  if (!VALID_DRIVE_FILE_ID_REGEX.test(fileId)) return null;
  const binPath = path.resolve(DRIVE_CACHE_DIR, `${fileId}.bin`);
  const metaPath = path.resolve(DRIVE_CACHE_DIR, `${fileId}.meta.json`);
  if (!binPath.startsWith(DRIVE_CACHE_DIR + path.sep) || !metaPath.startsWith(DRIVE_CACHE_DIR + path.sep)) {
    return null;
  }
  return { binPath, metaPath };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // =========================================================================
  // ADMIN-ONLY AUTHENTICATION (Workers NEVER have access to Admin Panel)
  // =========================================================================

  const loginAttempts = new Map<string, { count: number; resetAt: number }>();

  app.get('/api/admin/auth/status', (req: Request, res: Response) => {
    const store = readStore();
    res.json({
      configured: Boolean(store.adminAuth),
      authenticated: isAdminAuthenticated(req, store),
    });
  });

  app.post('/api/admin/auth/setup', (req: Request, res: Response) => {
    const store = readStore();
    if (store.adminAuth) {
      res.status(409).json({ error: 'Admin password is already set. Please sign in.' });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.length < 6 || password.length > 128) {
      res.status(400).json({ error: 'Admin password must be at least 6 characters long.' });
      return;
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const sessionSecret = crypto.randomBytes(32).toString('hex');
    store.adminAuth = {
      passwordSalt: salt,
      passwordHash: hashAdminPassword(password, salt),
      sessionSecret,
      createdAt: new Date().toISOString(),
    };
    writeStore(store);

    const token = createAdminSessionToken(sessionSecret);
    setAdminSessionCookie(req, res, token);
    res.status(201).json({ ok: true, token });
  });

  app.post('/api/admin/auth/login', (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const record = loginAttempts.get(ip);
    if (record && record.resetAt > now && record.count >= 10) {
      res.status(429).json({ error: 'Too many failed attempts. Please wait 15 minutes and try again.' });
      return;
    }

    const store = readStore();
    if (!store.adminAuth) {
      res.status(400).json({ error: 'Admin password has not been set up yet.' });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const valid = verifyAdminPassword(
      password,
      store.adminAuth.passwordSalt,
      store.adminAuth.passwordHash
    );

    if (!valid) {
      const nextCount = record && record.resetAt > now ? record.count + 1 : 1;
      loginAttempts.set(ip, { count: nextCount, resetAt: now + 15 * 60 * 1000 });
      res.status(401).json({ error: 'Incorrect admin password.' });
      return;
    }

    loginAttempts.delete(ip);
    const token = createAdminSessionToken(store.adminAuth.sessionSecret);
    setAdminSessionCookie(req, res, token);
    res.json({ ok: true, token });
  });

  app.post('/api/admin/auth/logout', (req: Request, res: Response) => {
    clearAdminSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Guard ALL remaining /api/admin/* endpoints strictly for authenticated Admin only
  const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    const store = readStore();
    if (!store.adminAuth) {
      res.status(401).json({ code: 'ADMIN_SETUP_REQUIRED', error: 'Admin password setup required.' });
      return;
    }
    if (!isAdminAuthenticated(req, store)) {
      res.status(401).json({ code: 'ADMIN_UNAUTHORIZED', error: 'Admin access required.' });
      return;
    }
    next();
  };

  app.use('/api/admin', requireAdmin);

  app.post('/api/admin/auth/change-password', (req: Request, res: Response) => {
    const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    if (newPassword.length < 6 || newPassword.length > 128) {
      res.status(400).json({ error: 'New password must be at least 6 characters long.' });
      return;
    }
    const store = readStore();
    if (
      !store.adminAuth ||
      !verifyAdminPassword(currentPassword, store.adminAuth.passwordSalt, store.adminAuth.passwordHash)
    ) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const sessionSecret = crypto.randomBytes(32).toString('hex');
    store.adminAuth = {
      passwordSalt: salt,
      passwordHash: hashAdminPassword(newPassword, salt),
      sessionSecret,
      createdAt: new Date().toISOString(),
    };
    writeStore(store);
    const token = createAdminSessionToken(sessionSecret);
    setAdminSessionCookie(req, res, token);
    res.json({ ok: true, token });
  });

  // =========================================================================
  // ADMIN PANEL API ROUTES (Manage Workers, Their Sheets, & Daily Tracking)
  // =========================================================================

  // 1. Get all workers with live daily tracking for a target date (never future dates)
  app.get('/api/admin/workers', (req: Request, res: Response) => {
    const store = readStore();
    const serverToday = getTodayDateString(store.timezone);
    const rawDate = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const date =
      VALID_DATE_REGEX.test(rawDate) && rawDate <= serverToday ? rawDate : serverToday;

    const list = Object.values(store.workers)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((w) => summarizeWorkerForAdmin(w, date));

    const datesSet = new Set<string>([serverToday]);
    for (const w of Object.values(store.workers)) {
      Object.keys(w.dailyBatches).forEach((d) => {
        if (d <= serverToday) datesSet.add(d);
      });
    }

    const sharedSheets = (store.sharedSheets || [])
      .slice()
      .reverse()
      .map((s) => summarizeSharedSheetForAdmin(s, store.workers, date));

    res.json({
      date,
      serverToday,
      timezone: store.timezone,
      msUntilMidnight: getMsUntilNextMidnight(store.timezone),
      availableDates: Array.from(datesSet).sort((a, b) => b.localeCompare(a)),
      workers: list,
      sharedSheets,
      serviceAccount: getServiceAccountStatus(),
    });
  });

  // 1b. Update daily 00:00 reset timezone
  app.patch('/api/admin/settings', (req: Request, res: Response) => {
    const tz = typeof req.body?.timezone === 'string' ? req.body.timezone.trim() : '';
    if (!isValidTimezone(tz)) {
      res.status(400).json({ error: 'Invalid timezone selected.' });
      return;
    }
    const store = readStore();
    store.timezone = tz;
    writeStore(store);
    res.json({
      timezone: store.timezone,
      serverToday: getTodayDateString(store.timezone),
      msUntilMidnight: getMsUntilNextMidnight(store.timezone),
    });
  });

  // 1c. Admin Article & Ads Config (Config Sheet, OpenAI model, AdSense Codes 1..4 — strictly admin-only)
  app.get('/api/admin/article-config', (_req: Request, res: Response) => {
    const cfg = readArticleConfig();
    res.json({ config: toPublicAdminArticleConfig(cfg) });
  });

  app.patch('/api/admin/article-config', (req: Request, res: Response) => {
    const current = readArticleConfig();
    const nextSheetUrl =
      typeof req.body?.configSheetUrl === 'string' && req.body.configSheetUrl.trim()
        ? req.body.configSheetUrl.trim().slice(0, 1000)
        : current.configSheetUrl || DEFAULT_CONFIG_SHEET_URL;
    const nextModel =
      req.body?.openaiModel !== undefined
        ? normalizeOpenAiModel(req.body.openaiModel)
        : current.openaiModel;
    const nextAdsense =
      req.body?.adsenseCodes !== undefined
        ? normalizeAdsenseCodes(req.body.adsenseCodes)
        : current.adsenseCodes;

    const updated = {
      ...current,
      configSheetUrl: nextSheetUrl,
      openaiModel: nextModel,
      adsenseCodes: nextAdsense,
      updatedAt: new Date().toISOString(),
    };
    writeArticleConfig(updated);
    res.json({ config: toPublicAdminArticleConfig(updated) });
  });

  app.post('/api/admin/article-config/sync-sheet', async (req: Request, res: Response) => {
    const sheetUrl =
      typeof req.body?.configSheetUrl === 'string' ? req.body.configSheetUrl.trim() : '';
    const googleToken =
      typeof req.headers['x-google-access-token'] === 'string'
        ? req.headers['x-google-access-token'].trim()
        : '';

    try {
      const result = await syncArticleConfigFromGoogleSheet({
        sheetUrl: sheetUrl || undefined,
        googleToken: googleToken || undefined,
      });
      res.json({
        config: toPublicAdminArticleConfig(result.config),
        populatedFieldsCount: result.populatedFieldsCount,
        targetSheet: result.targetSheet,
      });
    } catch (err) {
      const code = (err as Error & { code?: string })?.code;
      const msg = err instanceof Error ? err.message : 'Failed to sync Config Google Sheet.';
      res.status(code === 'SHEET_PRIVATE' ? 403 : 400).json({ error: msg, code });
    }
  });

  app.post('/api/admin/article-config/import-csv', (req: Request, res: Response) => {
    const csvText = typeof req.body?.csvText === 'string' ? req.body.csvText : '';
    if (!csvText.trim()) {
      res.status(400).json({ error: 'Config CSV content is required.' });
      return;
    }
    try {
      const result = importArticleConfigFromCsvText(csvText.slice(0, 500_000));
      res.json({
        config: toPublicAdminArticleConfig(result.config),
        populatedFieldsCount: result.populatedFieldsCount,
        ignoredKeys: result.ignoredKeys,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to import Config CSV.';
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/admin/article-config/push-sheet', async (req: Request, res: Response) => {
    const sheetUrl =
      typeof req.body?.configSheetUrl === 'string' ? req.body.configSheetUrl.trim() : '';
    const adsenseCodes =
      req.body?.adsenseCodes !== undefined
        ? normalizeAdsenseCodes(req.body.adsenseCodes)
        : undefined;
    try {
      const result = await pushArticleConfigToGoogleSheet({
        sheetUrl: sheetUrl || undefined,
        adsenseCodes,
      });
      res.json({
        config: toPublicAdminArticleConfig(result.config),
        targetSheet: result.targetSheet,
        updatedCount: result.updatedCount,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to write to Config Google Sheet.';
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/admin/sheets/test-access', async (req: Request, res: Response) => {
    const sheetUrl = typeof req.body?.sheetUrl === 'string' ? req.body.sheetUrl.trim() : '';
    if (!sheetUrl) {
      res.status(400).json({ error: 'Please provide a Google Sheets URL to verify.' });
      return;
    }
    const result = await testSheetWriteAccess(sheetUrl);
    res.json(result);
  });

  // 2. Add a worker (personal Google Sheet is optional when using Shared Story Database Sheets)
  app.post('/api/admin/workers', async (req: Request, res: Response) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 100) : '';
    const sheetUrl =
      typeof req.body?.sheetUrl === 'string'
        ? req.body.sheetUrl.trim().slice(0, 1000)
        : typeof req.body?.group1SheetUrl === 'string'
        ? req.body.group1SheetUrl.trim().slice(0, 1000)
        : '';
    const googleToken =
      typeof req.headers['x-google-access-token'] === 'string'
        ? req.headers['x-google-access-token'].trim()
        : '';

    if (!name) {
      res.status(400).json({ error: 'Worker name is required.' });
      return;
    }

    const store = readStore();
    const id = sanitizeSlug(name, 'wrk');
    const now = new Date().toISOString();
    const today = getTodayDateString(store.timezone);

    const worker: WorkerRecord = {
      id,
      accessToken: generatePrivateToken(),
      name,
      active: true,
      sheetUrl,
      createdAt: now,
      updatedAt: now,
      queuedPosts: [],
      validatedPostKeys: [],
      usedPostKeys: [],
      dailyBatches: {},
      lastSyncAt: null,
      lastSyncError: null,
      lastSyncStats: {
        sheetTotalPosts: 0,
        remainingFreshPosts: 0,
        duplicateRowsSkipped: 0,
      },
    };

    if (sheetUrl) {
      try {
        await syncAndEnsureDailyBatch(worker, today, googleToken);
      } catch (err) {
        const code = (err as Error & { code?: string })?.code;
        const msg = err instanceof Error ? err.message : 'Failed to load Google Sheet.';
        res.status(code === 'SHEET_PRIVATE' ? 403 : 400).json({ error: msg, code });
        return;
      }
    }

    store.workers[id] = worker;
    writeStore(store);

    res.status(201).json({
      worker: summarizeWorkerForAdmin(worker, today),
    });
  });

  // 3. Update worker name, status, or single Google Sheet link
  app.patch('/api/admin/workers/:workerId', async (req: Request, res: Response) => {
    const workerId = String(req.params.workerId || '').trim();
    if (!VALID_ID_REGEX.test(workerId)) {
      res.status(400).json({ error: 'Invalid worker ID.' });
      return;
    }

    const store = readStore();
    const worker = store.workers[workerId];
    if (!worker) {
      res.status(404).json({ error: 'Worker not found.' });
      return;
    }

    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      worker.name = req.body.name.trim().slice(0, 100);
    }
    if (typeof req.body?.active === 'boolean') {
      worker.active = req.body.active;
    }
    if (typeof req.body?.sheetUrl === 'string') {
      worker.sheetUrl = req.body.sheetUrl.trim().slice(0, 1000);
    }
    worker.updatedAt = new Date().toISOString();

    const today = getTodayDateString(store.timezone);
    const googleToken =
      typeof req.headers['x-google-access-token'] === 'string'
        ? req.headers['x-google-access-token'].trim()
        : '';

    if (req.body?.syncNow === true) {
      try {
        await syncAndEnsureDailyBatch(worker, today, googleToken);
      } catch (err) {
        const code = (err as Error & { code?: string })?.code;
        const msg = err instanceof Error ? err.message : 'Failed to sync sheet.';
        worker.lastSyncError = msg;
        writeStore(store);
        res.status(code === 'SHEET_PRIVATE' ? 403 : 400).json({ error: msg, code });
        return;
      }
    }

    writeStore(store);
    res.json({ worker: summarizeWorkerForAdmin(worker, today) });
  });

  // 4. Delete worker
  app.delete('/api/admin/workers/:workerId', (req: Request, res: Response) => {
    const workerId = String(req.params.workerId || '').trim();
    if (!VALID_ID_REGEX.test(workerId)) {
      res.status(400).json({ error: 'Invalid worker ID.' });
      return;
    }
    const store = readStore();
    if (!store.workers[workerId]) {
      res.status(404).json({ error: 'Worker not found.' });
      return;
    }
    delete store.workers[workerId];
    writeStore(store);
    res.json({ ok: true });
  });

  // 4b. Regenerate / revoke a worker's private dashboard link
  app.post('/api/admin/workers/:workerId/rotate-link', (req: Request, res: Response) => {
    const workerId = String(req.params.workerId || '').trim();
    if (!VALID_ID_REGEX.test(workerId)) {
      res.status(400).json({ error: 'Invalid worker ID.' });
      return;
    }
    const store = readStore();
    const worker = store.workers[workerId];
    if (!worker) {
      res.status(404).json({ error: 'Worker not found.' });
      return;
    }
    worker.accessToken = generatePrivateToken();
    worker.updatedAt = new Date().toISOString();
    writeStore(store);
    const today = getTodayDateString(store.timezone);
    res.json({ worker: summarizeWorkerForAdmin(worker, today) });
  });

  // 5. Sync / Generate Today's 40 Brand-New Posts (strictly zero repeats, never future dates)
  app.post('/api/admin/workers/:workerId/sync', async (req: Request, res: Response) => {
    const workerId = String(req.params.workerId || '').trim();
    if (!VALID_ID_REGEX.test(workerId)) {
      res.status(400).json({ error: 'Invalid worker ID.' });
      return;
    }
    const store = readStore();
    const today = getTodayDateString(store.timezone);
    const rawDate = typeof req.body?.date === 'string' ? req.body.date.trim() : '';
    const date = VALID_DATE_REGEX.test(rawDate) && rawDate <= today ? rawDate : today;
    const googleToken =
      typeof req.headers['x-google-access-token'] === 'string'
        ? req.headers['x-google-access-token'].trim()
        : '';

    const worker = store.workers[workerId];
    if (!worker) {
      res.status(404).json({ error: 'Worker not found.' });
      return;
    }

    try {
      const result = await syncAndEnsureDailyBatch(worker, date, googleToken);
      writeStore(store);
      res.json({
        worker: summarizeWorkerForAdmin(worker, date),
        addedCount: result.addedCount,
        totalToday: result.batch.posts.length,
      });
    } catch (err) {
      const code = (err as Error & { code?: string })?.code;
      const msg = err instanceof Error ? err.message : 'Failed to sync Google Sheet.';
      worker.lastSyncError = msg;
      writeStore(store);
      res.status(code === 'SHEET_PRIVATE' ? 403 : 400).json({ error: msg, code });
    }
  });

  // 6. Sync ALL active workers for today
  app.post('/api/admin/workers/sync-all', async (req: Request, res: Response) => {
    const googleToken =
      typeof req.headers['x-google-access-token'] === 'string'
        ? req.headers['x-google-access-token'].trim()
        : '';
    const store = readStore();
    const today = getTodayDateString(store.timezone);
    const results: Array<{ id: string; name: string; ok: boolean; error?: string; totalToday?: number }> = [];

    for (const worker of Object.values(store.workers)) {
      if (!worker.active) continue;
      try {
        const resSync = await syncAndEnsureDailyBatch(worker, today, googleToken);
        results.push({ id: worker.id, name: worker.name, ok: true, totalToday: resSync.batch.posts.length });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Sync failed.';
        worker.lastSyncError = msg;
        results.push({ id: worker.id, name: worker.name, ok: false, error: msg });
      }
    }

    writeStore(store);
    res.json({
      date: today,
      serverToday: today,
      timezone: store.timezone,
      msUntilMidnight: getMsUntilNextMidnight(store.timezone),
      results,
      workers: Object.values(store.workers)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((w) => summarizeWorkerForAdmin(w, today)),
      sharedSheets: (store.sharedSheets || [])
        .slice()
        .reverse()
        .map((s) => summarizeSharedSheetForAdmin(s, store.workers, today)),
    });
  });

  // =========================================================================
  // SHARED STORY DATABASE SHEETS (Auto-Split Across All Team + Instant Replace)
  // =========================================================================

  // 6b. List all Shared Story Database Sheets with live stock & distribution stats
  app.get('/api/admin/shared-sheets', (req: Request, res: Response) => {
    const store = readStore();
    const serverToday = getTodayDateString(store.timezone);
    const rawDate = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const date = VALID_DATE_REGEX.test(rawDate) && rawDate <= serverToday ? rawDate : serverToday;

    res.json({
      date,
      sharedSheets: (store.sharedSheets || [])
        .slice()
        .reverse()
        .map((s) => summarizeSharedSheetForAdmin(s, store.workers, date)),
    });
  });

  // 6c. Add a new Shared Story Sheet -> auto-splits evenly across ALL active workers (appended behind old backlog!)
  app.post('/api/admin/shared-sheets', async (req: Request, res: Response) => {
    const sheetUrl = typeof req.body?.sheetUrl === 'string' ? req.body.sheetUrl.trim().slice(0, 1000) : '';
    const customName = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
    const googleToken =
      typeof req.headers['x-google-access-token'] === 'string'
        ? req.headers['x-google-access-token'].trim()
        : '';

    if (!sheetUrl) {
      res.status(400).json({ error: 'Please paste the Google Sheets link for your stories database.' });
      return;
    }

    const store = readStore();
    if (!Array.isArray(store.sharedSheets)) store.sharedSheets = [];
    const activeWorkers = Object.values(store.workers)
      .filter((w) => w.active)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

    if (activeWorkers.length === 0) {
      res.status(400).json({
        error: 'Add at least one active worker first so the stories can be auto-distributed across your team.',
      });
      return;
    }

    let sheetData: {
      spreadsheetId: string;
      gid: string;
      posts: ParsedSheetPost[];
      duplicateIdsSkipped: number;
    };
    try {
      sheetData = await fetchSheetPostsFromUrl(sheetUrl, googleToken);
    } catch (err) {
      const code = (err as Error & { code?: string })?.code;
      const msg = err instanceof Error ? err.message : 'Failed to load Story Google Sheet.';
      res.status(code === 'SHEET_PRIVATE' ? 403 : 400).json({ error: msg, code });
      return;
    }

    if (sheetData.posts.length === 0) {
      res.status(400).json({ error: 'This Google Sheet has 0 valid story rows to distribute.' });
      return;
    }

    const now = new Date().toISOString();
    const today = getTodayDateString(store.timezone);
    const detectedTitle = !customName ? await fetchSpreadsheetTitle(sheetUrl, googleToken) : null;
    const sameDayCount = store.sharedSheets.filter((s) => s.createdAt.startsWith(today)).length;
    const defaultDateLabel =
      sameDayCount > 0 ? `Data ${today} #${sameDayCount + 1}` : `Data ${today}`;
    const label =
      customName ||
      (detectedTitle
        ? detectedTitle.includes(today)
          ? detectedTitle
          : `${detectedTitle} · ${today}`
        : defaultDateLabel
      ).slice(0, 120);
    const sheetId = sanitizeSlug(label, 'sht');

    const distribution: Record<string, { workerName: string; assignedCount: number }> = {};
    for (const w of activeWorkers) {
      if (!Array.isArray(w.queuedPosts)) w.queuedPosts = [];
      distribution[w.id] = { workerName: w.name, assignedCount: 0 };
    }

    // Round-robin split across ALL active workers, APPENDED behind existing old backlog (FIFO)
    sheetData.posts.forEach((raw, idx) => {
      const targetWorker = activeWorkers[idx % activeWorkers.length];
      targetWorker.queuedPosts.push({
        sourceSheetId: sheetId,
        sourceRowNumber: raw.rowNumber,
        postKey: makeSharedPostKey(sheetId, 1, raw.id),
        postId: raw.id,
        imageRaw: raw.imageRaw,
        driveFileId: raw.driveFileId,
        comment: raw.comment,
        commentMissing: raw.commentMissing,
        sourceTitle: raw.sourceTitle || '',
        sourceStory: raw.sourceStory || '',
        addedAt: now,
      });
      distribution[targetWorker.id].assignedCount += 1;
    });

    const newSheet: SharedStorySheetRecord = {
      id: sheetId,
      name: label,
      sheetUrl,
      spreadsheetId: sheetData.spreadsheetId,
      gid: sheetData.gid,
      totalPosts: sheetData.posts.length,
      duplicateIdsSkipped: sheetData.duplicateIdsSkipped,
      revision: 1,
      replacedCount: 0,
      createdAt: now,
      updatedAt: now,
      distribution,
    };
    store.sharedSheets.push(newSheet);

    // Immediately top up today's batch (up to 20 unique posts / 40 steps) for any worker who needs posts
    for (const w of activeWorkers) {
      try {
        await syncAndEnsureDailyBatch(w, today, googleToken);
      } catch (err) {
        w.lastSyncError = err instanceof Error ? err.message : 'Sync failed after adding shared sheet.';
        const locked = getLockedValidatedPostKeys(w);
        const todayKeys = new Set((w.dailyBatches[today]?.posts || []).map((p) => p.postKey));
        w.lastSyncStats.remainingFreshPosts = w.queuedPosts.filter(
          (q) => !locked.has(q.postKey) && !todayKeys.has(q.postKey)
        ).length;
      }
    }

    writeStore(store);

    if (getServiceAccountStatus().configured) {
      void ensureUrlColumnInGoogleSheet(sheetUrl);
    }

    res.status(201).json({
      sheet: summarizeSharedSheetForAdmin(newSheet, store.workers, today),
      workers: Object.values(store.workers)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((w) => summarizeWorkerForAdmin(w, today)),
      sharedSheets: store.sharedSheets
        .slice()
        .reverse()
        .map((s) => summarizeSharedSheetForAdmin(s, store.workers, today)),
    });
  });

  // 6d. Replace an existing Shared Story Sheet -> INSTANTLY swaps across ALL workers (today + queue, keeping validated work safe!)
  app.put('/api/admin/shared-sheets/:sheetId/replace', async (req: Request, res: Response) => {
    const sheetId = String(req.params.sheetId || '').trim();
    const sheetUrl = typeof req.body?.sheetUrl === 'string' ? req.body.sheetUrl.trim().slice(0, 1000) : '';
    const customName = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
    const googleToken =
      typeof req.headers['x-google-access-token'] === 'string'
        ? req.headers['x-google-access-token'].trim()
        : '';

    if (!VALID_ID_REGEX.test(sheetId)) {
      res.status(400).json({ error: 'Invalid sheet ID.' });
      return;
    }
    if (!sheetUrl) {
      res.status(400).json({ error: 'Please paste the replacement Google Sheets link.' });
      return;
    }

    const store = readStore();
    if (!Array.isArray(store.sharedSheets)) store.sharedSheets = [];
    const sheet = store.sharedSheets.find((s) => s.id === sheetId);
    if (!sheet) {
      res.status(404).json({ error: 'Story sheet not found.' });
      return;
    }

    const activeWorkers = Object.values(store.workers)
      .filter((w) => w.active)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    if (activeWorkers.length === 0) {
      res.status(400).json({ error: 'No active workers found to receive the replacement sheet.' });
      return;
    }

    // Fetch & validate replacement sheet BEFORE touching any worker data
    let sheetData: {
      spreadsheetId: string;
      gid: string;
      posts: ParsedSheetPost[];
      duplicateIdsSkipped: number;
    };
    try {
      sheetData = await fetchSheetPostsFromUrl(sheetUrl, googleToken);
    } catch (err) {
      const code = (err as Error & { code?: string })?.code;
      const msg = err instanceof Error ? err.message : 'Failed to load replacement Google Sheet.';
      res.status(code === 'SHEET_PRIVATE' ? 403 : 400).json({ error: msg, code });
      return;
    }

    if (sheetData.posts.length === 0) {
      res.status(400).json({ error: 'Replacement Google Sheet has 0 valid story rows.' });
      return;
    }

    const now = new Date().toISOString();
    const today = getTodayDateString(store.timezone);
    const insertPosByWorker = new Map<string, number>();
    let replacedInTodayCount = 0;

    // 1. Remove ALL unvalidated posts belonging to this sheet across EVERY worker (queue + today + past carryover)
    //    Validated posts are strictly preserved so no completed worker effort is ever lost!
    for (const w of Object.values(store.workers)) {
      if (!Array.isArray(w.queuedPosts)) w.queuedPosts = [];
      const firstIdx = w.queuedPosts.findIndex((q) => q.sourceSheetId === sheet.id);
      insertPosByWorker.set(w.id, firstIdx);
      w.queuedPosts = w.queuedPosts.filter((q) => q.sourceSheetId !== sheet.id);

      for (const [batchDate, batch] of Object.entries(w.dailyBatches || {})) {
        if (!batch || !Array.isArray(batch.posts)) continue;
        const removedTodayKeys = new Set<string>();
        const keptSteps = batch.posts.filter((step) => {
          if (!isPostFromSharedSheet(step, sheet.id)) return true;
          if (isPostValidatedAnywhere(w, step.postKey)) return true;
          if (batchDate === today) removedTodayKeys.add(step.postKey);
          return false;
        });

        if (keptSteps.length !== batch.posts.length) {
          batch.posts = keptSteps;
          const uniqueKeys = new Set(keptSteps.map((s) => s.postKey));
          batch.uniquePostCount = uniqueKeys.size;
          if (keptSteps.length > 0 && keptSteps.every((s) => s.validated)) {
            batch.completedAt = batch.completedAt || now;
          } else {
            batch.completedAt = null;
          }
          if (batchDate === today) {
            replacedInTodayCount += removedTodayKeys.size;
          }
        }
      }
    }

    // 2. Distribute replacement rows evenly (round-robin) across ALL active workers with bumped revision
    const nextRevision = (sheet.revision || 1) + 1;
    const buckets = new Map<string, QueuedWorkerPost[]>();
    const distribution: Record<string, { workerName: string; assignedCount: number }> = {};
    for (const w of activeWorkers) {
      buckets.set(w.id, []);
      distribution[w.id] = { workerName: w.name, assignedCount: 0 };
    }

    sheetData.posts.forEach((raw, idx) => {
      const targetWorker = activeWorkers[idx % activeWorkers.length];
      buckets.get(targetWorker.id)!.push({
        sourceSheetId: sheet.id,
        sourceRowNumber: raw.rowNumber,
        postKey: makeSharedPostKey(sheet.id, nextRevision, raw.id),
        postId: raw.id,
        imageRaw: raw.imageRaw,
        driveFileId: raw.driveFileId,
        comment: raw.comment,
        commentMissing: raw.commentMissing,
        sourceTitle: raw.sourceTitle || '',
        sourceStory: raw.sourceStory || '',
        addedAt: now,
      });
      distribution[targetWorker.id].assignedCount += 1;
    });

    // Splice replacement stories into the exact same queue position so older/newer sheet order is preserved
    for (const w of activeWorkers) {
      const slice = buckets.get(w.id) || [];
      const insertAt = insertPosByWorker.get(w.id);
      if (typeof insertAt === 'number' && insertAt >= 0 && insertAt <= w.queuedPosts.length) {
        w.queuedPosts.splice(insertAt, 0, ...slice);
      } else {
        w.queuedPosts.push(...slice);
      }
    }

    // 3. Immediately rebuild today's batch for every active worker so changes appear INSTANTLY team-wide
    for (const w of activeWorkers) {
      try {
        await syncAndEnsureDailyBatch(w, today, googleToken);
      } catch (err) {
        w.lastSyncError = err instanceof Error ? err.message : 'Sync failed after replacing shared sheet.';
        const locked = getLockedValidatedPostKeys(w);
        const todayKeys = new Set((w.dailyBatches[today]?.posts || []).map((p) => p.postKey));
        w.lastSyncStats.remainingFreshPosts = w.queuedPosts.filter(
          (q) => !locked.has(q.postKey) && !todayKeys.has(q.postKey)
        ).length;
      }
    }

    // Refresh remaining stock counter for any paused workers whose old unvalidated queue changed
    for (const w of Object.values(store.workers)) {
      if (w.active) continue;
      const locked = getLockedValidatedPostKeys(w);
      const todayKeys = new Set((w.dailyBatches[today]?.posts || []).map((p) => p.postKey));
      w.lastSyncStats.remainingFreshPosts = (w.queuedPosts || []).filter(
        (q) => !locked.has(q.postKey) && !todayKeys.has(q.postKey)
      ).length;
    }

    const detectedReplaceTitle = !customName
      ? await fetchSpreadsheetTitle(sheetUrl, googleToken)
      : null;
    sheet.name =
      customName ||
      (detectedReplaceTitle
        ? detectedReplaceTitle.includes(today)
          ? detectedReplaceTitle
          : `${detectedReplaceTitle} · ${today}`
        : sheet.name
      ).slice(0, 120);
    sheet.sheetUrl = sheetUrl;
    sheet.spreadsheetId = sheetData.spreadsheetId;
    sheet.gid = sheetData.gid;
    sheet.totalPosts = sheetData.posts.length;
    sheet.duplicateIdsSkipped = sheetData.duplicateIdsSkipped;
    sheet.revision = nextRevision;
    sheet.replacedCount = (sheet.replacedCount || 0) + 1;
    sheet.updatedAt = now;
    sheet.distribution = distribution;

    writeStore(store);

    if (getServiceAccountStatus().configured) {
      void ensureUrlColumnInGoogleSheet(sheetUrl);
    }

    res.json({
      sheet: summarizeSharedSheetForAdmin(sheet, store.workers, today),
      replacedInTodayCount,
      workers: Object.values(store.workers)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((w) => summarizeWorkerForAdmin(w, today)),
      sharedSheets: store.sharedSheets
        .slice()
        .reverse()
        .map((s) => summarizeSharedSheetForAdmin(s, store.workers, today)),
    });
  });

  // 6e. Remove a Shared Story Sheet (removes unvalidated posts from team queue & today, preserves validated work)
  app.delete('/api/admin/shared-sheets/:sheetId', async (req: Request, res: Response) => {
    const sheetId = String(req.params.sheetId || '').trim();
    if (!VALID_ID_REGEX.test(sheetId)) {
      res.status(400).json({ error: 'Invalid sheet ID.' });
      return;
    }

    const store = readStore();
    if (!Array.isArray(store.sharedSheets)) store.sharedSheets = [];
    const idx = store.sharedSheets.findIndex((s) => s.id === sheetId);
    if (idx === -1) {
      res.status(404).json({ error: 'Story sheet not found.' });
      return;
    }

    const googleToken =
      typeof req.headers['x-google-access-token'] === 'string'
        ? req.headers['x-google-access-token'].trim()
        : '';
    const today = getTodayDateString(store.timezone);
    const now = new Date().toISOString();

    for (const w of Object.values(store.workers)) {
      if (!Array.isArray(w.queuedPosts)) w.queuedPosts = [];
      w.queuedPosts = w.queuedPosts.filter((q) => q.sourceSheetId !== sheetId);

      for (const batch of Object.values(w.dailyBatches || {})) {
        if (!batch || !Array.isArray(batch.posts)) continue;
        const keptSteps = batch.posts.filter((step) => {
          if (!isPostFromSharedSheet(step, sheetId)) return true;
          return isPostValidatedAnywhere(w, step.postKey);
        });
        if (keptSteps.length !== batch.posts.length) {
          batch.posts = keptSteps;
          batch.uniquePostCount = new Set(keptSteps.map((s) => s.postKey)).size;
          batch.completedAt =
            keptSteps.length > 0 && keptSteps.every((s) => s.validated)
              ? batch.completedAt || now
              : null;
        }
      }
    }

    store.sharedSheets.splice(idx, 1);

    for (const w of Object.values(store.workers)) {
      if (w.active) {
        try {
          await syncAndEnsureDailyBatch(w, today, googleToken);
        } catch (err) {
          w.lastSyncError = err instanceof Error ? err.message : 'Sync failed after removing shared sheet.';
        }
      } else {
        const locked = getLockedValidatedPostKeys(w);
        const todayKeys = new Set((w.dailyBatches[today]?.posts || []).map((p) => p.postKey));
        w.lastSyncStats.remainingFreshPosts = (w.queuedPosts || []).filter(
          (q) => !locked.has(q.postKey) && !todayKeys.has(q.postKey)
        ).length;
      }
    }

    writeStore(store);

    res.json({
      ok: true,
      workers: Object.values(store.workers)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((w) => summarizeWorkerForAdmin(w, today)),
      sharedSheets: store.sharedSheets
        .slice()
        .reverse()
        .map((s) => summarizeSharedSheetForAdmin(s, store.workers, today)),
    });
  });

  // 7. Admin inspect a worker's posts for a specific date
  app.get('/api/admin/workers/:workerId/day/:date', (req: Request, res: Response) => {
    const workerId = String(req.params.workerId || '').trim();
    const date = String(req.params.date || '').trim();
    if (!VALID_ID_REGEX.test(workerId) || !VALID_DATE_REGEX.test(date)) {
      res.status(400).json({ error: 'Invalid worker ID or date.' });
      return;
    }
    const store = readStore();
    const worker = store.workers[workerId];
    if (!worker) {
      res.status(404).json({ error: 'Worker not found.' });
      return;
    }
    res.json({
      workerName: worker.name,
      batch: worker.dailyBatches[date] || null,
    });
  });

  // =========================================================================
  // WORKER DASHBOARD API ROUTES (Isolated — ONLY that worker's 40 daily posts)
  // =========================================================================

  // 1. Load worker's daily 40-post dashboard by their PRIVATE link token (never exposes admin panel or other workers)
  app.get('/api/worker/:workerToken/dashboard', async (req: Request, res: Response) => {
    const workerToken = String(req.params.workerToken || '').trim();
    if (!VALID_ID_REGEX.test(workerToken)) {
      res.status(400).json({ error: 'Invalid worker link.' });
      return;
    }

    const store = readStore();
    const allowAdminFallback = isAdminAuthenticated(req, store);
    const worker = findWorkerByPrivateToken(store, workerToken, allowAdminFallback);
    if (!worker) {
      res.status(404).json({ error: 'Worker link not found or expired. Please request your personal link from the administrator.' });
      return;
    }
    if (!worker.active) {
      res.status(403).json({ error: 'This worker account is currently paused by the administrator.' });
      return;
    }

    // STRICT TODAY-ONLY RULE: Always serve ONLY the server's current date (never tomorrow or past days)
    const today = getTodayDateString(store.timezone);
    const googleToken =
      typeof req.headers['x-google-access-token'] === 'string'
        ? req.headers['x-google-access-token'].trim()
        : '';

    // Automatically generate today's brand-new 40 posts (20 Group 1 + 20 Group 2) as soon as 00:00 rolls into a new day!
    let syncWarning: string | null = null;
    if (!worker.dailyBatches[today] || worker.dailyBatches[today].posts.length === 0) {
      try {
        await syncAndEnsureDailyBatch(worker, today, googleToken);
        writeStore(store);
      } catch (err) {
        syncWarning = err instanceof Error ? err.message : 'Unable to sync today’s posts.';
      }
    } else {
      // Auto-hydrate any posts whose baseComment is still blank (e.g., sheets using "Split Part 1" synced before fallback)
      const existingPosts = worker.dailyBatches[today].posts;
      const missingCommentPosts = existingPosts.filter(
        (p) => !stripCommentFooter(p.baseComment ?? p.comment)
      );
      if (missingCommentPosts.length > 0) {
        try {
          const urlsToFetch = new Set<string>();
          for (const p of missingCommentPosts) {
            if (p.sourceSheetId) {
              const shared = (store.sharedSheets || []).find((s) => s.id === p.sourceSheetId);
              if (shared?.sheetUrl) urlsToFetch.add(shared.sheetUrl);
            } else {
              const keySheetMatch = /^shared:([^:]+):r\d+::/.exec(p.postKey || '');
              if (keySheetMatch) {
                const shared = (store.sharedSheets || []).find((s) => s.id === keySheetMatch[1]);
                if (shared?.sheetUrl) urlsToFetch.add(shared.sheetUrl);
              } else if (worker.sheetUrl.trim()) {
                urlsToFetch.add(worker.sheetUrl.trim());
              }
            }
          }

          let hydratedAny = false;
          for (const url of urlsToFetch) {
            try {
              const sheetData = await fetchSheetPostsFromUrl(url, googleToken);
              const byId = new Map(
                sheetData.posts.map((row) => [row.id.trim().toLowerCase(), row])
              );
              for (const p of existingPosts) {
                if (stripCommentFooter(p.baseComment ?? p.comment)) continue;
                const matched = byId.get(p.postId.trim().toLowerCase());
                if (matched && matched.comment.trim()) {
                  const cleanBase = stripCommentFooter(matched.comment);
                  p.baseComment = cleanBase;
                  p.comment = formatWorkerComment(cleanBase, p.addedLink ?? null);
                  p.commentMissing = p.comment.trim().length === 0;
                  if (!p.sourceRowNumber && matched.rowNumber) {
                    p.sourceRowNumber = matched.rowNumber;
                  }
                  hydratedAny = true;
                }
              }
            } catch {
              // ignore individual sheet hydration failure
            }
          }
          if (hydratedAny) {
            writeStore(store);
          }
        } catch {
          // ignore
        }
      }
    }

    const batch = worker.dailyBatches[today] || {
      date: today,
      dayNumber: Object.keys(worker.dailyBatches).length + 1,
      uniquePostCount: 0,
      carriedOverCount: 0,
      createdAt: new Date().toISOString(),
      completedAt: null,
      posts: [],
    };

    // Strip sheet URLs, internal worker ID, & raw story columns — Worker receives ONLY today's 40 steps
    res.json({
      workerName: worker.name,
      date: today,
      timezone: store.timezone,
      serverNowIso: new Date().toISOString(),
      msUntilMidnight: getMsUntilNextMidnight(store.timezone),
      dayNumber: batch.dayNumber,
      uniquePostCount: batch.uniquePostCount || Math.ceil(batch.posts.length / 2),
      carriedOverCount: batch.carriedOverCount || 0,
      completedAt: batch.completedAt,
      syncWarning,
      posts: batch.posts.map(toPublicWorkerPost),
    });
  });

  // 2. Validate or Undo a slot — STRICTLY locked to server TODAY only & worker's private token
  app.post('/api/worker/:workerToken/post-state', async (req: Request, res: Response) => {
    const workerToken = String(req.params.workerToken || '').trim();
    const clientDate =
      typeof req.body?.date === 'string' && VALID_DATE_REGEX.test(req.body.date)
        ? req.body.date
        : '';
    const stepKey =
      typeof req.body?.stepKey === 'string'
        ? req.body.stepKey.trim()
        : typeof req.body?.postKey === 'string'
        ? req.body.postKey.trim()
        : '';
    const action = req.body?.action;

    if (!VALID_ID_REGEX.test(workerToken) || !stepKey) {
      res.status(400).json({ error: 'Invalid request.' });
      return;
    }

    const store = readStore();
    const today = getTodayDateString(store.timezone);

    // If midnight 00:00 passed since the worker loaded the page, tell client to refresh immediately into the new day
    if (clientDate && clientDate !== today) {
      res.status(409).json({
        code: 'DAY_ROLLED_OVER',
        today,
        error: '00:00 reached — a new day started. Loading today’s 20 new posts (40 steps)...',
      });
      return;
    }

    const allowAdminFallback = isAdminAuthenticated(req, store);
    const worker = findWorkerByPrivateToken(store, workerToken, allowAdminFallback);
    if (!worker || !worker.active) {
      res.status(404).json({ error: 'Worker link not found or inactive.' });
      return;
    }

    const batch = worker.dailyBatches[today];
    if (!batch) {
      res.status(404).json({ error: 'Today’s daily batch is not ready yet. Refreshing...' });
      return;
    }

    const post = batch.posts.find((p) => p.stepKey === stepKey || p.postKey === stepKey);
    if (!post) {
      res.status(404).json({ error: 'Post slot not found in today’s batch.' });
      return;
    }

    const rawLinkOnValidate =
      typeof req.body?.link === 'string' ? req.body.link.trim() : '';
    const updatedSiblingSteps: ReturnType<typeof toPublicWorkerPost>[] = [];

    if (action === 'validate') {
      // If the worker pasted a link in the input box and clicked "Valid & Next Post" directly,
      // save & attach it to BOTH List A and List B before writing to Google Sheets!
      if (rawLinkOnValidate) {
        const validUrl = isValidHttpUrl(rawLinkOnValidate);
        if (!validUrl) {
          res.status(400).json({
            error: 'Please enter a valid blog link starting with https:// or http://.',
          });
          return;
        }
        const baseComment = post.baseComment ?? post.comment;
        const updatedComment = appendLinkToComment(baseComment, validUrl);
        for (const sibling of batch.posts) {
          if (sibling.postKey === post.postKey) {
            sibling.baseComment = baseComment;
            sibling.addedLink = validUrl;
            sibling.comment = updatedComment;
            sibling.commentMissing = updatedComment.trim().length === 0;
          }
        }
      }

      post.validated = true;
      post.validatedAt = new Date().toISOString();
      post.errorNote = null;
      // Permanently lock this postKey once validated so it NEVER repeats on future days
      if (!Array.isArray(worker.validatedPostKeys)) worker.validatedPostKeys = [];
      if (!worker.validatedPostKeys.includes(post.postKey)) {
        worker.validatedPostKeys.push(post.postKey);
      }
      worker.usedPostKeys = [...worker.validatedPostKeys];

      for (const sibling of batch.posts) {
        if (sibling.postKey === post.postKey) {
          updatedSiblingSteps.push(toPublicWorkerPost(sibling));
        }
      }
    } else if (action === 'undo') {
      post.validated = false;
      post.validatedAt = null;
      // Only unlock if NEITHER List A nor List B (nor any past day) has validated this post
      if (!isPostValidatedAnywhere(worker, post.postKey)) {
        worker.validatedPostKeys = (worker.validatedPostKeys || []).filter(
          (k) => k !== post.postKey
        );
        worker.usedPostKeys = [...worker.validatedPostKeys];
      }
    } else if (action === 'error') {
      const note = typeof req.body?.errorNote === 'string' ? req.body.errorNote.trim().slice(0, 300) : 'Image error';
      if (!post.validated) {
        post.errorNote = note;
      }
    } else if (action === 'clear_error') {
      post.errorNote = null;
    } else {
      res.status(400).json({ error: 'Unknown action.' });
      return;
    }

    if (batch.posts.length > 0 && batch.posts.every((p) => p.validated)) {
      batch.completedAt = batch.completedAt || new Date().toISOString();
    } else {
      batch.completedAt = null;
    }

    writeStore(store);

    // Resolve the original Story Database Sheet (or personal sheet) for this exact post
    const sourceSheetUrl = (() => {
      if (post.sourceSheetId) {
        const shared = (store.sharedSheets || []).find((s) => s.id === post.sourceSheetId);
        if (shared?.sheetUrl) return shared.sheetUrl;
      }
      const keySheetMatch = /^shared:([^:]+):r\d+::/.exec(post.postKey || '');
      if (keySheetMatch) {
        const shared = (store.sharedSheets || []).find((s) => s.id === keySheetMatch[1]);
        if (shared?.sheetUrl) return shared.sheetUrl;
      }
      if (worker.sheetUrl.trim()) return worker.sheetUrl.trim();
      const rawKeyMatch = /^([a-zA-Z0-9_-]{10,128}):([0-9]+)::/.exec(post.postKey || '');
      if (rawKeyMatch) {
        const sharedBySpreadsheet = (store.sharedSheets || []).find(
          (s) => s.spreadsheetId === rawKeyMatch[1]
        );
        if (sharedBySpreadsheet?.sheetUrl) return sharedBySpreadsheet.sheetUrl;
        return `https://docs.google.com/spreadsheets/d/${rawKeyMatch[1]}/edit#gid=${rawKeyMatch[2]}`;
      }
      return '';
    })();

    let sheetWrite: { attempted: boolean; ok: boolean; rowNumber?: number; error?: string } = {
      attempted: false,
      ok: false,
    };

    if (sourceSheetUrl) {
      if (!getServiceAccountStatus().configured) {
        sheetWrite = {
          attempted: false,
          ok: false,
          error: 'GOOGLE_SERVICE_ACCOUNT_JSON is not configured in Settings > Secrets.',
        };
      } else {
        const siblings = batch.posts.filter((p) => p.postKey === post.postKey);
        const listADone = siblings.some((p) => p.list === 'A' && p.validated);
        const listBDone = siblings.some((p) => p.list === 'B' && p.validated);
        const statusText =
          listADone && listBDone
            ? 'DONE (2/2)'
            : listADone
            ? 'LIST A DONE (1/2)'
            : listBDone
            ? 'LIST B DONE (1/2)'
            : post.errorNote
            ? `ERROR: ${post.errorNote.slice(0, 80)}`
            : 'PENDING';
        const queuedMatch = (worker.queuedPosts || []).find((q) => q.postKey === post.postKey);
        const sourceRowNumber = post.sourceRowNumber ?? queuedMatch?.sourceRowNumber ?? null;
        const effectiveBlogLink =
          post.addedLink ||
          siblings.find((s) => Boolean(s.addedLink))?.addedLink ||
          undefined;

        // Await write-back on validate so the URL column + exact row is guaranteed updated immediately!
        if (action === 'validate') {
          const writeRes = await writePostProgressToGoogleSheet({
            sheetUrl: sourceSheetUrl,
            postId: post.postId,
            sourceRowNumber,
            imageRaw: post.imageRaw,
            comment: post.baseComment ?? post.comment,
            status: statusText,
            workerName: worker.name,
            blogLink: effectiveBlogLink,
            validatedAt: post.validatedAt || (listADone || listBDone ? new Date().toISOString() : ''),
          });
          sheetWrite = {
            attempted: true,
            ok: writeRes.ok,
            rowNumber: writeRes.rowNumber,
            error: writeRes.error,
          };
        } else {
          void writePostProgressToGoogleSheet({
            sheetUrl: sourceSheetUrl,
            postId: post.postId,
            sourceRowNumber,
            imageRaw: post.imageRaw,
            comment: post.baseComment ?? post.comment,
            status: statusText,
            workerName: worker.name,
            blogLink: effectiveBlogLink,
            validatedAt: post.validatedAt || (listADone || listBDone ? new Date().toISOString() : ''),
          });
        }
      }
    }

    res.json({
      post: toPublicWorkerPost(post),
      updatedPosts: updatedSiblingSteps.length > 0 ? updatedSiblingSteps : [toPublicWorkerPost(post)],
      completedAt: batch.completedAt,
      validatedCount: batch.posts.filter((p) => p.validated).length,
      totalCount: batch.posts.length,
      sheetWrite,
    });
  });

  // 3. Generate AdSense-safe article using exact OpenAI logic + Ads config (cached across List A & List B)
  app.post('/api/worker/:workerToken/generate-html', async (req: Request, res: Response) => {
    const workerToken = String(req.params.workerToken || '').trim();
    const clientDate =
      typeof req.body?.date === 'string' && VALID_DATE_REGEX.test(req.body.date)
        ? req.body.date
        : '';
    const stepKey = typeof req.body?.stepKey === 'string' ? req.body.stepKey.trim() : '';
    const forceRegenerate = req.body?.regenerate === true;

    if (!VALID_ID_REGEX.test(workerToken) || !stepKey) {
      res.status(400).json({ error: 'Invalid request.' });
      return;
    }

    const store = readStore();
    const today = getTodayDateString(store.timezone);
    if (clientDate && clientDate !== today) {
      res.status(409).json({
        code: 'DAY_ROLLED_OVER',
        today,
        error: '00:00 reached — a new day started. Loading today’s posts...',
      });
      return;
    }

    const allowAdminFallback = isAdminAuthenticated(req, store);
    const worker = findWorkerByPrivateToken(store, workerToken, allowAdminFallback);
    if (!worker || !worker.active) {
      res.status(404).json({ error: 'Worker link not found or inactive.' });
      return;
    }

    const batch = worker.dailyBatches[today];
    if (!batch) {
      res.status(404).json({ error: 'Today’s daily batch is not ready yet.' });
      return;
    }

    const post = batch.posts.find((p) => p.stepKey === stepKey || p.postKey === stepKey);
    if (!post) {
      res.status(404).json({ error: 'Post slot not found in today’s batch.' });
      return;
    }

    const latestConfig = readArticleConfig();
    if (
      !forceRegenerate &&
      post.generatedArticle &&
      post.generatedArticle.generatorVersion === 'openai-v1'
    ) {
      // Always serve the latest configured AdSense codes (1..4) with cached OpenAI article text
      res.json({
        article: {
          ...post.generatedArticle,
          adsenseCodes: [...latestConfig.adsenseCodes] as [string, string, string, string],
        },
        postKey: post.postKey,
        cached: true,
      });
      return;
    }

    // Hydrate TITLE & STORY columns from queued shared sheet or source Google Sheet if missing
    let sourceTitle = post._sourceTitle || '';
    let sourceStory = post._sourceStory || '';

    if (!sourceTitle || !sourceStory) {
      const queuedMatch = (worker.queuedPosts || []).find((q) => q.postKey === post.postKey);
      if (queuedMatch) {
        if (!sourceTitle && queuedMatch.sourceTitle) sourceTitle = queuedMatch.sourceTitle;
        if (!sourceStory && queuedMatch.sourceStory) sourceStory = queuedMatch.sourceStory;
        post._sourceTitle = sourceTitle;
        post._sourceStory = sourceStory;
      }
    }

    const hydrateSheetUrl = (() => {
      if (post.sourceSheetId) {
        const shared = (store.sharedSheets || []).find((s) => s.id === post.sourceSheetId);
        if (shared?.sheetUrl) return shared.sheetUrl;
      }
      return worker.sheetUrl.trim();
    })();

    if ((!sourceTitle || !sourceStory) && hydrateSheetUrl) {
      try {
        const googleToken =
          typeof req.headers['x-google-access-token'] === 'string'
            ? req.headers['x-google-access-token'].trim()
            : '';
        const sheetData = await fetchSheetPostsFromUrl(hydrateSheetUrl, googleToken);
        const byPostId = new Map(
          sheetData.posts.map((row) => [row.id.trim().toLowerCase(), row])
        );
        const freshHydrateStore = readStore();
        const freshHydrateWorker = freshHydrateStore.workers[worker.id];
        const freshHydrateBatch = freshHydrateWorker?.dailyBatches?.[today];
        if (freshHydrateBatch) {
          for (const item of freshHydrateBatch.posts) {
            if (post.sourceSheetId && item.sourceSheetId && item.sourceSheetId !== post.sourceSheetId) {
              continue;
            }
            const matchedRow = byPostId.get(item.postId.trim().toLowerCase());
            if (matchedRow) {
              item._sourceTitle = matchedRow.sourceTitle || '';
              item._sourceStory = matchedRow.sourceStory || '';
            }
          }
          writeStore(freshHydrateStore);
        }
        const matchedSelf = byPostId.get(post.postId.trim().toLowerCase());
        if (matchedSelf) {
          sourceTitle = matchedSelf.sourceTitle || sourceTitle;
          sourceStory = matchedSelf.sourceStory || sourceStory;
        }
      } catch (hydrateErr) {
        if (!sourceTitle && !sourceStory) {
          const msg =
            hydrateErr instanceof Error
              ? hydrateErr.message
              : 'Unable to load TITLE and STORY columns from the Google Sheet.';
          res.status(502).json({ error: msg });
          return;
        }
      }
    }

    try {
      const article = await generateAdSenseArticleWithOpenAI({
        articleId: post.postId,
        title: sourceTitle,
        story: sourceStory,
      });

      const freshStore = readStore();
      const freshWorker = freshStore.workers[worker.id];
      const freshBatch = freshWorker?.dailyBatches?.[today];
      if (freshBatch) {
        for (const sibling of freshBatch.posts) {
          if (sibling.postKey === post.postKey) {
            sibling.generatedArticle = article;
            sibling.generatedHtml = null;
          }
        }
        writeStore(freshStore);
      }

      res.json({ article, postKey: post.postKey, cached: false });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to generate HTML article.';
      res.status(502).json({ error: msg });
    }
  });

  // 4. Validate and attach the worker's published blog link to the end of COMMENT (synced on List A & List B)
  //    AND automatically create/update the "URL" column in the original Google Sheet for that story row
  app.post('/api/worker/:workerToken/post-link', async (req: Request, res: Response) => {
    const workerToken = String(req.params.workerToken || '').trim();
    const clientDate =
      typeof req.body?.date === 'string' && VALID_DATE_REGEX.test(req.body.date)
        ? req.body.date
        : '';
    const stepKey = typeof req.body?.stepKey === 'string' ? req.body.stepKey.trim() : '';
    const rawLink = typeof req.body?.link === 'string' ? req.body.link.trim() : '';

    if (!VALID_ID_REGEX.test(workerToken) || !stepKey) {
      res.status(400).json({ error: 'Invalid request.' });
      return;
    }

    const validUrl = isValidHttpUrl(rawLink);
    if (!validUrl) {
      res.status(400).json({ error: 'Please enter a valid blog link starting with https:// or http://.' });
      return;
    }

    const store = readStore();
    const today = getTodayDateString(store.timezone);
    if (clientDate && clientDate !== today) {
      res.status(409).json({
        code: 'DAY_ROLLED_OVER',
        today,
        error: '00:00 reached — a new day started. Loading today’s posts...',
      });
      return;
    }

    const allowAdminFallback = isAdminAuthenticated(req, store);
    const worker = findWorkerByPrivateToken(store, workerToken, allowAdminFallback);
    if (!worker || !worker.active) {
      res.status(404).json({ error: 'Worker link not found or inactive.' });
      return;
    }

    const batch = worker.dailyBatches[today];
    if (!batch) {
      res.status(404).json({ error: 'Today’s daily batch is not ready yet.' });
      return;
    }

    const targetPost = batch.posts.find((p) => p.stepKey === stepKey || p.postKey === stepKey);
    if (!targetPost) {
      res.status(404).json({ error: 'Post slot not found in today’s batch.' });
      return;
    }

    const baseComment = targetPost.baseComment ?? targetPost.comment;
    const updatedComment = appendLinkToComment(baseComment, validUrl);
    const updatedSteps: ReturnType<typeof toPublicWorkerPost>[] = [];

    for (const sibling of batch.posts) {
      if (sibling.postKey === targetPost.postKey) {
        sibling.baseComment = baseComment;
        sibling.addedLink = validUrl;
        sibling.comment = updatedComment;
        sibling.commentMissing = updatedComment.trim().length === 0;
        updatedSteps.push(toPublicWorkerPost(sibling));
      }
    }

    writeStore(store);

    // Immediately create/update the "URL" column in the Story Database Sheet on the EXACT row of this story
    let sheetUrlSynced = false;
    let sheetWrite: { attempted: boolean; ok: boolean; rowNumber?: number; error?: string } = {
      attempted: false,
      ok: false,
    };
    const linkSourceSheetUrl = (() => {
      if (targetPost.sourceSheetId) {
        const shared = (store.sharedSheets || []).find((s) => s.id === targetPost.sourceSheetId);
        if (shared?.sheetUrl) return shared.sheetUrl;
      }
      const keySheetMatch = /^shared:([^:]+):r\d+::/.exec(targetPost.postKey || '');
      if (keySheetMatch) {
        const shared = (store.sharedSheets || []).find((s) => s.id === keySheetMatch[1]);
        if (shared?.sheetUrl) return shared.sheetUrl;
      }
      if (worker.sheetUrl.trim()) return worker.sheetUrl.trim();
      const rawKeyMatch = /^([a-zA-Z0-9_-]{10,128}):([0-9]+)::/.exec(targetPost.postKey || '');
      if (rawKeyMatch) {
        const sharedBySpreadsheet = (store.sharedSheets || []).find(
          (s) => s.spreadsheetId === rawKeyMatch[1]
        );
        if (sharedBySpreadsheet?.sheetUrl) return sharedBySpreadsheet.sheetUrl;
        return `https://docs.google.com/spreadsheets/d/${rawKeyMatch[1]}/edit#gid=${rawKeyMatch[2]}`;
      }
      return '';
    })();
    if (linkSourceSheetUrl) {
      if (!getServiceAccountStatus().configured) {
        sheetWrite = {
          attempted: false,
          ok: false,
          error: 'GOOGLE_SERVICE_ACCOUNT_JSON is not configured in Settings > Secrets.',
        };
      } else {
        try {
          const queuedMatch = (worker.queuedPosts || []).find((q) => q.postKey === targetPost.postKey);
          const sourceRowNumber = targetPost.sourceRowNumber ?? queuedMatch?.sourceRowNumber ?? null;
          const writeRes = await writePostUrlToGoogleSheet({
            sheetUrl: linkSourceSheetUrl,
            postId: targetPost.postId,
            url: validUrl,
            sourceRowNumber,
            imageRaw: targetPost.imageRaw,
            comment: baseComment,
          });
          sheetUrlSynced = writeRes.ok;
          sheetWrite = {
            attempted: true,
            ok: writeRes.ok,
            rowNumber: writeRes.rowNumber,
            error: writeRes.error,
          };
        } catch (err) {
          sheetUrlSynced = false;
          sheetWrite = {
            attempted: true,
            ok: false,
            error: err instanceof Error ? err.message : 'Unable to write URL to Google Sheet.',
          };
        }
      }
    }

    res.json({
      addedLink: validUrl,
      comment: updatedComment,
      updatedPosts: updatedSteps,
      sheetUrlSynced,
      sheetWrite,
    });
  });

  // =========================================================================
  // ORIGINAL GOOGLE DRIVE IMAGE PROXY (Unmodified Real Images)
  // =========================================================================

  app.get('/api/drive/public-image/:fileId', async (req: Request, res: Response) => {
    const fileId = String(req.params.fileId || '').trim();
    const paths = resolveCachePaths(fileId);
    if (!paths) {
      res.status(400).json({ error: 'Invalid Google Drive file ID.' });
      return;
    }

    const googleTokenHeader = req.headers['x-google-access-token'];
    const googleToken = typeof googleTokenHeader === 'string' ? googleTokenHeader.trim() : '';

    if (fs.existsSync(paths.binPath) && fs.existsSync(paths.metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(paths.metaPath, 'utf-8')) as { contentType?: string };
        res.setHeader('Content-Type', meta.contentType || 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        fs.createReadStream(paths.binPath).pipe(res);
        return;
      } catch {
        // re-fetch
      }
    }

    const tryDownload = async (url: string, headers: Record<string, string> = {}) => {
      const upstream = await fetchGoogleSafe(url, headers);
      if (!upstream.ok) return null;
      const contentType = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!contentType.startsWith('image/')) return null;
      const ab = await upstream.arrayBuffer();
      if (ab.byteLength === 0 || ab.byteLength > MAX_IMAGE_BYTES) return null;
      const buf = Buffer.from(ab);
      fs.writeFileSync(paths.binPath, buf);
      fs.writeFileSync(
        paths.metaPath,
        JSON.stringify({ contentType, size: buf.byteLength, cachedAt: new Date().toISOString() })
      );
      return { contentType, buf };
    };

    try {
      let result: { contentType: string; buf: Buffer } | null = null;
      const effectiveDriveToken = googleToken || (await getServiceAccountAccessToken()) || '';

      if (effectiveDriveToken) {
        result = await tryDownload(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
          { Authorization: `Bearer ${effectiveDriveToken}` }
        );
      }
      if (!result) {
        result = await tryDownload(
          `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`
        );
      }
      if (!result) {
        result = await tryDownload(
          `https://lh3.googleusercontent.com/d/${encodeURIComponent(fileId)}=w2000`
        );
      }
      if (!result) {
        result = await tryDownload(
          `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w1600`
        );
      }

      if (!result) {
        res.status(403).json({
          code: 'DRIVE_IMAGE_PRIVATE',
          error:
            'Unable to load this Google Drive image. Make sure the image/folder is shared as "Anyone with the link can view".',
        });
        return;
      }

      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(result.buf);
    } catch {
      res.status(502).json({ error: 'Failed to download original image from Google Drive.' });
    }
  });

  app.get('/api/public-external-image', async (req: Request, res: Response) => {
    const targetUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!targetUrl || targetUrl.length > 2048 || !isSafePublicHttpsUrl(targetUrl)) {
      res.status(400).json({ error: 'Invalid or disallowed image URL.' });
      return;
    }

    try {
      const upstream = await fetch(targetUrl, { redirect: 'manual' });
      if (!upstream.ok) {
        res.status(502).json({ error: `Remote host returned HTTP ${upstream.status}.` });
        return;
      }
      const contentType = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!contentType.startsWith('image/')) {
        res.status(422).json({ error: 'URL did not return a valid image.' });
        return;
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.byteLength > MAX_IMAGE_BYTES) {
        res.status(413).json({ error: 'Image exceeds 15 MB limit.' });
        return;
      }
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=1800');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buf);
    } catch {
      res.status(502).json({ error: 'Unable to retrieve remote image.' });
    }
  });

  // =========================================================================
  // VITE DEV MIDDLEWARE / PRODUCTION STATIC SERVING
  // =========================================================================
  const httpServer = http.createServer(app);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  // =========================================================================
  // AUTOMATIC 00:00 MIDNIGHT ROLLOVER SCHEDULER
  // =========================================================================
  let lastTrackedDate = getTodayDateString(readStore().timezone);
  let midnightSyncRunning = false;

  setInterval(async () => {
    if (midnightSyncRunning) return;
    const store = readStore();
    const currentDate = getTodayDateString(store.timezone);
    if (currentDate === lastTrackedDate) return;

    midnightSyncRunning = true;
    try {
      lastTrackedDate = currentDate;
      let changed = false;
      for (const worker of Object.values(store.workers)) {
        const hasSource =
          Boolean(worker.sheetUrl && worker.sheetUrl.trim()) ||
          (Array.isArray(worker.queuedPosts) && worker.queuedPosts.length > 0);
        if (!worker.active || !hasSource) continue;
        if (!worker.dailyBatches[currentDate] || worker.dailyBatches[currentDate].posts.length === 0) {
          try {
            await syncAndEnsureDailyBatch(worker, currentDate);
            changed = true;
          } catch (err) {
            worker.lastSyncError =
              err instanceof Error ? err.message : 'Auto-sync at 00:00 failed.';
            changed = true;
          }
        }
      }
      if (changed) {
        writeStore(store);
      }
      console.log(`[00:00 Auto-Rollover] Switched active day to ${currentDate} (${store.timezone})`);
    } finally {
      midnightSyncRunning = false;
    }
  }, 30000);

  const PORT = 3000;
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`FAHD WORKFLOW MANAGER running on http://0.0.0.0:${PORT}`);
    // Non-blocking startup sync of the default Config Google Sheet (Ads 1-4 & OpenAI config)
    const cfg = readArticleConfig();
    if (!cfg.lastSyncedAt) {
      void syncArticleConfigFromGoogleSheet({ sheetUrl: cfg.configSheetUrl }).catch(() => {
        // Non-fatal: Admin can sync manually or import Config CSV from the Admin Panel
      });
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
