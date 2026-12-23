import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'salar-paid-exam-test-'));
const tempDataDir = path.join(tempRoot, 'data');
const tempUploadsDir = path.join(tempRoot, 'uploads');
fs.mkdirSync(tempDataDir, { recursive: true });
fs.mkdirSync(tempUploadsDir, { recursive: true });

process.env.SALAR_DATA_DIR = tempDataDir;
process.env.SALAR_UPLOADS_DIR = tempUploadsDir;
process.env.OWNER_USERNAME = 'paidexamowner';
process.env.OWNER_PASSWORD = 'OwnerPassword!2026';
process.env.ADMIN_PASSCODE = 'RootPass#2026';

let server: http.Server;
let baseUrl = '';

async function apiJson<T = Record<string, unknown>>(
  route: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
  } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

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

describe('Paid Exam Storefront, Auto-Assign & Checkout Security Suite', () => {
  let rootAdminToken = '';
  const examId = 'exam_gpat_100';
  let createdPaymentId = '';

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

    const rootLogin = await apiJson<{ ok: boolean; token: string }>('/api/auth/admin/login', {
      method: 'POST',
      body: { passcode: 'RootPass#2026' },
    });
    assert.equal(rootLogin.status, 200);
    rootAdminToken = rootLogin.data.token;

    // Publish a LIVE paid GPAT exam worth ₹100 with autoAssignAfterPay: true
    const snapRes = await apiJson('/api/public/cbt/publish-snapshot', {
      method: 'POST',
      token: rootAdminToken,
      body: {
        orgId: 'SALAR-ORG-00001',
        instituteName: 'Test Institute',
        portalPaymentConfig: {
          upiId: 'institute@upi',
          upiPayeeName: 'Test Institute',
          bankDetails: 'Test Bank A/C 1234',
        },
        exam: {
          id: examId,
          title: 'GPAT Grand Mock Test',
          code: 'GPAT-100',
          classLevel: 'B.Pharm',
          target: 'GPAT',
          subject: 'Pharmacology',
          durationMinutes: 180,
          totalMarks: 4,
          questionCount: 1,
          status: 'LIVE',
          isPaid: true,
          feeAmount: 100,
          autoAssignAfterPay: true,
          storeDescription: 'Full GPAT mock test with instant CBT scorecard',
        },
        questions: [
          {
            id: 'q1',
            questionText: 'Sample GPAT question',
            questionType: 'SINGLE_MCQ',
            correctAnswer: 'B',
            positiveMarks: 4,
            negativeMarks: 1,
            orderIndex: 0,
            options: [
              { id: 'A', text: 'Opt A' },
              { id: 'B', text: 'Opt B' },
            ],
          },
        ],
      },
    });
    assert.equal(snapRes.status, 200);
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('lists paid exam metadata publicly without leaking questions or answer keys', async () => {
    const res = await apiJson<{
      ok: boolean;
      gateway: { upiId: string };
      exams: Array<{ id: string; feeAmount: number; autoAssignAfterPay: boolean; questions?: unknown }>;
    }>('/api/public/exam-store/list?orgId=SALAR-ORG-00001');

    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.equal(res.data.gateway.upiId, 'institute@upi');
    const gpat = res.data.exams.find((e) => e.id === examId);
    assert.ok(gpat, 'Expected GPAT paid exam in storefront list');
    assert.equal(gpat.feeAmount, 100);
    assert.equal(gpat.autoAssignAfterPay, true);
    assert.equal(gpat.questions, undefined);
  });

  it('blocks unpaid question exposure on /cbt/resolve and blocks /cbt/quick-join bypass with 402', async () => {
    const resolveRes = await apiJson<{ found: boolean; paymentRequired: boolean; questions: unknown[] }>(
      `/api/public/cbt/resolve?orgId=SALAR-ORG-00001&examId=${examId}`
    );
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.data.paymentRequired, true);
    assert.equal(resolveRes.data.questions.length, 0);

    const bypassRes = await apiJson<{ paymentRequired: boolean }>('/api/public/cbt/quick-join', {
      method: 'POST',
      body: {
        orgId: 'SALAR-ORG-00001',
        examId,
        name: 'Sneaky Student',
        mobile: '9876543210',
        collegeName: 'Test College',
      },
    });
    assert.equal(bypassRes.status, 402);
    assert.equal(bypassRes.data.paymentRequired, true);
  });

  it('uses authoritative server feeAmount, auto-assigns on UPI checkout, and blocks duplicate UTR', async () => {
    const checkout = await apiJson<{
      ok: boolean;
      assigned: boolean;
      status: string;
      payment: { id: string; amount: number; status: string; autoAssigned: boolean };
      questions: Array<{ id: string }>;
    }>('/api/public/exam-store/upi-checkout', {
      method: 'POST',
      body: {
        orgId: 'SALAR-ORG-00001',
        examId,
        name: 'Asha Kulkarni',
        mobile: '9822001122',
        email: 'asha@example.com',
        amount: 1, // spoofed price must be ignored
        utr: '429900112233',
      },
    });
    assert.equal(checkout.status, 201);
    assert.equal(checkout.data.ok, true);
    assert.equal(checkout.data.assigned, true);
    assert.equal(checkout.data.status, 'APPROVED');
    assert.equal(checkout.data.payment.amount, 100);
    assert.equal(checkout.data.payment.autoAssigned, true);
    assert.equal(checkout.data.questions.length, 1);
    createdPaymentId = checkout.data.payment.id;

    // Duplicate UTR must be rejected with 409
    const dup = await apiJson('/api/public/exam-store/upi-checkout', {
      method: 'POST',
      body: {
        orgId: 'SALAR-ORG-00001',
        examId,
        name: 'Other Student',
        mobile: '9111222333',
        utr: '429900112233',
      },
    });
    assert.equal(dup.status, 409);
  });

  it('restores purchased exam access via Mobile + UTR lookup and supports admin REVOKE', async () => {
    const lookup = await apiJson<{ ok: boolean; assigned: boolean; questions: Array<{ id: string }> }>(
      '/api/public/exam-store/lookup-access',
      {
        method: 'POST',
        body: {
          orgId: 'SALAR-ORG-00001',
          examId,
          mobile: '9822001122',
          utr: '429900112233',
        },
      }
    );
    assert.equal(lookup.status, 200);
    assert.equal(lookup.data.assigned, true);
    assert.equal(lookup.data.questions.length, 1);

    // Admin lists orders and revokes access
    const ordersRes = await apiJson<{ ok: boolean; orders: Array<{ id: string; itemType: string }> }>(
      '/api/public/exam-store/admin/orders?orgId=SALAR-ORG-00001',
      { token: rootAdminToken }
    );
    assert.equal(ordersRes.status, 200);
    assert.ok(ordersRes.data.orders.some((o) => o.id === createdPaymentId && o.itemType === 'EXAM'));

    const revokeRes = await apiJson('/api/public/exam-store/admin/orders/action', {
      method: 'POST',
      token: rootAdminToken,
      body: {
        orgId: 'SALAR-ORG-00001',
        paymentId: createdPaymentId,
        action: 'REVOKE',
        reason: 'Payment reversed in bank check',
      },
    });
    assert.equal(revokeRes.status, 200);

    // Subsequent lookup must show unassigned
    const afterRevoke = await apiJson<{ ok: boolean; assigned: boolean; status: string }>(
      '/api/public/exam-store/lookup-access',
      {
        method: 'POST',
        body: {
          orgId: 'SALAR-ORG-00001',
          examId,
          mobile: '9822001122',
          utr: '429900112233',
        },
      }
    );
    assert.equal(afterRevoke.status, 200);
    assert.equal(afterRevoke.data.assigned, false);
    assert.equal(afterRevoke.data.status, 'REJECTED');
  });
});
