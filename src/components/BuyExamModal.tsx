import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  FileText,
  KeyRound,
  Lock,
  Play,
  Printer,
  QrCode,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import { formatCurrencyINR } from '../lib/portalService';
import {
  createRazorpayExamOrder,
  lookupPaidExamAccess,
  saveUnlockedExamSession,
  submitUpiExamCheckout,
  verifyRazorpayExamPayment,
  type ExamCheckoutResult,
  type ExamPaymentGatewayMeta,
  type PublicPaidExamCard,
} from '../lib/examStoreApi';
import type { Exam, ExamQuestion, PaymentRecord } from '../types/portal';

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
    };
  }
}

export interface BuyExamUnlockedPayload {
  exam: Exam;
  questions: ExamQuestion[];
  student: {
    id?: string;
    uid?: string;
    name?: string;
    rollNumber?: string;
    mobile?: string;
    email?: string;
    classLevel?: string;
  };
  payment?: PaymentRecord;
  token?: string;
}

interface BuyExamModalProps {
  isOpen: boolean;
  exam: PublicPaidExamCard | Exam | null;
  gateway: ExamPaymentGatewayMeta;
  orgId: string;
  portalSlug?: string;
  initialTab?: 'buy' | 'unlock';
  studentPrefill?: {
    uid?: string;
    name?: string;
    mobile?: string;
    email?: string;
    classLevel?: string;
  };
  onClose: () => void;
  onUnlocked?: (payload: BuyExamUnlockedPayload) => void;
}

function loadRazorpayScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (window.Razorpay) {
      resolve(true);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export const BuyExamModal: React.FC<BuyExamModalProps> = ({
  isOpen,
  exam,
  gateway,
  orgId,
  portalSlug,
  initialTab = 'buy',
  studentPrefill,
  onClose,
  onUnlocked,
}) => {
  const [tab, setTab] = useState<'buy' | 'unlock'>(initialTab);
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [classLevel, setClassLevel] = useState('Class 12th');
  const [collegeName, setCollegeName] = useState('');
  const [utr, setUtr] = useState('');

  const [unlockMobile, setUnlockMobile] = useState('');
  const [unlockUtr, setUnlockUtr] = useState('');

  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [rzpLoading, setRzpLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ExamCheckoutResult | null>(null);

  const feeAmount = Math.max(0, Number(exam?.feeAmount || 0));
  const hasUpi = Boolean(gateway.upiId?.trim());

  useEffect(() => {
    if (!isOpen) return;
    setTab(initialTab);
    setError('');
    setResult(null);
    setUtr('');
    setUnlockUtr('');
    setName(studentPrefill?.name || '');
    setMobile(studentPrefill?.mobile || '');
    setUnlockMobile(studentPrefill?.mobile || '');
    setEmail(studentPrefill?.email || '');
    setClassLevel(studentPrefill?.classLevel || exam?.classLevel || 'Class 12th');
  }, [isOpen, initialTab, studentPrefill?.name, studentPrefill?.mobile, studentPrefill?.email, studentPrefill?.classLevel, exam?.classLevel]);

  const upiDeepLink = useMemo(() => {
    if (!hasUpi || !exam || feeAmount <= 0) return '';
    const pa = encodeURIComponent(gateway.upiId.trim());
    const pn = encodeURIComponent((gateway.upiPayeeName || gateway.instituteName || 'Institute').slice(0, 50));
    const tn = encodeURIComponent(`Exam Fee - ${exam.code || exam.title}`.slice(0, 50));
    const am = encodeURIComponent(feeAmount.toFixed(2));
    return `upi://pay?pa=${pa}&pn=${pn}&am=${am}&cu=INR&tn=${tn}`;
  }, [hasUpi, gateway.upiId, gateway.upiPayeeName, gateway.instituteName, exam, feeAmount]);

  useEffect(() => {
    if (!isOpen || !upiDeepLink) {
      setQrDataUrl('');
      return;
    }
    let active = true;
    QRCode.toDataURL(upiDeepLink, { width: 220, margin: 1 })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [isOpen, upiDeepLink]);

  if (!isOpen) return null;

  const handleCopyUpi = () => {
    if (!gateway.upiId) return;
    navigator.clipboard?.writeText(gateway.upiId.trim()).catch(() => {});
    setCopiedUpi(true);
    setTimeout(() => setCopiedUpi(false), 2000);
  };

  const persistUnlockedSession = (resData: ExamCheckoutResult) => {
    if (resData.token && orgId && orgId !== 'SALAR-ORG-00001') {
      try {
        window.sessionStorage.setItem(`salar_tenant_bearer_${orgId}_student`, resData.token);
      } catch {
        // ignore storage errors
      }
    }
    if (resData.exam?.id && resData.assigned) {
      saveUnlockedExamSession(resData.exam.id, {
        studentUid: resData.student?.uid || resData.student?.id,
        mobile: resData.student?.mobile,
        utr: resData.payment?.utr,
      });
    }
  };

  const handleUpiSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!exam) return;
    setError('');

    const cleanName = name.trim();
    const digits = mobile.replace(/\D/g, '');
    const cleanUtr = utr.trim().toUpperCase();

    if (cleanName.length < 2) {
      setError('Please enter your full name.');
      return;
    }
    if (digits.length < 10) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }
    if (!/^[A-Z0-9_-]{6,40}$/.test(cleanUtr)) {
      setError('Enter a valid 6–40 character UTR / Transaction Reference ID from your UPI app.');
      return;
    }

    setSubmitting(true);
    try {
      const resData = await submitUpiExamCheckout({
        orgId,
        slug: portalSlug,
        examId: exam.id,
        name: cleanName,
        mobile: digits.slice(-10),
        email: email.trim(),
        classLevel,
        collegeName: collegeName.trim(),
        studentUid: studentPrefill?.uid,
        utr: cleanUtr,
      });
      if (!resData.ok) {
        setError(resData.error || 'Could not verify your payment submission.');
        return;
      }
      persistUnlockedSession(resData);
      setResult(resData);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRazorpayPay = async () => {
    if (!exam) return;
    setError('');

    const cleanName = name.trim();
    const digits = mobile.replace(/\D/g, '');
    if (cleanName.length < 2) {
      setError('Please enter your full name before clicking Pay Online.');
      return;
    }
    if (digits.length < 10) {
      setError('Please enter a valid 10-digit mobile number before paying online.');
      return;
    }

    setRzpLoading(true);
    try {
      const loaded = await loadRazorpayScript();
      if (!loaded || !window.Razorpay) {
        setError('Unable to load online payment checkout. Please use UPI QR & UTR below.');
        return;
      }
      const orderRes = await createRazorpayExamOrder({
        orgId,
        slug: portalSlug,
        examId: exam.id,
      });
      if (!orderRes.ok || !orderRes.orderId || !orderRes.keyId) {
        setError(orderRes.error || 'Online gateway unavailable. Please pay using UPI QR & UTR.');
        return;
      }

      const rzp = new window.Razorpay({
        key: orderRes.keyId,
        amount: orderRes.amountPaise,
        currency: orderRes.currency || 'INR',
        name: gateway.instituteName,
        description: orderRes.examTitle || exam.title,
        order_id: orderRes.orderId,
        prefill: {
          name: cleanName,
          contact: digits.slice(-10),
          email: email.trim() || undefined,
        },
        theme: { color: '#0032A0' },
        handler: async (resp: {
          razorpay_order_id: string;
          razorpay_payment_id: string;
          razorpay_signature: string;
        }) => {
          setSubmitting(true);
          try {
            const verifyRes = await verifyRazorpayExamPayment({
              orgId,
              slug: portalSlug,
              razorpay_order_id: resp.razorpay_order_id,
              razorpay_payment_id: resp.razorpay_payment_id,
              razorpay_signature: resp.razorpay_signature,
              name: cleanName,
              mobile: digits.slice(-10),
              email: email.trim(),
              classLevel,
              collegeName: collegeName.trim(),
              studentUid: studentPrefill?.uid,
            });
            if (!verifyRes.ok) {
              setError(verifyRes.error || 'Payment verification failed.');
              return;
            }
            persistUnlockedSession(verifyRes);
            setResult(verifyRes);
          } finally {
            setSubmitting(false);
          }
        },
      });
      rzp.open();
    } finally {
      setRzpLoading(false);
    }
  };

  const handleUnlockLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const digits = unlockMobile.replace(/\D/g, '');
    const cleanUtr = unlockUtr.trim().toUpperCase();
    if (digits.length < 10 || cleanUtr.length < 6) {
      setError('Enter your registered 10-digit mobile number and UTR / Payment ID.');
      return;
    }

    setSubmitting(true);
    try {
      const resData = await lookupPaidExamAccess({
        orgId,
        slug: portalSlug,
        examId: exam?.id,
        mobile: digits.slice(-10),
        utr: cleanUtr,
      });
      if (!resData.ok) {
        setError(resData.error || 'No matching purchase found.');
        return;
      }
      persistUnlockedSession(resData);
      setResult(resData);
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartExamNow = () => {
    if (!result?.exam || !onUnlocked) {
      onClose();
      return;
    }
    onUnlocked({
      exam: result.exam,
      questions: Array.isArray(result.questions) ? result.questions : [],
      student: result.student || { name: name.trim(), mobile: mobile.replace(/\D/g, '').slice(-10) },
      payment: result.payment,
      token: result.token,
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-white border border-[#E2E8F0] rounded-2xl w-full max-w-2xl overflow-hidden shadow-2xl my-auto">
        {/* Header */}
        <div className="bg-[#0032A0] text-white px-5 py-4 flex items-start justify-between gap-4 print:bg-[#0032A0]">
          <div className="min-w-0">
            <p className="text-[11px] font-mono uppercase tracking-wider text-blue-100">
              {gateway.instituteName} · No Login Required · Pay &amp; Start
            </p>
            <h2 className="font-display font-bold text-lg truncate">
              {result
                ? result.assigned
                  ? 'Exam Unlocked & Assigned'
                  : 'Payment Reference Received'
                : tab === 'unlock'
                ? 'Unlock Purchased Exam'
                : exam?.title || 'Buy Exam Access'}
            </h2>
            {exam && !result && (
              <div className="flex flex-wrap items-center gap-2 mt-1 text-xs font-mono text-blue-100">
                <span>{exam.code}</span>
                <span>·</span>
                <span>{exam.durationMinutes} min</span>
                <span>·</span>
                <span>{exam.questionCount || 0} Qs</span>
                <span>·</span>
                <span className="font-bold text-[#FFBE1B]">{formatCurrencyINR(feeAmount)}</span>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-blue-100 hover:text-white hover:bg-white/10 print:hidden"
            aria-label="Close checkout"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 max-h-[82vh] overflow-y-auto">
          {result ? (
            <div className="space-y-5">
              <div
                className={`rounded-xl border p-4 flex items-start gap-3 ${
                  result.assigned
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : result.status === 'REJECTED'
                    ? 'bg-red-50 border-red-200 text-red-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                {result.assigned ? (
                  <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <Clock className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
                )}
                <div className="space-y-1 text-xs">
                  <p className="font-display font-bold text-sm">
                    {result.assigned
                      ? 'Payment Confirmed — Ready to Start!'
                      : result.status === 'REJECTED'
                      ? 'Payment Could Not Be Verified'
                      : 'Pending Admin Verification'}
                  </p>
                  <p className="leading-relaxed">
                    {result.message ||
                      (result.assigned
                        ? 'This examination is now assigned to your profile. Keep your Mobile Number and UTR to re-open anytime.'
                        : 'Your UTR has been recorded. Admin will verify and unlock your exam shortly.')}
                  </p>
                </div>
              </div>

              {/* Printable Receipt */}
              <div className="bg-slate-50 border border-[#E2E8F0] rounded-xl p-4 space-y-3 text-xs">
                <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
                  <span className="font-mono font-bold text-[#0F172A] uppercase">Official Payment Receipt</span>
                  <span className="font-mono text-slate-500">
                    {(result.payment?.submissionDate || new Date().toISOString()).slice(0, 16).replace('T', ' ')}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <p className="text-[10px] font-mono text-slate-500 uppercase">Candidate</p>
                    <p className="font-bold text-[#0F172A]">{result.student?.name || result.payment?.studentName || name}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-mono text-slate-500 uppercase">Roll Number</p>
                    <p className="font-mono font-bold text-[#0032A0]">{result.student?.rollNumber || 'Assigned'}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-mono text-slate-500 uppercase">Exam</p>
                    <p className="font-semibold text-[#0F172A]">{result.exam?.title || result.payment?.itemTitle || exam?.title}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-mono text-slate-500 uppercase">Amount Paid</p>
                    <p className="font-mono font-bold text-emerald-700">
                      {formatCurrencyINR(Number(result.payment?.amount ?? feeAmount))}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] font-mono text-slate-500 uppercase">UTR / Payment ID</p>
                    <p className="font-mono font-bold text-[#0F172A]">{result.payment?.utr || utr || unlockUtr}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-mono text-slate-500 uppercase">Access Status</p>
                    <p className={`font-mono font-bold ${result.assigned ? 'text-emerald-700' : 'text-amber-700'}`}>
                      {result.assigned ? 'AUTO-ASSIGNED' : result.status}
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 print:hidden">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg text-slate-700 hover:bg-slate-50"
                >
                  <Printer className="w-4 h-4" />
                  Print Receipt
                </button>
                {result.assigned && result.exam && onUnlocked ? (
                  <button
                    type="button"
                    onClick={handleStartExamNow}
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg shadow-sm"
                  >
                    <Play className="w-4 h-4 fill-current" />
                    Start Exam Now
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-5 py-2.5 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a]"
                  >
                    Done
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Tabs */}
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => {
                    setTab('buy');
                    setError('');
                  }}
                  className={`py-2 text-xs font-semibold rounded-md transition-colors flex items-center justify-center gap-1.5 ${
                    tab === 'buy' ? 'bg-white text-[#0032A0] shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <QrCode className="w-3.5 h-3.5" />
                  Pay &amp; Buy Exam
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTab('unlock');
                    setError('');
                  }}
                  className={`py-2 text-xs font-semibold rounded-md transition-colors flex items-center justify-center gap-1.5 ${
                    tab === 'unlock' ? 'bg-white text-[#0032A0] shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  Already Paid? Unlock
                </button>
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 leading-relaxed">
                  {error}
                </div>
              )}

              {tab === 'buy' && exam ? (
                <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
                  {/* Left: QR & Payment Info */}
                  <div className="md:col-span-5 bg-slate-50 border border-[#E2E8F0] rounded-xl p-4 flex flex-col items-center text-center space-y-3">
                    <div className="w-full flex items-center justify-between text-xs font-mono">
                      <span className="text-slate-500">Exam Fee</span>
                      <span className="font-bold text-lg text-[#0032A0] tabular-nums">
                        {formatCurrencyINR(feeAmount)}
                      </span>
                    </div>

                    {qrDataUrl ? (
                      <img
                        src={qrDataUrl}
                        alt="UPI Payment QR Code"
                        className="w-44 h-44 rounded-lg border border-[#E2E8F0] bg-white p-1.5"
                      />
                    ) : (
                      <div className="w-44 h-44 rounded-lg border border-dashed border-slate-300 bg-white flex flex-col items-center justify-center p-3 text-xs text-slate-500">
                        <Lock className="w-6 h-6 text-slate-400 mb-2" />
                        <span>Institute UPI ID not set yet. Ask admin to add UPI ID in Settings.</span>
                      </div>
                    )}

                    {hasUpi && (
                      <div className="w-full space-y-2">
                        <div className="bg-white border border-[#E2E8F0] rounded-lg px-2.5 py-2 flex items-center justify-between gap-2">
                          <span className="font-mono text-[11px] font-bold text-[#0F172A] truncate">
                            {gateway.upiId}
                          </span>
                          <button
                            type="button"
                            onClick={handleCopyUpi}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0032A0] hover:underline shrink-0"
                          >
                            <Copy className="w-3 h-3" />
                            {copiedUpi ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                        <a
                          href={upiDeepLink}
                          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-white border border-[#0032A0] text-[#0032A0] hover:bg-blue-50 rounded-lg"
                        >
                          <Smartphone className="w-3.5 h-3.5" />
                          Open UPI App (GPay / PhonePe)
                        </a>
                      </div>
                    )}

                    {gateway.bankDetails && (
                      <p className="text-[11px] text-slate-500 leading-snug">{gateway.bankDetails}</p>
                    )}

                    <div className="w-full pt-2 border-t border-[#E2E8F0] flex items-center justify-center gap-1.5 text-[11px] text-emerald-700 font-semibold">
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                      {exam.autoAssignAfterPay !== false ? 'Instant Auto-Assign After Payment' : 'Verified by Institute Admin'}
                    </div>
                  </div>

                  {/* Right: Candidate Details + UTR or Razorpay */}
                  <form onSubmit={handleUpiSubmit} className="md:col-span-7 space-y-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Candidate Full Name <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g. Rohit Deshmukh"
                        className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Mobile Number <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="tel"
                          required
                          value={mobile}
                          onChange={(e) => setMobile(e.target.value)}
                          placeholder="10-digit WhatsApp number"
                          className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Email (Optional)</label>
                        <input
                          type="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="student@email.com"
                          className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Class / Batch</label>
                        <input
                          type="text"
                          value={classLevel}
                          onChange={(e) => setClassLevel(e.target.value)}
                          placeholder="e.g. Class 12th / GPAT"
                          className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">College (Optional)</label>
                        <input
                          type="text"
                          value={collegeName}
                          onChange={(e) => setCollegeName(e.target.value)}
                          placeholder="College / Institute"
                          className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                        />
                      </div>
                    </div>

                    {gateway.razorpayEnabled && gateway.razorpayKeyId && (
                      <div className="pt-1">
                        <button
                          type="button"
                          disabled={rzpLoading || submitting}
                          onClick={handleRazorpayPay}
                          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-60"
                        >
                          <CreditCard className="w-4 h-4" />
                          {rzpLoading ? 'Opening Gateway...' : `Pay ${formatCurrencyINR(feeAmount)} Online (Instant Verify)`}
                        </button>
                        <div className="relative flex items-center my-3">
                          <div className="flex-grow border-t border-slate-200" />
                          <span className="px-2 text-[10px] font-mono text-slate-400">OR PAY VIA UPI QR + UTR</span>
                          <div className="flex-grow border-t border-slate-200" />
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        UPI UTR / Transaction Reference No. <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        value={utr}
                        onChange={(e) => setUtr(e.target.value.toUpperCase())}
                        placeholder="e.g. 429384756123"
                        className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-emerald-500"
                      />
                      <p className="text-[11px] text-slate-500 mt-1">
                        Scan the QR to pay {formatCurrencyINR(feeAmount)}, then enter the 12-digit UTR number shown in your UPI receipt.
                      </p>
                    </div>

                    <button
                      type="submit"
                      disabled={submitting}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition-colors disabled:opacity-60"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      {submitting
                        ? 'Confirming Payment...'
                        : exam.autoAssignAfterPay !== false
                        ? `Confirm Payment & Unlock (${formatCurrencyINR(feeAmount)})`
                        : `Submit Payment Reference (${formatCurrencyINR(feeAmount)})`}
                    </button>
                  </form>
                </div>
              ) : (
                <form onSubmit={handleUnlockLookup} className="space-y-4 max-w-md mx-auto py-2">
                  <div className="text-center space-y-1">
                    <FileText className="w-7 h-7 text-[#0032A0] mx-auto" />
                    <p className="text-xs text-slate-600">
                      Enter the Mobile Number and UTR / Payment ID used while buying your exam to restore access instantly.
                    </p>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Registered Mobile Number</label>
                    <input
                      type="tel"
                      required
                      value={unlockMobile}
                      onChange={(e) => setUnlockMobile(e.target.value)}
                      placeholder="10-digit mobile number"
                      className="w-full px-3 py-2.5 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">UTR / Razorpay Payment ID</label>
                    <input
                      type="text"
                      required
                      value={unlockUtr}
                      onChange={(e) => setUnlockUtr(e.target.value.toUpperCase())}
                      placeholder="e.g. 429384756123"
                      className="w-full px-3 py-2.5 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-60"
                  >
                    <KeyRound className="w-4 h-4" />
                    {submitting ? 'Checking Purchase...' : 'Verify & Unlock Exam'}
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
