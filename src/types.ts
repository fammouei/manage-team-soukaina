import type { Timestamp } from 'firebase/firestore';

export type UserRole = 'admin' | 'worker';
export type UserStatus = 'active' | 'inactive';
export type ImageStatus = 'cached' | 'drive_ready' | 'external_url' | 'missing' | 'error';
export type SyncStatus = 'idle' | 'success' | 'error';
export type BatchStatus = 'draft' | 'active' | 'completed';
export type AssignmentStatus = 'waiting' | 'completed' | 'error';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  status: UserStatus;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface Worker {
  id: string;
  name: string;
  email: string;
  authUid: string;
  active: boolean;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface SheetSettings {
  spreadsheetId: string;
  spreadsheetName: string;
  sheetName: string;
  idColumn: string;
  imageColumn: string;
  commentColumn: string;
  autoSyncEnabled: boolean;
  autoSyncIntervalMinutes: number;
  lastSyncIso: string;
  lastSyncStatus: SyncStatus;
  lastSyncMessage: string;
  lastSyncedCount: number;
  updatedBy: string;
  updatedAt: Timestamp | null;
}

export interface SheetRecord {
  id: string;
  sheetRowId: string;
  spreadsheetId: string;
  sheetName: string;
  rowNumber: number;
  imageRaw: string;
  driveFileId: string;
  imageStatus: ImageStatus;
  imageError: string;
  comment: string;
  commentMissing: boolean;
  usedInBatchId: string;
  syncedAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface DailyBatch {
  id: string;
  name: string;
  batchDate: string;
  totalPosts: number;
  assignedPosts: number;
  completedPosts: number;
  allowMultiAssign: boolean;
  status: BatchStatus;
  workerCount: number;
  createdBy: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface TaskAssignment {
  id: string;
  batchId: string;
  batchDate: string;
  batchName: string;
  postId: string;
  sequenceNumber: number;
  workerId: string;
  workerName: string;
  workerEmail: string;
  workerUid: string;
  imageRaw: string;
  driveFileId: string;
  imageStatus: ImageStatus;
  imageError: string;
  comment: string;
  status: AssignmentStatus;
  completedAt: Timestamp | null;
  errorNote: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface CompletionRecord {
  id: string;
  assignmentId: string;
  batchId: string;
  batchDate: string;
  postId: string;
  workerId: string;
  workerUid: string;
  workerEmail: string;
  workerName: string;
  status: 'completed';
  completedAt: Timestamp | null;
}

export interface GoogleSpreadsheetSummary {
  id: string;
  name: string;
  modifiedTime?: string;
  webViewLink?: string;
}

export interface GoogleWorksheetInfo {
  sheetId: number;
  title: string;
  rowCount: number;
  columnCount: number;
}

export interface SyncedRowPayload {
  recordId: string;
  sheetRowId: string;
  rowNumber: number;
  imageRaw: string;
  driveFileId: string;
  imageStatus: ImageStatus;
  imageError: string;
  comment: string;
  commentMissing: boolean;
}
