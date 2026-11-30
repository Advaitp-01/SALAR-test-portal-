import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  CalendarPlus,
  Check,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  History,
  PauseCircle,
  PlayCircle,
  Plus,
  Search,
  Share2,
  ShieldAlert,
  Sliders,
  StopCircle,
  X,
} from 'lucide-react';
import { formatCurrencyINR } from '../../lib/portalService';
import { salarApi } from '../../lib/salarApi';
import type {
  BillingCycle,
  ClientAccessPolicy,
  DeploymentType,
  ManualPaymentMode,
  Organization,
  OwnerBootstrapData,
  PlanCode,
} from '../../types/salar';
import { ShareClientPortalModal } from './ShareClientPortalModal';

interface OwnerTrialPortalsViewProps {
  data: OwnerBootstrapData;
  onRefresh: () => Promise<void>;
}

const DURATION_PRESETS = [3, 7, 14, 30, 60, 90] as const;

const POLICY_LABELS: Record<ClientAccessPolicy, string> = {
  BLOCK_ALL: 'Block Portal Completely',
  READ_ONLY: 'Read-Only Access',
  GRACE_PERIOD: 'Grace Period Access',
};

export const OwnerTrialPortalsView: React.FC<OwnerTrialPortalsViewProps> = ({ data, onRefresh }) => {
  const todayStr = () => new Date().toISOString().slice(0, 10);
  const addDaysStr = (baseStr: string, days: number) => {
    const dt = new Date(`${baseStr || todayStr()}T00:00:00Z`);
    if (Number.isNaN(dt.getTime())) return todayStr();
    dt.setUTCDate(dt.getUTCDate() + days);
    return dt.toISOString().slice(0, 10);
  };
  const countDaysBetween = (startStr: string, endStr: string) => {
    const s = new Date(`${startStr}T00:00:00Z`).getTime();
    const e = new Date(`${endStr}T00:00:00Z`).getTime();
    if (Number.isNaN(s) || Number.isNaN(e)) return 0;
    return Math.max(0, Math.round((e - s) / (1000 * 60 * 60 * 24)));
  };
  const getDaysRemaining = (expIso?: string) => {
    if (!expIso) return null;
    return Math.ceil((new Date(expIso).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
  };

  const [assignMode, setAssignMode] = useState<'EXISTING' | 'NEW'>('EXISTING');
  const [search, setSearch] = useState('');
  const [trialFilter, setTrialFilter] = useState<'ALL' | 'ACTIVE' | 'EXPIRING' | 'EXPIRED' | 'CONVERTED'>('ALL');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [copiedId, setCopiedId] = useState('');
  const [bannerOrg, setBannerOrg] = useState<Organization | null>(null);
  const [shareOrg, setShareOrg] = useState<Organization | null>(null);

  // Assign Trial to Existing Client state
  const assignableOrgs = useMemo(
    () => data.organizations.filter((o) => o.status !== 'ARCHIVED'),
    [data.organizations]
  );
  const [existingOrgId, setExistingOrgId] = useState<string>(() => {
    const firstNonRoot = assignableOrgs.find((o) => o.id !== 'SALAR-ORG-00001');
    return firstNonRoot?.id || assignableOrgs[0]?.id || '';
  });
  const [existingTier, setExistingTier] = useState<PlanCode>('PRO');
  const [existingStart, setExistingStart] = useState<string>(() => todayStr());
  const [existingEnd, setExistingEnd] = useState<string>(() => addDaysStr(todayStr(), 14));
  const [existingPolicy, setExistingPolicy] = useState<ClientAccessPolicy>('BLOCK_ALL');
  const [existingGraceDays, setExistingGraceDays] = useState<string>('7');
  const [existingNotes, setExistingNotes] = useState<string>('14-day pilot trial portal approved by SALAR Owner');

  useEffect(() => {
    if (!assignableOrgs.length) return;
    if (!existingOrgId || !assignableOrgs.some((o) => o.id === existingOrgId)) {
      const firstNonRoot = assignableOrgs.find((o) => o.id !== 'SALAR-ORG-00001') || assignableOrgs[0];
      if (firstNonRoot) {
        setExistingOrgId(firstNonRoot.id);
        setExistingTier(firstNonRoot.planCode);
        setExistingPolicy(firstNonRoot.clientAccessPolicy || 'BLOCK_ALL');
        setExistingGraceDays(String(firstNonRoot.graceDays ?? 7));
      }
    }
  }, [assignableOrgs, existingOrgId]);

  // Provision New Trial Portal state
  const [newInstituteName, setNewInstituteName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newContactPerson, setNewContactPerson] = useState('');
  const [newMobile, setNewMobile] = useState('');
  const [newCity, setNewCity] = useState('');
  const [newStateName, setNewStateName] = useState('');
  const [newTier, setNewTier] = useState<PlanCode>('PRO');
  const [newDeploymentType, setNewDeploymentType] = useState<DeploymentType>('SHARED_MULTI_TENANT');
  const [newAllocId, setNewAllocId] = useState('');
  const [newStart, setNewStart] = useState<string>(() => todayStr());
  const [newEnd, setNewEnd] = useState<string>(() => addDaysStr(todayStr(), 14));
  const [newPasscode, setNewPasscode] = useState('');
  const [newPolicy, setNewPolicy] = useState<ClientAccessPolicy>('BLOCK_ALL');
  const [newGraceDays, setNewGraceDays] = useState<string>('7');

  // Edit Trial Dates / Policy Modal
  const [editOrg, setEditOrg] = useState<Organization | null>(null);
  const [editTier, setEditTier] = useState<PlanCode>('PRO');
  const [editStart, setEditStart] = useState<string>(() => todayStr());
  const [editEnd, setEditEnd] = useState<string>(() => addDaysStr(todayStr(), 14));
  const [editPolicy, setEditPolicy] = useState<ClientAccessPolicy>('BLOCK_ALL');
  const [editGraceDays, setEditGraceDays] = useState<string>('7');
  const [editNotes, setEditNotes] = useState('');

  // End Trial Immediately Modal
  const [endOrg, setEndOrg] = useState<Organization | null>(null);
  const [endPolicy, setEndPolicy] = useState<ClientAccessPolicy>('BLOCK_ALL');
  const [endGraceDays, setEndGraceDays] = useState<string>('7');
  const [endNotes, setEndNotes] = useState('Trial ended immediately by Platform Owner');

  // Convert Trial to Paid Modal
  const [convertOrg, setConvertOrg] = useState<Organization | null>(null);
  const [convertTier, setConvertTier] = useState<PlanCode>('PRO');
  const [convertCycle, setConvertCycle] = useState<BillingCycle>('MONTHLY');
  const [convertStart, setConvertStart] = useState<string>(() => todayStr());
  const [convertEnd, setConvertEnd] = useState<string>(() => addDaysStr(todayStr(), 30));
  const [convertCustomPrice, setConvertCustomPrice] = useState('');
  const [convertGenerateInvoice, setConvertGenerateInvoice] = useState(true);
  const [convertMarkPaid, setConvertMarkPaid] = useState(false);
  const [convertPaymentMode, setConvertPaymentMode] = useState<ManualPaymentMode>('UPI');
  const [convertUtr, setConvertUtr] = useState('');

  const availableAllocations = useMemo(
    () => data.portalAllocations.filter((a) => a.status === 'AVAILABLE'),
    [data.portalAllocations]
  );

  const trialHistory = data.trialHistory || [];

  const convertedOrgIds = useMemo(() => {
    const ids = new Set<string>();
    trialHistory.forEach((h) => {
      if (h.action === 'CONVERTED_TO_PAID') ids.add(h.organizationId);
    });
    return ids;
  }, [trialHistory]);

  const allTrialRelatedRows = useMemo(() => {
    return data.organizations.map((org) => {
      const lic = data.licenses.find((l) => l.id === org.licenseId || l.organizationId === org.id);
      const sub = data.subscriptions.find((s) => s.organizationId === org.id);
      const alloc = data.portalAllocations.find((a) => a.id === org.portalAllocationId);
      const isTrial =
        org.billingCycle === 'TRIAL' ||
        lic?.billingCycle === 'TRIAL' ||
        sub?.billingCycle === 'TRIAL';
      const isConverted = !isTrial && convertedOrgIds.has(org.id);
      const daysLeft = getDaysRemaining(lic?.expirationDate);
      return { org, lic, sub, alloc, isTrial, isConverted, daysLeft };
    });
  }, [data.organizations, data.licenses, data.subscriptions, data.portalAllocations, convertedOrgIds]);

  const trialRows = useMemo(
    () => allTrialRelatedRows.filter((row) => row.isTrial),
    [allTrialRelatedRows]
  );

  const convertedRows = useMemo(
    () => allTrialRelatedRows.filter((row) => row.isConverted),
    [allTrialRelatedRows]
  );

  const metrics = useMemo(() => {
    let active = 0;
    let expiringSoon = 0;
    let expired = 0;
    trialRows.forEach(({ org, lic, daysLeft }) => {
      const rem = daysLeft ?? 0;
      if (rem <= 0 || lic?.status === 'EXPIRED' || lic?.status === 'GRACE_PERIOD') {
        expired += 1;
      } else {
        if (org.status === 'ACTIVE' && lic?.status === 'ACTIVE') {
          active += 1;
        }
        if (rem <= 3) {
          expiringSoon += 1;
        }
      }
    });
    return {
      active,
      expiringSoon,
      expired,
      converted: convertedRows.length,
      availableSlots: availableAllocations.length,
    };
  }, [trialRows, convertedRows.length, availableAllocations.length]);

  const filteredTrials = useMemo(() => {
    const q = search.trim().toLowerCase();
    const source = trialFilter === 'CONVERTED' ? convertedRows : trialRows;
    return source.filter(({ org, lic, daysLeft }) => {
      const rem = daysLeft ?? 0;
      const isExpired = rem <= 0 || lic?.status === 'EXPIRED' || lic?.status === 'GRACE_PERIOD';
      if (trialFilter === 'ACTIVE' && (isExpired || org.status !== 'ACTIVE')) return false;
      if (trialFilter === 'EXPIRING' && (isExpired || rem > 3)) return false;
      if (trialFilter === 'EXPIRED' && !isExpired) return false;
      if (!q) return true;
      return (
        org.id.toLowerCase().includes(q) ||
        org.instituteName.toLowerCase().includes(q) ||
        org.email.toLowerCase().includes(q) ||
        (org.portalSlug || '').toLowerCase().includes(q) ||
        (lic?.licenseKey || '').toLowerCase().includes(q)
      );
    });
  }, [trialRows, convertedRows, trialFilter, search]);

  const getPortalPath = (org: Organization) =>
    org.portalPath || (org.id === 'SALAR-ORG-00001' ? '/' : `/p/${org.portalSlug || org.id}`);

  const getFullPortalUrl = (org: Organization) => `${window.location.origin}${getPortalPath(org)}`;

  const copyPortalUrl = async (id: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      setTimeout(() => setCopiedId(''), 2000);
    } catch {
      // ignore clipboard error
    }
  };

  const handleAssignExistingTrial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!existingOrgId) {
      setError('Select a client organization.');
      return;
    }
    const daysCount = countDaysBetween(existingStart, existingEnd);
    if (daysCount <= 0) {
      setError('Trial expiry date must be after start date.');
      return;
    }
    setError('');
    setMessage('');
    setBusy(true);
    try {
      const res = await salarApi.activateTrial(existingOrgId, {
        planCode: existingTier,
        startDate: existingStart,
        expirationDate: existingEnd,
        days: daysCount,
        accessPolicy: existingPolicy,
        graceDays: Number(existingGraceDays) || 7,
        notes: existingNotes.trim() || undefined,
      });
      setBannerOrg(res.organization);
      setTrialFilter('ALL');
      setSearch('');
      setMessage(
        `Activated ${daysCount}-day ${existingTier} Trial Plan for ${res.organization.instituteName} (${existingStart} to ${res.license.expirationDate.slice(
          0,
          10
        )}) with expiry policy ${existingPolicy}.`
      );
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to activate trial plan.');
    } finally {
      setBusy(false);
    }
  };

  const handleProvisionNewTrial = async (e: React.FormEvent) => {
    e.preventDefault();
    const daysCount = countDaysBetween(newStart, newEnd);
    if (daysCount <= 0) {
      setError('Trial expiry date must be after start date.');
      return;
    }
    setError('');
    setMessage('');
    setBusy(true);
    try {
      const res = await salarApi.createOrganization({
        instituteName: newInstituteName.trim(),
        contactPerson: newContactPerson.trim() || undefined,
        email: newEmail.trim(),
        mobile: newMobile.trim() || undefined,
        city: newCity.trim() || undefined,
        state: newStateName.trim() || undefined,
        planCode: newTier,
        billingCycle: 'TRIAL',
        customPrice: 0,
        deploymentType: newDeploymentType,
        portalAllocationId: newAllocId || undefined,
        initialAdminPasscode: newPasscode.trim() || undefined,
        startDate: newStart,
        expirationDate: newEnd,
        trialDays: daysCount,
        accessPolicy: newPolicy,
        graceDays: Number(newGraceDays) || 7,
      });
      setBannerOrg(res.organization);
      setTrialFilter('ALL');
      setSearch('');
      setMessage(
        `Provisioned new ${daysCount}-day Trial Portal for ${res.organization.instituteName} (${res.license.licenseKey}). Portal live at ${window.location.origin}${res.portalPath}.`
      );
      setNewInstituteName('');
      setNewEmail('');
      setNewContactPerson('');
      setNewMobile('');
      setNewCity('');
      setNewStateName('');
      setNewPasscode('');
      setNewAllocId('');
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to provision new trial client portal.');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickExtend = async (org: Organization, addDays: number) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const res = await salarApi.extendTrial(org.id, {
        days: addDays,
        notes: `Extended trial by +${addDays} days`,
      });
      setBannerOrg(res.organization);
      setMessage(
        `Extended Trial Plan for ${res.organization.instituteName} by +${addDays} days (now expires ${res.license.expirationDate.slice(
          0,
          10
        )}).`
      );
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to extend trial.');
    } finally {
      setBusy(false);
    }
  };

  const openEditModal = (org: Organization) => {
    const lic = data.licenses.find((l) => l.id === org.licenseId || l.organizationId === org.id);
    setError('');
    setEditOrg(org);
    setEditTier(org.planCode);
    setEditStart((lic?.activationDate || todayStr()).slice(0, 10));
    setEditEnd((lic?.expirationDate || addDaysStr(todayStr(), 14)).slice(0, 10));
    setEditPolicy(org.clientAccessPolicy || 'BLOCK_ALL');
    setEditGraceDays(String(org.graceDays ?? 7));
    setEditNotes(lic?.notes || '');
  };

  const handleSaveEditModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editOrg) return;
    const daysCount = countDaysBetween(editStart, editEnd);
    if (daysCount <= 0) {
      setError('Expiry date must be after start date.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const res = await salarApi.activateTrial(editOrg.id, {
        planCode: editTier,
        startDate: editStart,
        expirationDate: editEnd,
        days: daysCount,
        accessPolicy: editPolicy,
        graceDays: Number(editGraceDays) || 7,
        notes: editNotes.trim() || undefined,
      });
      setBannerOrg(res.organization);
      setMessage(
        `Updated trial dates for ${res.organization.instituteName} (${editStart} to ${res.license.expirationDate.slice(
          0,
          10
        )}) · Policy: ${editPolicy}.`
      );
      setEditOrg(null);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update trial dates.');
    } finally {
      setBusy(false);
    }
  };

  const openEndTrialModal = (org: Organization) => {
    setError('');
    setEndOrg(org);
    setEndPolicy(org.clientAccessPolicy || 'BLOCK_ALL');
    setEndGraceDays(String(org.graceDays ?? 7));
    setEndNotes('Trial ended immediately by Platform Owner');
  };

  const handleConfirmEndTrial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!endOrg) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const res = await salarApi.endTrialImmediately(endOrg.id, {
        accessPolicy: endPolicy,
        graceDays: Number(endGraceDays) || 7,
        notes: endNotes.trim() || 'Trial ended immediately',
      });
      setBannerOrg(res.organization);
      setMessage(
        `Ended trial immediately for ${res.organization.instituteName} under ${endPolicy} enforcement (${res.license.status}).`
      );
      setEndOrg(null);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to end trial immediately.');
    } finally {
      setBusy(false);
    }
  };

  const handleChangePolicyQuick = async (org: Organization, nextPolicy: ClientAccessPolicy) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await salarApi.setTrialPolicy(org.id, {
        accessPolicy: nextPolicy,
        graceDays: org.graceDays ?? 7,
        notes: `Trial expiry enforcement policy switched to ${nextPolicy}`,
      });
      setMessage(`Updated expiry enforcement policy for ${org.instituteName} to ${nextPolicy}.`);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update expiry policy.');
    } finally {
      setBusy(false);
    }
  };

  const openConvertModal = (org: Organization) => {
    setError('');
    setConvertOrg(org);
    setConvertTier(org.planCode);
    setConvertCycle('MONTHLY');
    const today = todayStr();
    setConvertStart(today);
    setConvertEnd(addDaysStr(today, 30));
    setConvertCustomPrice('');
    setConvertGenerateInvoice(true);
    setConvertMarkPaid(false);
    setConvertPaymentMode('UPI');
    setConvertUtr('');
  };

  const handleConvertCycleChange = (nextCycle: BillingCycle) => {
    setConvertCycle(nextCycle);
    const daysMap: Record<BillingCycle, number> = {
      TRIAL: 14,
      MONTHLY: 30,
      QUARTERLY: 90,
      YEARLY: 365,
      CUSTOM: 30,
    };
    setConvertEnd(addDaysStr(convertStart || todayStr(), daysMap[nextCycle]));
  };

  const handleConfirmConvert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!convertOrg) return;
    const daysCount = countDaysBetween(convertStart, convertEnd);
    if (daysCount <= 0) {
      setError('Paid period expiry date must be after start date.');
      return;
    }
    if (convertMarkPaid && !convertUtr.trim()) {
      setError('Provide a UTR / Bank reference when marking converted subscription as Paid.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const res = await salarApi.convertTrialToPaid(convertOrg.id, {
        planCode: convertTier,
        billingCycle: convertCycle,
        startDate: convertStart,
        expirationDate: convertEnd,
        days: daysCount,
        customPrice: convertCustomPrice.trim() ? Number(convertCustomPrice) : null,
        generateInvoice: convertGenerateInvoice || convertMarkPaid,
        markPaid: convertMarkPaid,
        paymentMode: convertMarkPaid ? convertPaymentMode : undefined,
        utrOrReference: convertMarkPaid ? convertUtr.trim() : undefined,
        notes: `Converted from Trial Plan to ${convertTier} (${convertCycle})`,
      });
      setBannerOrg(res.organization);
      const invMsg = res.invoice
        ? ` Issued GST Invoice ${res.invoice.invoiceNumber} (${formatCurrencyINR(res.invoice.totalAmount)} · ${res.invoice.status}).`
        : '';
      setMessage(
        `Converted ${res.organization.instituteName} to Paid ${convertTier} (${convertCycle}) valid until ${res.license.expirationDate.slice(
          0,
          10
        )}.${invMsg}`
      );
      setConvertOrg(null);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to convert trial to paid plan.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleStatus = async (org: Organization, nextStatus: 'ACTIVE' | 'SUSPENDED') => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await salarApi.updateOrganization(org.id, { status: nextStatus });
      setMessage(`Updated ${org.instituteName} status to ${nextStatus}.`);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update status.');
    } finally {
      setBusy(false);
    }
  };

  const selectedConvertPlan = data.licensePlans.find((p) => p.code === convertTier);
  const estimatedPrice = (() => {
    if (convertCustomPrice.trim()) return Number(convertCustomPrice) || 0;
    if (!selectedConvertPlan) return 0;
    if (convertCycle === 'YEARLY') return selectedConvertPlan.yearlyPrice;
    if (convertCycle === 'QUARTERLY') return selectedConvertPlan.quarterlyPrice;
    return selectedConvertPlan.monthlyPrice;
  })();

  return (
    <div className="space-y-6">
      {message && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex flex-wrap items-center justify-between gap-2">
          <span>{message}</span>
          {bannerOrg && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => copyPortalUrl('banner', getFullPortalUrl(bannerOrg))}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-emerald-300 rounded-lg font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                {copiedId === 'banner' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedId === 'banner' ? 'Copied' : 'Copy Portal Link'}
              </button>
              <button
                type="button"
                onClick={() => setShareOrg(bannerOrg)}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-emerald-300 rounded-lg font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                <Share2 className="w-3 h-3" />
                Share Access
              </button>
              <a
                href={getPortalPath(bannerOrg)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#0032A0] text-white rounded-lg font-semibold hover:bg-[#00257a]"
              >
                <ExternalLink className="w-3 h-3" />
                Open Portal
              </a>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{error}</div>
      )}

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
          <p className="text-[11px] font-mono text-slate-500 uppercase tracking-wider">Active Trials</p>
          <p className="font-display font-bold text-2xl text-[#0F172A] tabular-nums mt-1">{metrics.active}</p>
          <p className="text-xs text-slate-500 mt-1">{trialRows.length} total trial org(s)</p>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
          <p className="text-[11px] font-mono text-slate-500 uppercase tracking-wider">Expiring &le; 3 Days</p>
          <p className="font-display font-bold text-2xl text-amber-700 tabular-nums mt-1">{metrics.expiringSoon}</p>
          <p className="text-xs text-slate-500 mt-1">Follow up for conversion</p>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
          <p className="text-[11px] font-mono text-slate-500 uppercase tracking-wider">Expired / Grace</p>
          <p className="font-display font-bold text-2xl text-red-700 tabular-nums mt-1">{metrics.expired}</p>
          <p className="text-xs text-slate-500 mt-1">Policy-enforced on backend</p>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
          <p className="text-[11px] font-mono text-slate-500 uppercase tracking-wider">Converted to Paid</p>
          <p className="font-display font-bold text-2xl text-emerald-700 tabular-nums mt-1">{metrics.converted}</p>
          <p className="text-xs text-slate-500 mt-1">Upgraded trial accounts</p>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
          <p className="text-[11px] font-mono text-slate-500 uppercase tracking-wider">Available Slots</p>
          <p className="font-display font-bold text-2xl text-[#0032A0] tabular-nums mt-1">{metrics.availableSlots}</p>
          <p className="text-xs text-slate-500 mt-1">Ready for instant binding</p>
        </div>
      </div>

      {/* Assign / Provision Trial Portal Console */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#E2E8F0] pb-4">
          <div>
            <p className="text-[11px] font-mono font-semibold text-[#0032A0] uppercase tracking-wider">
              SALAR Trial Provisioning &amp; Enforcement Desk
            </p>
            <h2 className="font-display font-bold text-base text-[#0F172A] mt-0.5">
              Assign Trial Portal to Client
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Activate date-based trials with server-enforced expiry policies (Block All, Read-Only Mode, or Grace Period).
            </p>
          </div>

          <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-slate-50 p-1 shrink-0 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setAssignMode('EXISTING')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                assignMode === 'EXISTING' ? 'bg-[#0032A0] text-white' : 'text-slate-600 hover:text-[#0F172A]'
              }`}
            >
              Existing Client
            </button>
            <button
              type="button"
              onClick={() => setAssignMode('NEW')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                assignMode === 'NEW' ? 'bg-[#0032A0] text-white' : 'text-slate-600 hover:text-[#0F172A]'
              }`}
            >
              + New Trial Client
            </button>
          </div>
        </div>

        {assignMode === 'EXISTING' ? (
          <form onSubmit={handleAssignExistingTrial} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Target Client Organization *
                </label>
                <select
                  required
                  value={existingOrgId}
                  onChange={(e) => {
                    const orgId = e.target.value;
                    setExistingOrgId(orgId);
                    const found = assignableOrgs.find((o) => o.id === orgId);
                    if (found) {
                      setExistingTier(found.planCode);
                      setExistingPolicy(found.clientAccessPolicy || 'BLOCK_ALL');
                      setExistingGraceDays(String(found.graceDays ?? 7));
                    }
                  }}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                >
                  <option value="">Select client organization...</option>
                  {assignableOrgs.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.instituteName} ({o.id} · {o.billingCycle})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Trial Tier</label>
                <select
                  value={existingTier}
                  onChange={(e) => setExistingTier(e.target.value as PlanCode)}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                >
                  <option value="STARTER">STARTER</option>
                  <option value="PRO">PRO</option>
                  <option value="ENTERPRISE">ENTERPRISE</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Start Date</label>
                <input
                  type="date"
                  required
                  value={existingStart}
                  onChange={(e) => {
                    const next = e.target.value;
                    const prevDays = Math.max(1, countDaysBetween(existingStart, existingEnd));
                    setExistingStart(next);
                    if (next) setExistingEnd(addDaysStr(next, prevDays));
                  }}
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
              <div className="lg:col-span-5">
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Trial Duration Presets
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {DURATION_PRESETS.map((days) => (
                    <button
                      key={days}
                      type="button"
                      onClick={() => setExistingEnd(addDaysStr(existingStart || todayStr(), days))}
                      className={`px-2.5 py-1.5 text-xs font-mono rounded-lg border transition-colors ${
                        countDaysBetween(existingStart, existingEnd) === days
                          ? 'bg-[#0032A0] text-white border-[#0032A0]'
                          : 'bg-white text-slate-700 border-[#E2E8F0] hover:border-[#0032A0]'
                      }`}
                    >
                      {days}d
                    </button>
                  ))}
                </div>
              </div>
              <div className="lg:col-span-3">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Trial Expiry Date *</label>
                <input
                  type="date"
                  required
                  min={addDaysStr(existingStart, 1)}
                  value={existingEnd}
                  onChange={(e) => setExistingEnd(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div className="lg:col-span-3">
                <label className="block text-xs font-semibold text-slate-700 mb-1">On-Expiry Policy</label>
                <select
                  value={existingPolicy}
                  onChange={(e) => setExistingPolicy(e.target.value as ClientAccessPolicy)}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                >
                  <option value="BLOCK_ALL">Block All Access</option>
                  <option value="READ_ONLY">Read-Only Mode (Server Enforced)</option>
                  <option value="GRACE_PERIOD">Grace Period</option>
                </select>
              </div>
              <div className="lg:col-span-1">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Grace d</label>
                <input
                  type="number"
                  min={0}
                  max={60}
                  disabled={existingPolicy !== 'GRACE_PERIOD'}
                  value={existingGraceDays}
                  onChange={(e) => setExistingGraceDays(e.target.value)}
                  className="w-full px-2 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg disabled:bg-slate-50"
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
              <div className="flex-1">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Trial Notes (synced to Client Portal)
                </label>
                <input
                  type="text"
                  value={existingNotes}
                  onChange={(e) => setExistingNotes(e.target.value)}
                  placeholder="e.g. 14-day pilot demo approved by SALAR Owner"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-60 shrink-0"
              >
                <CalendarPlus className="w-4 h-4" />
                {busy
                  ? 'Activating Trial...'
                  : `Activate ${countDaysBetween(existingStart, existingEnd)}-Day Trial`}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleProvisionNewTrial} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Institute Name *</label>
                <input
                  type="text"
                  required
                  value={newInstituteName}
                  onChange={(e) => setNewInstituteName(e.target.value)}
                  placeholder="e.g. Horizon PCMB Academy"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Client Admin Email *</label>
                <input
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="admin@academy.in"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Contact Person</label>
                <input
                  type="text"
                  value={newContactPerson}
                  onChange={(e) => setNewContactPerson(e.target.value)}
                  placeholder="Principal / Director"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Mobile Number</label>
                <input
                  type="text"
                  value={newMobile}
                  onChange={(e) => setNewMobile(e.target.value)}
                  placeholder="+91 98..."
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">City</label>
                <input
                  type="text"
                  value={newCity}
                  onChange={(e) => setNewCity(e.target.value)}
                  placeholder="Pune"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">State</label>
                <input
                  type="text"
                  value={newStateName}
                  onChange={(e) => setNewStateName(e.target.value)}
                  placeholder="Maharashtra"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Trial Plan Tier</label>
                <select
                  value={newTier}
                  onChange={(e) => setNewTier(e.target.value as PlanCode)}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                >
                  <option value="STARTER">STARTER</option>
                  <option value="PRO">PRO</option>
                  <option value="ENTERPRISE">ENTERPRISE</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Portal Slot</label>
                <select
                  value={newAllocId}
                  onChange={(e) => setNewAllocId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                >
                  <option value="">Auto-assign / Auto-provision</option>
                  {availableAllocations.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} — {a.name} ({a.region})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Initial Admin Passcode (Optional)
                </label>
                <input
                  type="text"
                  value={newPasscode}
                  onChange={(e) => setNewPasscode(e.target.value)}
                  placeholder="Min 6 chars (optional)"
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
              <div className="lg:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Deployment</label>
                <select
                  value={newDeploymentType}
                  onChange={(e) => setNewDeploymentType(e.target.value as DeploymentType)}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                >
                  <option value="SHARED_MULTI_TENANT">SHARED</option>
                  <option value="DEDICATED">DEDICATED</option>
                </select>
              </div>
              <div className="lg:col-span-4">
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Trial Duration</label>
                <div className="flex flex-wrap gap-1.5">
                  {DURATION_PRESETS.map((days) => (
                    <button
                      key={days}
                      type="button"
                      onClick={() => setNewEnd(addDaysStr(newStart || todayStr(), days))}
                      className={`px-2 py-1.5 text-xs font-mono rounded-lg border transition-colors ${
                        countDaysBetween(newStart, newEnd) === days
                          ? 'bg-[#0032A0] text-white border-[#0032A0]'
                          : 'bg-white text-slate-700 border-[#E2E8F0] hover:border-[#0032A0]'
                      }`}
                    >
                      {days}d
                    </button>
                  ))}
                </div>
              </div>
              <div className="lg:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Start Date</label>
                <input
                  type="date"
                  required
                  value={newStart}
                  onChange={(e) => {
                    const next = e.target.value;
                    const prevDays = Math.max(1, countDaysBetween(newStart, newEnd));
                    setNewStart(next);
                    if (next) setNewEnd(addDaysStr(next, prevDays));
                  }}
                  className="w-full px-2.5 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div className="lg:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Expiry Date *</label>
                <input
                  type="date"
                  required
                  min={addDaysStr(newStart, 1)}
                  value={newEnd}
                  onChange={(e) => setNewEnd(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div className="lg:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">On Expiry</label>
                <select
                  value={newPolicy}
                  onChange={(e) => setNewPolicy(e.target.value as ClientAccessPolicy)}
                  className="w-full px-2.5 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white"
                >
                  <option value="BLOCK_ALL">Block All</option>
                  <option value="READ_ONLY">Read-Only</option>
                  <option value="GRACE_PERIOD">Grace Period</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E2E8F0]">
              <p className="text-xs font-mono text-slate-500">
                Billing: TRIAL (₹0) · Period: {countDaysBetween(newStart, newEnd)} days · Expiry Policy: {newPolicy}
                {newPolicy === 'GRACE_PERIOD' ? ` (${newGraceDays}d)` : ''}
              </p>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-60"
              >
                <Plus className="w-4 h-4" />
                {busy ? 'Provisioning Trial Portal...' : 'Provision Trial Client Portal'}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Trial Portals Registry */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'ALL', label: `All Trials (${trialRows.length})` },
                { id: 'ACTIVE', label: `Active (${metrics.active})` },
                { id: 'EXPIRING', label: `Expiring <=3d (${metrics.expiringSoon})` },
                { id: 'EXPIRED', label: `Expired (${metrics.expired})` },
                { id: 'CONVERTED', label: `Converted (${metrics.converted})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setTrialFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                  trialFilter === tab.id ? 'bg-[#0032A0] text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search trial portal, email, slug..."
              className="w-full pl-9 pr-3 py-1.5 text-xs border border-[#E2E8F0] rounded-lg"
            />
          </div>
        </div>

        {/* Mobile Cards */}
        <div className="md:hidden divide-y divide-slate-100">
          {filteredTrials.length === 0 ? (
            <p className="p-8 text-center text-xs text-slate-500">
              No trial portals match the selected filter. Assign a trial above to begin.
            </p>
          ) : (
            filteredTrials.map(({ org, lic, isTrial, daysLeft }) => {
              const rem = daysLeft ?? 0;
              const fullUrl = getFullPortalUrl(org);
              const currentPolicy: ClientAccessPolicy = org.clientAccessPolicy || 'BLOCK_ALL';
              return (
                <div key={org.id} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-sm text-[#0F172A] truncate">{org.instituteName}</p>
                      <p className="text-[11px] font-mono text-[#0032A0]">
                        {org.id} · {org.planCode} {isTrial ? 'TRIAL' : org.billingCycle}
                      </p>
                      <p className="text-xs text-slate-500 truncate">{org.email}</p>
                    </div>
                    <span
                      className={`text-[11px] font-mono font-semibold shrink-0 ${
                        !isTrial
                          ? 'text-emerald-700'
                          : rem <= 0
                          ? 'text-red-600'
                          : rem <= 3
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {!isTrial ? 'PAID' : rem <= 0 ? 'Expired' : `${rem}d left`}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-50 border border-[#E2E8F0] text-xs font-mono space-y-1">
                    <p className="truncate text-[#0032A0]">{fullUrl}</p>
                    <p className="text-[11px] text-slate-600">
                      Window: {(lic?.activationDate || org.createdAt).slice(0, 10)} →{' '}
                      {lic ? lic.expirationDate.slice(0, 10) : '—'}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Policy: {POLICY_LABELS[currentPolicy]}
                      {currentPolicy === 'GRACE_PERIOD' ? ` (${org.graceDays ?? 7}d)` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {isTrial ? (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleQuickExtend(org, 7)}
                          className="px-2.5 py-1.5 text-xs font-mono font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50"
                        >
                          +7d
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleQuickExtend(org, 14)}
                          className="px-2.5 py-1.5 text-xs font-mono font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50"
                        >
                          +14d
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(org)}
                          className="px-2.5 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50"
                        >
                          Edit Dates
                        </button>
                        <button
                          type="button"
                          onClick={() => openEndTrialModal(org)}
                          className="px-2.5 py-1.5 text-xs font-semibold border border-red-200 text-red-700 rounded-lg hover:bg-red-50"
                        >
                          End Now
                        </button>
                        <button
                          type="button"
                          onClick={() => openConvertModal(org)}
                          className="px-2.5 py-1.5 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
                        >
                          Convert to Paid
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openEditModal(org)}
                        className="px-2.5 py-1.5 text-xs font-semibold border border-[#0032A0] text-[#0032A0] rounded-lg hover:bg-blue-50"
                      >
                        Activate New Trial
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShareOrg(org)}
                      className="p-1.5 border border-[#E2E8F0] rounded-lg text-slate-600"
                      title="Share Portal"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-slate-50 text-[11px] font-mono text-slate-500 uppercase">
                <th className="py-3 px-4">Client &amp; Tier</th>
                <th className="py-3 px-4">Portal URL</th>
                <th className="py-3 px-4">Trial Window</th>
                <th className="py-3 px-4">Countdown &amp; Status</th>
                <th className="py-3 px-4">Expiry Enforcement</th>
                <th className="py-3 px-4 text-right">Trial Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredTrials.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-xs text-slate-500">
                    No portals match the selected filter.
                  </td>
                </tr>
              ) : (
                filteredTrials.map(({ org, lic, alloc, isTrial, daysLeft }) => {
                  const rem = daysLeft ?? 0;
                  const portalPath = getPortalPath(org);
                  const fullUrl = getFullPortalUrl(org);
                  const currentPolicy: ClientAccessPolicy = org.clientAccessPolicy || 'BLOCK_ALL';
                  return (
                    <tr key={org.id} className="hover:bg-slate-50/70 align-top">
                      <td className="py-3.5 px-4">
                        <p className="font-semibold text-[#0F172A]">{org.instituteName}</p>
                        <p className="text-xs font-mono text-[#0032A0]">
                          {org.id} {alloc ? `· ${alloc.code}` : ''}
                        </p>
                        <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                          {org.planCode} · {org.billingCycle} · {org.studentCapacity} stu
                        </p>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-1.5">
                          <a
                            href={portalPath}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs font-mono font-semibold text-[#0032A0] hover:underline truncate max-w-[180px]"
                          >
                            {fullUrl}
                          </a>
                          <button
                            type="button"
                            onClick={() => copyPortalUrl(org.id, fullUrl)}
                            className="p-1 rounded border border-[#E2E8F0] text-slate-500 hover:text-[#0032A0]"
                            title="Copy Link"
                          >
                            {copiedId === org.id ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                        <p className="text-[11px] font-mono text-slate-400 mt-0.5">{lic?.licenseKey || '—'}</p>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                        <div>Start: {(lic?.activationDate || org.createdAt).slice(0, 10)}</div>
                        <div className="font-semibold text-[#0F172A]">
                          End: {lic ? lic.expirationDate.slice(0, 10) : '—'}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs tabular-nums">
                        {isTrial ? (
                          <span
                            className={`inline-block font-semibold ${
                              rem <= 0 ? 'text-red-700' : rem <= 3 ? 'text-amber-700' : 'text-emerald-700'
                            }`}
                          >
                            {rem <= 0 ? 'Expired' : `${rem} days left`}
                          </span>
                        ) : (
                          <span className="inline-block font-semibold text-emerald-700">CONVERTED TO PAID</span>
                        )}
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {org.status} · {lic?.status || 'NONE'}
                        </p>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-1">
                          <Sliders className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <select
                            disabled={busy}
                            value={currentPolicy}
                            onChange={(e) => handleChangePolicyQuick(org, e.target.value as ClientAccessPolicy)}
                            className="px-2 py-1 text-[11px] font-mono border border-[#E2E8F0] rounded bg-white"
                            aria-label={`Expiry policy for ${org.instituteName}`}
                          >
                            <option value="BLOCK_ALL">BLOCK_ALL</option>
                            <option value="READ_ONLY">READ_ONLY</option>
                            <option value="GRACE_PERIOD">GRACE_PERIOD</option>
                          </select>
                        </div>
                        {lic?.notes && (
                          <p className="text-[11px] text-slate-500 mt-1 max-w-[190px] truncate" title={lic.notes}>
                            {lic.notes}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <div className="inline-flex flex-wrap justify-end items-center gap-1.5">
                          {isTrial ? (
                            <>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleQuickExtend(org, 7)}
                                className="px-2 py-1 text-[11px] font-mono font-semibold border border-[#E2E8F0] rounded hover:bg-slate-50 text-slate-700"
                                title="Extend trial +7 days"
                              >
                                +7d
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleQuickExtend(org, 14)}
                                className="px-2 py-1 text-[11px] font-mono font-semibold border border-[#E2E8F0] rounded hover:bg-slate-50 text-slate-700"
                                title="Extend trial +14 days"
                              >
                                +14d
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditModal(org)}
                                className="px-2.5 py-1 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50 text-slate-700"
                              >
                                Edit Dates
                              </button>
                              <button
                                type="button"
                                onClick={() => openEndTrialModal(org)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold border border-red-200 text-red-700 rounded-lg hover:bg-red-50"
                                title="End Trial Immediately"
                              >
                                <StopCircle className="w-3.5 h-3.5" />
                                End Now
                              </button>
                              <button
                                type="button"
                                onClick={() => openConvertModal(org)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a]"
                              >
                                <ArrowUpRight className="w-3.5 h-3.5" />
                                Convert to Paid
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => openEditModal(org)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold border border-[#0032A0] text-[#0032A0] rounded-lg hover:bg-blue-50"
                            >
                              <CalendarPlus className="w-3.5 h-3.5" />
                              Re-Activate Trial
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setShareOrg(org)}
                            className="p-1.5 border border-[#E2E8F0] rounded-lg text-slate-600 hover:text-[#0032A0]"
                            title="Share Portal"
                          >
                            <Share2 className="w-3.5 h-3.5" />
                          </button>
                          {org.status === 'ACTIVE' ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleToggleStatus(org, 'SUSPENDED')}
                              className="p-1.5 border border-amber-200 rounded-lg text-amber-700 hover:bg-amber-50"
                              title="Suspend Client"
                            >
                              <PauseCircle className="w-3.5 h-3.5" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleToggleStatus(org, 'ACTIVE')}
                              className="p-1.5 border border-emerald-200 rounded-lg text-emerald-700 hover:bg-emerald-50"
                              title="Activate Client"
                            >
                              <PlayCircle className="w-3.5 h-3.5" />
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

      {/* Trial Lifecycle History Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-[#0032A0]" />
            <h3 className="font-display font-bold text-sm text-[#0F172A]">Trial Lifecycle History</h3>
          </div>
          <span className="text-xs font-mono text-slate-500">{trialHistory.length} event(s)</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-slate-50 text-[11px] font-mono text-slate-500 uppercase">
                <th className="py-2.5 px-4">Timestamp</th>
                <th className="py-2.5 px-4">Client</th>
                <th className="py-2.5 px-4">Action</th>
                <th className="py-2.5 px-4">Expiry Transition</th>
                <th className="py-2.5 px-4">Policy &amp; Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {trialHistory.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-slate-500">
                    No trial lifecycle events recorded yet.
                  </td>
                </tr>
              ) : (
                trialHistory.slice(0, 25).map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-50/60">
                    <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                      {new Date(entry.timestamp).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4 font-semibold text-[#0F172A]">
                      {entry.organizationName}{' '}
                      <span className="font-mono font-normal text-slate-400">({entry.organizationId})</span>
                    </td>
                    <td className="py-2.5 px-4">
                      <span className="px-2 py-0.5 rounded font-mono text-[11px] font-semibold bg-blue-50 text-[#0032A0]">
                        {entry.action}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">
                      {entry.fromExpiryDate ? entry.fromExpiryDate.slice(0, 10) : '—'} →{' '}
                      <strong className="text-[#0F172A]">
                        {entry.toExpiryDate ? entry.toExpiryDate.slice(0, 10) : '—'}
                      </strong>
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {entry.policy ? <span className="font-mono text-[#0032A0] mr-1.5">[{entry.policy}]</span> : null}
                      {entry.notes}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Edit Trial Dates & Policy Modal */}
      {editOrg && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-lg max-h-[92dvh] overflow-y-auto p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <p className="text-xs font-mono text-[#0032A0]">{editOrg.id}</p>
                <h3 className="font-display font-bold text-base text-[#0F172A]">
                  Configure Trial Window — {editOrg.instituteName}
                </h3>
              </div>
              <button type="button" onClick={() => setEditOrg(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEditModal} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Trial Plan Tier</label>
                <select
                  value={editTier}
                  onChange={(e) => setEditTier(e.target.value as PlanCode)}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                >
                  <option value="STARTER">STARTER</option>
                  <option value="PRO">PRO</option>
                  <option value="ENTERPRISE">ENTERPRISE</option>
                </select>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {DURATION_PRESETS.map((days) => (
                  <button
                    key={days}
                    type="button"
                    onClick={() => setEditEnd(addDaysStr(editStart || todayStr(), days))}
                    className={`px-2.5 py-1.5 text-xs font-mono rounded-lg border ${
                      countDaysBetween(editStart, editEnd) === days
                        ? 'bg-[#0032A0] text-white border-[#0032A0]'
                        : 'bg-white text-slate-700 border-[#E2E8F0]'
                    }`}
                  >
                    {days}d
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Start Date</label>
                  <input
                    type="date"
                    required
                    value={editStart}
                    onChange={(e) => setEditStart(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Trial Expiry Date *</label>
                  <input
                    type="date"
                    required
                    min={addDaysStr(editStart, 1)}
                    value={editEnd}
                    onChange={(e) => setEditEnd(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Expiry Enforcement Policy</label>
                  <select
                    value={editPolicy}
                    onChange={(e) => setEditPolicy(e.target.value as ClientAccessPolicy)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    <option value="BLOCK_ALL">Block All Access</option>
                    <option value="READ_ONLY">Read-Only Mode</option>
                    <option value="GRACE_PERIOD">Grace Period</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Grace Period Days</label>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    disabled={editPolicy !== 'GRACE_PERIOD'}
                    value={editGraceDays}
                    onChange={(e) => setEditGraceDays(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg disabled:bg-slate-50"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Notes</label>
                <input
                  type="text"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setEditOrg(null)}
                  className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
                >
                  <Clock className="w-3.5 h-3.5" />
                  {busy ? 'Saving...' : 'Save Trial Configuration'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* End Trial Immediately Modal */}
      {endOrg && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-md p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between border-b border-[#E2E8F0] pb-3">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-red-600 shrink-0" />
                <div>
                  <p className="text-xs font-mono text-red-600">{endOrg.id}</p>
                  <h3 className="font-display font-bold text-base text-[#0F172A]">
                    End Trial Immediately — {endOrg.instituteName}
                  </h3>
                </div>
              </div>
              <button type="button" onClick={() => setEndOrg(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmEndTrial} className="space-y-4">
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                Trial expiry timestamp will be set to now on the backend and enforced immediately on the Client Portal according to the selected policy.
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Enforcement Policy</label>
                  <select
                    value={endPolicy}
                    onChange={(e) => setEndPolicy(e.target.value as ClientAccessPolicy)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    <option value="BLOCK_ALL">Block All Access</option>
                    <option value="READ_ONLY">Read-Only Mode</option>
                    <option value="GRACE_PERIOD">Grace Period</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Grace Days</label>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    disabled={endPolicy !== 'GRACE_PERIOD'}
                    value={endGraceDays}
                    onChange={(e) => setEndGraceDays(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg disabled:bg-slate-50"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Audit Reason</label>
                <input
                  type="text"
                  required
                  value={endNotes}
                  onChange={(e) => setEndNotes(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setEndOrg(null)}
                  className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg"
                >
                  <StopCircle className="w-3.5 h-3.5" />
                  {busy ? 'Ending Trial...' : 'End Trial Now'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Convert Trial to Paid Plan Modal */}
      {convertOrg && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-lg max-h-[92dvh] overflow-y-auto p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <p className="text-xs font-mono text-[#0032A0]">{convertOrg.id} · UPGRADE TO PAID</p>
                <h3 className="font-display font-bold text-base text-[#0F172A]">
                  Convert Trial to Paid Plan — {convertOrg.instituteName}
                </h3>
              </div>
              <button type="button" onClick={() => setConvertOrg(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmConvert} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Paid Tier</label>
                  <select
                    value={convertTier}
                    onChange={(e) => setConvertTier(e.target.value as PlanCode)}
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
                    value={convertCycle}
                    onChange={(e) => handleConvertCycleChange(e.target.value as BillingCycle)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    <option value="MONTHLY">MONTHLY</option>
                    <option value="QUARTERLY">QUARTERLY</option>
                    <option value="YEARLY">YEARLY</option>
                    <option value="CUSTOM">CUSTOM</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Start Date</label>
                  <input
                    type="date"
                    required
                    value={convertStart}
                    onChange={(e) => {
                      const next = e.target.value;
                      const prevDays = Math.max(1, countDaysBetween(convertStart, convertEnd));
                      setConvertStart(next);
                      if (next) setConvertEnd(addDaysStr(next, prevDays));
                    }}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Expiry Date *</label>
                  <input
                    type="date"
                    required
                    min={addDaysStr(convertStart, 1)}
                    value={convertEnd}
                    onChange={(e) => setConvertEnd(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Contract Subtotal Override (INR, optional)
                </label>
                <input
                  type="number"
                  min={0}
                  value={convertCustomPrice}
                  onChange={(e) => setConvertCustomPrice(e.target.value)}
                  placeholder={`Default tier rate: ${formatCurrencyINR(estimatedPrice)}`}
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>

              <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer p-3 rounded-lg bg-slate-50 border border-[#E2E8F0]">
                <input
                  type="checkbox"
                  checked={convertGenerateInvoice || convertMarkPaid}
                  onChange={(e) => setConvertGenerateInvoice(e.target.checked)}
                  disabled={convertMarkPaid}
                  className="mt-0.5 rounded border-slate-300"
                />
                <span>
                  Automatically issue a GST Subscription Invoice ({formatCurrencyINR(estimatedPrice)} +{' '}
                  {data.systemSettings.defaultGstPercent}% GST).
                </span>
              </label>

              <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer p-3 rounded-lg bg-blue-50/70 border border-blue-200">
                <input
                  type="checkbox"
                  checked={convertMarkPaid}
                  onChange={(e) => {
                    setConvertMarkPaid(e.target.checked);
                    if (e.target.checked) setConvertGenerateInvoice(true);
                  }}
                  className="mt-0.5 rounded border-slate-300"
                />
                <span>
                  Record as <strong>Manual Payment Verified (MANUAL_OWNER)</strong> immediately with receipt issuance.
                </span>
              </label>

              {convertMarkPaid && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-lg bg-slate-50 border border-[#E2E8F0]">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Mode</label>
                    <select
                      value={convertPaymentMode}
                      onChange={(e) => setConvertPaymentMode(e.target.value as ManualPaymentMode)}
                      className="w-full px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white"
                    >
                      <option value="UPI">UPI</option>
                      <option value="BANK_TRANSFER">BANK_TRANSFER</option>
                      <option value="NEFT_IMPS_RTGS">NEFT_IMPS_RTGS</option>
                      <option value="CHEQUE">CHEQUE</option>
                      <option value="CASH">CASH</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">UTR / Reference *</label>
                    <input
                      type="text"
                      required={convertMarkPaid}
                      value={convertUtr}
                      onChange={(e) => setConvertUtr(e.target.value)}
                      placeholder="UTR / Bank Ref"
                      className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setConvertOrg(null)}
                  className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  {busy ? 'Converting...' : 'Confirm Conversion to Paid'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {shareOrg && (
        <ShareClientPortalModal
          org={shareOrg}
          data={data}
          onClose={() => setShareOrg(null)}
          onRefresh={onRefresh}
        />
      )}
    </div>
  );
};
