import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import { mergeExamAttempts } from '../src/lib/cbtAdminSync.ts';
import {
  evaluateEarlySubmitAvailability,
  evaluateResumeAttemptState,
  getSafeDurationMinutes,
  resolveCbtSubmissionPolicy,
} from '../src/lib/cbtSubmissionGuard.ts';
import type { ExamAttempt } from '../src/types/portal.ts';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'salar-cbt-share-test-'));
const tempDataDir = path.join(tempRoot, 'data');
const tempUploadsDir = path.join(tempRoot, 'uploads');
fs.mkdirSync(tempDataDir, { recursive: true });
fs.mkdirSync(tempUploadsDir, { recursive: true });

process.env.SALAR_DATA_DIR = tempDataDir;
process.env.SALAR_UPLOADS_DIR = tempUploadsDir;
process.env.OWNER_USERNAME = 'cbttestowner';
process.env.OWNER_PASSWORD = 'OwnerPassword!2026';
process.env.ADMIN_PASSCODE = 'RootPass#2026';

let server: http.Server;
let baseUrl = '';

async function apiJson<T = Record<string, unknown>>(
  route: string,
  options: {
    method?: string;
    token?: string;
    cookie?: string;
    body?: unknown;
  } = {}
): Promise<{ status: number; data: T; setCookie: string | null }> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.Cookie = options.cookie;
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
  return {
    status: resp.status,
    data: parsed as T,
    setCookie: resp.headers.get('set-cookie'),
  };
}

describe('CBT Results Sync & Parent Share PDF/WhatsApp Link Suite', () => {
  let rootAdminToken = '';
  let ownerToken = '';
  let tenantOrgId = '';
  let tenantAdminCookie = '';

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

    const ownerLogin = await apiJson<{ token: string }>('/api/owner/auth/login', {
      method: 'POST',
      body: { username: 'cbttestowner', password: 'OwnerPassword!2026' },
    });
    assert.equal(ownerLogin.status, 200);
    ownerToken = ownerLogin.data.token;

    const rootLogin = await apiJson<{ ok: boolean; token: string }>('/api/auth/admin/login', {
      method: 'POST',
      body: { passcode: 'RootPass#2026' },
    });
    assert.equal(rootLogin.status, 200);
    rootAdminToken = rootLogin.data.token;
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      server?.close(() => resolve());
    });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('deduplicates stale IN_PROGRESS stubs when a SUBMITTED attempt arrives on mergeExamAttempts', () => {
    const inProg: ExamAttempt = {
      id: 'att_stale_1',
      examId: 'ex_1',
      examTitle: 'Physics Mock',
      studentUid: 'stu_1',
      studentName: 'Aarav Sharma',
      startedAt: '2026-11-30T10:00:00.000Z',
      status: 'IN_PROGRESS',
      totalMarks: 100,
    };
    const submitted: ExamAttempt = {
      id: 'fs_doc_99',
      examId: 'ex_1',
      examTitle: 'Physics Mock',
      studentUid: 'stu_1',
      studentName: 'Aarav Sharma',
      startedAt: '2026-11-30T10:00:00.000Z',
      submittedAt: '2026-11-30T10:45:00.000Z',
      status: 'SUBMITTED',
      finalScore: 84,
      totalMarks: 100,
      percentage: 84,
    };
    const merged = mergeExamAttempts([inProg], [submitted]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].id, 'fs_doc_99');
    assert.equal(merged[0].status, 'SUBMITTED');
  });

  it('saves Quick Join attempt, cleans up prior IN_PROGRESS stub, and serves admin records', async () => {
    const qjRes = await apiJson<{ ok: boolean; student: { id: string; uid: string; name: string } }>(
      '/api/public/cbt/quick-join',
      {
        method: 'POST',
        body: {
          orgId: 'SALAR-ORG-00001',
          name: 'Riya Deshmukh',
          mobile: '9822011223',
          classLevel: 'Class 12th',
          collegeName: 'Fergusson Junior College',
          targetExam: 'MHT-CET',
        },
      }
    );
    assert.equal(qjRes.status, 201);
    assert.equal(qjRes.data.ok, true);
    const stuUid = qjRes.data.student.uid;

    // 1. Initial IN_PROGRESS start stub
    const startRes = await apiJson<{ ok: boolean }>('/api/public/cbt/attempt', {
      method: 'POST',
      body: {
        orgId: 'SALAR-ORG-00001',
        attemptId: 'att_start_123',
        attempt: {
          examId: 'exam_pcmb_01',
          examTitle: 'PCMB Full Length Mock 01',
          examCode: 'PCMB-01',
          studentUid: stuUid,
          studentId: stuUid,
          studentName: 'Riya Deshmukh',
          rollNumber: 'PCMB-2026-1223',
          classLevel: 'Class 12th',
          startedAt: '2026-11-30T09:00:00.000Z',
          status: 'IN_PROGRESS',
          totalMarks: 200,
        },
      },
    });
    assert.equal(startRes.status, 200);

    // 2. Final SUBMITTED attempt with a distinct doc id
    const subRes = await apiJson<{ ok: boolean }>('/api/public/cbt/attempt', {
      method: 'POST',
      body: {
        orgId: 'SALAR-ORG-00001',
        attemptId: 'fs_final_456',
        attempt: {
          examId: 'exam_pcmb_01',
          examTitle: 'PCMB Full Length Mock 01',
          examCode: 'PCMB-01',
          studentUid: stuUid,
          studentId: stuUid,
          studentName: 'Riya Deshmukh',
          rollNumber: 'PCMB-2026-1223',
          classLevel: 'Class 12th',
          startedAt: '2026-11-30T09:00:00.000Z',
          submittedAt: '2026-11-30T10:15:00.000Z',
          status: 'SUBMITTED',
          autoScore: 164,
          finalScore: 164,
          totalMarks: 200,
          percentage: 82,
          accuracy: 88,
          correctCount: 41,
          incorrectCount: 5,
          unattemptedCount: 4,
          resultsPublished: true,
          questionResults: [
            {
              questionId: 'q1',
              title: 'Q1',
              questionText: 'Find derivative of sin(x)',
              questionType: 'SINGLE_MCQ',
              candidateAnswer: 'A',
              officialAnswer: 'A',
              marksAwarded: 4,
              maxMarks: 4,
              status: 'CORRECT',
            },
          ],
        },
      },
    });
    assert.equal(subRes.status, 200);

    // 3. Admin fetches records — should see fs_final_456 and NOT att_start_123
    const recRes = await apiJson<{
      ok: boolean;
      examAttempts: ExamAttempt[];
      students: Array<{ id: string; mobile?: string }>;
    }>('/api/public/cbt/admin/records?orgId=SALAR-ORG-00001', {
      token: rootAdminToken,
    });
    assert.equal(recRes.status, 200);
    assert.equal(recRes.data.ok, true);
    const ids = recRes.data.examAttempts.map((a) => a.id);
    assert.ok(ids.includes('fs_final_456'));
    assert.ok(!ids.includes('att_start_123'));
  });

  it('publishes tokenized Parent Scorecard Link, rejects invalid tokens, and reflects evaluation & visibility updates', async () => {
    const attemptPayload: ExamAttempt = {
      id: 'fs_final_456',
      examId: 'exam_pcmb_01',
      examTitle: 'PCMB Full Length Mock 01',
      examCode: 'PCMB-01',
      studentUid: 'stu_riya',
      studentName: 'Riya Deshmukh',
      rollNumber: 'PCMB-2026-1223',
      classLevel: 'Class 12th',
      startedAt: '2026-11-30T09:00:00.000Z',
      submittedAt: '2026-11-30T10:15:00.000Z',
      status: 'SUBMITTED',
      autoScore: 164,
      finalScore: 164,
      totalMarks: 200,
      percentage: 82,
      accuracy: 88,
      correctCount: 41,
      incorrectCount: 5,
      unattemptedCount: 4,
      resultsPublished: true,
    };

    const shareRes = await apiJson<{
      ok: boolean;
      shareId: string;
      shareToken: string;
      orgId: string;
    }>('/api/public/cbt/admin/share-result', {
      method: 'POST',
      token: rootAdminToken,
      body: {
        orgId: 'SALAR-ORG-00001',
        attempt: attemptPayload,
        instituteName: 'Gurukul Classes',
        rank: 1,
        totalCandidates: 12,
        examTarget: 'MHT-CET',
        examSubject: 'PCMB',
      },
    });
    assert.equal(shareRes.status, 200);
    assert.equal(shareRes.data.ok, true);
    const { shareId, shareToken } = shareRes.data;

    // Invalid token must fail with 403
    const badRes = await apiJson<{ ok: boolean }>(`/api/public/cbt/result?id=${shareId}&t=wrongtoken1234&org=SALAR-ORG-00001`);
    assert.equal(badRes.status, 403);

    // Valid token returns full scorecard
    const goodRes = await apiJson<{
      ok: boolean;
      rank: number;
      attempt: ExamAttempt;
      institute: { instituteName: string };
    }>(`/api/public/cbt/result?id=${shareId}&t=${encodeURIComponent(shareToken)}&org=SALAR-ORG-00001`);
    assert.equal(goodRes.status, 200);
    assert.equal(goodRes.data.ok, true);
    assert.equal(goodRes.data.rank, 1);
    assert.equal(goodRes.data.attempt.finalScore, 164);

    // Hide result -> public link returns 403
    const hideRes = await apiJson<{ ok: boolean }>('/api/public/cbt/admin/publish', {
      method: 'POST',
      token: rootAdminToken,
      body: {
        orgId: 'SALAR-ORG-00001',
        resultsPublished: false,
        attemptIds: ['fs_final_456'],
      },
    });
    assert.equal(hideRes.status, 200);

    const hiddenCheck = await apiJson<{ ok: boolean }>(
      `/api/public/cbt/result?id=${shareId}&t=${encodeURIComponent(shareToken)}&org=SALAR-ORG-00001`
    );
    assert.equal(hiddenCheck.status, 403);

    // Republish & evaluate (+4 bonus) -> public link reflects 168 immediately
    await apiJson('/api/public/cbt/admin/publish', {
      method: 'POST',
      token: rootAdminToken,
      body: {
        orgId: 'SALAR-ORG-00001',
        resultsPublished: true,
        attemptIds: ['fs_final_456'],
      },
    });
    await apiJson('/api/public/cbt/admin/evaluate', {
      method: 'POST',
      token: rootAdminToken,
      body: {
        orgId: 'SALAR-ORG-00001',
        attemptId: 'fs_final_456',
        manualAdjustment: 4,
        finalScore: 168,
        percentage: 84,
        reason: 'Grace marks for Q12',
        evaluatorEmail: 'admin@gurukul.in',
      },
    });

    const updatedRes = await apiJson<{ ok: boolean; attempt: ExamAttempt }>(
      `/api/public/cbt/result?id=${shareId}&t=${encodeURIComponent(shareToken)}&org=SALAR-ORG-00001`
    );
    assert.equal(updatedRes.status, 200);
    assert.equal(updatedRes.data.attempt.finalScore, 168);
  });

  it('returns admin bearer token on isolated tenant session restore for cookie-only tabs', async () => {
    const allocRes = await apiJson<{ allocation: { id: string } }>('/api/owner/allocations', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'CBT Sync Alloc',
        deploymentType: 'SHARED_MULTI_TENANT',
        capacityStudents: 100,
        capacityExams: 50,
      },
    });
    assert.equal(allocRes.status, 200);

    const orgRes = await apiJson<{ organization: { id: string } }>('/api/owner/organizations', {
      method: 'POST',
      token: ownerToken,
      body: {
        instituteName: 'Sync Verification Academy',
        contactPerson: 'Director',
        email: 'director@syncverify.in',
        mobile: '9876501234',
        planCode: 'GROWTH',
        billingCycle: 'MONTHLY',
        portalAllocationId: allocRes.data.allocation.id,
        initialAdminPasscode: 'TenantPass#123',
      },
    });
    assert.equal(orgRes.status, 201);
    tenantOrgId = orgRes.data.organization.id;

    const loginRes = await apiJson<{ ok: boolean; token: string }>(`/api/tenant/${tenantOrgId}/auth/admin/login`, {
      method: 'POST',
      body: { passcode: 'TenantPass#123' },
    });
    assert.equal(loginRes.status, 200);
    tenantAdminCookie = (loginRes.setCookie || '').split(';')[0];
    assert.ok(tenantAdminCookie);

    const sessionRes = await apiJson<{ authenticated: boolean; token?: string }>(
      `/api/tenant/${tenantOrgId}/auth/admin/session`,
      { cookie: tenantAdminCookie }
    );
    assert.equal(sessionRes.status, 200);
    assert.equal(sessionRes.data.authenticated, true);
    assert.ok(sessionRes.data.token && sessionRes.data.token.length > 20);
  });

  it('accepts authorized admin email (gurukulclassestech@gmail.com) and rejects unauthorized email on admin login', async () => {
    const okRes = await apiJson<{ ok: boolean; token: string }>('/api/auth/admin/login', {
      method: 'POST',
      body: { email: 'gurukulclassestech@gmail.com', passcode: 'RootPass#2026' },
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.data.ok, true);
    assert.ok(okRes.data.token);

    const badEmailRes = await apiJson<{ error: string }>('/api/auth/admin/login', {
      method: 'POST',
      body: { email: 'unauthorized@example.com', passcode: 'RootPass#2026' },
    });
    assert.equal(badEmailRes.status, 401);
  });

  it('guards against silent auto-submit on expired resume and enforces early-submit lock & confirmation rules', () => {
    assert.equal(getSafeDurationMinutes(0), 60);
    assert.equal(getSafeDurationMinutes(undefined), 60);
    assert.equal(getSafeDurationMinutes(180), 180);

    const nowMs = Date.parse('2026-12-02T10:00:00.000Z');

    // Stale expired IN_PROGRESS attempt from yesterday -> must flag expiredWhileAway & NOT supply 0s auto-submit window
    const expiredEmpty = evaluateResumeAttemptState(
      {
        status: 'IN_PROGRESS',
        expiresAt: '2026-12-01T12:00:00.000Z',
        answers: {},
      },
      90,
      nowMs
    );
    assert.equal(expiredEmpty.expiredWhileAway, true);
    assert.equal(expiredEmpty.hasValidFutureWindow, false);
    assert.equal(expiredEmpty.savedAnswerCount, 0);

    const expiredWithAnswers = evaluateResumeAttemptState(
      {
        status: 'IN_PROGRESS',
        expiresAt: '2026-12-01T12:00:00.000Z',
        answers: {
          q1: { response: 'A', visited: true },
          q2: { response: '', markedForReview: true, visited: true },
        },
      },
      90,
      nowMs
    );
    assert.equal(expiredWithAnswers.expiredWhileAway, true);
    assert.equal(expiredWithAnswers.savedAnswerCount, 2);

    // Valid active window -> keeps remaining seconds
    const activeResume = evaluateResumeAttemptState(
      {
        status: 'IN_PROGRESS',
        expiresAt: '2026-12-02T10:25:00.000Z',
        answers: { q1: { response: 'B', visited: true } },
      },
      60,
      nowMs
    );
    assert.equal(activeResume.hasValidFutureWindow, true);
    assert.equal(activeResume.expiredWhileAway, false);
    assert.equal(activeResume.remainingSeconds, 1500);

    // Policy: allowEarlySubmit = false -> locked while secondsLeft > 0
    const strictLockPolicy = resolveCbtSubmissionPolicy({ allowEarlySubmit: false, autoSubmitOnExpiry: true });
    const blocked = evaluateEarlySubmitAvailability({
      policy: strictLockPolicy,
      totalDurationSeconds: 3600,
      secondsLeft: 1800,
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.isEarly, true);

    // Policy: earlySubmitLockMinutes = 15 -> locked at 5 min elapsed, allowed with checkbox at 20 min elapsed
    const timedLockPolicy = resolveCbtSubmissionPolicy({
      allowEarlySubmit: true,
      requireEarlySubmitConfirm: true,
      earlySubmitLockMinutes: 15,
    });
    const tooEarly = evaluateEarlySubmitAvailability({
      policy: timedLockPolicy,
      totalDurationSeconds: 3600,
      secondsLeft: 3300, // 5 mins elapsed
    });
    assert.equal(tooEarly.allowed, false);
    assert.equal(tooEarly.lockRemainingSeconds, 600);

    const unlockedEarly = evaluateEarlySubmitAvailability({
      policy: timedLockPolicy,
      totalDurationSeconds: 3600,
      secondsLeft: 2400, // 20 mins elapsed
    });
    assert.equal(unlockedEarly.allowed, true);
    assert.equal(unlockedEarly.isEarly, true);
    assert.equal(unlockedEarly.needsCheckboxConfirm, true);
  });

  it('syncs configured CBT early-submission policy through tenant settings and /api/public/cbt/resolve', async () => {
    assert.ok(tenantOrgId && tenantAdminCookie);

    const settingsSave = await apiJson<{ ok: boolean }>(`/api/tenant/${tenantOrgId}/db/doc/set`, {
      method: 'POST',
      cookie: tenantAdminCookie,
      body: {
        collectionPath: 'settings',
        docId: 'institute',
        merge: false,
        data: {
          instituteName: 'Sync Verification Academy',
          primaryColor: '#0032A0',
          secondaryColor: '#2563EB',
          portalConfig: {
            autoSubmitOnExpiry: false,
            allowEarlySubmit: true,
            requireEarlySubmitConfirm: true,
            earlySubmitLockMinutes: 15,
          },
        },
      },
    });
    assert.equal(settingsSave.status, 200);

    const examSave = await apiJson<{ ok: boolean }>(`/api/tenant/${tenantOrgId}/db/doc/set`, {
      method: 'POST',
      cookie: tenantAdminCookie,
      body: {
        collectionPath: 'exams',
        docId: 'exam_guard_1',
        merge: false,
        data: {
          title: 'Early Submit Policy Test',
          code: 'GUARD-01',
          classLevel: 'Class 12th',
          target: 'JEE Main',
          durationMinutes: 60,
          totalMarks: 40,
          status: 'LIVE',
          isPublic: true,
        },
      },
    });
    assert.equal(examSave.status, 200);

    const resolveRes = await apiJson<{
      found: boolean;
      cbtPolicy?: {
        autoSubmitOnExpiry: boolean;
        allowEarlySubmit: boolean;
        requireEarlySubmitConfirm: boolean;
        earlySubmitLockMinutes: number;
      };
    }>(`/api/public/cbt/resolve?orgId=${tenantOrgId}&code=GUARD-01`);
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.data.found, true);
    assert.equal(resolveRes.data.cbtPolicy?.autoSubmitOnExpiry, false);
    assert.equal(resolveRes.data.cbtPolicy?.allowEarlySubmit, true);
    assert.equal(resolveRes.data.cbtPolicy?.requireEarlySubmitConfirm, true);
    assert.equal(resolveRes.data.cbtPolicy?.earlySubmitLockMinutes, 15);
  });

  it('allows admin to edit result details, sync shared links, delete single results, and bulk-delete multiple results', async () => {
    assert.ok(tenantOrgId && tenantAdminCookie);

    // Register student via quick-join on isolated tenant
    const qjRes = await apiJson<{ ok: boolean; student: { id: string; uid: string; name: string } }>(
      '/api/public/cbt/quick-join',
      {
        method: 'POST',
        body: {
          orgId: tenantOrgId,
          name: 'Kabir Kulkarni',
          mobile: '9822099887',
          classLevel: 'Class 12th',
          collegeName: 'Modern Junior College',
          targetExam: 'JEE Main',
        },
      }
    );
    assert.equal(qjRes.status, 201);
    const stuUid = qjRes.data.student.uid;

    // Submit 3 distinct attempts
    for (const item of [
      { id: 'att_ed_1', score: 60, pct: 60, code: 'ED-01' },
      { id: 'att_ed_2', score: 80, pct: 80, code: 'ED-02' },
      { id: 'att_ed_3', score: 90, pct: 90, code: 'ED-03' },
    ]) {
      const subRes = await apiJson<{ ok: boolean }>('/api/public/cbt/attempt', {
        method: 'POST',
        body: {
          orgId: tenantOrgId,
          attemptId: item.id,
          attempt: {
            examId: `ex_${item.code}`,
            examTitle: `Mock Test ${item.code}`,
            examCode: item.code,
            studentUid: stuUid,
            studentId: stuUid,
            studentName: 'Kabir Kulkarni',
            rollNumber: 'ROLL-101',
            classLevel: 'Class 12th',
            startedAt: '2026-12-01T09:00:00.000Z',
            submittedAt: '2026-12-01T10:00:00.000Z',
            status: 'SUBMITTED',
            autoScore: item.score,
            finalScore: item.score,
            totalMarks: 100,
            percentage: item.pct,
            accuracy: item.pct,
            correctCount: item.score / 4,
            incorrectCount: 0,
            unattemptedCount: 25 - item.score / 4,
            resultsPublished: true,
          },
        },
      });
      assert.equal(subRes.status, 200);
    }

    // Create parent scorecard share link for att_ed_1
    const shareRes = await apiJson<{ ok: boolean; shareId: string; shareToken: string }>(
      '/api/public/cbt/admin/share-result',
      {
        method: 'POST',
        cookie: tenantAdminCookie,
        body: {
          orgId: tenantOrgId,
          attempt: {
            id: 'att_ed_1',
            examId: 'ex_ED-01',
            examTitle: 'Mock Test ED-01',
            studentUid: stuUid,
            studentName: 'Kabir Kulkarni',
            rollNumber: 'ROLL-101',
            classLevel: 'Class 12th',
            startedAt: '2026-12-01T09:00:00.000Z',
            submittedAt: '2026-12-01T10:00:00.000Z',
            status: 'SUBMITTED',
            finalScore: 60,
            totalMarks: 100,
            percentage: 60,
            resultsPublished: true,
          },
        },
      }
    );
    assert.equal(shareRes.status, 200);
    const { shareId, shareToken } = shareRes.data;

    // Unauthorized update must be rejected
    const unauthRes = await apiJson('/api/public/cbt/admin/attempt/update', {
      method: 'POST',
      body: {
        orgId: tenantOrgId,
        attemptId: 'att_ed_1',
        updates: { studentName: 'Hack Attempt' },
      },
    });
    assert.equal(unauthRes.status, 401);

    // Admin edits result details for att_ed_1
    const editRes = await apiJson<{ ok: boolean; attempt: ExamAttempt }>('/api/public/cbt/admin/attempt/update', {
      method: 'POST',
      cookie: tenantAdminCookie,
      body: {
        orgId: tenantOrgId,
        attemptId: 'att_ed_1',
        updates: {
          studentName: 'Kabir M. Kulkarni',
          rollNumber: 'ROLL-101-A',
          classLevel: 'Dropper / Repeater',
          status: 'EVALUATED',
          finalScore: 76,
          totalMarks: 100,
          percentage: 76,
          accuracy: 85,
          correctCount: 19,
          incorrectCount: 3,
          unattemptedCount: 3,
          manualAdjustment: 16,
          resultsPublished: true,
        },
      },
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.ok, true);
    assert.equal(editRes.data.attempt.studentName, 'Kabir M. Kulkarni');
    assert.equal(editRes.data.attempt.rollNumber, 'ROLL-101-A');
    assert.equal(editRes.data.attempt.finalScore, 76);
    assert.equal(editRes.data.attempt.status, 'EVALUATED');

    // Existing shared link immediately reflects edited studentName & score
    const sharedAfterEdit = await apiJson<{ ok: boolean; attempt: ExamAttempt }>(
      `/api/public/cbt/result?id=${shareId}&t=${encodeURIComponent(shareToken)}&orgId=${tenantOrgId}`
    );
    assert.equal(sharedAfterEdit.status, 200);
    assert.equal(sharedAfterEdit.data.attempt.studentName, 'Kabir M. Kulkarni');
    assert.equal(sharedAfterEdit.data.attempt.finalScore, 76);

    // Single delete att_ed_1 -> cleans up share link and updates student average ((80+90)/2 = 85)
    const singleDel = await apiJson<{ ok: boolean; deletedCount: number }>('/api/public/cbt/admin/attempt/delete', {
      method: 'POST',
      cookie: tenantAdminCookie,
      body: {
        orgId: tenantOrgId,
        attemptId: 'att_ed_1',
      },
    });
    assert.equal(singleDel.status, 200);
    assert.equal(singleDel.data.deletedCount, 1);

    const sharedAfterDel = await apiJson(
      `/api/public/cbt/result?id=${shareId}&t=${encodeURIComponent(shareToken)}&orgId=${tenantOrgId}`
    );
    assert.equal(sharedAfterDel.status, 404);

    const recMid = await apiJson<{
      ok: boolean;
      examAttempts: ExamAttempt[];
      students: Array<{ id: string; uid?: string; attemptsCount?: number; avgPercentage?: number }>;
    }>(`/api/public/cbt/admin/records?orgId=${tenantOrgId}`, { cookie: tenantAdminCookie });
    assert.equal(recMid.status, 200);
    const midIds = recMid.data.examAttempts.map((a) => a.id);
    assert.ok(!midIds.includes('att_ed_1'));
    assert.ok(midIds.includes('att_ed_2'));
    assert.ok(midIds.includes('att_ed_3'));
    const stuMid = recMid.data.students.find((s) => s.uid === stuUid || s.id === stuUid);
    assert.equal(stuMid?.attemptsCount, 2);
    assert.equal(stuMid?.avgPercentage, 85);

    // Bulk delete remaining attempts (att_ed_2, att_ed_3)
    const bulkDel = await apiJson<{ ok: boolean; deletedCount: number }>('/api/public/cbt/admin/attempt/delete', {
      method: 'POST',
      cookie: tenantAdminCookie,
      body: {
        orgId: tenantOrgId,
        attemptIds: ['att_ed_2', 'att_ed_3'],
      },
    });
    assert.equal(bulkDel.status, 200);
    assert.equal(bulkDel.data.deletedCount, 2);

    const recEnd = await apiJson<{
      ok: boolean;
      examAttempts: ExamAttempt[];
      students: Array<{ id: string; uid?: string; attemptsCount?: number; avgPercentage?: number }>;
    }>(`/api/public/cbt/admin/records?orgId=${tenantOrgId}`, { cookie: tenantAdminCookie });
    assert.equal(recEnd.status, 200);
    const endIds = recEnd.data.examAttempts.map((a) => a.id);
    assert.ok(!endIds.includes('att_ed_2'));
    assert.ok(!endIds.includes('att_ed_3'));
    const stuEnd = recEnd.data.students.find((s) => s.uid === stuUid || s.id === stuUid);
    assert.equal(stuEnd?.attemptsCount, 0);
    assert.equal(stuEnd?.avgPercentage, 0);
  });
});
