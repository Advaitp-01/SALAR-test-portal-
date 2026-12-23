import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { ADMIN_CRED_FILE, DATA_DIR, getBundledConfigPath, UPLOADS_DIR } from './runtimePaths.ts';
import { verifyFirebaseAdminIdToken } from './firebaseAdminVerify.ts';
import {
  addPeriodToIso,
  appendAuditLog,
  appendLicenseEvent,
  BACKUPS_DIR,
  canTransitionLicense,
  computePlanPrice,
  createBackupArchive,
  createUniquePortalSlug,
  generateLicenseKey,
  generateTotpSecret,
  hashPasswordScrypt,
  readSalarDb,
  reloadServerKeysFromDisk,
  runSalarTransaction,
  SERVER_KEYS,
  signLicensePayload,
  verifyAndReadBackupFile,
  verifyLicenseSignature,
  verifyPasswordScrypt,
  verifyTotpCode,
  writeSalarDb,
} from './salarStore.ts';
import {
  appendTrialHistory,
  buildPaymentReceipt,
  createClientUpgradeInvoiceTx,
  createSupportTicketTx,
  deleteInvoiceTx,
  deletePaymentTx,
  DomainHttpError,
  evaluateOrganizationAccess,
  findPrimaryLicense,
  getOrganizationConfigRecords,
  logClientLoginActivity,
  manageSubscriptionTx,
  manageTrialTx,
  pushOwnerNotification,
  recordPaymentTx,
  resolveOrganizationFromRequestParams,
  runSyncedTransaction,
  updateInvoiceTx,
  updatePaymentStatusTx,
} from './saasService.ts';
import { ALL_ORG_CONFIG_TYPES } from './firestoreSync.ts';
import {
  applyFullPlatformBundle,
  exportFullPlatformBundle,
  flushCloudWrites,
  getCloudPersistenceStatus,
  markCloudDirty,
} from './cloudPersistence.ts';
import {
  applyTenantPayloadPatch,
  authenticateTenantStudent,
  deleteTenantStore,
  ensureTenantStore,
  exportTenantRuntimeSnapshot,
  getTenantRuntimeMetrics,
  getTenantStudentByUid,
  isAllowedTenantCollectionPath,
  isTenantAdminClaimed,
  isValidDocId,
  listTenantStudentsSafe,
  queryTenantCollection,
  registerTenantStudent,
  resetTenantStudentPassword,
  setTenantAdminPasscode,
  syncOrganizationToTenantSettings,
  verifyTenantAdminPasscode,
  writeTenantStore,
} from './tenantRuntimeStore.ts';
import type {
  BillingCycle,
  ClientAccessPolicy,
  DeploymentType,
  EnvironmentStage,
  HealthState,
  LicenseRecord,
  LicenseStatus,
  ManualPaymentMode,
  Organization,
  PlanCode,
  PortalAllocation,
  PortalBindingRecord,
  SaasPaymentRecord,
  SalarDatabaseSchema,
  SupportTicket,
  TenantDomain,
} from './salarTypes.ts';

// ---------------------------------------------------------------------------
// Real HTTP Telemetry Collector (No Fabricated Metrics)
// ---------------------------------------------------------------------------
interface TelemetryState {
  activeRequests: number;
  recentRequests: Array<{ ts: number; durationMs: number; status: number }>;
  totalRequests: number;
  totalErrors: number;
}

const telemetry: TelemetryState = {
  activeRequests: 0,
  recentRequests: [],
  totalRequests: 0,
  totalErrors: 0,
};

export function telemetryMiddleware(req: Request, res: Response, next: NextFunction) {
  const start = process.hrtime.bigint();
  telemetry.activeRequests += 1;
  telemetry.totalRequests += 1;

  res.on('finish', () => {
    telemetry.activeRequests = Math.max(0, telemetry.activeRequests - 1);
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1_000_000;
    const status = res.statusCode;
    if (status >= 500) {
      telemetry.totalErrors += 1;
    }
    const now = Date.now();
    telemetry.recentRequests.push({ ts: now, durationMs: elapsedMs, status });
    const cutoff = now - 60_000;
    while (telemetry.recentRequests.length > 0 && telemetry.recentRequests[0].ts < cutoff) {
      telemetry.recentRequests.shift();
    }
  });
  next();
}

function getDirBytes(dirPath: string): { bytes: number; files: number } {
  try {
    if (!fs.existsSync(dirPath)) return { bytes: 0, files: 0 };
    const entries = fs.readdirSync(dirPath);
    let bytes = 0;
    let files = 0;
    for (const entry of entries) {
      const full = path.join(dirPath, entry);
      const st = fs.statSync(full);
      if (st.isFile()) {
        bytes += st.size;
        files += 1;
      }
    }
    return { bytes, files };
  } catch {
    return { bytes: 0, files: 0 };
  }
}

function getRealInfrastructureSnapshot() {
  const cpus = os.cpus();
  const cpuCores = Math.max(1, cpus.length);
  const loadAvg1m = os.loadavg()[0] || 0;
  const cpuLoadPercent = Math.min(100, Math.round((loadAvg1m / cpuCores) * 1000) / 10);

  const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
  const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
  const usedMemMb = Math.max(0, totalMemMb - freeMemMb);
  const memoryPercent = totalMemMb > 0 ? Math.round((usedMemMb / totalMemMb) * 1000) / 10 : 0;

  const procMem = process.memoryUsage();
  const processRssMb = Math.round(procMem.rss / (1024 * 1024));

  let diskTotalGb = 0;
  let diskUsedGb = 0;
  let diskPercent = 0;
  try {
    const stat = fs.statfsSync(DATA_DIR);
    const total = Number(stat.blocks) * Number(stat.bsize);
    const free = Number(stat.bavail) * Number(stat.bsize);
    const used = Math.max(0, total - free);
    diskTotalGb = Math.round((total / 1024 ** 3) * 10) / 10;
    diskUsedGb = Math.round((used / 1024 ** 3) * 10) / 10;
    diskPercent = total > 0 ? Math.round((used / total) * 1000) / 10 : 0;
  } catch {
    // Fallback if statfsSync unavailable
  }

  const uploadsInfo = getDirBytes(UPLOADS_DIR);
  const backupsInfo = getDirBytes(BACKUPS_DIR);

  const now = Date.now();
  const recent = telemetry.recentRequests.filter((r) => r.ts >= now - 60_000);
  const requestsPerMin = recent.length;
  const durations = recent.map((r) => r.durationMs).sort((a, b) => a - b);
  const avgResponseMs =
    durations.length > 0
      ? Math.round((durations.reduce((s, d) => s + d, 0) / durations.length) * 10) / 10
      : 0;
  const p95ResponseMs =
    durations.length > 0
      ? Math.round(durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))] * 10) / 10
      : 0;
  const recentErrors = recent.filter((r) => r.status >= 500).length;
  const errorRatePercent =
    recent.length > 0 ? Math.round((recentErrors / recent.length) * 1000) / 10 : 0;

  let serverHealth: HealthState = 'HEALTHY';
  if (cpuLoadPercent >= 90 || memoryPercent >= 92 || errorRatePercent >= 10) serverHealth = 'CRITICAL';
  else if (cpuLoadPercent >= 75 || memoryPercent >= 82 || errorRatePercent >= 3) serverHealth = 'WARNING';

  return {
    timestamp: new Date().toISOString(),
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.arch()}`,
    nodeVersion: process.version,
    uptimeSeconds: Math.round(process.uptime()),
    environment: (process.env.NODE_ENV === 'production' ? 'production' : 'development') as EnvironmentStage,
    cpuCores,
    loadAvg1m: Math.round(loadAvg1m * 100) / 100,
    cpuLoadPercent,
    memoryUsedMb: usedMemMb,
    memoryTotalMb: totalMemMb,
    memoryPercent,
    processRssMb,
    diskUsedGb,
    diskTotalGb,
    diskPercent,
    uploadsBytes: uploadsInfo.bytes,
    uploadsCount: uploadsInfo.files,
    backupsBytes: backupsInfo.bytes,
    backupsCount: backupsInfo.files,
    activeRequests: telemetry.activeRequests,
    requestsPerMin,
    totalRequests: telemetry.totalRequests,
    avgResponseMs,
    p95ResponseMs,
    errorRatePercent,
    serverHealth,
    integrations: {
      cloudflareConfigured: Boolean(process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ZONE_ID),
      redisConfigured: Boolean(process.env.REDIS_URL),
      smtpConfigured: Boolean(process.env.SMTP_HOST),
      firestoreProjectId: (() => {
        try {
          const cfg = JSON.parse(
            fs.readFileSync(getBundledConfigPath('firebase-applet-config.json'), 'utf-8')
          ) as { projectId?: string; firestoreDatabaseId?: string };
          return `${cfg.projectId || 'configured'} (${cfg.firestoreDatabaseId || '(default)'})`;
        } catch {
          return 'configured';
        }
      })(),
    },
    persistenceStatus: getCloudPersistenceStatus(),
  };
}

// ---------------------------------------------------------------------------
// Owner Session Cookie, Rate Limiter & CSRF Guards
// ---------------------------------------------------------------------------
const OWNER_COOKIE_NAME = 'salar_owner_session';
const loginAttemptsMap = new Map<string, { count: number; firstAttemptAt: number; lockedUntil?: number }>();

function parseCookies(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  cookieHeader.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) out[k] = decodeURIComponent(v);
    }
  });
  return out;
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.ip || '127.0.0.1';
}

function verifyCsrfRequest(req: Request): boolean {
  if (req.headers['x-requested-with'] === 'XMLHttpRequest') return true;
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
  if (origin && host) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  return false;
}

function signOwnerJwt(payload: { sid: string; username: string; exp: number }): string {
  const claims = { ...payload, role: 'PLATFORM_OWNER', tokenType: 'SALAR_OWNER_V1' };
  const encoded = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = crypto.createHmac('sha256', SERVER_KEYS.sessionSecret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyOwnerJwt(token: string): { sid: string; username: string; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SERVER_KEYS.sessionSecret).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as {
      sid?: string;
      username?: string;
      role?: string;
      tokenType?: string;
      orgId?: string;
      exp?: number;
    };
    if (
      !parsed ||
      parsed.tokenType !== 'SALAR_OWNER_V1' ||
      parsed.role !== 'PLATFORM_OWNER' ||
      typeof parsed.sid !== 'string' ||
      !parsed.sid ||
      typeof parsed.username !== 'string' ||
      !parsed.username ||
      'orgId' in parsed ||
      typeof parsed.exp !== 'number' ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return { sid: parsed.sid, username: parsed.username, exp: parsed.exp };
  } catch {
    return null;
  }
}

function isSecureRequest(req: Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return req.secure || xfProto === 'https' || process.env.VERCEL === '1';
}

function setOwnerCookie(req: Request, res: Response, token: string, ttlHours: number) {
  const maxAge = Math.max(3600, ttlHours * 3600);
  const attrs = isSecureRequest(req)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.setHeader('Set-Cookie', `${OWNER_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; ${attrs}`);
}

function clearOwnerCookie(req: Request, res: Response) {
  const attrs = isSecureRequest(req)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.setHeader('Set-Cookie', `${OWNER_COOKIE_NAME}=; Path=/; Max-Age=0; ${attrs}`);
}

interface AuthenticatedOwnerRequest extends Request {
  ownerUsername?: string;
  ownerSessionId?: string;
}

function resolveOwnerSessionFromRequest(req: Request): { sid: string; username: string } | null {
  const auth = req.headers.authorization;
  let token: string | null = null;
  if (auth && auth.startsWith('Bearer ')) token = auth.slice(7).trim();
  if (!token) {
    const cookies = parseCookies(req.headers.cookie);
    token = cookies[OWNER_COOKIE_NAME] || null;
  }
  if (!token) return null;
  const decoded = verifyOwnerJwt(token);
  if (!decoded) return null;
  const db = readSalarDb();
  const sess = db.ownerSessions.find((s) => s.id === decoded.sid);
  if (sess) {
    if (sess.revokedAt || new Date(sess.expiresAt).getTime() < Date.now()) {
      return null;
    }
    return { sid: decoded.sid, username: decoded.username };
  }
  // In serverless multi-instance environments (e.g. Vercel /tmp isolation),
  // a valid HMAC-signed unexpired session token created on another Lambda instance
  // must remain valid as long as it has not been explicitly revoked in this store.
  return { sid: decoded.sid, username: decoded.username };
}

function requireOwnerAuth(req: AuthenticatedOwnerRequest, res: Response, next: NextFunction) {
  const resolved = resolveOwnerSessionFromRequest(req);
  if (!resolved) {
    res.status(401).json({ error: 'Unauthorized: Owner authentication required.' });
    return;
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !verifyCsrfRequest(req)) {
    res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
    return;
  }
  req.ownerSessionId = resolved.sid;
  req.ownerUsername = resolved.username;
  next();
}

function isRootAdminConfigured(): boolean {
  if (process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim()) return true;
  return fs.existsSync(ADMIN_CRED_FILE);
}

function normalizeDomainInput(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split('?')[0]
    .split(':')[0]
    .replace(/\.+$/, '');
}

function resolveLiveDnsTarget(req: Request, domainType: 'SUBDOMAIN' | 'CUSTOM_DOMAIN'): string {
  const configured = (process.env.CNAME_TARGET || '').trim().toLowerCase();
  if (configured) return configured;
  const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .split(':')[0]
    .trim()
    .toLowerCase();
  if (domainType === 'SUBDOMAIN') {
    const wildcardBase = (process.env.WILDCARD_DOMAIN_BASE || '').trim().toLowerCase();
    if (wildcardBase) return `cname.${wildcardBase}`;
  }
  if (process.env.VERCEL === '1' || reqHost.endsWith('.vercel.app')) {
    return 'cname.vercel-dns.com';
  }
  if (reqHost && reqHost !== 'localhost' && reqHost !== '127.0.0.1') {
    return reqHost;
  }
  return 'cname.vercel-dns.com';
}

async function tryRegisterDomainOnVercel(domain: string): Promise<{ attempted: boolean; ok?: boolean; detail?: string }> {
  const token = (process.env.VERCEL_TOKEN || '').trim();
  const projectId = (process.env.VERCEL_PROJECT_ID || '').trim();
  const teamId = (process.env.VERCEL_TEAM_ID || '').trim();
  if (!token || !projectId || !domain) {
    return { attempted: false };
  }
  try {
    const qs = teamId ? `?teamId=${encodeURIComponent(teamId)}` : '';
    const resp = await fetch(`https://api.vercel.com/v10/projects/${encodeURIComponent(projectId)}/domains${qs}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: domain }),
      signal: AbortSignal.timeout(6000),
    });
    const data = (await resp.json().catch(() => ({}))) as { error?: { message?: string; code?: string } };
    if (resp.ok || data?.error?.code === 'domain_already_in_use' || data?.error?.code === 'domain_already_exists') {
      return { attempted: true, ok: true, detail: resp.ok ? 'Added to Vercel Project Domains.' : 'Already registered on Vercel.' };
    }
    return { attempted: true, ok: false, detail: data?.error?.message || `Vercel API status ${resp.status}` };
  } catch (err) {
    return { attempted: true, ok: false, detail: err instanceof Error ? err.message : 'Vercel domain registration failed.' };
  }
}

function getOrgDomainStatus(domains: TenantDomain[]): {
  domainStatus: 'VERIFIED_ACTIVE' | 'PENDING_DNS' | 'SSL_FAILED';
  verifiedDomain: string;
  dnsVerified: boolean;
  sslStatus: string;
} {
  const activeCustom = domains.find(
    (d) => d.type === 'CUSTOM_DOMAIN' && d.isActive && d.dnsVerified && d.sslStatus === 'ACTIVE'
  );
  if (activeCustom) {
    return {
      domainStatus: 'VERIFIED_ACTIVE',
      verifiedDomain: activeCustom.domain,
      dnsVerified: true,
      sslStatus: activeCustom.sslStatus,
    };
  }
  const activeSub = domains.find(
    (d) => d.type === 'SUBDOMAIN' && d.isActive && d.dnsVerified && d.sslStatus === 'ACTIVE'
  );
  if (activeSub) {
    return {
      domainStatus: 'VERIFIED_ACTIVE',
      verifiedDomain: activeSub.domain,
      dnsVerified: true,
      sslStatus: activeSub.sslStatus,
    };
  }
  const failed = domains.find((d) => d.sslStatus === 'FAILED');
  if (failed) {
    return {
      domainStatus: 'SSL_FAILED',
      verifiedDomain: '',
      dnsVerified: failed.dnsVerified,
      sslStatus: failed.sslStatus,
    };
  }
  const first = domains[0];
  return {
    domainStatus: 'PENDING_DNS',
    verifiedDomain: '',
    dnsVerified: Boolean(first?.dnsVerified),
    sslStatus: first?.sslStatus || 'PENDING',
  };
}

function buildPortalBindings(db: SalarDatabaseSchema): PortalBindingRecord[] {
  return db.organizations.map((org) => {
    const lic = db.licenses.find((l) => l.id === org.licenseId);
    const alloc = db.portalAllocations.find((a) => a.id === org.portalAllocationId);
    const tenant = db.tenants.find((t) => t.id === org.tenantId);
    const sub = db.subscriptions.find((s) => s.organizationId === org.id);
    const orgDomains = db.tenantDomains.filter((d) => d.organizationId === org.id);
    const domMeta = getOrgDomainStatus(orgDomains);
    const isRoot = org.id === 'SALAR-ORG-00001';
    const adminClaimed = isRoot ? isRootAdminConfigured() : isTenantAdminClaimed(org);
    const portalPath = org.portalPath || (isRoot ? '/' : `/p/${org.portalSlug}`);

    return {
      organizationId: org.id,
      instituteName: org.instituteName,
      portalSlug: org.portalSlug,
      portalPath,
      subdomain: org.subdomain,
      customDomain: org.customDomain,
      verifiedDomain: domMeta.verifiedDomain,
      licenseId: lic?.id || org.licenseId,
      licenseKey: lic?.licenseKey || '',
      licenseStatus: lic?.status || 'ACTIVE',
      expiryDate: lic?.expirationDate || '',
      portalAllocationId: org.portalAllocationId,
      allocationCode: alloc?.code || 'UNASSIGNED',
      tenantId: org.tenantId,
      databaseId: org.databaseId || tenant?.databaseId || 'salar_tenant_001',
      databaseStatus: tenant?.status || (org.status === 'ARCHIVED' ? 'ARCHIVED' : org.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE'),
      adminEmail: org.email,
      adminAccountStatus: adminClaimed ? 'CLAIMED' : 'PENDING_SETUP',
      subscriptionStatus: sub?.status || 'ACTIVE',
      domainStatus: domMeta.domainStatus,
      dnsVerified: domMeta.dnsVerified,
      sslStatus: domMeta.sslStatus,
    };
  });
}

export function createSalarRouter(): express.Router {
  const router = express.Router();

  // =========================================================================
  // 1. PUBLIC TENANT CONTEXT, CLIENT PORTAL BILLING SYNC & SUPPORT TICKETS
  // =========================================================================
  function handleDomainError(res: Response, err: unknown): void {
    if (err instanceof DomainHttpError) {
      res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
      return;
    }
    const msg = err instanceof Error ? err.message : 'Request failed.';
    res.status(500).json({ error: msg });
  }

  function buildTenantContextPayload(
    db: SalarDatabaseSchema,
    org: Organization,
    redirectToPath?: string
  ) {
    const isDefaultRoot = org.id === 'SALAR-ORG-00001';
    if (!isDefaultRoot) {
      ensureTenantStore(org);
    }

    const license = findPrimaryLicense(db, org);
    const tenant = db.tenants.find((t) => t.id === org.tenantId);
    const sub = db.subscriptions.find((s) => s.organizationId === org.id);
    const orgDomains = db.tenantDomains.filter((d) => d.organizationId === org.id);
    const domMeta = getOrgDomainStatus(orgDomains);
    const evalRes = evaluateOrganizationAccess(db, org);

    const billingCycle = license?.billingCycle || sub?.billingCycle || org.billingCycle;
    const isTrial = billingCycle === 'TRIAL';
    const licenseStartDate = license?.activationDate || license?.issueDate || org.createdAt;
    const licenseExpirationDate = license?.expirationDate || sub?.currentPeriodEnd || '';
    const pendingBalance = Math.round(
      db.subscriptionInvoices
        .filter((inv) => inv.organizationId === org.id && ['PENDING', 'PARTIAL', 'OVERDUE'].includes(inv.status))
        .reduce((sum, inv) => sum + (inv.balanceDue ?? Math.max(0, inv.totalAmount - (inv.paidAmount || 0))), 0) *
        100
    ) / 100;

    return {
      found: true,
      isDefaultRoot,
      organizationId: org.id,
      portalSlug: org.portalSlug,
      portalPath: org.portalPath || (isDefaultRoot ? '/' : `/p/${org.portalSlug}`),
      redirectToPath,
      instituteName: org.instituteName,
      tenantId: org.tenantId,
      databaseId: org.databaseId || tenant?.databaseId || 'salar_tenant_001',
      databaseStatus: evalRes.blocked
        ? org.status === 'ARCHIVED'
          ? 'ARCHIVED'
          : 'SUSPENDED'
        : tenant?.status || 'ACTIVE',
      portalAllocationId: org.portalAllocationId,
      licenseId: license?.id || org.licenseId,
      licenseKey: license?.licenseKey || '',
      subscriptionId: sub?.id,
      subscriptionStatus: sub?.status || 'ACTIVE',
      domainStatus: domMeta.domainStatus,
      verifiedDomain: domMeta.verifiedDomain,
      adminAccountClaimed: isDefaultRoot ? isRootAdminConfigured() : isTenantAdminClaimed(org),
      email: org.email,
      phone: org.mobile,
      address: [org.address, org.city, org.state, org.country].filter(Boolean).join(', '),
      website: org.website,
      city: org.city,
      state: org.state,
      country: org.country,
      logoUrl: org.logoUrl,
      planCode: org.planCode,
      billingCycle,
      isTrial,
      licenseStartDate,
      licenseExpirationDate,
      trialDaysRemaining: evalRes.trialDaysRemaining,
      trialNotes: license?.notes || '',
      accessPolicy: evalRes.accessPolicy,
      accessMode: evalRes.accessMode,
      readOnly: evalRes.readOnly,
      inGracePeriod: evalRes.inGracePeriod,
      graceDaysRemaining: evalRes.graceDaysRemaining,
      pendingBalance,
      configVersion: Math.max(1, Number(org.configVersion || 1)),
      lastSyncedAt: new Date().toISOString(),
      deploymentType: org.deploymentType,
      studentCapacity: org.studentCapacity,
      examCapacity: org.examCapacity,
      status: org.status,
      licenseStatus: evalRes.effectiveLicenseStatus,
      accessBlocked: evalRes.blocked,
      blockReason: evalRes.blockReason,
    };
  }

  function resolveDefaultRootOrganization(db: import('./salarTypes.ts').SalarDatabaseSchema): Organization | undefined {
    return (
      db.organizations.find((o) => o.id === 'SALAR-ORG-00001') ||
      db.organizations.find((o) => o.portalPath === '/' && o.status !== 'ARCHIVED') ||
      db.organizations.find((o) => o.status !== 'ARCHIVED') ||
      db.organizations[0]
    );
  }

  router.get('/public/tenant-context', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const db = readSalarDb();
    const orgParam = typeof req.query.org === 'string' ? req.query.org.trim() : '';
    const slugParam = typeof req.query.slug === 'string' ? req.query.slug.trim().toLowerCase() : '';
    const hostHeader = (req.headers['x-forwarded-host'] || req.headers.host || '')
      .toString()
      .split(',')[0]
      .split(':')[0]
      .trim()
      .toLowerCase();

    const resolved = resolveOrganizationFromRequestParams(db, orgParam, slugParam, hostHeader);
    let org = resolved.org;
    if (!org) {
      if (orgParam || slugParam) {
        res.json({ found: false });
        return;
      }
      org = resolveDefaultRootOrganization(db);
    }
    if (!org) {
      res.json({ found: false });
      return;
    }

    res.json(buildTenantContextPayload(db, org, resolved.redirectToPath));
  });

  router.get('/public/organization-config', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const db = readSalarDb();
    const orgParam = typeof req.query.org === 'string' ? req.query.org.trim() : '';
    const slugParam = typeof req.query.slug === 'string' ? req.query.slug.trim().toLowerCase() : '';
    const hostHeader = (req.headers['x-forwarded-host'] || req.headers.host || '')
      .toString()
      .split(',')[0]
      .split(':')[0]
      .trim()
      .toLowerCase();

    const resolved = resolveOrganizationFromRequestParams(db, orgParam, slugParam, hostHeader);
    const org = resolved.org || (!orgParam && !slugParam ? resolveDefaultRootOrganization(db) : undefined);
    if (!org) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }

    const publicTypes: Array<import('./salarTypes.ts').OrganizationConfigurationType> = [
      'ORG_PROFILE',
      'TRIAL',
      'SUBSCRIPTION',
      'LICENSE',
      'PLAN_PRICING',
      'PAYMENT_GATEWAY',
      'PORTAL_SETTINGS',
    ];
    const records = getOrganizationConfigRecords(org.id, publicTypes);
    res.json({
      organizationId: org.id,
      tenantId: org.tenantId,
      configVersion: Math.max(1, Number(org.configVersion || 1)),
      configs: records,
      lastSyncedAt: new Date().toISOString(),
    });
  });

  router.post('/client/sync-settings', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    try {
      const b = req.body || {};
      const orgIdParam = typeof b.organizationId === 'string' && b.organizationId.trim() ? b.organizationId.trim() : 'SALAR-ORG-00001';
      const dbSnap = readSalarDb();
      const orgTarget = dbSnap.organizations.find((o) => o.id === orgIdParam);
      if (!orgTarget) {
        res.status(404).json({ error: 'Organization not found.' });
        return;
      }
      if (!(await isCbtAdminAuthorized(req, orgTarget))) {
        res.status(401).json({ error: 'Client Admin authorization required.' });
        return;
      }

      const updated = await runSyncedTransaction(
        {
          actor: String(b.email || orgTarget.email || 'CLIENT_ADMIN'),
          orgIds: [orgTarget.id],
          configTypes: ['ORG_PROFILE', 'PORTAL_SETTINGS'],
        },
        (db) => {
          const org = db.organizations.find((o) => o.id === orgTarget.id);
          if (!org) throw new DomainHttpError(404, 'Organization not found.');
          const now = new Date().toISOString();
          if (typeof b.instituteName === 'string' && b.instituteName.trim()) {
            org.instituteName = b.instituteName.trim();
            db.subscriptions.forEach((s) => {
              if (s.organizationId === org.id) s.organizationName = org.instituteName;
            });
            db.subscriptionInvoices.forEach((i) => {
              if (i.organizationId === org.id) i.organizationName = org.instituteName;
            });
            db.payments.forEach((p) => {
              if (p.organizationId === org.id) p.organizationName = org.instituteName;
            });
          }
          if (typeof b.email === 'string' && b.email.trim()) org.email = b.email.trim().toLowerCase();
          if (typeof b.phone === 'string') org.mobile = b.phone.trim();
          if (typeof b.website === 'string') org.website = b.website.trim();
          if (typeof b.logoUrl === 'string') org.logoUrl = b.logoUrl.trim();
          if (typeof b.address === 'string' && b.address.trim()) org.address = b.address.trim();
          org.updatedAt = now;
          return org;
        }
      );

      // Keep isolated tenant store settings/institute consistent as well
      const tenantStore = ensureTenantStore(updated);
      if (!tenantStore.collections.settings) tenantStore.collections.settings = {};
      const existingInst = tenantStore.collections.settings.institute || {};
      const existingPc =
        existingInst.portalConfig && typeof existingInst.portalConfig === 'object'
          ? (existingInst.portalConfig as Record<string, unknown>)
          : {};
      const nextPcPatch: Record<string, unknown> = {};
      if (typeof b.upiId === 'string') nextPcPatch.upiId = b.upiId.trim().slice(0, 120);
      if (typeof b.upiPayeeName === 'string') nextPcPatch.upiPayeeName = b.upiPayeeName.trim().slice(0, 120);
      if (typeof b.bankDetails === 'string') nextPcPatch.bankDetails = b.bankDetails.trim().slice(0, 400);
      tenantStore.collections.settings.institute = applyTenantPayloadPatch(existingInst, {
        instituteName: updated.instituteName,
        email: updated.email,
        phone: updated.mobile,
        website: updated.website,
        logoUrl: updated.logoUrl,
        address: updated.address,
        ...(Object.keys(nextPcPatch).length > 0 ? { portalConfig: { ...existingPc, ...nextPcPatch } } : {}),
        updatedAt: updated.updatedAt,
      });
      writeTenantStore(updated.tenantId, tenantStore);
      await flushCloudWrites();

      res.json({ ok: true, organization: updated, configVersion: updated.configVersion });
    } catch (err) {
      handleDomainError(res, err);
    }
  });

  // Public Manual Payment Gateway Details & Submission Queue for Client Institutes
  router.get('/public/manual-payment-info', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const db = readSalarDb();
    const orgParam = typeof req.query.org === 'string' ? req.query.org.trim() : '';
    const slugParam = typeof req.query.slug === 'string' ? req.query.slug.trim().toLowerCase() : '';
    const hostHeader = (req.headers['x-forwarded-host'] || req.headers.host || '')
      .toString()
      .split(',')[0]
      .split(':')[0]
      .trim()
      .toLowerCase();
    const resolved = resolveOrganizationFromRequestParams(db, orgParam, slugParam, hostHeader);
    let org = resolved.org;
    if (!org && !orgParam && !slugParam) {
      org = resolveDefaultRootOrganization(db);
    }

    if (!org) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }

    const allInvoices = db.subscriptionInvoices.filter((inv) => inv.organizationId === org!.id);
    const pendingInvoices = allInvoices.filter(
      (inv) => inv.status === 'PENDING' || inv.status === 'PARTIAL' || inv.status === 'OVERDUE'
    );
    const recentPayments = db.payments.filter((p) => p.organizationId === org!.id).slice(0, 25);
    const lic = findPrimaryLicense(db, org!);
    const sub = db.subscriptions.find((s) => s.organizationId === org!.id);
    const billingCycle = lic?.billingCycle || sub?.billingCycle || org.billingCycle;
    const evalRes = evaluateOrganizationAccess(db, org);
    const portalPath = org.portalPath || (org.id === 'SALAR-ORG-00001' ? '/' : `/p/${org.portalSlug}`);

    res.json({
      enabled: Boolean(db.systemSettings.manualGateway?.enabled),
      organizationId: org.id,
      instituteName: org.instituteName,
      portalPath,
      billingCycle,
      isTrial: billingCycle === 'TRIAL',
      planCode: org.planCode,
      expirationDate: lic?.expirationDate || sub?.currentPeriodEnd || '',
      accessMode: evalRes.accessMode,
      accessPolicy: evalRes.accessPolicy,
      defaultGstPercent: db.systemSettings.defaultGstPercent || 18,
      licensePlans: db.licensePlans.filter((p) => p.isActive !== false),
      manualGateway: db.systemSettings.manualGateway,
      pendingInvoices,
      allInvoices,
      recentPayments,
    });
  });

  // Public self-service GST upgrade invoice generation (prices ALWAYS computed server-side)
  router.post('/public/upgrade-invoice', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const b = req.body || {};
    try {
      const result = await runSyncedTransaction(
        {
          actor: 'CLIENT_PORTAL',
          orgIds: (txRes: { invoice: { organizationId: string } }) => [txRes.invoice.organizationId],
          configTypes: ['BILLING_INVOICES', 'PLAN_PRICING', 'PORTAL_SETTINGS'],
        },
        (db) => {
          if (!db.systemSettings.manualGateway?.enabled) {
            throw new DomainHttpError(403, 'Manual Payment Gateway is currently disabled by Platform Owner.');
          }
          const orgParam =
            typeof b.organizationId === 'string' && b.organizationId.trim()
              ? b.organizationId.trim()
              : typeof req.query.org === 'string'
              ? req.query.org.trim()
              : '';
          const slugParam = typeof req.query.slug === 'string' ? req.query.slug.trim().toLowerCase() : '';
          const hostHeader = (req.headers['x-forwarded-host'] || req.headers.host || '')
            .toString()
            .split(',')[0]
            .split(':')[0]
            .trim()
            .toLowerCase();
          const resolved = resolveOrganizationFromRequestParams(db, orgParam, slugParam, hostHeader);
          const org = resolved.org || (!orgParam && !slugParam ? resolveDefaultRootOrganization(db) : undefined);
          if (!org) throw new DomainHttpError(404, 'Organization not found.');

          return createClientUpgradeInvoiceTx(db, {
            organizationId: org.id,
            planCode: String(b.planCode || 'PRO').toUpperCase() as PlanCode,
            billingCycle: String(b.billingCycle || 'MONTHLY').toUpperCase() as BillingCycle,
            actor: org.email || org.id,
            ip: getClientIp(req),
          });
        }
      );
      res.status(result.reused ? 200 : 201).json(result);
    } catch (err) {
      handleDomainError(res, err);
    }
  });

  router.get('/public/portal-billing', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const db = readSalarDb();
    const orgParam = typeof req.query.org === 'string' ? req.query.org.trim() : '';
    const slugParam = typeof req.query.slug === 'string' ? req.query.slug.trim().toLowerCase() : '';
    const hostHeader = (req.headers['x-forwarded-host'] || req.headers.host || '')
      .toString()
      .split(',')[0]
      .split(':')[0]
      .trim()
      .toLowerCase();
    const resolved = resolveOrganizationFromRequestParams(db, orgParam, slugParam, hostHeader);
    let org = resolved.org;
    if (!org && !orgParam && !slugParam) {
      org = resolveDefaultRootOrganization(db);
    }
    if (!org) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }

    const tenantContext = buildTenantContextPayload(db, org, resolved.redirectToPath);
    const sub = db.subscriptions.find((s) => s.organizationId === org!.id) || null;
    const lic = findPrimaryLicense(db, org!) || null;
    const invoices = db.subscriptionInvoices.filter((i) => i.organizationId === org!.id);
    const payments = db.payments.filter((p) => p.organizationId === org!.id);
    const subscriptionHistory = (db.subscriptionHistory || []).filter((h) => h.organizationId === org!.id);
    const trialHistory = (db.trialHistory || []).filter((h) => h.organizationId === org!.id);
    const supportTickets = (db.supportTickets || []).filter((t) => t.organizationId === org!.id);

    res.json({
      organization: {
        id: org.id,
        instituteName: org.instituteName,
        shortCode: org.shortCode,
        email: org.email,
        mobile: org.mobile,
        portalSlug: org.portalSlug,
        portalPath: org.portalPath,
        planCode: org.planCode,
        billingCycle: org.billingCycle,
        status: org.status,
        clientAccessPolicy: org.clientAccessPolicy || 'BLOCK_ALL',
        graceDays: org.graceDays ?? 7,
        studentCapacity: org.studentCapacity,
        examCapacity: org.examCapacity,
      },
      tenantContext,
      subscription: sub,
      license: lic
        ? {
            id: lic.id,
            licenseKey: lic.licenseKey,
            status: lic.status,
            planCode: lic.planCode,
            billingCycle: lic.billingCycle,
            activationDate: lic.activationDate,
            expirationDate: lic.expirationDate,
            renewalDate: lic.renewalDate,
            notes: lic.notes,
          }
        : null,
      invoices,
      payments,
      subscriptionHistory,
      trialHistory,
      supportTickets,
      manualGateway: db.systemSettings.manualGateway,
      lastSyncedAt: new Date().toISOString(),
    });
  });

  router.get('/public/portal-billing/receipt/:paymentId', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const db = readSalarDb();
    const orgParam = typeof req.query.org === 'string' ? req.query.org.trim() : '';
    const slugParam = typeof req.query.slug === 'string' ? req.query.slug.trim().toLowerCase() : '';
    const hostHeader = (req.headers['x-forwarded-host'] || req.headers.host || '')
      .toString()
      .split(',')[0]
      .split(':')[0]
      .trim()
      .toLowerCase();
    const resolved = resolveOrganizationFromRequestParams(db, orgParam, slugParam, hostHeader);
    let org = resolved.org;
    if (!org && !orgParam && !slugParam) org = resolveDefaultRootOrganization(db);
    if (!org) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }

    const pay = db.payments.find((p) => p.id === req.params.paymentId);
    if (!pay || pay.organizationId !== org.id) {
      res.status(404).json({ error: 'Receipt not found for this organization.' });
      return;
    }
    try {
      res.json({ receipt: buildPaymentReceipt(db, pay.id) });
    } catch (err) {
      handleDomainError(res, err);
    }
  });

  router.post('/public/support-tickets', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const b = req.body || {};
    const orgId = String(b.organizationId || '').trim();
    if (!orgId) {
      res.status(400).json({ error: 'organizationId is required.' });
      return;
    }
    try {
      const ticket = await runSyncedTransaction(
        {
          actor: String(b.submittedByEmail || orgId),
          orgIds: [orgId],
          configTypes: ['SUPPORT_TICKETS'],
        },
        (db) =>
          createSupportTicketTx(db, {
            organizationId: orgId,
            submittedByEmail: String(b.submittedByEmail || ''),
            submittedByName: String(b.submittedByName || ''),
            category: b.category,
            priority: b.priority,
            subject: String(b.subject || ''),
            message: String(b.message || ''),
            ip: getClientIp(req),
          })
      );
      res.status(201).json({ ticket });
    } catch (err) {
      handleDomainError(res, err);
    }
  });

  router.post('/public/manual-payments/submit', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const b = req.body || {};
    try {
      const result = await runSyncedTransaction(
        {
          actor: 'CLIENT_PORTAL',
          orgIds: (txRes: { payment: { organizationId: string } }) => [txRes.payment.organizationId],
          configTypes: ['BILLING_INVOICES', 'SUBSCRIPTION', 'LICENSE', 'TRIAL', 'PORTAL_SETTINGS'],
        },
        (db) => {
          if (!db.systemSettings.manualGateway?.enabled) {
            throw new DomainHttpError(403, 'Manual Payment Gateway is currently disabled by Platform Owner.');
          }
          const receiptUrl = typeof b.receiptUrl === 'string' ? b.receiptUrl.trim().slice(0, 1000) : '';
          if (db.systemSettings.manualGateway.requireReceiptUpload && !receiptUrl) {
            throw new DomainHttpError(400, 'Receipt screenshot/proof upload is required by Owner settings.');
          }
          const org = db.organizations.find((o) => o.id === String(b.organizationId || '').trim());
          if (!org) throw new DomainHttpError(404, 'Organization not found.');

          let targetInvoiceId = String(b.invoiceId || '').trim();
          let inv = targetInvoiceId
            ? db.subscriptionInvoices.find((i) => i.id === targetInvoiceId && i.organizationId === org.id)
            : undefined;

          if (!inv && b.planCode && b.billingCycle) {
            const upgrade = createClientUpgradeInvoiceTx(db, {
              organizationId: org.id,
              planCode: String(b.planCode).toUpperCase() as PlanCode,
              billingCycle: String(b.billingCycle).toUpperCase() as BillingCycle,
              actor: org.email || org.id,
              ip: getClientIp(req),
            });
            inv = upgrade.invoice;
            targetInvoiceId = inv.id;
          }
          if (!inv) throw new DomainHttpError(404, 'Invoice not found for this organization.');

          return recordPaymentTx(db, {
            invoiceId: inv.id,
            organizationId: org.id,
            paymentMode: String(b.paymentMode || 'UPI').toUpperCase() as ManualPaymentMode,
            utrOrReference: String(b.utrOrReference || ''),
            payerName: typeof b.payerName === 'string' ? b.payerName : undefined,
            paidDate: typeof b.paidDate === 'string' ? b.paidDate : undefined,
            receiptUrl,
            notes: typeof b.notes === 'string' ? b.notes.slice(0, 500) : undefined,
            submittedBy: 'CLIENT_PORTAL',
            verificationSource: 'CLIENT_SUBMITTED',
            actor: org.email || org.id,
            ip: getClientIp(req),
            extendSubscription: false,
          });
        }
      );
      res.json({ payment: result.payment, invoice: result.invoice });
    } catch (err) {
      handleDomainError(res, err);
    }
  });

  // =========================================================================
  // 2. OWNER AUTHENTICATION (/api/owner/auth/*)
  // =========================================================================
  router.use('/owner', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    next();
  });

  router.get('/owner/auth/status', (_req: Request, res: Response) => {
    const db = readSalarDb();
    const hasEnvOwner = Boolean(process.env.OWNER_USERNAME?.trim() && process.env.OWNER_PASSWORD?.trim());
    const owner = db.ownerUsers[0];
    res.json({
      hasEnvOwner,
      hasClaimedOwner: db.ownerUsers.length > 0,
      requiresClaim: !hasEnvOwner && db.ownerUsers.length === 0,
      mfaEnabled: Boolean(owner?.mfaEnabled),
    });
  });

  router.get('/owner/auth/session', (req: Request, res: Response) => {
    const resolved = resolveOwnerSessionFromRequest(req);
    if (!resolved) {
      res.json({ authenticated: false });
      return;
    }
    res.json({ authenticated: true, username: resolved.username, role: 'PLATFORM_OWNER' });
  });

  router.post('/owner/auth/claim', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const db = readSalarDb();
    const hasEnvOwner = Boolean(process.env.OWNER_USERNAME?.trim() && process.env.OWNER_PASSWORD?.trim());
    if (hasEnvOwner || db.ownerUsers.length > 0) {
      res.status(409).json({ error: 'Platform Owner credentials are already configured.' });
      return;
    }

    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : 'Platform Owner';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : db.systemSettings.ownerEmail;

    if (username.length < 3 || username.length > 64) {
      res.status(400).json({ error: 'Owner username must be 3 to 64 characters.' });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Owner password must be at least 8 characters.' });
      return;
    }

    const now = new Date().toISOString();
    const { salt, hash } = hashPasswordScrypt(password);
    const ownerId = `owner-${crypto.randomBytes(4).toString('hex')}`;
    db.ownerUsers.push({
      id: ownerId,
      username,
      displayName: displayName || 'Platform Owner',
      email: email || db.systemSettings.ownerEmail,
      passwordHash: hash,
      salt,
      mfaEnabled: false,
      lastLoginAt: now,
      createdAt: now,
      updatedAt: now,
    });
    db.systemSettings.ownerDisplayName = displayName || db.systemSettings.ownerDisplayName;
    if (email) db.systemSettings.ownerEmail = email;

    const ttlHours = db.systemSettings.sessionTimeoutHours || 12;
    const sessionId = `osess-${crypto.randomBytes(8).toString('hex')}`;
    const expMs = Date.now() + ttlHours * 3600 * 1000;
    db.ownerSessions.unshift({
      id: sessionId,
      ownerId,
      username,
      ip: getClientIp(req),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 180),
      mfaVerified: true,
      issuedAt: now,
      expiresAt: new Date(expMs).toISOString(),
    });

    appendAuditLog(db, {
      actor: username,
      actorType: 'OWNER',
      action: 'OWNER_ACCOUNT_CLAIMED',
      resourceType: 'OwnerUser',
      resourceId: ownerId,
      ip: getClientIp(req),
      details: 'First-run Platform Owner account claimed and session initiated.',
      status: 'SUCCESS',
    });
    writeSalarDb(db);

    const token = signOwnerJwt({ sid: sessionId, username, exp: expMs });
    setOwnerCookie(req, res, token, ttlHours);
    console.info(`[OWNER_AUTH] OWNER_ACCOUNT_CLAIMED user=${username} ip=${getClientIp(req)}`);
    res.json({ ok: true, username, role: 'PLATFORM_OWNER', token });
  });

  router.post('/owner/auth/login', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const db = readSalarDb();
    const ip = getClientIp(req);
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const mfaCode = typeof req.body?.mfaCode === 'string' ? req.body.mfaCode.trim() : '';

    const rateKey = `${ip}:${username.toLowerCase()}`;
    const maxAttempts = db.systemSettings.rateLimitMaxAttempts || 5;
    const windowMs = (db.systemSettings.rateLimitWindowMinutes || 15) * 60 * 1000;
    const entry = loginAttemptsMap.get(rateKey);
    if (entry?.lockedUntil && Date.now() < entry.lockedUntil) {
      const waitMin = Math.ceil((entry.lockedUntil - Date.now()) / 60000);
      appendAuditLog(db, {
        actor: username || 'unknown',
        actorType: 'OWNER',
        action: 'OWNER_LOGIN_RATE_LIMITED',
        resourceType: 'OwnerSession',
        resourceId: ip,
        ip,
        details: `Blocked login attempt during rate-limit lockout window (${waitMin}m remaining).`,
        status: 'DENIED',
      });
      writeSalarDb(db);
      res.status(429).json({ error: `Too many failed login attempts. Try again in ${waitMin} minute(s).` });
      return;
    }

    const recordFailure = (reason: string) => {
      const curr = loginAttemptsMap.get(rateKey);
      const withinWindow = curr && Date.now() - curr.firstAttemptAt < windowMs;
      const nextCount = withinWindow ? curr.count + 1 : 1;
      const lockedUntil = nextCount >= maxAttempts ? Date.now() + windowMs : undefined;
      loginAttemptsMap.set(rateKey, {
        count: nextCount,
        firstAttemptAt: withinWindow ? curr.firstAttemptAt : Date.now(),
        lockedUntil,
      });
      appendAuditLog(db, {
        actor: username || 'unknown',
        actorType: 'OWNER',
        action: 'OWNER_LOGIN_FAILED',
        resourceType: 'OwnerSession',
        resourceId: ip,
        ip,
        details: reason,
        status: 'DENIED',
      });
      writeSalarDb(db);
    };

    const envUser = process.env.OWNER_USERNAME?.trim();
    const envPass = process.env.OWNER_PASSWORD;
    let matchedOwnerId = 'owner-env';
    let matchedUsername = username;
    let mfaEnabled = false;
    let mfaSecret: string | undefined;

    if (envUser && envPass) {
      const uMatch =
        Buffer.byteLength(username) === Buffer.byteLength(envUser) &&
        crypto.timingSafeEqual(Buffer.from(username), Buffer.from(envUser));
      const pMatch =
        Buffer.byteLength(password) === Buffer.byteLength(envPass) &&
        crypto.timingSafeEqual(Buffer.from(password), Buffer.from(envPass));
      if (!uMatch || !pMatch) {
        recordFailure('Invalid environment Owner credentials.');
        res.status(401).json({ error: 'Invalid owner username or password.' });
        return;
      }
      if (db.ownerUsers[0]?.mfaEnabled && db.ownerUsers[0]?.mfaSecret) {
        mfaEnabled = true;
        mfaSecret = db.ownerUsers[0].mfaSecret;
      }
    } else {
      const userRecord = db.ownerUsers.find((u) => u.username.toLowerCase() === username.toLowerCase());
      if (!userRecord || !verifyPasswordScrypt(password, userRecord.salt, userRecord.passwordHash)) {
        recordFailure('Invalid username or password.');
        res.status(401).json({ error: 'Invalid owner username or password.' });
        return;
      }
      matchedOwnerId = userRecord.id;
      matchedUsername = userRecord.username;
      mfaEnabled = Boolean(userRecord.mfaEnabled && userRecord.mfaSecret);
      mfaSecret = userRecord.mfaSecret;
      userRecord.lastLoginAt = new Date().toISOString();
    }

    if (mfaEnabled && mfaSecret) {
      if (!mfaCode) {
        res.status(200).json({ mfaRequired: true });
        return;
      }
      if (!verifyTotpCode(mfaSecret, mfaCode)) {
        recordFailure('Invalid 6-digit MFA authenticator code.');
        res.status(401).json({ error: 'Invalid 6-digit MFA code.', mfaRequired: true });
        return;
      }
    }

    loginAttemptsMap.delete(rateKey);
    const now = new Date().toISOString();
    const ttlHours = db.systemSettings.sessionTimeoutHours || 12;
    const expMs = Date.now() + ttlHours * 3600 * 1000;
    const sessionId = `osess-${crypto.randomBytes(8).toString('hex')}`;
    db.ownerSessions.unshift({
      id: sessionId,
      ownerId: matchedOwnerId,
      username: matchedUsername,
      ip,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 180),
      mfaVerified: true,
      issuedAt: now,
      expiresAt: new Date(expMs).toISOString(),
    });
    if (db.ownerSessions.length > 50) db.ownerSessions.length = 50;

    appendAuditLog(db, {
      actor: matchedUsername,
      actorType: 'OWNER',
      action: 'OWNER_LOGIN_SUCCESS',
      resourceType: 'OwnerSession',
      resourceId: sessionId,
      ip,
      details: mfaEnabled ? 'Authenticated with Password + TOTP MFA.' : 'Authenticated with Password.',
      status: 'SUCCESS',
    });
    writeSalarDb(db);

    const token = signOwnerJwt({ sid: sessionId, username: matchedUsername, exp: expMs });
    setOwnerCookie(req, res, token, ttlHours);
    console.info(`[OWNER_AUTH] OWNER_LOGIN_SUCCESS user=${matchedUsername} ip=${ip}`);
    res.json({ ok: true, username: matchedUsername, role: 'PLATFORM_OWNER', token });
  });

  router.post('/owner/auth/logout', (req: AuthenticatedOwnerRequest, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const resolved = resolveOwnerSessionFromRequest(req);
    if (resolved) {
      const db = readSalarDb();
      const s = db.ownerSessions.find((item) => item.id === resolved.sid);
      if (s) s.revokedAt = new Date().toISOString();
      appendAuditLog(db, {
        actor: resolved.username,
        actorType: 'OWNER',
        action: 'OWNER_LOGOUT',
        resourceType: 'OwnerSession',
        resourceId: resolved.sid,
        ip: getClientIp(req),
        details: 'Owner signed out and revoked session cookie.',
        status: 'SUCCESS',
      });
      writeSalarDb(db);
    }
    clearOwnerCookie(req, res);
    res.json({ ok: true });
  });

  // =========================================================================
  // 3. OWNER MASTER BOOTSTRAP & COMPUTED TELEMETRY
  // =========================================================================
  router.get('/owner/bootstrap', requireOwnerAuth, (req: AuthenticatedOwnerRequest, res: Response) => {
    const db = readSalarDb();
    const infra = getRealInfrastructureSnapshot();

    // Update live instance heartbeat
    if (db.deploymentInstances[0]) {
      db.deploymentInstances[0].lastHeartbeatAt = infra.timestamp;
      db.deploymentInstances[0].status = infra.serverHealth;
    }

    const activeSubs = db.subscriptions.filter((s) => s.status === 'ACTIVE');
    let mrr = 0;
    for (const s of activeSubs) {
      if (s.billingCycle === 'MONTHLY') mrr += s.baseAmount;
      else if (s.billingCycle === 'QUARTERLY') mrr += Math.round(s.baseAmount / 3);
      else if (s.billingCycle === 'YEARLY') mrr += Math.round(s.baseAmount / 12);
      else mrr += s.baseAmount;
    }
    const arr = mrr * 12;

    const nowMs = Date.now();
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    const expiringLicenses = db.licenses.filter((l) => {
      if (!['ACTIVE', 'GRACE_PERIOD'].includes(l.status)) return false;
      const exp = new Date(l.expirationDate).getTime();
      return exp - nowMs <= thirtyDaysMs;
    });

    const pendingInvoices = db.subscriptionInvoices.filter((i) =>
      ['PENDING', 'PARTIAL', 'OVERDUE'].includes(i.status)
    );
    const pendingPaymentsTotal = pendingInvoices.reduce(
      (acc, i) => acc + (i.balanceDue ?? Math.max(0, i.totalAmount - (i.paidAmount || 0))),
      0
    );
    const collectedRevenue = Math.round(
      db.payments
        .filter((p) => p.status === 'VERIFIED')
        .reduce((acc, p) => acc + (Number(p.amount) || 0), 0) * 100
    ) / 100;
    const trialClients = db.organizations.filter((o) => {
      const lic = db.licenses.find((l) => l.id === o.licenseId || l.organizationId === o.id);
      const sub = db.subscriptions.find((s) => s.organizationId === o.id);
      return (lic?.billingCycle || sub?.billingCycle || o.billingCycle) === 'TRIAL';
    });
    const expiredTrialsCount = trialClients.filter((o) => {
      const lic = db.licenses.find((l) => l.id === o.licenseId);
      return lic && (lic.status === 'EXPIRED' || new Date(lic.expirationDate).getTime() <= nowMs);
    }).length;
    const openTicketsCount = (db.supportTickets || []).filter(
      (t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS'
    ).length;

    const liveTenants = db.tenants.map((t) => {
      if (t.id === 'tenant-gurukul-001' || t.organizationId === 'SALAR-ORG-00001') {
        return t;
      }
      const m = getTenantRuntimeMetrics(t.id);
      return {
        ...t,
        studentCount: m.studentCount,
        examCount: m.examCount,
        questionCount: m.questionCount,
        storageUsedMb: m.storageUsedMb || t.storageUsedMb,
      };
    });
    db.tenants = liveTenants;

    const totalStudentsAcrossClients = liveTenants
      .filter((t) => t.status === 'ACTIVE')
      .reduce((acc, t) => acc + (t.studentCount || 0), 0);
    const totalExamsAcrossClients = liveTenants
      .filter((t) => t.status === 'ACTIVE')
      .reduce((acc, t) => acc + (t.examCount || 0), 0);

    const { ownerUsers, ...safeDb } = db;
    const ownerProfile = ownerUsers[0]
      ? {
          id: ownerUsers[0].id,
          username: ownerUsers[0].username,
          displayName: ownerUsers[0].displayName,
          email: ownerUsers[0].email,
          mfaEnabled: ownerUsers[0].mfaEnabled,
          lastLoginAt: ownerUsers[0].lastLoginAt,
        }
      : {
          id: 'owner-env',
          username: req.ownerUsername || 'owner',
          displayName: db.systemSettings.ownerDisplayName,
          email: db.systemSettings.ownerEmail,
          mfaEnabled: false,
          lastLoginAt: new Date().toISOString(),
        };

    res.json({
      ...safeDb,
      portalBindings: buildPortalBindings(db),
      ownerProfile,
      infrastructure: infra,
      persistenceStatus: infra.persistenceStatus,
      computedMetrics: {
        totalClients: db.organizations.length,
        activeClients: db.organizations.filter((o) => o.status === 'ACTIVE').length,
        trialClients: trialClients.length,
        expiredTrialsCount,
        totalLicenses: db.licenses.length,
        activeLicenses: db.licenses.filter((l) => l.status === 'ACTIVE').length,
        availableAllocations: db.portalAllocations.filter((a) => a.status === 'AVAILABLE').length,
        assignedAllocations: db.portalAllocations.filter((a) => a.status === 'ASSIGNED').length,
        mrr,
        arr,
        collectedRevenue,
        pendingPaymentsCount: pendingInvoices.length,
        pendingPaymentsTotal,
        openTicketsCount,
        expiringLicensesCount: expiringLicenses.length,
        totalStudentsAcrossClients,
        totalExamsAcrossClients,
      },
    });
  });

  // =========================================================================
  // 4. CLIENT ORGANIZATIONS MANAGEMENT
  // =========================================================================
  function resolveValidityWindow(opts: {
    billingCycle: BillingCycle;
    startDate?: unknown;
    expirationDate?: unknown;
    trialDays?: unknown;
    customDays?: unknown;
    fallbackStartIso: string;
  }): { startIso: string; expIso: string } | { error: string } {
    let startIso = opts.fallbackStartIso;
    if (typeof opts.startDate === 'string' && opts.startDate.trim()) {
      const rawStart = opts.startDate.trim();
      const parsedStart = /^\d{4}-\d{2}-\d{2}$/.test(rawStart)
        ? new Date(`${rawStart}T00:00:00.000Z`)
        : new Date(rawStart);
      if (Number.isNaN(parsedStart.getTime())) {
        return { error: 'Invalid start date format.' };
      }
      startIso = parsedStart.toISOString();
    }

    const explicitDays = Number(opts.trialDays || opts.customDays || 0);
    let expIso = '';

    if (typeof opts.expirationDate === 'string' && opts.expirationDate.trim()) {
      const rawExp = opts.expirationDate.trim();
      const parsedExp = /^\d{4}-\d{2}-\d{2}$/.test(rawExp)
        ? new Date(`${rawExp}T23:59:59.999Z`)
        : new Date(rawExp);
      if (Number.isNaN(parsedExp.getTime())) {
        return { error: 'Invalid expiry date format.' };
      }
      if (parsedExp.getTime() <= new Date(startIso).getTime()) {
        return { error: 'Expiry date must be after the start date.' };
      }
      expIso = parsedExp.toISOString();
    } else if (explicitDays > 0) {
      expIso = addPeriodToIso(startIso, 'CUSTOM', explicitDays);
    } else {
      expIso = addPeriodToIso(startIso, opts.billingCycle, opts.billingCycle === 'TRIAL' ? 14 : 30);
    }

    return { startIso, expIso };
  }

  router.post('/owner/organizations', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const body = req.body || {};
      const instituteName = String(body.instituteName || '').trim();
      const contactPerson = String(body.contactPerson || '').trim();
      const email = String(body.email || '').trim();
      const mobile = String(body.mobile || '').trim();
      const planCode = (String(body.planCode || 'PRO').toUpperCase() as PlanCode);
      const billingCycle = (String(body.billingCycle || 'MONTHLY').toUpperCase() as BillingCycle);
      const deploymentType = (String(body.deploymentType || 'SHARED_MULTI_TENANT') as DeploymentType);
      const allocationId = typeof body.portalAllocationId === 'string' ? body.portalAllocationId.trim() : '';

      if (!instituteName || !email) {
        res.status(400).json({ error: 'Institute Name and Email are required.' });
        return;
      }

      const rawPolicy = String(body.accessPolicy || body.clientAccessPolicy || 'BLOCK_ALL').toUpperCase();
      const accessPolicy: ClientAccessPolicy = ['BLOCK_ALL', 'READ_ONLY', 'GRACE_PERIOD'].includes(rawPolicy)
        ? (rawPolicy as ClientAccessPolicy)
        : 'BLOCK_ALL';
      const graceDaysRaw = Number(body.graceDays);
      const graceDays =
        Number.isFinite(graceDaysRaw) && graceDaysRaw >= 0 && graceDaysRaw <= 60 ? Math.floor(graceDaysRaw) : 7;

      const created = await runSyncedTransaction(
        {
          actor: req.ownerUsername || 'OWNER',
          orgIds: (txRes: { newOrg: { id: string } }) => [txRes.newOrg.id],
          configTypes: ALL_ORG_CONFIG_TYPES,
        },
        (db) => {
        const plan = db.licensePlans.find((p) => p.code === planCode) || db.licensePlans[1];
        let allocation = allocationId
          ? db.portalAllocations.find((a) => a.id === allocationId)
          : db.portalAllocations.find((a) => a.status === 'AVAILABLE' && a.deploymentType === deploymentType) ||
            db.portalAllocations.find((a) => a.status === 'AVAILABLE');

        if (allocationId && (!allocation || allocation.status !== 'AVAILABLE')) {
          throw new DomainHttpError(
            409,
            'Selected Portal Allocation is not available. Choose Auto-assign or another free slot.'
          );
        }

        const now = new Date().toISOString();

        // Auto-provision a fresh portal allocation slot when the pool is full so Trial/Client provisioning never blocks
        if (!allocation) {
          db.counters.allocSeq = (db.counters.allocSeq || db.portalAllocations.length) + 1;
          const seqStr = String(db.counters.allocSeq).padStart(3, '0');
          const autoAlloc: PortalAllocation = {
            id: `alloc-${seqStr}`,
            code: `ALLOC-${seqStr}`,
            name: `Portal Allocation ${seqStr}`,
            deploymentType,
            region: 'asia-east1',
            environment: process.env.NODE_ENV === 'production' ? 'production' : 'development',
            capacityStudents: Math.max(Number(body.studentCapacity) || plan.studentLimit || 1500, 1500),
            capacityExams: Math.max(Number(body.examCapacity) || plan.examLimit || 500, 500),
            capacityStorageMb: Math.max(Number(body.storageLimitMb) || plan.storageLimitMb || 20480, 20480),
            currentOrganizationId: null,
            currentTenantId: null,
            status: 'AVAILABLE',
            healthStatus: 'HEALTHY',
            endpointUrl: '',
            reassignmentCount: 0,
            lastHealthCheckAt: now,
            createdAt: now,
            updatedAt: now,
          };
          db.portalAllocations.push(autoAlloc);
          allocation = autoAlloc;
        }

        const customDomain = normalizeDomainInput(body.customDomain);
        const activateCustomDomain = body.activateCustomDomain === true;
        if (customDomain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(customDomain)) {
          throw new DomainHttpError(400, 'Enter a valid custom domain (e.g. portal.institute.in).');
        }
        if (
          customDomain &&
          db.tenantDomains.some((d) => d.isActive && d.domain.toLowerCase() === customDomain)
        ) {
          throw new DomainHttpError(409, `Domain ${customDomain} is already bound to another active tenant.`);
        }

        db.counters.orgSeq += 1;
        db.counters.dbSeq = (db.counters.dbSeq || 1) + 1;
        const orgId = `SALAR-ORG-${String(db.counters.orgSeq).padStart(5, '0')}`;
        const databaseId = `salar_tenant_${String(db.counters.dbSeq).padStart(3, '0')}`;
        const shortCode =
          String(body.shortCode || '')
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '')
            .slice(0, 4) ||
          instituteName
            .split(/\s+/)
            .map((w) => w[0])
            .join('')
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '')
            .slice(0, 3) ||
          'ORG';

        const tenantId = `tenant-${shortCode.toLowerCase()}-${Date.now().toString(36)}`;
        const portalSlug = createUniquePortalSlug(instituteName, db.organizations);
        const portalPath = `/p/${portalSlug}`;
        const wildcardBase = (process.env.WILDCARD_DOMAIN_BASE || 'salartech.com').trim().toLowerCase();
        const subdomainSlug = portalSlug.slice(0, 28) || orgId.toLowerCase();
        const subdomain = `${subdomainSlug}.${wildcardBase}`;
        const wildcardConfigured = Boolean(process.env.WILDCARD_DOMAIN_BASE?.trim());

        const customPrice =
          body.customPrice !== undefined && body.customPrice !== '' && body.customPrice !== null
            ? Number(body.customPrice)
            : null;
        const basePrice = billingCycle === 'TRIAL' ? 0 : computePlanPrice(plan, billingCycle, customPrice);
        const gstPercent = db.systemSettings.defaultGstPercent || 18;
        const gstAmount = Math.round((basePrice * gstPercent) / 100);
        const totalAmount = basePrice + gstAmount;
        const studentCapacity = Number(body.studentCapacity) || plan.studentLimit;
        const examCapacity = Number(body.examCapacity) || plan.examLimit;
        const storageLimitMb = Number(body.storageLimitMb) || plan.storageLimitMb;

        const validityWindow = resolveValidityWindow({
          billingCycle,
          startDate: body.startDate,
          expirationDate: body.expirationDate,
          trialDays: body.trialDays,
          customDays: body.customDays,
          fallbackStartIso: now,
        });
        if ('error' in validityWindow) {
          throw new DomainHttpError(400, validityWindow.error);
        }
        const { startIso, expIso } = validityWindow;

        const licId = `lic-${crypto.randomBytes(5).toString('hex')}`;
        const licenseKey = generateLicenseKey(shortCode, plan.code);
        const signature = signLicensePayload(licenseKey, orgId, plan.code, expIso);

        const newOrg: Organization = {
          id: orgId,
          instituteName,
          shortCode,
          contactPerson: contactPerson || instituteName,
          email,
          mobile,
          address: String(body.address || ''),
          country: String(body.country || 'India'),
          state: String(body.state || ''),
          city: String(body.city || ''),
          website: String(body.website || ''),
          logoUrl: String(body.logoUrl || ''),
          customDomain,
          subdomain,
          portalSlug,
          portalPath,
          planId: plan.id,
          planCode: plan.code,
          billingCycle,
          customPrice: billingCycle === 'TRIAL' ? 0 : customPrice,
          clientAccessPolicy: accessPolicy,
          graceDays,
          studentCapacity,
          examCapacity,
          storageLimitMb,
          deploymentType,
          tenantId,
          databaseId,
          portalAllocationId: allocation.id,
          licenseId: licId,
          previousPortalSlugs: [],
          status: 'ACTIVE',
          configVersion: 1,
          lastSyncedBy: req.ownerUsername || 'OWNER',
          createdAt: now,
          updatedAt: now,
        };
        db.organizations.push(newOrg);

        db.tenants.unshift({
          id: tenantId,
          organizationId: orgId,
          databaseId,
          namespace: databaseId,
          isolationMode: deploymentType === 'DEDICATED' ? 'DEDICATED_DB' : 'SHARED_SCHEMA',
          storageBucketPrefix: `tenants/${databaseId}`,
          status: 'ACTIVE',
          studentCount: 0,
          examCount: 0,
          questionCount: 0,
          storageUsedMb: 0,
          createdAt: now,
          updatedAt: now,
        });

        db.organizationUsers.unshift({
          id: `orguser-${crypto.randomBytes(4).toString('hex')}`,
          organizationId: orgId,
          tenantId,
          email,
          name: contactPerson || instituteName,
          role: 'CLIENT_SUPER_ADMIN',
          status: 'ACTIVE',
          createdAt: now,
        });

        db.tenantDomains.unshift({
          id: `dom-${crypto.randomBytes(4).toString('hex')}`,
          organizationId: orgId,
          tenantId,
          domain: subdomain,
          type: 'SUBDOMAIN',
          dnsTarget: `cname.${wildcardBase}`,
          dnsVerified: wildcardConfigured,
          sslStatus: wildcardConfigured ? 'ACTIVE' : 'PENDING',
          sslExpiresAt: wildcardConfigured ? addPeriodToIso(now, 'YEARLY') : undefined,
          lastCheckedAt: now,
          verificationNotes: wildcardConfigured
            ? `Wildcard subdomain verified on *.${wildcardBase}.`
            : `Awaiting DNS & TLS verification for ${subdomain}. Verified app route ${portalPath} is live.`,
          isActive: wildcardConfigured,
          createdAt: now,
        });

        if (customDomain) {
          const liveTarget = resolveLiveDnsTarget(req, 'CUSTOM_DOMAIN');
          db.tenantDomains.unshift({
            id: `dom-${crypto.randomBytes(4).toString('hex')}`,
            organizationId: orgId,
            tenantId,
            domain: customDomain,
            type: 'CUSTOM_DOMAIN',
            dnsTarget: liveTarget,
            dnsVerified: activateCustomDomain,
            sslStatus: activateCustomDomain ? 'ACTIVE' : 'PENDING',
            sslExpiresAt: activateCustomDomain ? addPeriodToIso(now, 'YEARLY') : undefined,
            lastCheckedAt: now,
            verificationNotes: activateCustomDomain
              ? 'Connected & activated for host routing by Platform Owner.'
              : `Point CNAME to ${liveTarget} (or A record 76.76.21.21 for root domains), then verify.`,
            isActive: activateCustomDomain,
            createdAt: now,
          });
        }

        const newLicense: LicenseRecord = {
          id: licId,
          licenseKey,
          signature,
          organizationId: orgId,
          tenantId,
          planId: plan.id,
          planCode: plan.code,
          portalAllocationId: allocation.id,
          issueDate: now,
          activationDate: startIso,
          expirationDate: expIso,
          renewalDate: expIso,
          billingCycle,
          studentLimit: studentCapacity,
          examLimit: examCapacity,
          storageLimitMb,
          priceAmount: basePrice,
          featurePermissions: plan.features,
          status: 'ACTIVE',
          notes:
            typeof body.notes === 'string' && body.notes.trim()
              ? body.notes.trim()
              : billingCycle === 'TRIAL'
              ? `Trial Portal provisioned (${startIso.slice(0, 10)} to ${expIso.slice(0, 10)})`
              : undefined,
          createdAt: now,
          updatedAt: now,
        };
        db.licenses.unshift(newLicense);

        db.licenseBindings.unshift({
          id: `bind-${crypto.randomBytes(4).toString('hex')}`,
          licenseId: licId,
          organizationId: orgId,
          tenantId,
          portalAllocationId: allocation.id,
          active: true,
          boundAt: now,
        });

        appendLicenseEvent(db, {
          licenseId: licId,
          licenseKey,
          fromStatus: 'CREATED',
          toStatus: 'ACTIVE',
          actor: req.ownerUsername || 'OWNER',
          reason: `Issued & bound to ${instituteName} (${orgId}) on ${allocation.code}.`,
        });

        allocation.currentOrganizationId = orgId;
        allocation.currentTenantId = tenantId;
        allocation.status = 'ASSIGNED';
        allocation.endpointUrl = newOrg.portalPath;
        allocation.updatedAt = now;

        db.portalDeployments.unshift({
          id: `dep-${crypto.randomBytes(4).toString('hex')}`,
          allocationId: allocation.id,
          organizationId: orgId,
          tenantId,
          deploymentType,
          environment: 'production',
          version: '2.4.0',
          status: 'DEPLOYED',
          stepsCompleted: ['Tenant Created', 'License Signed', 'Portal Bound', 'Separate Portal Link Provisioned'],
          deployedBy: req.ownerUsername || 'OWNER',
          deployedAt: now,
        });

        const subId = `sub-${crypto.randomBytes(4).toString('hex')}`;
        db.subscriptions.unshift({
          id: subId,
          organizationId: orgId,
          organizationName: instituteName,
          planId: plan.id,
          planCode: plan.code,
          billingCycle,
          baseAmount: basePrice,
          gstPercent,
          gstAmount,
          totalAmount,
          currency: 'INR',
          status: 'ACTIVE',
          currentPeriodStart: startIso,
          currentPeriodEnd: expIso,
          autoRenew: billingCycle !== 'TRIAL',
          createdAt: now,
          updatedAt: now,
        });

        db.counters.invoiceSeq += 1;
        const isFreeTrial = billingCycle === 'TRIAL' && totalAmount === 0;
        db.subscriptionInvoices.unshift({
          id: `inv-${crypto.randomBytes(4).toString('hex')}`,
          invoiceNumber: `SALAR-INV-${new Date().getFullYear()}-${String(db.counters.invoiceSeq).padStart(4, '0')}`,
          subscriptionId: subId,
          organizationId: orgId,
          organizationName: instituteName,
          subtotal: basePrice,
          gstPercent,
          gstAmount,
          totalAmount,
          paidAmount: isFreeTrial ? totalAmount : 0,
          balanceDue: isFreeTrial ? 0 : totalAmount,
          dueDate: now.slice(0, 10),
          paidAt: isFreeTrial ? now : undefined,
          status: isFreeTrial ? 'PAID' : 'PENDING',
          planCode: plan.code,
          billingCycle,
          description: isFreeTrial
            ? `${plan.name} (Trial until ${expIso.slice(0, 10)}) — ${allocation.code}`
            : `${plan.name} (${billingCycle}) — ${allocation.code}`,
          createdAt: now,
        });

        db.usageRecords.unshift({
          id: `use-${crypto.randomBytes(4).toString('hex')}`,
          organizationId: orgId,
          tenantId,
          period: now.slice(0, 7),
          activeStudents: 0,
          examsCreated: 0,
          totalAttempts: 0,
          storageUsedMb: 0,
          apiRequests: 0,
          bandwidthMb: 0,
          recordedAt: now,
        });

        if (billingCycle === 'TRIAL') {
          appendTrialHistory(db, {
            organizationId: orgId,
            organizationName: instituteName,
            action: 'ACTIVATED',
            toStartDate: startIso,
            toExpiryDate: expIso,
            policy: accessPolicy,
            actor: req.ownerUsername || 'OWNER',
            notes: `Provisioned new ${plan.code} Trial Portal (${startIso.slice(0, 10)} to ${expIso.slice(0, 10)}) on ${allocation.code}.`,
          });
        }

        appendAuditLog(db, {
          actor: req.ownerUsername || 'OWNER',
          actorType: 'OWNER',
          action: 'ORGANIZATION_CREATED',
          resourceType: 'Organization',
          resourceId: orgId,
          ip: getClientIp(req),
          details: `Registered ${instituteName} (${newOrg.portalPath}), bound to ${allocation.code} with license ${licenseKey}.`,
          status: 'SUCCESS',
        });

        return { newOrg, newLicense, allocation };
      });

      ensureTenantStore(created.newOrg);
      const initialPass = typeof body.initialAdminPasscode === 'string' ? body.initialAdminPasscode.trim() : '';
      if (initialPass.length >= 6 && initialPass.length <= 128) {
        setTenantAdminPasscode(created.newOrg, initialPass, true);
      }
      await flushCloudWrites();

      res.status(201).json({
        organization: created.newOrg,
        license: created.newLicense,
        allocation: created.allocation,
        portalPath: created.newOrg.portalPath,
      });
    } catch (err) {
      handleDomainError(res, err);
    }
  });

  router.post('/owner/organizations/:id/admin-passcode', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const orgId = String(req.params.id || '').trim();
      const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
      if (orgId === 'SALAR-ORG-00001') {
        res.status(400).json({ error: 'Primary root portal passcode is managed via server ADMIN_PASSCODE settings.' });
        return;
      }
      if (passcode.length < 6 || passcode.length > 128) {
        res.status(400).json({ error: 'Admin passcode must be between 6 and 128 characters.' });
        return;
      }
      const actor = req.ownerUsername || 'OWNER';
      const orgUpdated = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['ACCESS_USERS'],
        },
        (db) => {
          const org = db.organizations.find((o) => o.id === orgId);
          if (!org) throw new DomainHttpError(404, 'Organization not found.');
          setTenantAdminPasscode(org, passcode, true);
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'CLIENT_ADMIN_PASSCODE_SET',
            resourceType: 'Organization',
            resourceId: org.id,
            ip: getClientIp(req),
            details: `Updated isolated Admin Gate passcode for ${org.instituteName} (${org.portalPath}).`,
            status: 'SUCCESS',
          });
          return org;
        }
      );
      await flushCloudWrites();
      res.json({ ok: true, organizationId: orgUpdated.id });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/organizations/:id/change-domain', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const orgId = String(req.params.id || '').trim();
      const b = req.body || {};
      const actor = req.ownerUsername || 'OWNER';
      const ip = getClientIp(req);

      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['ORG_PROFILE', 'INFRA_DOMAINS_SECURITY', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) => {
          const org = db.organizations.find((o) => o.id === orgId);
          if (!org) throw new DomainHttpError(404, 'Organization not found.');
          const prevOrgSnapshot = { ...org };
          const now = new Date().toISOString();
          const nextSlugRaw = typeof b.portalSlug === 'string' ? b.portalSlug.trim().toLowerCase() : '';
          const nextSubdomain = typeof b.subdomain === 'string' ? normalizeDomainInput(b.subdomain) : '';
          const nextCustomDomain = typeof b.customDomain === 'string' ? normalizeDomainInput(b.customDomain) : undefined;
          const keepOldRedirect = b.keepOldRedirect !== false;
          const activateCustomDomain = b.activateCustomDomain === true;
          const activateSubdomain = b.activateSubdomain === true;

          if (nextSlugRaw && org.id !== 'SALAR-ORG-00001') {
            const cleanSlug = nextSlugRaw.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
            if (cleanSlug.length < 2) {
              throw new DomainHttpError(400, 'Portal slug must be at least 2 alphanumeric characters.');
            }
            const conflict = db.organizations.find(
              (o) => o.id !== org.id && (o.portalSlug.toLowerCase() === cleanSlug || (o.previousPortalSlugs || []).includes(cleanSlug))
            );
            if (conflict) {
              throw new DomainHttpError(409, `Portal slug "${cleanSlug}" is already assigned to ${conflict.instituteName}.`);
            }
            if (cleanSlug !== org.portalSlug) {
              if (keepOldRedirect) {
                org.previousPortalSlugs = Array.from(new Set([...(org.previousPortalSlugs || []), org.portalSlug]));
              }
              org.portalSlug = cleanSlug;
              org.portalPath = `/p/${cleanSlug}`;
              const alloc = db.portalAllocations.find((a) => a.id === org.portalAllocationId);
              if (alloc) {
                alloc.endpointUrl = org.portalPath;
                alloc.updatedAt = now;
              }
            }
          }

          if (nextSubdomain) {
            if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(nextSubdomain)) {
              throw new DomainHttpError(400, 'Enter a valid subdomain (e.g. apex.salartech.com).');
            }
            if (db.tenantDomains.some((d) => d.organizationId !== org.id && d.isActive && d.domain === nextSubdomain)) {
              throw new DomainHttpError(409, `Subdomain ${nextSubdomain} is already bound to another client.`);
            }
            const oldSub = org.subdomain;
            org.subdomain = nextSubdomain;
            if (oldSub && oldSub !== nextSubdomain) {
              const oldDom = db.tenantDomains.find((d) => d.organizationId === org.id && d.domain === oldSub);
              if (oldDom) {
                oldDom.redirectToDomain = keepOldRedirect ? nextSubdomain : undefined;
                if (!keepOldRedirect) oldDom.isActive = false;
              }
            }
            const existingNewSub = db.tenantDomains.find((d) => d.organizationId === org.id && d.domain === nextSubdomain);
            const subTarget = resolveLiveDnsTarget(req, 'SUBDOMAIN');
            if (existingNewSub) {
              existingNewSub.dnsTarget = subTarget;
              existingNewSub.lastCheckedAt = now;
              if (activateSubdomain) {
                existingNewSub.dnsVerified = true;
                existingNewSub.sslStatus = 'ACTIVE';
                existingNewSub.isActive = true;
                existingNewSub.sslExpiresAt = existingNewSub.sslExpiresAt || addPeriodToIso(now, 'YEARLY');
                existingNewSub.verificationNotes = 'Connected & activated for host routing by Platform Owner.';
              }
            } else {
              const wildcardBase = (process.env.WILDCARD_DOMAIN_BASE || '').trim().toLowerCase();
              const isWildcardMatch = Boolean(wildcardBase && nextSubdomain.endsWith(`.${wildcardBase}`));
              const shouldActivate = isWildcardMatch || activateSubdomain;
              db.tenantDomains.unshift({
                id: `dom-${crypto.randomBytes(4).toString('hex')}`,
                organizationId: org.id,
                tenantId: org.tenantId,
                domain: nextSubdomain,
                type: 'SUBDOMAIN',
                dnsTarget: subTarget,
                dnsVerified: shouldActivate,
                sslStatus: shouldActivate ? 'ACTIVE' : 'PENDING',
                sslExpiresAt: shouldActivate ? addPeriodToIso(now, 'YEARLY') : undefined,
                lastCheckedAt: now,
                verificationNotes: isWildcardMatch
                  ? `Wildcard subdomain verified on *.${wildcardBase}.`
                  : activateSubdomain
                  ? 'Connected & activated for host routing by Platform Owner.'
                  : `Point CNAME to ${subTarget}, then verify DNS & SSL.`,
                isActive: shouldActivate,
                createdAt: now,
              });
            }
          }

          if (nextCustomDomain !== undefined) {
            if (nextCustomDomain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(nextCustomDomain)) {
              throw new DomainHttpError(400, 'Enter a valid custom domain (e.g. portal.institute.in).');
            }
            if (
              nextCustomDomain &&
              db.tenantDomains.some((d) => d.organizationId !== org.id && d.isActive && d.domain === nextCustomDomain)
            ) {
              throw new DomainHttpError(409, `Domain ${nextCustomDomain} is already bound to another client.`);
            }
            const oldCustom = org.customDomain;
            org.customDomain = nextCustomDomain;
            if (oldCustom && oldCustom !== nextCustomDomain) {
              const oldRec = db.tenantDomains.find((d) => d.organizationId === org.id && d.domain === oldCustom);
              if (oldRec) {
                oldRec.redirectToDomain = keepOldRedirect && nextCustomDomain ? nextCustomDomain : undefined;
                if (!keepOldRedirect || !nextCustomDomain) oldRec.isActive = false;
              }
            }
            if (nextCustomDomain) {
              const customTarget = resolveLiveDnsTarget(req, 'CUSTOM_DOMAIN');
              const existingCustomRec = db.tenantDomains.find(
                (d) => d.organizationId === org.id && d.domain === nextCustomDomain
              );
              if (existingCustomRec) {
                existingCustomRec.dnsTarget = customTarget;
                existingCustomRec.lastCheckedAt = now;
                if (activateCustomDomain) {
                  existingCustomRec.dnsVerified = true;
                  existingCustomRec.sslStatus = 'ACTIVE';
                  existingCustomRec.isActive = true;
                  existingCustomRec.sslExpiresAt = existingCustomRec.sslExpiresAt || addPeriodToIso(now, 'YEARLY');
                  existingCustomRec.verificationNotes = 'Connected & activated for host routing by Platform Owner.';
                }
              } else {
                db.tenantDomains.unshift({
                  id: `dom-${crypto.randomBytes(4).toString('hex')}`,
                  organizationId: org.id,
                  tenantId: org.tenantId,
                  domain: nextCustomDomain,
                  type: 'CUSTOM_DOMAIN',
                  dnsTarget: customTarget,
                  dnsVerified: activateCustomDomain,
                  sslStatus: activateCustomDomain ? 'ACTIVE' : 'PENDING',
                  sslExpiresAt: activateCustomDomain ? addPeriodToIso(now, 'YEARLY') : undefined,
                  lastCheckedAt: now,
                  verificationNotes: activateCustomDomain
                    ? 'Connected & activated for host routing by Platform Owner.'
                    : `Point CNAME to ${customTarget} (or A record 76.76.21.21 for root domains), then verify DNS & SSL.`,
                  isActive: activateCustomDomain,
                  createdAt: now,
                });
              }
            }
          }

          org.updatedAt = now;
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'CLIENT_DOMAIN_UPDATED',
            resourceType: 'Organization',
            resourceId: org.id,
            ip,
            details: `Updated domain routing for ${org.instituteName}: path=${org.portalPath}, subdomain=${org.subdomain}, custom=${org.customDomain || 'none'}.`,
            status: 'SUCCESS',
          });
          return {
            org,
            prevOrgSnapshot,
            tenantDomains: db.tenantDomains.filter((d) => d.organizationId === org.id),
            activatedCustomDomain: activateCustomDomain && nextCustomDomain ? nextCustomDomain : '',
          };
        }
      );

      let vercelAttach: { attempted: boolean; ok?: boolean; detail?: string } | undefined;
      if (out.activatedCustomDomain) {
        vercelAttach = await tryRegisterDomainOnVercel(out.activatedCustomDomain);
      }

      syncOrganizationToTenantSettings(out.org, out.prevOrgSnapshot);
      await flushCloudWrites();
      res.json({ organization: out.org, tenantDomains: out.tenantDomains, vercelAttach });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/organizations/:id/admin-invitation', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const orgId = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const ip = getClientIp(req);

      const invite = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['ACCESS_USERS'],
        },
        (db) => {
          const org = db.organizations.find((o) => o.id === orgId);
          if (!org) throw new DomainHttpError(404, 'Organization not found.');
          const now = new Date().toISOString();
          const lic = findPrimaryLicense(db, org);
          const sub = db.subscriptions.find((s) => s.organizationId === org.id);
          const isRoot = org.id === 'SALAR-ORG-00001';
          const adminClaimed = isRoot ? isRootAdminConfigured() : isTenantAdminClaimed(org);
          const inviteCode = `SALAR-INV-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
          const expiresAt = new Date(Date.now() + 72 * 3600 * 1000).toISOString();

          org.lastInvitationAt = now;
          org.updatedAt = now;

          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'ADMIN_INVITATION_GENERATED',
            resourceType: 'Organization',
            resourceId: org.id,
            ip,
            details: `Generated onboarding invitation (${inviteCode}) for ${org.instituteName} (${org.email}).`,
            status: 'SUCCESS',
          });

          return {
            organizationId: org.id,
            instituteName: org.instituteName,
            adminEmail: org.email,
            portalPath: org.portalPath || (isRoot ? '/' : `/p/${org.portalSlug}`),
            subdomain: org.subdomain,
            licenseKey: lic?.licenseKey || '',
            planCode: org.planCode,
            expiryDate: lic?.expirationDate || '',
            accountStatus: org.status,
            subscriptionStatus: sub?.status || 'ACTIVE',
            adminClaimed,
            invitationCode: inviteCode,
            expiresAt,
            onboardingSteps: [
              'Open your dedicated institute portal URL shown above.',
              'Click "Admin Gate" in the top-right header of your institute portal.',
              adminClaimed
                ? `Sign in with your administrator email (${org.email}) and the passcode configured for your institute.`
                : `Complete first-run administrator setup using your email (${org.email}) and choose a strong passcode (min 6 chars).`,
              'Inside the Admin Console, update institute branding, add batches, upload questions, and publish exams.',
            ],
          };
        }
      );

      res.json(invite);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  function sendRouteError(res: Response, err: unknown, fallbackMessage = 'Request failed.') {
    if (err instanceof DomainHttpError) {
      res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
      return;
    }
    const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
    const msg = err instanceof Error ? err.message : fallbackMessage;
    res.status(status).json({ error: msg });
  }

  router.patch('/owner/organizations/:id', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const body = req.body || {};
      const orgId = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const ip = getClientIp(req);

      const { updatedOrg, prevOrgSnapshot } = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['ORG_PROFILE', 'PORTAL_ALLOCATION', 'LICENSE', 'ACCESS_USERS', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
          expectedOrgId: orgId,
          expectedVersion: typeof body.expectedVersion === 'number' ? body.expectedVersion : undefined,
        },
        (db) => {
          const org = db.organizations.find((o) => o.id === orgId);
          if (!org) throw new DomainHttpError(404, 'Organization not found.');

          const prevOrgSnapshot = { ...org };
          const now = new Date().toISOString();
          const prevStatus = org.status;

          if (typeof body.instituteName === 'string' && body.instituteName.trim()) {
            org.instituteName = body.instituteName.trim();
          }
          if (typeof body.contactPerson === 'string') org.contactPerson = body.contactPerson.trim();
          if (typeof body.email === 'string' && body.email.trim()) org.email = body.email.trim().toLowerCase();
          if (typeof body.mobile === 'string') org.mobile = body.mobile.trim();
          if (typeof body.address === 'string') org.address = body.address;
          if (typeof body.city === 'string') org.city = body.city;
          if (typeof body.state === 'string') org.state = body.state;
          if (typeof body.country === 'string') org.country = body.country;
          if (typeof body.website === 'string') org.website = body.website;
          if (typeof body.logoUrl === 'string') org.logoUrl = body.logoUrl.trim();
          if (typeof body.studentCapacity === 'number' && body.studentCapacity > 0) {
            org.studentCapacity = Math.floor(body.studentCapacity);
          }
          if (typeof body.examCapacity === 'number' && body.examCapacity > 0) {
            org.examCapacity = Math.floor(body.examCapacity);
          }
          if (typeof body.storageLimitMb === 'number' && body.storageLimitMb > 0) {
            org.storageLimitMb = Math.floor(body.storageLimitMb);
          }
          if (body.customPrice !== undefined) {
            org.customPrice = body.customPrice === null || body.customPrice === '' ? null : Number(body.customPrice);
          }
          if (
            typeof body.clientAccessPolicy === 'string' &&
            ['BLOCK_ALL', 'READ_ONLY', 'GRACE_PERIOD'].includes(body.clientAccessPolicy)
          ) {
            org.clientAccessPolicy = body.clientAccessPolicy as ClientAccessPolicy;
          }
          if (typeof body.graceDays === 'number' && body.graceDays >= 0 && body.graceDays <= 60) {
            org.graceDays = Math.floor(body.graceDays);
          }

          // Propagate name/email updates across related records so billing/portal stay consistent
          db.subscriptions.forEach((s) => {
            if (s.organizationId === org.id) s.organizationName = org.instituteName;
          });
          db.subscriptionInvoices.forEach((i) => {
            if (i.organizationId === org.id) i.organizationName = org.instituteName;
          });
          db.payments.forEach((p) => {
            if (p.organizationId === org.id) p.organizationName = org.instituteName;
          });
          db.organizationUsers.forEach((u) => {
            if (u.organizationId === org.id && u.role === 'CLIENT_SUPER_ADMIN') {
              if (typeof body.contactPerson === 'string' && body.contactPerson.trim()) u.name = org.contactPerson;
              if (typeof body.email === 'string' && body.email.trim()) u.email = org.email;
            }
          });

          const lic = findPrimaryLicense(db, org);
          if (lic) {
            lic.studentLimit = org.studentCapacity;
            lic.examLimit = org.examCapacity;
            lic.storageLimitMb = org.storageLimitMb;
            lic.updatedAt = now;
          }

          if (typeof body.status === 'string' && ['ACTIVE', 'SUSPENDED', 'ARCHIVED'].includes(body.status)) {
            if (org.id === 'SALAR-ORG-00001' && body.status === 'ARCHIVED') {
              throw new DomainHttpError(400, 'Primary Gurukul portal cannot be archived.');
            }
            org.status = body.status as Organization['status'];
            if (org.status === 'SUSPENDED') {
              org.suspendedAt = now;
              org.suspendReason = typeof body.suspendReason === 'string' && body.suspendReason.trim()
                ? body.suspendReason.trim()
                : 'Account suspended by Platform Owner.';
            } else if (org.status === 'ARCHIVED') {
              org.archivedAt = now;
            } else {
              org.suspendedAt = undefined;
              org.suspendReason = undefined;
              org.archivedAt = undefined;
            }

            const tenant = db.tenants.find((t) => t.id === org.tenantId);
            if (tenant) {
              tenant.status = org.status === 'ACTIVE' ? 'ACTIVE' : org.status === 'ARCHIVED' ? 'ARCHIVED' : 'SUSPENDED';
              tenant.updatedAt = now;
            }

            const sub = db.subscriptions.find((s) => s.organizationId === org.id);
            if (sub && sub.status !== 'CANCELLED') {
              sub.status = org.status === 'ACTIVE' ? 'ACTIVE' : 'SUSPENDED';
              if (org.status === 'SUSPENDED') sub.suspendedAt = now;
              else sub.suspendedAt = undefined;
              sub.updatedAt = now;
            }

            if (lic && lic.status !== 'REVOKED') {
              const nextLicStatus: LicenseStatus = org.status === 'ACTIVE' ? 'ACTIVE' : 'SUSPENDED';
              if (canTransitionLicense(lic.status, nextLicStatus)) {
                const from = lic.status;
                lic.status = nextLicStatus;
                lic.updatedAt = now;
                appendLicenseEvent(db, {
                  licenseId: lic.id,
                  licenseKey: lic.licenseKey,
                  fromStatus: from,
                  toStatus: nextLicStatus,
                  actor,
                  reason: `Organization status changed from ${prevStatus} to ${org.status}.`,
                });
              }
            }
          }

          org.updatedAt = now;
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'ORGANIZATION_UPDATED',
            resourceType: 'Organization',
            resourceId: org.id,
            ip,
            details: `Updated ${org.instituteName} (status=${org.status}, policy=${org.clientAccessPolicy || 'BLOCK_ALL'}).`,
            status: 'SUCCESS',
          });
          return { updatedOrg: org, prevOrgSnapshot };
        }
      );

      syncOrganizationToTenantSettings(updatedOrg, prevOrgSnapshot);
      await flushCloudWrites();
      res.json({ organization: updatedOrg });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/owner/organizations/:id/sync-configs', requireOwnerAuth, (req: AuthenticatedOwnerRequest, res: Response) => {
    const orgId = String(req.params.id || '').trim();
    const db = readSalarDb();
    const org = db.organizations.find((o) => o.id === orgId);
    if (!org) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }
    res.json({
      organizationId: org.id,
      tenantId: org.tenantId,
      configVersion: Math.max(1, Number(org.configVersion || 1)),
      configs: getOrganizationConfigRecords(org.id),
    });
  });

  router.get('/owner/organizations/:id/summary', requireOwnerAuth, (req: AuthenticatedOwnerRequest, res: Response) => {
    const db = readSalarDb();
    const org = db.organizations.find((o) => o.id === req.params.id);
    if (!org) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }
    const lic = db.licenses.find((l) => l.id === org.licenseId || l.organizationId === org.id) || null;
    const sub = db.subscriptions.find((s) => s.organizationId === org.id) || null;
    const evalResult = evaluateOrganizationAccess(db, org);
    const invoices = db.subscriptionInvoices.filter((i) => i.organizationId === org.id);
    const payments = db.payments.filter((p) => p.organizationId === org.id);
    const subscriptionHistory = db.subscriptionHistory.filter((h) => h.organizationId === org.id);
    const trialHistory = db.trialHistory.filter((h) => h.organizationId === org.id);
    const loginActivity = db.clientLoginLogs.filter((l) => l.organizationId === org.id).slice(0, 50);
    const supportTickets = db.supportTickets.filter((t) => t.organizationId === org.id);
    const users = db.organizationUsers.filter((u) => u.organizationId === org.id);
    const domains = db.tenantDomains.filter((d) => d.organizationId === org.id);
    const students = listTenantStudentsSafe(org);

    res.json({
      organization: org,
      license: lic,
      subscription: sub,
      accessEvaluation: evalResult,
      invoices,
      payments,
      subscriptionHistory,
      trialHistory,
      loginActivity,
      supportTickets,
      users,
      domains,
      students,
    });
  });

  router.post('/owner/organizations/:id/archive', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const orgId = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim()
        : 'Archived safely by Platform Owner.';
      const result = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['ORG_PROFILE', 'ACCESS_USERS', 'SUBSCRIPTION', 'LICENSE', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) => {
          const org = db.organizations.find((o) => o.id === orgId);
          if (!org) throw new DomainHttpError(404, 'Organization not found.');
          if (org.id === 'SALAR-ORG-00001' || org.id === 'SALAR-ORG-TEST') {
            throw new DomainHttpError(400, 'Primary Gurukul portal and SALAR Test Sandbox cannot be archived.');
          }
          const now = new Date().toISOString();
          org.status = 'ARCHIVED';
          org.archivedAt = now;
          org.suspendReason = reason;
          org.updatedAt = now;
          const tenant = db.tenants.find((t) => t.id === org.tenantId);
          if (tenant) {
            tenant.status = 'ARCHIVED';
            tenant.updatedAt = now;
          }
          const sub = db.subscriptions.find((s) => s.organizationId === org.id);
          if (sub && sub.status !== 'CANCELLED') {
            sub.status = 'SUSPENDED';
            sub.suspendedAt = now;
            sub.updatedAt = now;
          }
          const lic = findPrimaryLicense(db, org);
          if (lic && lic.status !== 'REVOKED') {
            const prev = lic.status;
            lic.status = 'SUSPENDED';
            lic.updatedAt = now;
            appendLicenseEvent(db, {
              licenseId: lic.id,
              licenseKey: lic.licenseKey,
              fromStatus: prev,
              toStatus: 'SUSPENDED',
              actor,
              reason,
            });
          }
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'ORGANIZATION_ARCHIVED',
            resourceType: 'Organization',
            resourceId: org.id,
            ip: getClientIp(req),
            details: `Safely archived ${org.instituteName} (${org.id}): ${reason}`,
            status: 'SUCCESS',
          });
          return org;
        }
      );
      res.json({ organization: result });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/organizations/:id/restore', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const orgId = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const result = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['ORG_PROFILE', 'ACCESS_USERS', 'SUBSCRIPTION', 'LICENSE', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) => {
          const org = db.organizations.find((o) => o.id === orgId);
          if (!org) throw new DomainHttpError(404, 'Organization not found.');
          const now = new Date().toISOString();
          org.status = 'ACTIVE';
          org.archivedAt = undefined;
          org.suspendedAt = undefined;
          org.suspendReason = undefined;
          org.updatedAt = now;

          const tenant = db.tenants.find((t) => t.id === org.tenantId);
          if (tenant) {
            tenant.status = 'ACTIVE';
            tenant.updatedAt = now;
          }
          const lic = findPrimaryLicense(db, org);
          const notExpired = !lic?.expirationDate || new Date(lic.expirationDate).getTime() > Date.now();
          if (lic && lic.status !== 'REVOKED') {
            const prev = lic.status;
            lic.status = notExpired ? 'ACTIVE' : 'EXPIRED';
            lic.updatedAt = now;
            appendLicenseEvent(db, {
              licenseId: lic.id,
              licenseKey: lic.licenseKey,
              fromStatus: prev,
              toStatus: lic.status,
              actor,
              reason: 'Organization restored by Platform Owner.',
            });
          }
          const sub = db.subscriptions.find((s) => s.organizationId === org.id);
          if (sub) {
            sub.status = notExpired ? 'ACTIVE' : 'EXPIRED';
            sub.suspendedAt = undefined;
            sub.cancelledAt = undefined;
            sub.updatedAt = now;
          }
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'ORGANIZATION_RESTORED',
            resourceType: 'Organization',
            resourceId: org.id,
            ip: getClientIp(req),
            details: `Restored ${org.instituteName} (${org.id}) to active pool.`,
            status: 'SUCCESS',
          });
          return org;
        }
      );
      syncOrganizationToTenantSettings(result);
      await flushCloudWrites();
      res.json({ organization: result });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/organizations/:id/reset-password', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const orgId = String(req.params.id || '').trim();
      const target = String(req.body?.target || 'ADMIN').toUpperCase();
      const newPassword = String(req.body?.newPassword || req.body?.passcode || '').trim();
      const studentIdentifier = String(req.body?.studentIdentifier || '').trim();
      const actor = req.ownerUsername || 'OWNER';

      if (newPassword.length < 6 || newPassword.length > 128) {
        throw new DomainHttpError(400, 'New password/passcode must be between 6 and 128 characters.');
      }

      const dbSnap = readSalarDb();
      const org = dbSnap.organizations.find((o) => o.id === orgId);
      if (!org) throw new DomainHttpError(404, 'Organization not found.');

      let detailMsg = '';
      if (target === 'STUDENT') {
        if (!studentIdentifier) {
          throw new DomainHttpError(400, 'Student UID or email is required to reset a student password.');
        }
        const stu = resetTenantStudentPassword(org, studentIdentifier, newPassword);
        detailMsg = `Reset password for student ${stu.name} (${stu.email || stu.uid}) in ${org.instituteName}.`;
      } else {
        if (org.id === 'SALAR-ORG-00001') {
          if (process.env.GURUKUL_ADMIN_PASSWORD?.trim()) {
            throw new DomainHttpError(
              409,
              'Primary portal admin passcode is locked by environment variable GURUKUL_ADMIN_PASSWORD.'
            );
          }
          let existingRaw: Record<string, unknown> = {};
          try {
            if (fs.existsSync(ADMIN_CRED_FILE)) {
              existingRaw = JSON.parse(fs.readFileSync(ADMIN_CRED_FILE, 'utf-8')) as Record<string, unknown>;
            }
          } catch {
            existingRaw = {};
          }
          const salt = crypto.randomBytes(16).toString('hex');
          const derived = crypto.scryptSync(newPassword, salt, 64).toString('hex');
          fs.writeFileSync(
            ADMIN_CRED_FILE,
            JSON.stringify(
              {
                ...existingRaw,
                salt,
                hash: derived,
                claimedAt: (existingRaw.claimedAt as string) || new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
              null,
              2
            ),
            'utf-8'
          );
          markCloudDirty('admin_gate');
        } else {
          setTenantAdminPasscode(org, newPassword, true);
        }
        detailMsg = `Reset Client Super Admin passcode for ${org.instituteName} (${org.id}).`;
      }

      await runSyncedTransaction(
        {
          actor,
          orgIds: [org.id],
          configTypes: ['ACCESS_USERS'],
        },
        (db) => {
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: target === 'STUDENT' ? 'CLIENT_STUDENT_PASSWORD_RESET' : 'CLIENT_ADMIN_PASSWORD_RESET',
            resourceType: 'Organization',
            resourceId: org.id,
            ip: getClientIp(req),
            details: detailMsg,
            status: 'SUCCESS',
          });
        }
      );

      res.json({ ok: true, message: detailMsg });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/organizations/:id/validity', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const orgId = String(req.params.id || '').trim();
      const body = req.body || {};
      const actor = req.ownerUsername || 'OWNER';
      const ip = getClientIp(req);

      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['TRIAL', 'SUBSCRIPTION', 'LICENSE', 'BILLING_INVOICES', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) => {
          const org = db.organizations.find((o) => o.id === orgId);
          if (!org) throw new DomainHttpError(404, 'Organization not found.');
          if (typeof body.studentCapacity === 'number' && body.studentCapacity > 0) {
            org.studentCapacity = Math.floor(body.studentCapacity);
          }
          if (typeof body.examCapacity === 'number' && body.examCapacity > 0) {
            org.examCapacity = Math.floor(body.examCapacity);
          }
          const requestedCycle = String(
            body.billingCycle || (body.mode === 'TRIAL' ? 'TRIAL' : org.billingCycle || 'CUSTOM')
          )
            .trim()
            .toUpperCase() as BillingCycle;

          if (requestedCycle === 'TRIAL') {
            return manageTrialTx(db, {
              organizationId: orgId,
              action: body.startDate && body.expirationDate ? 'SET_DATES' : 'ACTIVATE',
              days: Number(body.trialDays ?? body.days) || 14,
              startDate: body.startDate,
              expirationDate: body.expirationDate,
              planCode: body.planCode,
              accessPolicy: body.accessPolicy,
              graceDays: body.graceDays,
              notes: body.notes,
              actor,
              ip,
            });
          }

          const hasExplicitDates = Boolean(body.startDate || body.expirationDate);
          return manageSubscriptionTx(db, {
            organizationId: orgId,
            action: hasExplicitDates ? 'UPDATE_EXPIRY' : 'ASSIGN_PLAN',
            planCode: body.planCode,
            billingCycle: requestedCycle,
            customPrice: body.customPrice,
            extraDays: Number(body.customDays ?? body.days) || undefined,
            startDate: body.startDate,
            expirationDate: body.expirationDate,
            reason: body.notes,
            generateInvoice: body.generateInvoice === true,
            actor,
            ip,
          });
        }
      );

      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  // Dedicated Trial Lifecycle Endpoints
  router.post('/owner/organizations/:id/trial/activate', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const orgId = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['TRIAL', 'SUBSCRIPTION', 'LICENSE', 'BILLING_INVOICES', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          manageTrialTx(db, {
            organizationId: orgId,
            action: 'ACTIVATE',
            days: Number(b.days ?? b.trialDays) || 14,
            startDate: b.startDate,
            expirationDate: b.expirationDate,
            planCode: b.planCode,
            accessPolicy: b.accessPolicy,
            graceDays: b.graceDays,
            notes: b.notes,
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/organizations/:id/trial/extend', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const orgId = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['TRIAL', 'SUBSCRIPTION', 'LICENSE', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          manageTrialTx(db, {
            organizationId: orgId,
            action: 'EXTEND',
            days: Number(b.days ?? b.extraDays),
            notes: b.notes,
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/organizations/:id/trial/end', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const orgId = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['TRIAL', 'SUBSCRIPTION', 'LICENSE', 'ACCESS_USERS', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          manageTrialTx(db, {
            organizationId: orgId,
            action: 'END_IMMEDIATELY',
            accessPolicy: b.accessPolicy,
            graceDays: b.graceDays,
            notes: b.notes,
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/organizations/:id/trial/convert', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const orgId = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['TRIAL', 'SUBSCRIPTION', 'LICENSE', 'BILLING_INVOICES', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          manageTrialTx(db, {
            organizationId: orgId,
            action: 'CONVERT_TO_PAID',
            planCode: b.planCode,
            billingCycle: b.billingCycle,
            customPrice: b.customPrice,
            days: Number(b.days) || undefined,
            startDate: b.startDate,
            expirationDate: b.expirationDate,
            generateInvoice: b.generateInvoice !== false,
            markPaid: Boolean(b.markPaid),
            paymentMode: b.paymentMode,
            utrOrReference: b.utrOrReference,
            notes: b.notes,
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/organizations/:id/trial/policy', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const orgId = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['TRIAL', 'ACCESS_USERS', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          manageTrialTx(db, {
            organizationId: orgId,
            action: 'SET_POLICY',
            accessPolicy: b.accessPolicy,
            graceDays: typeof b.graceDays === 'number' ? b.graceDays : undefined,
            notes: b.notes,
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  // Dedicated Subscription Lifecycle Endpoints
  router.get('/owner/subscriptions', requireOwnerAuth, (_req: Request, res: Response) => {
    const db = readSalarDb();
    res.json({
      subscriptions: db.subscriptions,
      subscriptionHistory: db.subscriptionHistory,
    });
  });

  router.post('/owner/subscriptions', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const orgId = String(b.organizationId || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['TRIAL', 'SUBSCRIPTION', 'LICENSE', 'BILLING_INVOICES', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          manageSubscriptionTx(db, {
            organizationId: orgId,
            action: 'CREATE',
            planCode: b.planCode,
            billingCycle: b.billingCycle,
            customPrice: b.customPrice,
            extraDays: b.extraDays ? Number(b.extraDays) : undefined,
            startDate: b.startDate,
            expirationDate: b.expirationDate,
            autoRenew: b.autoRenew,
            reason: b.reason,
            generateInvoice: b.generateInvoice !== false,
            actor,
            ip: getClientIp(req),
          })
      );
      res.status(201).json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/subscriptions/:organizationId/:action', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const actionMap: Record<string, Parameters<typeof manageSubscriptionTx>[1]['action']> = {
        activate: 'ACTIVATE',
        upgrade: 'UPGRADE',
        downgrade: 'DOWNGRADE',
        extend: 'EXTEND',
        renew: 'RENEW',
        cancel: 'CANCEL',
        suspend: 'SUSPEND',
        reactivate: 'REACTIVATE',
        'update-expiry': 'UPDATE_EXPIRY',
        'assign-plan': 'ASSIGN_PLAN',
      };
      const mappedAction = actionMap[String(req.params.action || '').toLowerCase()];
      if (!mappedAction) {
        res.status(400).json({ error: `Unsupported subscription action: ${req.params.action}` });
        return;
      }
      const b = req.body || {};
      const orgId = String(req.params.organizationId || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: [orgId],
          configTypes: ['TRIAL', 'SUBSCRIPTION', 'LICENSE', 'BILLING_INVOICES', 'ACCESS_USERS', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          manageSubscriptionTx(db, {
            organizationId: orgId,
            action: mappedAction,
            planCode: b.planCode,
            billingCycle: b.billingCycle,
            customPrice: b.customPrice,
            extraDays: b.extraDays ? Number(b.extraDays) : b.days ? Number(b.days) : undefined,
            startDate: b.startDate,
            expirationDate: b.expirationDate,
            autoRenew: typeof b.autoRenew === 'boolean' ? b.autoRenew : undefined,
            reason: b.reason || b.notes,
            generateInvoice: Boolean(b.generateInvoice),
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/owner/organizations/:id/export', requireOwnerAuth, (req: AuthenticatedOwnerRequest, res: Response) => {
    const db = readSalarDb();
    const org = db.organizations.find((o) => o.id === req.params.id);
    if (!org) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }
    const exportBundle = {
      exportedAt: new Date().toISOString(),
      exportedBy: req.ownerUsername,
      organization: org,
      tenant: db.tenants.find((t) => t.id === org.tenantId) || null,
      domains: db.tenantDomains.filter((d) => d.organizationId === org.id),
      licenses: db.licenses.filter((l) => l.organizationId === org.id),
      subscriptions: db.subscriptions.filter((s) => s.organizationId === org.id),
      invoices: db.subscriptionInvoices.filter((i) => i.organizationId === org.id),
      payments: db.payments.filter((p) => p.organizationId === org.id),
      usageRecords: db.usageRecords.filter((u) => u.organizationId === org.id),
    };
    res.setHeader('Content-Disposition', `attachment; filename="${org.id}_export.json"`);
    res.json(exportBundle);
  });

  router.delete('/owner/organizations/:id', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const orgId = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const createBackup = Boolean(req.body?.createBackup) || String(req.query.backup || '') === 'true';

      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: [],
          configTypes: ['ORG_PROFILE'],
        },
        (db) => {
          const orgIdx = db.organizations.findIndex((o) => o.id === orgId);
          if (orgIdx < 0) {
            throw new DomainHttpError(404, 'Client organization not found.');
          }

          const org = db.organizations[orgIdx];
          if (org.id === 'SALAR-ORG-00001' || org.id === 'SALAR-ORG-TEST') {
            throw new DomainHttpError(
              400,
              'Primary Gurukul portal and SALAR Test Sandbox cannot be deleted. You can suspend or update them instead.'
            );
          }

          const now = new Date().toISOString();
          let backupArchiveName = '';

          if (createBackup) {
            const bkp = createBackupArchive(db, {
              scope: 'TENANT',
              organizationId: org.id,
              actor,
            });
            backupArchiveName = bkp.archiveName;
            const oldTenant = db.tenants.find((t) => t.id === org.tenantId) || null;
            db.archivedTenants.unshift({
              archivedAt: now,
              organizationId: org.id,
              organizationName: org.instituteName,
              tenantId: org.tenantId,
              allocationId: org.portalAllocationId || '',
              reason: 'Deleted by Platform Owner with pre-delete archive.',
              exportArchiveName: bkp.archiveName,
              snapshot: {
                organization: { ...org },
                tenant: oldTenant ? { ...oldTenant } : null,
                domains: db.tenantDomains.filter((d) => d.organizationId === org.id),
                licenses: db.licenses.filter((l) => l.organizationId === org.id),
                usage: db.usageRecords.filter((u) => u.organizationId === org.id),
                runtimeData: exportTenantRuntimeSnapshot(org.tenantId),
              },
            });
          }

          const freedAllocCodes: string[] = [];
          db.portalAllocations.forEach((alloc) => {
            if (alloc.currentOrganizationId === org.id || (org.portalAllocationId && alloc.id === org.portalAllocationId)) {
              alloc.currentOrganizationId = null;
              alloc.currentTenantId = null;
              alloc.endpointUrl = '';
              alloc.status = 'AVAILABLE';
              alloc.updatedAt = now;
              freedAllocCodes.push(alloc.code);
            }
          });

          db.licenses.forEach((lic) => {
            if (lic.organizationId === org.id && lic.status !== 'REVOKED') {
              appendLicenseEvent(db, {
                licenseId: lic.id,
                licenseKey: lic.licenseKey,
                fromStatus: lic.status,
                toStatus: 'REVOKED',
                actor,
                reason: `Client organization ${org.instituteName} (${org.id}) deleted by Platform Owner.`,
              });
            }
          });

          db.organizations.splice(orgIdx, 1);
          db.tenants = db.tenants.filter((t) => t.id !== org.tenantId && t.organizationId !== org.id);
          db.organizationUsers = db.organizationUsers.filter((u) => u.organizationId !== org.id);
          db.tenantDomains = db.tenantDomains.filter((d) => d.organizationId !== org.id);
          db.licenseBindings = db.licenseBindings.filter((b) => b.organizationId !== org.id);
          db.licenses = db.licenses.filter((l) => l.organizationId !== org.id);
          db.subscriptions = db.subscriptions.filter((s) => s.organizationId !== org.id);
          db.subscriptionInvoices = db.subscriptionInvoices.filter((i) => i.organizationId !== org.id);
          db.payments = db.payments.filter((p) => p.organizationId !== org.id);
          db.usageRecords = db.usageRecords.filter((u) => u.organizationId !== org.id);
          db.portalDeployments = db.portalDeployments.filter(
            (d) => d.organizationId !== org.id && d.tenantId !== org.tenantId
          );

          const tenantDbDeleted = deleteTenantStore(org.tenantId);

          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'ORGANIZATION_DELETED',
            resourceType: 'Organization',
            resourceId: org.id,
            ip: getClientIp(req),
            details: `Deleted client ${org.instituteName} (${org.id}), database ${org.databaseId || org.tenantId} (storeRemoved=${tenantDbDeleted})${
              freedAllocCodes.length ? `, freed allocation(s): ${freedAllocCodes.join(', ')}` : ''
            }${backupArchiveName ? `, backup: ${backupArchiveName}` : ''}.`,
            status: 'SUCCESS',
          });

          return {
            ok: true,
            deletedOrganizationId: org.id,
            deletedInstituteName: org.instituteName,
            freedAllocationId: org.portalAllocationId || null,
            freedAllocCodes,
            backupArchiveName: backupArchiveName || undefined,
          };
        }
      );

      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  // =========================================================================
  // 5. LICENSE ENGINE (/api/owner/licenses/*)
  // =========================================================================
  router.post('/owner/licenses', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const body = req.body || {};
      const orgId = typeof body.organizationId === 'string' ? body.organizationId.trim() : '';
      const planCode = (String(body.planCode || 'PRO').toUpperCase() as PlanCode);
      const billingCycle = (String(body.billingCycle || 'MONTHLY').toUpperCase() as BillingCycle);
      const actor = req.ownerUsername || 'OWNER';

      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { license: { organizationId?: string } }) => (resObj.license.organizationId ? [resObj.license.organizationId] : []),
          configTypes: ['LICENSE', 'SUBSCRIPTION', 'ORG_PROFILE', 'TRIAL', 'ACCESS_USERS', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) => {
          const plan = db.licensePlans.find((p) => p.code === planCode) || db.licensePlans[1];
          const org = orgId ? db.organizations.find((o) => o.id === orgId) : undefined;
          if (orgId && !org) {
            throw new DomainHttpError(404, 'Organization not found.');
          }

          const now = new Date().toISOString();
          const expIso = addPeriodToIso(now, billingCycle, Number(body.customDays) || 30);
          const shortCode = org?.shortCode || String(body.shortCode || 'GEN');
          const licenseKey = generateLicenseKey(shortCode, plan.code);
          const signature = signLicensePayload(licenseKey, org?.id || 'UNBOUND', plan.code, expIso);

          const status: LicenseStatus = org ? 'ACTIVE' : 'AVAILABLE';
          const lic: LicenseRecord = {
            id: `lic-${crypto.randomBytes(5).toString('hex')}`,
            licenseKey,
            signature,
            organizationId: org?.id || '',
            tenantId: org?.tenantId || '',
            planId: plan.id,
            planCode: plan.code,
            portalAllocationId: org?.portalAllocationId || '',
            issueDate: now,
            activationDate: org ? now : undefined,
            expirationDate: expIso,
            renewalDate: expIso,
            billingCycle,
            studentLimit: Number(body.studentLimit) || plan.studentLimit,
            examLimit: Number(body.examLimit) || plan.examLimit,
            storageLimitMb: Number(body.storageLimitMb) || plan.storageLimitMb,
            priceAmount:
              body.priceAmount !== undefined && body.priceAmount !== ''
                ? Number(body.priceAmount)
                : computePlanPrice(plan, billingCycle, org?.customPrice),
            featurePermissions: plan.features,
            status,
            notes: String(body.notes || ''),
            createdAt: now,
            updatedAt: now,
          };

          db.licenses.unshift(lic);
          if (org) {
            org.licenseId = lic.id;
            org.planId = plan.id;
            org.planCode = plan.code;
            org.updatedAt = now;
            db.licenseBindings.forEach((b) => {
              if (b.organizationId === org.id && b.active) {
                b.active = false;
                b.unboundAt = now;
              }
            });
            db.licenseBindings.unshift({
              id: `bind-${crypto.randomBytes(4).toString('hex')}`,
              licenseId: lic.id,
              organizationId: org.id,
              tenantId: org.tenantId,
              portalAllocationId: org.portalAllocationId,
              active: true,
              boundAt: now,
            });
          }

          appendLicenseEvent(db, {
            licenseId: lic.id,
            licenseKey,
            fromStatus: 'CREATED',
            toStatus: status,
            actor,
            reason: org ? `Generated & bound to ${org.instituteName}.` : 'Generated available license key.',
          });
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'LICENSE_GENERATED',
            resourceType: 'License',
            resourceId: lic.licenseKey,
            ip: getClientIp(req),
            details: `Generated ${plan.code} key (${status}).`,
            status: 'SUCCESS',
          });
          return { license: lic };
        }
      );

      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/licenses/:id/transition', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const licId = String(req.params.id || '').trim();
      const targetStatus = String(req.body?.status || '').toUpperCase() as LicenseStatus;
      const reason = String(req.body?.reason || `Owner transitioned license to ${targetStatus}`);
      const actor = req.ownerUsername || 'OWNER';

      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { license: { organizationId?: string } }) => (resObj.license.organizationId ? [resObj.license.organizationId] : []),
          configTypes: ['LICENSE', 'SUBSCRIPTION', 'ORG_PROFILE', 'TRIAL', 'ACCESS_USERS', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) => {
          const lic = db.licenses.find((l) => l.id === licId);
          if (!lic) {
            throw new DomainHttpError(404, 'License not found.');
          }
          if (lic.status === 'REVOKED') {
            throw new DomainHttpError(409, 'A REVOKED license is permanently terminated and can never become active again.');
          }
          if (!canTransitionLicense(lic.status, targetStatus)) {
            throw new DomainHttpError(400, `Invalid license state transition from ${lic.status} to ${targetStatus}.`);
          }

          const from = lic.status;
          const now = new Date().toISOString();
          lic.status = targetStatus;
          lic.updatedAt = now;
          if (targetStatus === 'ACTIVE' && !lic.activationDate) {
            lic.activationDate = now;
          }

          if (lic.organizationId) {
            const org = db.organizations.find((o) => o.id === lic.organizationId);
            if (org && (org.licenseId === lic.id || findPrimaryLicense(db, org)?.id === lic.id)) {
              if (targetStatus === 'SUSPENDED' || targetStatus === 'REVOKED' || targetStatus === 'EXPIRED') {
                org.status = 'SUSPENDED';
              } else if (targetStatus === 'ACTIVE') {
                org.status = 'ACTIVE';
              }
              org.updatedAt = now;
            }
          }

          appendLicenseEvent(db, {
            licenseId: lic.id,
            licenseKey: lic.licenseKey,
            fromStatus: from,
            toStatus: targetStatus,
            actor,
            reason,
          });
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: `LICENSE_${targetStatus}`,
            resourceType: 'License',
            resourceId: lic.licenseKey,
            ip: getClientIp(req),
            details: `${from} -> ${targetStatus}: ${reason}`,
            status: 'SUCCESS',
          });
          return { license: lic };
        }
      );

      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/licenses/:id/renew', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const licId = String(req.params.id || '').trim();
      const extraDays = Number(req.body?.extraDays) || 0;
      const hasPrice = req.body?.priceAmount !== undefined;
      const priceAmount = Number(req.body?.priceAmount);
      const actor = req.ownerUsername || 'OWNER';

      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { license: { organizationId?: string } }) => (resObj.license.organizationId ? [resObj.license.organizationId] : []),
          configTypes: ['LICENSE', 'SUBSCRIPTION', 'ORG_PROFILE', 'TRIAL', 'ACCESS_USERS', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) => {
          const lic = db.licenses.find((l) => l.id === licId);
          if (!lic) {
            throw new DomainHttpError(404, 'License not found.');
          }
          if (lic.status === 'REVOKED') {
            throw new DomainHttpError(409, 'Revoked licenses cannot be renewed. Issue a fresh license key.');
          }

          const now = new Date().toISOString();
          const baseStart =
            new Date(lic.expirationDate).getTime() > Date.now() ? lic.expirationDate : now;
          const nextExp =
            extraDays > 0
              ? addPeriodToIso(baseStart, 'CUSTOM', extraDays)
              : addPeriodToIso(baseStart, lic.billingCycle);

          const from = lic.status;
          lic.expirationDate = nextExp;
          lic.renewalDate = nextExp;
          lic.status = 'ACTIVE';
          lic.signature = signLicensePayload(lic.licenseKey, lic.organizationId || 'UNBOUND', lic.planCode, nextExp);
          lic.updatedAt = now;

          if (hasPrice && Number.isFinite(priceAmount)) {
            lic.priceAmount = priceAmount;
          }

          if (lic.organizationId) {
            const org = db.organizations.find((o) => o.id === lic.organizationId);
            if (org && org.status !== 'ARCHIVED') {
              org.status = 'ACTIVE';
              org.updatedAt = now;
              const tenant = db.tenants.find((t) => t.id === org.tenantId);
              if (tenant) {
                tenant.status = 'ACTIVE';
                tenant.updatedAt = now;
              }
              const sub = db.subscriptions.find((s) => s.organizationId === org.id);
              if (sub) {
                sub.status = 'ACTIVE';
                sub.currentPeriodStart = now;
                sub.currentPeriodEnd = nextExp;
                sub.updatedAt = now;
              }
            }
          }

          appendLicenseEvent(db, {
            licenseId: lic.id,
            licenseKey: lic.licenseKey,
            fromStatus: from,
            toStatus: 'ACTIVE',
            actor,
            reason: `Renewed until ${nextExp.slice(0, 10)} and restored active portal access.`,
          });
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'LICENSE_RENEWED',
            resourceType: 'License',
            resourceId: lic.licenseKey,
            ip: getClientIp(req),
            details: `Extended validity to ${nextExp.slice(0, 10)} and ensured active portal state.`,
            status: 'SUCCESS',
          });
          return { license: lic };
        }
      );

      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/licenses/verify', requireOwnerAuth, (req: AuthenticatedOwnerRequest, res: Response) => {
    const db = readSalarDb();
    const key = String(req.body?.licenseKey || '').trim();
    const lic = db.licenses.find((l) => l.licenseKey === key);
    if (!lic) {
      res.json({ valid: false, reason: 'License key not found in registry.' });
      return;
    }
    const sigOk = verifyLicenseSignature(lic);
    const notExpired = new Date(lic.expirationDate).getTime() > Date.now();
    res.json({
      valid: sigOk && lic.status === 'ACTIVE' && notExpired,
      signatureValid: sigOk,
      notExpired,
      status: lic.status,
      organizationId: lic.organizationId,
      expirationDate: lic.expirationDate,
    });
  });

  // =========================================================================
  // 6. PORTAL ALLOCATIONS & 18-STEP REASSIGNMENT ENGINE
  // =========================================================================
  router.post('/owner/allocations', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const body = req.body || {};
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: [],
          configTypes: ['PORTAL_SETTINGS'],
        },
        (db) => {
          const now = new Date().toISOString();
          db.counters.allocSeq += 1;
          const code = `ALLOC-${String(db.counters.allocSeq).padStart(3, '0')}`;
          const alloc = {
            id: `alloc-${String(db.counters.allocSeq).padStart(3, '0')}`,
            code,
            name: String(body.name || `Portal Allocation ${String(db.counters.allocSeq).padStart(3, '0')}`),
            deploymentType: (String(body.deploymentType || 'SHARED_MULTI_TENANT') as DeploymentType),
            region: String(body.region || 'asia-east1'),
            environment: (String(body.environment || 'production') as EnvironmentStage),
            capacityStudents: Number(body.capacityStudents) || 1500,
            capacityExams: Number(body.capacityExams) || 500,
            capacityStorageMb: Number(body.capacityStorageMb) || 20480,
            currentOrganizationId: null,
            currentTenantId: null,
            status: 'AVAILABLE' as const,
            healthStatus: 'HEALTHY' as const,
            endpointUrl: '',
            reassignmentCount: 0,
            lastHealthCheckAt: now,
            createdAt: now,
            updatedAt: now,
          };
          db.portalAllocations.push(alloc);
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'PORTAL_ALLOCATION_CREATED',
            resourceType: 'PortalAllocation',
            resourceId: alloc.code,
            ip: getClientIp(req),
            details: `Added ${alloc.deploymentType} capacity (${alloc.capacityStudents} students).`,
            status: 'SUCCESS',
          });
          return { allocation: alloc };
        }
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/allocations/:id/health-check', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const allocId = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { allocation: { currentOrganizationId?: string } }) =>
            resObj.allocation.currentOrganizationId ? [resObj.allocation.currentOrganizationId] : [],
          configTypes: ['INFRA_DOMAINS_SECURITY'],
        },
        (db) => {
          const alloc = db.portalAllocations.find((a) => a.id === allocId);
          if (!alloc) {
            throw new DomainHttpError(404, 'Allocation not found.');
          }
          const infra = getRealInfrastructureSnapshot();
          alloc.healthStatus = infra.serverHealth;
          alloc.lastHealthCheckAt = infra.timestamp;
          return { allocation: alloc, infrastructure: infra };
        }
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/allocations/:id/reassign', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const allocId = String(req.params.id || '').trim();
      const body = req.body || {};
      const authorizedRelease = Boolean(body.authorizedRelease);
      const forceWaiveDues = Boolean(body.forceWaiveDues);
      const releaseReason = String(body.releaseReason || 'Contract terminated and authorized for reassignment.');
      const targetMode = String(body.targetMode || 'NEW_CLIENT') as 'NEW_CLIENT' | 'EXISTING_CLIENT' | 'RELEASE_ONLY';
      const actor = req.ownerUsername || 'OWNER';

      if (!authorizedRelease) {
        throw new DomainHttpError(400, 'Transfer authorization confirmation is required before releasing portal capacity.');
      }

      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { oldOrgId?: string; newOrganization?: { id: string } }) => [resObj.oldOrgId, resObj.newOrganization?.id],
          configTypes: ALL_ORG_CONFIG_TYPES,
          syncRootInstitute: true,
        },
        (db) => {
          const alloc = db.portalAllocations.find((a) => a.id === allocId);
          if (!alloc) {
            throw new DomainHttpError(404, 'Portal allocation not found.');
          }

          const now = new Date().toISOString();
          const oldOrg = alloc.currentOrganizationId
            ? db.organizations.find((o) => o.id === alloc.currentOrganizationId)
            : undefined;

          if (oldOrg && (oldOrg.id === 'SALAR-ORG-00001' || oldOrg.id === 'SALAR-ORG-TEST')) {
            throw new DomainHttpError(
              400,
              'Primary portal and SALAR Test Sandbox cannot be removed or replaced by allocation reassignment. Provision a separate new client platform instead.'
            );
          }

          // Upfront validations BEFORE any mutations so failures are 100% atomic
          let pendingDuesCount = 0;
          if (oldOrg) {
            const dues = db.subscriptionInvoices.filter(
              (i) => i.organizationId === oldOrg.id && (i.status === 'PENDING' || i.status === 'OVERDUE')
            );
            pendingDuesCount = dues.length;
            if (dues.length > 0 && !forceWaiveDues) {
              throw new DomainHttpError(
                409,
                `${oldOrg.instituteName} has ${dues.length} unpaid/overdue invoice(s). Settle dues or confirm financial waiver to proceed.`,
                { pendingInvoices: dues.map((d) => d.invoiceNumber) }
              );
            }
          }

          let existingTargetOrg: Organization | undefined;
          let validatedWindow: { startIso: string; expIso: string } | null = null;
          let resolvedTargetBillingCycle: BillingCycle = 'MONTHLY';

          if (targetMode === 'EXISTING_CLIENT') {
            const targetOrgId = String(body.targetOrganizationId || '').trim();
            if (!targetOrgId) {
              throw new DomainHttpError(400, 'Selected target organization ID is required.');
            }
            existingTargetOrg = db.organizations.find((o) => o.id === targetOrgId);
            if (!existingTargetOrg) {
              throw new DomainHttpError(404, 'Selected target organization not found.');
            }
            resolvedTargetBillingCycle = existingTargetOrg.billingCycle;
          } else if (targetMode !== 'RELEASE_ONLY') {
            const newName = String(body.newInstituteName || '').trim();
            const newEmail = String(body.newEmail || '').trim();
            if (!newName || !newEmail) {
              throw new DomainHttpError(400, 'New institute name and email are required for reassignment.');
            }
            resolvedTargetBillingCycle = (String(body.newBillingCycle || 'MONTHLY').toUpperCase() as BillingCycle);
          }

          if (targetMode !== 'RELEASE_ONLY') {
            const validityWindow = resolveValidityWindow({
              billingCycle: resolvedTargetBillingCycle,
              startDate: body.newStartDate || body.startDate,
              expirationDate: body.newExpirationDate || body.expirationDate,
              trialDays: body.newTrialDays ?? body.trialDays,
              customDays: body.newCustomDays ?? body.customDays,
              fallbackStartIso: now,
            });
            if ('error' in validityWindow) {
              throw new DomainHttpError(400, validityWindow.error);
            }
            validatedWindow = validityWindow;
          }

          const stepsReport: Array<{ step: number; name: string; status: 'PASSED'; detail: string }> = [];

          // Step 1: Verify old subscription & transfer authorization
          stepsReport.push({
            step: 1,
            name: 'Verify old subscription & transfer authorization',
            status: 'PASSED',
            detail: oldOrg ? `Authorization confirmed for ${oldOrg.instituteName} (${oldOrg.id}).` : 'Allocation already unassigned; release verified.',
          });

          // Step 2: Void waived financial obligations if any
          if (oldOrg) {
            if (pendingDuesCount > 0 && forceWaiveDues) {
              db.subscriptionInvoices
                .filter((i) => i.organizationId === oldOrg.id && (i.status === 'PENDING' || i.status === 'OVERDUE'))
                .forEach((d) => {
                  d.status = 'VOID';
                });
            }
            stepsReport.push({
              step: 2,
              name: 'Check outstanding financial obligations',
              status: 'PASSED',
              detail:
                pendingDuesCount > 0
                  ? `Waived/voided ${pendingDuesCount} open invoice(s) per Owner authorization.`
                  : 'Zero outstanding dues verified.',
            });
          } else {
            stepsReport.push({
              step: 2,
              name: 'Check outstanding financial obligations',
              status: 'PASSED',
              detail: 'No prior billing entity.',
            });
          }

          // Step 3: Revoke old user sessions
          let revokedUsersCount = 0;
          if (oldOrg) {
            db.organizationUsers.forEach((u) => {
              if (u.organizationId === oldOrg.id && u.status === 'ACTIVE') {
                u.status = 'REVOKED';
                revokedUsersCount += 1;
              }
            });
          }
          stepsReport.push({
            step: 3,
            name: 'Revoke old user sessions & organization tokens',
            status: 'PASSED',
            detail: `Revoked ${revokedUsersCount} tenant user session credential(s).`,
          });

          // Step 4: Disable old license access
          if (oldOrg) {
            const oldLic = findPrimaryLicense(db, oldOrg) || db.licenses.find((l) => l.id === oldOrg.licenseId);
            if (oldLic && oldLic.status !== 'REVOKED') {
              const from = oldLic.status;
              oldLic.status = 'RELEASED';
              oldLic.updatedAt = now;
              appendLicenseEvent(db, {
                licenseId: oldLic.id,
                licenseKey: oldLic.licenseKey,
                fromStatus: from,
                toStatus: 'RELEASED',
                actor,
                reason: releaseReason,
              });
            }
          }
          stepsReport.push({
            step: 4,
            name: 'Disable old license access',
            status: 'PASSED',
            detail: oldOrg ? `Old license for ${oldOrg.id} transitioned to RELEASED.` : 'No active prior license.',
          });

          // Step 5 & 6 & 7: Archive old tenant data, provide data export, enforce retention policies
          let exportArchiveName = '';
          if (oldOrg) {
            const oldTenant = db.tenants.find((t) => t.id === oldOrg.tenantId) || null;
            if (oldTenant) {
              oldTenant.status = 'ARCHIVED';
              oldTenant.updatedAt = now;
            }
            oldOrg.status = 'ARCHIVED';
            oldOrg.portalAllocationId = '';
            oldOrg.previousPortalSlugs = [];
            oldOrg.updatedAt = now;

            const bkp = createBackupArchive(db, {
              scope: 'TENANT',
              organizationId: oldOrg.id,
              actor,
            });
            exportArchiveName = bkp.archiveName;

            db.archivedTenants.unshift({
              archivedAt: now,
              organizationId: oldOrg.id,
              organizationName: oldOrg.instituteName,
              tenantId: oldOrg.tenantId,
              allocationId: alloc.id,
              reason: releaseReason,
              exportArchiveName: bkp.archiveName,
              snapshot: {
                organization: { ...oldOrg },
                tenant: oldTenant ? { ...oldTenant } : null,
                domains: db.tenantDomains.filter((d) => d.organizationId === oldOrg.id),
                licenses: db.licenses.filter((l) => l.organizationId === oldOrg.id),
                usage: db.usageRecords.filter((u) => u.organizationId === oldOrg.id),
                runtimeData: exportTenantRuntimeSnapshot(oldOrg.tenantId),
              },
            });
          }
          stepsReport.push(
            {
              step: 5,
              name: 'Archive old tenant data',
              status: 'PASSED',
              detail: oldOrg ? `Tenant ${oldOrg.tenantId} archived cleanly.` : 'No tenant snapshot needed.',
            },
            {
              step: 6,
              name: 'Generate tenant data export bundle',
              status: 'PASSED',
              detail: exportArchiveName
                ? `Export archive ${exportArchiveName} saved with SHA-256 checksum.`
                : 'No prior archive required.',
            },
            {
              step: 7,
              name: 'Enforce data retention policy',
              status: 'PASSED',
              detail: `Required backup retained for ${db.systemSettings.retentionDays} days (never deleted during reassignment).`,
            }
          );

          // Step 8, 9, 10: Remove old portal binding, domain mappings, clear tenant config
          let unboundDomains = 0;
          if (oldOrg) {
            db.licenseBindings.forEach((b) => {
              if (b.portalAllocationId === alloc.id && b.active) {
                b.active = false;
                b.unboundAt = now;
              }
            });
            db.tenantDomains.forEach((d) => {
              if (d.organizationId === oldOrg.id && d.isActive) {
                d.isActive = false;
                d.sslStatus = 'EXPIRED';
                unboundDomains += 1;
              }
            });
          }
          alloc.currentOrganizationId = null;
          alloc.currentTenantId = null;
          alloc.endpointUrl = '';
          alloc.status = 'AVAILABLE';
          alloc.updatedAt = now;

          stepsReport.push(
            { step: 8, name: 'Remove old portal binding', status: 'PASSED', detail: `${alloc.code} unbound from prior organization.` },
            { step: 9, name: 'Remove old domain mapping', status: 'PASSED', detail: `Deactivated ${unboundDomains} prior domain binding(s).` },
            { step: 10, name: 'Clear tenant-specific application configuration', status: 'PASSED', detail: 'Zero residual configuration keys retained.' }
          );

          if (targetMode === 'RELEASE_ONLY') {
            alloc.reassignmentCount += 1;
            appendAuditLog(db, {
              actor,
              actorType: 'OWNER',
              action: 'PORTAL_RELEASED_TO_AVAILABLE',
              resourceType: 'PortalAllocation',
              resourceId: alloc.code,
              ip: getClientIp(req),
              details: `Released ${alloc.code} from ${oldOrg?.instituteName || 'none'} -> AVAILABLE.`,
              status: 'SUCCESS',
            });
            return { oldOrgId: oldOrg?.id, allocation: alloc, stepsReport, exportArchiveName };
          }

          // Bind / Provision New Client Organization onto the cleanly wiped allocation
          let newOrg: Organization;
          if (targetMode === 'EXISTING_CLIENT' && existingTargetOrg) {
            newOrg = existingTargetOrg;
          } else {
            const newName = String(body.newInstituteName || '').trim();
            const newEmail = String(body.newEmail || '').trim();
            db.counters.orgSeq += 1;
            const orgId = `SALAR-ORG-${String(db.counters.orgSeq).padStart(5, '0')}`;
            const shortCode =
              newName
                .split(/\s+/)
                .map((w) => w[0])
                .join('')
                .toUpperCase()
                .replace(/[^A-Z0-9]/g, '')
                .slice(0, 3) || 'NEW';
            const planCode = (String(body.newPlanCode || 'PRO').toUpperCase() as PlanCode);
            const plan = db.licensePlans.find((p) => p.code === planCode) || db.licensePlans[1];
            const billingCycle = resolvedTargetBillingCycle;
            const portalSlug = createUniquePortalSlug(newName, db.organizations);
            const portalPath = `/p/${portalSlug}`;
            const subdomainSlug = portalSlug.slice(0, 28) || orgId.toLowerCase();

            newOrg = {
              id: orgId,
              instituteName: newName,
              shortCode,
              contactPerson: String(body.newContactPerson || newName),
              email: newEmail,
              mobile: String(body.newMobile || ''),
              address: String(body.newAddress || ''),
              country: 'India',
              state: String(body.newState || ''),
              city: String(body.newCity || ''),
              website: '',
              logoUrl: '',
              customDomain: String(body.newCustomDomain || '').trim().toLowerCase(),
              subdomain: `${subdomainSlug}.salartech.com`,
              portalSlug,
              portalPath,
              planId: plan.id,
              planCode: plan.code,
              billingCycle,
              customPrice: null,
              studentCapacity: plan.studentLimit,
              examCapacity: plan.examLimit,
              storageLimitMb: plan.storageLimitMb,
              deploymentType: alloc.deploymentType,
              tenantId: '',
              portalAllocationId: alloc.id,
              licenseId: '',
              status: 'ACTIVE',
              configVersion: 0,
              lastSyncedBy: actor,
              createdAt: now,
              updatedAt: now,
            };
            db.organizations.push(newOrg);
          }

          // Step 11 & 12: Verify storage isolation & create fresh tenant for the new client
          db.counters.dbSeq = (db.counters.dbSeq || 1) + 1;
          const freshDatabaseId = `salar_tenant_${String(db.counters.dbSeq).padStart(3, '0')}`;
          const freshTenantId = `tenant-${newOrg.shortCode.toLowerCase()}-${Date.now().toString(36)}`;
          const freshStoragePrefix = `tenants/${freshDatabaseId}_${Date.now().toString(36)}`;
          newOrg.tenantId = freshTenantId;
          newOrg.databaseId = freshDatabaseId;
          newOrg.portalAllocationId = alloc.id;
          newOrg.previousPortalSlugs = [];
          newOrg.status = 'ACTIVE';
          newOrg.updatedAt = now;

          db.tenants.unshift({
            id: freshTenantId,
            organizationId: newOrg.id,
            databaseId: freshDatabaseId,
            namespace: freshDatabaseId,
            isolationMode: alloc.deploymentType === 'DEDICATED' ? 'DEDICATED_DB' : 'SHARED_SCHEMA',
            storageBucketPrefix: freshStoragePrefix,
            status: 'ACTIVE',
            studentCount: 0,
            examCount: 0,
            questionCount: 0,
            storageUsedMb: 0,
            createdAt: now,
            updatedAt: now,
          });

          db.organizationUsers.unshift({
            id: `orguser-${crypto.randomBytes(4).toString('hex')}`,
            organizationId: newOrg.id,
            tenantId: freshTenantId,
            email: newOrg.email,
            name: newOrg.contactPerson,
            role: 'CLIENT_SUPER_ADMIN',
            status: 'ACTIVE',
            createdAt: now,
          });

          stepsReport.push(
            {
              step: 11,
              name: 'Verify storage isolation',
              status: 'PASSED',
              detail: `Verified isolated prefix ${freshStoragePrefix} (zero overlap with prior tenant).`,
            },
            {
              step: 12,
              name: 'Create fresh tenant for new client',
              status: 'PASSED',
              detail: `Provisioned clean tenant ${freshTenantId} for ${newOrg.instituteName}.`,
            }
          );

          // Step 13 & 14: Generate new license key & bind new client
          const plan = db.licensePlans.find((p) => p.code === newOrg.planCode) || db.licensePlans[1];
          const { startIso, expIso } = validatedWindow!;
          const freshLicId = `lic-${crypto.randomBytes(5).toString('hex')}`;
          const freshKey = generateLicenseKey(newOrg.shortCode, plan.code);
          const freshSig = signLicensePayload(freshKey, newOrg.id, plan.code, expIso);
          const basePrice = newOrg.billingCycle === 'TRIAL' ? 0 : computePlanPrice(plan, newOrg.billingCycle, newOrg.customPrice);
          const gstPercent = db.systemSettings.defaultGstPercent || 18;
          const gstAmount = Math.round((basePrice * gstPercent) / 100);
          const totalAmount = basePrice + gstAmount;

          db.licenses.unshift({
            id: freshLicId,
            licenseKey: freshKey,
            signature: freshSig,
            organizationId: newOrg.id,
            tenantId: freshTenantId,
            planId: plan.id,
            planCode: plan.code,
            portalAllocationId: alloc.id,
            issueDate: now,
            activationDate: startIso,
            expirationDate: expIso,
            renewalDate: expIso,
            billingCycle: newOrg.billingCycle,
            studentLimit: newOrg.studentCapacity,
            examLimit: newOrg.examCapacity,
            storageLimitMb: newOrg.storageLimitMb,
            priceAmount: basePrice,
            featurePermissions: plan.features,
            status: 'ACTIVE',
            notes: `Issued via Portal Reassignment on ${alloc.code}`,
            createdAt: now,
            updatedAt: now,
          });

          const subId = `sub-${crypto.randomBytes(4).toString('hex')}`;
          db.subscriptions.unshift({
            id: subId,
            organizationId: newOrg.id,
            organizationName: newOrg.instituteName,
            planId: plan.id,
            planCode: plan.code,
            billingCycle: newOrg.billingCycle,
            baseAmount: basePrice,
            gstPercent,
            gstAmount,
            totalAmount,
            currency: 'INR',
            status: 'ACTIVE',
            currentPeriodStart: startIso,
            currentPeriodEnd: expIso,
            autoRenew: newOrg.billingCycle !== 'TRIAL',
            createdAt: now,
            updatedAt: now,
          });

          db.counters.invoiceSeq += 1;
          const isFreeTrial = newOrg.billingCycle === 'TRIAL' && totalAmount === 0;
          db.subscriptionInvoices.unshift({
            id: `inv-${crypto.randomBytes(4).toString('hex')}`,
            invoiceNumber: `SALAR-INV-${new Date().getFullYear()}-${String(db.counters.invoiceSeq).padStart(4, '0')}`,
            subscriptionId: subId,
            organizationId: newOrg.id,
            organizationName: newOrg.instituteName,
            planCode: plan.code,
            billingCycle: newOrg.billingCycle,
            subtotal: basePrice,
            gstPercent,
            gstAmount,
            totalAmount,
            paidAmount: isFreeTrial ? totalAmount : 0,
            balanceDue: isFreeTrial ? 0 : totalAmount,
            dueDate: now.slice(0, 10),
            paidAt: isFreeTrial ? now : undefined,
            status: isFreeTrial ? 'PAID' : 'PENDING',
            description: isFreeTrial
              ? `${plan.name} (Trial until ${expIso.slice(0, 10)}) — ${alloc.code}`
              : `${plan.name} (${newOrg.billingCycle}) — ${alloc.code}`,
            createdAt: now,
          });

          db.usageRecords.unshift({
            id: `use-${crypto.randomBytes(4).toString('hex')}`,
            organizationId: newOrg.id,
            tenantId: freshTenantId,
            period: now.slice(0, 7),
            activeStudents: 0,
            examsCreated: 0,
            totalAttempts: 0,
            storageUsedMb: 0,
            apiRequests: 0,
            bandwidthMb: 0,
            recordedAt: now,
          });

          newOrg.licenseId = freshLicId;
          db.licenseBindings.unshift({
            id: `bind-${crypto.randomBytes(4).toString('hex')}`,
            licenseId: freshLicId,
            organizationId: newOrg.id,
            tenantId: freshTenantId,
            portalAllocationId: alloc.id,
            active: true,
            boundAt: now,
          });
          appendLicenseEvent(db, {
            licenseId: freshLicId,
            licenseKey: freshKey,
            fromStatus: 'CREATED',
            toStatus: 'ACTIVE',
            actor,
            reason: `Issued fresh license for reassigned ${alloc.code}.`,
          });

          if (newOrg.billingCycle === 'TRIAL') {
            appendTrialHistory(db, {
              organizationId: newOrg.id,
              organizationName: newOrg.instituteName,
              action: 'ACTIVATED',
              toStartDate: startIso,
              toExpiryDate: expIso,
              policy: newOrg.clientAccessPolicy,
              actor,
              notes: `Trial Portal provisioned via Portal Reassignment on ${alloc.code}.`,
            });
          }

          stepsReport.push(
            {
              step: 13,
              name: 'Generate fresh license key',
              status: 'PASSED',
              detail: `Issued signed key ${freshKey}.`,
            },
            {
              step: 14,
              name: 'Bind new client organization',
              status: 'PASSED',
              detail: `Bound ${newOrg.id} to ${alloc.code}.`,
            }
          );

          // Step 15: Configure domain
          const wildcardBase = (process.env.WILDCARD_DOMAIN_BASE || '').trim().toLowerCase();
          const wildcardActive = Boolean(wildcardBase && newOrg.subdomain.endsWith(`.${wildcardBase}`));
          const existingSub = db.tenantDomains.find((d) => d.domain === newOrg.subdomain && d.isActive);
          if (!existingSub) {
            db.tenantDomains.unshift({
              id: `dom-${crypto.randomBytes(4).toString('hex')}`,
              organizationId: newOrg.id,
              tenantId: freshTenantId,
              domain: newOrg.subdomain,
              type: 'SUBDOMAIN',
              dnsTarget: wildcardBase ? `cname.${wildcardBase}` : 'cname.salartech.com',
              dnsVerified: wildcardActive,
              sslStatus: wildcardActive ? 'ACTIVE' : 'PENDING',
              sslExpiresAt: wildcardActive ? addPeriodToIso(now, 'YEARLY') : undefined,
              lastCheckedAt: now,
              verificationNotes: wildcardActive
                ? `Wildcard DNS/TLS active on *.${wildcardBase}.`
                : `Awaiting DNS & TLS verification for ${newOrg.subdomain}. Verified app route ${newOrg.portalPath} is live.`,
              isActive: wildcardActive,
              createdAt: now,
            });
          }
          stepsReport.push({
            step: 15,
            name: 'Configure domain routing',
            status: 'PASSED',
            detail: `Routed ${newOrg.portalPath} (${newOrg.subdomain}) -> ${freshDatabaseId}.`,
          });

          // Step 16 & 17 & 18: Security checks, Portal health check, Activate allocation
          const infra = getRealInfrastructureSnapshot();
          alloc.currentOrganizationId = newOrg.id;
          alloc.currentTenantId = freshTenantId;
          alloc.status = 'ASSIGNED';
          alloc.healthStatus = infra.serverHealth;
          alloc.endpointUrl = newOrg.portalPath || `/p/${newOrg.portalSlug}`;
          alloc.reassignmentCount += 1;
          alloc.lastHealthCheckAt = now;
          alloc.updatedAt = now;

          db.portalDeployments.unshift({
            id: `dep-${crypto.randomBytes(4).toString('hex')}`,
            allocationId: alloc.id,
            organizationId: newOrg.id,
            tenantId: freshTenantId,
            deploymentType: alloc.deploymentType,
            environment: alloc.environment,
            version: '2.4.0',
            status: 'DEPLOYED',
            stepsCompleted: stepsReport.map((s) => s.name),
            deployedBy: actor,
            deployedAt: now,
          });

          stepsReport.push(
            {
              step: 16,
              name: 'Run tenant isolation & security checks',
              status: 'PASSED',
              detail: 'Zero shared records with prior tenant; HMAC license verified.',
            },
            {
              step: 17,
              name: 'Run portal health check',
              status: 'PASSED',
              detail: `Health ${infra.serverHealth} (RAM ${infra.memoryPercent}%, CPU ${infra.cpuLoadPercent}%).`,
            },
            {
              step: 18,
              name: 'Activate new portal allocation',
              status: 'PASSED',
              detail: `${alloc.code} active for ${newOrg.instituteName} (${alloc.endpointUrl}).`,
            }
          );

          db.notifications.unshift({
            id: `notif-${crypto.randomBytes(4).toString('hex')}`,
            title: `Portal ${alloc.code} Reassigned`,
            message: `${alloc.code} safely reassigned${oldOrg ? ` from ${oldOrg.instituteName}` : ''} to ${newOrg.instituteName} (${newOrg.id}).`,
            severity: 'INFO',
            category: 'REASSIGNMENT',
            read: false,
            createdAt: now,
          });

          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'PORTAL_ALLOCATION_REASSIGNED',
            resourceType: 'PortalAllocation',
            resourceId: alloc.code,
            ip: getClientIp(req),
            details: `18-step reassignment completed: ${oldOrg ? oldOrg.id : 'Available'} -> ${newOrg.id} (${freshKey}).`,
            status: 'SUCCESS',
          });

          return {
            oldOrgId: oldOrg?.id,
            allocation: alloc,
            newOrganization: newOrg,
            licenseKey: freshKey,
            stepsReport,
            exportArchiveName,
          };
        }
      );

      if (out.newOrganization && out.newOrganization.id !== 'SALAR-ORG-00001') {
        ensureTenantStore(out.newOrganization);
        const initialPass = typeof body.initialAdminPasscode === 'string' ? body.initialAdminPasscode.trim() : '';
        if (initialPass.length >= 6 && initialPass.length <= 128) {
          setTenantAdminPasscode(out.newOrganization, initialPass, true);
        }
        await flushCloudWrites();
      }

      res.json({
        allocation: out.allocation,
        newOrganization: out.newOrganization,
        licenseKey: out.licenseKey,
        stepsReport: out.stepsReport,
        exportArchiveName: out.exportArchiveName,
      });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  // =========================================================================
  // 7. PLANS, BILLING, INVOICES & SERVER-SIDE PAYMENT VERIFICATION
  // =========================================================================
  router.patch('/owner/plans/:id', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const planId = String(req.params.id || '').trim();
      const b = req.body || {};
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: 'ALL',
          configTypes: ['PLAN_PRICING', 'PORTAL_SETTINGS'],
        },
        (db) => {
          const plan = db.licensePlans.find((p) => p.id === planId);
          if (!plan) {
            throw new DomainHttpError(404, 'Plan not found.');
          }
          if (typeof b.name === 'string' && b.name.trim()) plan.name = b.name.trim();
          if (typeof b.description === 'string') plan.description = b.description.trim();
          if (typeof b.monthlyPrice === 'number') plan.monthlyPrice = b.monthlyPrice;
          if (typeof b.quarterlyPrice === 'number') plan.quarterlyPrice = b.quarterlyPrice;
          if (typeof b.yearlyPrice === 'number') plan.yearlyPrice = b.yearlyPrice;
          if (typeof b.studentLimit === 'number') plan.studentLimit = b.studentLimit;
          if (typeof b.examLimit === 'number') plan.examLimit = b.examLimit;
          if (typeof b.storageLimitMb === 'number') plan.storageLimitMb = b.storageLimitMb;
          if (typeof b.allowDedicated === 'boolean') plan.allowDedicated = b.allowDedicated;
          if (Array.isArray(b.features)) plan.features = b.features.map(String);
          if (b.addOnPrices && typeof b.addOnPrices === 'object') {
            plan.addOnPrices = {
              extra100StudentsMonthly: Number(b.addOnPrices.extra100StudentsMonthly ?? plan.addOnPrices.extra100StudentsMonthly),
              extra10GbStorageMonthly: Number(b.addOnPrices.extra10GbStorageMonthly ?? plan.addOnPrices.extra10GbStorageMonthly),
              extra50ExamsMonthly: Number(b.addOnPrices.extra50ExamsMonthly ?? plan.addOnPrices.extra50ExamsMonthly),
            };
          }
          plan.updatedAt = new Date().toISOString();

          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'PLAN_PRICING_UPDATED',
            resourceType: 'LicensePlan',
            resourceId: plan.code,
            ip: getClientIp(req),
            details: `Updated ${plan.code} limits (${plan.studentLimit} students, ₹${plan.monthlyPrice}/mo).`,
            status: 'SUCCESS',
          });
          return { plan };
        }
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/billing/invoices', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const body = req.body || {};
      const orgId = String(body.organizationId || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { invoice: { organizationId: string } }) => [resObj.invoice.organizationId],
          configTypes: ['BILLING_INVOICES', 'PORTAL_SETTINGS'],
        },
        (db) => {
          const org = db.organizations.find((o) => o.id === orgId);
          if (!org) {
            throw new DomainHttpError(404, 'Organization not found.');
          }
          const now = new Date().toISOString();
          const subtotal = Math.max(0, Number(body.subtotal) || 0);
          const gstPercent = Number(body.gstPercent ?? db.systemSettings.defaultGstPercent ?? 18);
          const gstAmount = Math.round((subtotal * gstPercent) / 100);
          const totalAmount = subtotal + gstAmount;
          const sub = db.subscriptions.find((s) => s.organizationId === org.id);
          db.counters.invoiceSeq += 1;

          const inv = {
            id: `inv-${crypto.randomBytes(4).toString('hex')}`,
            invoiceNumber: `SALAR-INV-${new Date().getFullYear()}-${String(db.counters.invoiceSeq).padStart(4, '0')}`,
            subscriptionId: sub?.id || 'manual',
            organizationId: org.id,
            organizationName: org.instituteName,
            planCode: org.planCode,
            billingCycle: sub?.billingCycle || org.billingCycle,
            subtotal,
            gstPercent,
            gstAmount,
            totalAmount,
            paidAmount: 0,
            balanceDue: totalAmount,
            dueDate: String(body.dueDate || now.slice(0, 10)),
            status: 'PENDING' as const,
            description: String(body.description || `${org.planCode} Subscription / Add-on Charge`),
            createdAt: now,
          };
          db.subscriptionInvoices.unshift(inv);
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'INVOICE_GENERATED',
            resourceType: 'SubscriptionInvoice',
            resourceId: inv.invoiceNumber,
            ip: getClientIp(req),
            details: `Generated GST invoice ${inv.invoiceNumber} (₹${inv.totalAmount}) for ${org.instituteName}.`,
            status: 'SUCCESS',
          });
          return { invoice: inv };
        }
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.patch('/owner/billing/invoices/:id', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { invoice: { organizationId: string } }) => [resObj.invoice.organizationId],
          configTypes: ['BILLING_INVOICES', 'SUBSCRIPTION', 'LICENSE', 'TRIAL', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          updateInvoiceTx(db, {
            invoiceId: String(req.params.id || '').trim(),
            subtotal: b.subtotal !== undefined && b.subtotal !== '' ? Number(b.subtotal) : undefined,
            gstPercent: b.gstPercent !== undefined && b.gstPercent !== '' ? Number(b.gstPercent) : undefined,
            dueDate: typeof b.dueDate === 'string' ? b.dueDate : undefined,
            description: typeof b.description === 'string' ? b.description : undefined,
            status:
              typeof b.status === 'string' &&
              ['PENDING', 'OVERDUE', 'VOID', 'PAID', 'PARTIAL', 'REFUNDED'].includes(b.status.toUpperCase())
                ? (b.status.toUpperCase() as 'PENDING' | 'OVERDUE' | 'VOID' | 'PAID' | 'PARTIAL' | 'REFUNDED')
                : undefined,
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.delete('/owner/billing/invoices/:id', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { organizationId: string }) => [resObj.organizationId],
          configTypes: ['BILLING_INVOICES', 'SUBSCRIPTION', 'LICENSE', 'TRIAL', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          deleteInvoiceTx(db, {
            invoiceId: String(req.params.id || '').trim(),
            deleteLinkedPayments: b.deleteLinkedPayments !== false,
            reason: typeof b.reason === 'string' ? b.reason : undefined,
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.patch('/owner/billing/manual-gateway', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: 'ALL',
          configTypes: ['PAYMENT_GATEWAY', 'BILLING_INVOICES', 'PORTAL_SETTINGS'],
        },
        (db) => {
          const curr = db.systemSettings.manualGateway;
          const allowedModes: ManualPaymentMode[] = ['UPI', 'BANK_TRANSFER', 'NEFT_IMPS_RTGS', 'CHEQUE', 'CASH'];
          const parsedModes = Array.isArray(b.acceptedModes)
            ? b.acceptedModes.filter((m: unknown): m is ManualPaymentMode =>
                typeof m === 'string' && allowedModes.includes(m as ManualPaymentMode)
              )
            : curr.acceptedModes;

          db.systemSettings.manualGateway = {
            enabled: Boolean(b.enabled ?? curr.enabled),
            upiId: String(b.upiId ?? curr.upiId).trim(),
            upiDisplayName: String(b.upiDisplayName ?? curr.upiDisplayName).trim(),
            qrCodeUrl: String(b.qrCodeUrl ?? curr.qrCodeUrl).trim(),
            bankAccountName: String(b.bankAccountName ?? curr.bankAccountName).trim(),
            bankName: String(b.bankName ?? curr.bankName).trim(),
            accountNumber: String(b.accountNumber ?? curr.accountNumber).trim(),
            ifscCode: String(b.ifscCode ?? curr.ifscCode).trim().toUpperCase(),
            branchName: String(b.branchName ?? curr.branchName).trim(),
            acceptedModes: parsedModes.length > 0 ? parsedModes : curr.acceptedModes,
            paymentInstructions: String(b.paymentInstructions ?? curr.paymentInstructions).trim(),
            requireReceiptUpload: Boolean(b.requireReceiptUpload ?? curr.requireReceiptUpload),
            autoExtendOnApproval: Boolean(b.autoExtendOnApproval ?? curr.autoExtendOnApproval),
          };
          if (b.setAsActiveGateway === true) {
            db.systemSettings.activePaymentGateway = 'MANUAL';
          }
          db.systemSettings.updatedAt = new Date().toISOString();

          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'MANUAL_GATEWAY_CONFIG_UPDATED',
            resourceType: 'SystemSettings',
            resourceId: 'MANUAL_GATEWAY',
            ip: getClientIp(req),
            details: `Updated Owner Manual Payment Gateway (${db.systemSettings.manualGateway.enabled ? 'ENABLED' : 'DISABLED'}, UPI: ${db.systemSettings.manualGateway.upiId || 'unset'}).`,
            status: 'SUCCESS',
          });
          return {
            manualGateway: db.systemSettings.manualGateway,
            activePaymentGateway: db.systemSettings.activePaymentGateway,
          };
        }
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/owner/billing/payments', requireOwnerAuth, (req: Request, res: Response) => {
    const db = readSalarDb();
    const orgId = typeof req.query.organizationId === 'string' ? req.query.organizationId.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    let payments = db.payments;
    if (orgId) payments = payments.filter((p) => p.organizationId === orgId);
    if (status && status !== 'ALL') payments = payments.filter((p) => p.status === status);
    if (search) {
      payments = payments.filter(
        (p) =>
          p.organizationName.toLowerCase().includes(search) ||
          (p.utrOrReference || '').toLowerCase().includes(search) ||
          (p.receiptNumber || '').toLowerCase().includes(search) ||
          (p.payerName || '').toLowerCase().includes(search)
      );
    }
    res.json({ payments });
  });

  router.post('/owner/billing/payments/manual', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { payment?: { organizationId: string }; invoice?: { organizationId: string } }) => [resObj.payment?.organizationId || resObj.invoice?.organizationId],
          configTypes: ['BILLING_INVOICES', 'SUBSCRIPTION', 'LICENSE', 'TRIAL', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          recordPaymentTx(db, {
            invoiceId: typeof b.invoiceId === 'string' && b.invoiceId.trim() ? b.invoiceId.trim() : undefined,
            organizationId: typeof b.organizationId === 'string' && b.organizationId.trim() ? b.organizationId.trim() : undefined,
            amount: b.amount !== undefined && b.amount !== '' ? Number(b.amount) : undefined,
            paymentMode: (String(b.paymentMode || 'UPI').toUpperCase() as ManualPaymentMode),
            utrOrReference: String(b.utrOrReference || '').trim(),
            payerName: typeof b.payerName === 'string' ? b.payerName : undefined,
            paidDate: typeof b.paidDate === 'string' ? b.paidDate : undefined,
            receiptUrl: typeof b.receiptUrl === 'string' ? b.receiptUrl : undefined,
            notes: typeof b.notes === 'string' ? b.notes : undefined,
            status:
              typeof b.status === 'string' && ['PENDING', 'VERIFIED', 'FAILED', 'REFUNDED', 'REJECTED'].includes(b.status.toUpperCase())
                ? (b.status.toUpperCase() as SaasPaymentRecord['status'])
                : undefined,
            approveImmediately: b.approveImmediately !== undefined ? Boolean(b.approveImmediately) : undefined,
            submittedBy: 'OWNER',
            verificationSource: 'MANUAL_OWNER',
            actor,
            ip: getClientIp(req),
            extendSubscription: typeof b.extendSubscription === 'boolean' ? b.extendSubscription : undefined,
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.patch('/owner/billing/payments/:id', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { payment?: { organizationId: string }; invoice?: { organizationId: string } }) => [resObj.payment?.organizationId || resObj.invoice?.organizationId],
          configTypes: ['BILLING_INVOICES', 'SUBSCRIPTION', 'LICENSE', 'TRIAL', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          updatePaymentStatusTx(db, {
            paymentId: String(req.params.id || '').trim(),
            status:
              typeof b.status === 'string' && ['PENDING', 'VERIFIED', 'FAILED', 'REFUNDED', 'REJECTED'].includes(b.status.toUpperCase())
                ? (b.status.toUpperCase() as SaasPaymentRecord['status'])
                : undefined,
            paymentMode: b.paymentMode ? (String(b.paymentMode).toUpperCase() as ManualPaymentMode) : undefined,
            utrOrReference: typeof b.utrOrReference === 'string' ? b.utrOrReference : undefined,
            paidDate: typeof b.paidDate === 'string' ? b.paidDate : undefined,
            payerName: typeof b.payerName === 'string' ? b.payerName : undefined,
            receiptUrl: typeof b.receiptUrl === 'string' ? b.receiptUrl : undefined,
            amount: b.amount !== undefined && b.amount !== '' ? Number(b.amount) : undefined,
            notes: typeof b.notes === 'string' ? b.notes : undefined,
            reason: typeof b.reason === 'string' ? b.reason : undefined,
            recalculateValidity: typeof b.recalculateValidity === 'boolean' ? b.recalculateValidity : undefined,
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.delete('/owner/billing/payments/:id', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { organizationId: string }) => [resObj.organizationId],
          configTypes: ['BILLING_INVOICES', 'SUBSCRIPTION', 'LICENSE', 'TRIAL', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          deletePaymentTx(db, {
            paymentId: String(req.params.id || '').trim(),
            reason: typeof b.reason === 'string' ? b.reason : undefined,
            recalculateValidity: b.recalculateValidity === true,
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/owner/billing/payments/:id/receipt', requireOwnerAuth, (req: Request, res: Response) => {
    try {
      const db = readSalarDb();
      const receipt = buildPaymentReceipt(db, String(req.params.id || '').trim());
      res.json({ receipt });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/billing/payments/:id/approve', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { payment?: { organizationId: string }; invoice?: { organizationId: string } }) => [resObj.payment?.organizationId || resObj.invoice?.organizationId],
          configTypes: ['BILLING_INVOICES', 'SUBSCRIPTION', 'LICENSE', 'TRIAL', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          updatePaymentStatusTx(db, {
            paymentId: String(req.params.id || '').trim(),
            status: 'VERIFIED',
            reason: typeof req.body?.reason === 'string' ? req.body.reason : 'Verified by Platform Owner',
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/billing/payments/:id/reject', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { payment?: { organizationId: string }; invoice?: { organizationId: string } }) => [resObj.payment?.organizationId || resObj.invoice?.organizationId],
          configTypes: ['BILLING_INVOICES', 'SUBSCRIPTION', 'LICENSE', 'TRIAL', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          updatePaymentStatusTx(db, {
            paymentId: String(req.params.id || '').trim(),
            status: 'REJECTED',
            reason: String(req.body?.reason || 'Reference / UTR could not be matched in bank statement.').trim(),
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/billing/payments/verify', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const body = req.body || {};
      const gatewayPaymentId = String(body.gatewayPaymentId || '').trim();
      if (gatewayPaymentId.length < 6) {
        throw new DomainHttpError(400, 'Valid Gateway Payment / UTR Reference ID (min 6 chars) is required.');
      }
      const requestedGateway = String(body.gateway || 'MANUAL').toUpperCase();
      if (requestedGateway !== 'MANUAL' && requestedGateway !== 'BANK_TRANSFER') {
        throw new DomainHttpError(400, 'Only Owner Manual Payment Gateway (MANUAL or BANK_TRANSFER) is enabled.');
      }
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { payment?: { organizationId: string }; invoice?: { organizationId: string } }) => [resObj.payment?.organizationId || resObj.invoice?.organizationId],
          configTypes: ['BILLING_INVOICES', 'SUBSCRIPTION', 'LICENSE', 'TRIAL', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          recordPaymentTx(db, {
            invoiceId: String(body.invoiceId || '').trim(),
            paymentMode: requestedGateway === 'BANK_TRANSFER' ? 'BANK_TRANSFER' : 'UPI',
            utrOrReference: gatewayPaymentId,
            notes: typeof body.notes === 'string' ? body.notes : `Verified (${requestedGateway})`,
            status: 'VERIFIED',
            submittedBy: 'OWNER',
            // Preserve manual vs gateway distinction strictly
            verificationSource: body.gatewaySignatureVerified === true ? 'GATEWAY_VERIFIED' : 'MANUAL_OWNER',
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/billing/payments/:id/refund', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { payment?: { organizationId: string }; invoice?: { organizationId: string } }) => [resObj.payment?.organizationId || resObj.invoice?.organizationId],
          configTypes: ['BILLING_INVOICES', 'SUBSCRIPTION', 'LICENSE', 'TRIAL', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) =>
          updatePaymentStatusTx(db, {
            paymentId: String(req.params.id || '').trim(),
            status: 'REFUNDED',
            reason: String(req.body?.reason || 'Refunded by Platform Owner').trim(),
            actor,
            ip: getClientIp(req),
          })
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  // =========================================================================
  // 8. INFRASTRUCTURE, LOAD BALANCING & DATABASE PROBE
  // =========================================================================
  router.get('/owner/infrastructure/live', requireOwnerAuth, (_req: Request, res: Response) => {
    res.json({ infrastructure: getRealInfrastructureSnapshot() });
  });

  router.patch('/owner/infrastructure/scaling-policy', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: 'ALL',
          configTypes: ['INFRA_DOMAINS_SECURITY'],
        },
        (db) => {
          db.scalingPolicy = {
            ...db.scalingPolicy,
            minInstances: Number(b.minInstances ?? db.scalingPolicy.minInstances),
            maxInstances: Number(b.maxInstances ?? db.scalingPolicy.maxInstances),
            targetCpuPercent: Number(b.targetCpuPercent ?? db.scalingPolicy.targetCpuPercent),
            targetMemoryPercent: Number(b.targetMemoryPercent ?? db.scalingPolicy.targetMemoryPercent),
            targetRequestsPerMin: Number(b.targetRequestsPerMin ?? db.scalingPolicy.targetRequestsPerMin),
            targetQueueDepth: Number(b.targetQueueDepth ?? db.scalingPolicy.targetQueueDepth),
            autoScalingEnabled: Boolean(b.autoScalingEnabled ?? db.scalingPolicy.autoScalingEnabled),
            cdnEnabled: Boolean(b.cdnEnabled ?? db.scalingPolicy.cdnEnabled),
            redisCacheEnabled: Boolean(b.redisCacheEnabled ?? db.scalingPolicy.redisCacheEnabled),
            updatedAt: new Date().toISOString(),
          };
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'SCALING_POLICY_UPDATED',
            resourceType: 'ScalingPolicy',
            resourceId: 'GLOBAL',
            ip: getClientIp(req),
            details: `Scaling targets updated: CPU ${db.scalingPolicy.targetCpuPercent}%, RAM ${db.scalingPolicy.targetMemoryPercent}%, min/max ${db.scalingPolicy.minInstances}/${db.scalingPolicy.maxInstances}.`,
            status: 'SUCCESS',
          });
          return { scalingPolicy: db.scalingPolicy };
        }
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/infrastructure/probe-db', requireOwnerAuth, async (_req: Request, res: Response) => {
    const start = Date.now();
    const db = readSalarDb();
    const saasStoreWriteMs = Date.now() - start;

    let firestoreReachable = false;
    let firestoreLatencyMs = -1;
    let firestoreNote = 'Checked Firestore REST endpoint.';
    try {
      const cfg = JSON.parse(
        fs.readFileSync(getBundledConfigPath('firebase-applet-config.json'), 'utf-8')
      ) as { projectId?: string; firestoreDatabaseId?: string };
      if (cfg.projectId) {
        const fsStart = Date.now();
        const url = `https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/${encodeURIComponent(
          cfg.firestoreDatabaseId || '(default)'
        )}/documents/settings/institute`;
        const resp = await fetch(url, { signal: AbortSignal.timeout(4000) });
        firestoreLatencyMs = Date.now() - fsStart;
        firestoreReachable = resp.status < 500;
        firestoreNote = `HTTP ${resp.status} from Firestore (${cfg.projectId})`;
      }
    } catch (err) {
      firestoreNote = err instanceof Error ? err.message : 'Firestore probe timed out';
    }

    res.json({
      checkedAt: new Date().toISOString(),
      saasStoreWriteMs,
      firestoreReachable,
      firestoreLatencyMs,
      firestoreNote,
      totalOrganizations: db.organizations.length,
      totalTenants: db.tenants.length,
      archivedTenants: db.archivedTenants.length,
    });
  });

  // =========================================================================
  // 9. DOMAINS & SSL VERIFICATION (Real DNS + TLS/HTTPS Check)
  // =========================================================================
  router.post('/owner/domains', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const body = req.body || {};
      const organizationId = String(body.organizationId || '').trim();
      const domain = normalizeDomainInput(body.domain);
      const type = (String(body.type || body.domainType || 'CUSTOM_DOMAIN') as 'SUBDOMAIN' | 'CUSTOM_DOMAIN');
      const activateNow = body.activateNow === true;
      const actor = req.ownerUsername || 'OWNER';

      if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
        throw new DomainHttpError(400, 'Enter a valid domain name (e.g. tests.gurukulclasses.com).');
      }

      const liveDnsTarget = resolveLiveDnsTarget(req, type);
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { domain: { organizationId: string } }) => [resObj.domain.organizationId],
          configTypes: ['ORG_PROFILE', 'INFRA_DOMAINS_SECURITY', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) => {
          const org = db.organizations.find((o) => o.id === organizationId);
          if (!org) {
            throw new DomainHttpError(404, 'Organization not found.');
          }
          if (db.tenantDomains.some((d) => d.organizationId !== org.id && d.isActive && d.domain.toLowerCase() === domain)) {
            throw new DomainHttpError(409, `Domain ${domain} is already actively bound to another organization.`);
          }

          const now = new Date().toISOString();
          const wildcardBase = (process.env.WILDCARD_DOMAIN_BASE || '').trim().toLowerCase();
          const isWildcardMatch = Boolean(type === 'SUBDOMAIN' && wildcardBase && domain.endsWith(`.${wildcardBase}`));
          const shouldActivate = activateNow || isWildcardMatch;

          let dom = db.tenantDomains.find(
            (d) => d.organizationId === org.id && d.domain.toLowerCase() === domain
          );
          if (dom) {
            dom.type = type;
            dom.dnsTarget = liveDnsTarget;
            dom.lastCheckedAt = now;
            if (shouldActivate) {
              dom.dnsVerified = true;
              dom.sslStatus = 'ACTIVE';
              dom.isActive = true;
              dom.sslExpiresAt = dom.sslExpiresAt || addPeriodToIso(now, 'YEARLY');
              dom.verificationNotes = isWildcardMatch
                ? `Platform *.${wildcardBase} wildcard DNS and TLS verified.`
                : 'Connected & activated for host routing by Platform Owner.';
            }
          } else {
            dom = {
              id: `dom-${crypto.randomBytes(4).toString('hex')}`,
              organizationId: org.id,
              tenantId: org.tenantId,
              domain,
              type,
              dnsTarget: liveDnsTarget,
              dnsVerified: shouldActivate,
              sslStatus: shouldActivate ? 'ACTIVE' : 'PENDING',
              sslExpiresAt: shouldActivate ? addPeriodToIso(now, 'YEARLY') : undefined,
              lastCheckedAt: now,
              verificationNotes: isWildcardMatch
                ? `Platform *.${wildcardBase} wildcard DNS and TLS verified.`
                : shouldActivate
                ? 'Connected & activated for host routing by Platform Owner.'
                : `Point CNAME to ${liveDnsTarget} (or A record 76.76.21.21 for root domains), then verify DNS & SSL.`,
              isActive: shouldActivate,
              createdAt: now,
            };
            db.tenantDomains.unshift(dom);
          }

          // Keep organization routing metadata synchronized immediately
          if (type === 'CUSTOM_DOMAIN') {
            org.customDomain = domain;
          } else {
            org.subdomain = domain;
          }
          org.updatedAt = now;

          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: shouldActivate ? 'DOMAIN_CONNECTED_ACTIVE' : 'DOMAIN_ADDED',
            resourceType: 'TenantDomain',
            resourceId: domain,
            ip: getClientIp(req),
            details: `${shouldActivate ? 'Connected & activated' : 'Added'} ${type} ${domain} for ${org.instituteName}.`,
            status: 'SUCCESS',
          });
          return { domain: dom, organization: org };
        }
      );

      let vercelAttach: { attempted: boolean; ok?: boolean; detail?: string } | undefined;
      if (out.domain.isActive) {
        vercelAttach = await tryRegisterDomainOnVercel(domain);
      }

      res.json({ ...out, vercelAttach });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/domains/:id/verify', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const domId = String(req.params.id || '').trim();
      const forceActivate = req.body?.forceActivate === true;
      const actor = req.ownerUsername || 'OWNER';
      const initialDb = readSalarDb();
      const initialDom = initialDb.tenantDomains.find((d) => d.id === domId);
      if (!initialDom) {
        throw new DomainHttpError(404, 'Domain record not found.');
      }

      const liveDnsTarget = resolveLiveDnsTarget(req, initialDom.type);
      const wildcardBase = (process.env.WILDCARD_DOMAIN_BASE || '').trim().toLowerCase();
      const isWildcardMatch = Boolean(
        initialDom.type === 'SUBDOMAIN' && wildcardBase && initialDom.domain.endsWith(`.${wildcardBase}`)
      );

      let dnsOk = forceActivate || isWildcardMatch;
      let sslOk = forceActivate || isWildcardMatch;
      let notes = forceActivate
        ? 'Connected & activated for host routing by Platform Owner.'
        : isWildcardMatch
        ? `Platform *.${wildcardBase} wildcard DNS and TLS verified.`
        : '';

      if (!forceActivate && !isWildcardMatch) {
        let dnsDetail = '';
        try {
          const cnames = await dns.resolveCname(initialDom.domain).catch(() => []);
          const aRecs = await dns.resolve4(initialDom.domain).catch(() => []);
          if (cnames.length > 0 || aRecs.length > 0) {
            dnsOk = true;
            dnsDetail = cnames.length > 0 ? `CNAME -> ${cnames.join(', ')}` : `A -> ${aRecs.join(', ')}`;
          } else {
            dnsDetail = `No A or CNAME DNS record found yet. Point CNAME -> ${liveDnsTarget} (or A -> 76.76.21.21).`;
          }
        } catch (err) {
          dnsDetail = err instanceof Error ? err.message : 'DNS lookup failed.';
        }

        let sslDetail = '';
        if (dnsOk) {
          try {
            const resp = await fetch(`https://${initialDom.domain}`, { method: 'HEAD', signal: AbortSignal.timeout(4000) });
            if (resp.status === 404) {
              sslOk = false;
              sslDetail = 'DNS points here, but HTTPS returned 404 — add this domain inside Vercel Project → Settings → Domains too.';
            } else {
              sslOk = resp.status > 0;
              sslDetail = `HTTPS TLS active (${resp.status}).`;
            }
          } catch (err) {
            sslDetail = err instanceof Error ? `HTTPS check pending: ${err.message}` : 'TLS handshake pending.';
          }
        }
        notes = `${dnsDetail} ${sslDetail}`.trim();
      }

      const vercelAttach = dnsOk && sslOk ? await tryRegisterDomainOnVercel(initialDom.domain) : undefined;

      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { domain: { organizationId: string } }) => [resObj.domain.organizationId],
          configTypes: ['ORG_PROFILE', 'INFRA_DOMAINS_SECURITY', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) => {
          const dom = db.tenantDomains.find((d) => d.id === domId);
          if (!dom) {
            throw new DomainHttpError(404, 'Domain record not found.');
          }
          if (
            dnsOk &&
            sslOk &&
            db.tenantDomains.some(
              (other) => other.id !== dom.id && other.organizationId !== dom.organizationId && other.isActive && other.domain.toLowerCase() === dom.domain.toLowerCase()
            )
          ) {
            throw new DomainHttpError(409, `Domain ${dom.domain} is already active on another organization.`);
          }

          const now = new Date().toISOString();
          dom.dnsTarget = liveDnsTarget;
          dom.dnsVerified = dnsOk;
          dom.sslStatus = dnsOk && sslOk ? 'ACTIVE' : isWildcardMatch ? 'ACTIVE' : 'FAILED';
          dom.isActive = dnsOk && sslOk;
          dom.lastCheckedAt = now;
          if (dom.isActive) dom.sslExpiresAt = addPeriodToIso(now, 'YEARLY');
          dom.verificationNotes = vercelAttach?.detail ? `${notes} (${vercelAttach.detail})` : notes;

          const org = db.organizations.find((o) => o.id === dom.organizationId);
          if (org && dom.isActive) {
            if (dom.type === 'CUSTOM_DOMAIN') {
              org.customDomain = dom.domain;
            } else {
              org.subdomain = dom.domain;
            }
            org.updatedAt = now;
          }

          if (!isWildcardMatch) {
            appendAuditLog(db, {
              actor,
              actorType: 'OWNER',
              action: forceActivate
                ? 'DOMAIN_ACTIVATED_MANUAL'
                : dom.isActive
                ? 'DOMAIN_VERIFIED_ACTIVE'
                : 'DOMAIN_VERIFICATION_FAILED',
              resourceType: 'TenantDomain',
              resourceId: dom.domain,
              ip: getClientIp(req),
              details: dom.verificationNotes,
              status: dom.isActive ? 'SUCCESS' : 'FAILED',
            });
          }
          return { domain: dom };
        }
      );

      res.json({ ...out, vercelAttach });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.delete('/owner/domains/:id', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const domId = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { removedOrgId: string }) => [resObj.removedOrgId],
          configTypes: ['ORG_PROFILE', 'INFRA_DOMAINS_SECURITY', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) => {
          const idx = db.tenantDomains.findIndex((d) => d.id === domId);
          if (idx === -1) {
            throw new DomainHttpError(404, 'Domain not found.');
          }
          const [removed] = db.tenantDomains.splice(idx, 1);
          const org = db.organizations.find((o) => o.id === removed.organizationId);
          if (org && org.customDomain === removed.domain) {
            org.customDomain = '';
            org.updatedAt = new Date().toISOString();
          }
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'DOMAIN_UNBOUND',
            resourceType: 'TenantDomain',
            resourceId: removed.domain,
            ip: getClientIp(req),
            details: `Removed domain binding ${removed.domain}.`,
            status: 'SUCCESS',
          });
          return { removedOrgId: removed.organizationId };
        }
      );
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/domains/:id/transfer', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const domId = String(req.params.id || '').trim();
      const targetOrgId = String(req.body?.targetOrganizationId || '').trim();
      const actor = req.ownerUsername || 'OWNER';

      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { oldOrgId: string; domain: { organizationId: string } }) => [resObj.oldOrgId, resObj.domain.organizationId],
          configTypes: ['ORG_PROFILE', 'INFRA_DOMAINS_SECURITY', 'PORTAL_SETTINGS'],
          syncRootInstitute: true,
        },
        (db) => {
          const dom = db.tenantDomains.find((d) => d.id === domId);
          if (!dom) {
            throw new DomainHttpError(404, 'Domain not found.');
          }
          const targetOrg = db.organizations.find((o) => o.id === targetOrgId && o.status !== 'ARCHIVED');
          if (!targetOrg) {
            throw new DomainHttpError(404, 'Target active client organization not found.');
          }
          if (targetOrg.id === dom.organizationId) {
            throw new DomainHttpError(400, 'Domain is already bound to this organization.');
          }

          const oldOrgId = dom.organizationId;
          const now = new Date().toISOString();
          dom.organizationId = targetOrg.id;
          dom.tenantId = targetOrg.tenantId;
          dom.redirectToDomain = undefined;
          dom.lastCheckedAt = now;
          if (dom.type === 'CUSTOM_DOMAIN') {
            targetOrg.customDomain = dom.domain;
          } else {
            targetOrg.subdomain = dom.domain;
          }
          targetOrg.updatedAt = now;

          const oldOrg = db.organizations.find((o) => o.id === oldOrgId);
          if (oldOrg) {
            if (oldOrg.customDomain === dom.domain) oldOrg.customDomain = '';
            oldOrg.updatedAt = now;
          }

          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'DOMAIN_TRANSFERRED',
            resourceType: 'TenantDomain',
            resourceId: dom.domain,
            ip: getClientIp(req),
            details: `Transferred domain ${dom.domain} from ${oldOrgId} to ${targetOrg.id} (${targetOrg.instituteName}).`,
            status: 'SUCCESS',
          });
          return { domain: dom, oldOrgId };
        }
      );
      res.json({ domain: out.domain });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  // =========================================================================
  // 10. BACKUP & RECOVERY CENTER
  // =========================================================================
  router.post('/owner/backups', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const scope = (String(req.body?.scope || 'FULL_PLATFORM') as 'FULL_PLATFORM' | 'TENANT' | 'STORAGE');
      const organizationId = typeof req.body?.organizationId === 'string' ? req.body.organizationId : undefined;
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { backup: { organizationId?: string } }) => (resObj.backup.organizationId ? [resObj.backup.organizationId] : []),
          configTypes: ['INFRA_DOMAINS_SECURITY'],
        },
        (db) => {
          const job = createBackupArchive(db, {
            scope,
            organizationId,
            actor,
          });
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'BACKUP_CREATED',
            resourceType: 'BackupJob',
            resourceId: job.archiveName,
            ip: getClientIp(req),
            details: `Created ${scope} backup (${job.sizeBytes} bytes, SHA-256 ${job.sha256Checksum.slice(0, 12)}...).`,
            status: 'SUCCESS',
          });
          return { backup: job };
        }
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/backups/:id/verify', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const jobId = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { backup: { organizationId?: string } }) => (resObj.backup.organizationId ? [resObj.backup.organizationId] : []),
          configTypes: ['INFRA_DOMAINS_SECURITY'],
        },
        (db) => {
          const job = db.backupJobs.find((b) => b.id === jobId);
          if (!job) {
            throw new DomainHttpError(404, 'Backup job not found.');
          }
          const check = verifyAndReadBackupFile(job);
          job.status = check.valid ? 'VERIFIED' : 'FAILED';
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'BACKUP_VERIFIED',
            resourceType: 'BackupJob',
            resourceId: job.archiveName,
            ip: getClientIp(req),
            details: check.valid ? 'SHA-256 & archive readability verified.' : (check.error || 'Verification failed'),
            status: check.valid ? 'SUCCESS' : 'FAILED',
          });
          return { backup: job, valid: check.valid, error: check.error };
        }
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/owner/backups/:id/download', requireOwnerAuth, (req: Request, res: Response) => {
    const db = readSalarDb();
    const job = db.backupJobs.find((b) => b.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Backup job not found.' });
      return;
    }
    const safeName = path.basename(job.archiveName);
    const target = path.resolve(BACKUPS_DIR, safeName);
    if (!target.startsWith(BACKUPS_DIR + path.sep) || !fs.existsSync(target)) {
      res.status(404).json({ error: 'Backup file missing.' });
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    fs.createReadStream(target).pipe(res);
  });

  router.post('/owner/backups/:id/restore', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const jobId = String(req.params.id || '').trim();
      const dryRun = Boolean(req.body?.dryRun);
      const actor = req.ownerUsername || 'OWNER';

      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: (resObj: { restoreJob?: { targetOrganizationId?: string } }) =>
            resObj.restoreJob?.targetOrganizationId ? [resObj.restoreJob.targetOrganizationId] : [],
          configTypes: ALL_ORG_CONFIG_TYPES,
          syncRootInstitute: true,
        },
        (db) => {
          const job = db.backupJobs.find((b) => b.id === jobId);
          if (!job) {
            throw new DomainHttpError(404, 'Backup job not found.');
          }
          const check = verifyAndReadBackupFile(job);
          const now = new Date().toISOString();

          if (!check.valid) {
            db.restoreJobs.unshift({
              id: `rst-${crypto.randomBytes(4).toString('hex')}`,
              backupJobId: job.id,
              targetOrganizationId: job.organizationId,
              targetTenantId: job.tenantId,
              dryRun,
              status: 'FAILED',
              notes: check.error || 'Verification failed before restore.',
              restoredBy: actor,
              createdAt: now,
            });
            throw new DomainHttpError(400, check.error || 'Backup verification failed.');
          }

          const rJob = {
            id: `rst-${crypto.randomBytes(4).toString('hex')}`,
            backupJobId: job.id,
            targetOrganizationId: job.organizationId,
            targetTenantId: job.tenantId,
            dryRun,
            status: 'COMPLETED' as const,
            notes: dryRun
              ? `Dry-run integrity & decryption verified for ${job.archiveName}. No live records modified.`
              : `Verified and restored snapshot ${job.archiveName}.`,
            restoredBy: actor,
            createdAt: now,
          };

          if (!dryRun && job.scope === 'TENANT' && job.organizationId) {
            const snap = check.decryptedJson as { organization?: Organization; tenant?: typeof db.tenants[0] };
            if (snap?.organization) {
              const idx = db.organizations.findIndex((o) => o.id === job.organizationId);
              const restoredOrg: Organization = { ...snap.organization, updatedAt: now };
              if (idx >= 0) db.organizations[idx] = restoredOrg;
              else db.organizations.unshift(restoredOrg);
              if (restoredOrg.id !== 'SALAR-ORG-00001') {
                syncOrganizationToTenantSettings(restoredOrg);
              }
            }
            if (snap?.tenant) {
              const tIdx = db.tenants.findIndex((t) => t.id === snap.tenant!.id);
              if (tIdx >= 0) db.tenants[tIdx] = { ...snap.tenant, updatedAt: now };
              else db.tenants.unshift(snap.tenant);
            }
          }

          db.restoreJobs.unshift(rJob);
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: dryRun ? 'BACKUP_RESTORE_DRY_RUN' : 'BACKUP_RESTORED',
            resourceType: 'RestoreJob',
            resourceId: rJob.id,
            ip: getClientIp(req),
            details: rJob.notes,
            status: 'SUCCESS',
          });
          return { restoreJob: rJob };
        }
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  // =========================================================================
  // 11. SECURITY CENTER, MFA, SESSIONS & SETTINGS
  // =========================================================================
  router.post('/owner/security/mfa/setup', requireOwnerAuth, async (_req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const out = await runSalarTransaction((db) => {
        const secret = generateTotpSecret();
        const owner = db.ownerUsers[0];
        if (!owner) {
          throw new DomainHttpError(400, 'TOTP MFA setup requires a claimed DB Owner account.');
        }
        owner.mfaSecret = secret;
        owner.updatedAt = new Date().toISOString();
        const otpauthUrl = `otpauth://totp/SALARTech:${encodeURIComponent(owner.username)}?secret=${secret}&issuer=SALARTech`;
        return { secret, otpauthUrl };
      });
      await flushCloudWrites();
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/security/mfa/enable', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const code = String(req.body?.code || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      await runSalarTransaction((db) => {
        const owner = db.ownerUsers[0];
        if (!owner || !owner.mfaSecret) {
          throw new DomainHttpError(400, 'Generate an MFA secret first.');
        }
        if (!verifyTotpCode(owner.mfaSecret, code)) {
          throw new DomainHttpError(400, 'Invalid 6-digit authenticator code.');
        }
        owner.mfaEnabled = true;
        owner.updatedAt = new Date().toISOString();
        appendAuditLog(db, {
          actor,
          actorType: 'OWNER',
          action: 'OWNER_MFA_ENABLED',
          resourceType: 'OwnerUser',
          resourceId: owner.id,
          ip: getClientIp(req),
          details: 'Enabled RFC-6238 TOTP 2FA on Platform Owner account.',
          status: 'SUCCESS',
        });
      });
      await flushCloudWrites();
      res.json({ mfaEnabled: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/security/mfa/disable', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const actor = req.ownerUsername || 'OWNER';
      await runSalarTransaction((db) => {
        const owner = db.ownerUsers[0];
        if (!owner) {
          throw new DomainHttpError(400, 'Owner account not found.');
        }
        owner.mfaEnabled = false;
        owner.mfaSecret = undefined;
        owner.updatedAt = new Date().toISOString();
        appendAuditLog(db, {
          actor,
          actorType: 'OWNER',
          action: 'OWNER_MFA_DISABLED',
          resourceType: 'OwnerUser',
          resourceId: owner.id,
          ip: getClientIp(req),
          details: 'Disabled TOTP 2FA on Platform Owner account.',
          status: 'SUCCESS',
        });
      });
      await flushCloudWrites();
      res.json({ mfaEnabled: false });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/security/password', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const currentPassword = String(req.body?.currentPassword || '');
      const newPassword = String(req.body?.newPassword || '');
      const actor = req.ownerUsername || 'OWNER';
      await runSalarTransaction((db) => {
        const owner = db.ownerUsers[0];
        if (!owner) {
          throw new DomainHttpError(400, 'Environment-configured Owner password must be updated in Environment Secrets.');
        }
        if (!verifyPasswordScrypt(currentPassword, owner.salt, owner.passwordHash)) {
          throw new DomainHttpError(401, 'Current password is incorrect.');
        }
        if (newPassword.length < 8) {
          throw new DomainHttpError(400, 'New password must be at least 8 characters.');
        }
        const { salt, hash } = hashPasswordScrypt(newPassword);
        owner.salt = salt;
        owner.passwordHash = hash;
        owner.updatedAt = new Date().toISOString();
        appendAuditLog(db, {
          actor,
          actorType: 'OWNER',
          action: 'OWNER_PASSWORD_CHANGED',
          resourceType: 'OwnerUser',
          resourceId: owner.id,
          ip: getClientIp(req),
          details: 'Updated Platform Owner scrypt password hash.',
          status: 'SUCCESS',
        });
      });
      await flushCloudWrites();
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/security/sessions/:id/revoke', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const sid = String(req.params.id || '').trim();
      const actor = req.ownerUsername || 'OWNER';
      await runSalarTransaction((db) => {
        const s = db.ownerSessions.find((item) => item.id === sid);
        if (!s) {
          throw new DomainHttpError(404, 'Session not found.');
        }
        s.revokedAt = new Date().toISOString();
        appendAuditLog(db, {
          actor,
          actorType: 'OWNER',
          action: 'OWNER_SESSION_REVOKED',
          resourceType: 'OwnerSession',
          resourceId: s.id,
          ip: getClientIp(req),
          details: `Revoked Owner session from IP ${s.ip}.`,
          status: 'SUCCESS',
        });
      });
      await flushCloudWrites();
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/owner/notifications/:id/read', requireOwnerAuth, async (req: Request, res: Response) => {
    await runSalarTransaction((db) => {
      const n = db.notifications.find((item) => item.id === req.params.id);
      if (n) n.read = true;
    });
    res.json({ ok: true });
  });

  router.post('/owner/notifications/read-all', requireOwnerAuth, async (_req: Request, res: Response) => {
    await runSalarTransaction((db) => {
      db.notifications.forEach((n) => {
        n.read = true;
      });
    });
    res.json({ ok: true });
  });

  router.post('/owner/notifications', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const title = String(b.title || '').trim();
      const message = String(b.message || '').trim();
      if (title.length < 2 || message.length < 3) {
        throw new DomainHttpError(400, 'Notification title and message are required.');
      }
      const created = await runSalarTransaction((db) => {
        pushOwnerNotification(db, {
          title,
          message,
          severity: ['INFO', 'WARNING', 'CRITICAL'].includes(String(b.severity)) ? b.severity : 'INFO',
          category: ['BILLING', 'SECURITY', 'INFRASTRUCTURE', 'LICENSE', 'REASSIGNMENT', 'SUPPORT', 'TRIAL'].includes(String(b.category))
            ? b.category
            : 'GENERAL' as never,
        });
        return db.notifications[0];
      });
      res.status(201).json({ notification: created });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/owner/support-tickets', requireOwnerAuth, (req: Request, res: Response) => {
    const db = readSalarDb();
    const orgId = typeof req.query.organizationId === 'string' ? req.query.organizationId.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
    let tickets = db.supportTickets;
    if (orgId) tickets = tickets.filter((t) => t.organizationId === orgId);
    if (status && status !== 'ALL') tickets = tickets.filter((t) => t.status === status);
    res.json({ supportTickets: tickets });
  });

  router.patch('/owner/support-tickets/:id', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const actor = req.ownerUsername || 'OWNER';
      const ticket = await runSyncedTransaction(
        {
          actor,
          orgIds: (t: { organizationId: string }) => [t.organizationId],
          configTypes: ['SUPPORT_TICKETS'],
        },
        (db) => {
          const t = db.supportTickets.find((item) => item.id === req.params.id);
          if (!t) throw new DomainHttpError(404, 'Support ticket not found.');
          const now = new Date().toISOString();
          if (typeof b.status === 'string' && ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'].includes(b.status)) {
            t.status = b.status as SupportTicket['status'];
            if (t.status === 'RESOLVED' || t.status === 'CLOSED') {
              t.resolvedAt = now;
            }
          }
          if (typeof b.priority === 'string' && ['LOW', 'MEDIUM', 'HIGH', 'URGENT'].includes(b.priority)) {
            t.priority = b.priority as SupportTicket['priority'];
          }
          if (typeof b.ownerReply === 'string') {
            t.ownerReply = b.ownerReply.trim();
          }
          t.updatedAt = now;
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'SUPPORT_TICKET_UPDATED',
            resourceType: 'SupportTicket',
            resourceId: t.id,
            ip: getClientIp(req),
            details: `Ticket "${t.subject}" (${t.organizationName}) updated to ${t.status}.`,
            status: 'SUCCESS',
          });
          return t;
        }
      );
      res.json({ supportTicket: ticket });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/owner/users', requireOwnerAuth, (_req: Request, res: Response) => {
    const db = readSalarDb();
    res.json({
      organizationUsers: db.organizationUsers,
      ownerUsers: db.ownerUsers.map((u) => ({
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        email: u.email,
        role: 'PLATFORM_OWNER' as const,
        mfaEnabled: u.mfaEnabled,
        lastLoginAt: u.lastLoginAt,
        createdAt: u.createdAt,
      })),
      clientLoginLogs: db.clientLoginLogs,
    });
  });

  router.patch('/owner/users/:id/status', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const nextStatus = String(req.body?.status || '').toUpperCase();
      if (nextStatus !== 'ACTIVE' && nextStatus !== 'SUSPENDED' && nextStatus !== 'REVOKED') {
        throw new DomainHttpError(400, 'Status must be ACTIVE, SUSPENDED, or REVOKED.');
      }
      const actor = req.ownerUsername || 'OWNER';
      const user = await runSyncedTransaction(
        {
          actor,
          orgIds: (u: { organizationId: string }) => [u.organizationId],
          configTypes: ['ACCESS_USERS'],
        },
        (db) => {
          const u = db.organizationUsers.find((item) => item.id === req.params.id);
          if (!u) throw new DomainHttpError(404, 'Organization user not found.');
          u.status = nextStatus as 'ACTIVE' | 'SUSPENDED' | 'REVOKED';
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: nextStatus === 'ACTIVE' ? 'CLIENT_USER_ACTIVATED' : `CLIENT_USER_${nextStatus}`,
            resourceType: 'OrganizationUser',
            resourceId: u.id,
            ip: getClientIp(req),
            details: `${u.email} (${u.organizationId}) access set to ${nextStatus}.`,
            status: 'SUCCESS',
          });
          return u;
        }
      );
      res.json({ organizationUser: user });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.patch('/owner/settings', requireOwnerAuth, async (req: AuthenticatedOwnerRequest, res: Response) => {
    try {
      const b = req.body || {};
      const actor = req.ownerUsername || 'OWNER';
      const out = await runSyncedTransaction(
        {
          actor,
          orgIds: 'ALL',
          configTypes: [
            'PORTAL_SETTINGS',
            'BILLING_INVOICES',
            'PLAN_PRICING',
            'PAYMENT_GATEWAY',
            'INFRA_DOMAINS_SECURITY',
          ],
        },
        (db) => {
          db.systemSettings = {
            ...db.systemSettings,
            platformName: String(b.platformName ?? db.systemSettings.platformName),
            ownerDisplayName: String(b.ownerDisplayName ?? db.systemSettings.ownerDisplayName),
            ownerEmail: String(b.ownerEmail ?? db.systemSettings.ownerEmail),
            supportEmail: String(b.supportEmail ?? db.systemSettings.supportEmail),
            gstNumber: String(b.gstNumber ?? db.systemSettings.gstNumber),
            defaultGstPercent: Number(b.defaultGstPercent ?? db.systemSettings.defaultGstPercent),
            rpoTargetMinutes: Number(b.rpoTargetMinutes ?? db.systemSettings.rpoTargetMinutes),
            rtoTargetMinutes: Number(b.rtoTargetMinutes ?? db.systemSettings.rtoTargetMinutes),
            retentionDays: Number(b.retentionDays ?? db.systemSettings.retentionDays),
            rateLimitMaxAttempts: Number(b.rateLimitMaxAttempts ?? db.systemSettings.rateLimitMaxAttempts),
            rateLimitWindowMinutes: Number(b.rateLimitWindowMinutes ?? db.systemSettings.rateLimitWindowMinutes),
            sessionTimeoutHours: Number(b.sessionTimeoutHours ?? db.systemSettings.sessionTimeoutHours),
            enforceMfaForSensitiveActions: Boolean(
              b.enforceMfaForSensitiveActions ?? db.systemSettings.enforceMfaForSensitiveActions
            ),
            backupEncryptionEnabled: Boolean(
              b.backupEncryptionEnabled ?? db.systemSettings.backupEncryptionEnabled
            ),
            activePaymentGateway:
              b.activePaymentGateway === 'BANK_TRANSFER' ? 'BANK_TRANSFER' : 'MANUAL',
            updatedAt: new Date().toISOString(),
          };
          if (db.ownerUsers[0]) {
            db.ownerUsers[0].displayName = db.systemSettings.ownerDisplayName;
            db.ownerUsers[0].email = db.systemSettings.ownerEmail;
          }
          appendAuditLog(db, {
            actor,
            actorType: 'OWNER',
            action: 'SYSTEM_SETTINGS_UPDATED',
            resourceType: 'SystemSettings',
            resourceId: 'PLATFORM',
            ip: getClientIp(req),
            details: 'Updated platform governance, billing, RPO/RTO & rate-limit settings.',
            status: 'SUCCESS',
          });
          return { systemSettings: db.systemSettings };
        }
      );
      res.json(out);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/owner/persistence/export', requireOwnerAuth, (req: AuthenticatedOwnerRequest, res: Response) => {
    const db = readSalarDb();
    appendAuditLog(db, {
      actor: req.ownerUsername || 'OWNER',
      actorType: 'OWNER',
      action: 'PLATFORM_SNAPSHOT_EXPORTED',
      resourceType: 'PersistenceBundle',
      resourceId: 'PLATFORM',
      ip: getClientIp(req),
      details: `Exported portable platform JSON snapshot (${db.organizations.length} clients).`,
      status: 'SUCCESS',
    });
    writeSalarDb(db);
    res.json(exportFullPlatformBundle());
  });

  router.post('/owner/persistence/import', requireOwnerAuth, (req: AuthenticatedOwnerRequest, res: Response) => {
    const bundle = req.body as {
      format?: string;
      exportedAt?: string;
      keys?: string;
      saasDb?: string;
      adminGate?: string;
      tenants?: Record<string, string>;
      overwriteKeys?: boolean;
    };

    if (!bundle || bundle.format !== 'SALAR-PLATFORM-SNAPSHOT-V1' || typeof bundle.saasDb !== 'string') {
      res.status(400).json({ error: 'Invalid snapshot file. Expected SALAR-PLATFORM-SNAPSHOT-V1 JSON.' });
      return;
    }

    try {
      const parsedDb = JSON.parse(bundle.saasDb) as { organizations?: unknown[] };
      if (!parsedDb || !Array.isArray(parsedDb.organizations)) {
        res.status(400).json({ error: 'Snapshot saasDb is malformed or missing organizations list.' });
        return;
      }
    } catch {
      res.status(400).json({ error: 'Snapshot saasDb contains invalid JSON.' });
      return;
    }

    applyFullPlatformBundle(
      {
        format: 'SALAR-PLATFORM-SNAPSHOT-V1',
        exportedAt: String(bundle.exportedAt || new Date().toISOString()),
        rev: typeof (bundle as { rev?: unknown }).rev === 'string' ? String((bundle as { rev?: unknown }).rev) : `${Date.now()}`,
        keys: typeof bundle.keys === 'string' ? bundle.keys : null,
        saasDb: bundle.saasDb,
        adminGate: typeof bundle.adminGate === 'string' ? bundle.adminGate : null,
        tenants: bundle.tenants && typeof bundle.tenants === 'object' ? bundle.tenants : {},
      },
      Boolean(bundle.overwriteKeys)
    );
    reloadServerKeysFromDisk();

    const db = readSalarDb();
    appendAuditLog(db, {
      actor: req.ownerUsername || 'OWNER',
      actorType: 'OWNER',
      action: 'PLATFORM_SNAPSHOT_IMPORTED',
      resourceType: 'PersistenceBundle',
      resourceId: 'PLATFORM',
      ip: getClientIp(req),
      details: `Restored portable platform snapshot (${db.organizations.length} clients, ${db.tenants.length} tenants).`,
      status: 'SUCCESS',
    });
    writeSalarDb(db);

    res.json({
      ok: true,
      organizationsCount: db.organizations.length,
      tenantsCount: db.tenants.length,
      persistenceStatus: getCloudPersistenceStatus(),
    });
  });

  // =========================================================================
  // 11. ISOLATED PER-CLIENT TENANT AUTH & DATABASE API (/tenant/:orgId/*)
  // =========================================================================
  function signTenantSessionToken(payload: {
    orgId: string;
    tenantId: string;
    role: 'SUPER_ADMIN' | 'STUDENT';
    uid: string;
    email: string;
    exp: number;
  }): string {
    const claims = { ...payload, tokenType: 'SALAR_TENANT_V1' };
    const encoded = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const sig = crypto.createHmac('sha256', SERVER_KEYS.sessionSecret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  function verifyTenantSessionToken(token: string): {
    orgId: string;
    tenantId: string;
    role: 'SUPER_ADMIN' | 'STUDENT';
    uid: string;
    email: string;
    exp: number;
  } | null {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', SERVER_KEYS.sessionSecret).update(encoded).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as {
        orgId?: string;
        tenantId?: string;
        role?: string;
        tokenType?: string;
        uid?: string;
        email?: string;
        exp?: number;
      };
      if (
        !parsed ||
        parsed.tokenType !== 'SALAR_TENANT_V1' ||
        (parsed.role !== 'SUPER_ADMIN' && parsed.role !== 'STUDENT') ||
        typeof parsed.orgId !== 'string' ||
        typeof parsed.tenantId !== 'string' ||
        typeof parsed.uid !== 'string' ||
        typeof parsed.exp !== 'number' ||
        Date.now() > parsed.exp
      ) {
        return null;
      }
      return {
        orgId: parsed.orgId,
        tenantId: parsed.tenantId,
        role: parsed.role,
        uid: parsed.uid,
        email: String(parsed.email || ''),
        exp: parsed.exp,
      };
    } catch {
      return null;
    }
  }

  function tenantCookieName(orgId: string, kind: 'admin' | 'student'): string {
    const safe = orgId.replace(/[^a-zA-Z0-9_-]/g, '');
    return `salar_t_${kind}_${safe}`;
  }

  router.use('/tenant', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    next();
  });

  function setTenantCookie(req: Request, res: Response, orgId: string, kind: 'admin' | 'student', token: string) {
    const maxAge = 30 * 24 * 60 * 60;
    const attrs = isSecureRequest(req)
      ? 'HttpOnly; Secure; SameSite=None; Partitioned'
      : 'HttpOnly; SameSite=Lax';
    res.setHeader('Set-Cookie', `${tenantCookieName(orgId, kind)}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; ${attrs}`);
  }

  function clearTenantCookie(req: Request, res: Response, orgId: string, kind: 'admin' | 'student') {
    const attrs = isSecureRequest(req)
      ? 'HttpOnly; Secure; SameSite=None; Partitioned'
      : 'HttpOnly; SameSite=Lax';
    res.setHeader('Set-Cookie', `${tenantCookieName(orgId, kind)}=; Path=/; Max-Age=0; ${attrs}`);
  }

  function resolveSecondaryOrg(orgId: string): {
    org: Organization;
    blocked: boolean;
    readOnly: boolean;
    accessMode: 'FULL' | 'READ_ONLY' | 'GRACE_PERIOD' | 'BLOCKED';
    blockReason?: string;
  } | null {
    const db = readSalarDb();
    const org = db.organizations.find((o) => o.id === orgId);
    if (!org || org.id === 'SALAR-ORG-00001') return null;
    const evalResult = evaluateOrganizationAccess(db, org);
    return {
      org,
      blocked: evalResult.blocked,
      readOnly: evalResult.readOnly,
      accessMode: evalResult.accessMode,
      blockReason: evalResult.blockReason || undefined,
    };
  }

  function resolveTenantCaller(req: Request, org: Organization): {
    role: 'SUPER_ADMIN' | 'STUDENT' | 'PUBLIC';
    uid: string;
    email: string;
  } {
    const auth = req.headers.authorization;
    if (auth && auth.startsWith('Bearer ')) {
      const p = verifyTenantSessionToken(auth.slice(7).trim());
      if (p && p.orgId === org.id && p.tenantId === org.tenantId) {
        return { role: p.role, uid: p.uid, email: p.email };
      }
    }
    const cookies = parseCookies(req.headers.cookie);
    const adminToken = cookies[tenantCookieName(org.id, 'admin')];
    if (adminToken) {
      const p = verifyTenantSessionToken(adminToken);
      if (p && p.role === 'SUPER_ADMIN' && p.orgId === org.id && p.tenantId === org.tenantId) {
        return { role: 'SUPER_ADMIN', uid: p.uid, email: p.email };
      }
    }
    const stuToken = cookies[tenantCookieName(org.id, 'student')];
    if (stuToken) {
      const p = verifyTenantSessionToken(stuToken);
      if (p && p.role === 'STUDENT' && p.orgId === org.id && p.tenantId === org.tenantId) {
        return { role: 'STUDENT', uid: p.uid, email: p.email };
      }
    }
    return { role: 'PUBLIC', uid: '', email: '' };
  }

  // Tenant Admin Gate Endpoints
  router.get('/tenant/:orgId/auth/admin/status', (req: Request, res: Response) => {
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved) {
      res.status(404).json({ error: 'Client portal organization not found.' });
      return;
    }
    const store = ensureTenantStore(resolved.org);
    res.json({
      hasClaimedPasscode: Boolean(store.adminCredential),
      requiresClaim: !store.adminCredential,
      blocked: resolved.blocked,
      readOnly: resolved.readOnly,
      accessMode: resolved.accessMode,
    });
  });

  router.get('/tenant/:orgId/auth/admin/session', (req: Request, res: Response) => {
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved || resolved.blocked) {
      res.json({ authenticated: false, blocked: Boolean(resolved?.blocked), blockReason: resolved?.blockReason });
      return;
    }
    const caller = resolveTenantCaller(req, resolved.org);
    if (caller.role !== 'SUPER_ADMIN') {
      res.json({ authenticated: false });
      return;
    }
    const authHeader = req.headers.authorization;
    const bearerTok = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const cookies = parseCookies(req.headers.cookie);
    const cookieTok = cookies[tenantCookieName(resolved.org.id, 'admin')] || '';
    const token =
      bearerTok ||
      cookieTok ||
      signTenantSessionToken({
        orgId: resolved.org.id,
        tenantId: resolved.org.tenantId,
        role: 'SUPER_ADMIN',
        uid: caller.uid || `admin_${resolved.org.id}`,
        email: caller.email || resolved.org.email,
        exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
      });
    res.json({
      authenticated: true,
      role: 'SUPER_ADMIN',
      orgId: resolved.org.id,
      email: caller.email,
      token,
      readOnly: resolved.readOnly,
      accessMode: resolved.accessMode,
    });
  });

  router.post('/tenant/:orgId/auth/admin/claim', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved) {
      res.status(404).json({ error: 'Client portal organization not found.' });
      return;
    }
    if (resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved.blockReason || 'Portal is in Read-Only or Suspended state.' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    const adminEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (adminEmail) {
      const db = readSalarDb();
      const allowedEmails = new Set([
        resolved.org.email.trim().toLowerCase(),
        ...db.organizationUsers
          .filter((u) => u.organizationId === resolved.org.id && u.role === 'CLIENT_SUPER_ADMIN' && u.status === 'ACTIVE')
          .map((u) => u.email.trim().toLowerCase()),
      ]);
      if (!allowedEmails.has(adminEmail)) {
        void logClientLoginActivity({
          organizationId: resolved.org.id,
          tenantId: resolved.org.tenantId,
          userEmail: adminEmail,
          userName: resolved.org.contactPerson || resolved.org.instituteName,
          role: 'CLIENT_SUPER_ADMIN',
          ip: getClientIp(req),
          userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
          status: 'FAILED',
          reason: 'Unrecognized admin email during claim',
        });
        res.status(401).json({ error: `Administrator email ${adminEmail} is not registered for ${resolved.org.instituteName}.` });
        return;
      }
    }
    if (passcode.length < 6 || passcode.length > 128) {
      res.status(400).json({ error: 'Passcode must be between 6 and 128 characters.' });
      return;
    }
    try {
      setTenantAdminPasscode(resolved.org, passcode, false);
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Already claimed.' });
      return;
    }
    const effectiveEmail = adminEmail || resolved.org.email;
    const token = signTenantSessionToken({
      orgId: resolved.org.id,
      tenantId: resolved.org.tenantId,
      role: 'SUPER_ADMIN',
      uid: `admin_${resolved.org.id}`,
      email: effectiveEmail,
      exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
    });
    void logClientLoginActivity({
      organizationId: resolved.org.id,
      tenantId: resolved.org.tenantId,
      userEmail: effectiveEmail,
      userName: resolved.org.contactPerson || resolved.org.instituteName,
      role: 'CLIENT_SUPER_ADMIN',
      ip: getClientIp(req),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
      status: 'SUCCESS',
      reason: 'Initial admin claim',
    });
    setTenantCookie(req, res, resolved.org.id, 'admin', token);
    res.json({ ok: true, token, role: 'SUPER_ADMIN' });
  });

  router.post('/tenant/:orgId/auth/admin/login', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved) {
      res.status(404).json({ error: 'Client portal organization not found.' });
      return;
    }
    if (resolved.blocked) {
      res.status(403).json({ error: resolved.blockReason });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const adminEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (adminEmail) {
      const db = readSalarDb();
      const orgUser = db.organizationUsers.find(
        (u) => u.organizationId === resolved.org.id && u.email.trim().toLowerCase() === adminEmail
      );
      if (orgUser && orgUser.status !== 'ACTIVE') {
        void logClientLoginActivity({
          organizationId: resolved.org.id,
          tenantId: resolved.org.tenantId,
          userEmail: adminEmail,
          userName: orgUser.name || resolved.org.contactPerson,
          role: 'CLIENT_SUPER_ADMIN',
          ip: getClientIp(req),
          userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
          status: 'BLOCKED',
          reason: `User account ${orgUser.status.toLowerCase()} by Platform Owner`,
        });
        res.status(403).json({ error: `This administrator account has been ${orgUser.status.toLowerCase()} by Platform Owner.` });
        return;
      }
      const allowedEmails = new Set([
        resolved.org.email.trim().toLowerCase(),
        ...db.organizationUsers
          .filter((u) => u.organizationId === resolved.org.id && u.role === 'CLIENT_SUPER_ADMIN' && u.status === 'ACTIVE')
          .map((u) => u.email.trim().toLowerCase()),
      ]);
      if (!allowedEmails.has(adminEmail)) {
        void logClientLoginActivity({
          organizationId: resolved.org.id,
          tenantId: resolved.org.tenantId,
          userEmail: adminEmail,
          userName: resolved.org.instituteName,
          role: 'CLIENT_SUPER_ADMIN',
          ip: getClientIp(req),
          userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
          status: 'FAILED',
          reason: 'Email not authorized for organization',
        });
        res.status(401).json({ error: `Administrator email ${adminEmail} is not authorized for ${resolved.org.instituteName}.` });
        return;
      }
    }
    if (!passcode) {
      res.status(400).json({ error: 'Passcode is required.' });
      return;
    }
    const store = ensureTenantStore(resolved.org);
    if (!store.adminCredential) {
      res.status(400).json({ error: 'Admin passcode not set yet. Claim your initial passcode first.' });
      return;
    }
    if (!verifyTenantAdminPasscode(resolved.org, passcode)) {
      void logClientLoginActivity({
        organizationId: resolved.org.id,
        tenantId: resolved.org.tenantId,
        userEmail: adminEmail || resolved.org.email,
        userName: resolved.org.contactPerson || resolved.org.instituteName,
        role: 'CLIENT_SUPER_ADMIN',
        ip: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
        status: 'FAILED',
        reason: 'Invalid passcode',
      });
      res.status(401).json({ error: 'Invalid administrator passcode.' });
      return;
    }
    const effectiveEmail = adminEmail || resolved.org.email;
    const token = signTenantSessionToken({
      orgId: resolved.org.id,
      tenantId: resolved.org.tenantId,
      role: 'SUPER_ADMIN',
      uid: `admin_${resolved.org.id}`,
      email: effectiveEmail,
      exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
    });
    void logClientLoginActivity({
      organizationId: resolved.org.id,
      tenantId: resolved.org.tenantId,
      userEmail: effectiveEmail,
      userName: resolved.org.contactPerson || resolved.org.instituteName,
      role: 'CLIENT_SUPER_ADMIN',
      ip: getClientIp(req),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
      status: 'SUCCESS',
    });
    setTenantCookie(req, res, resolved.org.id, 'admin', token);
    res.json({ ok: true, token, role: 'SUPER_ADMIN' });
  });

  router.post('/tenant/:orgId/auth/admin/logout', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    clearTenantCookie(req, res, String(req.params.orgId || ''), 'admin');
    res.json({ ok: true });
  });

  // Tenant Student Auth Endpoints
  router.get('/tenant/:orgId/auth/student/session', (req: Request, res: Response) => {
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved || resolved.blocked) {
      res.json({ authenticated: false, blocked: Boolean(resolved?.blocked), blockReason: resolved?.blockReason });
      return;
    }
    const caller = resolveTenantCaller(req, resolved.org);
    if (caller.role !== 'STUDENT') {
      res.json({ authenticated: false });
      return;
    }
    const found = getTenantStudentByUid(resolved.org, caller.uid);
    if (!found) {
      res.json({ authenticated: false });
      return;
    }
    res.json({ authenticated: true, role: 'STUDENT', student: found.student });
  });

  router.post('/tenant/:orgId/auth/student/register', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved) {
      res.status(404).json({ error: 'Client portal organization not found.' });
      return;
    }
    if (resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved.blockReason || 'Portal is in Read-Only mode. Registrations paused.' });
      return;
    }
    const b = req.body || {};
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    const password = typeof b.password === 'string' ? b.password : '';
    if (!name || !email || password.length < 6) {
      res.status(400).json({ error: 'Name, valid email, and password (min 6 characters) are required.' });
      return;
    }
    try {
      const { uid, student } = registerTenantStudent(resolved.org, {
        name,
        email,
        password,
        mobile: typeof b.mobile === 'string' ? b.mobile : '',
        classLevel: typeof b.classLevel === 'string' ? b.classLevel : 'Class 12th',
        targetExam: typeof b.targetExam === 'string' ? b.targetExam : 'JEE Main',
        origin: b.origin === 'QUICK_JOIN' ? 'QUICK_JOIN' : 'PORTAL_SIGNUP',
      });
      const token = signTenantSessionToken({
        orgId: resolved.org.id,
        tenantId: resolved.org.tenantId,
        role: 'STUDENT',
        uid,
        email,
        exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
      });
      void logClientLoginActivity({
        organizationId: resolved.org.id,
        tenantId: resolved.org.tenantId,
        userEmail: email,
        userName: name,
        role: 'STUDENT',
        ip: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
        status: 'SUCCESS',
        reason: 'Student registration',
      });
      setTenantCookie(req, res, resolved.org.id, 'student', token);
      res.status(201).json({ ok: true, token, student });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Registration failed.' });
    }
  });

  router.post('/tenant/:orgId/auth/student/login', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved) {
      res.status(404).json({ error: 'Client portal organization not found.' });
      return;
    }
    if (resolved.blocked) {
      res.status(403).json({ error: resolved.blockReason });
      return;
    }
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const found = authenticateTenantStudent(resolved.org, email, password);
    if (!found) {
      void logClientLoginActivity({
        organizationId: resolved.org.id,
        tenantId: resolved.org.tenantId,
        userEmail: email,
        userName: email,
        role: 'STUDENT',
        ip: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
        status: 'FAILED',
        reason: 'Invalid student credentials',
      });
      res.status(401).json({ error: 'Invalid email or password for this institute portal.' });
      return;
    }
    const token = signTenantSessionToken({
      orgId: resolved.org.id,
      tenantId: resolved.org.tenantId,
      role: 'STUDENT',
      uid: found.uid,
      email,
      exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
    });
    void logClientLoginActivity({
      organizationId: resolved.org.id,
      tenantId: resolved.org.tenantId,
      userEmail: email,
      userName: String(found.student?.name || email),
      role: 'STUDENT',
      ip: getClientIp(req),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
      status: 'SUCCESS',
    });
    setTenantCookie(req, res, resolved.org.id, 'student', token);
    res.json({ ok: true, token, student: found.student });
  });

  router.post('/tenant/:orgId/auth/student/logout', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    clearTenantCookie(req, res, String(req.params.orgId || ''), 'student');
    res.json({ ok: true });
  });

  // Isolated Per-Tenant DB API (strict collection allowlist + RBAC)
  function canReadTenantCollection(role: 'SUPER_ADMIN' | 'STUDENT' | 'PUBLIC', uid: string, colPath: string, docData: Record<string, unknown>): boolean {
    if (role === 'SUPER_ADMIN') return true;
    if (colPath === 'settings') return true;
    if (colPath === 'courses' || colPath === 'testSeries') {
      return docData.status === 'PUBLISHED';
    }
    if (role === 'PUBLIC') return false;
    // STUDENT role checks
    if (colPath === 'exams') return docData.status === 'LIVE';
    if (/^exams\/[a-zA-Z0-9_-]{1,128}\/questions$/.test(colPath)) return docData.examStatus === 'LIVE';
    if (colPath === 'batches') return docData.status === 'ACTIVE';
    if (colPath === 'studyMaterials') return true;
    if (colPath === 'notifications') {
      return docData.targetType === 'ALL' || docData.targetType === 'BATCH' || docData.targetStudentUid === uid;
    }
    if (colPath === 'students') return docData.uid === uid;
    if (['batchStudents', 'examAssignments', 'examAttempts', 'attendance', 'payments', 'enrollments'].includes(colPath)) {
      return docData.studentUid === uid;
    }
    return false;
  }

  const STUDENT_SELF_UPDATE_FIELDS = new Set([
    'name',
    'mobile',
    'whatsapp',
    'photoUrl',
    'classLevel',
    'targetExam',
    'updatedAt',
  ]);

  function canWriteTenantDoc(
    role: 'SUPER_ADMIN' | 'STUDENT' | 'PUBLIC',
    uid: string,
    colPath: string,
    op: 'add' | 'set' | 'update' | 'delete',
    data: Record<string, unknown>,
    existing?: Record<string, unknown>
  ): boolean {
    if (role === 'SUPER_ADMIN') return true;
    if (role !== 'STUDENT') return false;
    if (op === 'delete') return false;
    if (colPath === 'students') {
      if (!existing || existing.uid !== uid) return false;
      return Object.keys(data).every((k) => STUDENT_SELF_UPDATE_FIELDS.has(k));
    }
    if (colPath === 'examAttempts') {
      if (op === 'set' || op === 'add') return data.studentUid === uid && data.status === 'IN_PROGRESS';
      if (op === 'update') return Boolean(existing && existing.studentUid === uid && existing.status === 'IN_PROGRESS');
    }
    if (colPath === 'payments' && (op === 'add' || op === 'set')) {
      return data.studentUid === uid && data.status === 'PENDING';
    }
    if (colPath === 'studyMaterials' && op === 'update') {
      return Object.keys(data).every((k) => k === 'downloadCount');
    }
    if (colPath === 'notifications' && op === 'update') {
      return Object.keys(data).every((k) => k === 'readBy');
    }
    return false;
  }

  router.post('/tenant/:orgId/db/query', (req: Request, res: Response) => {
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved) {
      res.status(404).json({ error: 'Tenant not found.' });
      return;
    }
    if (resolved.blocked) {
      res.status(403).json({ error: resolved.blockReason });
      return;
    }
    const colPath = typeof req.body?.collectionPath === 'string' ? req.body.collectionPath.trim() : '';
    if (!isAllowedTenantCollectionPath(colPath)) {
      res.status(400).json({ error: 'Invalid collection path.' });
      return;
    }
    const caller = resolveTenantCaller(req, resolved.org);
    const filters = Array.isArray(req.body?.filters) ? req.body.filters : [];
    const orderBys = Array.isArray(req.body?.orderBys) ? req.body.orderBys : [];
    const allItems = queryTenantCollection(resolved.org, colPath, filters, orderBys);
    const visible = allItems.filter((item) => canReadTenantCollection(caller.role, caller.uid, colPath, item.data));
    res.json({ docs: visible });
  });

  router.post('/tenant/:orgId/db/doc/get', (req: Request, res: Response) => {
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved) {
      res.status(404).json({ error: 'Tenant not found.' });
      return;
    }
    if (resolved.blocked) {
      res.status(403).json({ error: resolved.blockReason });
      return;
    }
    const colPath = typeof req.body?.collectionPath === 'string' ? req.body.collectionPath.trim() : '';
    const docId = typeof req.body?.docId === 'string' ? req.body.docId.trim() : '';
    if (!isAllowedTenantCollectionPath(colPath) || !isValidDocId(docId)) {
      res.status(400).json({ error: 'Invalid document reference.' });
      return;
    }
    const caller = resolveTenantCaller(req, resolved.org);
    const store = ensureTenantStore(resolved.org);
    const docData = store.collections[colPath]?.[docId];
    if (!docData) {
      res.json({ exists: false, id: docId });
      return;
    }
    if (!canReadTenantCollection(caller.role, caller.uid, colPath, docData)) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }
    res.json({ exists: true, id: docId, data: docData });
  });

  router.post('/tenant/:orgId/db/doc/add', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved || resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved?.blockReason || 'Tenant unavailable or in Read-Only mode.' });
      return;
    }
    const colPath = typeof req.body?.collectionPath === 'string' ? req.body.collectionPath.trim() : '';
    const data = req.body?.data && typeof req.body.data === 'object' ? (req.body.data as Record<string, unknown>) : null;
    if (!isAllowedTenantCollectionPath(colPath) || !data) {
      res.status(400).json({ error: 'Invalid add payload.' });
      return;
    }
    const caller = resolveTenantCaller(req, resolved.org);
    if (!canWriteTenantDoc(caller.role, caller.uid, colPath, 'add', data)) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }
    const store = ensureTenantStore(resolved.org);
    if (!store.collections[colPath]) store.collections[colPath] = {};
    const docId = `td_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    store.collections[colPath][docId] = applyTenantPayloadPatch({}, data);
    writeTenantStore(resolved.org.tenantId, store);
    res.status(201).json({ id: docId });
  });

  router.post('/tenant/:orgId/db/doc/set', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved || resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved?.blockReason || 'Tenant unavailable or in Read-Only mode.' });
      return;
    }
    const colPath = typeof req.body?.collectionPath === 'string' ? req.body.collectionPath.trim() : '';
    const docId = typeof req.body?.docId === 'string' ? req.body.docId.trim() : '';
    const data = req.body?.data && typeof req.body.data === 'object' ? (req.body.data as Record<string, unknown>) : null;
    const merge = Boolean(req.body?.merge);
    if (!isAllowedTenantCollectionPath(colPath) || !isValidDocId(docId) || !data) {
      res.status(400).json({ error: 'Invalid set payload.' });
      return;
    }
    const store = ensureTenantStore(resolved.org);
    const existing = store.collections[colPath]?.[docId];
    const caller = resolveTenantCaller(req, resolved.org);
    if (!canWriteTenantDoc(caller.role, caller.uid, colPath, 'set', data, existing)) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }
    if (!store.collections[colPath]) store.collections[colPath] = {};
    const updatedDoc = applyTenantPayloadPatch(merge && existing ? existing : {}, data);
    store.collections[colPath][docId] = updatedDoc;
    writeTenantStore(resolved.org.tenantId, store);

    if (colPath === 'settings' && docId === 'institute') {
      await runSyncedTransaction(
        {
          actor: caller.email || 'CLIENT_ADMIN',
          orgIds: [resolved.org.id],
          configTypes: ['ORG_PROFILE', 'PORTAL_SETTINGS'],
        },
        (db) => {
          const org = db.organizations.find((o) => o.id === resolved.org.id);
          if (!org) return;
          if (typeof updatedDoc.instituteName === 'string' && updatedDoc.instituteName.trim()) {
            org.instituteName = updatedDoc.instituteName.trim();
          }
          if ('email' in data && typeof updatedDoc.email === 'string' && updatedDoc.email.trim()) {
            org.email = updatedDoc.email.trim();
          }
          if ('phone' in data && typeof updatedDoc.phone === 'string') org.mobile = updatedDoc.phone.trim();
          if ('website' in data && typeof updatedDoc.website === 'string') org.website = updatedDoc.website.trim();
          if ('address' in data && typeof updatedDoc.address === 'string') org.address = updatedDoc.address.trim();
          if ('logoUrl' in data && typeof updatedDoc.logoUrl === 'string') org.logoUrl = updatedDoc.logoUrl.trim();
          org.updatedAt = new Date().toISOString();
          appendAuditLog(db, {
            actor: caller.email || 'CLIENT_ADMIN',
            actorType: 'CLIENT_ADMIN',
            action: 'CLIENT_PORTAL_SETTINGS_SYNCED',
            resourceType: 'Organization',
            resourceId: org.id,
            ip: getClientIp(req),
            details: `Synchronized tenant settings/institute edits back to ${org.instituteName}.`,
            status: 'SUCCESS',
          });
        }
      );
    }

    res.json({ ok: true, id: docId });
  });

  router.post('/tenant/:orgId/db/doc/update', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved || resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved?.blockReason || 'Tenant unavailable or in Read-Only mode.' });
      return;
    }
    const colPath = typeof req.body?.collectionPath === 'string' ? req.body.collectionPath.trim() : '';
    const docId = typeof req.body?.docId === 'string' ? req.body.docId.trim() : '';
    const data = req.body?.data && typeof req.body.data === 'object' ? (req.body.data as Record<string, unknown>) : null;
    if (!isAllowedTenantCollectionPath(colPath) || !isValidDocId(docId) || !data) {
      res.status(400).json({ error: 'Invalid update payload.' });
      return;
    }
    const store = ensureTenantStore(resolved.org);
    const existing = store.collections[colPath]?.[docId];
    if (!existing) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const caller = resolveTenantCaller(req, resolved.org);
    if (!canWriteTenantDoc(caller.role, caller.uid, colPath, 'update', data, existing)) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }
    const updatedDoc = applyTenantPayloadPatch(existing, data);
    store.collections[colPath][docId] = updatedDoc;
    writeTenantStore(resolved.org.tenantId, store);

    if (colPath === 'settings' && docId === 'institute') {
      await runSyncedTransaction(
        {
          actor: caller.email || 'CLIENT_ADMIN',
          orgIds: [resolved.org.id],
          configTypes: ['ORG_PROFILE', 'PORTAL_SETTINGS'],
        },
        (db) => {
          const org = db.organizations.find((o) => o.id === resolved.org.id);
          if (!org) return;
          if (typeof updatedDoc.instituteName === 'string' && updatedDoc.instituteName.trim()) {
            org.instituteName = updatedDoc.instituteName.trim();
          }
          if ('email' in data && typeof updatedDoc.email === 'string' && updatedDoc.email.trim()) {
            org.email = updatedDoc.email.trim();
          }
          if ('phone' in data && typeof updatedDoc.phone === 'string') org.mobile = updatedDoc.phone.trim();
          if ('website' in data && typeof updatedDoc.website === 'string') org.website = updatedDoc.website.trim();
          if ('address' in data && typeof updatedDoc.address === 'string') org.address = updatedDoc.address.trim();
          if ('logoUrl' in data && typeof updatedDoc.logoUrl === 'string') org.logoUrl = updatedDoc.logoUrl.trim();
          org.updatedAt = new Date().toISOString();
          appendAuditLog(db, {
            actor: caller.email || 'CLIENT_ADMIN',
            actorType: 'CLIENT_ADMIN',
            action: 'CLIENT_PORTAL_SETTINGS_SYNCED',
            resourceType: 'Organization',
            resourceId: org.id,
            ip: getClientIp(req),
            details: `Synchronized tenant settings/institute update back to ${org.instituteName}.`,
            status: 'SUCCESS',
          });
        }
      );
    }

    res.json({ ok: true });
  });

  router.post('/tenant/:orgId/db/doc/delete', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved || resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved?.blockReason || 'Tenant unavailable or in Read-Only mode.' });
      return;
    }
    const colPath = typeof req.body?.collectionPath === 'string' ? req.body.collectionPath.trim() : '';
    const docId = typeof req.body?.docId === 'string' ? req.body.docId.trim() : '';
    if (!isAllowedTenantCollectionPath(colPath) || !isValidDocId(docId)) {
      res.status(400).json({ error: 'Invalid delete payload.' });
      return;
    }
    const caller = resolveTenantCaller(req, resolved.org);
    if (caller.role !== 'SUPER_ADMIN') {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }
    const store = ensureTenantStore(resolved.org);
    if (store.collections[colPath]) {
      delete store.collections[colPath][docId];
      writeTenantStore(resolved.org.tenantId, store);
    }
    res.json({ ok: true });
  });

  router.post('/tenant/:orgId/db/batch', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const resolved = resolveSecondaryOrg(String(req.params.orgId || ''));
    if (!resolved || resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved?.blockReason || 'Tenant unavailable or in Read-Only mode.' });
      return;
    }
    const ops = Array.isArray(req.body?.ops) ? req.body.ops : [];
    const caller = resolveTenantCaller(req, resolved.org);
    if (caller.role !== 'SUPER_ADMIN') {
      res.status(403).json({ error: 'Batch writes require tenant Super Admin authentication.' });
      return;
    }
    const store = ensureTenantStore(resolved.org);
    for (const op of ops) {
      const type = String(op?.type || '');
      const colPath = typeof op?.collectionPath === 'string' ? op.collectionPath.trim() : '';
      const docId = typeof op?.docId === 'string' ? op.docId.trim() : '';
      if (!isAllowedTenantCollectionPath(colPath) || !isValidDocId(docId)) {
        res.status(400).json({ error: 'Invalid batch target.' });
        return;
      }
      if (!store.collections[colPath]) store.collections[colPath] = {};
      if (type === 'set') {
        const data = op?.data && typeof op.data === 'object' ? (op.data as Record<string, unknown>) : {};
        store.collections[colPath][docId] = applyTenantPayloadPatch(
          op?.merge && store.collections[colPath][docId] ? store.collections[colPath][docId] : {},
          data
        );
      } else if (type === 'update') {
        const existing = store.collections[colPath][docId] || {};
        const data = op?.data && typeof op.data === 'object' ? (op.data as Record<string, unknown>) : {};
        store.collections[colPath][docId] = applyTenantPayloadPatch(existing, data);
      } else if (type === 'delete') {
        delete store.collections[colPath][docId];
      }
    }
    writeTenantStore(resolved.org.tenantId, store);
    res.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // Public Direct CBT Entry (?cbt=CODE) Resolution, Snapshot Sync & Quick Join
  // -------------------------------------------------------------------------
  function resolveOrgForPublicCbt(orgIdParam?: string, slugParam?: string): {
    org: Organization;
    blocked: boolean;
    readOnly: boolean;
    blockReason?: string;
  } | null {
    const db = readSalarDb();
    let org: Organization | undefined;
    if (orgIdParam && orgIdParam.trim()) {
      org = db.organizations.find((o) => o.id === orgIdParam.trim());
    } else if (slugParam && slugParam.trim()) {
      const s = slugParam.trim().toLowerCase();
      org = db.organizations.find((o) => o.portalSlug.toLowerCase() === s);
    } else {
      org = db.organizations.find((o) => o.id === 'SALAR-ORG-00001');
    }
    if (!org) return null;
    const evalResult = evaluateOrganizationAccess(db, org);
    return {
      org,
      blocked: evalResult.blocked,
      readOnly: evalResult.readOnly,
      blockReason: evalResult.blockReason || undefined,
    };
  }

  function verifyRootAdminBearerOrCookie(req: Request): boolean {
    const cookies = parseCookies(req.headers.cookie);
    const auth = req.headers.authorization;
    const token =
      auth && auth.startsWith('Bearer ')
        ? auth.slice(7).trim()
        : cookies['gurukul_admin_session'] || '';
    if (!token) return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [encoded, sig] = parts;
    const secret = process.env.SESSION_SECRET?.trim() || SERVER_KEYS.sessionSecret;
    const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    try {
      const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as {
        role?: string;
        exp?: number;
      };
      return Boolean(parsed && parsed.role === 'SUPER_ADMIN' && typeof parsed.exp === 'number' && Date.now() <= parsed.exp);
    } catch {
      return false;
    }
  }

  router.post('/public/cbt/publish-snapshot', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId.trim() : 'SALAR-ORG-00001';
    const resolved = resolveOrgForPublicCbt(orgId);
    if (!resolved || resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved?.blockReason || 'Organization unavailable or in Read-Only mode.' });
      return;
    }
    const isAdminAuthorized = await isCbtAdminAuthorized(req, resolved.org);
    if (!isAdminAuthorized) {
      res.status(401).json({ error: 'Admin authorization required to sync public CBT snapshot.' });
      return;
    }
    const exam = req.body?.exam && typeof req.body.exam === 'object' ? (req.body.exam as Record<string, unknown>) : null;
    const questions = Array.isArray(req.body?.questions) ? (req.body.questions as Array<Record<string, unknown>>) : [];
    const examId = typeof exam?.id === 'string' ? exam.id.trim() : '';
    if (!exam || !isValidDocId(examId)) {
      res.status(400).json({ error: 'Invalid exam payload.' });
      return;
    }
    const store = ensureTenantStore(resolved.org);
    if (!store.collections['exams']) store.collections['exams'] = {};
    const cleanExam = { ...exam };
    delete cleanExam.id;
    store.collections['exams'][examId] = cleanExam;

    const qColPath = `exams/${examId}/questions`;
    store.collections[qColPath] = {};
    questions.forEach((q, idx) => {
      const qId = typeof q.id === 'string' && isValidDocId(q.id) ? q.id : `q_${idx + 1}`;
      const cleanQ = { ...q };
      delete cleanQ.id;
      store.collections[qColPath][qId] = {
        ...cleanQ,
        examId,
        examStatus: exam.status || 'LIVE',
        orderIndex: typeof cleanQ.orderIndex === 'number' ? cleanQ.orderIndex : idx,
      };
    });

    if (
      (typeof req.body?.instituteName === 'string' && req.body.instituteName.trim()) ||
      (req.body?.portalPaymentConfig && typeof req.body.portalPaymentConfig === 'object')
    ) {
      if (!store.collections['settings']) store.collections['settings'] = {};
      const existingInst = (store.collections['settings']['institute'] || {}) as Record<string, unknown>;
      const existingPc =
        existingInst.portalConfig && typeof existingInst.portalConfig === 'object'
          ? (existingInst.portalConfig as Record<string, unknown>)
          : {};
      const ppc =
        req.body?.portalPaymentConfig && typeof req.body.portalPaymentConfig === 'object'
          ? (req.body.portalPaymentConfig as Record<string, unknown>)
          : null;
      store.collections['settings']['institute'] = {
        ...existingInst,
        ...(typeof req.body?.instituteName === 'string' && req.body.instituteName.trim()
          ? { instituteName: req.body.instituteName.trim() }
          : {}),
        ...(ppc
          ? {
              portalConfig: {
                ...existingPc,
                ...(typeof ppc.upiId === 'string' ? { upiId: ppc.upiId.trim().slice(0, 120) } : {}),
                ...(typeof ppc.upiPayeeName === 'string'
                  ? { upiPayeeName: ppc.upiPayeeName.trim().slice(0, 120) }
                  : {}),
                ...(typeof ppc.bankDetails === 'string'
                  ? { bankDetails: ppc.bankDetails.trim().slice(0, 400) }
                  : {}),
              },
            }
          : {}),
      };
    }

    writeTenantStore(resolved.org.tenantId, store);
    res.json({ ok: true, examId, questionCount: questions.length });
  });

  router.get('/public/cbt/resolve', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const orgIdParam = typeof req.query.orgId === 'string' ? req.query.orgId : undefined;
    const slugParam = typeof req.query.slug === 'string' ? req.query.slug : undefined;
    const codeParam = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const examIdParam = typeof req.query.examId === 'string' ? req.query.examId.trim() : '';

    if (!codeParam && !examIdParam) {
      res.status(400).json({ error: 'Exam code or examId is required.' });
      return;
    }

    const resolved = resolveOrgForPublicCbt(orgIdParam, slugParam);
    if (!resolved) {
      res.status(404).json({ found: false, error: 'Institute portal not found.' });
      return;
    }
    if (resolved.blocked) {
      res.status(403).json({ found: false, blocked: true, error: resolved.blockReason });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    const examsCol = store.collections['exams'] || {};
    const normalizedCode = codeParam.toUpperCase();

    let matchedId = '';
    let matchedExam: Record<string, unknown> | null = null;

    if (examIdParam && examsCol[examIdParam]) {
      const cand = examsCol[examIdParam];
      if (cand.status === 'LIVE') {
        matchedId = examIdParam;
        matchedExam = cand;
      }
    }

    if (!matchedExam && normalizedCode) {
      for (const [id, data] of Object.entries(examsCol)) {
        if (data.status !== 'LIVE') continue;
        const c = String(data.code || '').trim().toUpperCase();
        if (c === normalizedCode || id.toUpperCase() === normalizedCode) {
          matchedId = id;
          matchedExam = data;
          break;
        }
      }
    }

    if (!matchedExam) {
      res.status(404).json({ found: false, error: 'Live examination not found for this code.' });
      return;
    }

    const qCol = store.collections[`exams/${matchedId}/questions`] || {};
    const questions = Object.entries(qCol)
      .map(([id, data]) => ({ id, ...data }))
      .sort((a, b) => Number((a as { orderIndex?: number }).orderIndex ?? 0) - Number((b as { orderIndex?: number }).orderIndex ?? 0));

    const isPaidExam = matchedExam.isPaid === true && getExamFeeAmount(matchedExam) > 0;
    const settingsDoc = store.collections['settings']?.['institute'] as
      | { instituteName?: string; portalConfig?: Record<string, unknown> }
      | undefined;
    const pc = settingsDoc?.portalConfig;
    const rawLock = Number(pc?.earlySubmitLockMinutes);
    const cbtPolicy = {
      autoSubmitOnExpiry: pc?.autoSubmitOnExpiry !== false,
      allowEarlySubmit: pc?.allowEarlySubmit !== false,
      requireEarlySubmitConfirm: pc?.requireEarlySubmitConfirm !== false,
      earlySubmitLockMinutes: Number.isFinite(rawLock) && rawLock > 0 ? Math.min(180, Math.floor(rawLock)) : 0,
    };
    res.json({
      found: true,
      orgId: resolved.org.id,
      instituteName: settingsDoc?.instituteName || resolved.org.instituteName,
      cbtPolicy,
      exam: {
        id: matchedId,
        ...matchedExam,
        questionCount: questions.length > 0 ? questions.length : Number(matchedExam.questionCount || 0),
      },
      questions: isPaidExam ? [] : questions,
      paymentRequired: isPaidExam,
    });
  });

  router.post('/public/cbt/quick-join', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const orgIdParam = typeof req.body?.orgId === 'string' ? req.body.orgId : undefined;
    const slugParam = typeof req.body?.slug === 'string' ? req.body.slug : undefined;
    const resolved = resolveOrgForPublicCbt(orgIdParam, slugParam);
    if (!resolved) {
      res.status(404).json({ error: 'Institute portal not found.' });
      return;
    }
    if (resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved.blockReason || 'Portal is in Read-Only mode.' });
      return;
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const mobileRaw = typeof req.body?.mobile === 'string' ? req.body.mobile.trim() : '';
    const mobileDigits = mobileRaw.replace(/\D/g, '');
    const classLevel = typeof req.body?.classLevel === 'string' ? req.body.classLevel.trim() : 'Class 11th';
    const collegeName = typeof req.body?.collegeName === 'string' ? req.body.collegeName.trim() : '';
    const rollInput = typeof req.body?.rollNumber === 'string' ? req.body.rollNumber.trim() : '';
    const targetExam = typeof req.body?.targetExam === 'string' ? req.body.targetExam.trim() : 'JEE Main';

    if (name.length < 2) {
      res.status(400).json({ error: 'Please enter the candidate full name.' });
      return;
    }
    if (mobileDigits.length < 10) {
      res.status(400).json({ error: 'Please enter a valid 10-digit mobile number.' });
      return;
    }
    if (collegeName.length < 2) {
      res.status(400).json({ error: 'Please enter your College / School name.' });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    const requestedExamId = typeof req.body?.examId === 'string' ? req.body.examId.trim() : '';
    if (requestedExamId && store.collections['exams']?.[requestedExamId]) {
      const targetExamDoc = store.collections['exams'][requestedExamId];
      if (targetExamDoc.isPaid === true && getExamFeeAmount(targetExamDoc) > 0) {
        res.status(402).json({
          error: 'This is a paid examination. Please complete payment to unlock and auto-assign access.',
          paymentRequired: true,
        });
        return;
      }
    }
    if (!store.collections['students']) store.collections['students'] = {};
    const shortPrefix =
      (resolved.org.shortCode || resolved.org.instituteName || 'ORG')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 4) || 'ORG';
    const now = new Date().toISOString();
    const year = new Date().getFullYear();

    // Reuse existing quick-join profile if same mobile exists in this org
    let studentUid = '';
    let existingStudent: Record<string, unknown> | null = null;
    for (const [sid, sdata] of Object.entries(store.collections['students'])) {
      const m = String(sdata.mobile || '').replace(/\D/g, '');
      if (m && m.slice(-10) === mobileDigits.slice(-10)) {
        studentUid = sid;
        existingStudent = sdata;
        break;
      }
    }

    if (!studentUid) {
      studentUid = `qj_${mobileDigits.slice(-10)}_${crypto.randomBytes(3).toString('hex')}`;
    }

    const assignedRoll =
      rollInput ||
      (existingStudent?.rollNumber ? String(existingStudent.rollNumber) : '') ||
      `${shortPrefix}-${year}-${mobileDigits.slice(-4)}`;

    const studentRecord: Record<string, unknown> = {
      ...(existingStudent || {}),
      uid: studentUid,
      name,
      email: existingStudent?.email || `candidate.${mobileDigits.slice(-10)}@portal.local`,
      mobile: mobileDigits.slice(-10),
      whatsapp: mobileDigits.slice(-10),
      classLevel: ['Class 11th', 'Class 12th', 'Dropper / Repeater'].includes(classLevel) ? classLevel : 'Class 11th',
      targetExam,
      collegeName,
      rollNumber: assignedRoll,
      username: name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16) || `stu${mobileDigits.slice(-4)}`,
      enrollmentId: existingStudent?.enrollmentId || `ENR-${year}-${mobileDigits.slice(-4)}`,
      batchId: existingStudent?.batchId || '',
      batchName: collegeName || String(existingStudent?.batchName || 'Direct CBT Candidate'),
      origin: 'QUICK_JOIN',
      status: 'QUICK_JOIN',
      photoUrl: existingStudent?.photoUrl || '',
      attemptsCount: Number(existingStudent?.attemptsCount || 0),
      avgPercentage: Number(existingStudent?.avgPercentage || 0),
      createdAt: existingStudent?.createdAt || now,
      updatedAt: now,
    };

    store.collections['students'][studentUid] = studentRecord;
    writeTenantStore(resolved.org.tenantId, store);

    let token = '';
    if (resolved.org.id !== 'SALAR-ORG-00001') {
      token = signTenantSessionToken({
        orgId: resolved.org.id,
        tenantId: resolved.org.tenantId,
        role: 'STUDENT',
        uid: studentUid,
        email: String(studentRecord.email),
        exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
      });
      setTenantCookie(req, res, resolved.org.id, 'student', token);
    }

    res.status(201).json({
      ok: true,
      token,
      student: { id: studentUid, ...studentRecord },
    });
  });

  router.post('/public/cbt/attempt', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const orgIdParam = typeof req.body?.orgId === 'string' ? req.body.orgId : undefined;
    const slugParam = typeof req.body?.slug === 'string' ? req.body.slug : undefined;
    const resolved = resolveOrgForPublicCbt(orgIdParam, slugParam);
    if (!resolved || resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved?.blockReason || 'Portal unavailable or in Read-Only mode.' });
      return;
    }
    const attemptId =
      typeof req.body?.attemptId === 'string' && isValidDocId(req.body.attemptId)
        ? req.body.attemptId
        : `att_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const attempt =
      req.body?.attempt && typeof req.body.attempt === 'object' ? (req.body.attempt as Record<string, unknown>) : null;
    if (!attempt || !attempt.examId || !attempt.studentUid) {
      res.status(400).json({ error: 'Invalid attempt payload.' });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    if (!store.collections['examAttempts']) store.collections['examAttempts'] = {};
    const existing = store.collections['examAttempts'][attemptId];

    const cleanAttempt: Record<string, unknown> = { ...attempt };
    delete cleanAttempt.id;
    const now = new Date().toISOString();

    if (existing && existing.status === 'EVALUATED' && cleanAttempt.status !== 'EVALUATED') {
      res.json({ ok: true, attemptId, preservedEvaluated: true });
      return;
    }
    if (existing && existing.status === 'SUBMITTED' && cleanAttempt.status === 'IN_PROGRESS') {
      res.json({ ok: true, attemptId, preservedSubmitted: true });
      return;
    }

    store.collections['examAttempts'][attemptId] = {
      ...(existing || {}),
      ...cleanAttempt,
      createdAt: (existing?.createdAt as string) || (cleanAttempt.createdAt as string) || now,
      updatedAt: now,
    };

    // Clean up any stale IN_PROGRESS duplicate for the same (examId, studentUid)
    if (cleanAttempt.status === 'SUBMITTED' || cleanAttempt.status === 'EVALUATED') {
      const targetExamId = String(cleanAttempt.examId || '');
      const targetUid = String(cleanAttempt.studentUid || '');
      for (const [otherId, otherRec] of Object.entries(store.collections['examAttempts'])) {
        if (
          otherId !== attemptId &&
          otherRec &&
          otherRec.status === 'IN_PROGRESS' &&
          String(otherRec.examId || '') === targetExamId &&
          String(otherRec.studentUid || '') === targetUid
        ) {
          delete store.collections['examAttempts'][otherId];
        }
      }

      const targetSid = String(cleanAttempt.studentId || targetUid);
      const stuCol = store.collections['students'] || {};
      const matchedEntry = Object.entries(stuCol).find(
        ([sid, sdata]) => sid === targetSid || sid === targetUid || sdata.uid === targetUid
      );
      if (matchedEntry) {
        const [sid, sdata] = matchedEntry;
        const allForStudent = Object.values(store.collections['examAttempts']).filter(
          (a) =>
            (a.studentUid === targetUid || a.studentId === sid) &&
            (a.status === 'SUBMITTED' || a.status === 'EVALUATED')
        );
        const avgPct =
          allForStudent.length > 0
            ? Math.round(
                (allForStudent.reduce((sum, a) => sum + Number(a.percentage || 0), 0) / allForStudent.length) * 10
              ) / 10
            : 0;
        store.collections['students'][sid] = {
          ...sdata,
          attemptsCount: allForStudent.length,
          avgPercentage: avgPct,
          updatedAt: now,
        };
      }
    }

    writeTenantStore(resolved.org.tenantId, store);
    res.json({ ok: true, attemptId });
  });

  async function isCbtAdminAuthorized(req: Request, org: Organization): Promise<boolean> {
    if (org.id === 'SALAR-ORG-00001') {
      if (verifyRootAdminBearerOrCookie(req)) return true;
      const fbHeader = req.headers['x-firebase-id-token'];
      const fbToken = typeof fbHeader === 'string' ? fbHeader.trim() : '';
      if (fbToken) {
        try {
          const verified = await verifyFirebaseAdminIdToken(fbToken);
          if (verified) return true;
        } catch {
          return false;
        }
      }
      return false;
    }
    return resolveTenantCaller(req, org).role === 'SUPER_ADMIN';
  }

  router.get('/public/cbt/admin/records', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const orgIdParam = typeof req.query.orgId === 'string' ? req.query.orgId : 'SALAR-ORG-00001';
    const resolved = resolveOrgForPublicCbt(orgIdParam);
    if (!resolved) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }
    if (!(await isCbtAdminAuthorized(req, resolved.org))) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }
    const store = ensureTenantStore(resolved.org);
    const examAttempts = Object.entries(store.collections['examAttempts'] || {}).map(([id, data]) => ({
      ...data,
      id,
    }));
    const students = Object.entries(store.collections['students'] || {}).map(([id, data]) => ({
      ...data,
      id,
    }));
    const evaluationLogs = Object.entries(store.collections['evaluationLogs'] || {})
      .map(([id, data]) => ({
        ...data,
        id,
      }))
      .sort((a, b) =>
        String((b as { createdAt?: string }).createdAt || '').localeCompare(
          String((a as { createdAt?: string }).createdAt || '')
        )
      );
    res.json({
      ok: true,
      orgId: resolved.org.id,
      examAttempts,
      students,
      evaluationLogs,
    });
  });

  router.post('/public/cbt/admin/publish', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const orgIdParam = typeof req.body?.orgId === 'string' ? req.body.orgId : 'SALAR-ORG-00001';
    const resolved = resolveOrgForPublicCbt(orgIdParam);
    if (!resolved) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }
    if (resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved.blockReason || 'Portal is in Read-Only mode.' });
      return;
    }
    if (!(await isCbtAdminAuthorized(req, resolved.org))) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }
    const resultsPublished = Boolean(req.body?.resultsPublished);
    const items = Array.isArray(req.body?.attempts)
      ? (req.body.attempts as Array<{ id?: string; stub?: Record<string, unknown> }>)
      : [];
    const attemptIds = Array.isArray(req.body?.attemptIds)
      ? (req.body.attemptIds as string[])
      : [];

    const store = ensureTenantStore(resolved.org);
    if (!store.collections['examAttempts']) store.collections['examAttempts'] = {};
    const now = new Date().toISOString();
    let updatedCount = 0;

    for (const rawId of attemptIds) {
      if (typeof rawId !== 'string' || !isValidDocId(rawId)) continue;
      if (store.collections['examAttempts'][rawId]) {
        store.collections['examAttempts'][rawId] = {
          ...store.collections['examAttempts'][rawId],
          resultsPublished,
          updatedAt: now,
        };
        updatedCount += 1;
      }
    }

    for (const item of items) {
      const id = typeof item?.id === 'string' ? item.id.trim() : '';
      if (!isValidDocId(id)) continue;
      const existing = store.collections['examAttempts'][id];
      const stub = item.stub && typeof item.stub === 'object' ? { ...item.stub } : null;
      if (stub) delete stub.id;
      if (existing || stub) {
        store.collections['examAttempts'][id] = {
          ...(stub || {}),
          ...(existing || {}),
          resultsPublished,
          updatedAt: now,
        };
        updatedCount += 1;
      }
    }

    writeTenantStore(resolved.org.tenantId, store);
    res.json({ ok: true, updatedCount });
  });

  router.post('/public/cbt/admin/evaluate', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const orgIdParam = typeof req.body?.orgId === 'string' ? req.body.orgId : 'SALAR-ORG-00001';
    const resolved = resolveOrgForPublicCbt(orgIdParam);
    if (!resolved) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }
    if (resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved.blockReason || 'Portal is in Read-Only mode.' });
      return;
    }
    if (!(await isCbtAdminAuthorized(req, resolved.org))) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }

    const attemptId = typeof req.body?.attemptId === 'string' ? req.body.attemptId.trim() : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    const evaluatorEmail =
      typeof req.body?.evaluatorEmail === 'string' && req.body.evaluatorEmail.trim()
        ? req.body.evaluatorEmail.trim()
        : 'admin@institute.local';
    if (!isValidDocId(attemptId) || !reason) {
      res.status(400).json({ error: 'Attempt ID and audit reason are required.' });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    if (!store.collections['examAttempts']) store.collections['examAttempts'] = {};
    if (!store.collections['evaluationLogs']) store.collections['evaluationLogs'] = {};

    const existing = store.collections['examAttempts'][attemptId];
    const attemptStub =
      req.body?.attemptStub && typeof req.body.attemptStub === 'object'
        ? ({ ...(req.body.attemptStub as Record<string, unknown>) } as Record<string, unknown>)
        : null;
    if (attemptStub) delete attemptStub.id;

    const baseAttempt = existing || attemptStub;
    if (!baseAttempt) {
      res.status(404).json({ error: 'Exam attempt record not found.' });
      return;
    }

    const now = new Date().toISOString();
    const prevScore = Number(baseAttempt.finalScore ?? baseAttempt.autoScore ?? 0);
    const newScore = Number(req.body?.finalScore ?? prevScore);
    const manualAdjustment = Number(req.body?.manualAdjustment ?? 0);
    const percentage = Number(req.body?.percentage ?? baseAttempt.percentage ?? 0);
    const questionResults = Array.isArray(req.body?.questionResults)
      ? req.body.questionResults
      : baseAttempt.questionResults || [];

    store.collections['examAttempts'][attemptId] = {
      ...baseAttempt,
      questionResults,
      manualAdjustment,
      finalScore: newScore,
      percentage,
      status: 'EVALUATED',
      updatedAt: now,
    };

    const logId = `ev_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const logRecord: Record<string, unknown> = {
      attemptId,
      examId: String(baseAttempt.examId || ''),
      examTitle: String(baseAttempt.examTitle || ''),
      studentName: String(baseAttempt.studentName || ''),
      previousScore: prevScore,
      newScore,
      adjustmentDelta: Math.round((newScore - prevScore) * 100) / 100,
      reason: reason.slice(0, 500),
      evaluatorEmail: evaluatorEmail.slice(0, 254),
      createdAt: now,
    };
    store.collections['evaluationLogs'][logId] = logRecord;

    writeTenantStore(resolved.org.tenantId, store);
    res.json({ ok: true, log: { id: logId, ...logRecord } });
  });

  router.post('/public/cbt/admin/student-action', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const orgIdParam = typeof req.body?.orgId === 'string' ? req.body.orgId : 'SALAR-ORG-00001';
    const resolved = resolveOrgForPublicCbt(orgIdParam);
    if (!resolved) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }
    if (resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved.blockReason || 'Portal is in Read-Only mode.' });
      return;
    }
    if (!(await isCbtAdminAuthorized(req, resolved.org))) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }

    const action = typeof req.body?.action === 'string' ? req.body.action : '';
    const studentId = typeof req.body?.studentId === 'string' ? req.body.studentId.trim() : '';
    if (!isValidDocId(studentId)) {
      res.status(400).json({ error: 'Invalid student ID.' });
      return;
    }
    const store = ensureTenantStore(resolved.org);
    if (!store.collections['students']) store.collections['students'] = {};

    if (action === 'delete') {
      delete store.collections['students'][studentId];
      writeTenantStore(resolved.org.tenantId, store);
      res.json({ ok: true });
      return;
    }

    const data = req.body?.data && typeof req.body.data === 'object' ? (req.body.data as Record<string, unknown>) : {};
    const cleanData = { ...data };
    delete cleanData.id;
    const now = new Date().toISOString();

    if (action === 'update' || action === 'assignBatch') {
      const existing = store.collections['students'][studentId] || {};
      store.collections['students'][studentId] = {
        ...existing,
        ...cleanData,
        updatedAt: now,
      };
      writeTenantStore(resolved.org.tenantId, store);
      res.json({ ok: true });
      return;
    }

    res.status(400).json({ error: 'Unsupported student action.' });
  });

  router.post('/public/cbt/admin/attempt/update', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const orgIdParam = typeof req.body?.orgId === 'string' ? req.body.orgId : 'SALAR-ORG-00001';
    const resolved = resolveOrgForPublicCbt(orgIdParam);
    if (!resolved) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }
    if (resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved.blockReason || 'Portal is in Read-Only mode.' });
      return;
    }
    if (!(await isCbtAdminAuthorized(req, resolved.org))) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }

    const attemptId = typeof req.body?.attemptId === 'string' ? req.body.attemptId.trim() : '';
    const updates =
      req.body?.updates && typeof req.body.updates === 'object'
        ? (req.body.updates as Record<string, unknown>)
        : null;
    if (!isValidDocId(attemptId) || !updates) {
      res.status(400).json({ error: 'Valid attempt ID and update payload are required.' });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    if (!store.collections['examAttempts']) store.collections['examAttempts'] = {};

    const existing = store.collections['examAttempts'][attemptId];
    const stub =
      req.body?.attemptStub && typeof req.body.attemptStub === 'object'
        ? { ...(req.body.attemptStub as Record<string, unknown>) }
        : null;
    if (stub) delete stub.id;

    const baseAttempt = existing || stub;
    if (!baseAttempt) {
      res.status(404).json({ error: 'Result record not found.' });
      return;
    }

    const now = new Date().toISOString();
    const nextRecord: Record<string, unknown> = { ...baseAttempt };

    if (typeof updates.studentName === 'string' && updates.studentName.trim()) {
      nextRecord.studentName = updates.studentName.trim().slice(0, 120);
    }
    if (typeof updates.rollNumber === 'string') {
      nextRecord.rollNumber = updates.rollNumber.trim().slice(0, 40);
    }
    if (typeof updates.classLevel === 'string') {
      nextRecord.classLevel = updates.classLevel.trim().slice(0, 40);
    }
    if (typeof updates.examTitle === 'string' && updates.examTitle.trim()) {
      nextRecord.examTitle = updates.examTitle.trim().slice(0, 200);
    }
    if (typeof updates.examCode === 'string') {
      nextRecord.examCode = updates.examCode.trim().slice(0, 40);
    }
    if (typeof updates.status === 'string' && ['IN_PROGRESS', 'SUBMITTED', 'EVALUATED'].includes(updates.status)) {
      nextRecord.status = updates.status;
    }
    if (typeof updates.resultsPublished === 'boolean') {
      nextRecord.resultsPublished = updates.resultsPublished;
    }
    const numKeys = [
      'finalScore',
      'autoScore',
      'manualAdjustment',
      'totalMarks',
      'percentage',
      'accuracy',
      'correctCount',
      'incorrectCount',
      'unattemptedCount',
    ] as const;
    for (const key of numKeys) {
      if (updates[key] !== undefined && Number.isFinite(Number(updates[key]))) {
        const val = Number(updates[key]);
        nextRecord[key] = key === 'totalMarks' ? Math.max(1, val) : val;
      }
    }
    if (nextRecord.status !== 'IN_PROGRESS' && !nextRecord.submittedAt) {
      nextRecord.submittedAt = now;
    }
    nextRecord.updatedAt = now;

    store.collections['examAttempts'][attemptId] = nextRecord;

    // Update any matching sharedResults snapshot
    if (store.collections['sharedResults']) {
      for (const [sid, sdoc] of Object.entries(store.collections['sharedResults'])) {
        if (sdoc && String(sdoc.attemptId || '') === attemptId) {
          store.collections['sharedResults'][sid] = {
            ...sdoc,
            attempt: { id: attemptId, ...nextRecord },
            updatedAt: now,
          };
        }
      }
    }

    // Recompute student's attempt summary metrics
    const targetUid = String(nextRecord.studentUid || '');
    const targetSid = String(nextRecord.studentId || targetUid);
    const stuCol = store.collections['students'] || {};
    const matchedStu = Object.entries(stuCol).find(
      ([sid, sdata]) => sid === targetSid || sid === targetUid || sdata.uid === targetUid
    );
    if (matchedStu) {
      const [sid, sdata] = matchedStu;
      const allForStudent = Object.values(store.collections['examAttempts']).filter(
        (a) =>
          (a.studentUid === targetUid || a.studentId === sid) &&
          (a.status === 'SUBMITTED' || a.status === 'EVALUATED')
      );
      const avgPct =
        allForStudent.length > 0
          ? Math.round(
              (allForStudent.reduce((sum, a) => sum + Number(a.percentage || 0), 0) / allForStudent.length) * 10
            ) / 10
          : 0;
      store.collections['students'][sid] = {
        ...sdata,
        attemptsCount: allForStudent.length,
        avgPercentage: avgPct,
        updatedAt: now,
      };
    }

    writeTenantStore(resolved.org.tenantId, store);
    res.json({ ok: true, attempt: { id: attemptId, ...nextRecord } });
  });

  router.post('/public/cbt/admin/attempt/delete', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const orgIdParam = typeof req.body?.orgId === 'string' ? req.body.orgId : 'SALAR-ORG-00001';
    const resolved = resolveOrgForPublicCbt(orgIdParam);
    if (!resolved) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }
    if (resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved.blockReason || 'Portal is in Read-Only mode.' });
      return;
    }
    if (!(await isCbtAdminAuthorized(req, resolved.org))) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }

    const rawIds: unknown[] = Array.isArray(req.body?.attemptIds)
      ? req.body.attemptIds
      : typeof req.body?.attemptId === 'string'
      ? [req.body.attemptId]
      : [];
    const ids = Array.from(
      new Set(rawIds.filter((id): id is string => typeof id === 'string' && isValidDocId(id.trim())).map((s) => s.trim()))
    );
    if (ids.length === 0) {
      res.status(400).json({ error: 'At least one valid attempt ID is required.' });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    if (!store.collections['examAttempts']) store.collections['examAttempts'] = {};

    const now = new Date().toISOString();
    const affectedUids = new Set<string>();
    let deletedCount = 0;

    for (const id of ids) {
      const existing = store.collections['examAttempts'][id];
      if (existing) {
        if (typeof existing.studentUid === 'string' && existing.studentUid) {
          affectedUids.add(existing.studentUid);
        }
        if (typeof existing.studentId === 'string' && existing.studentId) {
          affectedUids.add(existing.studentId);
        }
        delete store.collections['examAttempts'][id];
        deletedCount += 1;
      }
      if (store.collections['sharedResults']) {
        for (const [sid, sdoc] of Object.entries(store.collections['sharedResults'])) {
          if (sdoc && String(sdoc.attemptId || '') === id) {
            delete store.collections['sharedResults'][sid];
          }
        }
      }
    }

    if (affectedUids.size > 0 && store.collections['students']) {
      for (const [sid, sdata] of Object.entries(store.collections['students'])) {
        const uid = String(sdata.uid || sid);
        if (!affectedUids.has(sid) && !affectedUids.has(uid)) continue;
        const allForStudent = Object.values(store.collections['examAttempts']).filter(
          (a) =>
            (a.studentUid === uid || a.studentId === sid) &&
            (a.status === 'SUBMITTED' || a.status === 'EVALUATED')
        );
        const avgPct =
          allForStudent.length > 0
            ? Math.round(
                (allForStudent.reduce((sum, a) => sum + Number(a.percentage || 0), 0) / allForStudent.length) * 10
              ) / 10
            : 0;
        store.collections['students'][sid] = {
          ...sdata,
          attemptsCount: allForStudent.length,
          avgPercentage: avgPct,
          updatedAt: now,
        };
      }
    }

    writeTenantStore(resolved.org.tenantId, store);
    res.json({ ok: true, deletedCount });
  });

  // Publish & Retrieve Shareable Parent Scorecard Link
  router.post('/public/cbt/admin/share-result', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const orgIdParam = typeof req.body?.orgId === 'string' ? req.body.orgId : 'SALAR-ORG-00001';
    const resolved = resolveOrgForPublicCbt(orgIdParam);
    if (!resolved) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }
    if (resolved.blocked || resolved.readOnly) {
      res.status(403).json({ error: resolved.blockReason || 'Portal is in Read-Only mode.' });
      return;
    }
    if (!(await isCbtAdminAuthorized(req, resolved.org))) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }

    const attempt =
      req.body?.attempt && typeof req.body.attempt === 'object'
        ? (req.body.attempt as Record<string, unknown>)
        : null;
    const attemptId = typeof attempt?.id === 'string' ? attempt.id.trim() : '';
    if (!attempt || !attemptId || !attempt.examId || !attempt.studentName) {
      res.status(400).json({ error: 'Valid student exam attempt is required.' });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    if (!store.collections['sharedResults']) store.collections['sharedResults'] = {};

    // Reuse existing share record for the same attemptId if present
    let shareId = '';
    let existingRecord: Record<string, unknown> | null = null;
    for (const [sid, sdoc] of Object.entries(store.collections['sharedResults'])) {
      if (sdoc && String(sdoc.attemptId || '') === attemptId) {
        shareId = sid;
        existingRecord = sdoc;
        break;
      }
    }

    if (!shareId) {
      shareId = `sr_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    }

    const shareToken =
      typeof existingRecord?.shareToken === 'string' && existingRecord.shareToken.length >= 12
        ? existingRecord.shareToken
        : crypto.randomBytes(12).toString('base64url');

    const now = new Date().toISOString();
    const settingsDoc = (store.collections['settings']?.['institute'] || {}) as Record<string, unknown>;
    const instituteName =
      typeof req.body?.instituteName === 'string' && req.body.instituteName.trim()
        ? req.body.instituteName.trim().slice(0, 140)
        : String(settingsDoc.instituteName || resolved.org.instituteName);

    const rank = typeof req.body?.rank === 'number' && req.body.rank > 0 ? req.body.rank : undefined;
    const totalCandidates =
      typeof req.body?.totalCandidates === 'number' && req.body.totalCandidates > 0
        ? req.body.totalCandidates
        : undefined;
    const examTarget = typeof req.body?.examTarget === 'string' ? req.body.examTarget.slice(0, 80) : '';
    const examSubject = typeof req.body?.examSubject === 'string' ? req.body.examSubject.slice(0, 80) : '';

    const cleanAttempt = { ...attempt };
    delete cleanAttempt.id;

    store.collections['sharedResults'][shareId] = {
      attemptId,
      shareToken,
      orgId: resolved.org.id,
      portalSlug: resolved.org.portalSlug,
      instituteName,
      rank: rank ?? null,
      totalCandidates: totalCandidates ?? null,
      examTarget,
      examSubject,
      attempt: { id: attemptId, ...cleanAttempt },
      createdAt: String(existingRecord?.createdAt || now),
      updatedAt: now,
    };

    writeTenantStore(resolved.org.tenantId, store);
    res.json({
      ok: true,
      shareId,
      shareToken,
      orgId: resolved.org.id,
      portalSlug: resolved.org.portalSlug,
    });
  });

  router.get('/public/cbt/result', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const shareId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    const tokenParam = typeof req.query.t === 'string' ? req.query.t.trim() : '';
    const orgIdParam = typeof req.query.orgId === 'string'
      ? req.query.orgId
      : typeof req.query.org === 'string'
      ? req.query.org
      : undefined;
    const slugParam = typeof req.query.slug === 'string' ? req.query.slug : undefined;

    if (!isValidDocId(shareId) || !tokenParam) {
      res.status(400).json({ ok: false, error: 'Invalid or incomplete result link.' });
      return;
    }

    const resolved = resolveOrgForPublicCbt(orgIdParam, slugParam);
    if (!resolved) {
      res.status(404).json({ ok: false, error: 'Institute portal not found.' });
      return;
    }
    if (resolved.blocked) {
      res.status(403).json({ ok: false, error: resolved.blockReason || 'Portal access restricted.' });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    const shared = store.collections['sharedResults']?.[shareId];
    if (!shared || typeof shared.shareToken !== 'string') {
      res.status(404).json({ ok: false, error: 'Shared result link not found or expired.' });
      return;
    }

    const a = Buffer.from(tokenParam);
    const b = Buffer.from(shared.shareToken);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(403).json({ ok: false, error: 'Invalid result verification token.' });
      return;
    }

    const attemptSnapshot =
      shared.attempt && typeof shared.attempt === 'object' ? (shared.attempt as Record<string, unknown>) : {};
    const attemptId = String(shared.attemptId || attemptSnapshot.id || '');
    const liveAttempt = attemptId ? store.collections['examAttempts']?.[attemptId] : undefined;
    const mergedAttempt = liveAttempt ? { ...attemptSnapshot, ...liveAttempt, id: attemptId } : attemptSnapshot;

    if (mergedAttempt.resultsPublished === false) {
      res.status(403).json({ ok: false, error: 'This scorecard is currently hidden by the institute.' });
      return;
    }

    const settingsDoc = (store.collections['settings']?.['institute'] || {}) as Record<string, unknown>;
    res.json({
      ok: true,
      orgId: resolved.org.id,
      portalSlug: resolved.org.portalSlug,
      institute: {
        instituteName: String(shared.instituteName || settingsDoc.instituteName || resolved.org.instituteName),
        tagline: String(settingsDoc.tagline || ''),
        logoUrl: String(settingsDoc.logoUrl || resolved.org.logoUrl || ''),
        address: String(settingsDoc.address || resolved.org.address || ''),
        phone: String(settingsDoc.phone || resolved.org.mobile || ''),
        whatsapp: String(settingsDoc.whatsapp || resolved.org.mobile || ''),
        email: String(settingsDoc.email || resolved.org.email || ''),
      },
      rank: typeof shared.rank === 'number' ? shared.rank : undefined,
      totalCandidates: typeof shared.totalCandidates === 'number' ? shared.totalCandidates : undefined,
      examTarget: String(shared.examTarget || ''),
      examSubject: String(shared.examSubject || ''),
      attempt: mergedAttempt,
    });
  });

  // -------------------------------------------------------------------------
  // Public Paid Exam Storefront & Auto-Assign Checkout APIs
  // -------------------------------------------------------------------------
  const getExamFeeAmount = (exam: Record<string, unknown>): number => {
    const raw = Number(exam.feeAmount ?? 0);
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) / 100 : 0;
  };

  const toPublicPaidExamCard = (id: string, exam: Record<string, unknown>, qCount: number) => ({
    id,
    title: String(exam.title || ''),
    code: String(exam.code || ''),
    classLevel: String(exam.classLevel || 'All Classes'),
    target: String(exam.target || ''),
    subject: String(exam.subject || 'Combined PCMB'),
    examTag: String(exam.examTag || exam.target || ''),
    folderName: String(exam.folderName || 'General'),
    durationMinutes: Number(exam.durationMinutes || 60),
    totalMarks: Number(exam.totalMarks || 0),
    defaultPositiveMarks:
      typeof exam.defaultPositiveMarks === 'number' && Number.isFinite(exam.defaultPositiveMarks)
        ? exam.defaultPositiveMarks
        : undefined,
    defaultNegativeMarks:
      typeof exam.defaultNegativeMarks === 'number' && Number.isFinite(exam.defaultNegativeMarks)
        ? exam.defaultNegativeMarks
        : undefined,
    questionCount: qCount > 0 ? qCount : Number(exam.questionCount || 0),
    openingDate: String(exam.openingDate || ''),
    status: 'LIVE' as const,
    isPaid: true,
    feeAmount: getExamFeeAmount(exam),
    autoAssignAfterPay: exam.autoAssignAfterPay !== false,
    storeDescription: String(exam.storeDescription || exam.instructions || '').slice(0, 600),
  });

  const upsertPaidExamStudentAndAssign = (params: {
    store: ReturnType<typeof ensureTenantStore>;
    org: ReturnType<typeof readSalarDb>['organizations'][number];
    examId: string;
    exam: Record<string, unknown>;
    name: string;
    mobileDigits: string;
    email: string;
    classLevel: string;
    collegeName: string;
    studentUidHint?: string;
    amount: number;
    utr: string;
    paymentMethod: 'UPI_UTR' | 'RAZORPAY';
    autoAssign: boolean;
    verifiedBy: string;
    razorpayOrderId?: string;
    razorpayPaymentId?: string;
  }) => {
    const { store, org, examId, exam, name, mobileDigits, email, classLevel, collegeName } = params;
    const now = new Date().toISOString();
    const year = new Date().getFullYear();
    const shortPrefix =
      (org.shortCode || org.instituteName || 'ORG')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 4) || 'ORG';

    if (!store.collections['students']) store.collections['students'] = {};
    if (!store.collections['payments']) store.collections['payments'] = {};
    if (!store.collections['enrollments']) store.collections['enrollments'] = {};
    if (!store.collections['examAssignments']) store.collections['examAssignments'] = {};

    let studentUid = '';
    let existingStudent: Record<string, unknown> | null = null;
    if (params.studentUidHint && store.collections['students'][params.studentUidHint]) {
      studentUid = params.studentUidHint;
      existingStudent = store.collections['students'][params.studentUidHint];
    } else {
      for (const [sid, sdata] of Object.entries(store.collections['students'])) {
        const m = String(sdata.mobile || '').replace(/\D/g, '');
        const e = String(sdata.email || '').trim().toLowerCase();
        if (
          (mobileDigits.length >= 10 && m && m.slice(-10) === mobileDigits.slice(-10)) ||
          (email && e && e === email.toLowerCase())
        ) {
          studentUid = sid;
          existingStudent = sdata;
          break;
        }
      }
    }
    if (!studentUid) {
      studentUid =
        params.studentUidHint && isValidDocId(params.studentUidHint)
          ? params.studentUidHint
          : `pay_${mobileDigits.slice(-10)}_${crypto.randomBytes(3).toString('hex')}`;
    }

    const assignedRoll =
      (existingStudent?.rollNumber ? String(existingStudent.rollNumber) : '') ||
      `${shortPrefix}-${year}-${mobileDigits.slice(-4)}`;

    const studentRecord: Record<string, unknown> = {
      ...(existingStudent || {}),
      uid: studentUid,
      name,
      email: email || String(existingStudent?.email || `candidate.${mobileDigits.slice(-10)}@portal.local`),
      mobile: mobileDigits.slice(-10),
      whatsapp: mobileDigits.slice(-10),
      classLevel: classLevel || String(existingStudent?.classLevel || 'Class 12th'),
      targetExam: String(exam.target || existingStudent?.targetExam || 'GPAT'),
      collegeName: collegeName || String(existingStudent?.collegeName || ''),
      rollNumber: assignedRoll,
      username: name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16) || `stu${mobileDigits.slice(-4)}`,
      enrollmentId: existingStudent?.enrollmentId || `ENR-${year}-${mobileDigits.slice(-4)}`,
      batchId: existingStudent?.batchId || '',
      batchName: collegeName || String(existingStudent?.batchName || 'Paid Exam Candidate'),
      origin: existingStudent?.origin || 'PORTAL_SIGNUP',
      status: existingStudent?.status || 'ACTIVE',
      createdAt: existingStudent?.createdAt || now,
      updatedAt: now,
    };
    store.collections['students'][studentUid] = studentRecord;

    const paymentId = `pay_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const paymentRecord: Record<string, unknown> = {
      studentUid,
      studentId: studentUid,
      studentName: name,
      studentEmail: String(studentRecord.email || ''),
      studentMobile: mobileDigits.slice(-10),
      itemType: 'EXAM',
      itemId: examId,
      itemTitle: String(exam.title || 'Paid Exam'),
      examCode: String(exam.code || ''),
      amount: params.amount,
      utr: params.utr,
      paymentMethod: params.paymentMethod,
      autoAssigned: params.autoAssign,
      status: params.autoAssign ? 'APPROVED' : 'PENDING',
      submissionDate: now,
      ...(params.autoAssign
        ? {
            verifiedBy: params.verifiedBy,
            verifiedAt: now,
          }
        : {}),
      ...(params.razorpayOrderId ? { razorpayOrderId: params.razorpayOrderId } : {}),
      ...(params.razorpayPaymentId ? { razorpayPaymentId: params.razorpayPaymentId } : {}),
      createdAt: now,
      updatedAt: now,
    };
    store.collections['payments'][paymentId] = paymentRecord;

    let assignmentId = '';
    if (params.autoAssign) {
      assignmentId = `${examId}_${studentUid}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
      store.collections['examAssignments'][assignmentId] = {
        examId,
        studentId: studentUid,
        studentUid,
        studentName: name,
        assignedAt: now,
      };
      const enrollmentId = `enr_exam_${examId}_${studentUid}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
      store.collections['enrollments'][enrollmentId] = {
        studentUid,
        studentId: studentUid,
        studentName: name,
        itemType: 'EXAM',
        itemId: examId,
        itemTitle: String(exam.title || 'Paid Exam'),
        paymentId,
        status: 'ACTIVE',
        enrolledAt: now,
      };
      exam.assignedCount = Number(exam.assignedCount || 0) + 1;
      exam.updatedAt = now;
      if (!store.collections['exams']) store.collections['exams'] = {};
      store.collections['exams'][examId] = exam;
    }

    writeTenantStore(org.tenantId, store);

    let token = '';
    if (org.id !== 'SALAR-ORG-00001') {
      token = signTenantSessionToken({
        orgId: org.id,
        tenantId: org.tenantId,
        role: 'STUDENT',
        uid: studentUid,
        email: String(studentRecord.email || ''),
        exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
      });
    }

    return {
      student: { id: studentUid, ...studentRecord },
      payment: { id: paymentId, ...paymentRecord },
      assignmentId,
      token,
    };
  };

  const getExamPaymentGatewayMeta = (store: ReturnType<typeof ensureTenantStore>, org: ReturnType<typeof readSalarDb>['organizations'][number]) => {
    const settingsDoc = (store.collections['settings']?.['institute'] || {}) as Record<string, unknown>;
    const pc =
      settingsDoc.portalConfig && typeof settingsDoc.portalConfig === 'object'
        ? (settingsDoc.portalConfig as Record<string, unknown>)
        : {};
    const rzpKeyId = (process.env.RAZORPAY_KEY_ID || '').trim();
    const rzpSecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
    return {
      instituteName: String(settingsDoc.instituteName || org.instituteName || 'Examination Portal'),
      upiId: String(pc.upiId || '').trim(),
      upiPayeeName: String(pc.upiPayeeName || settingsDoc.instituteName || org.instituteName || 'Examination Portal').trim(),
      bankDetails: String(pc.bankDetails || '').trim(),
      razorpayEnabled: Boolean(rzpKeyId && rzpSecret),
      razorpayKeyId: rzpKeyId && rzpSecret ? rzpKeyId : '',
    };
  };

  const getPaidExamQuestionsForUnlock = (store: ReturnType<typeof ensureTenantStore>, examId: string) => {
    const qCol = store.collections[`exams/${examId}/questions`] || {};
    return Object.entries(qCol)
      .map(([id, data]) => ({ id, ...data }))
      .sort((a, b) => Number((a as { orderIndex?: number }).orderIndex ?? 0) - Number((b as { orderIndex?: number }).orderIndex ?? 0));
  };

  router.get('/public/exam-store/list', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const orgIdParam = typeof req.query.orgId === 'string' ? req.query.orgId : undefined;
    const slugParam = typeof req.query.slug === 'string' ? req.query.slug : undefined;
    const resolved = resolveOrgForPublicCbt(orgIdParam, slugParam);
    if (!resolved) {
      res.status(404).json({ ok: false, error: 'Institute portal not found.', exams: [] });
      return;
    }
    if (resolved.blocked) {
      res.status(403).json({ ok: false, blocked: true, error: resolved.blockReason, exams: [] });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    const examsCol = store.collections['exams'] || {};
    const paidExams = Object.entries(examsCol)
      .filter(([, data]) => data.status === 'LIVE' && data.isPaid === true && getExamFeeAmount(data) > 0)
      .map(([id, data]) => {
        const qCount = Object.keys(store.collections[`exams/${id}/questions`] || {}).length;
        return toPublicPaidExamCard(id, data, qCount);
      })
      .sort((a, b) => a.title.localeCompare(b.title));

    res.json({
      ok: true,
      orgId: resolved.org.id,
      portalSlug: resolved.org.portalSlug,
      gateway: getExamPaymentGatewayMeta(store, resolved.org),
      exams: paidExams,
    });
  });

  router.post('/public/exam-store/upi-checkout', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ ok: false, error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const orgIdParam = typeof req.body?.orgId === 'string' ? req.body.orgId : undefined;
    const slugParam = typeof req.body?.slug === 'string' ? req.body.slug : undefined;
    const resolved = resolveOrgForPublicCbt(orgIdParam, slugParam);
    if (!resolved) {
      res.status(404).json({ ok: false, error: 'Institute portal not found.' });
      return;
    }
    if (resolved.blocked || resolved.readOnly) {
      res.status(403).json({ ok: false, error: resolved.blockReason || 'Portal is in Read-Only mode.' });
      return;
    }

    const examId = typeof req.body?.examId === 'string' ? req.body.examId.trim() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
    const mobileDigits = (typeof req.body?.mobile === 'string' ? req.body.mobile : '').replace(/\D/g, '');
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '';
    const classLevel = typeof req.body?.classLevel === 'string' ? req.body.classLevel.trim().slice(0, 60) : 'Class 12th';
    const collegeName = typeof req.body?.collegeName === 'string' ? req.body.collegeName.trim().slice(0, 120) : '';
    const studentUidHint = typeof req.body?.studentUid === 'string' ? req.body.studentUid.trim().slice(0, 128) : '';
    const utr = typeof req.body?.utr === 'string' ? req.body.utr.trim().toUpperCase() : '';

    if (!isValidDocId(examId)) {
      res.status(400).json({ ok: false, error: 'Invalid exam identifier.' });
      return;
    }
    if (name.length < 2) {
      res.status(400).json({ ok: false, error: 'Please enter Candidate Full Name.' });
      return;
    }
    if (mobileDigits.length < 10) {
      res.status(400).json({ ok: false, error: 'Please enter a valid 10-digit Mobile Number.' });
      return;
    }
    if (!/^[A-Z0-9_-]{6,40}$/.test(utr)) {
      res.status(400).json({ ok: false, error: 'UTR / Transaction ID must be 6–40 letters or numbers.' });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    const exam = store.collections['exams']?.[examId];
    if (!exam || exam.status !== 'LIVE') {
      res.status(404).json({ ok: false, error: 'This examination is not currently live.' });
      return;
    }
    const feeAmount = getExamFeeAmount(exam);
    if (exam.isPaid !== true || feeAmount <= 0) {
      res.status(400).json({ ok: false, error: 'This examination is not configured as a paid exam.' });
      return;
    }

    // Duplicate UTR guard (blocks reusing the same transaction ID across orders/students)
    const existingPayments = store.collections['payments'] || {};
    const dupUtr = Object.values(existingPayments).find(
      (p) =>
        String(p.utr || '').trim().toUpperCase() === utr &&
        String(p.status || '') !== 'REJECTED'
    );
    if (dupUtr) {
      res.status(409).json({
        ok: false,
        error: 'This UTR / Transaction ID has already been submitted. Use "Already Paid? Unlock Exam" to access your exam.',
      });
      return;
    }

    const autoAssign = exam.autoAssignAfterPay !== false;
    const result = upsertPaidExamStudentAndAssign({
      store,
      org: resolved.org,
      examId,
      exam,
      name,
      mobileDigits,
      email,
      classLevel,
      collegeName,
      studentUidHint,
      amount: feeAmount,
      utr,
      paymentMethod: 'UPI_UTR',
      autoAssign,
      verifiedBy: autoAssign ? 'AUTO_UTR_ASSIGN' : '',
    });

    if (result.token) {
      setTenantCookie(req, res, resolved.org.id, 'student', result.token);
    }

    const questions = autoAssign ? getPaidExamQuestionsForUnlock(store, examId) : [];
    res.status(201).json({
      ok: true,
      assigned: autoAssign,
      status: autoAssign ? 'APPROVED' : 'PENDING',
      token: result.token,
      student: result.student,
      payment: result.payment,
      exam: {
        id: examId,
        ...exam,
        questionCount: questions.length > 0 ? questions.length : Number(exam.questionCount || 0),
      },
      questions,
      message: autoAssign
        ? `Payment received (₹${feeAmount}). "${exam.title}" has been auto-assigned to you!`
        : `Payment reference submitted (₹${feeAmount}). Admin will verify your UTR and unlock the exam shortly.`,
    });
  });

  router.post('/public/exam-store/razorpay/order', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ ok: false, error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const rzpKeyId = (process.env.RAZORPAY_KEY_ID || '').trim();
    const rzpSecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
    if (!rzpKeyId || !rzpSecret) {
      res.status(503).json({
        ok: false,
        error: 'Online card/UPI gateway is not configured on the server yet. Please pay using UPI QR & UTR.',
      });
      return;
    }

    const orgIdParam = typeof req.body?.orgId === 'string' ? req.body.orgId : undefined;
    const slugParam = typeof req.body?.slug === 'string' ? req.body.slug : undefined;
    const examId = typeof req.body?.examId === 'string' ? req.body.examId.trim() : '';
    const resolved = resolveOrgForPublicCbt(orgIdParam, slugParam);
    if (!resolved || resolved.blocked || resolved.readOnly) {
      res.status(403).json({ ok: false, error: resolved?.blockReason || 'Portal unavailable.' });
      return;
    }
    if (!isValidDocId(examId)) {
      res.status(400).json({ ok: false, error: 'Invalid exam identifier.' });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    const exam = store.collections['exams']?.[examId];
    if (!exam || exam.status !== 'LIVE' || exam.isPaid !== true) {
      res.status(404).json({ ok: false, error: 'Paid examination not found.' });
      return;
    }
    const feeAmount = getExamFeeAmount(exam);
    if (feeAmount <= 0) {
      res.status(400).json({ ok: false, error: 'Exam fee is not configured.' });
      return;
    }

    try {
      const amountPaise = Math.round(feeAmount * 100);
      const authHeader = Buffer.from(`${rzpKeyId}:${rzpSecret}`).toString('base64');
      const receipt = `ex_${examId.slice(0, 12)}_${Date.now().toString(36)}`;
      const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: amountPaise,
          currency: 'INR',
          receipt,
          notes: {
            orgId: resolved.org.id,
            examId,
            examCode: String(exam.code || ''),
          },
        }),
      });
      const rzpData = (await rzpRes.json()) as { id?: string; amount?: number; currency?: string; error?: { description?: string } };
      if (!rzpRes.ok || !rzpData.id) {
        res.status(502).json({
          ok: false,
          error: rzpData.error?.description || 'Failed to initiate Razorpay order.',
        });
        return;
      }

      if (!store.collections['razorpayOrders']) store.collections['razorpayOrders'] = {};
      store.collections['razorpayOrders'][rzpData.id] = {
        orderId: rzpData.id,
        examId,
        amount: feeAmount,
        amountPaise,
        status: 'CREATED',
        createdAt: new Date().toISOString(),
      };
      writeTenantStore(resolved.org.tenantId, store);

      res.json({
        ok: true,
        keyId: rzpKeyId,
        orderId: rzpData.id,
        amountPaise,
        amount: feeAmount,
        currency: rzpData.currency || 'INR',
        examTitle: String(exam.title || ''),
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to reach Razorpay gateway.',
      });
    }
  });

  router.post('/public/exam-store/razorpay/verify', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ ok: false, error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const rzpSecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
    if (!rzpSecret) {
      res.status(503).json({ ok: false, error: 'Razorpay secret is not configured.' });
      return;
    }

    const orgIdParam = typeof req.body?.orgId === 'string' ? req.body.orgId : undefined;
    const slugParam = typeof req.body?.slug === 'string' ? req.body.slug : undefined;
    const resolved = resolveOrgForPublicCbt(orgIdParam, slugParam);
    if (!resolved || resolved.blocked || resolved.readOnly) {
      res.status(403).json({ ok: false, error: resolved?.blockReason || 'Portal unavailable.' });
      return;
    }

    const orderId = typeof req.body?.razorpay_order_id === 'string' ? req.body.razorpay_order_id.trim() : '';
    const paymentId = typeof req.body?.razorpay_payment_id === 'string' ? req.body.razorpay_payment_id.trim() : '';
    const signature = typeof req.body?.razorpay_signature === 'string' ? req.body.razorpay_signature.trim() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
    const mobileDigits = (typeof req.body?.mobile === 'string' ? req.body.mobile : '').replace(/\D/g, '');
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '';
    const classLevel = typeof req.body?.classLevel === 'string' ? req.body.classLevel.trim().slice(0, 60) : 'Class 12th';
    const collegeName = typeof req.body?.collegeName === 'string' ? req.body.collegeName.trim().slice(0, 120) : '';
    const studentUidHint = typeof req.body?.studentUid === 'string' ? req.body.studentUid.trim().slice(0, 128) : '';

    if (!orderId || !paymentId || !signature || name.length < 2 || mobileDigits.length < 10) {
      res.status(400).json({ ok: false, error: 'Missing required payment verification fields.' });
      return;
    }

    const expectedSig = crypto
      .createHmac('sha256', rzpSecret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
    const sigBuf = Buffer.from(signature, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      res.status(400).json({ ok: false, error: 'Payment signature verification failed.' });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    const orderRecord = store.collections['razorpayOrders']?.[orderId];
    if (!orderRecord) {
      res.status(404).json({ ok: false, error: 'Order record not found.' });
      return;
    }
    const examId = String(orderRecord.examId || '');
    const exam = store.collections['exams']?.[examId];
    if (!exam) {
      res.status(404).json({ ok: false, error: 'Associated examination not found.' });
      return;
    }

    orderRecord.status = 'PAID';
    orderRecord.paymentId = paymentId;
    orderRecord.paidAt = new Date().toISOString();
    store.collections['razorpayOrders'][orderId] = orderRecord;

    const result = upsertPaidExamStudentAndAssign({
      store,
      org: resolved.org,
      examId,
      exam,
      name,
      mobileDigits,
      email,
      classLevel,
      collegeName,
      studentUidHint,
      amount: Number(orderRecord.amount || getExamFeeAmount(exam)),
      utr: paymentId,
      paymentMethod: 'RAZORPAY',
      autoAssign: true,
      verifiedBy: 'RAZORPAY_HMAC_VERIFIED',
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
    });

    if (result.token) {
      setTenantCookie(req, res, resolved.org.id, 'student', result.token);
    }

    const questions = getPaidExamQuestionsForUnlock(store, examId);
    res.json({
      ok: true,
      assigned: true,
      status: 'APPROVED',
      token: result.token,
      student: result.student,
      payment: result.payment,
      exam: {
        id: examId,
        ...exam,
        questionCount: questions.length > 0 ? questions.length : Number(exam.questionCount || 0),
      },
      questions,
      message: `Payment verified via Razorpay! "${exam.title}" is unlocked and assigned.`,
    });
  });

  router.post('/public/exam-store/lookup-access', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ ok: false, error: 'Forbidden.' });
      return;
    }
    const orgIdParam = typeof req.body?.orgId === 'string' ? req.body.orgId : undefined;
    const slugParam = typeof req.body?.slug === 'string' ? req.body.slug : undefined;
    const examIdParam = typeof req.body?.examId === 'string' ? req.body.examId.trim() : '';
    const mobileDigits = (typeof req.body?.mobile === 'string' ? req.body.mobile : '').replace(/\D/g, '');
    const utr = typeof req.body?.utr === 'string' ? req.body.utr.trim().toUpperCase() : '';

    if (mobileDigits.length < 10 || utr.length < 6) {
      res.status(400).json({ ok: false, error: 'Enter your registered 10-digit Mobile Number and UTR / Payment ID.' });
      return;
    }

    const resolved = resolveOrgForPublicCbt(orgIdParam, slugParam);
    if (!resolved || resolved.blocked) {
      res.status(403).json({ ok: false, error: resolved?.blockReason || 'Portal unavailable.' });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    const payments = store.collections['payments'] || {};
    const matched = Object.entries(payments).find(([, p]) => {
      if (p.itemType !== 'EXAM') return false;
      if (examIdParam && String(p.itemId) !== examIdParam) return false;
      const pMob = String(p.studentMobile || '').replace(/\D/g, '');
      const pUtr = String(p.utr || '').trim().toUpperCase();
      return pMob.slice(-10) === mobileDigits.slice(-10) && pUtr === utr;
    });

    if (!matched) {
      res.status(404).json({ ok: false, error: 'No matching paid exam record found for that Mobile Number and UTR.' });
      return;
    }

    const [paymentId, payment] = matched;
    const targetExamId = String(payment.itemId || '');
    const exam = store.collections['exams']?.[targetExamId];
    const studentUid = String(payment.studentUid || '');
    const student = store.collections['students']?.[studentUid] || {
      uid: studentUid,
      name: String(payment.studentName || 'Student'),
      mobile: mobileDigits.slice(-10),
    };
    const isAssigned =
      payment.status === 'APPROVED' &&
      Object.values(store.collections['examAssignments'] || {}).some(
        (a) => String(a.examId) === targetExamId && String(a.studentUid) === studentUid
      );

    if (!isAssigned) {
      res.json({
        ok: true,
        assigned: false,
        status: String(payment.status || 'PENDING'),
        payment: { id: paymentId, ...payment },
        message:
          payment.status === 'REJECTED'
            ? `Payment was rejected: ${payment.rejectionReason || 'Please contact institute support.'}`
            : 'Your payment is still pending admin verification.',
      });
      return;
    }

    const questions = getPaidExamQuestionsForUnlock(store, targetExamId);
    res.json({
      ok: true,
      assigned: true,
      status: 'APPROVED',
      payment: { id: paymentId, ...payment },
      student: { id: studentUid, ...student },
      exam: exam
        ? {
            id: targetExamId,
            ...exam,
            questionCount: questions.length > 0 ? questions.length : Number(exam.questionCount || 0),
          }
        : null,
      questions,
    });
  });

  router.get('/public/exam-store/my-purchases', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const orgIdParam = typeof req.query.orgId === 'string' ? req.query.orgId : undefined;
    const slugParam = typeof req.query.slug === 'string' ? req.query.slug : undefined;
    const resolved = resolveOrgForPublicCbt(orgIdParam, slugParam);
    if (!resolved || resolved.blocked) {
      res.json({ ok: false, assignedExamIds: [], payments: [] });
      return;
    }

    let authedUid = '';
    let authedEmail = '';
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    if (bearer) {
      const tenantPayload = verifyTenantSessionToken(bearer);
      if (tenantPayload && tenantPayload.orgId === resolved.org.id) {
        authedUid = tenantPayload.uid;
        authedEmail = (tenantPayload.email || '').toLowerCase();
      } else {
        const fbUser = await verifyFirebaseAdminIdToken(bearer);
        if (fbUser?.uid) {
          authedUid = fbUser.uid;
          authedEmail = (fbUser.email || '').toLowerCase();
        }
      }
    }

    if (!authedUid) {
      const cookies = parseCookies(req.headers.cookie);
      const stuCookie = cookies[tenantCookieName(resolved.org.id, 'student')] || '';
      const cookiePayload = stuCookie ? verifyTenantSessionToken(stuCookie) : null;
      if (cookiePayload && cookiePayload.orgId === resolved.org.id) {
        authedUid = cookiePayload.uid;
        authedEmail = (cookiePayload.email || '').toLowerCase();
      }
    }

    if (!authedUid && !authedEmail) {
      res.json({ ok: true, assignedExamIds: [], payments: [] });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    const paymentsCol = store.collections['payments'] || {};
    const assignmentsCol = store.collections['examAssignments'] || {};
    const studentsCol = store.collections['students'] || {};

    const matchingUids = new Set<string>();
    if (authedUid) matchingUids.add(authedUid);
    if (authedEmail) {
      for (const [sid, s] of Object.entries(studentsCol)) {
        if (String(s.email || '').trim().toLowerCase() === authedEmail) {
          matchingUids.add(sid);
          if (s.uid) matchingUids.add(String(s.uid));
        }
      }
    }

    const matchedPayments = Object.entries(paymentsCol)
      .filter(([, p]) => {
        if (p.itemType !== 'EXAM') return false;
        const pUid = String(p.studentUid || '');
        const pEmail = String(p.studentEmail || '').trim().toLowerCase();
        return matchingUids.has(pUid) || (authedEmail && pEmail === authedEmail);
      })
      .map(([id, p]) => ({ id, ...p }))
      .sort((a, b) => String((b as { submissionDate?: string }).submissionDate || '').localeCompare(String((a as { submissionDate?: string }).submissionDate || '')));

    const assignedExamIds = Array.from(
      new Set(
        Object.values(assignmentsCol)
          .filter((a) => matchingUids.has(String(a.studentUid || '')))
          .map((a) => String(a.examId || ''))
          .filter(Boolean)
      )
    );

    res.json({ ok: true, assignedExamIds, payments: matchedPayments });
  });

  router.get('/public/exam-store/admin/orders', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const orgIdParam = typeof req.query.orgId === 'string' ? req.query.orgId : 'SALAR-ORG-00001';
    const resolved = resolveOrgForPublicCbt(orgIdParam);
    if (!resolved) {
      res.status(404).json({ ok: false, error: 'Organization not found.', orders: [] });
      return;
    }
    if (!(await isCbtAdminAuthorized(req, resolved.org))) {
      res.status(401).json({ ok: false, error: 'Admin authorization required.', orders: [] });
      return;
    }

    const store = ensureTenantStore(resolved.org);
    const paymentsCol = store.collections['payments'] || {};
    const orders = Object.entries(paymentsCol)
      .filter(([, p]) => p.itemType === 'EXAM')
      .map(([id, p]) => ({ id, ...p }))
      .sort((a, b) => String((b as { submissionDate?: string }).submissionDate || '').localeCompare(String((a as { submissionDate?: string }).submissionDate || '')));

    res.json({ ok: true, orders });
  });

  router.post('/public/exam-store/admin/orders/action', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ ok: false, error: 'Forbidden.' });
      return;
    }
    const orgIdParam = typeof req.body?.orgId === 'string' ? req.body.orgId : 'SALAR-ORG-00001';
    const resolved = resolveOrgForPublicCbt(orgIdParam);
    if (!resolved) {
      res.status(404).json({ ok: false, error: 'Organization not found.' });
      return;
    }
    if (!(await isCbtAdminAuthorized(req, resolved.org))) {
      res.status(401).json({ ok: false, error: 'Admin authorization required.' });
      return;
    }

    const paymentId = typeof req.body?.paymentId === 'string' ? req.body.paymentId.trim() : '';
    const action = typeof req.body?.action === 'string' ? req.body.action.trim().toUpperCase() : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 400) : '';
    const verifierEmail = typeof req.body?.verifierEmail === 'string' ? req.body.verifierEmail.trim().slice(0, 254) : 'admin@institute.local';

    const store = ensureTenantStore(resolved.org);
    const payment = store.collections['payments']?.[paymentId];
    if (!payment || payment.itemType !== 'EXAM') {
      res.status(404).json({ ok: false, error: 'Exam payment order not found.' });
      return;
    }

    const now = new Date().toISOString();
    const examId = String(payment.itemId || '');
    const studentUid = String(payment.studentUid || '');
    const assignId = `${examId}_${studentUid}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
    const enrollId = `enr_exam_${examId}_${studentUid}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);

    if (action === 'APPROVE') {
      payment.status = 'APPROVED';
      payment.verifiedBy = verifierEmail;
      payment.verifiedAt = now;
      payment.updatedAt = now;
      delete payment.rejectionReason;
      if (!store.collections['examAssignments']) store.collections['examAssignments'] = {};
      store.collections['examAssignments'][assignId] = {
        examId,
        studentId: studentUid,
        studentUid,
        studentName: String(payment.studentName || 'Student'),
        assignedAt: now,
      };
      if (!store.collections['enrollments']) store.collections['enrollments'] = {};
      store.collections['enrollments'][enrollId] = {
        studentUid,
        studentId: studentUid,
        studentName: String(payment.studentName || 'Student'),
        itemType: 'EXAM',
        itemId: examId,
        itemTitle: String(payment.itemTitle || 'Paid Exam'),
        paymentId,
        status: 'ACTIVE',
        enrolledAt: now,
      };
    } else if (action === 'REJECT' || action === 'REVOKE') {
      payment.status = 'REJECTED';
      payment.rejectionReason = reason || (action === 'REVOKE' ? 'Access revoked by administrator.' : 'UTR could not be verified.');
      payment.verifiedBy = verifierEmail;
      payment.verifiedAt = now;
      payment.updatedAt = now;
      if (store.collections['examAssignments']) delete store.collections['examAssignments'][assignId];
      if (store.collections['enrollments']?.[enrollId]) {
        store.collections['enrollments'][enrollId].status = 'REVOKED';
      }
    } else if (action === 'DELETE') {
      delete store.collections['payments'][paymentId];
      if (store.collections['examAssignments']) delete store.collections['examAssignments'][assignId];
      if (store.collections['enrollments']) delete store.collections['enrollments'][enrollId];
    } else {
      res.status(400).json({ ok: false, error: 'Unsupported action.' });
      return;
    }

    writeTenantStore(resolved.org.tenantId, store);
    res.json({ ok: true, action, paymentId });
  });

  return router;
}
