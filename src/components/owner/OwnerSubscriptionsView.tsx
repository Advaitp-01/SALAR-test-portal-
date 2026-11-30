import React, { useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Ban,
  CalendarClock,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  X,
} from 'lucide-react';
import { formatCurrencyINR } from '../../lib/portalService';
import { salarApi } from '../../lib/salarApi';
import type {
  BillingCycle,
  OwnerBootstrapData,
  PlanCode,
  SubscriptionRecord,
} from '../../types/salar';

interface OwnerSubscriptionsViewProps {
  data: OwnerBootstrapData;
  onRefresh: () => Promise<void>;
}

const PLAN_ORDER: Record<PlanCode, number> = {
  STARTER: 1,
  PRO: 2,
  ENTERPRISE: 3,
};

type LifecycleModalMode =
  | 'UPGRADE'
  | 'DOWNGRADE'
  | 'EXTEND'
  | 'UPDATE_EXPIRY'
  | 'ASSIGN_PLAN'
  | 'CANCEL'
  | 'SUSPEND';

export const OwnerSubscriptionsView: React.FC<OwnerSubscriptionsViewProps> = ({
  data,
  onRefresh,
}) => {
  const todayStr = () => new Date().toISOString().slice(0, 10);
  const addDaysStr = (base: string, days: number) => {
    const dt = new Date(`${base || todayStr()}T00:00:00Z`);
    if (Number.isNaN(dt.getTime())) return todayStr();
    dt.setUTCDate(dt.getUTCDate() + days);
    return dt.toISOString().slice(0, 10);
  };

  const assignableOrgs = useMemo(
    () => data.organizations.filter((o) => o.status !== 'ARCHIVED'),
    [data.organizations]
  );

  // Create / Assign Subscription State
  const [createOrgId, setCreateOrgId] = useState(assignableOrgs[0]?.id || '');
  const [createPlan, setCreatePlan] = useState<PlanCode>('PRO');
  const [createCycle, setCreateCycle] = useState<BillingCycle>('MONTHLY');
  const [createStart, setCreateStart] = useState(() => todayStr());
  const [createEnd, setCreateEnd] = useState(() => addDaysStr(todayStr(), 30));
  const [createCustomPrice, setCreateCustomPrice] = useState('');
  const [createAutoRenew, setCreateAutoRenew] = useState(true);
  const [createGenInvoice, setCreateGenInvoice] = useState(true);
  const [createReason, setCreateReason] = useState('Subscription assigned by Platform Owner');

  // Filter & Search
  const [statusFilter, setStatusFilter] = useState<
    'ALL' | SubscriptionRecord['status']
  >('ALL');
  const [search, setSearch] = useState('');

  // Lifecycle Action Modal
  const [modalSub, setModalSub] = useState<SubscriptionRecord | null>(null);
  const [modalMode, setModalMode] = useState<LifecycleModalMode>('UPGRADE');
  const [modalPlan, setModalPlan] = useState<PlanCode>('PRO');
  const [modalCycle, setModalCycle] = useState<BillingCycle>('MONTHLY');
  const [modalExtraDays, setModalExtraDays] = useState('30');
  const [modalStart, setModalStart] = useState(() => todayStr());
  const [modalEnd, setModalEnd] = useState(() => addDaysStr(todayStr(), 30));
  const [modalCustomPrice, setModalCustomPrice] = useState('');
  const [modalGenInvoice, setModalGenInvoice] = useState(false);
  const [modalReason, setModalReason] = useState('');

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const stats = useMemo(() => {
    const subs = data.subscriptions;
    return {
      active: subs.filter((s) => s.status === 'ACTIVE').length,
      trial: subs.filter((s) => s.billingCycle === 'TRIAL').length,
      suspended: subs.filter((s) => s.status === 'SUSPENDED' || s.status === 'PAST_DUE').length,
      cancelled: subs.filter((s) => s.status === 'CANCELLED' || s.status === 'EXPIRED').length,
    };
  }, [data.subscriptions]);

  const filteredSubs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return data.subscriptions.filter((sub) => {
      if (statusFilter !== 'ALL' && sub.status !== statusFilter) return false;
      if (!q) return true;
      return (
        sub.organizationName.toLowerCase().includes(q) ||
        sub.organizationId.toLowerCase().includes(q) ||
        sub.id.toLowerCase().includes(q) ||
        sub.planCode.toLowerCase().includes(q)
      );
    });
  }, [data.subscriptions, statusFilter, search]);

  const historyList = data.subscriptionHistory || [];

  const handleCyclePreset = (cycle: BillingCycle) => {
    setCreateCycle(cycle);
    const map: Record<BillingCycle, number> = {
      TRIAL: 14,
      MONTHLY: 30,
      QUARTERLY: 90,
      YEARLY: 365,
      CUSTOM: 30,
    };
    setCreateEnd(addDaysStr(createStart || todayStr(), map[cycle]));
  };

  const handleCreateSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createOrgId) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await salarApi.createSubscription({
        organizationId: createOrgId,
        planCode: createPlan,
        billingCycle: createCycle,
        startDate: createStart,
        expirationDate: createEnd,
        customPrice: createCustomPrice.trim() ? Number(createCustomPrice) : undefined,
        autoRenew: createAutoRenew,
        generateInvoice: createGenInvoice,
        reason: createReason.trim() || undefined,
      });
      setMsg(
        `Created/updated ${res.subscription.planCode} (${res.subscription.billingCycle}) subscription for ${res.organization.instituteName} valid until ${res.subscription.currentPeriodEnd.slice(0, 10)}.`
      );
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to create subscription.');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickAction = async (
    sub: SubscriptionRecord,
    action: 'activate' | 'renew' | 'reactivate'
  ) => {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await salarApi.subscriptionAction(sub.organizationId, action, {
        reason: `Owner executed ${action.toUpperCase()} from Subscription Lifecycle console`,
      });
      setMsg(
        `Executed ${action.toUpperCase()} for ${res.organization.instituteName} (${res.subscription.status}, ends ${res.subscription.currentPeriodEnd.slice(0, 10)}).`
      );
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : `Failed to ${action} subscription.`);
    } finally {
      setBusy(false);
    }
  };

  const openModal = (sub: SubscriptionRecord, mode: LifecycleModalMode) => {
    setErr('');
    setModalSub(sub);
    setModalMode(mode);
    const defaultPlan: PlanCode =
      mode === 'UPGRADE'
        ? sub.planCode === 'STARTER'
          ? 'PRO'
          : 'ENTERPRISE'
        : mode === 'DOWNGRADE'
        ? sub.planCode === 'ENTERPRISE'
          ? 'PRO'
          : 'STARTER'
        : sub.planCode;
    setModalPlan(defaultPlan);
    setModalCycle(sub.billingCycle === 'TRIAL' && mode !== 'UPDATE_EXPIRY' ? 'MONTHLY' : sub.billingCycle);
    setModalExtraDays('30');
    setModalStart(sub.currentPeriodStart.slice(0, 10));
    setModalEnd(sub.currentPeriodEnd.slice(0, 10));
    setModalCustomPrice('');
    setModalGenInvoice(mode === 'UPGRADE' || mode === 'ASSIGN_PLAN');
    setModalReason('');
  };

  const handleModalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalSub) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const actionMap: Record<
        LifecycleModalMode,
        | 'upgrade'
        | 'downgrade'
        | 'extend'
        | 'update-expiry'
        | 'assign-plan'
        | 'cancel'
        | 'suspend'
      > = {
        UPGRADE: 'upgrade',
        DOWNGRADE: 'downgrade',
        EXTEND: 'extend',
        UPDATE_EXPIRY: 'update-expiry',
        ASSIGN_PLAN: 'assign-plan',
        CANCEL: 'cancel',
        SUSPEND: 'suspend',
      };
      const res = await salarApi.subscriptionAction(
        modalSub.organizationId,
        actionMap[modalMode],
        {
          planCode:
            modalMode === 'UPGRADE' || modalMode === 'DOWNGRADE' || modalMode === 'ASSIGN_PLAN'
              ? modalPlan
              : undefined,
          billingCycle:
            modalMode === 'UPGRADE' ||
            modalMode === 'DOWNGRADE' ||
            modalMode === 'ASSIGN_PLAN' ||
            modalMode === 'UPDATE_EXPIRY'
              ? modalCycle
              : undefined,
          extraDays: modalMode === 'EXTEND' ? Number(modalExtraDays) || 30 : undefined,
          startDate: modalMode === 'UPDATE_EXPIRY' ? modalStart : undefined,
          expirationDate: modalMode === 'UPDATE_EXPIRY' ? modalEnd : undefined,
          customPrice: modalCustomPrice.trim() ? Number(modalCustomPrice) : undefined,
          generateInvoice: modalGenInvoice,
          reason: modalReason.trim() || `${modalMode} executed by Platform Owner`,
        }
      );
      setMsg(
        `Updated subscription for ${res.organization.instituteName}: ${res.subscription.planCode} (${res.subscription.status}) until ${res.subscription.currentPeriodEnd.slice(0, 10)}.`
      );
      setModalSub(null);
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Subscription action failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {msg && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          {msg}
        </div>
      )}
      {err && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
          {err}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
          <p className="text-[11px] font-mono text-slate-500 uppercase">Active Subscriptions</p>
          <p className="font-display font-bold text-2xl text-emerald-700 tabular-nums mt-1">
            {stats.active}
          </p>
          <p className="text-xs text-slate-500 mt-1">MRR {formatCurrencyINR(data.computedMetrics.mrr)}</p>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
          <p className="text-[11px] font-mono text-slate-500 uppercase">Trial Subscriptions</p>
          <p className="font-display font-bold text-2xl text-[#0032A0] tabular-nums mt-1">
            {stats.trial}
          </p>
          <p className="text-xs text-slate-500 mt-1">Eligible for conversion</p>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
          <p className="text-[11px] font-mono text-slate-500 uppercase">Suspended / Past Due</p>
          <p className="font-display font-bold text-2xl text-amber-700 tabular-nums mt-1">
            {stats.suspended}
          </p>
          <p className="text-xs text-slate-500 mt-1">Access restricted or grace</p>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
          <p className="text-[11px] font-mono text-slate-500 uppercase">Cancelled / Expired</p>
          <p className="font-display font-bold text-2xl text-red-700 tabular-nums mt-1">
            {stats.cancelled}
          </p>
          <p className="text-xs text-slate-500 mt-1">Can be reactivated anytime</p>
        </div>
      </div>

      {/* Create / Assign Subscription Form */}
      <form
        onSubmit={handleCreateSubscription}
        className="bg-white border border-[#E2E8F0] rounded-xl p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
          <div className="flex items-center gap-2">
            <Repeat className="w-4 h-4 text-[#0032A0]" />
            <h2 className="font-display font-bold text-sm text-[#0F172A]">
              Create or Assign Client Subscription Plan
            </h2>
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            Transactional · Synchronizes Organization, License &amp; Client Portal
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          <div className="lg:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1">Client Organization</label>
            <select
              required
              value={createOrgId}
              onChange={(e) => setCreateOrgId(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
            >
              {assignableOrgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.instituteName} ({o.id} · {o.planCode})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Plan Tier</label>
            <select
              value={createPlan}
              onChange={(e) => setCreatePlan(e.target.value as PlanCode)}
              className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
            >
              <option value="STARTER">STARTER</option>
              <option value="PRO">PRO</option>
              <option value="ENTERPRISE">ENTERPRISE</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Billing Cycle</label>
            <select
              value={createCycle}
              onChange={(e) => handleCyclePreset(e.target.value as BillingCycle)}
              className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
            >
              <option value="MONTHLY">MONTHLY</option>
              <option value="QUARTERLY">QUARTERLY</option>
              <option value="YEARLY">YEARLY</option>
              <option value="CUSTOM">CUSTOM</option>
              <option value="TRIAL">TRIAL</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Period Start</label>
            <input
              type="date"
              required
              value={createStart}
              onChange={(e) => setCreateStart(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Period Expiry</label>
            <input
              type="date"
              required
              value={createEnd}
              onChange={(e) => setCreateEnd(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div className="sm:col-span-3">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Custom Base Price (INR, optional)
            </label>
            <input
              type="number"
              min={0}
              value={createCustomPrice}
              onChange={(e) => setCreateCustomPrice(e.target.value)}
              placeholder="Plan default price"
              className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div className="sm:col-span-5">
            <label className="block text-xs font-semibold text-slate-700 mb-1">Audit Reason / Note</label>
            <input
              type="text"
              value={createReason}
              onChange={(e) => setCreateReason(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div className="sm:col-span-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-col gap-1 text-xs text-slate-700">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createAutoRenew}
                  onChange={(e) => setCreateAutoRenew(e.target.checked)}
                />
                Auto-Renew
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createGenInvoice}
                  onChange={(e) => setCreateGenInvoice(e.target.checked)}
                />
                Issue Pending GST Invoice
              </label>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a] disabled:opacity-60"
            >
              <Plus className="w-4 h-4" />
              Save Subscription
            </button>
          </div>
        </div>
      </form>

      {/* Subscriptions Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['ALL', 'ACTIVE', 'GRACE_PERIOD', 'PAST_DUE', 'SUSPENDED', 'CANCELLED', 'EXPIRED'] as const).map(
              (st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                    statusFilter === st
                      ? 'bg-[#0032A0] text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {st}
                </button>
              )
            )}
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search institute, plan, sub ID..."
              className="w-full pl-9 pr-3 py-1.5 text-xs border border-[#E2E8F0] rounded-lg"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-slate-50 text-[11px] font-mono text-slate-500 uppercase">
                <th className="py-3 px-4">Client &amp; Sub ID</th>
                <th className="py-3 px-4">Plan &amp; Cycle</th>
                <th className="py-3 px-4">Total (incl. GST)</th>
                <th className="py-3 px-4">Validity Window</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Lifecycle Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredSubs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-xs text-slate-500">
                    No subscriptions match the selected filter.
                  </td>
                </tr>
              ) : (
                filteredSubs.map((sub) => {
                  const daysLeft = Math.ceil(
                    (new Date(sub.currentPeriodEnd).getTime() - Date.now()) / 86400000
                  );
                  return (
                    <tr key={sub.id} className="hover:bg-slate-50/70 align-top">
                      <td className="py-3.5 px-4">
                        <p className="font-semibold text-[#0F172A]">{sub.organizationName}</p>
                        <p className="text-[11px] font-mono text-[#0032A0]">
                          {sub.organizationId} · {sub.id}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs">
                        <span className="font-bold text-[#0F172A]">{sub.planCode}</span>
                        <p className="text-[11px] text-slate-500">
                          {sub.billingCycle} · Auto-renew: {sub.autoRenew ? 'ON' : 'OFF'}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs font-bold text-[#0F172A] tabular-nums">
                        {formatCurrencyINR(sub.totalAmount)}
                        <p className="text-[11px] font-normal text-slate-500">
                          Base {formatCurrencyINR(sub.baseAmount)} + {sub.gstPercent}% GST
                        </p>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs tabular-nums whitespace-nowrap">
                        <p>
                          {sub.currentPeriodStart.slice(0, 10)} → {sub.currentPeriodEnd.slice(0, 10)}
                        </p>
                        <p
                          className={`text-[11px] font-semibold ${
                            daysLeft <= 0
                              ? 'text-red-600'
                              : daysLeft <= 7
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                          }`}
                        >
                          {daysLeft <= 0 ? 'Expired' : `${daysLeft}d remaining`}
                        </p>
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-block text-[11px] font-mono px-2 py-0.5 rounded font-semibold ${
                            sub.status === 'ACTIVE'
                              ? 'bg-emerald-50 text-emerald-700'
                              : sub.status === 'SUSPENDED' || sub.status === 'PAST_DUE' || sub.status === 'GRACE_PERIOD'
                              ? 'bg-amber-50 text-amber-800'
                              : 'bg-red-50 text-red-700'
                          }`}
                        >
                          {sub.status}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1 max-w-[340px]">
                          {sub.status !== 'ACTIVE' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                handleQuickAction(
                                  sub,
                                  sub.status === 'CANCELLED' || sub.status === 'SUSPENDED'
                                    ? 'reactivate'
                                    : 'activate'
                                )
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-700"
                            >
                              <PlayCircle className="w-3 h-3" />
                              {sub.status === 'CANCELLED' || sub.status === 'SUSPENDED'
                                ? 'Reactivate'
                                : 'Activate'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleQuickAction(sub, 'renew')}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold bg-[#0032A0] text-white rounded hover:bg-[#00257a]"
                          >
                            <RefreshCw className="w-3 h-3" />
                            Renew
                          </button>
                          {PLAN_ORDER[sub.planCode] < 3 && (
                            <button
                              type="button"
                              onClick={() => openModal(sub, 'UPGRADE')}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold border border-blue-200 text-[#0032A0] rounded hover:bg-blue-50"
                            >
                              <ArrowUpRight className="w-3 h-3" />
                              Upgrade
                            </button>
                          )}
                          {PLAN_ORDER[sub.planCode] > 1 && (
                            <button
                              type="button"
                              onClick={() => openModal(sub, 'DOWNGRADE')}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold border border-[#E2E8F0] text-slate-700 rounded hover:bg-slate-50"
                            >
                              <ArrowDownRight className="w-3 h-3" />
                              Downgrade
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openModal(sub, 'EXTEND')}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold border border-[#E2E8F0] text-slate-700 rounded hover:bg-slate-50"
                          >
                            <CalendarClock className="w-3 h-3" />
                            Extend
                          </button>
                          <button
                            type="button"
                            onClick={() => openModal(sub, 'UPDATE_EXPIRY')}
                            className="px-2 py-1 text-[11px] font-semibold border border-[#E2E8F0] text-slate-700 rounded hover:bg-slate-50"
                          >
                            Set Dates
                          </button>
                          <button
                            type="button"
                            onClick={() => openModal(sub, 'ASSIGN_PLAN')}
                            className="px-2 py-1 text-[11px] font-semibold border border-[#E2E8F0] text-slate-700 rounded hover:bg-slate-50"
                          >
                            Assign Plan
                          </button>
                          {sub.status !== 'SUSPENDED' && (
                            <button
                              type="button"
                              onClick={() => openModal(sub, 'SUSPEND')}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold border border-amber-200 text-amber-800 rounded hover:bg-amber-50"
                            >
                              <PauseCircle className="w-3 h-3" />
                              Suspend
                            </button>
                          )}
                          {sub.status !== 'CANCELLED' && (
                            <button
                              type="button"
                              onClick={() => openModal(sub, 'CANCEL')}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold border border-red-200 text-red-700 rounded hover:bg-red-50"
                            >
                              <Ban className="w-3 h-3" />
                              Cancel
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Subscription History Ledger */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#0032A0]" />
            <h3 className="font-display font-bold text-sm text-[#0F172A]">
              Subscription Lifecycle History Ledger
            </h3>
          </div>
          <span className="text-xs font-mono text-slate-500">{historyList.length} Events</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-slate-50 text-[11px] font-mono text-slate-500 uppercase">
                <th className="py-3 px-4">Timestamp</th>
                <th className="py-3 px-4">Client</th>
                <th className="py-3 px-4">Action</th>
                <th className="py-3 px-4">Transition</th>
                <th className="py-3 px-4">Actor &amp; Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {historyList.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-xs text-slate-500">
                    No subscription transitions logged yet.
                  </td>
                </tr>
              ) : (
                historyList.slice(0, 50).map((h) => (
                  <tr key={h.id}>
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {new Date(h.timestamp).toLocaleString()}
                    </td>
                    <td className="py-3 px-4">
                      <p className="text-xs font-semibold text-[#0F172A]">{h.organizationName}</p>
                      <p className="text-[11px] font-mono text-slate-500">{h.organizationId}</p>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs font-semibold text-[#0032A0]">
                      {h.action}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-700">
                      <span>
                        {h.fromPlanCode || '—'} → <strong>{h.toPlanCode || '—'}</strong>
                      </span>
                      {(h.fromStatus || h.toStatus) && (
                        <p className="text-[11px] text-slate-500">
                          {h.fromStatus || '—'} → {h.toStatus || '—'}
                          {h.toPeriodEnd ? ` · End ${h.toPeriodEnd.slice(0, 10)}` : ''}
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      <p className="font-mono text-[11px] text-slate-500">{h.actor}</p>
                      <p>{h.reason}</p>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Lifecycle Modal */}
      {modalSub && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-lg max-h-[92dvh] overflow-y-auto p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <p className="text-xs font-mono text-[#0032A0]">
                  {modalSub.organizationId} · {modalMode}
                </p>
                <h3 className="font-display font-bold text-base text-[#0F172A]">
                  {modalSub.organizationName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setModalSub(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleModalSubmit} className="space-y-3.5">
              {(modalMode === 'UPGRADE' ||
                modalMode === 'DOWNGRADE' ||
                modalMode === 'ASSIGN_PLAN') && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Target Plan</label>
                    <select
                      value={modalPlan}
                      onChange={(e) => setModalPlan(e.target.value as PlanCode)}
                      className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                    >
                      <option value="STARTER">STARTER</option>
                      <option value="PRO">PRO</option>
                      <option value="ENTERPRISE">ENTERPRISE</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Billing Cycle</label>
                    <select
                      value={modalCycle}
                      onChange={(e) => setModalCycle(e.target.value as BillingCycle)}
                      className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                    >
                      <option value="MONTHLY">MONTHLY</option>
                      <option value="QUARTERLY">QUARTERLY</option>
                      <option value="YEARLY">YEARLY</option>
                      <option value="CUSTOM">CUSTOM</option>
                    </select>
                  </div>
                </div>
              )}

              {modalMode === 'EXTEND' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Extend Subscription By (Days) *
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    max={3650}
                    value={modalExtraDays}
                    onChange={(e) => setModalExtraDays(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              )}

              {modalMode === 'UPDATE_EXPIRY' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Start Date</label>
                    <input
                      type="date"
                      required
                      value={modalStart}
                      onChange={(e) => setModalStart(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Expiry Date *</label>
                    <input
                      type="date"
                      required
                      value={modalEnd}
                      onChange={(e) => setModalEnd(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                    />
                  </div>
                </div>
              )}

              {(modalMode === 'UPGRADE' ||
                modalMode === 'DOWNGRADE' ||
                modalMode === 'ASSIGN_PLAN') && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Custom Subtotal Override (INR, optional)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={modalCustomPrice}
                      onChange={(e) => setModalCustomPrice(e.target.value)}
                      placeholder="Leave blank for plan rate"
                      className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                    />
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={modalGenInvoice}
                      onChange={(e) => setModalGenInvoice(e.target.checked)}
                    />
                    Generate pending GST invoice for this plan change
                  </label>
                </>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Reason / Audit Note</label>
                <input
                  type="text"
                  required={modalMode === 'CANCEL' || modalMode === 'SUSPEND'}
                  value={modalReason}
                  onChange={(e) => setModalReason(e.target.value)}
                  placeholder="Enter reason for audit log"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setModalSub(null)}
                  className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className={`px-4 py-2 text-xs font-semibold text-white rounded-lg ${
                    modalMode === 'CANCEL'
                      ? 'bg-red-600 hover:bg-red-700'
                      : modalMode === 'SUSPEND'
                      ? 'bg-amber-600 hover:bg-amber-700'
                      : 'bg-[#0032A0] hover:bg-[#00257a]'
                  }`}
                >
                  {busy ? 'Applying...' : `Confirm ${modalMode.replace('_', ' ')}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
