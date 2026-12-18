import { getTodayDateString } from './validation';

export interface SimplePost {
  id: string;
  rowNumber: number;
  imageRaw: string;
  driveFileId: string;
  comment: string;
  commentMissing: boolean;
}

export interface SheetProgressState {
  sheetUrl: string;
  spreadsheetId: string;
  gid: string;
  spreadsheetName: string;
  sheetName: string;
  /** Map of postId -> ISO timestamp when validated */
  validatedIds: Record<string, string>;
  /** Map of postId -> error reason if image failed to load */
  errorIds: Record<string, string>;
  /** Map of dayIndex (0-based) -> YYYY-MM-DD when that 40-post day was completed */
  completedDays: Record<number, string>;
  /** Currently viewed 0-based day index (Day 1 = 0, Day 2 = 1, ...) */
  activeDayIndex: number;
  /** Last opened post index within the active day (0..39) */
  activePostIndex: number;
}

const STORAGE_LAST_URL_KEY = 'fahd_workflow_last_sheet_url_v1';
const STORAGE_PROGRESS_PREFIX = 'fahd_workflow_progress_v1_';

export function getSavedSheetUrl(): string {
  try {
    return localStorage.getItem(STORAGE_LAST_URL_KEY) || '';
  } catch {
    return '';
  }
}

export function saveLastSheetUrl(url: string): void {
  try {
    localStorage.setItem(STORAGE_LAST_URL_KEY, url);
  } catch {
    // ignore storage quota errors
  }
}

export function clearLastSheetUrl(): void {
  try {
    localStorage.removeItem(STORAGE_LAST_URL_KEY);
  } catch {
    // ignore
  }
}

function getProgressKey(spreadsheetId: string, gid: string): string {
  return `${STORAGE_PROGRESS_PREFIX}${spreadsheetId}_${gid || 'default'}`;
}

export function loadSheetProgress(
  spreadsheetId: string,
  gid: string,
  sheetUrl: string,
  spreadsheetName: string,
  sheetName: string,
  totalDays: number
): SheetProgressState {
  const fallback: SheetProgressState = {
    sheetUrl,
    spreadsheetId,
    gid,
    spreadsheetName,
    sheetName,
    validatedIds: {},
    errorIds: {},
    completedDays: {},
    activeDayIndex: 0,
    activePostIndex: 0,
  };

  try {
    const raw = localStorage.getItem(getProgressKey(spreadsheetId, gid));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<SheetProgressState>;
    const completedDays = parsed.completedDays || {};
    let activeDayIndex = typeof parsed.activeDayIndex === 'number' ? parsed.activeDayIndex : 0;

    // Automatic next-day advancement:
    // If the previously active day was fully completed on an earlier calendar date,
    // automatically move to the next 40-post day when a new day starts!
    const today = getTodayDateString();
    const completedOnDate = completedDays[activeDayIndex];
    if (completedOnDate && completedOnDate < today && activeDayIndex + 1 < totalDays) {
      activeDayIndex = activeDayIndex + 1;
      parsed.activePostIndex = 0;
    }

    if (totalDays > 0 && activeDayIndex >= totalDays) {
      activeDayIndex = Math.max(0, totalDays - 1);
    }

    return {
      ...fallback,
      ...parsed,
      sheetUrl,
      spreadsheetId,
      gid,
      spreadsheetName,
      sheetName,
      validatedIds: parsed.validatedIds || {},
      errorIds: parsed.errorIds || {},
      completedDays,
      activeDayIndex,
      activePostIndex: typeof parsed.activePostIndex === 'number' ? parsed.activePostIndex : 0,
    };
  } catch {
    return fallback;
  }
}

export function saveSheetProgress(state: SheetProgressState): void {
  try {
    localStorage.setItem(getProgressKey(state.spreadsheetId, state.gid), JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}
