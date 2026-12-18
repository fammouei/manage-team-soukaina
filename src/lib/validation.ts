// Blueprint-synchronized validation limits and helpers (matches firebase-blueprint.json & firestore.rules)

export const BLUEPRINT_LIMITS = {
  ID_MAX: 128,
  EMAIL_MAX: 254,
  NAME_MAX: 120,
  SPREADSHEET_FIELD_MAX: 256,
  COLUMN_NAME_MAX: 100,
  IMAGE_RAW_MAX: 2048,
  COMMENT_MAX: 10000,
  BATCH_NAME_MAX: 160,
  ERROR_NOTE_MAX: 500,
  SYNC_MESSAGE_MAX: 500,
  DATE_PATTERN: /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/,
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
} as const;

export const BOOTSTRAP_ADMIN_EMAIL = 'fammouei@gmail.com';

export function truncate(value: string, maxLength: number): string {
  if (!value) return '';
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

export function sanitizeDocId(raw: string, prefix = 'id'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const base = cleaned || `${prefix}_${Date.now()}`;
  return base.slice(0, BLUEPRINT_LIMITS.ID_MAX);
}

export function isValidEmail(email: string): boolean {
  const trimmed = email.trim().toLowerCase();
  return trimmed.length >= 3 && trimmed.length <= BLUEPRINT_LIMITS.EMAIL_MAX && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

export function getTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function extractDriveFileId(input: string): string {
  const trimmed = (input || '').trim();
  if (!trimmed) return '';

  // Direct Drive file ID (usually 25-44 chars, alphanumeric + _ -)
  if (/^[a-zA-Z0-9_-]{18,80}$/.test(trimmed) && !trimmed.includes('http')) {
    return trimmed;
  }

  // Handle Google Sheets =IMAGE("url") formula if raw formula text was returned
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
    if (match?.[1]) {
      return match[1];
    }
  }

  return '';
}

export function extractSpreadsheetId(input: string): string {
  const trimmed = (input || '').trim();
  if (!trimmed) return '';
  const urlMatch = trimmed.match(/spreadsheets\/d\/([a-zA-Z0-9_-]{10,128})/i);
  if (urlMatch?.[1]) return urlMatch[1];
  if (/^[a-zA-Z0-9_-]{15,128}$/.test(trimmed)) return trimmed;
  return '';
}
