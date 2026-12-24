import { getTenantBearer } from './salarApi';
import type { Exam, ExamQuestion, PaymentRecord } from '../types/portal';

export interface PublicPaidExamCard {
  id: string;
  title: string;
  code: string;
  classLevel: string;
  target: string;
  subject: string;
  examTag?: string;
  folderName?: string;
  durationMinutes: number;
  totalMarks: number;
  questionCount: number;
  feeAmount: number;
  autoAssignAfterPay: boolean;
  storeDescription?: string;
  status: 'LIVE';
  isPaid: true;
  webcamEnabled?: boolean;
  randomizeQuestions?: boolean;
  instructions?: string;
}

export interface ExamPaymentGatewayMeta {
  instituteName: string;
  upiId: string;
  upiPayeeName: string;
  bankDetails: string;
  razorpayEnabled: boolean;
  razorpayKeyId: string;
}

export interface ExamStoreListResponse {
  ok: boolean;
  orgId?: string;
  portalSlug?: string;
  gateway?: ExamPaymentGatewayMeta;
  exams: PublicPaidExamCard[];
  error?: string;
  blocked?: boolean;
}

export interface ExamCheckoutResult {
  ok: boolean;
  assigned: boolean;
  status: 'APPROVED' | 'PENDING' | 'REJECTED';
  token?: string;
  student?: {
    id?: string;
    uid?: string;
    name?: string;
    rollNumber?: string;
    mobile?: string;
    email?: string;
    classLevel?: string;
  };
  payment?: PaymentRecord;
  exam?: Exam;
  questions?: ExamQuestion[];
  message?: string;
  error?: string;
}

export interface MyPurchasesResponse {
  ok: boolean;
  assignedExamIds: string[];
  payments: PaymentRecord[];
}

const DEFAULT_GATEWAY: ExamPaymentGatewayMeta = {
  instituteName: 'Examination Portal',
  upiId: '',
  upiPayeeName: 'Examination Portal',
  bankDetails: '',
  razorpayEnabled: false,
  razorpayKeyId: '',
};

async function parseJsonSafe<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T;
  return data;
}

export async function fetchPublicPaidExams(params: {
  orgId?: string;
  slug?: string;
}): Promise<{ ok: boolean; orgId: string; portalSlug: string; gateway: ExamPaymentGatewayMeta; exams: PublicPaidExamCard[]; error?: string }> {
  const qs = new URLSearchParams();
  if (params.orgId) qs.set('orgId', params.orgId);
  if (params.slug) qs.set('slug', params.slug);
  try {
    const res = await fetch(`/api/public/exam-store/list?${qs.toString()}`, {
      credentials: 'include',
      cache: 'no-store',
    });
    const data = await parseJsonSafe<ExamStoreListResponse>(res);
    return {
      ok: Boolean(res.ok && data.ok),
      orgId: data.orgId || params.orgId || 'SALAR-ORG-00001',
      portalSlug: data.portalSlug || params.slug || '',
      gateway: data.gateway || DEFAULT_GATEWAY,
      exams: Array.isArray(data.exams) ? data.exams : [],
      error: data.error,
    };
  } catch {
    return {
      ok: false,
      orgId: params.orgId || 'SALAR-ORG-00001',
      portalSlug: params.slug || '',
      gateway: DEFAULT_GATEWAY,
      exams: [],
    };
  }
}

export async function submitUpiExamCheckout(payload: {
  orgId?: string;
  slug?: string;
  examId: string;
  name: string;
  mobile: string;
  email?: string;
  classLevel?: string;
  collegeName?: string;
  studentUid?: string;
  utr: string;
}): Promise<ExamCheckoutResult> {
  const res = await fetch('/api/public/exam-store/upi-checkout', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe<ExamCheckoutResult>(res);
  if (!res.ok || !data.ok) {
    return {
      ok: false,
      assigned: false,
      status: 'REJECTED',
      error: data.error || 'Unable to process exam checkout right now.',
    };
  }
  return data;
}

export async function createRazorpayExamOrder(payload: {
  orgId?: string;
  slug?: string;
  examId: string;
}): Promise<{
  ok: boolean;
  keyId?: string;
  orderId?: string;
  amountPaise?: number;
  amount?: number;
  currency?: string;
  examTitle?: string;
  error?: string;
}> {
  const res = await fetch('/api/public/exam-store/razorpay/order', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe<{
    ok: boolean;
    keyId?: string;
    orderId?: string;
    amountPaise?: number;
    amount?: number;
    currency?: string;
    examTitle?: string;
    error?: string;
  }>(res);
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error || 'Could not initiate online payment.' };
  }
  return data;
}

export async function verifyRazorpayExamPayment(payload: {
  orgId?: string;
  slug?: string;
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
  name: string;
  mobile: string;
  email?: string;
  classLevel?: string;
  collegeName?: string;
  studentUid?: string;
}): Promise<ExamCheckoutResult> {
  const res = await fetch('/api/public/exam-store/razorpay/verify', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe<ExamCheckoutResult>(res);
  if (!res.ok || !data.ok) {
    return {
      ok: false,
      assigned: false,
      status: 'REJECTED',
      error: data.error || 'Payment verification failed.',
    };
  }
  return data;
}

export async function lookupPaidExamAccess(payload: {
  orgId?: string;
  slug?: string;
  examId?: string;
  mobile: string;
  utr: string;
}): Promise<ExamCheckoutResult> {
  const res = await fetch('/api/public/exam-store/lookup-access', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe<ExamCheckoutResult>(res);
  if (!res.ok || !data.ok) {
    return {
      ok: false,
      assigned: false,
      status: 'PENDING',
      error: data.error || 'No matching paid exam record found.',
    };
  }
  return data;
}

export async function fetchMyExamPurchases(params: {
  orgId?: string;
  slug?: string;
  bearerToken?: string;
}): Promise<MyPurchasesResponse> {
  const qs = new URLSearchParams();
  if (params.orgId) qs.set('orgId', params.orgId);
  if (params.slug) qs.set('slug', params.slug);
  const headers: Record<string, string> = {};
  const token =
    params.bearerToken ||
    (params.orgId && params.orgId !== 'SALAR-ORG-00001' ? getTenantBearer(params.orgId, 'student') : '');
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  try {
    const res = await fetch(`/api/public/exam-store/my-purchases?${qs.toString()}`, {
      credentials: 'include',
      cache: 'no-store',
      headers,
    });
    const data = await parseJsonSafe<MyPurchasesResponse>(res);
    return {
      ok: Boolean(res.ok && data.ok),
      assignedExamIds: Array.isArray(data.assignedExamIds) ? data.assignedExamIds : [],
      payments: Array.isArray(data.payments) ? data.payments : [],
    };
  } catch {
    return { ok: false, assignedExamIds: [], payments: [] };
  }
}

export function buildAdminAuthHeaders(orgId?: string, adminGateToken?: string | null, firebaseIdToken?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  let bearer = adminGateToken && adminGateToken !== 'cookie-session' ? adminGateToken : '';
  if (!bearer && orgId && orgId !== 'SALAR-ORG-00001') {
    bearer = getTenantBearer(orgId, 'admin');
  }
  if (!bearer) {
    try {
      bearer = window.sessionStorage.getItem('salar_root_admin_bearer') || '';
    } catch {
      bearer = '';
    }
  }
  if (bearer) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  if (firebaseIdToken) {
    headers['x-firebase-id-token'] = firebaseIdToken;
  }
  return headers;
}

export async function fetchAdminExamOrders(params: {
  orgId: string;
  adminGateToken?: string | null;
  firebaseIdToken?: string;
}): Promise<PaymentRecord[]> {
  try {
    const res = await fetch(`/api/public/exam-store/admin/orders?orgId=${encodeURIComponent(params.orgId)}`, {
      credentials: 'include',
      cache: 'no-store',
      headers: buildAdminAuthHeaders(params.orgId, params.adminGateToken, params.firebaseIdToken),
    });
    if (!res.ok) return [];
    const data = await parseJsonSafe<{ ok: boolean; orders?: PaymentRecord[] }>(res);
    return Array.isArray(data.orders) ? data.orders : [];
  } catch {
    return [];
  }
}

export async function performAdminExamOrderAction(params: {
  orgId: string;
  paymentId: string;
  action: 'APPROVE' | 'REJECT' | 'REVOKE' | 'DELETE';
  reason?: string;
  verifierEmail?: string;
  adminGateToken?: string | null;
  firebaseIdToken?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const headers = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
    ...buildAdminAuthHeaders(params.orgId, params.adminGateToken, params.firebaseIdToken),
  };
  const res = await fetch('/api/public/exam-store/admin/orders/action', {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({
      orgId: params.orgId,
      paymentId: params.paymentId,
      action: params.action,
      reason: params.reason,
      verifierEmail: params.verifierEmail,
    }),
  });
  const data = await parseJsonSafe<{ ok: boolean; error?: string }>(res);
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error || 'Could not update exam order.' };
  }
  return { ok: true };
}

export function isExamPublicPaid(ex: { isPaid?: boolean; feeAmount?: number }): boolean {
  return Boolean(ex.isPaid) && Number(ex.feeAmount || 0) > 0;
}

export function saveUnlockedExamSession(examId: string, payload: { studentUid?: string; mobile?: string; utr?: string }) {
  try {
    const raw = window.localStorage.getItem('salar_unlocked_paid_exams') || '{}';
    const parsed = JSON.parse(raw) as Record<string, { studentUid?: string; mobile?: string; utr?: string; unlockedAt: string }>;
    parsed[examId] = { ...payload, unlockedAt: new Date().toISOString() };
    window.localStorage.setItem('salar_unlocked_paid_exams', JSON.stringify(parsed));
  } catch {
    // ignore storage errors
  }
}

export function getSavedUnlockedExamIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem('salar_unlocked_paid_exams') || '{}';
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return new Set(Object.keys(parsed));
  } catch {
    return new Set();
  }
}
