import { initializeApp } from 'firebase/app';
import { browserLocalPersistence, getAuth, GoogleAuthProvider, setPersistence } from 'firebase/auth';
import { collection, doc, getDocFromServer, getDocs, getFirestore, limit, query } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const firebaseProjectId = firebaseConfig.projectId || '';
export const firestoreDatabaseId = firebaseConfig.firestoreDatabaseId || '(default)';
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const persistencePromise = setPersistence(auth, browserLocalPersistence).catch(() => {});

export async function ensureLocalPersistence(): Promise<void> {
  await persistencePromise;
  await setPersistence(auth, browserLocalPersistence).catch(() => {});
}

export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export const PRIMARY_ADMIN_EMAIL = 'gurukulclassestech@gmail.com';
export const AUTHORIZED_ADMIN_EMAILS = [
  'gurukulclassestech@gmail.com',
];

export function isAuthorizedAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return AUTHORIZED_ADMIN_EMAILS.includes(email.trim().toLowerCase());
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

export function buildFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  return {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo = buildFirestoreErrorInfo(error, operationType, path);
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<{ ok: boolean; error?: string }> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { ok: true };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.toLowerCase().includes('the client is offline')) {
      console.error('Firestore client is offline. Please verify Firebase configuration.');
      return { ok: false, error: 'Firestore client is offline. Verify Firebase configuration and network access.' };
    }
    if (msg.toLowerCase().includes('quota exceeded')) {
      return { ok: false, error: 'Cloud Firestore daily quota exceeded. Quota resets at midnight Pacific.' };
    }
    return { ok: true };
  }
}

export async function verifyAdminFirestoreReadAccess(): Promise<{
  ok: boolean;
  failedCollections: string[];
  error?: string;
}> {
  const conn = await testFirestoreConnection();
  if (!conn.ok) {
    return { ok: false, failedCollections: [], error: conn.error };
  }

  const requiredCollections = ['students', 'exams', 'examAttempts', 'payments'] as const;
  const results = await Promise.all(
    requiredCollections.map(async (colName) => {
      try {
        await getDocs(query(collection(db, colName), limit(1)));
        return { colName, ok: true as const };
      } catch (err) {
        const info = buildFirestoreErrorInfo(err, OperationType.LIST, colName);
        console.error('Firestore Sync Check Error: ', JSON.stringify(info));
        const code =
          err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
        return {
          colName,
          ok: false as const,
          code,
          message: info.error,
        };
      }
    })
  );

  const failed = results.filter((r) => !r.ok);
  if (failed.length === 0) {
    return { ok: true, failedCollections: [] };
  }

  const failedNames = failed.map((f) => f.colName);
  const firstFail = failed[0];
  const lowerMsg = firstFail.message.toLowerCase();
  let error: string;
  if (firstFail.code === 'permission-denied' || lowerMsg.includes('missing or insufficient permissions')) {
    const signedEmail = auth.currentUser?.email || 'no Firebase user';
    const verifiedLabel = auth.currentUser
      ? auth.currentUser.emailVerified
        ? 'verified'
        : 'unverified'
      : 'signed out';
    error = `Cloud Firestore permission denied for [${failedNames.join(', ')}] (current auth: ${signedEmail}, ${verifiedLabel}). Sign in with verified ${PRIMARY_ADMIN_EMAIL}.`;
  } else if (lowerMsg.includes('quota exceeded')) {
    error = 'Cloud Firestore daily quota exceeded. Quota resets at midnight Pacific.';
  } else {
    error = `Cloud Firestore sync failed on [${failedNames.join(', ')}]: ${firstFail.message}`;
  }

  return { ok: false, failedCollections: failedNames, error };
}

