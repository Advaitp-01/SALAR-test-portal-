import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'salar-platform-test-'));
const tempDataDir = path.join(tempRoot, 'data');
const tempUploadsDir = path.join(tempRoot, 'uploads');
fs.mkdirSync(tempDataDir, { recursive: true });
fs.mkdirSync(tempUploadsDir, { recursive: true });

process.env.SALAR_DATA_DIR = tempDataDir;
process.env.SALAR_UPLOADS_DIR = tempUploadsDir;
process.env.OWNER_USERNAME = 'testowner';
process.env.OWNER_PASSWORD = 'OwnerPassword!2026';

let server: http.Server;
let baseUrl = '';
let ownerToken = '';

async function apiJson<T = Record<string, unknown>>(
  route: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
    ...(options.headers || {}),
  };
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const resp = await fetch(`${baseUrl}${route}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await resp.text();
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text };
  }
  return { status: resp.status, data: parsed as T };
}

async function createIsolatedClient(name: string, email: string, planCode = 'STARTER', billingCycle = 'MONTHLY') {
  const allocRes = await apiJson<{ allocation: { id: string } }>('/api/owner/allocations', {
    method: 'POST',
    token: ownerToken,
    body: {
      name: `${name} Allocation`,
      deploymentType: 'SHARED_MULTI_TENANT',
      capacityStudents: 500,
      capacityExams: 100,
    },
  });
  assert.equal(allocRes.status, 200);

  const orgRes = await apiJson<{
    organization: { id: string; portalSlug: string; instituteName: string; tenantId: string; planCode: string };
    license: { id: string; licenseKey: string };
  }>('/api/owner/organizations', {
    method: 'POST',
    token: ownerToken,
    body: {
      instituteName: name,
      contactPerson: `${name} Director`,
      email,
      mobile: '9876543210',
      planCode,
      billingCycle,
      portalAllocationId: allocRes.data.allocation.id,
      initialAdminPasscode: 'InitialPass#123',
    },
  });
  assert.equal(orgRes.status, 201);
  return orgRes.data;
}

describe('SALAR Tech Owner Dashboard & Client Portal Full-Stack Sync Suite', () => {
  let clientAId = '';
  let clientASlug = '';
  let clientAAdminToken = '';
  let clientAStudentToken = '';
  let clientAStudentUid = '';

  let clientBId = '';
  let clientBAdminToken = '';

  before(async () => {
    const { createApiApp } = await import('../server/appFactory.ts');
    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const loginRes = await apiJson<{ ok: boolean; token: string }>('/api/owner/auth/login', {
      method: 'POST',
      body: {
        username: process.env.OWNER_USERNAME,
        password: process.env.OWNER_PASSWORD,
      },
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.data.ok, true);
    assert.ok(loginRes.data.token);
    ownerToken = loginRes.data.token;

    const orgA = await createIsolatedClient('Apex Quantum Academy', 'admin@apexquantum.in', 'STARTER', 'MONTHLY');
    clientAId = orgA.organization.id;
    clientASlug = orgA.organization.portalSlug;

    const orgB = await createIsolatedClient('Zenith Medical Prep', 'admin@zenithmed.in', 'PRO', 'MONTHLY');
    clientBId = orgB.organization.id;

    // Login Client A Admin & register a Student in Client A
    const adminLoginA = await apiJson<{ ok: boolean; token: string }>(`/api/tenant/${clientAId}/auth/admin/login`, {
      method: 'POST',
      body: { email: 'admin@apexquantum.in', passcode: 'InitialPass#123' },
    });
    assert.equal(adminLoginA.status, 200);
    clientAAdminToken = adminLoginA.data.token;

    const stuRegA = await apiJson<{ ok: boolean; token: string; student: { uid: string; email: string } }>(
      `/api/tenant/${clientAId}/auth/student/register`,
      {
        method: 'POST',
        body: {
          name: 'Aarav Sharma',
          email: 'aarav@apexquantum.in',
          password: 'StudentPass#123',
          mobile: '9123456789',
          classLevel: 'Class 12th',
          targetExam: 'JEE Main',
        },
      }
    );
    assert.equal(stuRegA.status, 201);
    clientAStudentToken = stuRegA.data.token;
    clientAStudentUid = stuRegA.data.student.uid;

    // Login Client B Admin
    const adminLoginB = await apiJson<{ ok: boolean; token: string }>(`/api/tenant/${clientBId}/auth/admin/login`, {
      method: 'POST',
      body: { email: 'admin@zenithmed.in', passcode: 'InitialPass#123' },
    });
    assert.equal(adminLoginB.status, 200);
    clientBAdminToken = adminLoginB.data.token;
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('1. Owner records partial/full manual payment & updates status -> Client Portal syncs & preserves manual vs gateway distinction', async () => {
    const summaryBefore = await apiJson<{
      invoices: Array<{ id: string; totalAmount: number; balanceDue?: number; status: string }>;
    }>(`/api/owner/organizations/${clientAId}/summary`, { token: ownerToken });
    assert.equal(summaryBefore.status, 200);
    const inv = summaryBefore.data.invoices[0];
    assert.ok(inv);
    assert.equal(inv.status, 'PENDING');

    const halfAmount = Math.floor(inv.totalAmount / 2);
    const part1 = await apiJson<{
      payment: { id: string; verificationSource: string; signatureVerified: boolean; partialPayment: boolean; receiptNumber: string };
      invoice: { status: string; paidAmount: number; balanceDue: number };
    }>('/api/owner/billing/payments/manual', {
      method: 'POST',
      token: ownerToken,
      body: {
        invoiceId: inv.id,
        organizationId: clientAId,
        amount: halfAmount,
        paymentMode: 'UPI',
        utrOrReference: 'UTR-APEX-PART-001',
        payerName: 'Apex Quantum Director',
        status: 'VERIFIED',
      },
    });
    assert.equal(part1.status, 200);
    assert.equal(part1.data.invoice.status, 'PARTIAL');
    assert.equal(part1.data.payment.verificationSource, 'MANUAL_OWNER');
    assert.equal(part1.data.payment.signatureVerified, false);
    assert.equal(part1.data.payment.partialPayment, true);
    assert.ok(part1.data.payment.receiptNumber);

    const remaining = part1.data.invoice.balanceDue;
    const part2 = await apiJson<{
      payment: { id: string; verificationSource: string; signatureVerified: boolean };
      invoice: { status: string; balanceDue: number };
    }>('/api/owner/billing/payments/manual', {
      method: 'POST',
      token: ownerToken,
      body: {
        invoiceId: inv.id,
        organizationId: clientAId,
        amount: remaining,
        paymentMode: 'BANK_TRANSFER',
        utrOrReference: 'NEFT-APEX-FINAL-002',
        payerName: 'Apex Quantum Director',
        status: 'VERIFIED',
      },
    });
    assert.equal(part2.status, 200);
    assert.equal(part2.data.invoice.status, 'PAID');
    assert.equal(part2.data.invoice.balanceDue, 0);
    assert.equal(part2.data.payment.verificationSource, 'MANUAL_OWNER');
    assert.equal(part2.data.payment.signatureVerified, false);

    // Official receipt reflects manual recording (not gateway verified)
    const rcptRes = await apiJson<{
      receipt: { verificationSource: string; verificationLabel: string; amount: number; receiptNumber: string };
    }>(`/api/public/portal-billing/receipt/${part1.data.payment.id}?slug=${clientASlug}`);
    assert.equal(rcptRes.status, 200);
    assert.equal(rcptRes.data.receipt.verificationSource, 'MANUAL_OWNER');
    assert.match(rcptRes.data.receipt.verificationLabel, /Manually Recorded/i);

    // Client portal billing summary immediately reflects PAID invoice and 0 pending balance
    const billingRes = await apiJson<{
      tenantContext: { pendingBalance: number; status: string };
      invoices: Array<{ id: string; status: string; balanceDue: number }>;
      payments: Array<{ id: string; status: string; verificationSource: string }>;
    }>(`/api/public/portal-billing?slug=${clientASlug}`);
    assert.equal(billingRes.status, 200);
    assert.equal(billingRes.data.tenantContext.pendingBalance, 0);
    assert.equal(billingRes.data.invoices.find((i) => i.id === inv.id)?.status, 'PAID');
    assert.equal(billingRes.data.payments.length, 2);

    // Update payment status to REFUNDED and restore back to VERIFIED
    const refundRes = await apiJson<{
      payment: { status: string };
      invoice: { status: string; balanceDue: number };
    }>(`/api/owner/billing/payments/${part2.data.payment.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { status: 'REFUNDED', reason: 'Duplicate NEFT test reversal' },
    });
    assert.equal(refundRes.status, 200);
    assert.equal(refundRes.data.payment.status, 'REFUNDED');
    assert.equal(refundRes.data.invoice.status, 'PARTIAL');

    const reverifyRes = await apiJson<{
      payment: { status: string };
      invoice: { status: string; balanceDue: number };
    }>(`/api/owner/billing/payments/${part2.data.payment.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { status: 'VERIFIED', reason: 'Settled back in bank account' },
    });
    assert.equal(reverifyRes.status, 200);
    assert.equal(reverifyRes.data.invoice.status, 'PAID');
    assert.equal(reverifyRes.data.invoice.balanceDue, 0);
  });

  it('2. Owner activates trial -> Client Portal shows trial badge, active status & exact days remaining', async () => {
    const actRes = await apiJson<{
      organization: { billingCycle: string; status: string };
      license: { billingCycle: string; status: string };
    }>(`/api/owner/organizations/${clientAId}/trial/activate`, {
      method: 'POST',
      token: ownerToken,
      body: { days: 14, accessPolicy: 'BLOCK_ALL', notes: '14-day evaluation trial' },
    });
    assert.equal(actRes.status, 200);
    assert.equal(actRes.data.organization.billingCycle, 'TRIAL');
    assert.equal(actRes.data.license.status, 'ACTIVE');

    const ctx = await apiJson<{
      isTrial: boolean;
      trialDaysRemaining: number;
      licenseStatus: string;
      accessBlocked: boolean;
    }>(`/api/public/tenant-context?slug=${clientASlug}`);
    assert.equal(ctx.status, 200);
    assert.equal(ctx.data.isTrial, true);
    assert.equal(ctx.data.licenseStatus, 'ACTIVE');
    assert.equal(ctx.data.accessBlocked, false);
    assert.ok(ctx.data.trialDaysRemaining >= 13 && ctx.data.trialDaysRemaining <= 15);
  });

  it('3. Owner extends trial -> expiry & remaining days increment immediately in Client Portal', async () => {
    const extRes = await apiJson<{
      license: { expirationDate: string };
    }>(`/api/owner/organizations/${clientAId}/trial/extend`, {
      method: 'POST',
      token: ownerToken,
      body: { days: 10, notes: 'Extended by 10 days' },
    });
    assert.equal(extRes.status, 200);

    const ctx = await apiJson<{
      isTrial: boolean;
      trialDaysRemaining: number;
      licenseExpirationDate: string;
    }>(`/api/public/tenant-context?slug=${clientASlug}`);
    assert.equal(ctx.status, 200);
    assert.equal(ctx.data.isTrial, true);
    assert.equal(ctx.data.licenseExpirationDate, extRes.data.license.expirationDate);
    assert.ok(ctx.data.trialDaysRemaining >= 23 && ctx.data.trialDaysRemaining <= 25);
  });

  it('4. Owner expires trial immediately -> backend enforces BLOCK_ALL, READ_ONLY, and GRACE_PERIOD policies', async () => {
    // 4a. BLOCK_ALL policy -> blocks read and write APIs
    const endBlockRes = await apiJson(`/api/owner/organizations/${clientAId}/trial/end`, {
      method: 'POST',
      token: ownerToken,
      body: { accessPolicy: 'BLOCK_ALL', notes: 'Trial ended under BLOCK_ALL' },
    });
    assert.equal(endBlockRes.status, 200);

    const ctxBlock = await apiJson<{ accessBlocked: boolean; accessMode: string; licenseStatus: string }>(
      `/api/public/tenant-context?slug=${clientASlug}`
    );
    assert.equal(ctxBlock.data.accessBlocked, true);
    assert.equal(ctxBlock.data.accessMode, 'BLOCKED');
    assert.equal(ctxBlock.data.licenseStatus, 'EXPIRED');

    const blockedQuery = await apiJson(`/api/tenant/${clientAId}/db/query`, {
      method: 'POST',
      token: clientAAdminToken,
      body: { collectionPath: 'exams' },
    });
    assert.equal(blockedQuery.status, 403);

    // 4b. READ_ONLY policy -> allows queries (200), blocks writes (403)
    const policyRoRes = await apiJson(`/api/owner/organizations/${clientAId}/trial/policy`, {
      method: 'POST',
      token: ownerToken,
      body: { accessPolicy: 'READ_ONLY' },
    });
    assert.equal(policyRoRes.status, 200);

    const ctxRo = await apiJson<{ accessBlocked: boolean; readOnly: boolean; accessMode: string }>(
      `/api/public/tenant-context?slug=${clientASlug}`
    );
    assert.equal(ctxRo.data.accessBlocked, false);
    assert.equal(ctxRo.data.readOnly, true);
    assert.equal(ctxRo.data.accessMode, 'READ_ONLY');

    const allowedRead = await apiJson(`/api/tenant/${clientAId}/db/query`, {
      method: 'POST',
      token: clientAAdminToken,
      body: { collectionPath: 'exams' },
    });
    assert.equal(allowedRead.status, 200);

    const blockedWrite = await apiJson(`/api/tenant/${clientAId}/db/doc/set`, {
      method: 'POST',
      token: clientAAdminToken,
      body: { collectionPath: 'settings', docId: 'institute', data: { instituteName: 'Should Fail' } },
    });
    assert.equal(blockedWrite.status, 403);

    // 4c. GRACE_PERIOD policy -> sets GRACE_PERIOD state and permits writes
    const policyGraceRes = await apiJson(`/api/owner/organizations/${clientAId}/trial/policy`, {
      method: 'POST',
      token: ownerToken,
      body: { accessPolicy: 'GRACE_PERIOD', graceDays: 5 },
    });
    assert.equal(policyGraceRes.status, 200);

    const ctxGrace = await apiJson<{ accessBlocked: boolean; inGracePeriod: boolean; graceDaysRemaining: number; accessMode: string }>(
      `/api/public/tenant-context?slug=${clientASlug}`
    );
    assert.equal(ctxGrace.data.accessBlocked, false);
    assert.equal(ctxGrace.data.inGracePeriod, true);
    assert.equal(ctxGrace.data.accessMode, 'GRACE_PERIOD');
    assert.ok(ctxGrace.data.graceDaysRemaining >= 4);

    const allowedWriteInGrace = await apiJson(`/api/tenant/${clientAId}/db/doc/set`, {
      method: 'POST',
      token: clientAAdminToken,
      body: { collectionPath: 'settings', docId: 'institute', data: { instituteName: 'Apex Quantum Updated' }, merge: true },
    });
    assert.equal(allowedWriteInGrace.status, 200);

    // Convert trial back to active paid MONTHLY plan for downstream tests
    const convRes = await apiJson(`/api/owner/organizations/${clientAId}/trial/convert`, {
      method: 'POST',
      token: ownerToken,
      body: { planCode: 'STARTER', billingCycle: 'MONTHLY', markPaid: true, utrOrReference: 'CONV-APEX-101' },
    });
    assert.equal(convRes.status, 200);
  });

  it('5. Owner upgrades subscription -> Client Portal plan, limits & subscription history reflect immediately', async () => {
    const upRes = await apiJson<{
      organization: { planCode: string; studentCapacity: number };
      subscription: { planCode: string; status: string };
    }>(`/api/owner/subscriptions/${clientAId}/upgrade`, {
      method: 'POST',
      token: ownerToken,
      body: { planCode: 'ENTERPRISE', billingCycle: 'YEARLY', reason: 'Client upgraded to annual Enterprise' },
    });
    assert.equal(upRes.status, 200);
    assert.equal(upRes.data.organization.planCode, 'ENTERPRISE');
    assert.equal(upRes.data.subscription.status, 'ACTIVE');

    const portalBilling = await apiJson<{
      tenantContext: { planCode: string; billingCycle: string; isTrial: boolean; accessMode: string };
      subscriptionHistory: Array<{ action: string; toPlanCode?: string }>;
    }>(`/api/public/portal-billing?slug=${clientASlug}`);
    assert.equal(portalBilling.status, 200);
    assert.equal(portalBilling.data.tenantContext.planCode, 'ENTERPRISE');
    assert.equal(portalBilling.data.tenantContext.billingCycle, 'YEARLY');
    assert.equal(portalBilling.data.tenantContext.isTrial, false);
    assert.equal(portalBilling.data.tenantContext.accessMode, 'FULL');
    assert.ok(portalBilling.data.subscriptionHistory.some((h) => h.action === 'UPGRADED' && h.toPlanCode === 'ENTERPRISE'));
  });

  it('6. Owner cancels subscription -> Client Portal blocked cleanly and denied on tenant endpoints', async () => {
    const cancelRes = await apiJson(`/api/owner/subscriptions/${clientAId}/cancel`, {
      method: 'POST',
      token: ownerToken,
      body: { reason: 'Client requested cancellation' },
    });
    assert.equal(cancelRes.status, 200);

    const ctx = await apiJson<{ accessBlocked: boolean; subscriptionStatus: string; accessMode: string }>(
      `/api/public/tenant-context?slug=${clientASlug}`
    );
    assert.equal(ctx.status, 200);
    assert.equal(ctx.data.accessBlocked, true);
    assert.equal(ctx.data.subscriptionStatus, 'CANCELLED');
    assert.equal(ctx.data.accessMode, 'BLOCKED');

    const dbTry = await apiJson(`/api/tenant/${clientAId}/db/query`, {
      method: 'POST',
      token: clientAAdminToken,
      body: { collectionPath: 'exams' },
    });
    assert.equal(dbTry.status, 403);

    // Reactivate subscription
    const reactRes = await apiJson(`/api/owner/subscriptions/${clientAId}/reactivate`, {
      method: 'POST',
      token: ownerToken,
      body: { reason: 'Re-enabled after renewal confirmation' },
    });
    assert.equal(reactRes.status, 200);
  });

  it('7. Owner suspends and reactivates client -> access blocked while suspended and restored upon reactivation', async () => {
    const suspRes = await apiJson(`/api/owner/organizations/${clientAId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { status: 'SUSPENDED', suspendReason: 'Compliance verification hold' },
    });
    assert.equal(suspRes.status, 200);

    const ctxSusp = await apiJson<{ accessBlocked: boolean; status: string }>(`/api/public/tenant-context?slug=${clientASlug}`);
    assert.equal(ctxSusp.data.accessBlocked, true);
    assert.equal(ctxSusp.data.status, 'SUSPENDED');

    const blockedStuLogin = await apiJson(`/api/tenant/${clientAId}/auth/student/login`, {
      method: 'POST',
      body: { email: 'aarav@apexquantum.in', password: 'StudentPass#123' },
    });
    assert.equal(blockedStuLogin.status, 403);

    const actRes = await apiJson(`/api/owner/organizations/${clientAId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { status: 'ACTIVE' },
    });
    assert.equal(actRes.status, 200);

    const ctxActive = await apiJson<{ accessBlocked: boolean; status: string }>(`/api/public/tenant-context?slug=${clientASlug}`);
    assert.equal(ctxActive.data.accessBlocked, false);
    assert.equal(ctxActive.data.status, 'ACTIVE');
  });

  it('8. Owner edits client, resets Client Admin & Student passwords, archives & restores client safely', async () => {
    // Edit profile
    const editRes = await apiJson<{ organization: { instituteName: string; city: string } }>(
      `/api/owner/organizations/${clientAId}`,
      {
        method: 'PATCH',
        token: ownerToken,
        body: { instituteName: 'Apex Quantum Institute Pvt Ltd', city: 'Pune' },
      }
    );
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.organization.instituteName, 'Apex Quantum Institute Pvt Ltd');

    // Reset Admin passcode
    const resetAdminRes = await apiJson(`/api/owner/organizations/${clientAId}/reset-password`, {
      method: 'POST',
      token: ownerToken,
      body: { target: 'ADMIN', newPassword: 'NewAdminPass#999' },
    });
    assert.equal(resetAdminRes.status, 200);

    const oldAdminFail = await apiJson(`/api/tenant/${clientAId}/auth/admin/login`, {
      method: 'POST',
      body: { email: 'admin@apexquantum.in', passcode: 'InitialPass#123' },
    });
    assert.equal(oldAdminFail.status, 401);

    const newAdminOk = await apiJson<{ token: string }>(`/api/tenant/${clientAId}/auth/admin/login`, {
      method: 'POST',
      body: { email: 'admin@apexquantum.in', passcode: 'NewAdminPass#999' },
    });
    assert.equal(newAdminOk.status, 200);
    clientAAdminToken = newAdminOk.data.token;

    // Reset Student password
    const resetStuRes = await apiJson(`/api/owner/organizations/${clientAId}/reset-password`, {
      method: 'POST',
      token: ownerToken,
      body: { target: 'STUDENT', studentIdentifier: 'aarav@apexquantum.in', newPassword: 'NewStuPass#777' },
    });
    assert.equal(resetStuRes.status, 200);

    const oldStuFail = await apiJson(`/api/tenant/${clientAId}/auth/student/login`, {
      method: 'POST',
      body: { email: 'aarav@apexquantum.in', password: 'StudentPass#123' },
    });
    assert.equal(oldStuFail.status, 401);

    const newStuOk = await apiJson<{ token: string }>(`/api/tenant/${clientAId}/auth/student/login`, {
      method: 'POST',
      body: { email: 'aarav@apexquantum.in', password: 'NewStuPass#777' },
    });
    assert.equal(newStuOk.status, 200);
    clientAStudentToken = newStuOk.data.token;

    // Archive & Restore client
    const archRes = await apiJson<{ organization: { status: string } }>(`/api/owner/organizations/${clientAId}/archive`, {
      method: 'POST',
      token: ownerToken,
      body: { reason: 'End of academic session archive' },
    });
    assert.equal(archRes.status, 200);
    assert.equal(archRes.data.organization.status, 'ARCHIVED');

    const ctxArch = await apiJson<{ accessBlocked: boolean; status: string }>(`/api/public/tenant-context?slug=${clientASlug}`);
    assert.equal(ctxArch.data.accessBlocked, true);
    assert.equal(ctxArch.data.status, 'ARCHIVED');

    const restRes = await apiJson<{ organization: { status: string } }>(`/api/owner/organizations/${clientAId}/restore`, {
      method: 'POST',
      token: ownerToken,
      body: {},
    });
    assert.equal(restRes.status, 200);
    assert.equal(restRes.data.organization.status, 'ACTIVE');
  });

  it('9. Concurrent payment verification race -> serialized transactions prevent duplicate UTR & invoice over-credit', async () => {
    const invRes = await apiJson<{ invoice: { id: string; totalAmount: number } }>('/api/owner/billing/invoices', {
      method: 'POST',
      token: ownerToken,
      body: { organizationId: clientBId, subtotal: 1000, gstPercent: 18, description: 'Concurrent Race Test Invoice' },
    });
    assert.equal(invRes.status, 200);
    const inv = invRes.data.invoice;

    // Fire 2 concurrent requests with identical UTR
    const [r1, r2] = await Promise.all([
      apiJson('/api/owner/billing/payments/manual', {
        method: 'POST',
        token: ownerToken,
        body: {
          invoiceId: inv.id,
          organizationId: clientBId,
          amount: inv.totalAmount,
          paymentMode: 'UPI',
          utrOrReference: 'RACE-DUP-UTR-888',
          status: 'VERIFIED',
        },
      }),
      apiJson('/api/owner/billing/payments/manual', {
        method: 'POST',
        token: ownerToken,
        body: {
          invoiceId: inv.id,
          organizationId: clientBId,
          amount: inv.totalAmount,
          paymentMode: 'UPI',
          utrOrReference: 'RACE-DUP-UTR-888',
          status: 'VERIFIED',
        },
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);

    const summaryB = await apiJson<{
      invoices: Array<{ id: string; paidAmount: number; totalAmount: number; status: string }>;
    }>(`/api/owner/organizations/${clientBId}/summary`, { token: ownerToken });
    const invAfter = summaryB.data.invoices.find((i) => i.id === inv.id);
    assert.ok(invAfter);
    assert.equal(invAfter.paidAmount, inv.totalAmount);
    assert.equal(invAfter.status, 'PAID');
  });

  it('10. Multi-tenant isolation & authorization -> cross-tenant & unauthenticated/student privilege escalation denied', async () => {
    // Unauthenticated call to owner endpoint -> 401
    const unauthOwner = await apiJson('/api/owner/bootstrap');
    assert.equal(unauthOwner.status, 401);

    // Student token cannot access owner endpoint -> 401
    const stuOwnerTry = await apiJson('/api/owner/bootstrap', { token: clientAStudentToken });
    assert.equal(stuOwnerTry.status, 401);

    // Client Admin token cannot access owner endpoint or root admin endpoint -> 401
    const clientAdminOwnerTry = await apiJson('/api/owner/bootstrap', { token: clientAAdminToken });
    assert.equal(clientAdminOwnerTry.status, 401);
    const clientAdminRootTry = await apiJson('/api/auth/admin/verify', { token: clientAAdminToken });
    assert.equal(clientAdminRootTry.status, 401);

    // Client B Admin token cannot read or write Client A isolated tenant store -> 403 / denied
    const crossWrite = await apiJson(`/api/tenant/${clientAId}/db/doc/set`, {
      method: 'POST',
      token: clientBAdminToken,
      body: { collectionPath: 'settings', docId: 'institute', data: { instituteName: 'Hijacked' } },
    });
    assert.equal(crossWrite.status, 403);

    const crossRead = await apiJson<{ docs: unknown[] }>(`/api/tenant/${clientAId}/db/query`, {
      method: 'POST',
      token: clientBAdminToken,
      body: { collectionPath: 'students' },
    });
    assert.equal(crossRead.status, 200);
    // Because cross-org token resolves to PUBLIC caller role in Client A, private students collection returns 0 docs
    assert.equal(crossRead.data.docs.length, 0);

    // Cross-organization payment receipt isolation
    const sumA = await apiJson<{ payments: Array<{ id: string }> }>(
      `/api/owner/organizations/${clientAId}/summary`,
      { token: ownerToken }
    );
    if (sumA.data.payments[0]) {
      const crossReceipt = await apiJson(
        `/api/public/portal-billing/receipt/${sumA.data.payments[0].id}?org=${clientBId}`
      );
      assert.equal(crossReceipt.status, 404);
    }

    // Student cannot write exams collection -> 403
    const stuWriteExam = await apiJson(`/api/tenant/${clientAId}/db/doc/set`, {
      method: 'POST',
      token: clientAStudentToken,
      body: { collectionPath: 'exams', docId: 'hack_exam', data: { title: 'Unauthorized Exam', studentUid: clientAStudentUid } },
    });
    assert.equal(stuWriteExam.status, 403);
  });

  it('11. Failed transaction / invalid payload validation -> rejects negative/overpay/invalid data without corrupting state', async () => {
    const invRes = await apiJson<{ invoice: { id: string; totalAmount: number } }>('/api/owner/billing/invoices', {
      method: 'POST',
      token: ownerToken,
      body: { organizationId: clientBId, subtotal: 500, gstPercent: 18, description: 'Validation Guard Invoice' },
    });
    assert.equal(invRes.status, 200);
    const inv = invRes.data.invoice;

    const negPay = await apiJson('/api/owner/billing/payments/manual', {
      method: 'POST',
      token: ownerToken,
      body: {
        invoiceId: inv.id,
        organizationId: clientBId,
        amount: -100,
        paymentMode: 'CASH',
        utrOrReference: 'NEG-TEST-001',
      },
    });
    assert.equal(negPay.status, 400);

    const overPay = await apiJson('/api/owner/billing/payments/manual', {
      method: 'POST',
      token: ownerToken,
      body: {
        invoiceId: inv.id,
        organizationId: clientBId,
        amount: inv.totalAmount + 500,
        paymentMode: 'UPI',
        utrOrReference: 'OVERPAY-TEST-001',
      },
    });
    assert.equal(overPay.status, 400);

    const shortUtr = await apiJson('/api/owner/billing/payments/manual', {
      method: 'POST',
      token: ownerToken,
      body: {
        invoiceId: inv.id,
        organizationId: clientBId,
        amount: 100,
        paymentMode: 'UPI',
        utrOrReference: '12',
      },
    });
    assert.equal(shortUtr.status, 400);

    // Ensure invoice balance stayed untouched
    const summaryB = await apiJson<{
      invoices: Array<{ id: string; paidAmount?: number; status: string }>;
    }>(`/api/owner/organizations/${clientBId}/summary`, { token: ownerToken });
    const untouched = summaryB.data.invoices.find((i) => i.id === inv.id);
    assert.ok(untouched);
    assert.equal(untouched.status, 'PENDING');
    assert.equal(untouched.paidAmount || 0, 0);
  });

  it('12. Client Portal support inquiry -> creates notification & ticket -> Owner resolves & Client sees reply', async () => {
    const createTkt = await apiJson<{ ticket: { id: string; status: string; subject: string } }>(
      '/api/public/support-tickets',
      {
        method: 'POST',
        body: {
          organizationId: clientAId,
          submittedByEmail: 'admin@apexquantum.in',
          submittedByName: 'Apex Director',
          category: 'BILLING',
          priority: 'HIGH',
          subject: 'Request GST invoice copy for audit',
          message: 'Please attach GST breakdown on the enterprise renewal invoice.',
        },
      }
    );
    assert.equal(createTkt.status, 201);
    assert.equal(createTkt.data.ticket.status, 'OPEN');

    const boot = await apiJson<{
      notifications: Array<{ title: string; category: string }>;
      computedMetrics: { openTicketsCount: number };
    }>('/api/owner/bootstrap', { token: ownerToken });
    assert.equal(boot.status, 200);
    assert.ok(boot.data.computedMetrics.openTicketsCount >= 1);
    assert.ok(boot.data.notifications.some((n) => n.category === 'SUPPORT' && n.title.includes('Apex Quantum')));

    const patchTkt = await apiJson<{ supportTicket: { status: string; ownerReply: string } }>(
      `/api/owner/support-tickets/${createTkt.data.ticket.id}`,
      {
        method: 'PATCH',
        token: ownerToken,
        body: {
          status: 'RESOLVED',
          ownerReply: 'GST breakdown is available in your Plan & Billing PDF receipt.',
        },
      }
    );
    assert.equal(patchTkt.status, 200);
    assert.equal(patchTkt.data.supportTicket.status, 'RESOLVED');

    const clientBilling = await apiJson<{
      supportTickets: Array<{ id: string; status: string; ownerReply?: string }>;
    }>(`/api/public/portal-billing?slug=${clientASlug}`);
    assert.equal(clientBilling.status, 200);
    const resolvedOnClient = clientBilling.data.supportTickets.find((t) => t.id === createTkt.data.ticket.id);
    assert.ok(resolvedOnClient);
    assert.equal(resolvedOnClient.status, 'RESOLVED');
    assert.equal(resolvedOnClient.ownerReply, 'GST breakdown is available in your Plan & Billing PDF receipt.');
  });

  it('13. Trial portal provisioning auto-provisions allocation slots, logs trialHistory, and exposes live plans on /pay', async () => {
    // Provision 2 more trial clients without specifying portalAllocationId so the default pool (ALLOC-002, ALLOC-003) overflows into auto-provisioned slots
    const trial1 = await apiJson<{ organization: { id: string; portalPath: string; clientAccessPolicy: string }; license: { billingCycle: string }; allocation: { code: string } }>(
      '/api/owner/organizations',
      {
        method: 'POST',
        token: ownerToken,
        body: {
          instituteName: 'Horizon Trial Academy',
          email: 'trial1@horizon.in',
          planCode: 'STARTER',
          billingCycle: 'TRIAL',
          deploymentType: 'SHARED_MULTI_TENANT',
          trialDays: 14,
          accessPolicy: 'READ_ONLY',
          graceDays: 3,
        },
      }
    );
    assert.equal(trial1.status, 201);
    assert.equal(trial1.data.license.billingCycle, 'TRIAL');
    assert.equal(trial1.data.organization.clientAccessPolicy, 'READ_ONLY');

    const trial2 = await apiJson<{ organization: { id: string; portalPath: string }; allocation: { code: string } }>(
      '/api/owner/organizations',
      {
        method: 'POST',
        token: ownerToken,
        body: {
          instituteName: 'Zenith Auto Slot Trial',
          email: 'trial2@zenith.in',
          planCode: 'PRO',
          billingCycle: 'TRIAL',
          deploymentType: 'SHARED_MULTI_TENANT',
          trialDays: 10,
        },
      }
    );
    assert.equal(trial2.status, 201);
    assert.ok(trial2.data.allocation.code.startsWith('ALLOC-'));

    const boot = await apiJson<{
      trialHistory: Array<{ organizationId: string; action: string }>;
      computedMetrics: { trialClients: number };
    }>('/api/owner/bootstrap', { token: ownerToken });
    assert.equal(boot.status, 200);
    assert.ok(boot.data.computedMetrics.trialClients >= 2);
    assert.ok(boot.data.trialHistory.some((t) => t.organizationId === trial1.data.organization.id && t.action === 'ACTIVATED'));
    assert.ok(boot.data.trialHistory.some((t) => t.organizationId === trial2.data.organization.id && t.action === 'ACTIVATED'));

    // Public /pay info for trial client includes active licensePlans, gst percent, and portalPath
    const payInfo = await apiJson<{
      isTrial: boolean;
      portalPath: string;
      defaultGstPercent: number;
      licensePlans: Array<{ code: string; monthlyPrice: number; yearlyPrice: number }>;
    }>(`/api/public/manual-payment-info?org=${trial2.data.organization.id}`);
    assert.equal(payInfo.status, 200);
    assert.equal(payInfo.data.isTrial, true);
    assert.equal(payInfo.data.portalPath, trial2.data.organization.portalPath);
    assert.equal(payInfo.data.defaultGstPercent, 18);
    assert.ok(payInfo.data.licensePlans.length >= 3);
    assert.ok(payInfo.data.licensePlans.some((p) => p.code === 'PRO' && p.monthlyPrice > 0));
  });

  it('14. Trial client self-service upgrade invoice + UTR submission -> Owner verification upgrades portal to Paid plan', async () => {
    const trialCreate = await apiJson<{ organization: { id: string; portalSlug: string } }>('/api/owner/organizations', {
      method: 'POST',
      token: ownerToken,
      body: {
        instituteName: 'Vanguard Trial Upgrade Institute',
        email: 'upgrade@vanguard.in',
        planCode: 'STARTER',
        billingCycle: 'TRIAL',
        deploymentType: 'SHARED_MULTI_TENANT',
        trialDays: 7,
      },
    });
    assert.equal(trialCreate.status, 201);
    const orgId = trialCreate.data.organization.id;
    const slug = trialCreate.data.organization.portalSlug;

    // Generate server-priced upgrade invoice for ENTERPRISE YEARLY (ignore tampered fields)
    const inv1 = await apiJson<{
      invoice: { id: string; totalAmount: number; subtotal: number; planCode: string; billingCycle: string };
      plan: { yearlyPrice: number };
      reused: boolean;
    }>('/api/public/upgrade-invoice', {
      method: 'POST',
      body: {
        organizationId: orgId,
        planCode: 'ENTERPRISE',
        billingCycle: 'YEARLY',
        totalAmount: 1, // Attempted price tampering must be ignored
      },
    });
    assert.equal(inv1.status, 201);
    assert.equal(inv1.data.reused, false);
    assert.equal(inv1.data.invoice.planCode, 'ENTERPRISE');
    assert.equal(inv1.data.invoice.billingCycle, 'YEARLY');
    assert.equal(inv1.data.invoice.subtotal, inv1.data.plan.yearlyPrice);
    assert.ok(inv1.data.invoice.totalAmount > inv1.data.plan.yearlyPrice);

    // Second call reuses open pending invoice instead of duplicating
    const inv2 = await apiJson<{ invoice: { id: string }; reused: boolean }>('/api/public/upgrade-invoice', {
      method: 'POST',
      body: { organizationId: orgId, planCode: 'ENTERPRISE', billingCycle: 'YEARLY' },
    });
    assert.equal(inv2.status, 200);
    assert.equal(inv2.data.reused, true);
    assert.equal(inv2.data.invoice.id, inv1.data.invoice.id);

    // Client submits UTR proof -> remains PENDING until Owner verifies
    const subPay = await apiJson<{ payment: { id: string; status: string; amount: number } }>(
      '/api/public/manual-payments/submit',
      {
        method: 'POST',
        body: {
          organizationId: orgId,
          invoiceId: inv1.data.invoice.id,
          paymentMode: 'UPI',
          utrOrReference: 'UPI-UPGRADE-778899',
          payerName: 'Vanguard Director',
        },
      }
    );
    assert.equal(subPay.status, 200);
    assert.equal(subPay.data.payment.status, 'PENDING');
    assert.equal(subPay.data.payment.amount, inv1.data.invoice.totalAmount);

    // Owner verifies payment -> automatically converts Trial portal to Paid ENTERPRISE YEARLY
    const verifyRes = await apiJson<{
      payment: { status: string };
      subscription: { planCode: string; billingCycle: string; status: string };
    }>(`/api/owner/billing/payments/${subPay.data.payment.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { status: 'VERIFIED' },
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.data.payment.status, 'VERIFIED');
    assert.equal(verifyRes.data.subscription.planCode, 'ENTERPRISE');
    assert.equal(verifyRes.data.subscription.billingCycle, 'YEARLY');
    assert.equal(verifyRes.data.subscription.status, 'ACTIVE');

    const ctxAfter = await apiJson<{
      isTrial: boolean;
      planCode: string;
      billingCycle: string;
      accessMode: string;
    }>(`/api/public/tenant-context?slug=${slug}`);
    assert.equal(ctxAfter.status, 200);
    assert.equal(ctxAfter.data.isTrial, false);
    assert.equal(ctxAfter.data.planCode, 'ENTERPRISE');
    assert.equal(ctxAfter.data.billingCycle, 'YEARLY');
    assert.equal(ctxAfter.data.accessMode, 'FULL');
  });

  it('15. Centralized organizationConfigs & monotonic configVersion sync across Owner and Client endpoints', async () => {
    const beforeOwner = await apiJson<{
      organizationId: string;
      tenantId: string;
      configVersion: number;
      configs: Array<{
        organizationId: string;
        tenantId: string;
        configurationType: string;
        configurationData: Record<string, unknown>;
        updatedAt: string;
        updatedBy: string;
        version: number;
      }>;
    }>(`/api/owner/organizations/${clientAId}/sync-configs`, { token: ownerToken });
    assert.equal(beforeOwner.status, 200);
    assert.equal(beforeOwner.data.organizationId, clientAId);
    assert.ok(beforeOwner.data.configVersion >= 1);
    assert.ok(beforeOwner.data.configs.some((c) => c.configurationType === 'ORG_PROFILE'));
    assert.ok(beforeOwner.data.configs.some((c) => c.configurationType === 'SUBSCRIPTION'));
    assert.ok(beforeOwner.data.configs.some((c) => c.configurationType === 'PAYMENT_GATEWAY'));

    const v0 = beforeOwner.data.configVersion;

    // Owner updates manual payment gateway -> propagates to ALL orgs & increments configVersion
    const gwUpdate = await apiJson('/api/owner/billing/manual-gateway', {
      method: 'PATCH',
      token: ownerToken,
      body: {
        enabled: true,
        upiId: 'salartech.sync@okaxis',
        upiDisplayName: 'SALAR Sync Gateway',
        instructions: 'Pay via UPI QR and submit UTR.',
      },
    });
    assert.equal(gwUpdate.status, 200);

    const pubConfig = await apiJson<{
      organizationId: string;
      tenantId: string;
      configVersion: number;
      configs: Array<{
        configurationType: string;
        configurationData: Record<string, unknown>;
        version: number;
      }>;
    }>(`/api/public/organization-config?slug=${clientASlug}`);
    assert.equal(pubConfig.status, 200);
    assert.equal(pubConfig.data.organizationId, clientAId);
    assert.ok(pubConfig.data.configVersion > v0);

    const gwRec = pubConfig.data.configs.find((c) => c.configurationType === 'PAYMENT_GATEWAY');
    assert.ok(gwRec);
    const manualGw = gwRec.configurationData.manualGateway as { upiId?: string; upiDisplayName?: string } | undefined;
    assert.equal(manualGw?.upiId, 'salartech.sync@okaxis');
    assert.equal(manualGw?.upiDisplayName, 'SALAR Sync Gateway');

    // Public organization-config never leaks owner-internal sections like SECURITY_INFRA or SUPPORT_TICKETS
    assert.equal(
      pubConfig.data.configs.some((c) => c.configurationType === 'SECURITY_INFRA'),
      false
    );
  });

  it('16. Optimistic locking rejects stale expectedVersion (409) and accepts current configVersion', async () => {
    const syncRes = await apiJson<{ configVersion: number }>(
      `/api/owner/organizations/${clientAId}/sync-configs`,
      { token: ownerToken }
    );
    assert.equal(syncRes.status, 200);
    const currentVersion = syncRes.data.configVersion;

    const staleRes = await apiJson(`/api/owner/organizations/${clientAId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: {
        city: 'Stale City',
        expectedVersion: Math.max(0, currentVersion - 1),
      },
    });
    assert.equal(staleRes.status, 409);

    const freshRes = await apiJson<{ organization: { city: string; configVersion: number } }>(
      `/api/owner/organizations/${clientAId}`,
      {
        method: 'PATCH',
        token: ownerToken,
        body: {
          city: 'Bengaluru',
          expectedVersion: currentVersion,
        },
      }
    );
    assert.equal(freshRes.status, 200);
    assert.equal(freshRes.data.organization.city, 'Bengaluru');
    assert.ok(freshRes.data.organization.configVersion > currentVersion);
  });

  it('17. Invoice creation initializes paidAmount=0 and balanceDue=totalAmount, synced to public billing', async () => {
    const invRes = await apiJson<{
      invoice: {
        id: string;
        totalAmount: number;
        paidAmount: number;
        balanceDue: number;
        planCode?: string;
        billingCycle?: string;
      };
    }>('/api/owner/billing/invoices', {
      method: 'POST',
      token: ownerToken,
      body: {
        organizationId: clientAId,
        subtotal: 2000,
        gstPercent: 18,
        description: 'Sync Audit Storage Add-on',
      },
    });
    assert.equal(invRes.status, 200);
    assert.equal(invRes.data.invoice.totalAmount, 2360);
    assert.equal(invRes.data.invoice.paidAmount, 0);
    assert.equal(invRes.data.invoice.balanceDue, 2360);
    assert.ok(invRes.data.invoice.planCode);
    assert.ok(invRes.data.invoice.billingCycle);

    const payInfo = await apiJson<{
      manualGateway: { upiId: string };
      pendingInvoices: Array<{ id: string; balanceDue: number; paidAmount: number }>;
    }>(`/api/public/manual-payment-info?org=${clientAId}`);
    assert.equal(payInfo.status, 200);
    assert.equal(payInfo.data.manualGateway.upiId, 'salartech.sync@okaxis');
    const createdOnPublic = payInfo.data.pendingInvoices.find((i) => i.id === invRes.data.invoice.id);
    assert.ok(createdOnPublic);
    assert.equal(createdOnPublic.balanceDue, 2360);
    assert.equal(createdOnPublic.paidAmount, 0);
  });

  it('18. Allocation reassign fails atomically on invalid input with zero partial mutations', async () => {
    const bootBefore = await apiJson<{
      portalAllocations: Array<{ id: string; currentOrganizationId?: string; reassignmentCount: number; status: string }>;
    }>('/api/owner/bootstrap', { token: ownerToken });
    assert.equal(bootBefore.status, 200);

    const targetAlloc = bootBefore.data.portalAllocations.find((a) => a.currentOrganizationId === clientBId);
    assert.ok(targetAlloc);
    const initialReassignCount = targetAlloc.reassignmentCount;

    // Missing newEmail for NEW_CLIENT mode -> must fail 400 BEFORE mutating old client/allocation
    const badNewClient = await apiJson(`/api/owner/allocations/${targetAlloc.id}/reassign`, {
      method: 'POST',
      token: ownerToken,
      body: {
        authorizedRelease: true,
        forceWaiveDues: true,
        targetMode: 'NEW_CLIENT',
        newInstituteName: 'Incomplete Institute',
        newEmail: '',
      },
    });
    assert.equal(badNewClient.status, 400);

    // Non-existent targetOrganizationId for EXISTING_CLIENT mode -> must fail 404 atomically
    const badExistingClient = await apiJson(`/api/owner/allocations/${targetAlloc.id}/reassign`, {
      method: 'POST',
      token: ownerToken,
      body: {
        authorizedRelease: true,
        forceWaiveDues: true,
        targetMode: 'EXISTING_CLIENT',
        targetOrganizationId: 'NON-EXISTENT-ORG-999',
      },
    });
    assert.equal(badExistingClient.status, 404);

    // Verify zero partial mutations occurred
    const bootAfter = await apiJson<{
      portalAllocations: Array<{ id: string; currentOrganizationId?: string; reassignmentCount: number; status: string }>;
    }>('/api/owner/bootstrap', { token: ownerToken });
    const afterAlloc = bootAfter.data.portalAllocations.find((a) => a.id === targetAlloc.id);
    assert.ok(afterAlloc);
    assert.equal(afterAlloc.currentOrganizationId, clientBId);
    assert.equal(afterAlloc.reassignmentCount, initialReassignCount);

    const ctxB = await apiJson<{ status: string; accessBlocked: boolean }>(`/api/public/tenant-context?org=${clientBId}`);
    assert.equal(ctxB.status, 200);
    assert.equal(ctxB.data.status, 'ACTIVE');
    assert.equal(ctxB.data.accessBlocked, false);
  });

  it('19. Bidirectional Client-to-Owner settings sync persists institute updates back to Owner Dashboard', async () => {
    const syncBefore = await apiJson<{ configVersion: number }>(
      `/api/owner/organizations/${clientAId}/sync-configs`,
      { token: ownerToken }
    );
    const vBefore = syncBefore.data.configVersion;

    const clientSync = await apiJson<{ ok: boolean; organization: { instituteName: string; website: string }; configVersion: number }>(
      '/api/client/sync-settings',
      {
        method: 'POST',
        token: clientAAdminToken,
        body: {
          organizationId: clientAId,
          instituteName: 'Apex Quantum Flagship Academy',
          website: 'https://apexquantum.edu.in',
          phone: '9988776655',
        },
      }
    );
    assert.equal(clientSync.status, 200);
    assert.equal(clientSync.data.ok, true);
    assert.equal(clientSync.data.organization.instituteName, 'Apex Quantum Flagship Academy');
    assert.ok(clientSync.data.configVersion > vBefore);

    // Also verify tenant db doc/set on settings/institute triggers sync
    const docSetRes = await apiJson<{ ok: boolean }>(`/api/tenant/${clientAId}/db/doc/set`, {
      method: 'POST',
      token: clientAAdminToken,
      body: {
        collectionPath: 'settings',
        docId: 'institute',
        data: {
          instituteName: 'Apex Quantum Synced via Doc',
          address: 'Sector 18, Gurugram',
        },
        merge: true,
      },
    });
    assert.equal(docSetRes.status, 200);
    assert.equal(docSetRes.data.ok, true);

    const ownerSummary = await apiJson<{
      organization: { instituteName: string; address: string; website: string; configVersion: number };
    }>(`/api/owner/organizations/${clientAId}/summary`, { token: ownerToken });
    assert.equal(ownerSummary.status, 200);
    assert.equal(ownerSummary.data.organization.instituteName, 'Apex Quantum Synced via Doc');
    assert.equal(ownerSummary.data.organization.address, 'Sector 18, Gurugram');
    assert.equal(ownerSummary.data.organization.website, 'https://apexquantum.edu.in');
    assert.ok(ownerSummary.data.organization.configVersion > clientSync.data.configVersion);
  });

  it('20. Owner Edit & Delete Payment updates client portal immediately and hides deleted payment from client', async () => {
    const invRes = await apiJson<{ invoice: { id: string; invoiceNumber: string; totalAmount: number } }>(
      '/api/owner/billing/invoices',
      {
        method: 'POST',
        token: ownerToken,
        body: {
          organizationId: clientAId,
          subtotal: 1000,
          gstPercent: 18,
          description: 'Accidental Payment Test Invoice',
        },
      }
    );
    assert.equal(invRes.status, 200);
    const inv = invRes.data.invoice;
    assert.equal(inv.totalAmount, 1180);

    // 1. Owner records a manual payment
    const recRes = await apiJson<{
      payment: { id: string; utrOrReference: string; amount: number; status: string };
      invoice: { id: string; status: string; paidAmount: number; balanceDue: number };
    }>('/api/owner/billing/payments/manual', {
      method: 'POST',
      token: ownerToken,
      body: {
        invoiceId: inv.id,
        organizationId: clientAId,
        amount: 1180,
        paymentMode: 'UPI',
        utrOrReference: 'ACCIDENTAL-UTR-1180',
        payerName: 'Wrong Entry Payer',
        status: 'VERIFIED',
        extendSubscription: false,
      },
    });
    assert.equal(recRes.status, 200);
    const payId = recRes.data.payment.id;
    assert.equal(recRes.data.invoice.status, 'PAID');
    assert.equal(recRes.data.invoice.balanceDue, 0);

    // Client initially sees the payment & receipt
    const clientBefore = await apiJson<{ payments: Array<{ id: string; amount: number; utrOrReference?: string }> }>(
      `/api/public/portal-billing?slug=${clientASlug}`
    );
    assert.equal(clientBefore.status, 200);
    assert.ok(clientBefore.data.payments.some((p) => p.id === payId));

    const receiptBefore = await apiJson(`/api/public/portal-billing/receipt/${payId}?slug=${clientASlug}`);
    assert.equal(receiptBefore.status, 200);

    // 2. Owner edits the payment (reduces amount -> PARTIAL invoice, updates UTR & mode)
    const editRes = await apiJson<{
      payment: { id: string; amount: number; utrOrReference: string; paymentMode: string; receiptUrl?: string };
      invoice: { status: string; paidAmount: number; balanceDue: number };
    }>(`/api/owner/billing/payments/${payId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: {
        amount: 500,
        paymentMode: 'NEFT_IMPS_RTGS',
        utrOrReference: 'EDITED-UTR-5000',
        payerName: 'Corrected Payer',
        receiptUrl: '/uploads/edited-proof.png',
        notes: 'Corrected partial amount',
        reason: 'Fixed typo in amount & UTR',
        recalculateValidity: false,
      },
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.payment.amount, 500);
    assert.equal(editRes.data.payment.utrOrReference, 'EDITED-UTR-5000');
    assert.equal(editRes.data.payment.paymentMode, 'NEFT_IMPS_RTGS');
    assert.equal(editRes.data.payment.receiptUrl, '/uploads/edited-proof.png');
    assert.equal(editRes.data.invoice.status, 'PARTIAL');
    assert.equal(editRes.data.invoice.paidAmount, 500);
    assert.equal(editRes.data.invoice.balanceDue, 680);

    const clientAfterEdit = await apiJson<{
      payments: Array<{ id: string; amount: number; utrOrReference?: string }>;
      invoices: Array<{ id: string; status: string; paidAmount?: number; balanceDue?: number }>;
    }>(`/api/public/portal-billing?slug=${clientASlug}`);
    const editedOnClient = clientAfterEdit.data.payments.find((p) => p.id === payId);
    assert.ok(editedOnClient);
    assert.equal(editedOnClient.amount, 500);
    assert.equal(editedOnClient.utrOrReference, 'EDITED-UTR-5000');
    const editedInvOnClient = clientAfterEdit.data.invoices.find((i) => i.id === inv.id);
    assert.equal(editedInvOnClient?.status, 'PARTIAL');
    assert.equal(editedInvOnClient?.balanceDue, 680);

    // 3. Owner deletes the accidental payment -> completely removed from client portal & receipts
    const delRes = await apiJson<{
      deletedPaymentId: string;
      organizationId: string;
      invoice: { id: string; status: string; paidAmount: number; balanceDue: number };
    }>(`/api/owner/billing/payments/${payId}`, {
      method: 'DELETE',
      token: ownerToken,
      body: { reason: 'Accidentally entered payment', recalculateValidity: false },
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.deletedPaymentId, payId);
    assert.equal(delRes.data.invoice.status, 'PENDING');
    assert.equal(delRes.data.invoice.paidAmount, 0);
    assert.equal(delRes.data.invoice.balanceDue, 1180);

    // Verify Owner ledger no longer lists the deleted payment
    const ownerList = await apiJson<{ payments: Array<{ id: string }> }>(
      `/api/owner/billing/payments?organizationId=${clientAId}`,
      { token: ownerToken }
    );
    assert.equal(ownerList.data.payments.some((p) => p.id === payId), false);

    // Verify Client portal billing, manual-payment-info, receipt endpoint, and organization-config hide it completely
    const clientAfterDel = await apiJson<{
      payments: Array<{ id: string }>;
      invoices: Array<{ id: string; status: string; paidAmount?: number; balanceDue?: number }>;
    }>(`/api/public/portal-billing?slug=${clientASlug}`);
    assert.equal(clientAfterDel.status, 200);
    assert.equal(clientAfterDel.data.payments.some((p) => p.id === payId), false);
    const revertedInv = clientAfterDel.data.invoices.find((i) => i.id === inv.id);
    assert.equal(revertedInv?.status, 'PENDING');
    assert.equal(revertedInv?.paidAmount || 0, 0);
    assert.equal(revertedInv?.balanceDue, 1180);

    const payInfoAfterDel = await apiJson<{
      recentPayments?: Array<{ id: string }>;
      pendingInvoices: Array<{ id: string; balanceDue?: number }>;
    }>(`/api/public/manual-payment-info?org=${clientAId}`);
    assert.equal((payInfoAfterDel.data.recentPayments || []).some((p) => p.id === payId), false);
    assert.ok(payInfoAfterDel.data.pendingInvoices.some((i) => i.id === inv.id && i.balanceDue === 1180));

    const receiptAfterDel = await apiJson(`/api/public/portal-billing/receipt/${payId}?slug=${clientASlug}`);
    assert.equal(receiptAfterDel.status, 404);

    const orgConfigAfterDel = await apiJson<{
      configs: Array<{
        configurationType: string;
        configurationData: { payments?: Array<{ id: string }>; pendingBalance?: number };
      }>;
    }>(`/api/owner/organizations/${clientAId}/sync-configs`, { token: ownerToken });
    assert.equal(orgConfigAfterDel.status, 200);
    const billingCfg = orgConfigAfterDel.data.configs.find((c) => c.configurationType === 'BILLING_INVOICES');
    assert.ok(billingCfg);
    assert.equal((billingCfg.configurationData.payments || []).some((p) => p.id === payId), false);

    // Internal Owner audit log preserves PAYMENT_DELETED record
    const bootAfterDel = await apiJson<{
      auditLogs: Array<{ action: string; resourceId: string }>;
    }>('/api/owner/bootstrap', { token: ownerToken });
    assert.ok(
      bootAfterDel.data.auditLogs.some((a) => a.action === 'PAYMENT_DELETED' && a.resourceId === payId)
    );
  });

  it('21. Owner Edit & Delete Invoice updates client portal immediately and removes deleted invoice & linked payments from client', async () => {
    const createRes = await apiJson<{ invoice: { id: string; invoiceNumber: string; totalAmount: number } }>(
      '/api/owner/billing/invoices',
      {
        method: 'POST',
        token: ownerToken,
        body: {
          organizationId: clientAId,
          subtotal: 2000,
          gstPercent: 18,
          dueDate: '2026-12-31',
          description: 'Accidental Invoice Draft',
        },
      }
    );
    assert.equal(createRes.status, 200);
    const inv = createRes.data.invoice;
    assert.equal(inv.totalAmount, 2360);

    // 1. Edit invoice subtotal, due date, description
    const editRes = await apiJson<{
      invoice: { id: string; invoiceNumber: string; subtotal: number; gstAmount: number; totalAmount: number; description: string; dueDate: string; status: string };
    }>(`/api/owner/billing/invoices/${inv.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: {
        subtotal: 3000,
        gstPercent: 18,
        dueDate: '2027-01-15',
        description: 'Corrected Invoice Charge',
        status: 'PENDING',
      },
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.invoice.subtotal, 3000);
    assert.equal(editRes.data.invoice.gstAmount, 540);
    assert.equal(editRes.data.invoice.totalAmount, 3540);
    assert.equal(editRes.data.invoice.description, 'Corrected Invoice Charge');
    assert.equal(editRes.data.invoice.dueDate, '2027-01-15');

    // Client portal reflects the edited invoice
    const clientAfterEdit = await apiJson<{
      invoices: Array<{ id: string; totalAmount: number; description: string }>;
    }>(`/api/public/portal-billing?slug=${clientASlug}`);
    assert.equal(clientAfterEdit.status, 200);
    const editedOnClient = clientAfterEdit.data.invoices.find((i) => i.id === inv.id);
    assert.ok(editedOnClient);
    assert.equal(editedOnClient.totalAmount, 3540);
    assert.equal(editedOnClient.description, 'Corrected Invoice Charge');

    // Record a payment linked to this invoice so we also verify cascade deletion
    const payRes = await apiJson<{ payment: { id: string } }>('/api/owner/billing/payments/manual', {
      method: 'POST',
      token: ownerToken,
      body: {
        invoiceId: inv.id,
        organizationId: clientAId,
        amount: 1000,
        paymentMode: 'UPI',
        utrOrReference: 'INV-CASCADE-1000',
        status: 'PENDING',
        extendSubscription: false,
      },
    });
    assert.equal(payRes.status, 200);
    const linkedPayId = payRes.data.payment.id;

    // 2. Delete the invoice (with default deleteLinkedPayments = true)
    const delRes = await apiJson<{
      deletedInvoiceId: string;
      invoiceNumber: string;
      organizationId: string;
      deletedPaymentsCount: number;
    }>(`/api/owner/billing/invoices/${inv.id}`, {
      method: 'DELETE',
      token: ownerToken,
      body: { deleteLinkedPayments: true, reason: 'Accidentally generated duplicate invoice' },
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.deletedInvoiceId, inv.id);
    assert.equal(delRes.data.deletedPaymentsCount, 1);

    // Owner bootstrap & payments list no longer contain the deleted invoice or linked payment
    const ownerBoot = await apiJson<{
      subscriptionInvoices: Array<{ id: string }>;
      auditLogs: Array<{ action: string; resourceId: string }>;
    }>('/api/owner/bootstrap', { token: ownerToken });
    assert.equal(ownerBoot.data.subscriptionInvoices.some((i) => i.id === inv.id), false);
    assert.ok(
      ownerBoot.data.auditLogs.some((a) => a.action === 'INVOICE_DELETED' && a.resourceId === inv.invoiceNumber)
    );

    // Client portal & manual-payment-info & sync config no longer show the deleted invoice or linked payment
    const clientAfterDel = await apiJson<{
      invoices: Array<{ id: string }>;
      payments: Array<{ id: string }>;
    }>(`/api/public/portal-billing?slug=${clientASlug}`);
    assert.equal(clientAfterDel.data.invoices.some((i) => i.id === inv.id), false);
    assert.equal(clientAfterDel.data.payments.some((p) => p.id === linkedPayId), false);

    const payInfoAfterDel = await apiJson<{
      pendingInvoices: Array<{ id: string }>;
      allInvoices: Array<{ id: string }>;
      recentPayments?: Array<{ id: string }>;
    }>(`/api/public/manual-payment-info?org=${clientAId}`);
    assert.equal(payInfoAfterDel.data.pendingInvoices.some((i) => i.id === inv.id), false);
    assert.equal(payInfoAfterDel.data.allInvoices.some((i) => i.id === inv.id), false);
    assert.equal((payInfoAfterDel.data.recentPayments || []).some((p) => p.id === linkedPayId), false);

    const orgConfigAfterDel = await apiJson<{
      configs: Array<{
        configurationType: string;
        configurationData: { invoices?: Array<{ id: string }>; payments?: Array<{ id: string }> };
      }>;
    }>(`/api/owner/organizations/${clientAId}/sync-configs`, { token: ownerToken });
    const billingCfg = orgConfigAfterDel.data.configs.find((c) => c.configurationType === 'BILLING_INVOICES');
    assert.ok(billingCfg);
    assert.equal((billingCfg.configurationData.invoices || []).some((i) => i.id === inv.id), false);
    assert.equal((billingCfg.configurationData.payments || []).some((p) => p.id === linkedPayId), false);
  });

  it('22. Assigning new independent client platforms never removes/replaces root or existing clients, and protects primary portal reassignment', async () => {
    const bootBefore = await apiJson<{
      organizations: Array<{
        id: string;
        instituteName: string;
        status: string;
        portalAllocationId?: string;
        portalPath?: string;
        licenseId?: string;
      }>;
      portalAllocations: Array<{ id: string; code: string; status: string; currentOrganizationId: string | null }>;
    }>('/api/owner/bootstrap', { token: ownerToken });
    assert.equal(bootBefore.status, 200);

    const rootBefore = bootBefore.data.organizations.find((o) => o.id === 'SALAR-ORG-00001');
    const clientABefore = bootBefore.data.organizations.find((o) => o.id === clientAId);
    const clientBBefore = bootBefore.data.organizations.find((o) => o.id === clientBId);
    assert.ok(rootBefore);
    assert.ok(clientABefore);
    assert.ok(clientBBefore);

    // 1. Provision a new client platform with auto-slot provisioning
    const newAutoClient = await apiJson<{
      organization: { id: string; instituteName: string; status: string; portalPath: string; portalAllocationId: string };
      allocation: { id: string; status: string; currentOrganizationId: string };
      portalPath: string;
    }>('/api/owner/organizations', {
      method: 'POST',
      token: ownerToken,
      body: {
        instituteName: 'Vanguard Independent Classes',
        email: 'admin@vanguardclasses.in',
        planCode: 'PRO',
        billingCycle: 'YEARLY',
        deploymentType: 'SHARED_MULTI_TENANT',
      },
    });
    assert.equal(newAutoClient.status, 201);
    assert.notEqual(newAutoClient.data.organization.id, rootBefore.id);
    assert.notEqual(newAutoClient.data.organization.id, clientAId);
    assert.notEqual(newAutoClient.data.organization.id, clientBId);
    assert.ok(newAutoClient.data.portalPath.startsWith('/p/'));
    assert.notEqual(newAutoClient.data.allocation.id, rootBefore.portalAllocationId);
    assert.notEqual(newAutoClient.data.allocation.id, clientABefore.portalAllocationId);

    // 2. Create a fresh AVAILABLE slot and assign another separate client directly onto it
    const slotRes = await apiJson<{ allocation: { id: string; status: string } }>('/api/owner/allocations', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Dedicated Independent Slot',
        deploymentType: 'SHARED_MULTI_TENANT',
        region: 'asia-south1',
        environment: 'production',
      },
    });
    assert.equal(slotRes.status, 200);
    assert.equal(slotRes.data.allocation.status, 'AVAILABLE');

    const newSlotClient = await apiJson<{
      organization: { id: string; portalPath: string; portalAllocationId: string };
      allocation: { id: string; status: string; currentOrganizationId: string };
      portalPath: string;
    }>('/api/owner/organizations', {
      method: 'POST',
      token: ownerToken,
      body: {
        instituteName: 'Horizon Independent Prep',
        email: 'admin@horizonprep.in',
        planCode: 'STARTER',
        billingCycle: 'TRIAL',
        trialDays: 14,
        deploymentType: 'SHARED_MULTI_TENANT',
        portalAllocationId: slotRes.data.allocation.id,
      },
    });
    assert.equal(newSlotClient.status, 201);
    assert.equal(newSlotClient.data.organization.portalAllocationId, slotRes.data.allocation.id);
    assert.equal(newSlotClient.data.allocation.currentOrganizationId, newSlotClient.data.organization.id);
    assert.ok(newSlotClient.data.portalPath.startsWith('/p/'));

    // 3. Root '/' endpoints still resolve to SALAR-ORG-00001 — never hijacked by newly added clients
    const rootCtx = await apiJson<{ organizationId: string; instituteName: string }>('/api/public/tenant-context');
    assert.equal(rootCtx.status, 200);
    assert.equal(rootCtx.data.organizationId, 'SALAR-ORG-00001');

    const rootCfg = await apiJson<{ organizationId: string }>('/api/public/organization-config');
    assert.equal(rootCfg.status, 200);
    assert.equal(rootCfg.data.organizationId, 'SALAR-ORG-00001');

    // 4. All old clients keep exact same status, allocation, portal path, and license
    const bootAfter = await apiJson<{
      organizations: Array<{
        id: string;
        instituteName: string;
        status: string;
        portalAllocationId?: string;
        portalPath?: string;
        licenseId?: string;
      }>;
    }>('/api/owner/bootstrap', { token: ownerToken });
    assert.equal(bootAfter.status, 200);

    const rootAfter = bootAfter.data.organizations.find((o) => o.id === 'SALAR-ORG-00001');
    const clientAAfter = bootAfter.data.organizations.find((o) => o.id === clientAId);
    const clientBAfter = bootAfter.data.organizations.find((o) => o.id === clientBId);
    assert.equal(rootAfter?.status, rootBefore.status);
    assert.equal(rootAfter?.portalAllocationId, rootBefore.portalAllocationId);
    assert.equal(rootAfter?.licenseId, rootBefore.licenseId);
    assert.equal(clientAAfter?.status, 'ACTIVE');
    assert.equal(clientAAfter?.portalAllocationId, clientABefore.portalAllocationId);
    assert.equal(clientAAfter?.portalPath, clientABefore.portalPath);
    assert.equal(clientBAfter?.portalAllocationId, clientBBefore.portalAllocationId);
    assert.equal(clientBAfter?.portalPath, clientBBefore.portalPath);

    // 5. Primary root allocation cannot be removed/replaced by 18-step reassignment
    const rootAllocId = rootBefore.portalAllocationId || 'alloc-001';
    const blockReassign = await apiJson<{ error?: string }>(`/api/owner/allocations/${rootAllocId}/reassign`, {
      method: 'POST',
      token: ownerToken,
      body: {
        authorizedRelease: true,
        forceWaiveDues: true,
        targetMode: 'NEW_CLIENT',
        newInstituteName: 'Attempted Hijack',
        newEmail: 'hijack@test.in',
        releaseReason: 'Testing primary portal protection',
      },
    });
    assert.equal(blockReassign.status, 400);
  });

  it('23. Custom domain assignment & immediate connection supports normalization, www matching, conflict guard, and isolated routing', async () => {
    const client1 = await createIsolatedClient('Domain Connect Alpha', 'alpha-domain@test.in');
    const client2 = await createIsolatedClient('Domain Connect Beta', 'beta-domain@test.in');
    const org1Id = client1.organization.id;
    const org2Id = client2.organization.id;

    // 1. Assign & immediately activate custom domain with messy URL input via POST /api/owner/domains
    const addRes = await apiJson<{
      domain: { id: string; domain: string; isActive: boolean; dnsVerified: boolean; sslStatus: string };
      organization: { id: string; customDomain?: string };
    }>('/api/owner/domains', {
      method: 'POST',
      token: ownerToken,
      body: {
        organizationId: org1Id,
        domain: 'https://portal.alphaconnect.in/login/',
        type: 'CUSTOM_DOMAIN',
        activateNow: true,
      },
    });
    assert.equal(addRes.status, 200);
    assert.equal(addRes.data.domain.domain, 'portal.alphaconnect.in');
    assert.equal(addRes.data.domain.isActive, true);
    assert.equal(addRes.data.domain.dnsVerified, true);
    assert.equal(addRes.data.domain.sslStatus, 'ACTIVE');
    assert.equal(addRes.data.organization.customDomain, 'portal.alphaconnect.in');

    // 2. Host resolution works for both exact domain and www.-prefixed variant
    const exactHostCtx = await apiJson<{ organizationId: string; instituteName: string }>('/api/public/tenant-context', {
      headers: { 'X-Forwarded-Host': 'portal.alphaconnect.in' },
    });
    assert.equal(exactHostCtx.status, 200);
    assert.equal(exactHostCtx.data.organizationId, org1Id);

    const wwwHostCtx = await apiJson<{ organizationId: string; instituteName: string }>('/api/public/tenant-context', {
      headers: { 'X-Forwarded-Host': 'www.portal.alphaconnect.in' },
    });
    assert.equal(wwwHostCtx.status, 200);
    assert.equal(wwwHostCtx.data.organizationId, org1Id);

    // 3. Cross-tenant duplicate active domain assignment is blocked with 409
    const conflictRes = await apiJson<{ error?: string }>('/api/owner/domains', {
      method: 'POST',
      token: ownerToken,
      body: {
        organizationId: org2Id,
        domain: 'portal.alphaconnect.in',
        type: 'CUSTOM_DOMAIN',
        activateNow: true,
      },
    });
    assert.equal(conflictRes.status, 409);

    // 4. Add inactive domain then force-activate via POST /api/owner/domains/:id/verify
    const pendingRes = await apiJson<{ domain: { id: string; isActive: boolean; dnsVerified: boolean; sslStatus: string } }>('/api/owner/domains', {
      method: 'POST',
      token: ownerToken,
      body: {
        organizationId: org2Id,
        domain: 'exam.betaconnect.in',
        type: 'CUSTOM_DOMAIN',
        activateNow: false,
      },
    });
    assert.equal(pendingRes.status, 200);
    assert.equal(pendingRes.data.domain.isActive, false);
    assert.equal(pendingRes.data.domain.dnsVerified, false);

    const activateRes = await apiJson<{ domain: { isActive: boolean; dnsVerified: boolean; sslStatus: string } }>(
      `/api/owner/domains/${pendingRes.data.domain.id}/verify`,
      {
        method: 'POST',
        token: ownerToken,
        body: { forceActivate: true },
      }
    );
    assert.equal(activateRes.status, 200);
    assert.equal(activateRes.data.domain.isActive, true);
    assert.equal(activateRes.data.domain.dnsVerified, true);
    assert.equal(activateRes.data.domain.sslStatus, 'ACTIVE');

    const betaHostCtx = await apiJson<{ organizationId: string }>('/api/public/tenant-context', {
      headers: { 'X-Forwarded-Host': 'exam.betaconnect.in' },
    });
    assert.equal(betaHostCtx.status, 200);
    assert.equal(betaHostCtx.data.organizationId, org2Id);

    // 5. Update custom domain directly from client domain settings modal endpoint
    const changeRes = await apiJson<{ organization: { customDomain?: string } }>(
      `/api/owner/organizations/${org2Id}/change-domain`,
      {
        method: 'POST',
        token: ownerToken,
        body: {
          customDomain: 'https://test.betanewportal.in/',
          activateCustomDomain: true,
        },
      }
    );
    assert.equal(changeRes.status, 200);
    assert.equal(changeRes.data.organization.customDomain, 'test.betanewportal.in');

    const updatedBetaCtx = await apiJson<{ organizationId: string }>('/api/public/tenant-context', {
      headers: { 'X-Forwarded-Host': 'test.betanewportal.in' },
    });
    assert.equal(updatedBetaCtx.status, 200);
    assert.equal(updatedBetaCtx.data.organizationId, org2Id);

    // 6. Root '/' without custom Host header still belongs exclusively to SALAR-ORG-00001
    const rootCtx = await apiJson<{ organizationId: string }>('/api/public/tenant-context');
    assert.equal(rootCtx.status, 200);
    assert.equal(rootCtx.data.organizationId, 'SALAR-ORG-00001');
  });
});


