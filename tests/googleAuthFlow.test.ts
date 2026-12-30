import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearPendingRedirectRole,
  executeGoogleAuthWithFallback,
  isPopupAuthSupported,
  mapAdminPasswordCloudSyncError,
  mapGoogleAuthErrorMessage,
  readPendingRedirectRole,
  savePendingRedirectRole,
  shouldFallbackToRedirect,
  type StorageLike,
} from '../src/lib/googleAuthFlow.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

test('isPopupAuthSupported detects missing or non-function window.open safely', () => {
  assert.equal(isPopupAuthSupported(null), false);
  assert.equal(isPopupAuthSupported({}), false);
  assert.equal(isPopupAuthSupported({ open: undefined, location: { protocol: 'https:' } }), false);
  assert.equal(isPopupAuthSupported({ open: null, location: { protocol: 'https:' } }), false);
  assert.equal(isPopupAuthSupported({ open: 'blocked', location: { protocol: 'https:' } }), false);
  assert.equal(isPopupAuthSupported({ open: () => null, location: { protocol: 'file:' } }), false);
  assert.equal(isPopupAuthSupported({ open: () => null, location: { protocol: 'https:' } }), true);
  assert.equal(isPopupAuthSupported({ open: () => null, location: { protocol: 'http:' } }), true);
});

test('shouldFallbackToRedirect triggers for window.open, popup-blocked, and unsupported environment errors only', () => {
  assert.equal(shouldFallbackToRedirect(new TypeError('window.open is not a function')), true);
  assert.equal(shouldFallbackToRedirect({ code: 'auth/popup-blocked', message: 'Popup blocked' }), true);
  assert.equal(
    shouldFallbackToRedirect({
      code: 'auth/operation-not-supported-in-this-environment',
      message: 'Not supported',
    }),
    true
  );
  assert.equal(
    shouldFallbackToRedirect({ code: 'auth/web-storage-unsupported', message: 'Storage blocked' }),
    true
  );

  // Should NOT redirect loop on user cancel or config errors
  assert.equal(
    shouldFallbackToRedirect({ code: 'auth/popup-closed-by-user', message: 'Closed' }),
    false
  );
  assert.equal(
    shouldFallbackToRedirect({ code: 'auth/unauthorized-domain', message: 'Unauthorized' }),
    false
  );
  assert.equal(
    shouldFallbackToRedirect({ code: 'auth/network-request-failed', message: 'Network failed' }),
    false
  );
});

test('executeGoogleAuthWithFallback skips popup when window.open is unavailable and redirects cleanly', async () => {
  let popupCalls = 0;
  let redirectCalls = 0;
  let savedRole: string | null = null;

  const result = await executeGoogleAuthWithFallback({
    intendedRole: 'SUPER_ADMIN',
    isPopupSupported: () => false,
    savePendingRole: (r) => {
      savedRole = r;
    },
    clearPendingRole: () => {
      savedRole = null;
    },
    signInPopup: async () => {
      popupCalls += 1;
      return { uid: 'admin-1' };
    },
    signInRedirect: async () => {
      redirectCalls += 1;
    },
    host: 'client-test-portal.vercel.app',
    projectId: 'gen-lang-client-0223706214',
  });

  assert.equal(popupCalls, 0);
  assert.equal(redirectCalls, 1);
  assert.equal(savedRole, 'SUPER_ADMIN');
  assert.deepEqual(result, {
    status: 'redirecting',
    method: 'redirect',
    reason: 'popup-unsupported',
  });
});

test('executeGoogleAuthWithFallback catches TypeError window.open is not a function and falls back to redirect', async () => {
  let redirectCalls = 0;
  let savedRole: string | null = null;

  const result = await executeGoogleAuthWithFallback({
    intendedRole: 'SUPER_ADMIN',
    isPopupSupported: () => true,
    savePendingRole: (r) => {
      savedRole = r;
    },
    clearPendingRole: () => {
      savedRole = null;
    },
    signInPopup: async () => {
      throw new TypeError('window.open is not a function');
    },
    signInRedirect: async () => {
      redirectCalls += 1;
    },
    host: 'client-test-portal.vercel.app',
    projectId: 'gen-lang-client-0223706214',
  });

  assert.equal(redirectCalls, 1);
  assert.equal(savedRole, 'SUPER_ADMIN');
  assert.deepEqual(result, {
    status: 'redirecting',
    method: 'redirect',
    reason: 'popup-fallback',
  });
});

test('executeGoogleAuthWithFallback succeeds via popup without invoking redirect', async () => {
  let redirectCalls = 0;
  let cleared = false;

  const result = await executeGoogleAuthWithFallback({
    intendedRole: 'SUPER_ADMIN',
    isPopupSupported: () => true,
    savePendingRole: () => {
      throw new Error('Should not save pending role on popup success');
    },
    clearPendingRole: () => {
      cleared = true;
    },
    signInPopup: async () => ({ uid: 'u1', email: 'gurukulclassestech@gmail.com' }),
    signInRedirect: async () => {
      redirectCalls += 1;
    },
    projectId: 'gen-lang-client-0223706214',
  });

  assert.equal(redirectCalls, 0);
  assert.equal(cleared, true);
  assert.equal(result.status, 'authenticated');
  if (result.status === 'authenticated') {
    assert.equal(result.method, 'popup');
    assert.equal(result.user.email, 'gurukulclassestech@gmail.com');
  }
});

test('executeGoogleAuthWithFallback surfaces domain error without redirecting', async () => {
  let redirectCalls = 0;

  const result = await executeGoogleAuthWithFallback({
    intendedRole: 'SUPER_ADMIN',
    isPopupSupported: () => true,
    savePendingRole: () => {},
    clearPendingRole: () => {},
    signInPopup: async () => {
      const err = new Error('auth/unauthorized-domain') as Error & { code: string };
      err.code = 'auth/unauthorized-domain';
      throw err;
    },
    signInRedirect: async () => {
      redirectCalls += 1;
    },
    host: 'client-test-portal.vercel.app',
    projectId: 'gen-lang-client-0223706214',
  });

  assert.equal(redirectCalls, 0);
  assert.equal(result.status, 'error');
  if (result.status === 'error') {
    assert.equal(result.fallbackAttempted, false);
    assert.match(result.error, /client-test-portal\.vercel\.app/);
    assert.match(result.error, /gen-lang-client-0223706214/);
  }
});

test('executeGoogleAuthWithFallback clears pending role and returns clear error when redirect fallback fails', async () => {
  let cleared = false;

  const result = await executeGoogleAuthWithFallback({
    intendedRole: 'SUPER_ADMIN',
    isPopupSupported: () => false,
    savePendingRole: () => {},
    clearPendingRole: () => {
      cleared = true;
    },
    signInPopup: async () => ({ uid: 'unused' }),
    signInRedirect: async () => {
      throw new TypeError('window.open is not a function');
    },
    host: 'ais-dev.run.app',
    projectId: 'gen-lang-client-0223706214',
  });

  assert.equal(cleared, true);
  assert.equal(result.status, 'error');
  if (result.status === 'error') {
    assert.equal(result.fallbackAttempted, true);
    assert.match(result.error, /redirect sign-in could not start/i);
    assert.match(result.error, /gen-lang-client-0223706214/);
  }
});

test('pending redirect role persists across localStorage fallback and expires after TTL', () => {
  const session = createMemoryStorage();
  const local = createMemoryStorage();
  const t0 = 1_700_000_000_000;

  savePendingRedirectRole('SUPER_ADMIN', { session, local, now: t0 });
  assert.equal(readPendingRedirectRole({ session, local, now: t0 + 1000 }), 'SUPER_ADMIN');

  // Simulate sessionStorage wiped across redirect boundary
  session.removeItem('salar_google_redirect_role');
  assert.equal(readPendingRedirectRole({ session, local, now: t0 + 5000 }), 'SUPER_ADMIN');

  // Expired after 10 minutes
  assert.equal(readPendingRedirectRole({ session, local, now: t0 + 11 * 60 * 1000 }), null);

  clearPendingRedirectRole({ session, local });
  assert.equal(readPendingRedirectRole({ session, local, now: t0 + 1000 }), null);
});

test('mapGoogleAuthErrorMessage produces clear messages for common Firebase auth failures', () => {
  const msg = mapGoogleAuthErrorMessage(
    { code: 'auth/operation-not-supported-in-this-environment', message: 'unsupported' },
    { host: 'example.com', projectId: 'gen-lang-client-0223706214' }
  );
  assert.match(msg, /Redirect Sign-In/i);
  assert.match(msg, /gen-lang-client-0223706214/);
});

test('mapAdminPasswordCloudSyncError guides admin clearly for provider disabled, wrong password, and rate limit', () => {
  const disabled = mapAdminPasswordCloudSyncError(
    { code: 'auth/operation-not-allowed', message: 'disabled' },
    { email: 'gurukulclassestech@gmail.com', projectId: 'gen-lang-client-0223706214' }
  );
  assert.equal(disabled.needsEmailProviderSetup, true);
  assert.equal(disabled.passwordMismatch, false);
  assert.match(disabled.message, /Email\/Password/i);
  assert.match(disabled.message, /gen-lang-client-0223706214/);

  const mismatch = mapAdminPasswordCloudSyncError(
    { code: 'auth/invalid-credential', message: 'bad cred' },
    { email: 'gurukulclassestech@gmail.com', projectId: 'gen-lang-client-0223706214' }
  );
  assert.equal(mismatch.needsEmailProviderSetup, false);
  assert.equal(mismatch.passwordMismatch, true);
  assert.match(mismatch.message, /gurukulclassestech@gmail\.com/);

  const rateLimited = mapAdminPasswordCloudSyncError(
    { code: 'auth/too-many-requests', message: 'too many' },
    { email: 'gurukulclassestech@gmail.com' }
  );
  assert.match(rateLimited.message, /too many/i);
});
