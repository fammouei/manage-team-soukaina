import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import {
  BLUEPRINT_LIMITS,
  BOOTSTRAP_ADMIN_EMAIL,
  isValidEmail,
  sanitizeDocId,
  truncate,
} from './validation';
import type {
  AssignmentStatus,
  CompletionRecord,
  DailyBatch,
  SheetRecord,
  SheetSettings,
  SyncedRowPayload,
  TaskAssignment,
  UserProfile,
  UserRole,
  Worker,
} from '../types';

/**
 * Ensures authenticated user has a profile document, checks trusted admin role,
 * and links any pre-registered Worker roster entry matching their verified email.
 */
export async function syncSignedInUser(user: User): Promise<{
  profile: UserProfile;
  role: UserRole;
  workerRecord: Worker | null;
}> {
  const email = (user.email || '').trim().toLowerCase();
  const displayName = truncate((user.displayName || email.split('@')[0] || 'User').trim(), BLUEPRINT_LIMITS.NAME_MAX);
  const uid = user.uid;

  // 1. Check trusted admin status
  let isAdmin = email === BOOTSTRAP_ADMIN_EMAIL && user.emailVerified;
  if (!isAdmin) {
    try {
      const adminSnap = await getDoc(doc(db, 'admins', uid));
      if (adminSnap.exists()) {
        isAdmin = true;
      }
    } catch {
      // Non-admin read denial on /admins is expected if doc does not exist or rules restrict
      isAdmin = false;
    }
  } else {
    // Ensure bootstrap admin also has an /admins/{uid} doc for server-side checks & consistency
    try {
      const adminRef = doc(db, 'admins', uid);
      const adminSnap = await getDoc(adminRef);
      if (!adminSnap.exists()) {
        await setDoc(adminRef, {
          uid,
          email,
          grantedBy: uid,
          createdAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `admins/${uid}`);
    }
  }

  const role: UserRole = isAdmin ? 'admin' : 'worker';

  // 2. Load or create /users/{uid}
  const userRef = doc(db, 'users', uid);
  let profile: UserProfile;
  try {
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      const newProfile = {
        uid,
        email,
        displayName,
        role,
        status: 'active' as const,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(userRef, newProfile);
      profile = {
        uid,
        email,
        displayName,
        role,
        status: 'active',
        createdAt: null,
        updatedAt: null,
      };
    } else {
      const data = userSnap.data() as UserProfile;
      profile = { ...data, role: isAdmin ? 'admin' : data.role };
      if (data.displayName !== displayName || (isAdmin && data.role !== 'admin')) {
        await updateDoc(
          userRef,
          isAdmin
            ? { displayName, role: 'admin', updatedAt: serverTimestamp() }
            : { displayName, updatedAt: serverTimestamp() }
        );
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
  }

  // 3. Link pre-created /workers/{workerId} entry if matching verified email
  let workerRecord: Worker | null = null;
  if (email) {
    try {
      const workerQuery = query(
        collection(db, 'workers'),
        where('email', '==', email),
        limit(5)
      );
      const workerSnaps = await getDocs(workerQuery);
      if (!workerSnaps.empty) {
        const firstDoc = workerSnaps.docs[0];
        const wData = firstDoc.data() as Worker;
        if (!wData.authUid) {
          await updateDoc(firstDoc.ref, {
            authUid: uid,
            updatedAt: serverTimestamp(),
          });
          workerRecord = { ...wData, authUid: uid };
        } else {
          workerRecord = wData;
        }
      }
    } catch (err) {
      // Do not crash admin sign-in if worker lookup fails, but log structured error for non-admins
      if (!isAdmin) {
        handleFirestoreError(err, OperationType.LIST, 'workers');
      }
    }
  }

  return { profile: profile!, role, workerRecord };
}

// =========================================================================
// WORKER MANAGEMENT (ADMIN)
// =========================================================================

export function subscribeWorkers(onUpdate: (workers: Worker[]) => void): Unsubscribe {
  const q = query(collection(db, 'workers'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as Worker)
        .sort((a, b) => a.name.localeCompare(b.name));
      onUpdate(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'workers')
  );
}

export async function createWorker(name: string, email: string): Promise<Worker> {
  const cleanName = truncate(name.trim(), BLUEPRINT_LIMITS.NAME_MAX);
  const cleanEmail = truncate(email.trim().toLowerCase(), BLUEPRINT_LIMITS.EMAIL_MAX);

  if (!cleanName) throw new Error('Worker name is required.');
  if (!isValidEmail(cleanEmail)) throw new Error('Please enter a valid Google email address.');

  const workerId = sanitizeDocId(`wrk_${cleanEmail.replace(/[@.]/g, '_')}`, 'wrk');
  const ref = doc(db, 'workers', workerId);

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      throw new Error(`A worker with email ${cleanEmail} already exists.`);
    }

    const payload = {
      id: workerId,
      name: cleanName,
      email: cleanEmail,
      authUid: '',
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(ref, payload);
    return {
      id: workerId,
      name: cleanName,
      email: cleanEmail,
      authUid: '',
      active: true,
      createdAt: null,
      updatedAt: null,
    };
  } catch (err) {
    if (err instanceof Error && err.message.includes('already exists')) throw err;
    handleFirestoreError(err, OperationType.CREATE, `workers/${workerId}`);
  }
}

export async function updateWorkerProfile(
  workerId: string,
  updates: { name?: string; active?: boolean }
): Promise<void> {
  const ref = doc(db, 'workers', workerId);
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (typeof updates.name === 'string') {
    const clean = truncate(updates.name.trim(), BLUEPRINT_LIMITS.NAME_MAX);
    if (!clean) throw new Error('Worker name cannot be empty.');
    payload.name = clean;
  }
  if (typeof updates.active === 'boolean') {
    payload.active = updates.active;
  }
  try {
    await updateDoc(ref, payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `workers/${workerId}`);
  }
}

export async function deleteWorkerRecord(workerId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'workers', workerId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `workers/${workerId}`);
  }
}

// =========================================================================
// GOOGLE SHEETS SETTINGS & SYNCED RECORDS POOL (ADMIN ONLY)
// =========================================================================

const SHEETS_SETTINGS_DOC_ID = 'google_sheets';

export function subscribeSheetSettings(
  onUpdate: (settings: SheetSettings | null) => void
): Unsubscribe {
  const ref = doc(db, 'settings', SHEETS_SETTINGS_DOC_ID);
  return onSnapshot(
    ref,
    (snap) => {
      onUpdate(snap.exists() ? (snap.data() as SheetSettings) : null);
    },
    (err) => handleFirestoreError(err, OperationType.GET, `settings/${SHEETS_SETTINGS_DOC_ID}`)
  );
}

export async function saveSheetSettings(
  settings: Omit<SheetSettings, 'updatedBy' | 'updatedAt'>
): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Not signed in.');

  const ref = doc(db, 'settings', SHEETS_SETTINGS_DOC_ID);
  const payload = {
    spreadsheetId: truncate(settings.spreadsheetId.trim(), BLUEPRINT_LIMITS.SPREADSHEET_FIELD_MAX),
    spreadsheetName: truncate(settings.spreadsheetName.trim(), BLUEPRINT_LIMITS.SPREADSHEET_FIELD_MAX),
    sheetName: truncate(settings.sheetName.trim(), BLUEPRINT_LIMITS.SPREADSHEET_FIELD_MAX),
    idColumn: truncate(settings.idColumn.trim(), BLUEPRINT_LIMITS.COLUMN_NAME_MAX),
    imageColumn: truncate(settings.imageColumn.trim(), BLUEPRINT_LIMITS.COLUMN_NAME_MAX),
    commentColumn: truncate(settings.commentColumn.trim(), BLUEPRINT_LIMITS.COLUMN_NAME_MAX),
    autoSyncEnabled: Boolean(settings.autoSyncEnabled),
    autoSyncIntervalMinutes: Math.min(1440, Math.max(1, Number(settings.autoSyncIntervalMinutes) || 15)),
    lastSyncIso: truncate(settings.lastSyncIso || '', 64),
    lastSyncStatus: settings.lastSyncStatus,
    lastSyncMessage: truncate(settings.lastSyncMessage || '', BLUEPRINT_LIMITS.SYNC_MESSAGE_MAX),
    lastSyncedCount: Math.max(0, Number(settings.lastSyncedCount) || 0),
    updatedBy: uid,
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(ref, payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `settings/${SHEETS_SETTINGS_DOC_ID}`);
  }
}

export function subscribeSheetRecords(onUpdate: (records: SheetRecord[]) => void): Unsubscribe {
  const q = query(collection(db, 'sheetRecords'), limit(500));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as SheetRecord)
        .sort((a, b) => a.rowNumber - b.rowNumber);
      onUpdate(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'sheetRecords')
  );
}

/**
 * Upserts synchronized spreadsheet records into /sheetRecords without creating duplicates
 * (keyed deterministically by sheet row ID). Preserves usedInBatchId on already-synced records.
 */
export async function upsertSyncedSheetRecords(params: {
  spreadsheetId: string;
  sheetName: string;
  rows: SyncedRowPayload[];
  existingRecords: SheetRecord[];
}): Promise<{ created: number; updated: number }> {
  const existingMap = new Map(params.existingRecords.map((r) => [r.id, r]));
  let created = 0;
  let updated = 0;

  // Firestore writeBatch limit is 500 operations; chunk safely in 250-doc batches
  const CHUNK_SIZE = 250;
  for (let i = 0; i < params.rows.length; i += CHUNK_SIZE) {
    const chunk = params.rows.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);

    for (const row of chunk) {
      const docId = sanitizeDocId(row.recordId, 'rec');
      const existing = existingMap.get(docId);
      const ref = doc(db, 'sheetRecords', docId);

      const commonFields = {
        spreadsheetId: truncate(params.spreadsheetId, BLUEPRINT_LIMITS.SPREADSHEET_FIELD_MAX),
        sheetName: truncate(params.sheetName, BLUEPRINT_LIMITS.SPREADSHEET_FIELD_MAX),
        rowNumber: Math.max(1, Math.min(100000, row.rowNumber)),
        imageRaw: truncate(row.imageRaw, BLUEPRINT_LIMITS.IMAGE_RAW_MAX),
        driveFileId: truncate(row.driveFileId, BLUEPRINT_LIMITS.ID_MAX),
        imageStatus: row.imageStatus,
        imageError: truncate(row.imageError, BLUEPRINT_LIMITS.ERROR_NOTE_MAX),
        comment: truncate(row.comment, BLUEPRINT_LIMITS.COMMENT_MAX),
        commentMissing: Boolean(row.commentMissing),
        usedInBatchId: existing?.usedInBatchId || '',
        updatedAt: serverTimestamp(),
      };

      if (existing) {
        batch.update(ref, commonFields);
        updated++;
      } else {
        batch.set(ref, {
          id: docId,
          sheetRowId: truncate(row.sheetRowId, BLUEPRINT_LIMITS.ID_MAX),
          ...commonFields,
          syncedAt: serverTimestamp(),
        });
        created++;
      }
    }

    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'sheetRecords');
    }
  }

  return { created, updated };
}

// =========================================================================
// DAILY BATCHES & TASK DISTRIBUTION (ADMIN)
// =========================================================================

export function subscribeBatches(onUpdate: (batches: DailyBatch[]) => void): Unsubscribe {
  const q = query(collection(db, 'batches'), limit(150));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as DailyBatch)
        .sort((a, b) => b.batchDate.localeCompare(a.batchDate) || b.id.localeCompare(a.id));
      onUpdate(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'batches')
  );
}

export function subscribeAllAssignmentsAdmin(
  onUpdate: (assignments: TaskAssignment[]) => void
): Unsubscribe {
  const q = query(collection(db, 'assignments'), limit(1000));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as TaskAssignment)
        .sort((a, b) => b.batchDate.localeCompare(a.batchDate) || a.sequenceNumber - b.sequenceNumber);
      onUpdate(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'assignments')
  );
}

export function subscribeAllCompletionsAdmin(
  onUpdate: (completions: CompletionRecord[]) => void
): Unsubscribe {
  const q = query(collection(db, 'completions'), limit(1000));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => d.data() as CompletionRecord);
      onUpdate(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'completions')
  );
}

export interface WorkerDistributionPlan {
  worker: Worker;
  count: number;
}

/**
 * Atomically creates a Daily Batch and distributes selected spreadsheet posts
 * across workers according to the administrator's configurable distribution plan.
 * Strictly strips all internal spreadsheet fields (only Image + COMMENT are stored).
 */
export async function createDailyBatchWithAssignments(params: {
  name: string;
  batchDate: string;
  records: SheetRecord[];
  distribution: WorkerDistributionPlan[];
  allowMultiAssign: boolean;
}): Promise<{ batchId: string; assignedCount: number }> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Not signed in.');

  const cleanName = truncate(params.name.trim(), BLUEPRINT_LIMITS.BATCH_NAME_MAX);
  if (!cleanName) throw new Error('Batch name is required.');
  if (!BLUEPRINT_LIMITS.DATE_PATTERN.test(params.batchDate)) {
    throw new Error('Batch date must be YYYY-MM-DD.');
  }

  const activePlans = params.distribution.filter((d) => d.count > 0);
  if (activePlans.length === 0) {
    throw new Error('Select at least one worker with at least 1 assigned post.');
  }
  if (params.records.length === 0) {
    throw new Error('No synchronized posts selected for this batch.');
  }

  const totalRequestedAssignments = activePlans.reduce((sum, p) => sum + p.count, 0);
  if (!params.allowMultiAssign && totalRequestedAssignments > params.records.length) {
    throw new Error(
      `Cannot assign ${totalRequestedAssignments} posts from ${params.records.length} available posts unless multi-assignment is explicitly enabled.`
    );
  }

  const batchId = sanitizeDocId(`batch_${params.batchDate}_${Date.now().toString(36)}`, 'batch');
  const batchRef = doc(db, 'batches', batchId);

  // Build assignments list
  interface PendingAssignment {
    docId: string;
    record: SheetRecord;
    worker: Worker;
    sequenceNumber: number;
  }

  const pendingAssignments: PendingAssignment[] = [];
  const usedRecordIds = new Set<string>();

  if (!params.allowMultiAssign) {
    // Exclusive assignment: each post goes to at most ONE worker
    let cursor = 0;
    for (const plan of activePlans) {
      for (let seq = 1; seq <= plan.count; seq++) {
        const record = params.records[cursor];
        if (!record) break;
        cursor++;
        const postSlug = sanitizeDocId(record.sheetRowId, `p${cursor}`);
        const assignmentId = sanitizeDocId(`${batchId}__${postSlug}`, 'asg');
        pendingAssignments.push({
          docId: assignmentId,
          record,
          worker: plan.worker,
          sequenceNumber: seq,
        });
        usedRecordIds.add(record.id);
      }
    }
  } else {
    // Multi-assign explicitly enabled by Admin: each selected worker receives their own sequence
    for (const plan of activePlans) {
      for (let seq = 1; seq <= plan.count; seq++) {
        const record = params.records[(seq - 1) % params.records.length];
        if (!record) break;
        const postSlug = sanitizeDocId(record.sheetRowId, `p${seq}`);
        const assignmentId = sanitizeDocId(`${batchId}__${postSlug}__${plan.worker.id}`, 'asg');
        pendingAssignments.push({
          docId: assignmentId,
          record,
          worker: plan.worker,
          sequenceNumber: seq,
        });
        usedRecordIds.add(record.id);
      }
    }
  }

  // Commit batch + assignments + sheetRecord updates atomically (first batch creates /batches/{batchId})
  const firstBatch = writeBatch(db);
  firstBatch.set(batchRef, {
    id: batchId,
    name: cleanName,
    batchDate: params.batchDate,
    totalPosts: params.records.length,
    assignedPosts: pendingAssignments.length,
    completedPosts: 0,
    allowMultiAssign: Boolean(params.allowMultiAssign),
    status: 'active',
    workerCount: activePlans.length,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  let opsCount = 1;
  let currentBatch = firstBatch;

  const flushBatch = async () => {
    try {
      await currentBatch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `batches/${batchId}`);
    }
    currentBatch = writeBatch(db);
    opsCount = 0;
  };

  for (const item of pendingAssignments) {
    if (opsCount >= 400) {
      await flushBatch();
    }
    const asgRef = doc(db, 'assignments', item.docId);
    currentBatch.set(asgRef, {
      id: item.docId,
      batchId,
      batchDate: params.batchDate,
      batchName: cleanName,
      postId: truncate(item.record.sheetRowId, BLUEPRINT_LIMITS.ID_MAX),
      sequenceNumber: item.sequenceNumber,
      workerId: item.worker.id,
      workerName: truncate(item.worker.name, BLUEPRINT_LIMITS.NAME_MAX),
      workerEmail: truncate(item.worker.email.toLowerCase(), BLUEPRINT_LIMITS.EMAIL_MAX),
      workerUid: truncate(item.worker.authUid || '', BLUEPRINT_LIMITS.ID_MAX),
      imageRaw: truncate(item.record.imageRaw, BLUEPRINT_LIMITS.IMAGE_RAW_MAX),
      driveFileId: truncate(item.record.driveFileId, BLUEPRINT_LIMITS.ID_MAX),
      imageStatus: item.record.imageStatus,
      imageError: truncate(item.record.imageError, BLUEPRINT_LIMITS.ERROR_NOTE_MAX),
      comment: truncate(item.record.comment, BLUEPRINT_LIMITS.COMMENT_MAX),
      status: 'waiting',
      completedAt: null,
      errorNote: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    opsCount++;
  }

  // Mark synced sheet records with usedInBatchId so Admin can see which rows were already batched
  for (const recId of usedRecordIds) {
    if (opsCount >= 400) {
      await flushBatch();
    }
    currentBatch.update(doc(db, 'sheetRecords', recId), {
      usedInBatchId: batchId,
      updatedAt: serverTimestamp(),
    });
    opsCount++;
  }

  if (opsCount > 0) {
    await flushBatch();
  }

  return { batchId, assignedCount: pendingAssignments.length };
}

export async function adminReopenAssignment(assignmentId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'assignments', assignmentId), {
      status: 'waiting',
      completedAt: null,
      errorNote: '',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `assignments/${assignmentId}`);
  }
}

export async function adminDeleteBatch(batchId: string, batchAssignments: TaskAssignment[]): Promise<void> {
  const CHUNK = 350;
  for (let i = 0; i < batchAssignments.length; i += CHUNK) {
    const wb = writeBatch(db);
    for (const a of batchAssignments.slice(i, i + CHUNK)) {
      wb.delete(doc(db, 'assignments', a.id));
    }
    try {
      await wb.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, 'assignments');
    }
  }
  try {
    await deleteDoc(doc(db, 'batches', batchId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `batches/${batchId}`);
  }
}

// =========================================================================
// WORKER SCOPED QUERIES & PROGRESS TRACKING
// =========================================================================

/**
 * Subscribes ONLY to assignments belonging to the signed-in worker's verified email.
 * Enforced strictly by Firestore Security Rules (Pillar 8).
 */
export function subscribeWorkerAssignments(
  workerEmail: string,
  onUpdate: (assignments: TaskAssignment[]) => void
): Unsubscribe {
  const cleanEmail = workerEmail.trim().toLowerCase();
  const q = query(
    collection(db, 'assignments'),
    where('workerEmail', '==', cleanEmail),
    limit(200)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as TaskAssignment)
        .sort((a, b) => b.batchDate.localeCompare(a.batchDate) || a.sequenceNumber - b.sequenceNumber);
      onUpdate(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'assignments')
  );
}

/**
 * Atomically marks an assigned post as completed and writes an immutable deterministic
 * completion record in /completions/{completionId} to prevent duplicate completions.
 */
export async function completeAssignedTask(assignment: TaskAssignment): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error('You must be signed in to complete tasks.');
  if (assignment.status === 'completed') return; // Idempotent guard

  const completionId = sanitizeDocId(
    `cmp_${assignment.batchId}_${assignment.postId}_${assignment.workerId}`,
    'cmp'
  );

  const wb = writeBatch(db);
  const asgRef = doc(db, 'assignments', assignment.id);
  const cmpRef = doc(db, 'completions', completionId);

  wb.update(asgRef, {
    status: 'completed' as AssignmentStatus,
    completedAt: serverTimestamp(),
    errorNote: '',
    workerUid: user.uid,
    updatedAt: serverTimestamp(),
  });

  wb.set(cmpRef, {
    id: completionId,
    assignmentId: assignment.id,
    batchId: assignment.batchId,
    batchDate: assignment.batchDate,
    postId: truncate(assignment.postId, BLUEPRINT_LIMITS.ID_MAX),
    workerId: assignment.workerId,
    workerUid: user.uid,
    workerEmail: user.email.toLowerCase(),
    workerName: truncate(assignment.workerName, BLUEPRINT_LIMITS.NAME_MAX),
    status: 'completed',
    completedAt: serverTimestamp(),
  });

  try {
    await wb.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `assignments/${assignment.id}`);
  }
}

/**
 * Flags an unfinished assigned post with an image/content error so it appears Red in the
 * 40-step workflow bar and surfaces on the Admin Dashboard.
 */
export async function flagAssignmentError(
  assignment: TaskAssignment,
  errorNote: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('You must be signed in.');
  if (assignment.status === 'completed') return;

  try {
    await updateDoc(doc(db, 'assignments', assignment.id), {
      status: 'error' as AssignmentStatus,
      errorNote: truncate(errorNote.trim() || 'Image failed to load.', BLUEPRINT_LIMITS.ERROR_NOTE_MAX),
      workerUid: user.uid,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `assignments/${assignment.id}`);
  }
}
