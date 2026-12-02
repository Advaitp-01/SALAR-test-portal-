import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  FileText,
  Plus,
  Printer,
  QrCode,
  Receipt,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import { salarApi } from '../../lib/salarApi';
import { formatCurrencyINR, uploadFileToServer } from '../../lib/portalService';
import type {
  ManualPaymentGatewayConfig,
  ManualPaymentMode,
  OwnerBootstrapData,
  PaymentReceiptData,
  SaasPaymentRecord,
  SubscriptionInvoice,
} from '../../types/salar';

interface OwnerBillingViewProps {
  mode: 'billing' | 'payments';
  data: OwnerBootstrapData;
  onRefresh: () => Promise<void>;
}

const ALL_MODES: Array<{ id: ManualPaymentMode; label: string }> = [
  { id: 'UPI', label: 'UPI / QR' },
  { id: 'NEFT_IMPS_RTGS', label: 'NEFT / IMPS / RTGS' },
  { id: 'BANK_TRANSFER', label: 'Bank Transfer' },
  { id: 'CHEQUE', label: 'Cheque / DD' },
  { id: 'CASH', label: 'Cash Receipt' },
];

export const OwnerBillingView: React.FC<OwnerBillingViewProps> = ({ mode, data, onRefresh }) => {
  const [invOrgId, setInvOrgId] = useState(data.organizations[0]?.id || '');
  const [subtotal, setSubtotal] = useState('4999');
  const [desc, setDesc] = useState('PRO Subscription Renewal + Add-on Capacity');

  // Manual Gateway Config State (collapsed by default so Payment Ledger Edit/Delete is immediately visible)
  const [mgConfig, setMgConfig] = useState<ManualPaymentGatewayConfig>(data.systemSettings.manualGateway);
  const [uploadingQr, setUploadingQr] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);

  // Record Manual Payment Modal (supports existing open invoice OR direct org payment + partial amount + explicit status)
  const [manualModalInvoice, setManualModalInvoice] = useState<SubscriptionInvoice | null>(null);
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualTargetType, setManualTargetType] = useState<'INVOICE' | 'DIRECT_ORG'>('INVOICE');
  const [selectedInvoiceId, setSelectedInvoiceId] = useState('');
  const [manualOrgId, setManualOrgId] = useState(data.organizations[0]?.id || '');
  const [manualAmount, setManualAmount] = useState('');
  const [manualStatus, setManualStatus] = useState<SaasPaymentRecord['status']>('VERIFIED');
  const [paymentMode, setPaymentMode] = useState<ManualPaymentMode>('UPI');
  const [utrOrReference, setUtrOrReference] = useState('');
  const [payerName, setPayerName] = useState('');
  const [paidDate, setPaidDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [receiptUrl, setReceiptUrl] = useState('');
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [paymentNotes, setPaymentNotes] = useState('');
  const [extendSubscriptionOnPay, setExtendSubscriptionOnPay] = useState(true);

  // Edit Existing Payment Modal
  const [editPayment, setEditPayment] = useState<SaasPaymentRecord | null>(null);
  const [editPayStatus, setEditPayStatus] = useState<SaasPaymentRecord['status']>('VERIFIED');
  const [editPayMode, setEditPayMode] = useState<ManualPaymentMode>('UPI');
  const [editPayAmount, setEditPayAmount] = useState('');
  const [editPayUtr, setEditPayUtr] = useState('');
  const [editPayDate, setEditPayDate] = useState('');
  const [editPayPayer, setEditPayPayer] = useState('');
  const [editPayReceiptUrl, setEditPayReceiptUrl] = useState('');
  const [uploadingEditReceipt, setUploadingEditReceipt] = useState(false);
  const [editPayNotes, setEditPayNotes] = useState('');
  const [editPayReason, setEditPayReason] = useState('');
  const [editRecalcValidity, setEditRecalcValidity] = useState(true);

  // Delete Payment Confirmation Modal
  const [deleteTarget, setDeleteTarget] = useState<SaasPaymentRecord | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteRecalcValidity, setDeleteRecalcValidity] = useState(false);

  // Edit Existing Invoice Modal
  const [editInvoice, setEditInvoice] = useState<SubscriptionInvoice | null>(null);
  const [editInvSubtotal, setEditInvSubtotal] = useState('');
  const [editInvGstPercent, setEditInvGstPercent] = useState('18');
  const [editInvDueDate, setEditInvDueDate] = useState('');
  const [editInvDesc, setEditInvDesc] = useState('');
  const [editInvStatus, setEditInvStatus] = useState<SubscriptionInvoice['status']>('PENDING');

  // Delete Invoice Confirmation Modal
  const [deleteInvoiceTarget, setDeleteInvoiceTarget] = useState<SubscriptionInvoice | null>(null);
  const [deleteInvReason, setDeleteInvReason] = useState('');
  const [deleteInvLinkedPayments, setDeleteInvLinkedPayments] = useState(true);

  // Official Receipt Modal
  const [officialReceipt, setOfficialReceipt] = useState<PaymentReceiptData | null>(null);

  // Reject Modal & Receipt Viewer
  const [rejectTarget, setRejectTarget] = useState<SaasPaymentRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [previewReceiptUrl, setPreviewReceiptUrl] = useState<string | null>(null);

  // Queue filters
  const [payTab, setPayTab] = useState<'PENDING' | 'VERIFIED' | 'FAILED' | 'REJECTED' | 'ALL'>('ALL');
  const [paySearch, setPaySearch] = useState('');
  const [copiedOrgId, setCopiedOrgId] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    setMgConfig(data.systemSettings.manualGateway);
  }, [data.systemSettings.manualGateway]);

  useEffect(() => {
    if (data.organizations.length > 0 && !data.organizations.some((o) => o.id === invOrgId)) {
      setInvOrgId(data.organizations[0].id);
    }
    if (data.organizations.length > 0 && !data.organizations.some((o) => o.id === manualOrgId)) {
      setManualOrgId(data.organizations[0].id);
    }
  }, [data.organizations, invOrgId, manualOrgId]);

  const openInvoices = useMemo(
    () =>
      data.subscriptionInvoices.filter(
        (i) => i.status === 'PENDING' || i.status === 'PARTIAL' || i.status === 'OVERDUE'
      ),
    [data.subscriptionInvoices]
  );

  const pendingPaymentsCount = useMemo(
    () => data.payments.filter((p) => p.status === 'PENDING').length,
    [data.payments]
  );

  const filteredPayments = useMemo(() => {
    const q = paySearch.trim().toLowerCase();
    return data.payments.filter((p) => {
      if (payTab === 'PENDING' && p.status !== 'PENDING') return false;
      if (payTab === 'VERIFIED' && p.status !== 'VERIFIED') return false;
      if (payTab === 'FAILED' && p.status !== 'FAILED') return false;
      if (payTab === 'REJECTED' && p.status !== 'REJECTED' && p.status !== 'REFUNDED') return false;
      if (!q) return true;
      return (
        p.organizationName.toLowerCase().includes(q) ||
        p.gatewayPaymentId.toLowerCase().includes(q) ||
        (p.receiptNumber || '').toLowerCase().includes(q) ||
        (p.utrOrReference || '').toLowerCase().includes(q) ||
        (p.payerName || '').toLowerCase().includes(q)
      );
    });
  }, [data.payments, payTab, paySearch]);

  const openRecordModalForInvoice = (inv?: SubscriptionInvoice) => {
    setErr('');
    const target = inv || openInvoices[0] || null;
    setManualTargetType(target ? 'INVOICE' : 'DIRECT_ORG');
    setManualModalInvoice(target);
    setSelectedInvoiceId(target?.id || '');
    setManualOrgId(target?.organizationId || data.organizations[0]?.id || '');
    const defaultBalance = target
      ? typeof target.balanceDue === 'number'
        ? target.balanceDue
        : Math.max(0, target.totalAmount - (target.paidAmount || 0))
      : '';
    setManualAmount(defaultBalance ? String(defaultBalance) : '');
    setManualStatus('VERIFIED');
    setPaymentMode('UPI');
    setUtrOrReference('');
    setPayerName(target?.organizationName || '');
    setPaidDate(new Date().toISOString().slice(0, 10));
    setReceiptUrl('');
    setPaymentNotes('');
    setExtendSubscriptionOnPay(true);
    setManualModalOpen(true);
  };

  const handleCopyPayLink = async (orgId: string) => {
    const url = `${window.location.origin}/pay?org=${encodeURIComponent(orgId)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedOrgId(orgId);
      setTimeout(() => setCopiedOrgId(null), 2500);
    } catch {
      setMsg(`Share payment link: ${url}`);
    }
  };

  const handleQrUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingQr(true);
    setErr('');
    try {
      const res = await uploadFileToServer(file);
      setMgConfig((prev) => ({ ...prev, qrCodeUrl: res.url }));
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to upload QR image.');
    } finally {
      setUploadingQr(false);
    }
  };

  const handleReceiptUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingReceipt(true);
    setErr('');
    try {
      const res = await uploadFileToServer(file);
      setReceiptUrl(res.url);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to upload receipt proof.');
    } finally {
      setUploadingReceipt(false);
    }
  };

  const handleSaveManualGateway = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      await salarApi.updateManualGateway({
        ...mgConfig,
        setAsActiveGateway: true,
      });
      setMsg('Owner Manual Payment Gateway settings saved and set as active payment gateway.');
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to save manual gateway configuration.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invOrgId) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await salarApi.createInvoice({
        organizationId: invOrgId,
        subtotal: Number(subtotal) || 0,
        gstPercent: data.systemSettings.defaultGstPercent,
        description: desc,
      });
      setMsg(
        `Created GST Invoice ${res.invoice.invoiceNumber} (${formatCurrencyINR(res.invoice.totalAmount)} incl. GST).`
      );
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to create invoice.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordManualPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const invId = manualTargetType === 'INVOICE' ? manualModalInvoice?.id || selectedInvoiceId : '';
    if (manualTargetType === 'INVOICE' && !invId) {
      setErr('Select an open invoice or switch to Direct Client Payment.');
      return;
    }
    if (manualTargetType === 'DIRECT_ORG' && !manualOrgId) {
      setErr('Select a client organization.');
      return;
    }
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await salarApi.recordManualPayment({
        invoiceId: invId || undefined,
        organizationId: manualTargetType === 'DIRECT_ORG' ? manualOrgId : undefined,
        amount: manualAmount.trim() ? Number(manualAmount) : undefined,
        paymentMode,
        utrOrReference: utrOrReference.trim(),
        payerName: payerName.trim() || undefined,
        paidDate,
        receiptUrl: receiptUrl.trim() || undefined,
        notes: paymentNotes.trim() || undefined,
        status: manualStatus,
        approveImmediately: manualStatus === 'VERIFIED',
        extendSubscription: extendSubscriptionOnPay,
      });
      setMsg(
        `Recorded ${paymentMode} payment (${res.payment.gatewayPaymentId}) as ${res.payment.status} · Invoice ${res.invoice.invoiceNumber} (${res.invoice.status}).`
      );
      setManualModalOpen(false);
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to record manual payment.');
    } finally {
      setBusy(false);
    }
  };

  const openEditPaymentModal = (p: SaasPaymentRecord) => {
    setErr('');
    setEditPayment(p);
    setEditPayStatus(p.status);
    setEditPayMode(p.paymentMode || 'UPI');
    setEditPayAmount(String(p.amount));
    setEditPayUtr(p.utrOrReference || p.gatewayPaymentId);
    setEditPayDate((p.paidDate || p.createdAt).slice(0, 10));
    setEditPayPayer(p.payerName || '');
    setEditPayReceiptUrl(p.receiptUrl || '');
    setEditPayNotes(p.notes || '');
    setEditPayReason('');
    setEditRecalcValidity(true);
  };

  const handleEditReceiptUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingEditReceipt(true);
    setErr('');
    try {
      const res = await uploadFileToServer(file);
      setEditPayReceiptUrl(res.url);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to upload receipt proof.');
    } finally {
      setUploadingEditReceipt(false);
    }
  };

  const handleUpdatePaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editPayment) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await salarApi.updatePayment(editPayment.id, {
        status: editPayStatus,
        paymentMode: editPayMode,
        amount: editPayAmount.trim() ? Number(editPayAmount) : undefined,
        utrOrReference: editPayUtr.trim(),
        paidDate: editPayDate,
        payerName: editPayPayer.trim(),
        receiptUrl: editPayReceiptUrl.trim(),
        notes: editPayNotes.trim(),
        reason: editPayReason.trim() || undefined,
        recalculateValidity: editRecalcValidity,
      });
      setMsg(
        `Updated payment ${res.payment.gatewayPaymentId} to ${res.payment.status}${
          res.invoice ? ` · Invoice ${res.invoice.invoiceNumber}: ${res.invoice.status}` : ''
        }.`
      );
      setEditPayment(null);
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to update payment.');
    } finally {
      setBusy(false);
    }
  };

  const openDeletePaymentModal = (p: SaasPaymentRecord) => {
    setErr('');
    setDeleteTarget(p);
    setDeleteReason('Accidentally created payment entry');
    setDeleteRecalcValidity(false);
  };

  const handleDeletePaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await salarApi.deletePayment(deleteTarget.id, {
        reason: deleteReason.trim() || 'Deleted by Platform Owner',
        recalculateValidity: deleteRecalcValidity,
      });
      if (officialReceipt?.paymentId === deleteTarget.id) {
        setOfficialReceipt(null);
      }
      setMsg(
        `Deleted payment ${deleteTarget.utrOrReference || deleteTarget.gatewayPaymentId} (${deleteTarget.organizationName}). Removed from Client Portal${
          res.invoice ? ` · Invoice ${res.invoice.invoiceNumber} is now ${res.invoice.status}` : ''
        }.`
      );
      setDeleteTarget(null);
      setDeleteReason('');
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to delete payment.');
    } finally {
      setBusy(false);
    }
  };

  const openEditInvoiceModal = (inv: SubscriptionInvoice) => {
    setErr('');
    setEditInvoice(inv);
    setEditInvSubtotal(String(inv.subtotal));
    setEditInvGstPercent(String(inv.gstPercent ?? data.systemSettings.defaultGstPercent ?? 18));
    setEditInvDueDate((inv.dueDate || inv.createdAt).slice(0, 10));
    setEditInvDesc(inv.description || '');
    setEditInvStatus(inv.status);
  };

  const handleUpdateInvoiceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editInvoice) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await salarApi.updateInvoice(editInvoice.id, {
        subtotal: editInvSubtotal.trim() ? Number(editInvSubtotal) : undefined,
        gstPercent: editInvGstPercent.trim() ? Number(editInvGstPercent) : undefined,
        dueDate: editInvDueDate,
        description: editInvDesc.trim(),
        status: editInvStatus,
      });
      setMsg(
        `Updated invoice ${res.invoice.invoiceNumber} (${formatCurrencyINR(res.invoice.totalAmount)} · ${res.invoice.status}). Client Portal synced.`
      );
      setEditInvoice(null);
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to update invoice.');
    } finally {
      setBusy(false);
    }
  };

  const openDeleteInvoiceModal = (inv: SubscriptionInvoice) => {
    setErr('');
    setDeleteInvoiceTarget(inv);
    setDeleteInvReason('Accidentally generated invoice');
    setDeleteInvLinkedPayments(true);
  };

  const handleDeleteInvoiceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteInvoiceTarget) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await salarApi.deleteInvoice(deleteInvoiceTarget.id, {
        deleteLinkedPayments: deleteInvLinkedPayments,
        reason: deleteInvReason.trim() || 'Deleted by Platform Owner',
      });
      if (officialReceipt?.invoiceId === deleteInvoiceTarget.id) {
        setOfficialReceipt(null);
      }
      setMsg(
        `Deleted invoice ${res.invoiceNumber} (${deleteInvoiceTarget.organizationName})${
          res.deletedPaymentsCount > 0 ? ` and ${res.deletedPaymentsCount} linked payment(s)` : ''
        }. Hidden from Client Portal immediately.`
      );
      setDeleteInvoiceTarget(null);
      setDeleteInvReason('');
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to delete invoice.');
    } finally {
      setBusy(false);
    }
  };

  const handleViewOfficialReceipt = async (paymentId: string) => {
    setBusy(true);
    setErr('');
    try {
      const res = await salarApi.getPaymentReceipt(paymentId);
      setOfficialReceipt(res.receipt);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to load payment receipt.');
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async (p: SaasPaymentRecord) => {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await salarApi.approvePayment(p.id);
      setMsg(
        `Approved ${p.paymentMode || p.gateway} reference ${p.gatewayPaymentId} for ${p.organizationName}. Invoice marked PAID & license active.`
      );
      void res;
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to approve payment.');
    } finally {
      setBusy(false);
    }
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      await salarApi.rejectPayment(
        rejectTarget.id,
        rejectReason.trim() || 'UTR / payment proof could not be matched in bank statement.'
      );
      setMsg(`Rejected manual payment ${rejectTarget.gatewayPaymentId}.`);
      setRejectTarget(null);
      setRejectReason('');
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to reject payment.');
    } finally {
      setBusy(false);
    }
  };

  const handleRefund = async (paymentId: string) => {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      await salarApi.refundPayment(paymentId);
      setMsg('Payment marked refunded and invoice status synchronized.');
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Refund failed.');
    } finally {
      setBusy(false);
    }
  };

  const toggleAcceptedMode = (modeId: ManualPaymentMode) => {
    setMgConfig((prev) => {
      const exists = prev.acceptedModes.includes(modeId);
      const next = exists
        ? prev.acceptedModes.filter((m) => m !== modeId)
        : [...prev.acceptedModes, modeId];
      return { ...prev, acceptedModes: next.length > 0 ? next : prev.acceptedModes };
    });
  };

  const renderPaymentLedger = () => (
    <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-[#E2E8F0] flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display font-bold text-sm text-[#0F172A]">
              Payment Verification Queue &amp; Ledger ({data.payments.length})
            </h3>
            <p className="text-xs text-slate-500">
              Approve, reject, edit, or delete payment entries. Deleted entries are hidden from Client Portal immediately.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openRecordModalForInvoice()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a]"
          >
            <Plus className="w-3.5 h-3.5" />
            Record Payment
          </button>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['ALL', 'PENDING', 'VERIFIED', 'FAILED', 'REJECTED'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setPayTab(t)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                  payTab === t ? 'bg-[#0032A0] text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {t === 'PENDING'
                  ? `Pending Approval (${pendingPaymentsCount})`
                  : t === 'VERIFIED'
                  ? 'Verified'
                  : t === 'FAILED'
                  ? 'Failed'
                  : t === 'REJECTED'
                  ? 'Rejected / Refunded'
                  : `All (${data.payments.length})`}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-auto sm:min-w-[240px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={paySearch}
              onChange={(e) => setPaySearch(e.target.value)}
              placeholder="Search UTR, receipt, institute..."
              className="w-full pl-9 pr-3 py-1.5 text-xs border border-[#E2E8F0] rounded-lg"
            />
          </div>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-sm">
          <thead>
            <tr className="border-b border-[#E2E8F0] bg-slate-50 text-[11px] font-mono text-slate-500 uppercase">
              <th className="py-3 px-3.5">UTR / Ref &amp; Mode</th>
              <th className="py-3 px-3.5">Client &amp; Source</th>
              <th className="py-3 px-3.5">Amount</th>
              <th className="py-3 px-3.5">Proof / Receipt</th>
              <th className="py-3 px-3.5">Status</th>
              <th className="py-3 px-3.5 text-right">Owner Action (Edit / Delete)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredPayments.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-xs text-slate-500">
                  No payment records match the current filter.
                </td>
              </tr>
            ) : (
              filteredPayments.map((p) => (
                <tr key={p.id}>
                  <td className="py-3 px-3.5 font-mono text-xs">
                    <p className="font-semibold text-[#0F172A]">{p.utrOrReference || p.gatewayPaymentId}</p>
                    <p className="text-[11px] text-slate-500">
                      {p.paymentMode || p.gateway} · {p.paidDate || p.createdAt.slice(0, 10)}
                    </p>
                    {p.receiptNumber && <p className="text-[10px] text-[#0032A0]">{p.receiptNumber}</p>}
                  </td>
                  <td className="py-3 px-3.5 max-w-[220px]">
                    <p className="text-xs font-semibold text-[#0F172A] truncate">{p.organizationName}</p>
                    <p
                      className="text-[11px] text-slate-500 truncate"
                      title={`${p.payerName ? `Payer: ${p.payerName}` : p.gatewayOrderId}${p.notes ? ` · ${p.notes}` : ''}`}
                    >
                      {p.payerName ? `Payer: ${p.payerName}` : p.gatewayOrderId}
                      {p.notes ? ` · ${p.notes}` : ''}
                    </p>
                    <span
                      className={`inline-block mt-1 text-[10px] font-mono px-1.5 py-0.5 rounded ${
                        p.verificationSource === 'GATEWAY_VERIFIED'
                          ? 'bg-indigo-50 text-indigo-700'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {p.verificationSource === 'GATEWAY_VERIFIED'
                        ? 'GATEWAY_VERIFIED'
                        : p.verificationSource === 'CLIENT_SUBMITTED'
                        ? 'CLIENT_SUBMITTED (MANUAL)'
                        : 'MANUAL_OWNER'}
                    </span>
                  </td>
                  <td className="py-3 px-3.5 font-mono text-xs font-bold text-[#0F172A] tabular-nums whitespace-nowrap">
                    {formatCurrencyINR(p.amount)}
                    {p.partialPayment && (
                      <span className="block text-[10px] font-normal text-[#0032A0]">Partial</span>
                    )}
                  </td>
                  <td className="py-3 px-3.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {p.receiptUrl && (
                        <button
                          type="button"
                          onClick={() => setPreviewReceiptUrl(p.receiptUrl || null)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-mono font-semibold text-[#0032A0] border border-[#E2E8F0] rounded hover:bg-slate-50"
                        >
                          <Eye className="w-3 h-3" />
                          Proof
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleViewOfficialReceipt(p.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-mono font-semibold text-slate-700 border border-[#E2E8F0] rounded hover:bg-slate-50"
                      >
                        <FileText className="w-3 h-3" />
                        Receipt
                      </button>
                    </div>
                  </td>
                  <td className="py-3 px-3.5">
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded font-semibold ${
                        p.status === 'VERIFIED'
                          ? 'bg-emerald-50 text-emerald-700'
                          : p.status === 'PENDING'
                          ? 'bg-amber-50 text-amber-800'
                          : p.status === 'REJECTED' || p.status === 'FAILED'
                          ? 'bg-red-50 text-red-700'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      {p.status}
                    </span>
                    {(p.rejectionReason || p.failureReason) && (
                      <p
                        className="text-[11px] text-red-600 mt-0.5 max-w-[160px] truncate"
                        title={p.rejectionReason || p.failureReason}
                      >
                        {p.rejectionReason || p.failureReason}
                      </p>
                    )}
                  </td>
                  <td className="py-3 px-3.5 text-right whitespace-nowrap">
                    <div className="inline-flex flex-wrap justify-end items-center gap-1.5">
                      {p.status === 'PENDING' && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleApprove(p)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg"
                          >
                            <ShieldCheck className="w-3 h-3" />
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setRejectTarget(p);
                              setRejectReason('');
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold border border-red-200 text-red-700 rounded-lg hover:bg-red-50"
                          >
                            <XCircle className="w-3 h-3" />
                            Reject
                          </button>
                        </>
                      )}
                      {p.status === 'VERIFIED' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRefund(p.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold border border-amber-200 text-amber-800 rounded-lg hover:bg-amber-50"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Refund
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openEditPaymentModal(p)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold border border-[#E2E8F0] text-slate-700 rounded-lg hover:bg-slate-50"
                      >
                        <Edit3 className="w-3 h-3" />
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openDeletePaymentModal(p)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold border border-red-200 text-red-700 rounded-lg hover:bg-red-50"
                        title="Delete accidental payment entry (hides from client)"
                      >
                        <Trash2 className="w-3 h-3" />
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      {msg && <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">{msg}</div>}
      {err && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{err}</div>}

      {mode === 'billing' ? (
        <>
          {/* Create GST Invoice */}
          <form onSubmit={handleCreateInvoice} className="bg-white border border-[#E2E8F0] rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Receipt className="w-4 h-4 text-[#0032A0]" />
                <h2 className="font-display font-bold text-sm text-[#0F172A]">Generate GST Subscription Invoice</h2>
              </div>
              <span className="text-xs font-mono text-slate-500">
                GST: {data.systemSettings.defaultGstPercent}% · GSTIN: {data.systemSettings.gstNumber}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Client</label>
                <select
                  value={invOrgId}
                  onChange={(e) => setInvOrgId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                >
                  {data.organizations.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.id} — {o.instituteName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Base Subtotal (INR)</label>
                <input
                  type="number"
                  required
                  value={subtotal}
                  onChange={(e) => setSubtotal(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
                <input
                  type="text"
                  required
                  value={desc}
                  onChange={(e) => setDesc(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg h-[38px]"
              >
                <Plus className="w-4 h-4" />
                Issue Invoice
              </button>
            </div>
          </form>

          {/* Invoices Table */}
          <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
              <h3 className="font-display font-bold text-sm text-[#0F172A]">Subscription Invoices</h3>
              <span className="text-xs font-mono text-slate-500">{data.subscriptionInvoices.length} Total</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[#E2E8F0] bg-slate-50 text-[11px] font-mono text-slate-500 uppercase">
                    <th className="py-3 px-4">Invoice #</th>
                    <th className="py-3 px-4">Client</th>
                    <th className="py-3 px-4">Subtotal + GST</th>
                    <th className="py-3 px-4">Total / Paid / Due</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.subscriptionInvoices.map((inv) => {
                    const paidAmt = inv.paidAmount ?? (inv.status === 'PAID' ? inv.totalAmount : 0);
                    const dueAmt =
                      typeof inv.balanceDue === 'number'
                        ? inv.balanceDue
                        : Math.max(0, inv.totalAmount - paidAmt);
                    return (
                      <tr key={inv.id}>
                        <td className="py-3 px-4 font-mono text-xs font-semibold text-[#0F172A]">{inv.invoiceNumber}</td>
                        <td className="py-3 px-4">
                          <p className="text-xs font-semibold text-[#0F172A]">{inv.organizationName}</p>
                          <p className="text-[11px] text-slate-500">{inv.description}</p>
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums">
                          {formatCurrencyINR(inv.subtotal)} + {formatCurrencyINR(inv.gstAmount)} ({inv.gstPercent}%)
                        </td>
                        <td className="py-3 px-4 font-mono text-xs tabular-nums">
                          <p className="font-bold text-[#0F172A]">{formatCurrencyINR(inv.totalAmount)}</p>
                          <p className="text-[11px] text-slate-500">
                            Paid {formatCurrencyINR(paidAmt)} · Due{' '}
                            <span className={dueAmt > 0 ? 'text-amber-700 font-semibold' : 'text-emerald-700'}>
                              {formatCurrencyINR(dueAmt)}
                            </span>
                          </p>
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`text-[11px] font-mono px-2 py-0.5 rounded font-semibold ${
                              inv.status === 'PAID'
                                ? 'bg-emerald-50 text-emerald-700'
                                : inv.status === 'PARTIAL'
                                ? 'bg-blue-50 text-[#0032A0]'
                                : inv.status === 'PENDING' || inv.status === 'OVERDUE'
                                ? 'bg-amber-50 text-amber-800'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {inv.status}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex flex-wrap justify-end items-center gap-1.5">
                            {(inv.status === 'PENDING' || inv.status === 'PARTIAL' || inv.status === 'OVERDUE') && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleCopyPayLink(inv.organizationId)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50 text-slate-700"
                                  title="Copy Client Manual Payment Link"
                                >
                                  {copiedOrgId === inv.organizationId ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                  {copiedOrgId === inv.organizationId ? 'Copied' : 'Pay Link'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openRecordModalForInvoice(inv)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a]"
                                >
                                  <Wallet className="w-3.5 h-3.5" />
                                  Collect Manual
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => openEditInvoiceModal(inv)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold border border-[#E2E8F0] text-slate-700 rounded-lg hover:bg-slate-50"
                              title="Edit invoice amount, due date, description or status"
                            >
                              <Edit3 className="w-3 h-3" />
                              Edit
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => openDeleteInvoiceModal(inv)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold border border-red-200 text-red-700 rounded-lg hover:bg-red-50"
                              title="Delete accidental invoice (hides from client)"
                            >
                              <Trash2 className="w-3 h-3" />
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {renderPaymentLedger()}
        </>
      ) : (
        <>
          {/* Owner Manual Payment Gateway Top Bar */}
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Wallet className="w-5 h-5 text-[#0032A0]" />
                <h2 className="font-display font-bold text-base text-[#0F172A]">
                  Owner Manual Payment Gateway (UPI · QR · Bank NEFT/IMPS · Cash · Cheque)
                </h2>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                  ACTIVE GATEWAY: {data.systemSettings.activePaymentGateway}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Configure your receiving UPI QR &amp; bank details, share the client payment page, and approve or reject incoming UTR proofs.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <a
                href={`/pay?org=${encodeURIComponent(data.organizations[0]?.id || '')}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50 text-slate-700"
              >
                <ExternalLink className="w-3.5 h-3.5 text-[#0032A0]" />
                Client Pay Page
              </a>
              <button
                type="button"
                onClick={() => setConfigOpen((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50 text-slate-700"
              >
                <QrCode className="w-3.5 h-3.5 text-[#0032A0]" />
                {configOpen ? 'Hide Gateway Setup' : 'Configure UPI / Bank'}
              </button>
              <button
                type="button"
                onClick={() => openRecordModalForInvoice()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a]"
              >
                <Plus className="w-4 h-4" />
                Record Manual Payment
              </button>
            </div>
          </div>

          {/* Owner Manual Gateway Configuration Form */}
          {configOpen && (
            <form onSubmit={handleSaveManualGateway} className="bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] pb-3">
                <div>
                  <h3 className="font-display font-bold text-sm text-[#0F172A]">
                    Receiving UPI / QR Code &amp; Bank Settlement Configuration
                  </h3>
                  <p className="text-xs text-slate-500">
                    Displayed to coaching institutes on the client manual payment page (<span className="font-mono">/pay?org=...</span>)
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#0F172A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mgConfig.enabled}
                    onChange={(e) => setMgConfig({ ...mgConfig, enabled: e.target.checked })}
                  />
                  Manual Gateway Enabled
                </label>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* UPI & QR Column */}
                <div className="lg:col-span-5 space-y-3 p-4 rounded-xl bg-slate-50 border border-[#E2E8F0]">
                  <div className="flex items-center gap-2 text-xs font-mono font-semibold text-[#0032A0]">
                    <QrCode className="w-4 h-4" />
                    UPI &amp; QR CODE COLLECTION
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Owner UPI ID (VPA)</label>
                    <input
                      type="text"
                      value={mgConfig.upiId}
                      onChange={(e) => setMgConfig({ ...mgConfig, upiId: e.target.value })}
                      placeholder="e.g. salartech@okicici"
                      className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Payee Display Name</label>
                    <input
                      type="text"
                      value={mgConfig.upiDisplayName}
                      onChange={(e) => setMgConfig({ ...mgConfig, upiDisplayName: e.target.value })}
                      placeholder="SALAR Tech SaaS Platform"
                      className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">UPI QR Code Image</label>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <input
                        type="text"
                        value={mgConfig.qrCodeUrl}
                        onChange={(e) => setMgConfig({ ...mgConfig, qrCodeUrl: e.target.value })}
                        placeholder="Upload QR PNG/JPG or paste URL"
                        className="flex-1 px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg bg-white"
                      />
                      <label className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-white border border-[#E2E8F0] rounded-lg cursor-pointer hover:bg-slate-100 shrink-0 min-h-[38px]">
                        <Upload className="w-3.5 h-3.5 text-[#0032A0]" />
                        {uploadingQr ? 'Uploading...' : 'Upload QR'}
                        <input type="file" accept="image/*" onChange={handleQrUpload} className="hidden" />
                      </label>
                    </div>
                    {mgConfig.qrCodeUrl && (
                      <div className="mt-3 p-2 bg-white border border-[#E2E8F0] rounded-lg inline-flex items-center gap-3">
                        <img
                          src={mgConfig.qrCodeUrl}
                          alt="Owner UPI QR"
                          className="w-20 h-20 object-contain rounded border border-slate-100"
                        />
                        <div className="text-[11px] font-mono text-slate-500">
                          <p className="font-semibold text-[#0F172A]">Active QR Preview</p>
                          <button
                            type="button"
                            onClick={() => setMgConfig({ ...mgConfig, qrCodeUrl: '' })}
                            className="text-red-600 hover:underline mt-1"
                          >
                            Remove QR
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Bank Account & Rules Column */}
                <div className="lg:col-span-7 space-y-4">
                  <div className="flex items-center gap-2 text-xs font-mono font-semibold text-[#0032A0]">
                    <Building className="w-4 h-4" />
                    BANK ACCOUNT (NEFT / IMPS / RTGS / CHEQUE)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Account Holder Name</label>
                      <input
                        type="text"
                        value={mgConfig.bankAccountName}
                        onChange={(e) => setMgConfig({ ...mgConfig, bankAccountName: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Bank Name</label>
                      <input
                        type="text"
                        value={mgConfig.bankName}
                        onChange={(e) => setMgConfig({ ...mgConfig, bankName: e.target.value })}
                        placeholder="e.g. HDFC Bank / SBI"
                        className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Account Number</label>
                      <input
                        type="text"
                        value={mgConfig.accountNumber}
                        onChange={(e) => setMgConfig({ ...mgConfig, accountNumber: e.target.value })}
                        placeholder="Enter bank account number"
                        className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">IFSC Code</label>
                        <input
                          type="text"
                          value={mgConfig.ifscCode}
                          onChange={(e) => setMgConfig({ ...mgConfig, ifscCode: e.target.value.toUpperCase() })}
                          placeholder="HDFC0001234"
                          className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Branch</label>
                        <input
                          type="text"
                          value={mgConfig.branchName}
                          onChange={(e) => setMgConfig({ ...mgConfig, branchName: e.target.value })}
                          className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                        />
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">Accepted Manual Payment Modes</label>
                    <div className="flex flex-wrap gap-3">
                      {ALL_MODES.map((m) => (
                        <label key={m.id} className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={mgConfig.acceptedModes.includes(m.id)}
                            onChange={() => toggleAcceptedMode(m.id)}
                          />
                          {m.label}
                        </label>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Client Payment Instructions</label>
                    <textarea
                      rows={2}
                      value={mgConfig.paymentInstructions}
                      onChange={(e) => setMgConfig({ ...mgConfig, paymentInstructions: e.target.value })}
                      className="w-full px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                    <div className="flex flex-wrap gap-5 text-xs text-slate-700">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={mgConfig.requireReceiptUpload}
                          onChange={(e) => setMgConfig({ ...mgConfig, requireReceiptUpload: e.target.checked })}
                        />
                        Require Receipt Screenshot
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={mgConfig.autoExtendOnApproval}
                          onChange={(e) => setMgConfig({ ...mgConfig, autoExtendOnApproval: e.target.checked })}
                        />
                        Auto-Extend Subscription &amp; License on Approval
                      </label>
                    </div>
                    <button
                      type="submit"
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a]"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Save Manual Gateway
                    </button>
                  </div>
                </div>
              </div>
            </form>
          )}

          {renderPaymentLedger()}
        </>
      )}

      {/* Record Manual Payment Modal */}
      {manualModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-lg p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div className="flex items-center gap-2">
                <Wallet className="w-4 h-4 text-[#0032A0]" />
                <h3 className="font-display font-bold text-base text-[#0F172A]">Record Manual SaaS Payment</h3>
              </div>
              <button type="button" onClick={() => setManualModalOpen(false)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleRecordManualPayment} className="space-y-3.5">
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setManualTargetType('INVOICE')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md ${
                    manualTargetType === 'INVOICE'
                      ? 'bg-white text-[#0032A0] shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  Open Invoice ({openInvoices.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setManualTargetType('DIRECT_ORG');
                    setManualModalInvoice(null);
                  }}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md ${
                    manualTargetType === 'DIRECT_ORG'
                      ? 'bg-white text-[#0032A0] shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  Direct Client Payment
                </button>
              </div>

              {manualTargetType === 'INVOICE' ? (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Open Invoice *</label>
                  <select
                    required
                    value={manualModalInvoice?.id || selectedInvoiceId}
                    onChange={(e) => {
                      const inv = openInvoices.find((i) => i.id === e.target.value) || null;
                      setManualModalInvoice(inv);
                      setSelectedInvoiceId(e.target.value);
                      if (inv) {
                        setPayerName(inv.organizationName);
                        const bal =
                          typeof inv.balanceDue === 'number'
                            ? inv.balanceDue
                            : Math.max(0, inv.totalAmount - (inv.paidAmount || 0));
                        setManualAmount(String(bal));
                      }
                    }}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    <option value="">Select open invoice...</option>
                    {openInvoices.map((inv) => {
                      const bal =
                        typeof inv.balanceDue === 'number'
                          ? inv.balanceDue
                          : Math.max(0, inv.totalAmount - (inv.paidAmount || 0));
                      return (
                        <option key={inv.id} value={inv.id}>
                          {inv.invoiceNumber} — {inv.organizationName} (Due {formatCurrencyINR(bal)} / Total{' '}
                          {formatCurrencyINR(inv.totalAmount)})
                        </option>
                      );
                    })}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Client Organization *</label>
                  <select
                    required
                    value={manualOrgId}
                    onChange={(e) => {
                      setManualOrgId(e.target.value);
                      const org = data.organizations.find((o) => o.id === e.target.value);
                      if (org) setPayerName(org.instituteName);
                    }}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    {data.organizations.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.instituteName} ({o.id})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Amount Paid (INR{manualTargetType === 'INVOICE' ? ', supports partial' : ' *'})
                  </label>
                  <input
                    type="number"
                    min={1}
                    required={manualTargetType === 'DIRECT_ORG'}
                    value={manualAmount}
                    onChange={(e) => setManualAmount(e.target.value)}
                    placeholder="e.g. 2500 or full balance"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Initial Status</label>
                  <select
                    value={manualStatus}
                    onChange={(e) => setManualStatus(e.target.value as SaasPaymentRecord['status'])}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    <option value="VERIFIED">Paid / Verified (Manual Owner)</option>
                    <option value="PENDING">Pending Review</option>
                    <option value="FAILED">Failed</option>
                    <option value="REFUNDED">Refunded</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Mode</label>
                  <select
                    value={paymentMode}
                    onChange={(e) => setPaymentMode(e.target.value as ManualPaymentMode)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    {ALL_MODES.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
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
                    UTR / Transaction / Cheque Ref *
                  </label>
                  <input
                    type="text"
                    required
                    minLength={4}
                    value={utrOrReference}
                    onChange={(e) => setUtrOrReference(e.target.value)}
                    placeholder="e.g. 432198765412 or CASH-01"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Payer Name</label>
                  <input
                    type="text"
                    value={payerName}
                    onChange={(e) => setPayerName(e.target.value)}
                    placeholder="Account / Sender name"
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Receipt Screenshot / Proof (Optional)
                </label>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <input
                    type="text"
                    value={receiptUrl}
                    onChange={(e) => setReceiptUrl(e.target.value)}
                    placeholder="Upload receipt or paste link"
                    className="flex-1 px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
                  />
                  <label className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg cursor-pointer hover:bg-slate-50 shrink-0 min-h-[38px]">
                    <Upload className="w-3.5 h-3.5 text-[#0032A0]" />
                    {uploadingReceipt ? 'Uploading...' : 'Upload'}
                    <input type="file" accept="image/*,.pdf" onChange={handleReceiptUpload} className="hidden" />
                  </label>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Owner Notes</label>
                <input
                  type="text"
                  value={paymentNotes}
                  onChange={(e) => setPaymentNotes(e.target.value)}
                  placeholder="Verified in HDFC bank statement / received in cash"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={extendSubscriptionOnPay}
                  onChange={(e) => setExtendSubscriptionOnPay(e.target.checked)}
                />
                Recalculate &amp; extend subscription validity when invoice is fully paid
              </label>

              <p className="text-[11px] font-mono text-slate-500 bg-slate-50 border border-[#E2E8F0] rounded p-2">
                Audit safeguard: Recorded explicitly as MANUAL_OWNER verification (never falsely marked as automated gateway verified).
              </p>

              <div className="flex justify-end gap-2 pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setManualModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
                >
                  {busy ? 'Saving...' : `Record Payment (${manualStatus})`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form onSubmit={handleRejectSubmit} className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-md max-h-[92dvh] overflow-y-auto p-4 sm:p-6 space-y-4">
            <h3 className="font-display font-bold text-base text-[#0F172A]">
              Reject Payment Reference {rejectTarget.gatewayPaymentId}
            </h3>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Rejection Reason</label>
              <textarea
                rows={3}
                required
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="e.g. UTR not found in bank statement, amount mismatch..."
                className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold bg-red-600 text-white rounded-lg"
              >
                Confirm Reject
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Receipt Preview Modal */}
      {previewReceiptUrl && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-xl max-h-[92dvh] overflow-y-auto p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
              <h3 className="font-display font-bold text-sm text-[#0F172A]">Payment Receipt Proof</h3>
              <button type="button" onClick={() => setPreviewReceiptUrl(null)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            {previewReceiptUrl.toLowerCase().endsWith('.pdf') ? (
              <iframe src={previewReceiptUrl} title="Receipt PDF" className="w-full h-96 border rounded" />
            ) : (
              <img
                src={previewReceiptUrl}
                alt="Payment receipt proof"
                className="max-h-[70vh] mx-auto rounded border border-[#E2E8F0] object-contain"
              />
            )}
            <div className="flex justify-end">
              <a
                href={previewReceiptUrl}
                target="_blank"
                rel="noreferrer"
                className="px-3 py-1.5 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
              >
                Open Original File
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Edit Payment Modal */}
      {editPayment && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleUpdatePaymentSubmit}
            className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-lg max-h-[92dvh] overflow-y-auto p-5 sm:p-6 space-y-3.5"
          >
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <p className="text-xs font-mono text-[#0032A0]">{editPayment.gatewayPaymentId}</p>
                <h3 className="font-display font-bold text-base text-[#0F172A]">
                  Edit Payment Record — {editPayment.organizationName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEditPayment(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Status</label>
                <select
                  value={editPayStatus}
                  onChange={(e) => setEditPayStatus(e.target.value as SaasPaymentRecord['status'])}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                >
                  <option value="VERIFIED">VERIFIED (Paid)</option>
                  <option value="PENDING">PENDING</option>
                  <option value="FAILED">FAILED</option>
                  <option value="REJECTED">REJECTED</option>
                  <option value="REFUNDED">REFUNDED</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Mode</label>
                <select
                  value={editPayMode}
                  onChange={(e) => setEditPayMode(e.target.value as ManualPaymentMode)}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                >
                  {ALL_MODES.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Amount (INR)</label>
                <input
                  type="number"
                  required
                  min={1}
                  value={editPayAmount}
                  onChange={(e) => setEditPayAmount(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Date</label>
                <input
                  type="date"
                  required
                  value={editPayDate}
                  onChange={(e) => setEditPayDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">UTR / Transaction ID</label>
                <input
                  type="text"
                  required
                  minLength={4}
                  value={editPayUtr}
                  onChange={(e) => setEditPayUtr(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Payer Name</label>
                <input
                  type="text"
                  value={editPayPayer}
                  onChange={(e) => setEditPayPayer(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Receipt Proof URL (Optional)
              </label>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <input
                  type="text"
                  value={editPayReceiptUrl}
                  onChange={(e) => setEditPayReceiptUrl(e.target.value)}
                  placeholder="Upload receipt or paste link (clear to remove)"
                  className="flex-1 px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
                />
                <label className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg cursor-pointer hover:bg-slate-50 shrink-0 min-h-[38px]">
                  <Upload className="w-3.5 h-3.5 text-[#0032A0]" />
                  {uploadingEditReceipt ? 'Uploading...' : 'Upload'}
                  <input type="file" accept="image/*,.pdf" onChange={handleEditReceiptUpload} className="hidden" />
                </label>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Notes</label>
              <input
                type="text"
                value={editPayNotes}
                onChange={(e) => setEditPayNotes(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Status Change / Audit Reason</label>
              <input
                type="text"
                value={editPayReason}
                onChange={(e) => setEditPayReason(e.target.value)}
                placeholder="Reason for edit or status transition"
                className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={editRecalcValidity}
                onChange={(e) => setEditRecalcValidity(e.target.checked)}
              />
              Recalculate invoice &amp; subscription validity automatically
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#E2E8F0]">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const target = editPayment;
                  setEditPayment(null);
                  openDeletePaymentModal(target);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-red-200 text-red-700 rounded-lg hover:bg-red-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete Entry
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditPayment(null)}
                  className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
                >
                  {busy ? 'Updating...' : 'Save Payment Changes'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Delete Payment Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleDeletePaymentSubmit}
            className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-md max-h-[92dvh] overflow-y-auto p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-2 border-b border-[#E2E8F0] pb-3">
              <div className="flex items-start gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-red-50 border border-red-200 flex items-center justify-center shrink-0 mt-0.5">
                  <AlertTriangle className="w-4 h-4 text-red-600" />
                </div>
                <div>
                  <h3 className="font-display font-bold text-base text-[#0F172A]">Delete Payment Entry</h3>
                  <p className="text-xs font-mono text-slate-500">
                    {deleteTarget.utrOrReference || deleteTarget.gatewayPaymentId} · {deleteTarget.organizationName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 rounded-lg bg-red-50/70 border border-red-200 text-xs text-red-900 space-y-1">
              <p className="font-semibold">
                Amount: {formatCurrencyINR(deleteTarget.amount)} ({deleteTarget.paymentMode || deleteTarget.gateway} · {deleteTarget.status})
              </p>
              <p>
                This permanently removes the payment entry from the ledger so the <strong>Client Portal cannot view it</strong> or its receipt. The linked GST invoice paid/due balance will be recalculated automatically.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Audit Reason</label>
              <input
                type="text"
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="e.g. Accidentally recorded duplicate payment"
                className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
              />
            </div>

            {deleteTarget.status === 'VERIFIED' && (
              <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteRecalcValidity}
                  onChange={(e) => setDeleteRecalcValidity(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Also mark client subscription <strong>PAST_DUE</strong> if removing this verified payment leaves the linked invoice unpaid
                </span>
              </label>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg disabled:opacity-60"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {busy ? 'Deleting...' : 'Delete Payment'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Invoice Modal */}
      {editInvoice && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleUpdateInvoiceSubmit}
            className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-lg max-h-[92dvh] overflow-y-auto p-5 sm:p-6 space-y-3.5"
          >
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <p className="text-xs font-mono text-[#0032A0]">{editInvoice.invoiceNumber}</p>
                <h3 className="font-display font-bold text-base text-[#0F172A]">
                  Edit Invoice — {editInvoice.organizationName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEditInvoice(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Base Subtotal (INR)</label>
                <input
                  type="number"
                  required
                  min={0}
                  value={editInvSubtotal}
                  onChange={(e) => setEditInvSubtotal(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">GST (%)</label>
                <input
                  type="number"
                  required
                  min={0}
                  max={100}
                  value={editInvGstPercent}
                  onChange={(e) => setEditInvGstPercent(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Due Date</label>
                <input
                  type="date"
                  required
                  value={editInvDueDate}
                  onChange={(e) => setEditInvDueDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Invoice Status</label>
                <select
                  value={editInvStatus}
                  onChange={(e) => setEditInvStatus(e.target.value as SubscriptionInvoice['status'])}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                >
                  <option value="PENDING">PENDING</option>
                  <option value="OVERDUE">OVERDUE</option>
                  <option value="VOID">VOID (Cancelled)</option>
                  {(editInvoice.status === 'PAID' || editInvoice.status === 'PARTIAL' || editInvoice.status === 'REFUNDED') && (
                    <option value={editInvoice.status}>{editInvoice.status} (Derived from Payments)</option>
                  )}
                </select>
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-slate-50 border border-[#E2E8F0] text-xs font-mono flex items-center justify-between">
              <span className="text-slate-500">Updated Total (incl. GST):</span>
              <span className="font-bold text-[#0F172A]">
                {formatCurrencyINR(
                  Math.round(
                    (Number(editInvSubtotal) || 0) +
                      Math.round(((Number(editInvSubtotal) || 0) * (Number(editInvGstPercent) || 0)) / 100)
                  )
                )}
              </span>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
              <input
                type="text"
                required
                value={editInvDesc}
                onChange={(e) => setEditInvDesc(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#E2E8F0]">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const target = editInvoice;
                  setEditInvoice(null);
                  openDeleteInvoiceModal(target);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-red-200 text-red-700 rounded-lg hover:bg-red-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete Invoice
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditInvoice(null)}
                  className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
                >
                  {busy ? 'Saving...' : 'Save Invoice Changes'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Delete Invoice Confirmation Modal */}
      {deleteInvoiceTarget && (() => {
        const linkedCount = data.payments.filter((p) => p.invoiceId === deleteInvoiceTarget.id).length;
        return (
          <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
            <form
              onSubmit={handleDeleteInvoiceSubmit}
              className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-md max-h-[92dvh] overflow-y-auto p-5 sm:p-6 space-y-4"
            >
              <div className="flex items-start justify-between gap-2 border-b border-[#E2E8F0] pb-3">
                <div className="flex items-start gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-red-50 border border-red-200 flex items-center justify-center shrink-0 mt-0.5">
                    <AlertTriangle className="w-4 h-4 text-red-600" />
                  </div>
                  <div>
                    <h3 className="font-display font-bold text-base text-[#0F172A]">Delete Invoice</h3>
                    <p className="text-xs font-mono text-slate-500">
                      {deleteInvoiceTarget.invoiceNumber} · {deleteInvoiceTarget.organizationName}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDeleteInvoiceTarget(null)}
                  className="text-slate-400 hover:text-slate-700"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-3 rounded-lg bg-red-50/70 border border-red-200 text-xs text-red-900 space-y-1">
                <p className="font-semibold">
                  Total: {formatCurrencyINR(deleteInvoiceTarget.totalAmount)} ({deleteInvoiceTarget.status})
                </p>
                <p>
                  This permanently deletes the invoice so the <strong>Client Portal &amp; Payment Page cannot see it</strong> and pending dues update immediately.
                </p>
              </div>

              {linkedCount > 0 && (
                <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={deleteInvLinkedPayments}
                    onChange={(e) => setDeleteInvLinkedPayments(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    Also remove <strong>{linkedCount}</strong> linked payment record(s) so clients do not see orphaned payment rows
                  </span>
                </label>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Audit Reason</label>
                <input
                  type="text"
                  value={deleteInvReason}
                  onChange={(e) => setDeleteInvReason(e.target.value)}
                  placeholder="e.g. Accidentally generated duplicate invoice"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setDeleteInvoiceTarget(null)}
                  className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg disabled:opacity-60"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {busy ? 'Deleting...' : 'Delete Invoice'}
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* Official Payment Receipt Modal */}
      {officialReceipt && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-xl max-h-[92dvh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-start justify-between border-b border-[#E2E8F0] pb-4">
              <div>
                <p className="text-[11px] font-mono text-[#0032A0] font-semibold uppercase">
                  {officialReceipt.platformName} · GSTIN {officialReceipt.gstNumber}
                </p>
                <h3 className="font-display font-bold text-lg text-[#0F172A]">
                  Payment Receipt #{officialReceipt.receiptNumber}
                </h3>
                <p className="text-xs text-slate-500">Issued {new Date(officialReceipt.issuedAt).toLocaleString()}</p>
              </div>
              <button
                type="button"
                onClick={() => setOfficialReceipt(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 rounded-lg bg-slate-50 border border-[#E2E8F0] text-xs space-y-1">
              <p className="font-semibold text-[#0F172A]">
                Verification Type:{' '}
                <span className="font-mono text-[#0032A0]">{officialReceipt.verificationLabel}</span>
              </p>
              <p className="text-slate-600">
                Status: <strong className="font-mono">{officialReceipt.status}</strong> · Source:{' '}
                <span className="font-mono">{officialReceipt.verificationSource}</span>
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 border border-[#E2E8F0] rounded-lg">
                <p className="text-slate-500">Billed To</p>
                <p className="font-semibold text-[#0F172A]">{officialReceipt.instituteName}</p>
                <p className="text-slate-600">{officialReceipt.billingEmail}</p>
                <p className="font-mono text-[11px] text-slate-400">{officialReceipt.organizationId}</p>
              </div>
              <div className="p-3 border border-[#E2E8F0] rounded-lg">
                <p className="text-slate-500">Transaction Reference</p>
                <p className="font-mono font-semibold text-[#0F172A]">{officialReceipt.utrOrReference}</p>
                <p className="text-slate-600">
                  {officialReceipt.paymentMode} · {officialReceipt.paidDate}
                </p>
                <p className="text-slate-500">Payer: {officialReceipt.payerName || officialReceipt.instituteName}</p>
              </div>
            </div>

            <div className="border border-[#E2E8F0] rounded-lg overflow-hidden text-xs">
              <div className="bg-slate-50 px-4 py-2 font-mono font-semibold text-slate-600 flex justify-between">
                <span>Invoice {officialReceipt.invoiceNumber}</span>
                <span>{officialReceipt.planCode} ({officialReceipt.billingCycle})</span>
              </div>
              <div className="p-4 space-y-1.5">
                <p className="text-slate-700">{officialReceipt.description}</p>
                <div className="flex justify-between pt-2 border-t border-slate-100 font-mono">
                  <span className="text-slate-500">Base Amount</span>
                  <span>{formatCurrencyINR(officialReceipt.subtotal)}</span>
                </div>
                <div className="flex justify-between font-mono">
                  <span className="text-slate-500">GST Included</span>
                  <span>{formatCurrencyINR(officialReceipt.gstAmount)}</span>
                </div>
                <div className="flex justify-between pt-2 border-t border-slate-200 font-mono font-bold text-sm text-[#0F172A]">
                  <span>Amount Paid</span>
                  <span>{formatCurrencyINR(officialReceipt.amount)}</span>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
              >
                <Printer className="w-3.5 h-3.5" />
                Print Receipt
              </button>
              <button
                type="button"
                onClick={() => setOfficialReceipt(null)}
                className="px-3.5 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
