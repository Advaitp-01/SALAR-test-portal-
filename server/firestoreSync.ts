import fs from 'node:fs';
import path from 'node:path';
import { cert, getApp, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { ROOT_DIR } from './runtimePaths.ts';
import type {
  AccessEvaluation,
  Organization,
  OrganizationConfigurationRecord,
  OrganizationConfigurationType,
  SalarDatabaseSchema,
} from './salarTypes.ts';

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

const CHUNK_CHAR_SIZE = 420_000;
const META_COL = 'salar_platform_meta';
const SAAS_CHUNKS_COL = 'salar_platform_chunks';
const TENANT_META_COL = 'salar_tenant_meta';
const TENANT_CHUNKS_COL = 'salar_tenant_chunks';
const UPLOADS_COL = 'salar_uploads';
const ORG_CONFIGS_COL = 'organizationConfigs';
const PORTAL_PUBLIC_STATES_COL = 'portalPublicStates';

let cachedConfig: FirebaseAppletConfig | null = null;
let cachedFirestore: Firestore | null = null;
let firestoreConnected = false;
let firestoreLastSyncedAt: string | null = null;
let firestoreLastError: string | null = null;
let authBackoffUntilMs = 0;
let loggedPermissionWarning = false;
let lastSyncedManifestRev = '';
let lastSyncedStateVersion = 0;

function readAppletConfig(): FirebaseAppletConfig | null {
  if (cachedConfig) return cachedConfig;
  try {
    const cfgPath = path.resolve(ROOT_DIR, 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as FirebaseAppletConfig;
    if (!parsed?.projectId || parsed.projectId === 'remixed-project-id') return null;
    cachedConfig = parsed;
    return parsed;
  } catch {
    return null;
  }
}

function parseServiceAccountFromEnv(): ServiceAccount | null {
  const rawJson =
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON?.trim() ||
    '';
  if (rawJson) {
    const decoded = rawJson.startsWith('{')
      ? rawJson
      : Buffer.from(rawJson, 'base64').toString('utf-8');
    const parsed = JSON.parse(decoded) as {
      project_id?: string;
      projectId?: string;
      client_email?: string;
      clientEmail?: string;
      private_key?: string;
      privateKey?: string;
    };
    const clientEmail = parsed.client_email || parsed.clientEmail || '';
    const privateKey = (parsed.private_key || parsed.privateKey || '').replace(/\\n/g, '\n');
    const projectId = parsed.project_id || parsed.projectId || '';
    if (clientEmail && privateKey) {
      return {
        projectId: projectId || undefined,
        clientEmail,
        privateKey,
      };
    }
  }

  const envEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const envKey = process.env.FIREBASE_PRIVATE_KEY?.trim().replace(/\\n/g, '\n');
  if (envEmail && envKey) {
    return {
      projectId: process.env.FIREBASE_PROJECT_ID?.trim() || undefined,
      clientEmail: envEmail,
      privateKey: envKey,
    };
  }

  return null;
}

export function isFirestoreSyncDisabled(): boolean {
  if (process.env.SALAR_DISABLE_FIRESTORE_SYNC === '1') return true;
  if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT !== undefined) return true;
  if (process.argv.includes('--test')) return true;
  const customDir = process.env.SALAR_DATA_DIR || '';
  if (customDir.includes('salar-platform-test') || customDir.includes('test-')) return true;
  return false;
}

export function getFirestoreAdminDb(): Firestore | null {
  if (isFirestoreSyncDisabled()) return null;
  if (cachedFirestore) return cachedFirestore;
  const cfg = readAppletConfig();
  if (!cfg) return null;

  try {
    const svcAccount = parseServiceAccountFromEnv();
    const projectId = svcAccount?.projectId || cfg.projectId;
    const app =
      getApps().length > 0
        ? getApp()
        : svcAccount
        ? initializeApp({ credential: cert(svcAccount), projectId })
        : initializeApp({ projectId });
    cachedFirestore = cfg.firestoreDatabaseId
      ? getFirestore(app, cfg.firestoreDatabaseId)
      : getFirestore(app);
    return cachedFirestore;
  } catch (err) {
    firestoreConnected = false;
    firestoreLastError = err instanceof Error ? err.message : 'Failed to initialize Firebase Admin SDK';
    return null;
  }
}

export function getFirestoreAdminStatus(): {
  configured: boolean;
  connected: boolean;
  projectId: string;
  databaseId: string;
  lastSyncedAt: string | null;
  lastError: string | null;
} {
  const cfg = readAppletConfig();
  return {
    configured: Boolean(cfg?.projectId) && !isFirestoreSyncDisabled(),
    connected: firestoreConnected,
    projectId: cfg?.projectId || '',
    databaseId: cfg?.firestoreDatabaseId || '(default)',
    lastSyncedAt: firestoreLastSyncedAt,
    lastError: firestoreLastError,
  };
}

function isAuthOrPermissionMessage(msg: string): boolean {
  return (
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('UNAUTHENTICATED') ||
    msg.includes('Could not load the default credentials') ||
    msg.includes('Missing or insufficient permissions') ||
    msg.includes('7 ') ||
    msg.includes('16 ')
  );
}

function recordFirestoreError(err: unknown, context: string): void {
  const msg = err instanceof Error ? err.message : String(err);
  firestoreConnected = false;
  firestoreLastError = msg.slice(0, 320);
  if (isAuthOrPermissionMessage(msg)) {
    authBackoffUntilMs = Date.now() + 120_000;
    if (!loggedPermissionWarning) {
      loggedPermissionWarning = true;
      console.warn(
        `[firestoreSync] ${context} deferred (Firestore IAM permission pending: ${firestoreLastError}). Falling back cleanly until IAM is granted.`
      );
    }
  } else {
    console.error(`[firestoreSync] ${context} error:`, firestoreLastError);
  }
}

function recordFirestoreSuccess(): void {
  firestoreConnected = true;
  firestoreLastSyncedAt = new Date().toISOString();
  firestoreLastError = null;
  authBackoffUntilMs = 0;
  loggedPermissionWarning = false;
}

function chunkString(raw: string): string[] {
  if (!raw) return [''];
  const chunks: string[] = [];
  for (let i = 0; i < raw.length; i += CHUNK_CHAR_SIZE) {
    chunks.push(raw.slice(i, i + CHUNK_CHAR_SIZE));
  }
  return chunks;
}

function sanitizeForFirestore<T>(val: T): T {
  return JSON.parse(
    JSON.stringify(val, (_k, v) => (v === undefined ? null : v))
  ) as T;
}

export const ALL_ORG_CONFIG_TYPES: OrganizationConfigurationType[] = [
  'ORG_PROFILE',
  'TRIAL',
  'SUBSCRIPTION',
  'LICENSE',
  'PORTAL_ALLOCATION',
  'PLAN_PRICING',
  'BILLING_INVOICES',
  'PAYMENT_GATEWAY',
  'ACCESS_USERS',
  'SUPPORT_TICKETS',
  'INFRA_DOMAINS_SECURITY',
  'PORTAL_SETTINGS',
];

export function buildOrganizationConfigRecords(
  db: SalarDatabaseSchema,
  org: Organization,
  types: OrganizationConfigurationType[],
  actor: string,
  evalResult: AccessEvaluation
): OrganizationConfigurationRecord[] {
  const now = new Date().toISOString();
  const version = Math.max(1, Number(org.configVersion || 1));
  const updatedBy = actor || org.lastSyncedBy || 'OWNER';

  const lic =
    (org.licenseId ? db.licenses.find((l) => l.id === org.licenseId) : undefined) ||
    db.licenses.find((l) => l.organizationId === org.id && l.status !== 'RELEASED' && l.status !== 'REVOKED') ||
    db.licenses.find((l) => l.organizationId === org.id) ||
    null;

  const sub = db.subscriptions.find((s) => s.organizationId === org.id) || null;
  const alloc = db.portalAllocations.find((a) => a.id === org.portalAllocationId) || null;
  const domains = db.tenantDomains.filter((d) => d.organizationId === org.id);
  const invoices = db.subscriptionInvoices.filter((i) => i.organizationId === org.id);
  const payments = db.payments
    .filter((p) => p.organizationId === org.id)
    .slice(0, 100);
  const users = db.organizationUsers
    .filter((u) => u.organizationId === org.id)
    .map((u) => ({
      id: u.id,
      organizationId: u.organizationId,
      tenantId: u.tenantId,
      email: u.email,
      name: u.name,
      role: u.role,
      status: u.status,
      createdAt: u.createdAt,
    }));
  const tickets = db.supportTickets.filter((t) => t.organizationId === org.id).slice(0, 100);
  const backups = db.backupJobs
    .filter((b) => b.organizationId === org.id || b.scope === 'FULL_PLATFORM')
    .slice(0, 20)
    .map((b) => ({
      id: b.id,
      scope: b.scope,
      status: b.status,
      createdAt: b.createdAt,
      encrypted: b.encrypted,
    }));

  const uniqueTypes = Array.from(new Set(types));

  return uniqueTypes.map((configurationType) => {
    let configurationData: Record<string, unknown> = {};

    switch (configurationType) {
      case 'ORG_PROFILE':
        configurationData = {
          instituteName: org.instituteName,
          shortCode: org.shortCode,
          contactPerson: org.contactPerson,
          email: org.email,
          mobile: org.mobile,
          address: org.address,
          country: org.country,
          state: org.state,
          city: org.city,
          website: org.website,
          logoUrl: org.logoUrl,
          portalSlug: org.portalSlug,
          portalPath: org.portalPath,
          previousPortalSlugs: org.previousPortalSlugs || [],
          customDomain: org.customDomain,
          subdomain: org.subdomain,
          status: org.status,
          suspendedAt: org.suspendedAt || null,
          suspendReason: org.suspendReason || null,
          archivedAt: org.archivedAt || null,
        };
        break;

      case 'TRIAL':
        configurationData = {
          isTrial: evalResult.isTrial,
          billingCycle: lic?.billingCycle || sub?.billingCycle || org.billingCycle,
          trialStartDate: lic?.activationDate || lic?.issueDate || org.createdAt,
          trialExpirationDate: lic?.expirationDate || sub?.currentPeriodEnd || '',
          trialDaysRemaining: evalResult.trialDaysRemaining,
          clientAccessPolicy: evalResult.accessPolicy,
          graceDays: org.graceDays ?? 7,
          graceDaysRemaining: evalResult.graceDaysRemaining,
          inGracePeriod: evalResult.inGracePeriod,
          accessMode: evalResult.accessMode,
          isExpiredByDate: evalResult.isExpiredByDate,
          notes: lic?.notes || '',
          history: (db.trialHistory || []).filter((h) => h.organizationId === org.id).slice(0, 30),
        };
        break;

      case 'SUBSCRIPTION':
        configurationData = {
          subscription: sub,
          planCode: org.planCode,
          billingCycle: org.billingCycle,
          customPrice: org.customPrice ?? null,
          history: (db.subscriptionHistory || []).filter((h) => h.organizationId === org.id).slice(0, 30),
        };
        break;

      case 'LICENSE':
        configurationData = {
          licenseId: lic?.id || org.licenseId,
          licenseKey: lic?.licenseKey || '',
          status: evalResult.effectiveLicenseStatus,
          planCode: lic?.planCode || org.planCode,
          billingCycle: lic?.billingCycle || org.billingCycle,
          issueDate: lic?.issueDate || org.createdAt,
          activationDate: lic?.activationDate || org.createdAt,
          expirationDate: lic?.expirationDate || '',
          renewalDate: lic?.renewalDate || '',
          studentLimit: lic?.studentLimit ?? org.studentCapacity,
          examLimit: lic?.examLimit ?? org.examCapacity,
          storageLimitMb: lic?.storageLimitMb ?? org.storageLimitMb,
          featurePermissions: lic?.featurePermissions || [],
        };
        break;

      case 'PORTAL_ALLOCATION':
        configurationData = {
          portalAllocationId: org.portalAllocationId,
          allocationCode: alloc?.code || '',
          deploymentType: org.deploymentType,
          databaseId: org.databaseId || 'salar_tenant_001',
          region: alloc?.region || 'asia-east1',
          environment: alloc?.environment || 'production',
          capacityStudents: org.studentCapacity,
          capacityExams: org.examCapacity,
          capacityStorageMb: org.storageLimitMb,
          status: alloc?.status || 'ASSIGNED',
          healthStatus: alloc?.healthStatus || 'HEALTHY',
        };
        break;

      case 'PLAN_PRICING':
        configurationData = {
          activePlanCode: org.planCode,
          customPrice: org.customPrice ?? null,
          defaultGstPercent: db.systemSettings.defaultGstPercent || 18,
          plans: db.licensePlans.filter((p) => p.isActive !== false),
        };
        break;

      case 'BILLING_INVOICES':
        configurationData = {
          gstNumber: db.systemSettings.gstNumber,
          defaultGstPercent: db.systemSettings.defaultGstPercent || 18,
          pendingBalance:
            Math.round(
              invoices
                .filter((i) => ['PENDING', 'PARTIAL', 'OVERDUE'].includes(i.status))
                .reduce((sum, i) => sum + (i.balanceDue ?? Math.max(0, i.totalAmount - (i.paidAmount || 0))), 0) *
                100
            ) / 100,
          invoices,
          payments,
        };
        break;

      case 'PAYMENT_GATEWAY':
        configurationData = {
          activePaymentGateway: db.systemSettings.activePaymentGateway,
          manualGateway: db.systemSettings.manualGateway,
        };
        break;

      case 'ACCESS_USERS':
        configurationData = {
          organizationStatus: org.status,
          accessMode: evalResult.accessMode,
          blocked: evalResult.blocked,
          readOnly: evalResult.readOnly,
          blockReason: evalResult.blockReason,
          users,
        };
        break;

      case 'SUPPORT_TICKETS':
        configurationData = {
          supportEmail: db.systemSettings.supportEmail,
          tickets,
        };
        break;

      case 'INFRA_DOMAINS_SECURITY':
        configurationData = {
          databaseId: org.databaseId || 'salar_tenant_001',
          storageLimitMb: org.storageLimitMb,
          domains,
          backups,
          securityPolicies: {
            rpoTargetMinutes: db.systemSettings.rpoTargetMinutes,
            rtoTargetMinutes: db.systemSettings.rtoTargetMinutes,
            retentionDays: db.systemSettings.retentionDays,
            backupEncryptionEnabled: db.systemSettings.backupEncryptionEnabled,
          },
        };
        break;

      case 'PORTAL_SETTINGS':
      default:
        configurationData = {
          instituteName: org.instituteName,
          email: org.email,
          mobile: org.mobile,
          address: org.address,
          website: org.website,
          logoUrl: org.logoUrl,
          planCode: org.planCode,
          accessMode: evalResult.accessMode,
          readOnly: evalResult.readOnly,
          blocked: evalResult.blocked,
          version,
        };
        break;
    }

    return {
      organizationId: org.id,
      tenantId: org.tenantId,
      configurationType,
      configurationData: sanitizeForFirestore(configurationData),
      updatedAt: now,
      updatedBy,
      version,
    };
  });
}

export function buildPortalPublicState(
  db: SalarDatabaseSchema,
  org: Organization,
  evalResult: AccessEvaluation
): Record<string, unknown> {
  const lic =
    (org.licenseId ? db.licenses.find((l) => l.id === org.licenseId) : undefined) ||
    db.licenses.find((l) => l.organizationId === org.id && l.status !== 'RELEASED' && l.status !== 'REVOKED') ||
    db.licenses.find((l) => l.organizationId === org.id);
  const sub = db.subscriptions.find((s) => s.organizationId === org.id);
  const activeDom = db.tenantDomains.find(
    (d) => d.organizationId === org.id && d.isActive && d.sslStatus === 'ACTIVE'
  );

  return sanitizeForFirestore({
    organizationId: org.id,
    tenantId: org.tenantId,
    portalSlug: org.portalSlug,
    portalPath: org.portalPath || (org.id === 'SALAR-ORG-00001' ? '/' : `/p/${org.portalSlug}`),
    instituteName: org.instituteName,
    planCode: org.planCode,
    billingCycle: lic?.billingCycle || sub?.billingCycle || org.billingCycle,
    isTrial: evalResult.isTrial,
    licenseStatus: evalResult.effectiveLicenseStatus,
    licenseExpirationDate: lic?.expirationDate || sub?.currentPeriodEnd || '',
    trialDaysRemaining: evalResult.trialDaysRemaining,
    accessPolicy: evalResult.accessPolicy,
    accessMode: evalResult.accessMode,
    accessBlocked: evalResult.blocked,
    readOnly: evalResult.readOnly,
    inGracePeriod: evalResult.inGracePeriod,
    graceDaysRemaining: evalResult.graceDaysRemaining,
    status: org.status,
    studentCapacity: org.studentCapacity,
    examCapacity: org.examCapacity,
    verifiedDomain: activeDom?.domain || '',
    manualGatewayEnabled: Boolean(db.systemSettings.manualGateway?.enabled),
    version: Math.max(1, Number(org.configVersion || 1)),
    updatedAt: new Date().toISOString(),
  });
}

export async function publishOrganizationSyncToFirestore(params: {
  records: OrganizationConfigurationRecord[];
  publicStates: Array<Record<string, unknown>>;
  rootInstitutePatch?: {
    instituteName: string;
    email?: string;
    phone?: string;
    address?: string;
    website?: string;
    logoUrl?: string;
    updatedAt: string;
  } | null;
}): Promise<boolean> {
  const firestore = getFirestoreAdminDb();
  if (!firestore || Date.now() < authBackoffUntilMs) return false;

  try {
    const batch = firestore.batch();

    for (const rec of params.records) {
      const docId = `${rec.organizationId}__${rec.configurationType}`;
      batch.set(firestore.collection(ORG_CONFIGS_COL).doc(docId), rec);
    }

    for (const pub of params.publicStates) {
      const orgId = String(pub.organizationId || '');
      if (!orgId) continue;
      batch.set(firestore.collection(PORTAL_PUBLIC_STATES_COL).doc(orgId), pub);
    }

    if (params.rootInstitutePatch) {
      const instRef = firestore.collection('settings').doc('institute');
      const existingSnap = await instRef.get();
      if (existingSnap.exists) {
        batch.update(instRef, sanitizeForFirestore(params.rootInstitutePatch));
      } else {
        batch.set(
          instRef,
          sanitizeForFirestore({
            primaryColor: '#0032A0',
            secondaryColor: '#2563EB',
            ...params.rootInstitutePatch,
          }),
          { merge: true }
        );
      }
    }

    await batch.commit();
    recordFirestoreSuccess();
    return true;
  } catch (err) {
    recordFirestoreError(err, 'publishOrganizationSync');
    return false;
  }
}

export async function syncRootInstituteToFirestore(patch: {
  instituteName: string;
  email?: string;
  phone?: string;
  address?: string;
  website?: string;
  logoUrl?: string;
  updatedAt: string;
}): Promise<boolean> {
  const firestore = getFirestoreAdminDb();
  if (!firestore || Date.now() < authBackoffUntilMs) return false;
  try {
    const instRef = firestore.collection('settings').doc('institute');
    const snap = await instRef.get();
    if (snap.exists) {
      await instRef.update(sanitizeForFirestore(patch));
    } else {
      await instRef.set(
        sanitizeForFirestore({
          primaryColor: '#0032A0',
          secondaryColor: '#2563EB',
          ...patch,
        }),
        { merge: true }
      );
    }
    recordFirestoreSuccess();
    return true;
  } catch (err) {
    recordFirestoreError(err, 'syncRootInstitute');
    return false;
  }
}

export async function readRootInstituteFromFirestore(): Promise<{
  instituteName?: string;
  email?: string;
  phone?: string;
  address?: string;
  website?: string;
  logoUrl?: string;
  updatedAt?: string;
} | null> {
  const firestore = getFirestoreAdminDb();
  if (!firestore || Date.now() < authBackoffUntilMs) return null;
  try {
    const snap = await firestore.collection('settings').doc('institute').get();
    recordFirestoreSuccess();
    if (!snap.exists) return null;
    return snap.data() as Record<string, string>;
  } catch (err) {
    recordFirestoreError(err, 'readRootInstitute');
    return null;
  }
}

async function writeChunkedDoc(
  firestore: Firestore,
  colName: string,
  prefix: string,
  rawJson: string,
  prevCount = 0
): Promise<number> {
  const chunks = chunkString(rawJson);
  const batch = firestore.batch();
  chunks.forEach((chunk, idx) => {
    const docId = `${prefix}${idx}`;
    batch.set(firestore.collection(colName).doc(docId), {
      index: idx,
      data: chunk,
      updatedAt: new Date().toISOString(),
    });
  });
  for (let i = chunks.length; i < prevCount; i += 1) {
    batch.delete(firestore.collection(colName).doc(`${prefix}${i}`));
  }
  await batch.commit();
  return chunks.length;
}

async function readChunkedDoc(
  firestore: Firestore,
  colName: string,
  prefix: string,
  count: number
): Promise<string | null> {
  if (count <= 0) return null;
  const refs = Array.from({ length: count }, (_, idx) =>
    firestore.collection(colName).doc(`${prefix}${idx}`)
  );
  const snaps = await firestore.getAll(...refs);
  let out = '';
  for (const snap of snaps) {
    if (!snap.exists) return null;
    const data = snap.data()?.data;
    if (typeof data !== 'string') return null;
    out += data;
  }
  return out;
}

export interface LocalFilePaths {
  saasDbPath: string;
  keysPath: string;
  adminCredPath: string;
  tenantsDir: string;
}

export async function hydrateFromFirestoreCloud(params: {
  paths: LocalFilePaths;
  saasDbDirty: boolean;
  keysDirty: boolean;
  adminGateDirty: boolean;
  dirtyTenants: Set<string>;
  deletedTenants: Set<string>;
  listLocalTenantIds: () => string[];
  atomicWriteUtf8: (filePath: string, content: string) => void;
  readUtf8IfExists: (filePath: string) => string | null;
  onKeysReloaded: (() => void) | null;
}): Promise<{ hydrated: boolean; emptyRemote: boolean; skipped: boolean }> {
  const firestore = getFirestoreAdminDb();
  if (!firestore || Date.now() < authBackoffUntilMs) {
    return { hydrated: false, emptyRemote: false, skipped: true };
  }

  try {
    const manifestSnap = await firestore.collection(META_COL).doc('manifest').get();
    if (!manifestSnap.exists) {
      recordFirestoreSuccess();
      return { hydrated: false, emptyRemote: true, skipped: false };
    }

    const manifest = manifestSnap.data() as {
      rev?: string;
      stateVersion?: number;
      saasChunkCount?: number;
      tenantIds?: string[];
    };

    const remoteRev = String(manifest.rev || '');
    const remoteStateVersion = Number(manifest.stateVersion || 0);

    if (
      remoteRev &&
      remoteRev === lastSyncedManifestRev &&
      fs.existsSync(params.paths.saasDbPath)
    ) {
      recordFirestoreSuccess();
      return { hydrated: true, emptyRemote: false, skipped: false };
    }

    // Never overwrite newer local version on the same container
    if (lastSyncedStateVersion > 0 && remoteStateVersion > 0 && remoteStateVersion < lastSyncedStateVersion) {
      recordFirestoreSuccess();
      return { hydrated: false, emptyRemote: false, skipped: true };
    }

    const [keysSnap, gateSnap] = await firestore.getAll(
      firestore.collection(META_COL).doc('keys'),
      firestore.collection(META_COL).doc('admin_gate')
    );

    if (keysSnap.exists && !params.keysDirty) {
      const raw = keysSnap.data()?.raw;
      if (typeof raw === 'string' && raw.length > 0) {
        params.atomicWriteUtf8(params.paths.keysPath, raw);
        params.onKeysReloaded?.();
      }
    }

    if (gateSnap.exists && !params.adminGateDirty) {
      const raw = gateSnap.data()?.raw;
      if (typeof raw === 'string' && raw.length > 0) {
        params.atomicWriteUtf8(params.paths.adminCredPath, raw);
      }
    }

    const chunkCount = Number(manifest.saasChunkCount || 0);
    if (chunkCount > 0 && !params.saasDbDirty) {
      const saasRaw = await readChunkedDoc(firestore, SAAS_CHUNKS_COL, 'saas_', chunkCount);
      if (saasRaw) {
        params.atomicWriteUtf8(params.paths.saasDbPath, saasRaw);
      }
    }

    const remoteTenantIds = Array.isArray(manifest.tenantIds)
      ? manifest.tenantIds.filter((id): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id))
      : [];

    for (const tid of remoteTenantIds) {
      if (params.dirtyTenants.has(tid) || params.deletedTenants.has(tid)) continue;
      const tMetaSnap = await firestore.collection(TENANT_META_COL).doc(tid).get();
      if (!tMetaSnap.exists) continue;
      const tChunkCount = Number(tMetaSnap.data()?.chunkCount || 0);
      if (tChunkCount > 0) {
        const tRaw = await readChunkedDoc(firestore, TENANT_CHUNKS_COL, `${tid}__c`, tChunkCount);
        if (tRaw) {
          params.atomicWriteUtf8(path.join(params.paths.tenantsDir, `${tid}.json`), tRaw);
        }
      }
    }

    const remoteSet = new Set(remoteTenantIds);
    for (const localId of params.listLocalTenantIds()) {
      if (!remoteSet.has(localId) && !params.dirtyTenants.has(localId)) {
        try {
          fs.unlinkSync(path.join(params.paths.tenantsDir, `${localId}.json`));
        } catch {
          // ignore
        }
      }
    }

    lastSyncedManifestRev = remoteRev;
    if (remoteStateVersion > 0) {
      lastSyncedStateVersion = Math.max(lastSyncedStateVersion, remoteStateVersion);
    }
    recordFirestoreSuccess();
    return { hydrated: true, emptyRemote: false, skipped: false };
  } catch (err) {
    recordFirestoreError(err, 'hydrate');
    return { hydrated: false, emptyRemote: false, skipped: true };
  }
}

export async function flushToFirestoreCloud(params: {
  paths: LocalFilePaths;
  flushAll?: boolean;
  saasDbDirty: boolean;
  keysDirty: boolean;
  adminGateDirty: boolean;
  dirtyTenants: Set<string>;
  deletedTenants: Set<string>;
  listLocalTenantIds: () => string[];
  readUtf8IfExists: (filePath: string) => string | null;
}): Promise<boolean> {
  const firestore = getFirestoreAdminDb();
  if (!firestore || Date.now() < authBackoffUntilMs) return false;

  try {
    const now = new Date().toISOString();
    const manifestRef = firestore.collection(META_COL).doc('manifest');
    const prevManifestSnap = await manifestRef.get();
    const prevManifest = prevManifestSnap.exists
      ? (prevManifestSnap.data() as { saasChunkCount?: number; stateVersion?: number })
      : {};

    let saasChunkCount = Number(prevManifest.saasChunkCount || 0);
    let parsedStateVersion = Number(prevManifest.stateVersion || 0);

    if (params.flushAll || params.saasDbDirty) {
      const saasRaw = params.readUtf8IfExists(params.paths.saasDbPath);
      if (saasRaw) {
        try {
          const parsed = JSON.parse(saasRaw) as { stateVersion?: number };
          if (typeof parsed.stateVersion === 'number') {
            parsedStateVersion = Math.max(parsedStateVersion, parsed.stateVersion);
          } else {
            parsedStateVersion += 1;
          }
        } catch {
          parsedStateVersion += 1;
        }
        saasChunkCount = await writeChunkedDoc(
          firestore,
          SAAS_CHUNKS_COL,
          'saas_',
          saasRaw,
          saasChunkCount
        );
      }
    }

    if (params.flushAll || params.keysDirty) {
      const keysRaw = params.readUtf8IfExists(params.paths.keysPath);
      if (keysRaw) {
        await firestore.collection(META_COL).doc('keys').set({ raw: keysRaw, updatedAt: now });
      }
    }

    if (params.flushAll || params.adminGateDirty) {
      const gateRaw = params.readUtf8IfExists(params.paths.adminCredPath);
      if (gateRaw) {
        await firestore.collection(META_COL).doc('admin_gate').set({ raw: gateRaw, updatedAt: now });
      }
    }

    const tenantsToWrite = params.flushAll
      ? params.listLocalTenantIds()
      : Array.from(params.dirtyTenants);

    for (const tid of tenantsToWrite) {
      const raw = params.readUtf8IfExists(path.join(params.paths.tenantsDir, `${tid}.json`));
      if (!raw) continue;
      const tMetaRef = firestore.collection(TENANT_META_COL).doc(tid);
      const tMetaSnap = await tMetaRef.get();
      const prevTenantChunks = tMetaSnap.exists ? Number(tMetaSnap.data()?.chunkCount || 0) : 0;
      const newCount = await writeChunkedDoc(
        firestore,
        TENANT_CHUNKS_COL,
        `${tid}__c`,
        raw,
        prevTenantChunks
      );
      await tMetaRef.set({ chunkCount: newCount, updatedAt: now });
    }

    for (const tid of params.deletedTenants) {
      const tMetaRef = firestore.collection(TENANT_META_COL).doc(tid);
      const tMetaSnap = await tMetaRef.get();
      const prevTenantChunks = tMetaSnap.exists ? Number(tMetaSnap.data()?.chunkCount || 0) : 0;
      const batch = firestore.batch();
      batch.delete(tMetaRef);
      for (let i = 0; i < prevTenantChunks; i += 1) {
        batch.delete(firestore.collection(TENANT_CHUNKS_COL).doc(`${tid}__c${i}`));
      }
      await batch.commit();
    }

    const allTenantIds = params.listLocalTenantIds();
    const newRev = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await manifestRef.set({
      rev: newRev,
      stateVersion: Math.max(1, parsedStateVersion),
      saasChunkCount,
      tenantIds: allTenantIds,
      updatedAt: now,
    });

    lastSyncedManifestRev = newRev;
    lastSyncedStateVersion = Math.max(lastSyncedStateVersion, parsedStateVersion);
    recordFirestoreSuccess();
    return true;
  } catch (err) {
    recordFirestoreError(err, 'flush');
    return false;
  }
}

export async function persistUploadToFirestore(
  safeName: string,
  buffer: Buffer,
  mimeType: string
): Promise<boolean> {
  const firestore = getFirestoreAdminDb();
  if (!firestore || Date.now() < authBackoffUntilMs || !safeName || !/^[a-zA-Z0-9_.\-]+$/.test(safeName)) return false;
  if (buffer.length > 620 * 1024) return false;
  try {
    await firestore.collection(UPLOADS_COL).doc(safeName).set({
      mimeType,
      data: buffer.toString('base64'),
      sizeBytes: buffer.length,
      updatedAt: new Date().toISOString(),
    });
    recordFirestoreSuccess();
    return true;
  } catch (err) {
    recordFirestoreError(err, 'persistUpload');
    return false;
  }
}

export async function loadUploadFromFirestore(
  safeName: string
): Promise<{ buffer: Buffer; mimeType?: string } | null> {
  const firestore = getFirestoreAdminDb();
  if (!firestore || !safeName || !/^[a-zA-Z0-9_.\-]+$/.test(safeName)) return null;
  if (Date.now() < authBackoffUntilMs) return null;
  try {
    const snap = await firestore.collection(UPLOADS_COL).doc(safeName).get();
    recordFirestoreSuccess();
    if (!snap.exists) return null;
    const data = snap.data() as { mimeType?: string; data?: string };
    if (!data?.data) return null;
    return {
      buffer: Buffer.from(data.data, 'base64'),
      mimeType: data.mimeType,
    };
  } catch (err) {
    recordFirestoreError(err, 'loadUpload');
    return null;
  }
}
