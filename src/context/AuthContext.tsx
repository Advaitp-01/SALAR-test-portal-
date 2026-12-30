import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  User,
  createUserWithEmailAndPassword,
  getRedirectResult,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { doc as fsDoc, onSnapshot as fsOnSnapshot } from 'firebase/firestore';
import { doc, getDoc, onSnapshot, setDoc, subscribeCloudAuthNeeded } from '../lib/tenantDb';
import { DEFAULT_ROOT_ORG_ID, setActiveTenantOrgId } from '../lib/tenantDb';
import {
  auth,
  db,
  ensureLocalPersistence,
  firebaseProjectId,
  googleAuthProvider,
  isAuthorizedAdminEmail,
  PRIMARY_ADMIN_EMAIL,
  verifyAdminFirestoreReadAccess,
} from '../lib/firebase';
import {
  clearPendingRedirectRole,
  executeGoogleAuthWithFallback,
  isPopupAuthSupported,
  mapAdminPasswordCloudSyncError,
  mapGoogleAuthErrorMessage,
  readPendingRedirectRole,
  savePendingRedirectRole,
} from '../lib/googleAuthFlow';
import {
  clearLinkedCloudDeviceMeta,
  getDeviceLabel,
  getLinkedCloudDeviceMeta,
  getOrCreateCloudDeviceId,
  isAdminGateLocked,
  saveLinkedCloudDeviceMeta,
  setAdminGateLocked,
  type LinkedCloudDeviceMeta,
} from '../lib/cloudDeviceLink';
import { buildDefaultFrontendConfig } from '../lib/gurukulData';
import { DEFAULT_INSTITUTE_SETTINGS } from '../lib/portalService';
import { salarApi } from '../lib/salarApi';
import { triggerAdminCbtRefresh } from '../lib/cbtAdminSync';
import type { FrontendCustomizationConfig, InstituteSettings, StudentProfile, UserRole } from '../types/portal';
import type { TenantContextResponse } from '../types/salar';

const ROOT_ADMIN_BEARER_KEY = 'salar_root_admin_bearer';

export type CloudSyncState = 'IDLE' | 'CONNECTING' | 'REDIRECTING' | 'SYNCED' | 'ERROR';

interface AuthContextValue {
  firebaseUser: User | null;
  role: UserRole | null;
  adminGateToken: string | null;
  isAdminUnlocked: boolean;
  isCloudDeviceConnected: boolean;
  linkedCloudDevice: LinkedCloudDeviceMeta | null;
  cloudAuthNeeded: boolean;
  cloudLinkError: string;
  cloudSyncVersion: number;
  cloudSyncState: CloudSyncState;
  cloudSyncMessage: string;
  popupAuthSupported: boolean;
  needsEmailVerification: boolean;
  needsEmailProviderSetup: boolean;
  clearCloudLinkError: () => void;
  triggerCloudResync: () => Promise<{ ok: boolean; error?: string }>;
  studentProfile: StudentProfile | null;
  settings: InstituteSettings;
  tenantContext: TenantContextResponse | null;
  isReadOnly: boolean;
  inGracePeriod: boolean;
  graceDaysRemaining: number;
  refreshTenantContext: () => Promise<TenantContextResponse | null>;
  isIsolatedTenant: boolean;
  tenantNotFound: boolean;
  authReady: boolean;
  syncStatus: 'SYNCED' | 'SYNCING' | 'OFFLINE';
  lastSyncedAt: Date;
  signInWithGoogle: (intendedRole: UserRole) => Promise<{ role: UserRole; redirecting?: boolean; error?: string }>;
  signInWithGoogleRedirectFallback: (intendedRole: UserRole) => Promise<{ redirecting?: boolean; error?: string }>;
  signInAdminWithPasswordForCloud: (
    email: string,
    password: string,
    options?: { forceBridgeUnlock?: boolean }
  ) => Promise<{
    ok: boolean;
    serverBridged?: boolean;
    needsVerification?: boolean;
    needsEmailProviderSetup?: boolean;
    passwordMismatch?: boolean;
    error?: string;
  }>;
  sendAdminVerificationEmail: () => Promise<{ ok: boolean; error?: string }>;
  recheckAdminEmailVerification: () => Promise<{ ok: boolean; verified?: boolean; error?: string }>;
  unlockWithLinkedCloudDevice: () => Promise<{ ok: boolean; error?: string }>;
  signInStudentEmail: (email: string, password: string) => Promise<{ error?: string }>;
  registerStudentEmail: (params: {
    name: string;
    email: string;
    password: string;
    mobile: string;
    classLevel: 'Class 11th' | 'Class 12th' | 'Dropper / Repeater';
    targetExam: 'JEE Main' | 'JEE Advanced' | 'MHT-CET' | 'NEET' | 'Boards + CET' | 'JEE Main + Advanced' | 'PCMB Foundation';
    origin?: 'PORTAL_SIGNUP' | 'QUICK_JOIN';
  }) => Promise<{ error?: string }>;
  resetPassword: (email: string) => Promise<{ error?: string }>;
  unlockAdminWithToken: (token: string) => void;
  logout: (options?: { unlinkDevice?: boolean }) => Promise<void>;
  refreshStudentProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function mergeFrontendConfig(
  baseName: string,
  incoming?: Partial<FrontendCustomizationConfig>
): FrontendCustomizationConfig {
  const defaults = buildDefaultFrontendConfig(baseName);
  if (!incoming) return defaults;
  return {
    ...defaults,
    ...incoming,
    highlights: Array.isArray(incoming.highlights) ? incoming.highlights : defaults.highlights,
    subjects: Array.isArray(incoming.subjects) ? incoming.subjects : defaults.subjects,
    approachSteps: Array.isArray(incoming.approachSteps) ? incoming.approachSteps : defaults.approachSteps,
    features: Array.isArray(incoming.features) ? incoming.features : defaults.features,
    campusFacilities: Array.isArray(incoming.campusFacilities) ? incoming.campusFacilities : defaults.campusFacilities,
    performers: Array.isArray(incoming.performers) ? incoming.performers : defaults.performers,
    gpatSchedules: Array.isArray(incoming.gpatSchedules) ? incoming.gpatSchedules : defaults.gpatSchedules,
    testimonial: {
      ...defaults.testimonial,
      ...(incoming.testimonial || {}),
    },
    sectionHeadings: {
      ...defaults.sectionHeadings,
      ...(incoming.sectionHeadings || {}),
    },
    sectionVisibility: {
      ...defaults.sectionVisibility,
      ...(incoming.sectionVisibility || {}),
    },
  };
}

function makeTenantFallbackSettings(ctx: TenantContextResponse | null): InstituteSettings {
  if (!ctx || !ctx.instituteName) {
    return DEFAULT_INSTITUTE_SETTINGS;
  }
  if (ctx.organizationId === DEFAULT_ROOT_ORG_ID) {
    return {
      ...DEFAULT_INSTITUTE_SETTINGS,
      instituteName: ctx.instituteName || DEFAULT_INSTITUTE_SETTINGS.instituteName,
      logoUrl: ctx.logoUrl || DEFAULT_INSTITUTE_SETTINGS.logoUrl,
      address: ctx.address || DEFAULT_INSTITUTE_SETTINGS.address,
      phone: ctx.phone || DEFAULT_INSTITUTE_SETTINGS.phone,
      whatsapp: ctx.phone || DEFAULT_INSTITUTE_SETTINGS.whatsapp,
      email: ctx.email || DEFAULT_INSTITUTE_SETTINGS.email,
      website: ctx.website || DEFAULT_INSTITUTE_SETTINGS.website,
    };
  }
  const defaultFrontend = buildDefaultFrontendConfig(ctx.instituteName);
  return {
    ...DEFAULT_INSTITUTE_SETTINGS,
    instituteName: ctx.instituteName,
    tagline: 'Physics, Chemistry, Mathematics & Biology · Online Computer-Based Testing Portal',
    storageTag: ctx.tenantId || ctx.organizationId || 'tenant-vault',
    logoUrl: ctx.logoUrl || '',
    heroTitle: `${ctx.instituteName} — PCMB Examination & Learning Portal`,
    heroSubtitle:
      'Computer-Based Test (CBT) engine, Physics, Chemistry, Mathematics & Biology question banks, structured courses, and instant rank analytics.',
    address: ctx.address || 'Institute Campus',
    phone: ctx.phone || '',
    whatsapp: ctx.phone || '',
    email: ctx.email || '',
    website: ctx.website || '',
    socialLinks: {
      youtube: '',
      instagram: '',
      telegram: '',
    },
    portalConfig: {
      ...DEFAULT_INSTITUTE_SETTINGS.portalConfig,
      allowGoogleAuth: false,
      upiId: '',
      upiPayeeName: ctx.instituteName,
      storageProvider: `SALAR Isolated Vault (${ctx.tenantId || ctx.organizationId})`,
      frontend: defaultFrontend,
    },
  };
}

function overlayCtxOntoSettings(
  prev: InstituteSettings,
  ctx: TenantContextResponse | null
): InstituteSettings {
  if (!ctx || !ctx.found || !ctx.instituteName) return prev;
  const ctxStamp = ctx.updatedAt || ctx.lastSyncedAt || '';
  const ctxIsNewer = !prev.updatedAt || (ctxStamp ? ctxStamp >= prev.updatedAt : false);
  const nextName = ctxIsNewer ? ctx.instituteName : prev.instituteName || ctx.instituteName;
  return {
    ...prev,
    instituteName: nextName,
    logoUrl: ctxIsNewer && ctx.logoUrl ? ctx.logoUrl : prev.logoUrl || ctx.logoUrl || '',
    email: ctxIsNewer && ctx.email ? ctx.email : prev.email || ctx.email || '',
    phone: ctxIsNewer && ctx.phone ? ctx.phone : prev.phone || ctx.phone || '',
    whatsapp: ctxIsNewer && ctx.phone ? ctx.phone : prev.whatsapp || ctx.phone || '',
    website: ctxIsNewer && ctx.website ? ctx.website : prev.website || ctx.website || '',
    address: ctxIsNewer && ctx.address ? ctx.address : prev.address || ctx.address || '',
  };
}

const NEUTRAL_INITIAL_SETTINGS: InstituteSettings = {
  ...DEFAULT_INSTITUTE_SETTINGS,
  instituteName: 'Examination Portal',
  tagline: 'Online Computer-Based Testing & Academic Portal',
  storageTag: 'tenant-vault',
  logoUrl: '',
  heroTitle: 'Online Examination & Learning Portal',
  heroSubtitle:
    'Computer-Based Test (CBT) engine, chapterwise question banks, structured courses, and instant rank analytics.',
  address: '',
  phone: '',
  whatsapp: '',
  email: '',
  website: '',
  socialLinks: { youtube: '', instagram: '', telegram: '' },
  portalConfig: {
    ...DEFAULT_INSTITUTE_SETTINGS.portalConfig,
    allowGoogleAuth: false,
    upiId: '',
    upiPayeeName: 'Examination Portal',
    storageProvider: 'SALAR Isolated Vault',
  },
};

function isDedicatedSystemRoute(pathname: string): boolean {
  const clean = pathname.replace(/\/+$/, '') || '/';
  return clean === '/owner' || clean === '/owner/dashboard' || clean === '/pay';
}

function isDedicatedPortalOrSystemPath(pathname: string): boolean {
  const clean = pathname.replace(/\/+$/, '') || '/';
  return (
    isDedicatedSystemRoute(clean) ||
    clean === '/test' ||
    clean.startsWith('/p/')
  );
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [routeKey, setRouteKey] = useState<string>(
    () => `${window.location.pathname}${window.location.search}`
  );
  const currentPathClean = (routeKey.split('?')[0] || '/').replace(/\/+$/, '') || '/';
  const isSystemRoute = isDedicatedSystemRoute(currentPathClean);
  const [tenantResolved, setTenantResolved] = useState(false);
  const [tenantContext, setTenantContext] = useState<TenantContextResponse | null>(null);
  const [tenantNotFound, setTenantNotFound] = useState(false);

  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [role, setRole] = useState<UserRole | null>(null);
  const [adminGateToken, setAdminGateToken] = useState<string | null>(null);
  const [studentProfile, setStudentProfile] = useState<StudentProfile | null>(null);
  const [settings, setSettings] = useState<InstituteSettings>(() =>
    isDedicatedPortalOrSystemPath(window.location.pathname)
      ? NEUTRAL_INITIAL_SETTINGS
      : DEFAULT_INSTITUTE_SETTINGS
  );
  const [firebaseAuthChecked, setFirebaseAuthChecked] = useState(false);
  const [adminSessionChecked, setAdminSessionChecked] = useState(false);
  const [isVerifiedCloudAdmin, setIsVerifiedCloudAdmin] = useState(false);
  const [linkedCloudDevice, setLinkedCloudDevice] = useState<LinkedCloudDeviceMeta | null>(() =>
    getLinkedCloudDeviceMeta()
  );
  const [cloudAuthNeeded, setCloudAuthNeeded] = useState(false);
  const [cloudLinkError, setCloudLinkError] = useState('');
  const [cloudSyncVersion, setCloudSyncVersion] = useState(0);
  const [cloudSyncState, setCloudSyncState] = useState<CloudSyncState>('IDLE');
  const [cloudSyncMessage, setCloudSyncMessage] = useState('');
  const [popupAuthSupported] = useState<boolean>(() => isPopupAuthSupported());
  const [needsEmailVerification, setNeedsEmailVerification] = useState(false);
  const [needsEmailProviderSetup, setNeedsEmailProviderSetup] = useState(false);
  const [syncStatus, setSyncStatus] = useState<'SYNCED' | 'SYNCING' | 'OFFLINE'>('SYNCING');
  const [lastSyncedAt, setLastSyncedAt] = useState<Date>(new Date());

  const activeOrgRef = useRef<string | null>(null);
  const adminGateTokenRef = useRef<string | null>(null);
  adminGateTokenRef.current = adminGateToken;
  const tenantContextRef = useRef<TenantContextResponse | null>(null);
  tenantContextRef.current = tenantContext;

  const activeOrgId = tenantContext?.organizationId || DEFAULT_ROOT_ORG_ID;
  const isIsolatedTenant = Boolean(
    tenantContext?.found && tenantContext.organizationId && tenantContext.organizationId !== DEFAULT_ROOT_ORG_ID
  );
  const isCloudDeviceConnected = isIsolatedTenant || isVerifiedCloudAdmin;

  const verifySyncInFlightRef = useRef<Promise<{ ok: boolean; error?: string }> | null>(null);

  const verifyAndSyncCloudFirestore = async (options?: { reason?: string }): Promise<{ ok: boolean; error?: string }> => {
    if (verifySyncInFlightRef.current) {
      return verifySyncInFlightRef.current;
    }
    const run = (async (): Promise<{ ok: boolean; error?: string }> => {
      setSyncStatus('SYNCING');
      setCloudSyncState('CONNECTING');
      setCloudSyncMessage(options?.reason || 'Verifying Cloud Firestore connection & syncing records...');
      const res = await verifyAdminFirestoreReadAccess();
      const now = new Date();
      setLastSyncedAt(now);
      if (!res.ok) {
        const errMsg = res.error || 'Could not reach Cloud Firestore. Check your connection and try again.';
        setSyncStatus('OFFLINE');
        setCloudSyncState('ERROR');
        setCloudSyncMessage(errMsg);
        setCloudLinkError(errMsg);
        if (errMsg.toLowerCase().includes('permission denied')) {
          setCloudAuthNeeded(true);
        }
        return { ok: false, error: errMsg };
      }
      setCloudAuthNeeded(false);
      setCloudLinkError('');
      setSyncStatus('SYNCED');
      setCloudSyncState('SYNCED');
      setCloudSyncMessage('Cloud Firestore connected and syncing Students, Exams, Attempts, and Payments.');
      setCloudSyncVersion((v) => v + 1);
      triggerAdminCbtRefresh();
      return { ok: true };
    })();

    verifySyncInFlightRef.current = run;
    try {
      return await run;
    } finally {
      verifySyncInFlightRef.current = null;
    }
  };

  const triggerCloudResync = async (): Promise<{ ok: boolean; error?: string }> => {
    if (isIsolatedTenant) {
      setSyncStatus('SYNCED');
      setCloudSyncState('SYNCED');
      setLastSyncedAt(new Date());
      setCloudSyncVersion((v) => v + 1);
      triggerAdminCbtRefresh();
      return { ok: true };
    }
    return verifyAndSyncCloudFirestore({ reason: 'Refreshing live Cloud Firestore sync...' });
  };

  const authReady = tenantResolved && firebaseAuthChecked && adminSessionChecked;

  // Watch browser history & custom SPA route changes to keep tenant context synchronized
  useEffect(() => {
    const syncRoute = () => {
      setRouteKey(`${window.location.pathname}${window.location.search}`);
    };
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('salar-route-change', syncRoute);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('salar-route-change', syncRoute);
    };
  }, []);

  // Listen for Firestore permission-denied events while passcode-unlocked
  useEffect(() => {
    return subscribeCloudAuthNeeded(() => {
      const u = auth.currentUser;
      const isPrimary = Boolean(u?.emailVerified && isAuthorizedAdminEmail(u.email));
      if (!isIsolatedTenant && !isPrimary) {
        setCloudAuthNeeded(true);
      }
    });
  }, [isIsolatedTenant]);

  // Resolve active Tenant Organization before initializing auth or DB subscriptions
  useEffect(() => {
    let active = true;
    const pathClean = window.location.pathname.replace(/\/+$/, '') || '/';
    if (pathClean === '/owner' || pathClean === '/owner/dashboard' || pathClean === '/pay') {
      setActiveTenantOrgId(DEFAULT_ROOT_ORG_ID);
      setTenantContext(null);
      setTenantNotFound(false);
      setTenantResolved(true);
      return;
    }

    if (activeOrgRef.current === null) {
      setTenantResolved(false);
      setAdminSessionChecked(false);
      setFirebaseAuthChecked(false);
    }

    salarApi
      .getTenantContext()
      .then((ctx) => {
        if (!active) return;
        if (!ctx || !ctx.found) {
          activeOrgRef.current = DEFAULT_ROOT_ORG_ID;
          setActiveTenantOrgId(DEFAULT_ROOT_ORG_ID);
          setTenantContext(null);
          setTenantNotFound(true);
          setTenantResolved(true);
          return;
        }
        if (ctx.redirectToPath && window.location.pathname.replace(/\/+$/, '') !== ctx.redirectToPath) {
          window.history.replaceState({}, '', ctx.redirectToPath);
          window.dispatchEvent(new Event('salar-route-change'));
        }
        const orgId = ctx.organizationId || DEFAULT_ROOT_ORG_ID;
        const orgChanged = activeOrgRef.current !== null && activeOrgRef.current !== orgId;
        activeOrgRef.current = orgId;
        setActiveTenantOrgId(orgId);
        setTenantContext(ctx);
        setTenantNotFound(false);
        setSettings(makeTenantFallbackSettings(ctx));
        if (orgChanged) {
          // Clear any cross-tenant in-memory state ONLY when switching organizations
          setAdminSessionChecked(false);
          setFirebaseAuthChecked(false);
          setAdminGateToken(null);
          setStudentProfile(null);
          setFirebaseUser(null);
          setRole(null);
          setCloudAuthNeeded(false);
          setCloudLinkError('');
        }
        setTenantResolved(true);
      })
      .catch(() => {
        if (!active) return;
        setActiveTenantOrgId(DEFAULT_ROOT_ORG_ID);
        setTenantContext(null);
        setTenantNotFound(pathClean.startsWith('/p/') || pathClean === '/test');
        if (isDedicatedPortalOrSystemPath(pathClean)) {
          setSettings(NEUTRAL_INITIAL_SETTINGS);
        }
        setTenantResolved(true);
      });

    return () => {
      active = false;
    };
  }, [routeKey]);

  const refreshTenantContext = async (): Promise<TenantContextResponse | null> => {
    const pathClean = window.location.pathname.replace(/\/+$/, '') || '/';
    if (pathClean === '/owner' || pathClean === '/owner/dashboard' || pathClean === '/pay') {
      return null;
    }
    try {
      const ctx = await salarApi.getTenantContext();
      if (!ctx || !ctx.found) {
        setTenantContext(null);
        setTenantNotFound(pathClean.startsWith('/p/') || pathClean === '/test');
        return null;
      }
      if (ctx.redirectToPath && window.location.pathname.replace(/\/+$/, '') !== ctx.redirectToPath) {
        window.history.replaceState({}, '', ctx.redirectToPath);
        window.dispatchEvent(new Event('salar-route-change'));
      }
      const prevCtx = tenantContextRef.current;
      const changed =
        !prevCtx ||
        prevCtx.configVersion !== ctx.configVersion ||
        prevCtx.instituteName !== ctx.instituteName ||
        prevCtx.status !== ctx.status ||
        prevCtx.accessMode !== ctx.accessMode ||
        (prevCtx.accessBlocked ?? prevCtx.blocked) !== (ctx.accessBlocked ?? ctx.blocked) ||
        prevCtx.readOnly !== ctx.readOnly ||
        prevCtx.planCode !== ctx.planCode ||
        prevCtx.billingCycle !== ctx.billingCycle ||
        (prevCtx.licenseExpirationDate ?? prevCtx.expirationDate) !== (ctx.licenseExpirationDate ?? ctx.expirationDate) ||
        (prevCtx.updatedAt ?? prevCtx.lastSyncedAt) !== (ctx.updatedAt ?? ctx.lastSyncedAt);
      tenantContextRef.current = ctx;
      setTenantContext(ctx);
      setTenantNotFound(false);
      if (changed) {
        setSettings((prev) => overlayCtxOntoSettings(prev, ctx));
        setLastSyncedAt(new Date());
        window.dispatchEvent(new CustomEvent('salar:tenant-context-updated', { detail: ctx }));
      }
      return ctx;
    } catch {
      return null;
    }
  };

  // Live Owner -> Client Portal synchronization (10s polling when visible + focus/visibility/manual sync + Firestore push)
  useEffect(() => {
    const pathClean = window.location.pathname.replace(/\/+$/, '') || '/';
    if (pathClean === '/owner' || pathClean === '/owner/dashboard' || pathClean === '/pay') return;

    const triggerSync = (force = false) => {
      if (!force && document.visibilityState === 'hidden') return;
      void refreshTenantContext();
    };

    const onFocus = () => triggerSync(true);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') triggerSync(true);
    };
    const onManualSync = () => triggerSync(true);

    const intervalId = window.setInterval(() => triggerSync(false), 10000);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('salar:portal-sync', onManualSync);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('salar:portal-sync', onManualSync);
    };
  }, [routeKey]);

  // Real-time Firestore listener on sanitized portalPublicStates/{activeOrgId} (non-blocking alongside API polling)
  useEffect(() => {
    if (!tenantResolved || !activeOrgId) return;
    const pathClean = window.location.pathname.replace(/\/+$/, '') || '/';
    if (pathClean === '/owner' || pathClean === '/owner/dashboard' || pathClean === '/pay') return;

    let unsub: (() => void) | null = null;
    try {
      unsub = fsOnSnapshot(
        fsDoc(db, 'portalPublicStates', activeOrgId),
        (snap) => {
          if (!snap.exists()) return;
          const data = snap.data() as { configVersion?: number; instituteName?: string; updatedAt?: string };
          const curVer = tenantContextRef.current?.configVersion ?? 0;
          if (
            (typeof data.configVersion === 'number' && data.configVersion > curVer) ||
            (data.updatedAt && data.updatedAt !== (tenantContextRef.current?.updatedAt || tenantContextRef.current?.lastSyncedAt))
          ) {
            void refreshTenantContext();
          }
        },
        () => {
          // Non-fatal: 10s backend API polling continues automatically
        }
      );
    } catch {
      // Ignore listener setup failures in offline/test mode
    }
    return () => {
      unsub?.();
    };
  }, [tenantResolved, activeOrgId, routeKey]);

  // Restore Admin session cookie or Bearer token (primary root OR isolated secondary tenant)
  useEffect(() => {
    if (!tenantResolved) return;
    if (isSystemRoute) {
      setAdminSessionChecked(true);
      return;
    }
    let active = true;

    const storedRootBearer = (() => {
      try {
        return window.sessionStorage.getItem(ROOT_ADMIN_BEARER_KEY) || '';
      } catch {
        return '';
      }
    })();

    const checkSession = isIsolatedTenant
      ? salarApi.getTenantAdminSession(activeOrgId).catch(() => ({ authenticated: false as const }))
      : fetch('/api/auth/admin/session', {
          credentials: 'include',
          cache: 'no-store',
          headers: storedRootBearer ? { Authorization: `Bearer ${storedRootBearer}` } : undefined,
        })
          .then((r) => (r.ok ? r.json() : { authenticated: false }))
          .catch(() => ({ authenticated: false }));

    Promise.resolve(checkSession)
      .then((data: { authenticated?: boolean; token?: string }) => {
        if (!active) return;
        if (data?.authenticated) {
          const tok = data.token || storedRootBearer || 'cookie-session';
          if (data.token && data.token !== 'cookie-session') {
            try {
              if (!isIsolatedTenant) {
                window.sessionStorage.setItem(ROOT_ADMIN_BEARER_KEY, data.token);
              } else if (activeOrgId) {
                window.sessionStorage.setItem(`salar_tenant_bearer_${activeOrgId}_admin`, data.token);
              }
            } catch {
              // ignore
            }
          }
          adminGateTokenRef.current = tok;
          setAdminGateToken(tok);
          setRole('SUPER_ADMIN');
          if (!isIsolatedTenant) {
            setAdminGateLocked(false);
          }
          triggerAdminCbtRefresh();
        } else if (!isIsolatedTenant && storedRootBearer) {
          try {
            window.sessionStorage.removeItem(ROOT_ADMIN_BEARER_KEY);
          } catch {
            // ignore
          }
        }
      })
      .finally(() => {
        if (active) setAdminSessionChecked(true);
      });

    return () => {
      active = false;
    };
  }, [tenantResolved, isIsolatedTenant, activeOrgId, isSystemRoute]);

  // Listen to active Institute Settings (root Firestore OR isolated tenant DB)
  useEffect(() => {
    if (!tenantResolved || isSystemRoute) return;
    if (isIsolatedTenant) {
      setSyncStatus('SYNCED');
    }
    const unsub = onSnapshot(
      doc(db, 'settings', 'institute'),
      (snap) => {
        const latestCtx = tenantContextRef.current;
        if (snap.exists()) {
          const data = snap.data() as Partial<InstituteSettings>;
          const base = makeTenantFallbackSettings(latestCtx);
          const normalizedName = isIsolatedTenant
            ? data.instituteName || base.instituteName
            : !data.instituteName || data.instituteName === 'GYANSAI Maths IIT Center'
            ? base.instituteName
            : data.instituteName;
          const nextSettings: InstituteSettings = {
            ...base,
            ...data,
            instituteName: normalizedName,
            socialLinks: {
              ...base.socialLinks,
              ...(data.socialLinks || {}),
            },
            portalConfig: {
              ...base.portalConfig,
              ...(data.portalConfig || {}),
              allowGoogleAuth: isIsolatedTenant ? false : (data.portalConfig?.allowGoogleAuth ?? true),
              frontend: mergeFrontendConfig(normalizedName, data.portalConfig?.frontend),
            },
          };
          setSettings(overlayCtxOntoSettings(nextSettings, latestCtx));
        } else if (latestCtx) {
          setSettings(makeTenantFallbackSettings(latestCtx));
        }
        setLastSyncedAt(new Date());
        setSyncStatus('SYNCED');
      },
      () => {
        // Fallback cleanly to latest resolved tenant context if listener temporarily blocked
        if (tenantContextRef.current) {
          setSettings((prev) => overlayCtxOntoSettings(prev, tenantContextRef.current));
        }
      }
    );
    return () => unsub();
  }, [tenantResolved, isIsolatedTenant, activeOrgId, isSystemRoute]);

  const syncStudentDoc = async (user: User, extra?: Partial<StudentProfile>) => {
    const studentRef = doc(db, 'students', user.uid);
    const snap = await getDoc(studentRef);
    const now = new Date().toISOString();
    if (snap.exists()) {
      const existing = { id: snap.id, ...(snap.data() as Omit<StudentProfile, 'id'>) };
      setStudentProfile(existing);
      return existing;
    }

    const rollNum = `GC-${Math.floor(10000 + Math.random() * 89999)}`;
    const uname = (user.email || user.displayName || 'student').split('@')[0].replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
    const newProfile: Omit<StudentProfile, 'id'> = {
      uid: user.uid,
      name: extra?.name || user.displayName || 'PCMB Student',
      email: user.email || '',
      mobile: extra?.mobile || '',
      whatsapp: extra?.whatsapp || extra?.mobile || '',
      classLevel: extra?.classLevel || 'Class 12th',
      targetExam: extra?.targetExam || 'JEE Main',
      rollNumber: rollNum,
      username: uname,
      enrollmentId: `ENR-${new Date().getFullYear()}-${rollNum.slice(3)}`,
      batchId: '',
      batchName: 'Unassigned',
      origin: extra?.origin || 'PORTAL_SIGNUP',
      status: extra?.origin === 'QUICK_JOIN' ? 'QUICK_JOIN' : 'ACTIVE',
      photoUrl: user.photoURL || '',
      attemptsCount: 0,
      avgPercentage: 0,
      createdAt: now,
      updatedAt: now,
    };

    try {
      await setDoc(studentRef, newProfile);
    } catch {
      // Fallback safely if offline or rules reject duplicate write
    }
    const full = { id: user.uid, ...newProfile };
    setStudentProfile(full);
    return full;
  };

  // Student auth state (Firebase Auth for root portal, isolated cookie session for secondary tenants)
  useEffect(() => {
    if (!tenantResolved) return;
    if (isSystemRoute) {
      setFirebaseAuthChecked(true);
      return;
    }

    if (isIsolatedTenant) {
      let active = true;
      salarApi
        .getTenantStudentSession(activeOrgId)
        .then((res) => {
          if (!active) return;
          if (res.authenticated && res.student) {
            const stu = res.student as unknown as StudentProfile;
            setFirebaseUser({
              uid: stu.uid,
              email: stu.email,
              displayName: stu.name,
              photoURL: stu.photoUrl || '',
            } as unknown as User);
            setStudentProfile(stu);
            if (!adminGateToken) {
              setRole('STUDENT');
            }
          } else {
            setFirebaseUser(null);
            setStudentProfile(null);
            if (!adminGateToken) setRole(null);
          }
        })
        .catch(() => {
          if (active) {
            setFirebaseUser(null);
            setStudentProfile(null);
          }
        })
        .finally(() => {
          if (active) setFirebaseAuthChecked(true);
        });
      return () => {
        active = false;
      };
    }

    const syncFirebaseAdminToServer = async (user: User, forceUnlock = false) => {
      try {
        const idToken = await user.getIdToken();
        if (!idToken) return;
        const meta = saveLinkedCloudDeviceMeta(user.email || PRIMARY_ADMIN_EMAIL);
        setLinkedCloudDevice(meta);

        if (isAdminGateLocked() && !forceUnlock && !adminGateTokenRef.current) {
          return;
        }

        const existingBearer = window.sessionStorage.getItem(ROOT_ADMIN_BEARER_KEY) || '';
        const resp = await fetch('/api/auth/admin/firebase-bridge', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({
            idToken,
            deviceId: meta.deviceId,
            deviceLabel: meta.label,
          }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { ok?: boolean; token?: string };
          if (data?.token) {
            try {
              window.sessionStorage.setItem(ROOT_ADMIN_BEARER_KEY, data.token);
            } catch {
              // ignore
            }
            if (!existingBearer || forceUnlock) {
              adminGateTokenRef.current = data.token;
              setAdminGateToken(data.token);
            }
            triggerAdminCbtRefresh();
          }
        }
      } catch {
        // non-blocking bridge attempt
      }
    };

    let active = true;
    let unsub: (() => void) | null = null;

    const initFirebaseAuth = async () => {
      const pendingRedirectRole = readPendingRedirectRole();

      if (pendingRedirectRole) {
        setCloudSyncState('CONNECTING');
        setCloudSyncMessage('Completing Google Sign-In redirect...');
        await ensureLocalPersistence();
        try {
          const cred = await getRedirectResult(auth);
          clearPendingRedirectRole();
          if (active && cred?.user) {
            const user = cred.user;
            setFirebaseUser(user);
            const isPrimary = user.emailVerified && isAuthorizedAdminEmail(user.email);
            let isAdminDoc = false;
            if (!isPrimary) {
              try {
                const adminSnap = await getDoc(doc(db, 'admins', user.uid));
                isAdminDoc = adminSnap.exists();
              } catch {
                isAdminDoc = false;
              }
            }
            if (pendingRedirectRole === 'SUPER_ADMIN' && !isPrimary && !isAdminDoc) {
              await signOut(auth);
              const errMsg = `Account ${user.email} does not hold Super Admin authorization. Sign in with ${PRIMARY_ADMIN_EMAIL}.`;
              setCloudLinkError(errMsg);
              setCloudSyncState('ERROR');
              setCloudSyncMessage(errMsg);
            } else if (isPrimary || isAdminDoc) {
              setAdminGateLocked(false);
              setIsVerifiedCloudAdmin(true);
              setRole('SUPER_ADMIN');
              setCloudAuthNeeded(false);
              setCloudLinkError('');
              const meta = saveLinkedCloudDeviceMeta(user.email || PRIMARY_ADMIN_EMAIL);
              setLinkedCloudDevice(meta);
              if (isPrimary) {
                void syncFirebaseAdminToServer(user, true);
              }
              void verifyAndSyncCloudFirestore({
                reason: 'Google authorized via redirect. Syncing Students, Exams, Attempts, and Payments...',
              });
            } else {
              // Student returning from Google Redirect Sign-In
              setIsVerifiedCloudAdmin(false);
              setRole('STUDENT');
              setCloudSyncState('IDLE');
              setCloudSyncMessage('');
              await syncStudentDoc(user);
            }
          } else if (active) {
            setCloudSyncState('IDLE');
            setCloudSyncMessage('');
          }
        } catch (err) {
          clearPendingRedirectRole();
          if (active) {
            const mapped = mapFirebaseAuthError(err);
            setCloudLinkError(mapped);
            setCloudSyncState('ERROR');
            setCloudSyncMessage(mapped);
          }
        }
      }

      if (!active) return;

      if (typeof auth.authStateReady === 'function') {
        try {
          await auth.authStateReady();
        } catch {
          // ignore
        }
      }

      if (!active) return;

      unsub = onAuthStateChanged(auth, async (user) => {
        if (!active) return;
        setFirebaseUser(user);
        if (!user) {
          setIsVerifiedCloudAdmin(false);
          setStudentProfile(null);
          if (!adminGateTokenRef.current) {
            setRole(null);
          }
          setFirebaseAuthChecked(true);
          return;
        }

        try {
          const isPrimary = user.emailVerified && isAuthorizedAdminEmail(user.email);
          let isAdminDoc = false;
          if (!isPrimary) {
            try {
              const adminSnap = await getDoc(doc(db, 'admins', user.uid));
              isAdminDoc = adminSnap.exists();
            } catch {
              isAdminDoc = false;
            }
          }

          if (isPrimary || isAdminDoc) {
            setNeedsEmailVerification(false);
            setNeedsEmailProviderSetup(false);
            setIsVerifiedCloudAdmin(true);
            setCloudAuthNeeded(false);
            setCloudLinkError('');
            const meta = saveLinkedCloudDeviceMeta(user.email || PRIMARY_ADMIN_EMAIL);
            setLinkedCloudDevice(meta);

            const gateOpen = Boolean(adminGateTokenRef.current) || !isAdminGateLocked();
            if (gateOpen) {
              setAdminGateLocked(false);
              setRole('SUPER_ADMIN');
              if (isPrimary) {
                void syncFirebaseAdminToServer(user, !adminGateTokenRef.current);
              }
              void verifyAndSyncCloudFirestore({
                reason: 'Syncing Students, Exams, Attempts, and Payments from Cloud Firestore...',
              });
            }
          } else if (isAuthorizedAdminEmail(user.email) && !user.emailVerified) {
            setIsVerifiedCloudAdmin(false);
            setNeedsEmailVerification(true);
            setCloudAuthNeeded(true);
            const msg = `Admin email ${user.email} is signed in, but Firebase requires email verification once before Cloud Firestore unlocks. Click "Send Verification Email" below, verify in your inbox, then click "I Verified — Sync Now".`;
            setCloudLinkError(msg);
            setCloudSyncState('ERROR');
            setCloudSyncMessage(msg);
          } else {
            setNeedsEmailVerification(false);
            setIsVerifiedCloudAdmin(false);
            if (!adminGateTokenRef.current) {
              setRole('STUDENT');
              await syncStudentDoc(user);
            }
          }
        } catch (err) {
          console.error('Auth state sync error:', err);
        } finally {
          if (active) setFirebaseAuthChecked(true);
        }
      });
    };

    void initFirebaseAuth();
    return () => {
      active = false;
      unsub?.();
    };
  }, [tenantResolved, isIsolatedTenant, activeOrgId, isSystemRoute]);

  const mapFirebaseAuthError = (err: unknown): string => {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
    return mapGoogleAuthErrorMessage(err, { host, projectId: firebaseProjectId });
  };

  const linkServerBridgeForUser = async (user: User, forceUnlock = true): Promise<boolean> => {
    const meta = saveLinkedCloudDeviceMeta(user.email || PRIMARY_ADMIN_EMAIL);
    setLinkedCloudDevice(meta);
    try {
      const idToken = await user.getIdToken(true);
      const resp = await fetch('/api/auth/admin/firebase-bridge', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({
          idToken,
          deviceId: meta.deviceId,
          deviceLabel: meta.label,
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { token?: string };
        if (data?.token) {
          try {
            window.sessionStorage.setItem(ROOT_ADMIN_BEARER_KEY, data.token);
          } catch {
            // ignore
          }
          if (forceUnlock || !adminGateTokenRef.current) {
            adminGateTokenRef.current = data.token;
            setAdminGateToken(data.token);
          }
          triggerAdminCbtRefresh();
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  };

  const signInWithGoogle = async (
    intendedRole: UserRole
  ): Promise<{ role: UserRole; redirecting?: boolean; error?: string }> => {
    if (isIsolatedTenant) {
      return {
        role: 'STUDENT',
        error: 'Google Sign-In is disabled on isolated client portals. Please use your portal email & password.',
      };
    }
    setCloudLinkError('');
    setCloudSyncState('CONNECTING');
    setCloudSyncMessage('Opening Google authorization...');

    const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
    try {
      await ensureLocalPersistence();
    } catch {
      // continue; executeGoogleAuthWithFallback handles storage errors if raised by SDK
    }

    const flowResult = await executeGoogleAuthWithFallback<User>({
      intendedRole,
      isPopupSupported: () => isPopupAuthSupported(),
      savePendingRole: (r) => savePendingRedirectRole(r),
      clearPendingRole: () => clearPendingRedirectRole(),
      signInPopup: async () => {
        const cred = await signInWithPopup(auth, googleAuthProvider);
        return cred.user;
      },
      signInRedirect: async () => {
        setCloudSyncState('REDIRECTING');
        setCloudSyncMessage(
          `Popup sign-in is unavailable in this browser. Redirecting to Google Sign-In for ${firebaseProjectId}...`
        );
        await signInWithRedirect(auth, googleAuthProvider);
      },
      host,
      projectId: firebaseProjectId,
    });

    if (flowResult.status === 'redirecting') {
      setCloudSyncState('REDIRECTING');
      setCloudSyncMessage(
        flowResult.reason === 'popup-unsupported'
          ? 'Popup windows are unavailable in this browser environment. Redirecting to Google Sign-In...'
          : 'Popup was blocked or unsupported. Redirecting to Google Sign-In...'
      );
      return { role: intendedRole, redirecting: true };
    }

    if (flowResult.status === 'error') {
      setCloudSyncState('ERROR');
      setCloudSyncMessage(flowResult.error);
      if (intendedRole === 'SUPER_ADMIN') {
        setCloudLinkError(flowResult.error);
      }
      return { role: 'STUDENT', error: flowResult.error };
    }

    try {
      const user = flowResult.user;
      setFirebaseUser(user);
      const isPrimary = user.emailVerified && isAuthorizedAdminEmail(user.email);
      let isAdminDoc = false;
      if (!isPrimary) {
        try {
          const adminSnap = await getDoc(doc(db, 'admins', user.uid));
          isAdminDoc = adminSnap.exists();
        } catch {
          isAdminDoc = false;
        }
      }

      if (intendedRole === 'SUPER_ADMIN') {
        if (!isPrimary && !isAdminDoc) {
          await signOut(auth);
          const errMsg = `Account ${user.email} does not hold Super Admin authorization. Please sign in with ${PRIMARY_ADMIN_EMAIL}.`;
          setCloudLinkError(errMsg);
          setCloudSyncState('ERROR');
          setCloudSyncMessage(errMsg);
          return {
            role: 'STUDENT',
            error: errMsg,
          };
        }
        setAdminGateLocked(false);
        setIsVerifiedCloudAdmin(true);
        setRole('SUPER_ADMIN');
        setCloudAuthNeeded(false);
        setCloudLinkError('');
        if (isPrimary) {
          await linkServerBridgeForUser(user, true);
        }
        await verifyAndSyncCloudFirestore({
          reason: 'Google authorized. Initializing Cloud Firestore & syncing records...',
        });
        return { role: 'SUPER_ADMIN' };
      }

      if (isPrimary || isAdminDoc) {
        setAdminGateLocked(false);
        setIsVerifiedCloudAdmin(true);
        setRole('SUPER_ADMIN');
        setCloudAuthNeeded(false);
        setCloudLinkError('');
        if (isPrimary) {
          await linkServerBridgeForUser(user, true);
        }
        await verifyAndSyncCloudFirestore({
          reason: 'Google authorized. Initializing Cloud Firestore & syncing records...',
        });
        return { role: 'SUPER_ADMIN' };
      }

      setIsVerifiedCloudAdmin(false);
      setRole('STUDENT');
      setCloudSyncState('IDLE');
      setCloudSyncMessage('');
      await syncStudentDoc(user);
      return { role: 'STUDENT' };
    } catch (err: unknown) {
      const mapped = mapFirebaseAuthError(err);
      setCloudSyncState('ERROR');
      setCloudSyncMessage(mapped);
      if (intendedRole === 'SUPER_ADMIN') {
        setCloudLinkError(mapped);
      }
      return { role: 'STUDENT', error: mapped };
    }
  };

  const signInWithGoogleRedirectFallback = async (
    intendedRole: UserRole
  ): Promise<{ redirecting?: boolean; error?: string }> => {
    if (isIsolatedTenant) {
      return { error: 'Google Sign-In is disabled on isolated client portals.' };
    }
    setCloudLinkError('');
    setCloudSyncState('REDIRECTING');
    setCloudSyncMessage(`Redirecting to Google Sign-In for ${firebaseProjectId}...`);
    savePendingRedirectRole(intendedRole);
    try {
      await ensureLocalPersistence();
      await signInWithRedirect(auth, googleAuthProvider);
      return { redirecting: true };
    } catch (err: unknown) {
      clearPendingRedirectRole();
      const mapped = mapGoogleAuthErrorMessage(err, {
        host: typeof window !== 'undefined' ? window.location.hostname : 'this domain',
        projectId: firebaseProjectId,
        context: 'redirect-fallback',
      });
      setCloudLinkError(mapped);
      setCloudSyncState('ERROR');
      setCloudSyncMessage(mapped);
      return { error: mapped };
    }
  };

  const unlockWithLinkedCloudDevice = async (): Promise<{ ok: boolean; error?: string }> => {
    if (isIsolatedTenant) return { ok: false, error: 'Not supported on isolated tenant.' };
    const u = auth.currentUser;
    if (!u || !u.emailVerified || !isAuthorizedAdminEmail(u.email)) {
      return { ok: false, error: 'Linked cloud account session expired. Click Sign in with Authorized Google Account once.' };
    }
    try {
      setAdminGateLocked(false);
      setIsVerifiedCloudAdmin(true);
      setCloudAuthNeeded(false);
      setCloudLinkError('');
      setRole('SUPER_ADMIN');
      await linkServerBridgeForUser(u, true);
      await verifyAndSyncCloudFirestore({
        reason: 'Reconnected linked device. Syncing Cloud Firestore records...',
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: mapFirebaseAuthError(err) };
    }
  };

  const signInAdminWithPasswordForCloud = async (
    email: string,
    password: string,
    options?: { forceBridgeUnlock?: boolean }
  ): Promise<{
    ok: boolean;
    serverBridged?: boolean;
    needsVerification?: boolean;
    needsEmailProviderSetup?: boolean;
    passwordMismatch?: boolean;
    error?: string;
  }> => {
    if (isIsolatedTenant) return { ok: true, serverBridged: true };
    const cleanEmail = email.trim().toLowerCase();
    const cleanPassword = password;
    if (!cleanEmail || !cleanPassword) {
      return { ok: false, error: 'Enter both admin email and password to sync Cloud Firestore.' };
    }

    setCloudLinkError('');
    setNeedsEmailVerification(false);
    setNeedsEmailProviderSetup(false);
    setCloudSyncState('CONNECTING');
    setCloudSyncMessage('Authorizing & syncing all Cloud Firestore records...');

    // If this browser already holds a verified session for the same authorized admin email,
    // reuse it directly so password unlock never fails with auth/operation-not-allowed.
    const existingUser = auth.currentUser;
    if (
      existingUser &&
      existingUser.emailVerified &&
      isAuthorizedAdminEmail(existingUser.email) &&
      existingUser.email?.trim().toLowerCase() === cleanEmail &&
      !options?.forceBridgeUnlock
    ) {
      setAdminGateLocked(false);
      setIsVerifiedCloudAdmin(true);
      setRole('SUPER_ADMIN');
      setCloudAuthNeeded(false);
      setCloudLinkError('');
      setNeedsEmailVerification(false);
      setNeedsEmailProviderSetup(false);
      const bridged = await linkServerBridgeForUser(existingUser, false);
      const syncRes = await verifyAndSyncCloudFirestore({
        reason: 'Admin unlocked. Syncing Students, Exams, Attempts, and Payments...',
      });
      return { ok: syncRes.ok, serverBridged: bridged, error: syncRes.error };
    }

    try {
      await ensureLocalPersistence();
      const cred = await signInWithEmailAndPassword(auth, cleanEmail, cleanPassword);
      const user = cred.user;
      setFirebaseUser(user);

      const isAdminEmail = isAuthorizedAdminEmail(user.email);
      let isAdminDoc = false;
      if (!isAdminEmail && user.emailVerified) {
        try {
          const adminSnap = await getDoc(doc(db, 'admins', user.uid));
          isAdminDoc = adminSnap.exists();
        } catch {
          isAdminDoc = false;
        }
      }

      if (!isAdminEmail && !isAdminDoc) {
        await signOut(auth);
        const errMsg = `Account ${user.email || cleanEmail} is not authorized as Super Admin for Cloud Firestore. Use ${PRIMARY_ADMIN_EMAIL}.`;
        setCloudLinkError(errMsg);
        setCloudSyncState('ERROR');
        setCloudSyncMessage(errMsg);
        return { ok: false, error: errMsg };
      }

      if (isAdminEmail && !user.emailVerified) {
        setNeedsEmailVerification(true);
        setCloudAuthNeeded(true);
        setIsVerifiedCloudAdmin(false);
        const msg = `Admin account ${user.email} signed in, but Firebase requires email verification once before Cloud Firestore syncs. Click "Send Verification Email" below, open the link in your inbox, then click "I Verified — Sync Now".`;
        setCloudLinkError(msg);
        setCloudSyncState('ERROR');
        setCloudSyncMessage(msg);
        return { ok: false, needsVerification: true, error: msg };
      }

      const bridged = await linkServerBridgeForUser(user, Boolean(options?.forceBridgeUnlock));
      if (options?.forceBridgeUnlock && !bridged) {
        const msg = 'Firebase account verified, but the server admin session could not be bridged. Check your server passcode or try again.';
        setCloudLinkError(msg);
        setCloudSyncState('ERROR');
        setCloudSyncMessage(msg);
        return { ok: false, serverBridged: false, error: msg };
      }

      setAdminGateLocked(false);
      setIsVerifiedCloudAdmin(true);
      setRole('SUPER_ADMIN');
      setCloudAuthNeeded(false);
      setCloudLinkError('');
      setNeedsEmailVerification(false);
      setNeedsEmailProviderSetup(false);
      const meta = saveLinkedCloudDeviceMeta(user.email || PRIMARY_ADMIN_EMAIL);
      setLinkedCloudDevice(meta);
      const syncRes = await verifyAndSyncCloudFirestore({
        reason: 'Admin password verified. Syncing Students, Exams, Attempts, and Payments...',
      });
      return { ok: syncRes.ok, serverBridged: bridged, error: syncRes.error };
    } catch (err: unknown) {
      const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      const mapped = mapAdminPasswordCloudSyncError(err, {
        email: cleanEmail,
        projectId: firebaseProjectId,
        host,
      });
      setNeedsEmailProviderSetup(mapped.needsEmailProviderSetup);
      setCloudAuthNeeded(true);
      setCloudLinkError(mapped.message);
      setCloudSyncState('ERROR');
      setCloudSyncMessage(mapped.message);
      return {
        ok: false,
        needsEmailProviderSetup: mapped.needsEmailProviderSetup,
        passwordMismatch: mapped.passwordMismatch,
        error: mapped.message,
      };
    }
  };

  const sendAdminVerificationEmail = async (): Promise<{ ok: boolean; error?: string }> => {
    const cur = auth.currentUser;
    if (!cur) {
      return { ok: false, error: 'Sign in with your admin email & password first.' };
    }
    try {
      await sendEmailVerification(cur);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: mapFirebaseAuthError(err) };
    }
  };

  const recheckAdminEmailVerification = async (): Promise<{
    ok: boolean;
    verified?: boolean;
    error?: string;
  }> => {
    const cur = auth.currentUser;
    if (!cur) {
      return { ok: false, error: 'No signed-in admin account found. Enter your admin password first.' };
    }
    try {
      await cur.reload();
      await cur.getIdToken(true);
      if (!cur.emailVerified) {
        return {
          ok: false,
          verified: false,
          error: `Email (${cur.email}) is not verified yet. Open the verification email in your inbox and click the link first.`,
        };
      }
      if (!isAuthorizedAdminEmail(cur.email)) {
        return {
          ok: false,
          verified: true,
          error: `Account ${cur.email} is not authorized as Super Admin.`,
        };
      }
      setNeedsEmailVerification(false);
      setNeedsEmailProviderSetup(false);
      setAdminGateLocked(false);
      setIsVerifiedCloudAdmin(true);
      setCloudAuthNeeded(false);
      setCloudLinkError('');
      setRole('SUPER_ADMIN');
      await linkServerBridgeForUser(cur, false);
      await verifyAndSyncCloudFirestore({
        reason: 'Email verified! Syncing Students, Exams, Attempts, and Payments...',
      });
      return { ok: true, verified: true };
    } catch (err) {
      return { ok: false, error: mapFirebaseAuthError(err) };
    }
  };

  const signInStudentEmail = async (email: string, password: string) => {
    if (isIsolatedTenant) {
      try {
        const res = await salarApi.loginTenantStudent(activeOrgId, { email: email.trim(), password });
        const stu = res.student as unknown as StudentProfile;
        setFirebaseUser({
          uid: stu.uid,
          email: stu.email,
          displayName: stu.name,
          photoURL: stu.photoUrl || '',
        } as unknown as User);
        setStudentProfile(stu);
        setRole('STUDENT');
        return {};
      } catch (err) {
        return { error: err instanceof Error ? err.message : 'Login failed.' };
      }
    }

    try {
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      const user = cred.user;
      if (user.emailVerified && isAuthorizedAdminEmail(user.email)) {
        setRole('SUPER_ADMIN');
      } else {
        setRole('STUDENT');
        await syncStudentDoc(user);
      }
      return {};
    } catch (err) {
      return { error: mapFirebaseAuthError(err) };
    }
  };

  const registerStudentEmail = async (params: {
    name: string;
    email: string;
    password: string;
    mobile: string;
    classLevel: 'Class 11th' | 'Class 12th' | 'Dropper / Repeater';
    targetExam: 'JEE Main' | 'JEE Advanced' | 'MHT-CET' | 'NEET' | 'Boards + CET' | 'JEE Main + Advanced' | 'PCMB Foundation';
    origin?: 'PORTAL_SIGNUP' | 'QUICK_JOIN';
  }) => {
    if (isIsolatedTenant) {
      try {
        const res = await salarApi.registerTenantStudent(activeOrgId, {
          name: params.name.trim(),
          email: params.email.trim(),
          password: params.password,
          mobile: params.mobile.trim(),
          classLevel: params.classLevel,
          targetExam: params.targetExam,
          origin: params.origin || 'PORTAL_SIGNUP',
        });
        const stu = res.student as unknown as StudentProfile;
        setFirebaseUser({
          uid: stu.uid,
          email: stu.email,
          displayName: stu.name,
          photoURL: stu.photoUrl || '',
        } as unknown as User);
        setStudentProfile(stu);
        setRole('STUDENT');
        return {};
      } catch (err) {
        return { error: err instanceof Error ? err.message : 'Registration failed.' };
      }
    }

    try {
      const cred = await createUserWithEmailAndPassword(auth, params.email.trim(), params.password);
      await updateProfile(cred.user, { displayName: params.name.trim() });
      setRole('STUDENT');
      await syncStudentDoc(cred.user, {
        name: params.name.trim(),
        mobile: params.mobile.trim(),
        whatsapp: params.mobile.trim(),
        classLevel: params.classLevel,
        targetExam: params.targetExam,
        origin: params.origin || 'PORTAL_SIGNUP',
      });
      return {};
    } catch (err) {
      return { error: mapFirebaseAuthError(err) };
    }
  };

  const resetPassword = async (email: string) => {
    if (isIsolatedTenant) {
      return {
        error: `Please contact ${settings.instituteName} (${settings.email || 'institute admin'}) to reset your student portal password.`,
      };
    }
    try {
      await sendPasswordResetEmail(auth, email.trim());
      return {};
    } catch (err) {
      return { error: mapFirebaseAuthError(err) };
    }
  };

  const unlockAdminWithToken = (token: string) => {
    if (!isIsolatedTenant) {
      setAdminGateLocked(false);
      if (token && token !== 'cookie-session') {
        try {
          window.sessionStorage.setItem(ROOT_ADMIN_BEARER_KEY, token);
        } catch {
          // ignore
        }
      }
    }
    adminGateTokenRef.current = token;
    setAdminGateToken(token);
    setRole('SUPER_ADMIN');

    const cur = auth.currentUser;
    if (!isIsolatedTenant && cur?.emailVerified && isAuthorizedAdminEmail(cur.email)) {
      setIsVerifiedCloudAdmin(true);
      setCloudAuthNeeded(false);
      setCloudLinkError('');
      void linkServerBridgeForUser(cur, false);
    }
  };

  const logout = async (options?: { unlinkDevice?: boolean }) => {
    const activeBearer = (() => {
      try {
        return window.sessionStorage.getItem(ROOT_ADMIN_BEARER_KEY) || adminGateTokenRef.current || '';
      } catch {
        return adminGateTokenRef.current || '';
      }
    })();

    adminGateTokenRef.current = null;
    setAdminGateToken(null);
    setStudentProfile(null);
    setRole(null);
    setCloudAuthNeeded(false);
    setCloudLinkError('');
    try {
      window.sessionStorage.removeItem(ROOT_ADMIN_BEARER_KEY);
    } catch {
      // ignore
    }
    if (isIsolatedTenant) {
      setFirebaseUser(null);
      try {
        await salarApi.logoutTenantAdmin(activeOrgId);
      } catch {
        // ignore
      }
      try {
        await salarApi.logoutTenantStudent(activeOrgId);
      } catch {
        // ignore
      }
      return;
    }

    const currentUser = auth.currentUser;
    const isAdminCloudUser = Boolean(
      currentUser &&
        (isVerifiedCloudAdmin || (currentUser.emailVerified && isAuthorizedAdminEmail(currentUser.email)))
    );

    if (options?.unlinkDevice) {
      const devId = getOrCreateCloudDeviceId();
      try {
        await fetch('/api/auth/admin/device-unlink', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...(activeBearer && activeBearer !== 'cookie-session'
              ? { Authorization: `Bearer ${activeBearer}` }
              : {}),
          },
          body: JSON.stringify({ deviceId: devId }),
        });
      } catch {
        // ignore
      }
      clearLinkedCloudDeviceMeta();
      setLinkedCloudDevice(null);
      setAdminGateLocked(false);
      setIsVerifiedCloudAdmin(false);
      try {
        await fetch('/api/auth/admin/logout', {
          method: 'POST',
          credentials: 'include',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
        });
      } catch {
        // ignore
      }
      if (currentUser) {
        await signOut(auth);
      }
      return;
    }

    try {
      await fetch('/api/auth/admin/logout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      });
    } catch {
      // Ignore network error on cookie cleanup
    }

    // Preserve the device's linked Google Cloud session across normal Admin Exit/Lock!
    if (isAdminCloudUser) {
      setAdminGateLocked(true);
      return;
    }

    if (currentUser) {
      await signOut(auth);
    }
  };

  const refreshStudentProfile = async () => {
    if (isIsolatedTenant) {
      if (!firebaseUser) return;
      const snap = await getDoc(doc(db, 'students', firebaseUser.uid));
      if (snap.exists()) {
        setStudentProfile({ id: snap.id, ...(snap.data() as Omit<StudentProfile, 'id'>) });
      }
      return;
    }
    if (!auth.currentUser) return;
    const snap = await getDoc(doc(db, 'students', auth.currentUser.uid));
    if (snap.exists()) {
      setStudentProfile({ id: snap.id, ...(snap.data() as Omit<StudentProfile, 'id'>) });
    }
  };

  const isAdminUnlocked = role === 'SUPER_ADMIN' || Boolean(adminGateToken);
  const isReadOnly = Boolean(tenantContext?.readOnly);
  const inGracePeriod = Boolean(tenantContext?.inGracePeriod);
  const graceDaysRemaining = tenantContext?.graceDaysRemaining ?? 0;

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        role,
        adminGateToken,
        isAdminUnlocked,
        isCloudDeviceConnected,
        linkedCloudDevice,
        cloudAuthNeeded,
        cloudLinkError,
        cloudSyncVersion,
        cloudSyncState,
        cloudSyncMessage,
        popupAuthSupported,
        needsEmailVerification,
        needsEmailProviderSetup,
        clearCloudLinkError: () => {
          setCloudLinkError('');
          if (cloudSyncState === 'ERROR') {
            setCloudSyncState('IDLE');
            setCloudSyncMessage('');
          }
        },
        triggerCloudResync,
        studentProfile,
        settings,
        tenantContext,
        isReadOnly,
        inGracePeriod,
        graceDaysRemaining,
        refreshTenantContext,
        isIsolatedTenant,
        tenantNotFound,
        authReady,
        syncStatus,
        lastSyncedAt,
        signInWithGoogle,
        signInWithGoogleRedirectFallback,
        signInAdminWithPasswordForCloud,
        sendAdminVerificationEmail,
        recheckAdminEmailVerification,
        unlockWithLinkedCloudDevice,
        signInStudentEmail,
        registerStudentEmail,
        resetPassword,
        unlockAdminWithToken,
        logout,
        refreshStudentProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
