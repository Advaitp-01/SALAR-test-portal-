import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { doc as fsDoc, onSnapshot as fsOnSnapshot } from 'firebase/firestore';
import QRCode from 'qrcode';
import {
  ArrowLeft,
  Building,
  CheckCircle2,
  Copy,
  FileText,
  Layers,
  MessageSquarePlus,
  Printer,
  QrCode,
  ShieldCheck,
  Sparkles,
  Upload,
  Wallet,
  X,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import { salarApi } from '../../lib/salarApi';
import { formatCurrencyINR, uploadFileToServer } from '../../lib/portalService';
import type {
  BillingCycle,
  ClientPortalBillingSummary,
  LicensePlan,
  ManualPaymentMode,
  PaymentReceiptData,
  PlanCode,
  PublicManualPaymentInfo,
} from '../../types/salar';

interface ClientManualPayViewProps {
  onBackToPortal: (portalPath?: string) => void;
}

const PAID_CYCLES: Array<{ id: BillingCycle; label: string; sub: string }> = [
  { id: 'MONTHLY', label: 'Monthly', sub: '30 days' },
  { id: 'QUARTERLY', label: 'Quarterly', sub: '90 days' },
  { id: 'YEARLY', label: 'Yearly', sub: '365 days · Best value' },
];

export const ClientManualPayView: React.FC<ClientManualPayViewProps> = ({ onBackToPortal }) => {
  const [info, setInfo] = useState<PublicManualPaymentInfo | null>(null);
  const [billing, setBilling] = useState<ClientPortalBillingSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [checkoutTab, setCheckoutTab] = useState<'UPGRADE' | 'INVOICE'>('UPGRADE');
  const [selectedPlanCode, setSelectedPlanCode] = useState<PlanCode>('PRO');
  const [selectedCycle, setSelectedCycle] = useState<BillingCycle>('MONTHLY');
  const [generatedInvoiceId, setGeneratedInvoiceId] = useState('');
  const [generatingInvoice, setGeneratingInvoice] = useState(false);

  const [invoiceId, setInvoiceId] = useState('');
  const [paymentMode, setPaymentMode] = useState<ManualPaymentMode>('UPI');
  const [utrOrReference, setUtrOrReference] = useState('');
  const [payerName, setPayerName] = useState('');
  const [paidDate, setPaidDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [receiptUrl, setReceiptUrl] = useState('');
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [notes, setNotes] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [submittedRef, setSubmittedRef] = useState('');
  const [copiedField, setCopiedField] = useState('');
  const [qrSourceTab, setQrSourceTab] = useState<'DYNAMIC_UPI' | 'OWNER_UPLOADED'>('DYNAMIC_UPI');
  const [generatedQrDataUrl, setGeneratedQrDataUrl] = useState('');

  const [receipt, setReceipt] = useState<PaymentReceiptData | null>(null);
  const [supportSubject, setSupportSubject] = useState('');
  const [supportMessage, setSupportMessage] = useState('');
  const [supportSent, setSupportSent] = useState(false);
  const [sendingSupport, setSendingSupport] = useState(false);

  const userSelectedPlanRef = useRef(false);
  const initializedRef = useRef(false);

  const loadData = useCallback(async (background = false) => {
    try {
      const [payInfo, billingInfo] = await Promise.all([
        salarApi.getPublicManualPaymentInfo(),
        salarApi.getPublicPortalBilling().catch(() => null),
      ]);
      setInfo(payInfo);
      setBilling(billingInfo);
      const currentPayments = billingInfo?.payments || payInfo.recentPayments || [];
      setReceipt((prev) =>
        prev && !currentPayments.some((p) => p.id === prev.paymentId) ? null : prev
      );

      const plans = payInfo.licensePlans || [];
      if (!background || !userSelectedPlanRef.current) {
        if (payInfo.planCode && plans.some((p) => p.code === payInfo.planCode)) {
          setSelectedPlanCode(payInfo.planCode);
        } else if (plans.length > 0) {
          setSelectedPlanCode((plans.find((p) => p.code === 'PRO') || plans[0]).code);
        }

        if (payInfo.billingCycle === 'MONTHLY' || payInfo.billingCycle === 'QUARTERLY' || payInfo.billingCycle === 'YEARLY') {
          setSelectedCycle(payInfo.billingCycle);
        }

        if (payInfo.pendingInvoices.length > 0) {
          setInvoiceId((prev) =>
            prev && payInfo.pendingInvoices.some((inv) => inv.id === prev) ? prev : payInfo.pendingInvoices[0].id
          );
          if (!payInfo.isTrial) {
            setCheckoutTab('INVOICE');
          }
        } else {
          setCheckoutTab('UPGRADE');
        }
      }

      if (!initializedRef.current) {
        if (payInfo.manualGateway.acceptedModes.length > 0) {
          setPaymentMode(payInfo.manualGateway.acceptedModes[0]);
        }
        if (!payInfo.manualGateway.upiId && payInfo.manualGateway.qrCodeUrl) {
          setQrSourceTab('OWNER_UPLOADED');
        }
        initializedRef.current = true;
      }
    } catch (e: unknown) {
      if (!background) {
        setError(e instanceof Error ? e.message : 'Unable to load payment details.');
      }
    } finally {
      if (!background) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadData(false);
    const onSync = () => void loadData(true);
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadData(true);
      }
    }, 15000);
    window.addEventListener('salar:portal-sync', onSync);
    window.addEventListener('focus', onSync);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('salar:portal-sync', onSync);
      window.removeEventListener('focus', onSync);
    };
  }, [loadData]);

  // Real-time Firestore listener on portalPublicStates/{organizationId} for instant Owner -> Client checkout sync
  useEffect(() => {
    const orgId = info?.organizationId;
    if (!orgId) return;
    let unsub: (() => void) | null = null;
    let firstSnap = true;
    try {
      unsub = fsOnSnapshot(
        fsDoc(db, 'portalPublicStates', orgId),
        (snap) => {
          if (firstSnap) {
            firstSnap = false;
            return;
          }
          if (snap.exists()) {
            void loadData(true);
          }
        },
        () => {
          // Non-fatal: 15s polling continues
        }
      );
    } catch {
      // ignore offline
    }
    return () => {
      unsub?.();
    };
  }, [info?.organizationId, loadData]);

  const plans: LicensePlan[] = useMemo(() => info?.licensePlans || [], [info?.licensePlans]);
  const gstPercent = info?.defaultGstPercent ?? 18;

  const getPlanBasePrice = (plan: LicensePlan, cycle: BillingCycle) => {
    if (cycle === 'YEARLY') return plan.yearlyPrice;
    if (cycle === 'QUARTERLY') return plan.quarterlyPrice;
    return plan.monthlyPrice;
  };

  const selectedPlan = useMemo(
    () => plans.find((p) => p.code === selectedPlanCode) || plans[0],
    [plans, selectedPlanCode]
  );

  const activeOpenInvoice = useMemo(
    () => info?.pendingInvoices.find((inv) => inv.id === invoiceId) || info?.pendingInvoices[0],
    [info?.pendingInvoices, invoiceId]
  );

  const matchingPendingUpgradeInvoice = useMemo(() => {
    if (!info || !selectedPlan) return undefined;
    const base = getPlanBasePrice(selectedPlan, selectedCycle);
    const gst = Math.round((base * gstPercent) / 100);
    const total = base + gst;
    return info.pendingInvoices.find(
      (inv) =>
        (inv.id === generatedInvoiceId ||
          (inv.planCode === selectedPlan.code && inv.billingCycle === selectedCycle)) &&
        Math.abs((inv.balanceDue ?? inv.totalAmount) - total) < 1
    );
  }, [info, selectedPlan, selectedCycle, gstPercent, generatedInvoiceId]);

  const payableSummary = useMemo(() => {
    if (checkoutTab === 'INVOICE' && activeOpenInvoice) {
      const due =
        activeOpenInvoice.balanceDue ??
        Math.max(0, activeOpenInvoice.totalAmount - (activeOpenInvoice.paidAmount ?? 0));
      return {
        title: activeOpenInvoice.invoiceNumber,
        subtitle: activeOpenInvoice.description,
        subtotal: activeOpenInvoice.subtotal,
        gstAmount: activeOpenInvoice.gstAmount,
        totalAmount: due,
        referenceNote: activeOpenInvoice.invoiceNumber,
      };
    }
    if (selectedPlan) {
      const subtotal = getPlanBasePrice(selectedPlan, selectedCycle);
      const gstAmount = Math.round((subtotal * gstPercent) / 100);
      const totalAmount = subtotal + gstAmount;
      return {
        title: `${selectedPlan.name} (${selectedCycle})`,
        subtitle: matchingPendingUpgradeInvoice
          ? `Invoice ${matchingPendingUpgradeInvoice.invoiceNumber} · ${selectedPlan.studentLimit} students`
          : `${selectedPlan.studentLimit} students · ${selectedPlan.examLimit} exams`,
        subtotal,
        gstAmount,
        totalAmount,
        referenceNote:
          matchingPendingUpgradeInvoice?.invoiceNumber ||
          `${info?.organizationId || 'SALAR'}-${selectedPlan.code}-${selectedCycle}`,
      };
    }
    return {
      title: 'SALAR Plan Upgrade',
      subtitle: 'Select a subscription plan',
      subtotal: 0,
      gstAmount: 0,
      totalAmount: 0,
      referenceNote: info?.organizationId || 'SALAR-PAY',
    };
  }, [checkoutTab, activeOpenInvoice, selectedPlan, selectedCycle, gstPercent, matchingPendingUpgradeInvoice, info?.organizationId]);

  const upiDeepLink = useMemo(() => {
    if (!info?.manualGateway.upiId || payableSummary.totalAmount <= 0) return '';
    const pa = encodeURIComponent(info.manualGateway.upiId.trim());
    const pn = encodeURIComponent(info.manualGateway.upiDisplayName || 'SALAR Tech SaaS Platform');
    const am = payableSummary.totalAmount.toFixed(2);
    const tn = encodeURIComponent(payableSummary.referenceNote.slice(0, 60));
    return `upi://pay?pa=${pa}&pn=${pn}&am=${am}&cu=INR&tn=${tn}`;
  }, [info?.manualGateway.upiId, info?.manualGateway.upiDisplayName, payableSummary]);

  const qrContentString = useMemo(() => {
    if (upiDeepLink) return upiDeepLink;
    return `SALAR-CHECKOUT|ORG:${info?.organizationId || ''}|PLAN:${selectedPlan?.code || ''}|CYCLE:${selectedCycle}|AMT:${payableSummary.totalAmount}|CUR:INR|REF:${payableSummary.referenceNote}`;
  }, [upiDeepLink, info?.organizationId, selectedPlan?.code, selectedCycle, payableSummary.totalAmount, payableSummary.referenceNote]);

  useEffect(() => {
    let cancelled = false;
    if (!qrContentString) {
      setGeneratedQrDataUrl('');
      return;
    }
    QRCode.toDataURL(qrContentString, {
      width: 220,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#0F172A', light: '#FFFFFF' },
    })
      .then((url) => {
        if (!cancelled) setGeneratedQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setGeneratedQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [qrContentString]);

  const handleCopy = async (label: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedField(label);
      setTimeout(() => setCopiedField(''), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleUploadReceipt = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingReceipt(true);
    setError('');
    try {
      const res = await uploadFileToServer(file);
      setReceiptUrl(res.url);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to upload receipt proof.');
    } finally {
      setUploadingReceipt(false);
    }
  };

  const handleGenerateUpgradeInvoice = async () => {
    if (!info || !selectedPlan) return;
    setError('');
    setNotice('');
    setGeneratingInvoice(true);
    try {
      const res = await salarApi.createUpgradeCheckoutInvoice({
        organizationId: info.organizationId,
        planCode: selectedPlan.code,
        billingCycle: selectedCycle,
      });
      setGeneratedInvoiceId(res.invoice.id);
      setInvoiceId(res.invoice.id);
      setNotice(
        res.reused
          ? `Using existing open invoice ${res.invoice.invoiceNumber} (${formatCurrencyINR(res.invoice.totalAmount)} incl. GST). Scan the QR and submit your UTR below.`
          : `Generated GST invoice ${res.invoice.invoiceNumber} for ${res.plan.name} (${selectedCycle}) — ${formatCurrencyINR(res.invoice.totalAmount)}.`
      );
      await loadData();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to generate upgrade invoice.');
    } finally {
      setGeneratingInvoice(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!info) return;
    setError('');
    setNotice('');
    setSubmitting(true);
    try {
      const targetInvoiceId =
        checkoutTab === 'INVOICE'
          ? invoiceId || activeOpenInvoice?.id
          : matchingPendingUpgradeInvoice?.id;

      const res = await salarApi.submitClientManualPayment({
        organizationId: info.organizationId,
        invoiceId: targetInvoiceId || undefined,
        planCode: targetInvoiceId ? undefined : selectedPlan?.code,
        billingCycle: targetInvoiceId ? undefined : selectedCycle,
        paymentMode,
        utrOrReference: utrOrReference.trim(),
        payerName: payerName.trim() || undefined,
        paidDate,
        receiptUrl: receiptUrl.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      setSubmittedRef(res.payment.gatewayPaymentId);
      setUtrOrReference('');
      setNotes('');
      await loadData();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Submission failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenReceipt = async (paymentId: string) => {
    if (!info) return;
    try {
      const res = await salarApi.getPublicPaymentReceipt(paymentId, info.organizationId);
      setReceipt(res.receipt);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Unable to fetch receipt.');
    }
  };

  const handleSendInquiry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!info || !supportSubject.trim() || !supportMessage.trim()) return;
    setSendingSupport(true);
    setError('');
    try {
      await salarApi.submitSupportTicket({
        organizationId: info.organizationId,
        submittedByName: info.instituteName,
        category: 'BILLING',
        priority: 'HIGH',
        subject: supportSubject.trim(),
        message: supportMessage.trim(),
      });
      setSupportSubject('');
      setSupportMessage('');
      setSupportSent(true);
      await loadData();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to submit inquiry.');
    } finally {
      setSendingSupport(false);
    }
  };

  const paymentHistory = billing?.payments || info?.recentPayments || [];
  const hasOwnerUploadedQr = Boolean(info?.manualGateway.qrCodeUrl);
  const hasUpiId = Boolean(info?.manualGateway.upiId);
  const showUploadedQr = hasOwnerUploadedQr && (qrSourceTab === 'OWNER_UPLOADED' || (!hasUpiId && qrSourceTab !== 'DYNAMIC_UPI'));

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
      <header className="bg-white border-b border-[#E2E8F0] h-16 px-4 sm:px-8 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onBackToPortal(info?.portalPath)}
          className="inline-flex items-center gap-2 text-xs sm:text-sm font-medium text-slate-600 hover:text-[#0F172A] shrink-0 min-h-[38px]"
        >
          <ArrowLeft className="w-4 h-4 shrink-0" />
          Back to portal
        </button>
        <div className="text-[11px] sm:text-xs font-mono font-semibold text-slate-600 uppercase truncate text-right">
          SALAR TECH · BILLING &amp; PLAN CHECKOUT
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-8 space-y-6">
        {loading ? (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-8 text-center text-xs font-mono text-slate-500">
            Loading SALAR Tech plans, pricing, and payment QR...
          </div>
        ) : !info ? (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-8 text-center text-sm text-red-600">
            {error || 'Payment details unavailable.'}
          </div>
        ) : !info.enabled ? (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-8 text-center text-sm text-slate-600">
            Manual Payment Gateway is currently unavailable for this account.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left: Live Payment QR, Payable Breakdown, UPI & Bank Info */}
              <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-5">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-[11px] font-mono text-[#0032A0] font-semibold">
                      {info.organizationId} · {info.planCode || 'PRO'} ({info.billingCycle || 'MONTHLY'})
                    </p>
                    {info.isTrial && (
                      <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-[10px] font-mono font-bold text-[#0032A0]">
                        TRIAL PORTAL
                      </span>
                    )}
                  </div>
                  <h1 className="font-display font-bold text-lg text-[#0F172A] mt-0.5">{info.instituteName}</h1>
                  <p className="text-xs text-slate-500 mt-1">{info.manualGateway.paymentInstructions}</p>
                </div>

                {/* Live Payable Summary Box */}
                <div className="p-4 rounded-xl bg-slate-900 text-white space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[10px] font-mono uppercase tracking-wider text-slate-300">
                        {checkoutTab === 'INVOICE' ? 'Active Invoice Total' : 'Selected Plan Payable'}
                      </p>
                      <p className="font-display font-bold text-sm truncate">{payableSummary.title}</p>
                      <p className="text-[11px] text-slate-300 truncate">{payableSummary.subtitle}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-display font-bold text-2xl tabular-nums text-[#FFBE1B]">
                        {formatCurrencyINR(payableSummary.totalAmount)}
                      </p>
                      <button
                        type="button"
                        onClick={() => handleCopy('amount', String(payableSummary.totalAmount))}
                        className="text-[10px] font-mono text-slate-300 hover:text-white underline"
                      >
                        {copiedField === 'amount' ? 'Amount copied' : 'Copy exact amount'}
                      </button>
                    </div>
                  </div>
                  <div className="pt-2 border-t border-white/15 flex items-center justify-between text-[11px] font-mono text-slate-300">
                    <span>Base: {formatCurrencyINR(payableSummary.subtotal)}</span>
                    <span>
                      GST ({gstPercent}%): {formatCurrencyINR(payableSummary.gstAmount)}
                    </span>
                  </div>
                </div>

                {/* Live Payment QR Box (Always Rendered) */}
                <div className="p-4 rounded-xl bg-slate-50 border border-[#E2E8F0] text-center space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono font-bold text-[#0032A0] flex items-center gap-1.5">
                      <QrCode className="w-3.5 h-3.5" />
                      {hasUpiId ? 'SCAN & PAY VIA UPI QR' : 'SALAR PAYMENT QR CODE'}
                    </span>
                    {hasOwnerUploadedQr && (
                      <div className="inline-flex rounded-md border border-[#E2E8F0] bg-white p-0.5 text-[10px] font-mono">
                        <button
                          type="button"
                          onClick={() => setQrSourceTab('DYNAMIC_UPI')}
                          className={`px-2 py-0.5 rounded ${
                            !showUploadedQr ? 'bg-[#0032A0] text-white font-semibold' : 'text-slate-600'
                          }`}
                        >
                          {hasUpiId ? 'Amount QR' : 'Order QR'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setQrSourceTab('OWNER_UPLOADED')}
                          className={`px-2 py-0.5 rounded ${
                            showUploadedQr ? 'bg-[#0032A0] text-white font-semibold' : 'text-slate-600'
                          }`}
                        >
                          Owner QR
                        </button>
                      </div>
                    )}
                  </div>

                  {showUploadedQr && info.manualGateway.qrCodeUrl ? (
                    <img
                      src={info.manualGateway.qrCodeUrl}
                      alt="Owner Payment QR Code"
                      className="w-48 h-48 object-contain mx-auto bg-white p-2 rounded-lg border border-[#E2E8F0]"
                    />
                  ) : generatedQrDataUrl ? (
                    <img
                      src={generatedQrDataUrl}
                      alt={`Payment QR for ${payableSummary.title}`}
                      className="w-48 h-48 object-contain mx-auto bg-white p-2 rounded-lg border border-[#E2E8F0]"
                    />
                  ) : (
                    <div className="w-48 h-48 mx-auto bg-white rounded-lg border border-[#E2E8F0] flex items-center justify-center text-xs font-mono text-slate-400">
                      Generating QR...
                    </div>
                  )}

                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-[#0F172A]">
                      {info.manualGateway.upiDisplayName || info.manualGateway.bankAccountName || 'SALAR Tech SaaS Platform'}
                    </p>
                    {hasUpiId ? (
                      <p className="text-[11px] font-mono text-emerald-700">
                        Amount pre-filled: {formatCurrencyINR(payableSummary.totalAmount)} · Ref: {payableSummary.referenceNote}
                      </p>
                    ) : (
                      <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                        Direct UPI VPA not yet configured by Platform Owner. Pay to beneficiary{' '}
                        <strong>{info.manualGateway.bankAccountName || 'SALAR Tech Solutions'}</strong> or ask Owner to add UPI/QR in Billing Settings, then submit your UTR on the right.
                      </p>
                    )}
                  </div>
                </div>

                {info.manualGateway.upiId && (
                  <div className="p-3.5 rounded-lg bg-slate-50 border border-[#E2E8F0] flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] font-mono text-slate-500 flex items-center gap-1">
                        <QrCode className="w-3 h-3 text-[#0032A0]" />
                        UPI ID (VPA)
                      </p>
                      <p className="font-mono text-xs font-bold text-[#0F172A] truncate">{info.manualGateway.upiId}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy('upi', info.manualGateway.upiId)}
                      className="px-2.5 py-1 text-xs font-semibold bg-white border border-[#E2E8F0] rounded hover:bg-slate-100"
                    >
                      {copiedField === 'upi' ? 'Copied' : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                )}

                {info.manualGateway.accountNumber && (
                  <div className="p-4 rounded-lg bg-slate-50 border border-[#E2E8F0] space-y-1.5 text-xs">
                    <p className="font-mono font-semibold text-[#0032A0] flex items-center gap-1.5 mb-2">
                      <Building className="w-3.5 h-3.5" />
                      BANK ACCOUNT DETAILS
                    </p>
                    <p>
                      <span className="text-slate-500">Beneficiary:</span>{' '}
                      <strong className="text-[#0F172A]">{info.manualGateway.bankAccountName}</strong>
                    </p>
                    {info.manualGateway.bankName && (
                      <p>
                        <span className="text-slate-500">Bank:</span> {info.manualGateway.bankName}{' '}
                        {info.manualGateway.branchName ? `(${info.manualGateway.branchName})` : ''}
                      </p>
                    )}
                    <p className="font-mono">
                      <span className="text-slate-500 font-sans">A/C No:</span>{' '}
                      <strong>{info.manualGateway.accountNumber}</strong>
                    </p>
                    <p className="font-mono">
                      <span className="text-slate-500 font-sans">IFSC:</span>{' '}
                      <strong>{info.manualGateway.ifscCode}</strong>
                    </p>
                  </div>
                )}
              </div>

              {/* Right: Plan Selection + Pricing + UTR Submission */}
              <div className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-6">
                {submittedRef ? (
                  <div className="py-8 text-center space-y-3">
                    <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
                    <h2 className="font-display font-bold text-lg text-[#0F172A]">
                      Payment Proof Submitted for Verification
                    </h2>
                    <p className="text-xs text-slate-600 max-w-md mx-auto">
                      Reference <strong className="font-mono text-[#0F172A]">{submittedRef}</strong> has been sent to the SALAR Tech billing verification queue. Your portal will automatically upgrade as soon as the Platform Owner verifies it.
                    </p>
                    <button
                      type="button"
                      onClick={() => setSubmittedRef('')}
                      className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50"
                    >
                      Submit Another Payment Proof
                    </button>
                  </div>
                ) : (
                  <div className="space-y-5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#E2E8F0] pb-3">
                      <div className="flex items-center gap-2">
                        <Wallet className="w-4 h-4 text-[#0032A0]" />
                        <h2 className="font-display font-bold text-base text-[#0F172A]">
                          {info.isTrial
                            ? 'Select Plan, Pay QR & Upgrade Trial Portal'
                            : 'Select Plan or Pay Open Invoice'}
                        </h2>
                      </div>

                      {info.pendingInvoices.length > 0 && (
                        <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-slate-50 p-1 self-start sm:self-auto">
                          <button
                            type="button"
                            onClick={() => {
                              userSelectedPlanRef.current = true;
                              setCheckoutTab('UPGRADE');
                            }}
                            className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                              checkoutTab === 'UPGRADE' ? 'bg-[#0032A0] text-white' : 'text-slate-600 hover:text-[#0F172A]'
                            }`}
                          >
                            Select Plan &amp; Prices
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              userSelectedPlanRef.current = true;
                              setCheckoutTab('INVOICE');
                            }}
                            className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                              checkoutTab === 'INVOICE' ? 'bg-[#0032A0] text-white' : 'text-slate-600 hover:text-[#0F172A]'
                            }`}
                          >
                            Open Invoices ({info.pendingInvoices.length})
                          </button>
                        </div>
                      )}
                    </div>

                    {info.isTrial && (
                      <div className="p-3.5 rounded-xl bg-blue-50/70 border border-blue-200 text-xs text-slate-700 space-y-1">
                        <p className="font-semibold text-[#0032A0]">
                          {info.instituteName} is currently on a {info.planCode || 'PRO'} Trial Plan
                          {info.expirationDate ? ` (valid until ${info.expirationDate.slice(0, 10)})` : ''}.
                        </p>
                        <p>
                          Choose your paid plan and billing cycle below. The Payment QR on the left updates with the exact GST-inclusive amount automatically.
                        </p>
                      </div>
                    )}

                    {error && (
                      <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{error}</div>
                    )}
                    {notice && (
                      <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">{notice}</div>
                    )}

                    {checkoutTab === 'UPGRADE' && plans.length > 0 && (
                      <div className="space-y-4">
                        {/* Billing Cycle Selector */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                            <Layers className="w-3.5 h-3.5 text-[#0032A0]" />
                            1. Choose Billing Cycle
                          </span>
                          <div className="grid grid-cols-3 gap-1.5 bg-slate-50 p-1 rounded-lg border border-[#E2E8F0]">
                            {PAID_CYCLES.map((cycle) => (
                              <button
                                key={cycle.id}
                                type="button"
                                onClick={() => {
                                  userSelectedPlanRef.current = true;
                                  setSelectedCycle(cycle.id);
                                }}
                                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                                  selectedCycle === cycle.id
                                    ? 'bg-[#0032A0] text-white'
                                    : 'text-slate-700 hover:bg-white'
                                }`}
                              >
                                <div>{cycle.label}</div>
                                <div
                                  className={`text-[10px] font-mono ${
                                    selectedCycle === cycle.id ? 'text-blue-100' : 'text-slate-400'
                                  }`}
                                >
                                  {cycle.sub}
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Plan Cards */}
                        <div className="space-y-2">
                          <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                            <Sparkles className="w-3.5 h-3.5 text-[#0032A0]" />
                            2. Select Subscription Plan
                          </span>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            {plans.map((plan) => {
                              const base = getPlanBasePrice(plan, selectedCycle);
                              const gst = Math.round((base * gstPercent) / 100);
                              const total = base + gst;
                              const isSelected = selectedPlan?.code === plan.code;
                              const isCurrentTier = info.planCode === plan.code;
                              return (
                                <button
                                  key={plan.id}
                                  type="button"
                                  onClick={() => {
                                    userSelectedPlanRef.current = true;
                                    setSelectedPlanCode(plan.code);
                                  }}
                                  className={`text-left p-3.5 rounded-xl border transition-all flex flex-col justify-between gap-2 ${
                                    isSelected
                                      ? 'border-[#0032A0] bg-blue-50/50 ring-2 ring-[#0032A0]/15'
                                      : 'border-[#E2E8F0] bg-white hover:border-slate-300'
                                  }`}
                                >
                                  <div className="space-y-1">
                                    <div className="flex items-center justify-between gap-1">
                                      <span className="text-[11px] font-mono font-bold text-[#0032A0]">{plan.code}</span>
                                      {isCurrentTier && (
                                        <span className="text-[9px] font-mono font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                          CURRENT
                                        </span>
                                      )}
                                    </div>
                                    <p className="font-display font-bold text-sm text-[#0F172A]">{plan.name}</p>
                                    <p className="font-display font-bold text-lg text-[#0F172A] tabular-nums">
                                      {formatCurrencyINR(total)}
                                    </p>
                                    <p className="text-[10px] font-mono text-slate-500">
                                      {formatCurrencyINR(base)} + {gstPercent}% GST
                                    </p>
                                  </div>

                                  <div className="pt-2 border-t border-slate-200/70 space-y-1 text-[11px] text-slate-600">
                                    <p className="font-mono text-[#0F172A]">
                                      {plan.studentLimit} students · {plan.examLimit} exams
                                    </p>
                                    <p className="font-mono text-slate-500">
                                      {Math.round(plan.storageLimitMb / 1024)} GB cloud storage
                                    </p>
                                    {plan.features.slice(0, 2).map((feat) => (
                                      <p key={feat} className="truncate text-[10px] text-slate-500">
                                        • {feat}
                                      </p>
                                    ))}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Generate Official Invoice Action */}
                        <div className="p-3 rounded-lg bg-slate-50 border border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="text-xs">
                            <p className="font-semibold text-[#0F172A]">
                              Selected: {payableSummary.title} — {formatCurrencyINR(payableSummary.totalAmount)}
                            </p>
                            <p className="text-[11px] text-slate-500 font-mono">
                              {matchingPendingUpgradeInvoice
                                ? `Open Invoice Ready: ${matchingPendingUpgradeInvoice.invoiceNumber}`
                                : 'Generate an official GST invoice before paying or submit UTR directly below.'}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={generatingInvoice || !selectedPlan}
                            onClick={handleGenerateUpgradeInvoice}
                            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-white border border-[#0032A0] text-[#0032A0] rounded-lg hover:bg-blue-50 disabled:opacity-60 shrink-0"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            {generatingInvoice
                              ? 'Creating Invoice...'
                              : matchingPendingUpgradeInvoice
                              ? 'Invoice Ready'
                              : 'Generate GST Invoice'}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Payment Proof Submission Form (Always Accessible!) */}
                    <form onSubmit={handleSubmit} className="space-y-4 pt-2 border-t border-[#E2E8F0]">
                      <div className="flex items-center justify-between">
                        <h3 className="font-display font-bold text-sm text-[#0F172A] flex items-center gap-1.5">
                          <ShieldCheck className="w-4 h-4 text-[#0032A0]" />
                          3. Pay via QR / Bank &amp; Submit UTR Proof
                        </h3>
                        <span className="text-xs font-mono font-bold text-[#0032A0]">
                          {formatCurrencyINR(payableSummary.totalAmount)}
                        </span>
                      </div>

                      {checkoutTab === 'INVOICE' && info.pendingInvoices.length > 0 && (
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">Select Open Invoice</label>
                          <select
                            required
                            value={invoiceId}
                            onChange={(e) => setInvoiceId(e.target.value)}
                            className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                          >
                            {info.pendingInvoices.map((inv) => {
                              const due = inv.balanceDue ?? inv.totalAmount - (inv.paidAmount ?? 0);
                              return (
                                <option key={inv.id} value={inv.id}>
                                  {inv.invoiceNumber} — Due {formatCurrencyINR(due)} of {formatCurrencyINR(inv.totalAmount)} ({inv.description})
                                </option>
                              );
                            })}
                          </select>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Mode</label>
                          <select
                            value={paymentMode}
                            onChange={(e) => setPaymentMode(e.target.value as ManualPaymentMode)}
                            className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                          >
                            {info.manualGateway.acceptedModes.map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Date</label>
                          <input
                            type="date"
                            required
                            value={paidDate}
                            onChange={(e) => setPaidDate(e.target.value)}
                            className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            UTR / Transaction Reference *
                          </label>
                          <input
                            type="text"
                            required
                            minLength={4}
                            value={utrOrReference}
                            onChange={(e) => setUtrOrReference(e.target.value)}
                            placeholder="12-digit UPI UTR / Bank Ref"
                            className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">Sender / Payer Name</label>
                          <input
                            type="text"
                            value={payerName}
                            onChange={(e) => setPayerName(e.target.value)}
                            placeholder="Name on bank / UPI account"
                            className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Payment Screenshot / Receipt {info.manualGateway.requireReceiptUpload ? '*' : '(Optional)'}
                        </label>
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                          <input
                            type="text"
                            required={info.manualGateway.requireReceiptUpload}
                            value={receiptUrl}
                            onChange={(e) => setReceiptUrl(e.target.value)}
                            placeholder="Upload receipt image or PDF"
                            className="flex-1 px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
                          />
                          <label className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg cursor-pointer hover:bg-slate-50 shrink-0 min-h-[38px]">
                            <Upload className="w-3.5 h-3.5 text-[#0032A0]" />
                            {uploadingReceipt ? 'Uploading...' : 'Upload'}
                            <input type="file" accept="image/*,.pdf" onChange={handleUploadReceipt} className="hidden" />
                          </label>
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Notes (Optional)</label>
                        <input
                          type="text"
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                          placeholder="Any billing remarks"
                          className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={submitting}
                        className="w-full py-2.5 px-4 bg-[#0032A0] hover:bg-[#00257a] text-white text-sm font-semibold rounded-lg disabled:opacity-60"
                      >
                        {submitting
                          ? 'Submitting Proof...'
                          : `Submit ${formatCurrencyINR(payableSummary.totalAmount)} Payment Proof for Verification`}
                      </button>
                    </form>
                  </div>
                )}

                {/* Billing Support Inquiry */}
                <form onSubmit={handleSendInquiry} className="pt-4 border-t border-[#E2E8F0] space-y-2.5">
                  <p className="text-xs font-semibold text-[#0F172A] flex items-center gap-1.5">
                    <MessageSquarePlus className="w-3.5 h-3.5 text-[#0032A0]" />
                    Message Platform Owner (Renewal / Billing Help)
                  </p>
                  {supportSent && (
                    <p className="text-xs text-emerald-700 font-medium">
                      Inquiry delivered to SALAR Tech Platform Owner.
                    </p>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      value={supportSubject}
                      onChange={(e) => setSupportSubject(e.target.value)}
                      placeholder="Subject (e.g. Renew / Upgrade Plan)"
                      className="px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg"
                    />
                    <input
                      type="text"
                      required
                      value={supportMessage}
                      onChange={(e) => setSupportMessage(e.target.value)}
                      placeholder="Short message or inquiry details..."
                      className="px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={sendingSupport}
                      className="px-3.5 py-1.5 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-60"
                    >
                      {sendingSupport ? 'Sending...' : 'Send Billing Inquiry'}
                    </button>
                  </div>
                </form>
              </div>
            </div>

            {/* Payment History & Receipts */}
            {paymentHistory.length > 0 && (
              <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#E2E8F0] font-display font-bold text-sm text-[#0F172A]">
                  Recent Payment History &amp; Receipts
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-[#E2E8F0] font-mono text-[11px] text-slate-500 uppercase">
                        <th className="py-2.5 px-4">Reference / UTR</th>
                        <th className="py-2.5 px-4">Date</th>
                        <th className="py-2.5 px-4">Amount</th>
                        <th className="py-2.5 px-4">Source</th>
                        <th className="py-2.5 px-4">Status</th>
                        <th className="py-2.5 px-4 text-right">Receipt</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paymentHistory.map((p) => (
                        <tr key={p.id}>
                          <td className="py-2.5 px-4 font-mono">
                            <div className="font-semibold text-[#0F172A]">{p.gatewayPaymentId}</div>
                            <div className="text-[11px] text-slate-500">{p.utrOrReference || '—'}</div>
                          </td>
                          <td className="py-2.5 px-4 font-mono text-slate-500">{(p.paidDate || p.createdAt).slice(0, 10)}</td>
                          <td className="py-2.5 px-4 font-mono font-bold">{formatCurrencyINR(p.amount)}</td>
                          <td className="py-2.5 px-4 font-mono text-[11px]">{p.verificationSource || 'CLIENT_SUBMITTED'}</td>
                          <td className="py-2.5 px-4 font-mono font-semibold">{p.status}</td>
                          <td className="py-2.5 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => handleOpenReceipt(p.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#E2E8F0] rounded hover:bg-slate-50 font-semibold text-[#0032A0]"
                            >
                              <Printer className="w-3 h-3" />
                              View Receipt
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </main>

      {receipt && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-lg p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <p className="text-[11px] font-mono text-[#0032A0] font-bold">{receipt.platformName}</p>
                <h3 className="font-display font-bold text-lg text-[#0F172A]">Payment Receipt</h3>
                <p className="text-xs font-mono text-slate-500">
                  {receipt.receiptNumber} · Invoice {receipt.invoiceNumber}
                </p>
              </div>
              <button type="button" onClick={() => setReceipt(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs font-mono">
              <div>
                <p className="text-slate-500">Amount</p>
                <p className="font-bold text-base text-[#0F172A]">{formatCurrencyINR(receipt.amount)}</p>
              </div>
              <div>
                <p className="text-slate-500">Status</p>
                <p className="font-bold text-base text-emerald-700">{receipt.status}</p>
              </div>
              <div>
                <p className="text-slate-500">Mode</p>
                <p className="font-semibold">{receipt.paymentMode}</p>
              </div>
              <div>
                <p className="text-slate-500">UTR</p>
                <p className="font-semibold">{receipt.utrOrReference}</p>
              </div>
              <div className="col-span-2">
                <p className="text-slate-500">Verification Source</p>
                <p className="font-semibold text-[#0032A0]">{receipt.verificationLabel}</p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
              >
                <Printer className="w-3.5 h-3.5" />
                Print
              </button>
              <button
                type="button"
                onClick={() => setReceipt(null)}
                className="px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
