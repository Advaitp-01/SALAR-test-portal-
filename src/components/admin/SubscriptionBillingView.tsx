import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  History,
  MessageSquarePlus,
  Printer,
  Receipt,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { formatCurrencyINR } from '../../lib/portalService';
import { salarApi } from '../../lib/salarApi';
import type {
  ClientPortalBillingSummary,
  PaymentReceiptData,
  SupportTicket,
} from '../../types/salar';

export const SubscriptionBillingView: React.FC = () => {
  const { tenantContext, refreshTenantContext, firebaseUser, settings } = useAuth();
  const [summary, setSummary] = useState<ClientPortalBillingSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const [receipt, setReceipt] = useState<PaymentReceiptData | null>(null);
  const [receiptLoading, setReceiptLoading] = useState(false);

  // Support Inquiry state
  const [category, setCategory] = useState<SupportTicket['category']>('BILLING');
  const [priority, setPriority] = useState<SupportTicket['priority']>('MEDIUM');
  const [subject, setSubject] = useState('');
  const [ticketMessage, setTicketMessage] = useState('');
  const [submittingTicket, setSubmittingTicket] = useState(false);

  const loadBilling = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError('');
      try {
        const res = await salarApi.getPublicPortalBilling(tenantContext?.organizationId);
        setSummary(res);
        setReceipt((prev) =>
          prev && !(res.payments || []).some((p) => p.id === prev.paymentId) ? null : prev
        );
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unable to load portal subscription and billing status.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [tenantContext?.organizationId]
  );

  useEffect(() => {
    void loadBilling(false);
  }, [loadBilling]);

  useEffect(() => {
    const onSync = () => void loadBilling(true);
    window.addEventListener('salar:portal-sync', onSync);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadBilling(true);
      }
    }, 15000);
    return () => {
      window.removeEventListener('salar:portal-sync', onSync);
      window.clearInterval(id);
    };
  }, [loadBilling]);

  const handleManualSync = async () => {
    await Promise.all([refreshTenantContext(), loadBilling(true)]);
    setMessage('Synced live plan, trial, subscription, and payment records from server.');
  };

  const handleOpenReceipt = async (paymentId: string) => {
    setReceiptLoading(true);
    setError('');
    try {
      const res = await salarApi.getPublicPaymentReceipt(paymentId, summary?.organization.id || tenantContext?.organizationId);
      setReceipt(res.receipt);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load payment receipt.');
    } finally {
      setReceiptLoading(false);
    }
  };

  const handleSubmitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subject.trim() || !ticketMessage.trim()) return;
    setSubmittingTicket(true);
    setError('');
    setMessage('');
    try {
      await salarApi.submitSupportTicket({
        organizationId: summary?.organization.id || tenantContext?.organizationId,
        submittedByEmail: firebaseUser?.email || summary?.organization.email || settings.email,
        submittedByName: summary?.organization.instituteName || settings.instituteName,
        category,
        priority,
        subject: subject.trim(),
        message: ticketMessage.trim(),
      });
      setSubject('');
      setTicketMessage('');
      setMessage('Support inquiry submitted directly to SALAR Tech Platform Owner.');
      await loadBilling(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit support inquiry.');
    } finally {
      setSubmittingTicket(false);
    }
  };

  const org = summary?.organization;
  const ctx = summary?.tenantContext || tenantContext;
  const sub = summary?.subscription;
  const lic = summary?.license;
  const pendingBalance = ctx?.pendingBalance ?? 0;
  const payUrl = org?.portalPath && org.portalPath !== '/'
    ? `${org.portalPath}/pay`
    : `/pay?org=${encodeURIComponent(org?.id || tenantContext?.organizationId || '')}`;

  const accessBadgeClass =
    ctx?.accessMode === 'BLOCKED'
      ? 'bg-red-50 text-red-700 border-red-200'
      : ctx?.accessMode === 'READ_ONLY'
      ? 'bg-amber-50 text-amber-800 border-amber-200'
      : ctx?.accessMode === 'GRACE_PERIOD'
      ? 'bg-orange-50 text-orange-800 border-orange-200'
      : 'bg-emerald-50 text-emerald-700 border-emerald-200';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <p className="text-[11px] font-mono font-semibold text-[#0032A0] uppercase tracking-wider">
            SALAR TECH · SINGLE SOURCE OF TRUTH
          </p>
          <h1 className="font-display font-bold text-xl text-[#0F172A]">
            Subscription, Trial &amp; Billing Portal
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Authoritative license, plan capacity, GST invoices, verified receipts, and owner support channel.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {summary?.lastSyncedAt && (
            <span className="text-[11px] font-mono text-slate-500">
              Synced {new Date(summary.lastSyncedAt).toLocaleTimeString()}
            </span>
          )}
          <button
            type="button"
            disabled={refreshing}
            onClick={handleManualSync}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-white border border-[#E2E8F0] rounded-lg hover:bg-slate-50 text-[#0F172A]"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#0032A0] ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Syncing...' : 'Refresh Live Status'}
          </button>
          <a
            href={payUrl}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg"
          >
            <CreditCard className="w-3.5 h-3.5" />
            Submit / Upload Payment
          </a>
        </div>
      </div>

      {message && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">{message}</div>
      )}
      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{error}</div>
      )}

      {loading && !summary ? (
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-8 text-center text-xs font-mono text-slate-500">
          Loading authoritative billing and subscription state...
        </div>
      ) : (
        <>
          {/* 4 Status KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-1">
              <p className="text-[11px] font-mono text-slate-500 uppercase">Active Plan &amp; Tier</p>
              <p className="font-display font-bold text-xl text-[#0F172A]">
                {ctx?.planCode || org?.planCode || 'PRO'} · {ctx?.isTrial ? 'TRIAL' : ctx?.billingCycle || 'MONTHLY'}
              </p>
              <p className="text-xs font-mono text-slate-500">
                Cap: {org?.studentCapacity ?? ctx?.studentCapacity ?? 500} stu · {org?.examCapacity ?? ctx?.examCapacity ?? 100} exams
              </p>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-1">
              <p className="text-[11px] font-mono text-slate-500 uppercase">Access Mode &amp; Status</p>
              <span className={`inline-block mt-1 px-2.5 py-0.5 text-xs font-mono font-bold rounded border ${accessBadgeClass}`}>
                {ctx?.accessMode || 'FULL'}
              </span>
              <p className="text-xs font-mono text-slate-500 pt-1">
                Policy on expiry: {ctx?.accessPolicy || org?.clientAccessPolicy || 'BLOCK_ALL'}
              </p>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-1">
              <p className="text-[11px] font-mono text-slate-500 uppercase">Validity &amp; Expiry</p>
              <p className="font-display font-bold text-xl text-[#0032A0] font-mono tabular-nums">
                {(lic?.expirationDate || sub?.currentPeriodEnd || ctx?.licenseExpirationDate || '').slice(0, 10) || '—'}
              </p>
              <p className="text-xs font-mono text-slate-600">
                {ctx?.inGracePeriod
                  ? `Grace Period: ${ctx.graceDaysRemaining ?? 0}d left`
                  : ctx?.isTrial
                  ? `${ctx.trialDaysRemaining ?? 0} trial day(s) left`
                  : `Sub status: ${sub?.status || ctx?.subscriptionStatus || 'ACTIVE'}`}
              </p>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-1">
              <p className="text-[11px] font-mono text-slate-500 uppercase">Pending Balance Due</p>
              <p
                className={`font-display font-bold text-xl tabular-nums ${
                  pendingBalance > 0 ? 'text-amber-700' : 'text-emerald-700'
                }`}
              >
                {formatCurrencyINR(pendingBalance)}
              </p>
              <p className="text-[11px] font-mono text-slate-500 truncate">
                License: {lic?.licenseKey || ctx?.licenseKey || '—'}
              </p>
            </div>
          </div>

          {/* Policy Alerts */}
          {ctx?.readOnly && (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Read-Only Mode Active (Server Enforced)</p>
                <p className="mt-0.5">
                  Your trial or subscription window has ended under the READ_ONLY policy. You can view existing exams, results, and billing history, while creating or modifying records is blocked until renewed.
                </p>
              </div>
            </div>
          )}

          {ctx?.inGracePeriod && (
            <div className="p-4 rounded-xl bg-orange-50 border border-orange-300 text-xs text-orange-950 flex items-start gap-2.5">
              <Clock className="w-4 h-4 text-orange-700 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Grace Period Active — {ctx.graceDaysRemaining ?? 0} Day(s) Remaining</p>
                <p className="mt-0.5">
                  Settle open invoices or contact Platform Owner to avoid automatic portal suspension after grace expiry.
                </p>
              </div>
            </div>
          )}

          {/* Invoices Table */}
          <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
              <h2 className="font-display font-bold text-sm text-[#0F172A] flex items-center gap-2">
                <Receipt className="w-4 h-4 text-[#0032A0]" />
                GST Invoices ({summary?.invoices.length ?? 0})
              </h2>
              <a href={payUrl} className="inline-flex items-center gap-1 text-xs font-semibold text-[#0032A0] hover:underline">
                Go to Manual Payment Page <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-[#E2E8F0] font-mono text-[11px] text-slate-500 uppercase">
                    <th className="py-2.5 px-4">Invoice #</th>
                    <th className="py-2.5 px-4">Description</th>
                    <th className="py-2.5 px-4">Total / Paid / Due</th>
                    <th className="py-2.5 px-4">Due Date</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!summary?.invoices.length ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-500">
                        No GST subscription invoices issued for this account.
                      </td>
                    </tr>
                  ) : (
                    summary.invoices.map((inv) => {
                      const paid = inv.paidAmount ?? (inv.status === 'PAID' ? inv.totalAmount : 0);
                      const due = inv.balanceDue ?? Math.max(0, inv.totalAmount - paid);
                      return (
                        <tr key={inv.id} className="hover:bg-slate-50/60">
                          <td className="py-3 px-4 font-mono font-semibold text-[#0F172A]">{inv.invoiceNumber}</td>
                          <td className="py-3 px-4 text-slate-600">{inv.description}</td>
                          <td className="py-3 px-4 font-mono tabular-nums">
                            <strong>{formatCurrencyINR(inv.totalAmount)}</strong>
                            <span className="text-slate-500">
                              {' '}
                              · Paid {formatCurrencyINR(paid)} · Due {formatCurrencyINR(due)}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-500">{inv.dueDate.slice(0, 10)}</td>
                          <td className="py-3 px-4 font-mono font-semibold">
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] ${
                                inv.status === 'PAID'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : inv.status === 'PARTIAL'
                                  ? 'bg-blue-50 text-[#0032A0]'
                                  : inv.status === 'REFUNDED'
                                  ? 'bg-slate-100 text-slate-600'
                                  : 'bg-amber-50 text-amber-800'
                              }`}
                            >
                              {inv.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            {due > 0 && inv.status !== 'VOID' && inv.status !== 'REFUNDED' ? (
                              <a
                                href={payUrl}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#0032A0] text-white rounded text-[11px] font-semibold"
                              >
                                Pay Due
                              </a>
                            ) : (
                              <span className="text-[11px] font-mono text-emerald-700 inline-flex items-center gap-1">
                                <CheckCircle2 className="w-3 h-3" /> Settled
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Payment History & Official Receipts */}
          <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
              <h2 className="font-display font-bold text-sm text-[#0F172A] flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#0032A0]" />
                Payment Ledger &amp; Receipts ({summary?.payments.length ?? 0})
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-[#E2E8F0] font-mono text-[11px] text-slate-500 uppercase">
                    <th className="py-2.5 px-4">Reference / UTR</th>
                    <th className="py-2.5 px-4">Date &amp; Method</th>
                    <th className="py-2.5 px-4">Amount</th>
                    <th className="py-2.5 px-4">Verification Source</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!summary?.payments.length ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-500">
                        No payment transactions recorded yet.
                      </td>
                    </tr>
                  ) : (
                    summary.payments.map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50/60">
                        <td className="py-3 px-4 font-mono">
                          <div className="font-semibold text-[#0F172A]">{p.gatewayPaymentId}</div>
                          <div className="text-[11px] text-slate-500">{p.utrOrReference || '—'}</div>
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-600">
                          {(p.paidDate || p.createdAt).slice(0, 10)} · {p.paymentMode || p.gateway}
                        </td>
                        <td className="py-3 px-4 font-mono font-bold text-[#0F172A]">
                          {formatCurrencyINR(p.amount)}
                        </td>
                        <td className="py-3 px-4 font-mono text-[11px]">
                          {p.verificationSource === 'GATEWAY_VERIFIED'
                            ? 'Gateway Verified'
                            : p.verificationSource === 'MANUAL_OWNER'
                            ? 'Manually Recorded (Owner)'
                            : 'Client Proof Submission'}
                        </td>
                        <td className="py-3 px-4 font-mono font-semibold">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] ${
                              p.status === 'VERIFIED'
                                ? 'bg-emerald-50 text-emerald-700'
                                : p.status === 'PENDING'
                                ? 'bg-amber-50 text-amber-800'
                                : 'bg-red-50 text-red-700'
                            }`}
                          >
                            {p.status}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            disabled={receiptLoading}
                            onClick={() => handleOpenReceipt(p.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#E2E8F0] rounded hover:bg-slate-50 font-semibold text-[#0032A0]"
                          >
                            <Printer className="w-3 h-3" />
                            Receipt
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Subscription & Trial Timelines + Support Ticket Form */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6 bg-white border border-[#E2E8F0] rounded-xl p-5 space-y-4">
              <h2 className="font-display font-bold text-sm text-[#0F172A] flex items-center gap-2">
                <History className="w-4 h-4 text-[#0032A0]" />
                Subscription &amp; Trial History
              </h2>
              <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                {!(summary?.subscriptionHistory.length || summary?.trialHistory.length) ? (
                  <p className="text-xs text-slate-500">No subscription or trial lifecycle changes recorded yet.</p>
                ) : (
                  <>
                    {summary?.subscriptionHistory.map((h) => (
                      <div key={h.id} className="p-3 rounded-lg bg-slate-50 border border-[#E2E8F0] text-xs space-y-0.5">
                        <div className="flex items-center justify-between font-mono">
                          <span className="font-bold text-[#0032A0]">SUB: {h.action}</span>
                          <span className="text-[11px] text-slate-400">{new Date(h.timestamp).toLocaleString()}</span>
                        </div>
                        <p className="text-[#0F172A] font-medium">
                          {h.fromPlanCode || '—'} → {h.toPlanCode || '—'} ({h.toStatus || '—'})
                        </p>
                        <p className="text-slate-600">{h.reason}</p>
                      </div>
                    ))}
                    {summary?.trialHistory.map((t) => (
                      <div key={t.id} className="p-3 rounded-lg bg-blue-50/40 border border-blue-200 text-xs space-y-0.5">
                        <div className="flex items-center justify-between font-mono">
                          <span className="font-bold text-[#0032A0]">TRIAL: {t.action}</span>
                          <span className="text-[11px] text-slate-400">{new Date(t.timestamp).toLocaleString()}</span>
                        </div>
                        <p className="text-[#0F172A] font-mono text-[11px]">
                          {t.fromExpiryDate ? t.fromExpiryDate.slice(0, 10) : '—'} →{' '}
                          {t.toExpiryDate ? t.toExpiryDate.slice(0, 10) : '—'}
                          {t.policy ? ` · Policy: ${t.policy}` : ''}
                        </p>
                        <p className="text-slate-600">{t.notes}</p>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>

            <div className="lg:col-span-6 bg-white border border-[#E2E8F0] rounded-xl p-5 space-y-4">
              <h2 className="font-display font-bold text-sm text-[#0F172A] flex items-center gap-2">
                <MessageSquarePlus className="w-4 h-4 text-[#0032A0]" />
                Contact Platform Owner / Support Inquiry
              </h2>
              <form onSubmit={handleSubmitTicket} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Category</label>
                    <select
                      value={category}
                      onChange={(e) => setCategory(e.target.value as SupportTicket['category'])}
                      className="w-full px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white"
                    >
                      <option value="BILLING">BILLING</option>
                      <option value="TRIAL">TRIAL</option>
                      <option value="SUBSCRIPTION">SUBSCRIPTION</option>
                      <option value="TECHNICAL">TECHNICAL</option>
                      <option value="GENERAL">GENERAL</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Priority</label>
                    <select
                      value={priority}
                      onChange={(e) => setPriority(e.target.value as SupportTicket['priority'])}
                      className="w-full px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white"
                    >
                      <option value="LOW">LOW</option>
                      <option value="MEDIUM">MEDIUM</option>
                      <option value="HIGH">HIGH</option>
                      <option value="URGENT">URGENT</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Subject *</label>
                  <input
                    type="text"
                    required
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="e.g. Request plan upgrade or GST invoice verification"
                    className="w-full px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Message *</label>
                  <textarea
                    rows={3}
                    required
                    value={ticketMessage}
                    onChange={(e) => setTicketMessage(e.target.value)}
                    placeholder="Describe your request for the SALAR Tech Platform Owner..."
                    className="w-full px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submittingTicket}
                  className="px-4 py-2 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-60"
                >
                  {submittingTicket ? 'Sending Inquiry...' : 'Send Inquiry to Owner'}
                </button>
              </form>

              {summary && summary.supportTickets.length > 0 && (
                <div className="pt-3 border-t border-[#E2E8F0] space-y-2 max-h-48 overflow-y-auto">
                  <p className="text-[11px] font-mono font-bold text-slate-500 uppercase">Your Support Tickets</p>
                  {summary.supportTickets.map((t) => (
                    <div key={t.id} className="p-2.5 rounded-lg bg-slate-50 border border-[#E2E8F0] text-xs space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[#0F172A]">{t.subject}</span>
                        <span className="font-mono text-[10px] font-bold px-2 py-0.5 rounded bg-blue-50 text-[#0032A0]">
                          {t.status}
                        </span>
                      </div>
                      <p className="text-slate-600">{t.message}</p>
                      {t.ownerReply && (
                        <div className="p-2 rounded bg-emerald-50 border border-emerald-200 text-emerald-900">
                          <span className="font-semibold">Owner Reply:</span> {t.ownerReply}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Official Receipt Modal */}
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

            <div className="p-3 rounded-lg bg-slate-50 border border-[#E2E8F0] text-xs space-y-1">
              <p className="font-semibold text-[#0F172A]">{receipt.instituteName}</p>
              <p className="font-mono text-slate-500">
                {receipt.organizationId} · {receipt.billingEmail}
              </p>
              <p className="text-slate-600">{receipt.description}</p>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs font-mono">
              <div className="p-2.5 rounded border border-[#E2E8F0]">
                <p className="text-slate-500">Amount Paid</p>
                <p className="font-bold text-base text-[#0F172A]">{formatCurrencyINR(receipt.amount)}</p>
              </div>
              <div className="p-2.5 rounded border border-[#E2E8F0]">
                <p className="text-slate-500">Status</p>
                <p className="font-bold text-base text-emerald-700">{receipt.status}</p>
              </div>
              <div>
                <p className="text-slate-500">Mode</p>
                <p className="font-semibold text-[#0F172A]">{receipt.paymentMode}</p>
              </div>
              <div>
                <p className="text-slate-500">UTR / Ref</p>
                <p className="font-semibold text-[#0F172A]">{receipt.utrOrReference}</p>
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
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50"
              >
                <Printer className="w-3.5 h-3.5" />
                Print Receipt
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
