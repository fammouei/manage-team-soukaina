import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

// CRITICAL: Pass explicit firestoreDatabaseId from firebase-applet-config.json
export const db = getFirestore(
  app,
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
    'ai-studio-60999c32-f48e-49c4-9703-df1ce6f5afb8'
);
export const auth = getAuth(app);

// Minimal read-only Google Workspace scopes for Admin Sheets & Drive synchronization
export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
] as const;

// In-memory cache ONLY for Google Workspace OAuth access token (never localStorage/sessionStorage)
let cachedWorkspaceAccessToken: string | null = null;
let cachedWorkspaceTokenAt = 0;

// Clear cached Workspace token automatically when user signs out
onAuthStateChanged(auth, (user) => {
  if (!user) {
    cachedWorkspaceAccessToken = null;
    cachedWorkspaceTokenAt = 0;
  }
});

// Startup Firestore connection check (per Firebase Integration Skill)
let connectionTested = false;
export async function testFirestoreConnection(): Promise<void> {
  if (connectionTested) return;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Firestore connection failed: the client is offline. Please verify Firebase configuration.');
    }
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

/**
 * Standard Google Sign-In for both Workers and Admins (does NOT request Drive/Sheets scopes).
 * Workers never receive or request access to the administrator's Google Drive or Sheets.
 */
export async function signInWithGoogleBasic(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const result = await signInWithPopup(auth, provider);
  return result.user;
}

/**
 * Admin-only Google Workspace Authorization requesting read-only Sheets & Drive access.
 * Access token is held strictly in memory and cleared on sign-out.
 */
export async function connectAdminGoogleWorkspace(): Promise<{
  user: User;
  accessToken: string;
}> {
  const provider = new GoogleAuthProvider();
  for (const scope of WORKSPACE_SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({
    prompt: 'consent select_account',
  });

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error('Google did not return an OAuth access token. Please allow pop-ups and grant Google Sheets & Drive read permissions.');
  }

  cachedWorkspaceAccessToken = credential.accessToken;
  cachedWorkspaceTokenAt = Date.now();
  return { user: result.user, accessToken: credential.accessToken };
}

export function getWorkspaceAccessToken(): string | null {
  if (!cachedWorkspaceAccessToken) return null;
  // Standard Google OAuth access tokens expire after 60 minutes (warn/invalidate after 55m)
  if (Date.now() - cachedWorkspaceTokenAt > 55 * 60 * 1000) {
    cachedWorkspaceAccessToken = null;
    cachedWorkspaceTokenAt = 0;
    return null;
  }
  return cachedWorkspaceAccessToken;
}

export function clearWorkspaceAccessToken(): void {
  cachedWorkspaceAccessToken = null;
  cachedWorkspaceTokenAt = 0;
}

export async function getFirebaseIdToken(): Promise<string> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('You must be signed in.');
  }
  return currentUser.getIdToken();
}

export async function logoutUser(): Promise<void> {
  cachedWorkspaceAccessToken = null;
  cachedWorkspaceTokenAt = 0;
  await signOut(auth);
}
