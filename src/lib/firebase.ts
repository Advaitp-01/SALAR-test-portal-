import { initializeApp } from 'firebase/app';
import { browserLocalPersistence, getAuth, GoogleAuthProvider, setPersistence } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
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

export async function testFirestoreConnection(): Promise<{ ok: boolean; error?: string }> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { ok: true };
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Firestore client is offline. Please verify Firebase configuration.');
      return { ok: false, error: 'Firestore client is offline.' };
    }
    return { ok: true };
  }
}
