import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import type { Express, Request, Response, NextFunction } from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import { createSalarRouter, telemetryMiddleware } from './salarRouter.ts';
import { SERVER_KEYS } from './salarStore.ts';
import { checkOrgAccessGuard, logClientLoginActivity } from './saasService.ts';
import { ADMIN_CRED_FILE, ROOT_DIR, UPLOADS_DIR } from './runtimePaths.ts';
import { verifyFirebaseAdminIdToken } from './firebaseAdminVerify.ts';
import {
  cloudPersistenceMiddleware,
  ensureCloudHydrated,
  loadUploadedFileFromCloud,
  markCloudDirty,
  persistUploadedFileToCloud,
} from './cloudPersistence.ts';

dotenv.config();

interface TrustedCloudDevice {
  deviceId: string;
  email: string;
  label: string;
  linkedAt: string;
  lastSeenAt: string;
}

interface AdminCredRecord {
  salt?: string;
  hash?: string;
  claimedAt?: string;
  trustedDevices?: Record<string, TrustedCloudDevice>;
}

function readAdminGateFileRaw(): AdminCredRecord {
  try {
    if (!fs.existsSync(ADMIN_CRED_FILE)) return {};
    const raw = fs.readFileSync(ADMIN_CRED_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as AdminCredRecord;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function readClaimedAdminCred(): { salt: string; hash: string; claimedAt: string } | null {
  const parsed = readAdminGateFileRaw();
  if (
    parsed &&
    typeof parsed.salt === 'string' &&
    parsed.salt.length > 0 &&
    typeof parsed.hash === 'string' &&
    parsed.hash.length > 0
  ) {
    return {
      salt: parsed.salt,
      hash: parsed.hash,
      claimedAt: parsed.claimedAt || '',
    };
  }
  return null;
}

function isValidDeviceId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{6,80}$/.test(id.trim());
}

function hashPasscode(passcode: string, saltHex?: string): { salt: string; hash: string } {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return { salt, hash: derived };
}

function verifyPasscode(passcode: string, salt: string, expectedHash: string): boolean {
  const { hash } = hashPasscode(passcode, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function getSessionSecret(): string {
  return process.env.SESSION_SECRET?.trim() || SERVER_KEYS.sessionSecret;
}

function signSessionToken(payload: { role: string; sub: string; exp: number }): string {
  const claims = { ...payload, tokenType: 'SALAR_ROOT_ADMIN_V1' };
  const encoded = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySessionToken(token: string): { role: string; sub: string; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as {
      role?: string;
      sub?: string;
      tokenType?: string;
      orgId?: string;
      exp?: number;
    };
    if (
      !parsed ||
      parsed.tokenType !== 'SALAR_ROOT_ADMIN_V1' ||
      parsed.role !== 'SUPER_ADMIN' ||
      typeof parsed.sub !== 'string' ||
      !parsed.sub ||
      'orgId' in parsed ||
      typeof parsed.exp !== 'number' ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return { role: parsed.role, sub: parsed.sub, exp: parsed.exp };
  } catch {
    return null;
  }
}

const ADMIN_COOKIE_NAME = 'gurukul_admin_session';
const ADMIN_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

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

function isSecureRequest(req: Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return req.secure || xfProto === 'https' || process.env.VERCEL === '1';
}

function setAdminSessionCookie(req: Request, res: Response, token: string) {
  const maxAgeSec = Math.floor(ADMIN_SESSION_TTL_MS / 1000);
  const attrs = isSecureRequest(req)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.setHeader('Set-Cookie', `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAgeSec}; ${attrs}`);
}

function clearAdminSessionCookie(req: Request, res: Response) {
  const attrs = isSecureRequest(req)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.setHeader('Set-Cookie', `${ADMIN_COOKIE_NAME}=; Path=/; Max-Age=0; ${attrs}`);
}

function verifyCsrfRequest(req: Request): boolean {
  if (req.headers['x-requested-with'] === 'XMLHttpRequest') {
    return true;
  }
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

function getAdminTokenFromReq(req: Request): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[ADMIN_COOKIE_NAME] || null;
}

function requireAdminToken(req: Request, res: Response, next: NextFunction) {
  const token = getAdminTokenFromReq(req);
  if (!token) {
    res.status(401).json({ error: 'Unauthorized: Missing admin session token' });
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload || payload.role !== 'SUPER_ADMIN') {
    res.status(401).json({ error: 'Unauthorized: Invalid or expired admin session' });
    return;
  }
  next();
}

const ALLOWED_MIME_EXT: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'text/plain': '.txt',
  'text/csv': '.csv',
};

const EXT_TO_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
};

export function createApiApp(): Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '25mb' }));
  app.use('/api', cloudPersistenceMiddleware);
  app.use(telemetryMiddleware);

  if (process.env.NODE_ENV !== 'test') {
    void ensureCloudHydrated();
  }

  // Admin Gate Auth Endpoints
  app.use('/api/auth/admin', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    next();
  });

  app.get('/api/auth/admin/status', (_req: Request, res: Response) => {
    const hasEnvPasscode = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
    const claimed = readClaimedAdminCred();
    res.json({
      hasEnvPasscode,
      hasClaimedPasscode: Boolean(claimed),
      requiresClaim: !hasEnvPasscode && !claimed,
    });
  });

  app.get('/api/auth/admin/session', (req: Request, res: Response) => {
    const token = getAdminTokenFromReq(req);
    if (!token) {
      res.json({ authenticated: false });
      return;
    }
    const payload = verifySessionToken(token);
    if (!payload || payload.role !== 'SUPER_ADMIN') {
      res.json({ authenticated: false });
      return;
    }
    res.json({ authenticated: true, role: 'SUPER_ADMIN', token });
  });

  app.post('/api/auth/admin/claim', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const hasEnvPasscode = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
    if (hasEnvPasscode) {
      res.status(409).json({ error: 'Admin passcode is configured via environment secret.' });
      return;
    }
    if (readClaimedAdminCred()) {
      res.status(409).json({ error: 'Admin passcode has already been claimed.' });
      return;
    }
    const guard = checkOrgAccessGuard('SALAR-ORG-00001');
    const allowedEmail = (guard?.org.email || 'gurukulclassestech@gmail.com').trim().toLowerCase();
    const emailInput = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (emailInput && emailInput !== allowedEmail && emailInput !== 'gurukulclassestech@gmail.com') {
      res.status(401).json({ error: `Unauthorized administrator email. Use ${allowedEmail}.` });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (passcode.length < 6 || passcode.length > 128) {
      res.status(400).json({ error: 'Password must be between 6 and 128 characters.' });
      return;
    }
    const existingRaw = readAdminGateFileRaw();
    const { salt, hash } = hashPasscode(passcode);
    const record: AdminCredRecord = {
      ...existingRaw,
      salt,
      hash,
      claimedAt: new Date().toISOString(),
    };
    fs.writeFileSync(ADMIN_CRED_FILE, JSON.stringify(record, null, 2), 'utf-8');
    markCloudDirty('admin_gate');
    const token = signSessionToken({
      role: 'SUPER_ADMIN',
      sub: `admin-gate:${emailInput || allowedEmail}`,
      exp: Date.now() + ADMIN_SESSION_TTL_MS,
    });
    setAdminSessionCookie(req, res, token);
    res.json({ ok: true, token });
  });

  app.post('/api/auth/admin/login', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const guard = checkOrgAccessGuard('SALAR-ORG-00001');
    if (guard?.evalResult.blocked) {
      void logClientLoginActivity({
        organizationId: 'SALAR-ORG-00001',
        tenantId: guard.org.tenantId,
        userEmail: guard.org.email,
        userName: guard.org.contactPerson,
        role: 'CLIENT_SUPER_ADMIN',
        ip: String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || '127.0.0.1',
        userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
        status: 'BLOCKED',
        reason: guard.evalResult.blockReason || 'Portal access blocked',
      });
      res.status(403).json({ error: guard.evalResult.blockReason || 'Portal access is currently suspended.' });
      return;
    }
    const reqIp = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || '127.0.0.1';
    const reqUa = String(req.headers['user-agent'] || '').slice(0, 160);
    const allowedEmail = (guard?.org.email || 'gurukulclassestech@gmail.com').trim().toLowerCase();
    const emailInput = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (emailInput && emailInput !== allowedEmail && emailInput !== 'gurukulclassestech@gmail.com') {
      void logClientLoginActivity({
        organizationId: 'SALAR-ORG-00001',
        tenantId: guard?.org.tenantId || 'tenant-gurukul-001',
        userEmail: emailInput,
        userName: guard?.org.contactPerson || 'Prof. Giri Sir',
        role: 'CLIENT_SUPER_ADMIN',
        ip: reqIp,
        userAgent: reqUa,
        status: 'FAILED',
        reason: 'Unauthorized administrator email',
      });
      res.status(401).json({ error: 'Invalid administrator email or password.' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    if (!passcode) {
      res.status(400).json({ error: 'Password is required.' });
      return;
    }

    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    if (envPasscode && envPasscode.length > 0) {
      const a = Buffer.from(passcode);
      const b = Buffer.from(envPasscode);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        void logClientLoginActivity({
          organizationId: 'SALAR-ORG-00001',
          tenantId: guard?.org.tenantId || 'tenant-gurukul-001',
          userEmail: emailInput || allowedEmail,
          userName: guard?.org.contactPerson || 'Prof. Giri Sir',
          role: 'CLIENT_SUPER_ADMIN',
          ip: reqIp,
          userAgent: reqUa,
          status: 'FAILED',
          reason: 'Invalid administrator password',
        });
        res.status(401).json({ error: 'Invalid administrator email or password.' });
        return;
      }
      const token = signSessionToken({
        role: 'SUPER_ADMIN',
        sub: `admin-gate:${emailInput || allowedEmail}`,
        exp: Date.now() + ADMIN_SESSION_TTL_MS,
      });
      setAdminSessionCookie(req, res, token);
      void logClientLoginActivity({
        organizationId: 'SALAR-ORG-00001',
        tenantId: guard?.org.tenantId || 'tenant-gurukul-001',
        userEmail: emailInput || allowedEmail,
        userName: guard?.org.contactPerson || 'Prof. Giri Sir',
        role: 'CLIENT_SUPER_ADMIN',
        ip: reqIp,
        userAgent: reqUa,
        status: 'SUCCESS',
      });
      res.json({ ok: true, token });
      return;
    }

    const claimed = readClaimedAdminCred();
    if (!claimed) {
      res.status(400).json({ error: 'No admin password configured yet. Set your initial admin password first.' });
      return;
    }

    if (!verifyPasscode(passcode, claimed.salt, claimed.hash)) {
      void logClientLoginActivity({
        organizationId: 'SALAR-ORG-00001',
        tenantId: guard?.org.tenantId || 'tenant-gurukul-001',
        userEmail: emailInput || allowedEmail,
        userName: guard?.org.contactPerson || 'Prof. Giri Sir',
        role: 'CLIENT_SUPER_ADMIN',
        ip: reqIp,
        userAgent: reqUa,
        status: 'FAILED',
        reason: 'Invalid administrator password',
      });
      res.status(401).json({ error: 'Invalid administrator email or password.' });
      return;
    }

    const token = signSessionToken({
      role: 'SUPER_ADMIN',
      sub: `admin-gate:${emailInput || allowedEmail}`,
      exp: Date.now() + ADMIN_SESSION_TTL_MS,
    });
    setAdminSessionCookie(req, res, token);
    void logClientLoginActivity({
      organizationId: 'SALAR-ORG-00001',
      tenantId: guard?.org.tenantId || 'tenant-gurukul-001',
      userEmail: emailInput || allowedEmail,
      userName: guard?.org.contactPerson || 'Prof. Giri Sir',
      role: 'CLIENT_SUPER_ADMIN',
      ip: reqIp,
      userAgent: reqUa,
      status: 'SUCCESS',
    });
    res.json({ ok: true, token });
  });

  app.post('/api/auth/admin/firebase-bridge', async (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const guard = checkOrgAccessGuard('SALAR-ORG-00001');
    if (guard?.evalResult.blocked) {
      res.status(403).json({ error: guard.evalResult.blockReason || 'Portal access is currently suspended.' });
      return;
    }
    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
    const deviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : '';
    const deviceLabel =
      typeof req.body?.deviceLabel === 'string' && req.body.deviceLabel.trim()
        ? req.body.deviceLabel.trim().slice(0, 80)
        : 'Browser Device';
    if (!idToken) {
      res.status(400).json({ error: 'Missing Firebase ID token.' });
      return;
    }
    try {
      const verified = await verifyFirebaseAdminIdToken(idToken);
      if (!verified) {
        res.status(403).json({ error: 'Unauthorized Google account for admin session.' });
        return;
      }
      if (isValidDeviceId(deviceId)) {
        const rawGate = readAdminGateFileRaw();
        const trusted = rawGate.trustedDevices ? { ...rawGate.trustedDevices } : {};
        const now = new Date().toISOString();
        const prev = trusted[deviceId];
        trusted[deviceId] = {
          deviceId,
          email: verified.email,
          label: deviceLabel,
          linkedAt: prev?.linkedAt || now,
          lastSeenAt: now,
        };
        const keys = Object.keys(trusted);
        if (keys.length > 25) {
          keys
            .sort((a, b) => trusted[a].lastSeenAt.localeCompare(trusted[b].lastSeenAt))
            .slice(0, keys.length - 25)
            .forEach((oldKey) => delete trusted[oldKey]);
        }
        fs.writeFileSync(
          ADMIN_CRED_FILE,
          JSON.stringify({ ...rawGate, trustedDevices: trusted }, null, 2),
          'utf-8'
        );
        markCloudDirty('admin_gate');
      }
      const token = signSessionToken({
        role: 'SUPER_ADMIN',
        sub: `google:${verified.email}`,
        exp: Date.now() + ADMIN_SESSION_TTL_MS,
      });
      setAdminSessionCookie(req, res, token);
      void logClientLoginActivity({
        organizationId: 'SALAR-ORG-00001',
        tenantId: guard?.org.tenantId || 'tenant-gurukul-001',
        userEmail: verified.email,
        userName: guard?.org.contactPerson || 'Google Admin',
        role: 'CLIENT_SUPER_ADMIN',
        ip: String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || '127.0.0.1',
        userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
        status: 'SUCCESS',
      });
      res.json({ ok: true, token, deviceLinked: isValidDeviceId(deviceId), email: verified.email });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to verify Firebase token.' });
    }
  });

  app.post('/api/auth/admin/device-unlink', requireAdminToken, (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    const deviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : '';
    if (isValidDeviceId(deviceId)) {
      const rawGate = readAdminGateFileRaw();
      if (rawGate.trustedDevices && rawGate.trustedDevices[deviceId]) {
        const trusted = { ...rawGate.trustedDevices };
        delete trusted[deviceId];
        fs.writeFileSync(
          ADMIN_CRED_FILE,
          JSON.stringify({ ...rawGate, trustedDevices: trusted }, null, 2),
          'utf-8'
        );
        markCloudDirty('admin_gate');
      }
    }
    clearAdminSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.post('/api/auth/admin/logout', (req: Request, res: Response) => {
    if (!verifyCsrfRequest(req)) {
      res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      return;
    }
    clearAdminSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/auth/admin/verify', requireAdminToken, (_req: Request, res: Response) => {
    res.json({ valid: true, role: 'SUPER_ADMIN' });
  });

  // File Upload & Download Storage Endpoints
  app.post('/api/files/upload', async (req: Request, res: Response) => {
    try {
      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName : 'upload';
      const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType.toLowerCase() : '';
      const base64Data = typeof req.body?.base64Data === 'string' ? req.body.base64Data : '';

      if (!base64Data) {
        res.status(400).json({ error: 'Missing file data.' });
        return;
      }

      const cleanBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.length === 0 || buffer.length > 20 * 1024 * 1024) {
        res.status(400).json({ error: 'File must be between 1 byte and 20 MB.' });
        return;
      }

      const inferredExt = ALLOWED_MIME_EXT[mimeType] || path.extname(fileName).toLowerCase();
      if (!inferredExt || !EXT_TO_MIME[inferredExt]) {
        res.status(400).json({ error: 'Unsupported file type. Allowed: PDF, PNG, JPG, WEBP, TXT, CSV.' });
        return;
      }

      const baseSafe =
        path
          .basename(fileName, path.extname(fileName))
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 48) || 'file';
      const uniqueName = `${baseSafe}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${inferredExt}`;
      const targetPath = path.resolve(UPLOADS_DIR, uniqueName);
      if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid target file path.' });
        return;
      }

      fs.writeFileSync(targetPath, buffer);
      const resolvedMime = EXT_TO_MIME[inferredExt] || 'application/octet-stream';
      const cloudStatus = await persistUploadedFileToCloud(uniqueName, buffer, resolvedMime);

      const sizeKb = buffer.length / 1024;
      const fileSize = sizeKb >= 1024 ? `${(sizeKb / 1024).toFixed(2)} MB` : `${Math.max(1, Math.round(sizeKb))} KB`;

      res.json({
        url: `/api/files/${uniqueName}`,
        storedName: uniqueName,
        fileName: path.basename(fileName),
        fileSize,
        persistent: cloudStatus.persistent,
      });
    } catch (err) {
      console.error('File upload failed:', err);
      res.status(500).json({ error: 'File upload failed.' });
    }
  });

  app.get('/api/files/:filename', async (req: Request, res: Response) => {
    const rawName = String(req.params.filename || '');
    const safeName = path.basename(rawName);
    if (!safeName || safeName !== rawName || !/^[a-zA-Z0-9_.\-]+$/.test(safeName)) {
      res.status(400).json({ error: 'Invalid filename.' });
      return;
    }

    const ext = path.extname(safeName).toLowerCase();
    const fallbackMime = EXT_TO_MIME[ext] || 'application/octet-stream';
    const asAttachment = req.query.download === '1';

    let resolvedPath = path.resolve(UPLOADS_DIR, safeName);
    if (!resolvedPath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
      const bundledUploads = path.resolve(ROOT_DIR, 'uploads');
      const fallbackPath = path.resolve(bundledUploads, safeName);
      if (fallbackPath.startsWith(bundledUploads + path.sep) && fs.existsSync(fallbackPath)) {
        resolvedPath = fallbackPath;
      } else {
        const recovered = await loadUploadedFileFromCloud(safeName);
        if (recovered) {
          res.setHeader('Content-Type', recovered.mimeType || fallbackMime);
          res.setHeader('Cache-Control', 'public, max-age=86400');
          res.setHeader('Content-Disposition', `${asAttachment ? 'attachment' : 'inline'}; filename="${safeName}"`);
          res.send(recovered.buffer);
          return;
        }
        res.status(404).json({ error: 'File not found.' });
        return;
      }
    }

    res.setHeader('Content-Type', fallbackMime);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Content-Disposition', `${asAttachment ? 'attachment' : 'inline'}; filename="${safeName}"`);
    fs.createReadStream(resolvedPath).pipe(res);
  });

  app.get('/api/public/starter-formula-sheet', (req: Request, res: Response) => {
    const content = [
      'CALCULUS & ALGEBRA — QUICK REVISION FORMULA COMPENDIUM',
      '======================================================',
      '',
      '1. STANDARD LIMITS',
      '   - lim(x->0) sin(x)/x = 1',
      '   - lim(x->0) (1 - cos(ax))/x^2 = a^2 / 2',
      '   - lim(x->0) (e^x - 1)/x = 1',
      '',
      '2. DEFINITE INTEGRATION PROPERTIES',
      '   - King Property: int_a^b f(x) dx = int_a^b f(a + b - x) dx',
      '   - Queen Property: int_0^(2a) f(x) dx = 2 * int_0^a f(x) dx if f(2a - x) = f(x)',
      '',
      '3. MATRICES & DETERMINANTS (ORDER n)',
      '   - |adj(A)| = |A|^(n-1)',
      '   - |kA| = k^n * |A|',
      '   - |A^(-1)| = 1 / |A|',
      '',
      '4. QUADRATIC EQUATIONS (ax^2 + bx + c = 0)',
      '   - alpha + beta = -b/a,  alpha * beta = c/a',
      '   - alpha^2 + beta^2 = (alpha + beta)^2 - 2*alpha*beta',
      '',
    ].join('\n');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    const asAttachment = req.query.download === '1';
    res.setHeader(
      'Content-Disposition',
      `${asAttachment ? 'attachment' : 'inline'}; filename="Formula-Compendium.txt"`
    );
    res.send(content);
  });

  // Mathematical OCR Extraction Endpoint (@google/genai Server-Side)
  app.post('/api/ocr/extract', async (req: Request, res: Response) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
        res.status(503).json({
          error: 'GEMINI_API_KEY is not configured. Please add your Gemini API key in environment secrets.',
        });
        return;
      }

      const fileBase64 = typeof req.body?.fileBase64 === 'string' ? req.body.fileBase64 : '';
      const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'image/png';
      const rawText = typeof req.body?.rawText === 'string' ? req.body.rawText : '';
      const defaultClass = typeof req.body?.defaultClass === 'string' ? req.body.defaultClass : 'Class 12th';
      const defaultExamCategory =
        typeof req.body?.defaultExamCategory === 'string' ? req.body.defaultExamCategory : 'JEE Main';
      const mcqOnly = req.body?.mcqOnly === true;
      const images = Array.isArray(req.body?.images)
        ? (req.body.images as Array<{ fileBase64?: string; mimeType?: string; pageNumber?: number }>).filter(
            (img) => typeof img?.fileBase64 === 'string' && img.fileBase64.length > 0
          )
        : [];

      if (images.length > 6) {
        res.status(400).json({ error: 'Send at most 6 PDF pages per extraction batch.' });
        return;
      }

      if (!fileBase64 && images.length === 0 && !rawText.trim()) {
        res.status(400).json({ error: 'Provide an uploaded image/PDF or raw PCMB text for extraction.' });
        return;
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const systemInstruction = `You are a precision PCMB (Physics, Chemistry, Mathematics & Biology) OCR & Exam Question Extraction Engine for IIT-JEE, NEET, GPAT, and MHT-CET.
CRITICAL RULES:
1. Preserve ALL scientific and mathematical notation faithfully: √, π, ∫, Σ, ∞, θ, α, β, chemical formulas (H2O, SO4^{2-}), reaction arrows (→, ⇌), thermodynamic symbols (ΔH, ΔG), vector notation, units (m/s², Ω, mol/L), matrices, determinants, fractions, exponents, and subscripts.
2. Wrap inline LaTeX formulas in $...$ and display equations in $$...$$ so KaTeX renders them accurately, OR preserve Unicode mathematical glyphs verbatim. NEVER silently alter numbers, signs, limits, coefficients, or biological terminology.
3. Extract EVERY distinct question in exact printed order into the structured JSON schema with options A, B, C, D${mcqOnly ? '.' : ' (empty array for NUMERICAL or INTEGER types).'}
4. ${mcqOnly ? 'STRICT MCQ ONLY MODE: Set questionType ONLY to SINGLE_MCQ or MULTI_MCQ. NEVER output NUMERICAL or INTEGER.' : 'Set questionType to one of: SINGLE_MCQ, MULTI_MCQ, NUMERICAL, INTEGER, IMAGE_BASED.'}
5. Do not invent fake answers if not present in the source; if an answer key is not visible, leave correctAnswer empty string "" so the faculty reviewer can verify and fill it.`;

      const parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> = [];
      if (images.length > 0) {
        for (let i = 0; i < images.length; i += 1) {
          const item = images[i];
          const cleanData = item.fileBase64!.includes(',') ? item.fileBase64!.split(',')[1] : item.fileBase64!;
          const pNum = typeof item.pageNumber === 'number' ? item.pageNumber : i + 1;
          parts.push({ text: `Question Paper Page ${pNum}:` });
          parts.push({
            inlineData: {
              mimeType: typeof item.mimeType === 'string' ? item.mimeType : 'image/jpeg',
              data: cleanData,
            },
          });
        }
      } else if (fileBase64) {
        const cleanData = fileBase64.includes(',') ? fileBase64.split(',')[1] : fileBase64;
        const resolvedMime =
          cleanData.startsWith('JVBERi0') || mimeType === 'application/x-pdf'
            ? 'application/pdf'
            : mimeType || 'image/png';
        parts.push({
          inlineData: {
            mimeType: resolvedMime,
            data: cleanData,
          },
        });
      }
      parts.push({
        text: rawText.trim()
          ? `Extract all PCMB (Physics, Chemistry, Mathematics & Biology) questions from the attached source and/or text below (default class: ${defaultClass}, target: ${defaultExamCategory}):\n\n${rawText}`
          : `Extract all PCMB (Physics, Chemistry, Mathematics & Biology) questions from this uploaded question paper accurately in printed order (default class: ${defaultClass}, target: ${defaultExamCategory}). Preserve all equations, chemical formulas, integrals, matrices, square roots, and symbols without modifying them.`,
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING, description: 'Short descriptive title of the PCMB question' },
                questionText: { type: Type.STRING, description: 'Full question text preserving Physics/Chemistry/Math/Biology notation and LaTeX' },
                questionType: {
                  type: Type.STRING,
                  description: mcqOnly ? 'SINGLE_MCQ or MULTI_MCQ' : 'SINGLE_MCQ, MULTI_MCQ, NUMERICAL, INTEGER, or IMAGE_BASED',
                },
                options: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      id: { type: Type.STRING },
                      text: { type: Type.STRING },
                    },
                  },
                },
                correctAnswer: { type: Type.STRING, description: 'Correct option (e.g. A or A,C) or numeric value' },
                explanation: { type: Type.STRING, description: 'Solution steps if present' },
                difficulty: { type: Type.STRING, description: 'EASY, MEDIUM, or HARD' },
                chapter: { type: Type.STRING },
                topic: { type: Type.STRING },
                positiveMarks: { type: Type.NUMBER },
                negativeMarks: { type: Type.NUMBER },
              },
            },
          },
        },
      });

      const text = (response.text ?? '[]').trim();
      const extracted = JSON.parse(text);
      const rawList = Array.isArray(extracted) ? extracted : [];
      const sanitized = mcqOnly
        ? rawList.map((entry: Record<string, unknown>) => ({
            ...entry,
            questionType: entry.questionType === 'MULTI_MCQ' ? 'MULTI_MCQ' : 'SINGLE_MCQ',
          }))
        : rawList;
      res.json({ questions: sanitized });
    } catch (err: unknown) {
      console.error('OCR extraction error:', err);
      const message = err instanceof Error ? err.message : 'Mathematical OCR extraction failed.';
      res.status(500).json({ error: message });
    }
  });

  // Bulk Image Question Type & Answer Key Detector (Single MCQ, Multiple MCQ, Numerical)
  app.post('/api/ocr/detect-bulk-keys', async (req: Request, res: Response) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
        res.status(503).json({
          error: 'GEMINI_API_KEY is not configured. Please add your Gemini API key in environment secrets.',
        });
        return;
      }

      const mode = req.body?.mode === 'ANSWER_KEY_SHEET' ? 'ANSWER_KEY_SHEET' : 'QUESTION_IMAGES';
      const mcqOnly = req.body?.mcqOnly === true;
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      if (mode === 'ANSWER_KEY_SHEET') {
        const fileBase64 = typeof req.body?.fileBase64 === 'string' ? req.body.fileBase64 : '';
        const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'image/png';
        const rawText = typeof req.body?.rawText === 'string' ? req.body.rawText : '';
        const expectedCount = Math.max(1, Math.min(200, Number(req.body?.expectedCount) || 50));

        if (!fileBase64 && !rawText.trim()) {
          res.status(400).json({ error: 'Provide an answer key sheet image or text to scan.' });
          return;
        }

        const parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> = [];
        if (fileBase64) {
          const cleanData = fileBase64.includes(',') ? fileBase64.split(',')[1] : fileBase64;
          parts.push({ inlineData: { mimeType, data: cleanData } });
        }
        parts.push({
          text: rawText.trim()
            ? `Extract the question number, question type, and answer key for up to ${expectedCount} questions from this answer key source${mcqOnly ? ' (ALL questions are MCQ — assign ONLY SINGLE_MCQ or MULTI_MCQ, NEVER NUMERICAL, and never confuse question numbers 1..50 with answers)' : ''}:\n\n${rawText}`
            : `Read every question number (1..${expectedCount}) and its answer key from this Answer Key Sheet image. Classify each entry cleanly into ${mcqOnly ? 'SINGLE_MCQ or MULTI_MCQ ONLY (never NUMERICAL)' : 'SINGLE_MCQ, MULTI_MCQ, or NUMERICAL'}.`,
        });

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: { parts },
          config: {
            systemInstruction: `You are an Answer Key OCR Parser for IIT-JEE, MHT-CET, and NEET exams.
For each entry in the answer key sheet:
1. "index": 1-based question number (integer 1, 2, 3...). Do NOT treat the question number as the answer key.
2. "questionType":
   - "SINGLE_MCQ" if the answer is a single option letter (A, B, C, or D; treat 1/2/3/4 option numbers ONLY if clearly MCQ options -> convert 1->A, 2->B, 3->C, 4->D).
   - "MULTI_MCQ" if the answer has multiple option letters (e.g. "A,C", "A, B, D", "AC", "B+D"). Normalize to uppercase comma-separated sorted letters like "A,C".
   ${mcqOnly ? '- STRICT MCQ ONLY MODE: NEVER return "NUMERICAL". Every entry must be SINGLE_MCQ or MULTI_MCQ.' : '- "NUMERICAL" if the answer is a numerical/integer/decimal value (e.g. "42", "-3.5", "0.25", "120").'}
3. "answerKey": Exact normalized key ("A", "A,C"${mcqOnly ? '' : ', or "42.5"'}).`,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  index: { type: Type.INTEGER },
                  questionType: {
                    type: Type.STRING,
                    description: mcqOnly ? 'SINGLE_MCQ or MULTI_MCQ' : 'SINGLE_MCQ, MULTI_MCQ, or NUMERICAL',
                  },
                  answerKey: { type: Type.STRING },
                },
              },
            },
          },
        });

        const rawJson = (response.text ?? '[]').trim();
        const parsed = JSON.parse(rawJson);
        const rawList = Array.isArray(parsed) ? parsed : [];
        const sanitized = mcqOnly
          ? rawList.map((entry: { index?: number; questionType?: string; answerKey?: string }) => ({
              ...entry,
              questionType: entry.questionType === 'MULTI_MCQ' ? 'MULTI_MCQ' : 'SINGLE_MCQ',
            }))
          : rawList;
        res.json({ results: sanitized });
        return;
      }

      // QUESTION_IMAGES mode: inspect batch of question images
      const images = Array.isArray(req.body?.images)
        ? (req.body.images as Array<{ index?: number; fileBase64?: string; mimeType?: string }>)
        : [];
      if (images.length === 0 || images.length > 10) {
        res.status(400).json({ error: 'Provide between 1 and 10 question images per batch.' });
        return;
      }

      const parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> = [];
      const indexHints: number[] = [];
      for (const item of images) {
        if (!item.fileBase64) continue;
        const cleanData = item.fileBase64.includes(',') ? item.fileBase64.split(',')[1] : item.fileBase64;
        const qIndex = Number(item.index) || indexHints.length;
        indexHints.push(qIndex);
        parts.push({ text: `Question slot #${qIndex}:` });
        parts.push({
          inlineData: {
            mimeType: typeof item.mimeType === 'string' ? item.mimeType : 'image/jpeg',
            data: cleanData,
          },
        });
      }

      if (indexHints.length === 0) {
        res.status(400).json({ error: 'No valid image payloads provided.' });
        return;
      }

      parts.push({
        text: `Analyze each numbered question image (${indexHints.join(', ')}). Classify its questionType (${mcqOnly ? '"SINGLE_MCQ" or "MULTI_MCQ" ONLY' : '"SINGLE_MCQ", "MULTI_MCQ", or "NUMERICAL"'}) and detect its answerKey if printed/marked or solvable. Return one JSON object per question slot.`,
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          systemInstruction: `You classify PCMB (Physics, Chemistry, Mathematics, Biology) exam question images for JEE Main, JEE Advanced, NEET, and MHT-CET.
For each "Question slot #N":
1. "index": exact integer N from the slot label.
2. "questionType":
   ${mcqOnly ? '- STRICT MCQ ONLY MODE: NEVER return "NUMERICAL". Always classify as "SINGLE_MCQ" or "MULTI_MCQ".' : '- "NUMERICAL" if it has NO A/B/C/D options, asks for a numerical/integer value, "fill in the blank", or says "Integer/Numerical Type".'}
   - "MULTI_MCQ" if it says "one or more than one correct", "multiple correct", or has multiple marked answers.
   - "SINGLE_MCQ" if it is a standard single-choice A/B/C/D MCQ.
3. "answerKey":
   - First check if an answer key, tick mark, bolded option, or "Ans:" is visible on the image.
   - If not printed, carefully solve the PCMB question to provide the verified answer key ("A" for SINGLE_MCQ, "A,C" for MULTI_MCQ${mcqOnly ? '' : ', or numeric value like "42" / "-3.5" for NUMERICAL'}). If genuinely unreadable or ambiguous, return "".`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                index: { type: Type.INTEGER },
                questionType: {
                  type: Type.STRING,
                  description: mcqOnly ? 'SINGLE_MCQ or MULTI_MCQ' : 'SINGLE_MCQ, MULTI_MCQ, or NUMERICAL',
                },
                answerKey: { type: Type.STRING },
              },
            },
          },
        },
      });

      const rawJson = (response.text ?? '[]').trim();
      const parsed = JSON.parse(rawJson);
      const rawList = Array.isArray(parsed) ? parsed : [];
      const sanitized = mcqOnly
        ? rawList.map((entry: { index?: number; questionType?: string; answerKey?: string }) => ({
            ...entry,
            questionType: entry.questionType === 'MULTI_MCQ' ? 'MULTI_MCQ' : 'SINGLE_MCQ',
          }))
        : rawList;
      res.json({ results: sanitized });
    } catch (err: unknown) {
      console.error('Bulk key/type detection error:', err);
      const message = err instanceof Error ? err.message : 'Bulk answer key & type detection failed.';
      res.status(500).json({ error: message });
    }
  });

  // SALAR Tech Multi-Tenant SaaS & Owner Governance API
  app.use('/api', createSalarRouter());

  return app;
}
