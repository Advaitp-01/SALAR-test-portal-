import type { UserRole } from '../types/portal';

export const REDIRECT_ROLE_KEY = 'salar_google_redirect_role';
const REDIRECT_META_TTL_MS = 10 * 60 * 1000; // 10 minutes

export interface PendingRedirectPayload {
  role: UserRole;
  createdAt: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface WindowLike {
  open?: unknown;
  location?: {
    protocol?: string;
    hostname?: string;
  };
}

export type GoogleAuthFlowResult<TUser> =
  | { status: 'authenticated'; user: TUser; method: 'popup' }
  | { status: 'redirecting'; method: 'redirect'; reason: 'popup-unsupported' | 'popup-fallback' }
  | { status: 'error'; error: string; fallbackAttempted: boolean };

function extractErrorCodeAndMessage(err: unknown): { code: string; message: string } {
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
  const message = err instanceof Error ? err.message : String(err || '');
  return { code, message };
}

/**
 * Checks whether the current browser environment can safely support Firebase
 * `signInWithPopup()`. Never invokes or mutates `window.open`.
 */
export function isPopupAuthSupported(win?: WindowLike | null): boolean {
  const target = win ?? (typeof window !== 'undefined' ? (window as unknown as WindowLike) : null);
  if (!target) return false;
  if (typeof target.open !== 'function') return false;
  const protocol = target.location?.protocol;
  if (protocol && protocol !== 'http:' && protocol !== 'https:') return false;
  return true;
}

/**
 * Returns true when a popup auth error indicates that `window.open` / popups
 * are unavailable or blocked in this environment and redirect auth should run.
 * User-cancelled popups and domain config errors return false so we don't loop.
 */
export function shouldFallbackToRedirect(err: unknown): boolean {
  const { code, message } = extractErrorCodeAndMessage(err);
  const lowerMsg = message.toLowerCase();
  const lowerCode = code.toLowerCase();

  if (
    lowerCode === 'auth/popup-blocked' ||
    lowerCode === 'auth/operation-not-supported-in-this-environment' ||
    lowerCode === 'auth/web-storage-unsupported'
  ) {
    return true;
  }

  if (
    lowerMsg.includes('window.open is not a function') ||
    lowerMsg.includes('open is not a function') ||
    lowerMsg.includes('auth/popup-blocked') ||
    lowerMsg.includes('auth/operation-not-supported-in-this-environment') ||
    lowerMsg.includes('popup') && lowerMsg.includes('not supported') ||
    lowerMsg.includes('popup') && lowerMsg.includes('blocked')
  ) {
    return true;
  }

  return false;
}

export function mapGoogleAuthErrorMessage(
  err: unknown,
  options?: { host?: string; projectId?: string; context?: 'redirect-fallback' | 'default' }
): string {
  const { code, message } = extractErrorCodeAndMessage(err);
  const lowerMsg = message.toLowerCase();
  const host =
    options?.host || (typeof window !== 'undefined' ? window.location.hostname : 'this domain');
  const projectSuffix = options?.projectId ? ` (project: ${options.projectId})` : '';

  if (code === 'auth/unauthorized-domain' || lowerMsg.includes('auth/unauthorized-domain')) {
    return `Firebase Unauthorized Domain (auth/unauthorized-domain): "${host}" must be added in Firebase Console > Authentication > Settings > Authorized domains${projectSuffix}.`;
  }
  if (lowerMsg.includes('window.open is not a function') || lowerMsg.includes('open is not a function')) {
    if (options?.context === 'redirect-fallback') {
      return `This browser environment disables popup windows (window.open is unavailable) and redirect sign-in could not start automatically. Open the dashboard directly in a standard browser tab or check authorized domains${projectSuffix}.`;
    }
    return 'Popup sign-in is unavailable in this browser environment (window.open is disabled). Switching to Google Redirect Sign-In instead.';
  }
  if (
    code === 'auth/operation-not-supported-in-this-environment' ||
    lowerMsg.includes('auth/operation-not-supported-in-this-environment')
  ) {
    return `This browser environment does not support popup sign-in (auth/operation-not-supported-in-this-environment). Use Redirect Sign-In or open the portal in a full Chrome/Edge/Safari tab${projectSuffix}.`;
  }
  if (code === 'auth/popup-blocked' || lowerMsg.includes('auth/popup-blocked')) {
    return 'Browser popup was blocked (Brave Shields or popup blocker). Allow popups for this site or click "Use Redirect Sign-In" below.';
  }
  if (code === 'auth/popup-closed-by-user' || lowerMsg.includes('auth/popup-closed-by-user')) {
    return 'Google Sign-In popup was closed before completing login. Please try again.';
  }
  if (code === 'auth/cancelled-popup-request' || lowerMsg.includes('auth/cancelled-popup-request')) {
    return 'Another Google Sign-In request was already pending. Please try again.';
  }
  if (code === 'auth/web-storage-unsupported' || lowerMsg.includes('auth/web-storage-unsupported')) {
    return 'Browser storage is blocked or disabled. Enable cookies/site storage for Google Sign-In and Cloud Firestore sync.';
  }
  if (code === 'auth/network-request-failed' || lowerMsg.includes('auth/network-request-failed')) {
    return 'Network request to Google/Firebase failed. Disable strict Brave Shields on this site or check your internet connection.';
  }
  if (code === 'auth/operation-not-allowed' || lowerMsg.includes('auth/operation-not-allowed')) {
    return `This sign-in provider is not enabled in Firebase Console (Authentication > Sign-in method)${projectSuffix}.`;
  }
  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    lowerMsg.includes('auth/invalid-credential') ||
    lowerMsg.includes('auth/wrong-password')
  ) {
    return 'Invalid email or password. Please verify your credentials.';
  }
  if (code === 'auth/email-already-in-use' || lowerMsg.includes('auth/email-already-in-use')) {
    return 'An account with this email already exists. Please log in instead.';
  }
  if (code === 'auth/weak-password' || lowerMsg.includes('auth/weak-password')) {
    return 'Password must be at least 6 characters long.';
  }
  if (code === 'auth/redirect-cancelled-by-user' || lowerMsg.includes('auth/redirect-cancelled-by-user')) {
    return 'Google Redirect Sign-In was cancelled before completing login. Please try again.';
  }
  return message || `Google Sign-In failed${projectSuffix}. Please try again.`;
}

export interface AdminPasswordSyncErrorResult {
  code: string;
  message: string;
  needsEmailProviderSetup: boolean;
  passwordMismatch: boolean;
}

export function mapAdminPasswordCloudSyncError(
  err: unknown,
  options?: { email?: string; projectId?: string; host?: string }
): AdminPasswordSyncErrorResult {
  const { code, message } = extractErrorCodeAndMessage(err);
  const lowerMsg = message.toLowerCase();
  const targetEmail = options?.email || 'gurukulclassestech@gmail.com';
  const projectSuffix = options?.projectId ? ` (${options.projectId})` : '';

  if (code === 'auth/operation-not-allowed' || lowerMsg.includes('auth/operation-not-allowed')) {
    return {
      code: 'auth/operation-not-allowed',
      needsEmailProviderSetup: true,
      passwordMismatch: false,
      message: `Admin Console unlocked, but Email/Password sign-in is turned OFF in Firebase Console${projectSuffix}. Enable Authentication > Sign-in method > Email/Password once so password login auto-syncs Cloud Firestore without any popup.`,
    };
  }
  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found' ||
    lowerMsg.includes('auth/invalid-credential') ||
    lowerMsg.includes('auth/wrong-password') ||
    lowerMsg.includes('auth/user-not-found')
  ) {
    return {
      code: code || 'auth/invalid-credential',
      needsEmailProviderSetup: false,
      passwordMismatch: true,
      message: `Admin Console unlocked. To auto-sync Cloud Firestore, enter the Firebase Auth password for ${targetEmail} below (if it does not exist in Firebase Console > Authentication > Users yet, add it with the same password).`,
    };
  }
  if (code === 'auth/too-many-requests' || lowerMsg.includes('auth/too-many-requests')) {
    return {
      code: 'auth/too-many-requests',
      needsEmailProviderSetup: false,
      passwordMismatch: false,
      message: 'Too many password attempts for Cloud Firestore sync. Please wait a minute and try again.',
    };
  }
  return {
    code: code || 'unknown',
    needsEmailProviderSetup: false,
    passwordMismatch: false,
    message: mapGoogleAuthErrorMessage(err, {
      host: options?.host,
      projectId: options?.projectId,
    }),
  };
}

function getDefaultStorages(): { session: StorageLike | null; local: StorageLike | null } {
  if (typeof window === 'undefined') return { session: null, local: null };
  let session: StorageLike | null = null;
  let local: StorageLike | null = null;
  try {
    session = window.sessionStorage;
  } catch {
    session = null;
  }
  try {
    local = window.localStorage;
  } catch {
    local = null;
  }
  return { session, local };
}

export function savePendingRedirectRole(
  role: UserRole,
  options?: { session?: StorageLike | null; local?: StorageLike | null; now?: number }
): void {
  const { session, local } = options ? { session: options.session ?? null, local: options.local ?? null } : getDefaultStorages();
  const payload: PendingRedirectPayload = { role, createdAt: options?.now ?? Date.now() };
  const serialized = JSON.stringify(payload);
  try {
    session?.setItem(REDIRECT_ROLE_KEY, serialized);
  } catch {
    // ignore storage errors
  }
  try {
    local?.setItem(REDIRECT_ROLE_KEY, serialized);
  } catch {
    // ignore storage errors
  }
}

export function readPendingRedirectRole(options?: {
  session?: StorageLike | null;
  local?: StorageLike | null;
  now?: number;
}): UserRole | null {
  const { session, local } = options ? { session: options.session ?? null, local: options.local ?? null } : getDefaultStorages();
  const now = options?.now ?? Date.now();
  const candidates: Array<string | null> = [];
  try {
    candidates.push(session?.getItem(REDIRECT_ROLE_KEY) ?? null);
  } catch {
    candidates.push(null);
  }
  try {
    candidates.push(local?.getItem(REDIRECT_ROLE_KEY) ?? null);
  } catch {
    candidates.push(null);
  }

  for (const raw of candidates) {
    if (!raw) continue;
    if (raw === 'SUPER_ADMIN' || raw === 'STUDENT') {
      return raw;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<PendingRedirectPayload>;
      if (
        (parsed.role === 'SUPER_ADMIN' || parsed.role === 'STUDENT') &&
        typeof parsed.createdAt === 'number' &&
        now - parsed.createdAt <= REDIRECT_META_TTL_MS
      ) {
        return parsed.role;
      }
    } catch {
      // ignore malformed value
    }
  }
  return null;
}

export function clearPendingRedirectRole(options?: {
  session?: StorageLike | null;
  local?: StorageLike | null;
}): void {
  const { session, local } = options ? { session: options.session ?? null, local: options.local ?? null } : getDefaultStorages();
  try {
    session?.removeItem(REDIRECT_ROLE_KEY);
  } catch {
    // ignore
  }
  try {
    local?.removeItem(REDIRECT_ROLE_KEY);
  } catch {
    // ignore
  }
}

export async function executeGoogleAuthWithFallback<TUser>(params: {
  intendedRole: UserRole;
  isPopupSupported: () => boolean;
  savePendingRole: (role: UserRole) => void;
  clearPendingRole: () => void;
  signInPopup: () => Promise<TUser>;
  signInRedirect: () => Promise<void>;
  host?: string;
  projectId?: string;
}): Promise<GoogleAuthFlowResult<TUser>> {
  const {
    intendedRole,
    isPopupSupported,
    savePendingRole,
    clearPendingRole,
    signInPopup,
    signInRedirect,
    host,
    projectId,
  } = params;

  const attemptRedirect = async (
    reason: 'popup-unsupported' | 'popup-fallback'
  ): Promise<GoogleAuthFlowResult<TUser>> => {
    savePendingRole(intendedRole);
    try {
      await signInRedirect();
      return { status: 'redirecting', method: 'redirect', reason };
    } catch (redirectErr) {
      clearPendingRole();
      return {
        status: 'error',
        error: mapGoogleAuthErrorMessage(redirectErr, {
          host,
          projectId,
          context: 'redirect-fallback',
        }),
        fallbackAttempted: true,
      };
    }
  };

  if (!isPopupSupported()) {
    return attemptRedirect('popup-unsupported');
  }

  try {
    const user = await signInPopup();
    clearPendingRole();
    return { status: 'authenticated', user, method: 'popup' };
  } catch (popupErr) {
    if (shouldFallbackToRedirect(popupErr)) {
      return attemptRedirect('popup-fallback');
    }
    return {
      status: 'error',
      error: mapGoogleAuthErrorMessage(popupErr, { host, projectId }),
      fallbackAttempted: false,
    };
  }
}
