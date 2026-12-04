import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowRightLeft,
  Building2,
  CalendarPlus,
  Check,
  Cloud,
  Copy,
  Database,
  Download,
  ExternalLink,
  Globe,
  History,
  KeyRound,
  Mail,
  MessageSquareShare,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  Search,
  Send,
  Share2,
  ShieldCheck,
  Trash2,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import { formatCurrencyINR } from '../../lib/portalService';
import { salarApi } from '../../lib/salarApi';
import type {
  AccessEvaluation,
  BillingCycle,
  ClientAccessPolicy,
  ClientLoginEvent,
  DeploymentType,
  ManualPaymentMode,
  Organization,
  OwnerBootstrapData,
  PlanCode,
  SaasPaymentRecord,
  SubscriptionHistoryEntry,
  SubscriptionInvoice,
  SubscriptionRecord,
  TrialHistoryEntry,
} from '../../types/salar';
import { ShareClientPortalModal } from './ShareClientPortalModal';

interface OwnerClientsViewProps {
  data: OwnerBootstrapData;
  onRefresh: () => Promise<void>;
  onReassignPortal?: (allocationId: string) => void;
}

interface OrgInspectSummary {
  organization: Organization;
  subscription: SubscriptionRecord | null;
  accessEvaluation: AccessEvaluation;
  invoices: SubscriptionInvoice[];
  payments: SaasPaymentRecord[];
  subscriptionHistory: SubscriptionHistoryEntry[];
  trialHistory: TrialHistoryEntry[];
  loginActivity: ClientLoginEvent[];
  students: Array<{ id: string; uid: string; name: string; email: string; mobile?: string; origin?: string; status?: string }>;
}

type InspectTab = 'OVERVIEW' | 'PAYMENTS' | 'SUBSCRIPTIONS' | 'TRIALS' | 'LOGINS' | 'PASSWORDS';

export const OwnerClientsView: React.FC<OwnerClientsViewProps> = ({
  data,
  onRefresh,
  onReassignPortal,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED'>('ALL');
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedOrg, setSelectedOrg] = useState<Organization | null>(null);
  const [inspectTab, setInspectTab] = useState<InspectTab>('OVERVIEW');
  const [inspectSummary, setInspectSummary] = useState<OrgInspectSummary | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);

  const [editOrg, setEditOrg] = useState<Organization | null>(null);
  const [shareOrg, setShareOrg] = useState<Organization | null>(null);
  const [shareAutoInvite, setShareAutoInvite] = useState(false);
  const [domainOrg, setDomainOrg] = useState<Organization | null>(null);
  const [archiveOrg, setArchiveOrg] = useState<Organization | null>(null);
  const [archiveReason, setArchiveReason] = useState('Archived by Platform Owner');
  const [deleteOrg, setDeleteOrg] = useState<Organization | null>(null);
  const [deleteCreateBackup, setDeleteCreateBackup] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const isProtectedOrg = (org: Organization) => org.id === 'SALAR-ORG-00001' || org.id === 'SALAR-ORG-TEST';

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
    const ms = new Date(expIso).getTime() - Date.now();
    return Math.ceil(ms / (1000 * 60 * 60 * 24));
  };

  // Create form state
  const [instituteName, setInstituteName] = useState('');
  const [shortCode, setShortCode] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [city, setCity] = useState('');
  const [stateName, setStateName] = useState('');
  const [country, setCountry] = useState('India');
  const [website, setWebsite] = useState('');
  const [customDomain, setCustomDomain] = useState('');
  const [planCode, setPlanCode] = useState<PlanCode>('PRO');
  const [billingCycle, setBillingCycle] = useState<BillingCycle>('MONTHLY');
  const [startDate, setStartDate] = useState<string>(() => todayStr());
  const [expirationDate, setExpirationDate] = useState<string>(() => addDaysStr(todayStr(), 30));
  const [deploymentType, setDeploymentType] = useState<DeploymentType>('SHARED_MULTI_TENANT');
  const [portalAllocationId, setPortalAllocationId] = useState('');
  const [customPrice, setCustomPrice] = useState('');
  const [initialAdminPasscode, setInitialAdminPasscode] = useState('');

  // Edit Client modal state
  const [edInstituteName, setEdInstituteName] = useState('');
  const [edShortCode, setEdShortCode] = useState('');
  const [edContactPerson, setEdContactPerson] = useState('');
  const [edEmail, setEdEmail] = useState('');
  const [edMobile, setEdMobile] = useState('');
  const [edAddress, setEdAddress] = useState('');
  const [edCity, setEdCity] = useState('');
  const [edState, setEdState] = useState('');
  const [edCountry, setEdCountry] = useState('');
  const [edWebsite, setEdWebsite] = useState('');
  const [edPlanCode, setEdPlanCode] = useState<PlanCode>('PRO');
  const [edStudentCap, setEdStudentCap] = useState('500');
  const [edExamCap, setEdExamCap] = useState('100');
  const [edCustomPrice, setEdCustomPrice] = useState('');
  const [edAccessPolicy, setEdAccessPolicy] = useState<ClientAccessPolicy>('BLOCK_ALL');
  const [edGraceDays, setEdGraceDays] = useState('7');

  // Assign Trial / Validity Dates modal state
  const [validityOrg, setValidityOrg] = useState<Organization | null>(null);
  const [validityMode, setValidityMode] = useState<'TRIAL' | 'CUSTOM_DATE' | 'QUICK_RENEW'>('TRIAL');
  const [validityCycle, setValidityCycle] = useState<BillingCycle>('TRIAL');
  const [validityStart, setValidityStart] = useState<string>(() => todayStr());
  const [validityEnd, setValidityEnd] = useState<string>(() => addDaysStr(todayStr(), 14));
  const [validityNotes, setValidityNotes] = useState('');

  // Change Domain modal state
  const [editSlug, setEditSlug] = useState('');
  const [editSubdomain, setEditSubdomain] = useState('');
  const [editCustomDomain, setEditCustomDomain] = useState('');
  const [keepOldRedirect, setKeepOldRedirect] = useState(true);
  const [activateCustomDomain, setActivateCustomDomain] = useState(true);

  // Shareable portal link & password reset helpers
  const [lastCreatedOrg, setLastCreatedOrg] = useState<Organization | null>(null);
  const [lastCreatedPortalPath, setLastCreatedPortalPath] = useState('');
  const [lastCreatedPasscodeSet, setLastCreatedPasscodeSet] = useState(false);
  const [copiedId, setCopiedId] = useState('');
  const [newClientPasscode, setNewClientPasscode] = useState('');
  const [studentIdentifier, setStudentIdentifier] = useState('');
  const [newStudentPassword, setNewStudentPassword] = useState('');
  const [passcodeSaving, setPasscodeSaving] = useState(false);

  // Payment Edit / Delete inside Client 360 Inspect modal
  const [inspectEditPay, setInspectEditPay] = useState<SaasPaymentRecord | null>(null);
  const [inspectEditAmount, setInspectEditAmount] = useState('');
  const [inspectEditMode, setInspectEditMode] = useState<ManualPaymentMode>('UPI');
  const [inspectEditStatus, setInspectEditStatus] = useState<SaasPaymentRecord['status']>('VERIFIED');
  const [inspectEditUtr, setInspectEditUtr] = useState('');
  const [inspectEditDate, setInspectEditDate] = useState('');
  const [inspectEditPayer, setInspectEditPayer] = useState('');
  const [inspectEditNotes, setInspectEditNotes] = useState('');
  const [inspectDeletePay, setInspectDeletePay] = useState<SaasPaymentRecord | null>(null);
  const [inspectDeleteReason, setInspectDeleteReason] = useState('');
  const [inspectDeleteRecalc, setInspectDeleteRecalc] = useState(false);

  // Invoice Edit / Delete inside Client 360 Inspect modal
  const [inspectEditInv, setInspectEditInv] = useState<SubscriptionInvoice | null>(null);
  const [inspectEditInvSubtotal, setInspectEditInvSubtotal] = useState('');
  const [inspectEditInvGstPercent, setInspectEditInvGstPercent] = useState('18');
  const [inspectEditInvDueDate, setInspectEditInvDueDate] = useState('');
  const [inspectEditInvDesc, setInspectEditInvDesc] = useState('');
  const [inspectEditInvStatus, setInspectEditInvStatus] = useState<SubscriptionInvoice['status']>('PENDING');
  const [inspectDeleteInv, setInspectDeleteInv] = useState<SubscriptionInvoice | null>(null);
  const [inspectDeleteInvReason, setInspectDeleteInvReason] = useState('');
  const [inspectDeleteInvLinkedPayments, setInspectDeleteInvLinkedPayments] = useState(true);

  const loadOrgSummary = async (orgId: string) => {
    setInspectLoading(true);
    try {
      const res = await salarApi.getOrganizationSummary(orgId);
      setInspectSummary({
        organization: res.organization,
        subscription: res.subscription,
        accessEvaluation: res.accessEvaluation,
        invoices: res.invoices || [],
        payments: res.payments || [],
        subscriptionHistory: res.subscriptionHistory || [],
        trialHistory: res.trialHistory || [],
        loginActivity: res.loginActivity || [],
        students: res.students || [],
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load client 360 summary.');
    } finally {
      setInspectLoading(false);
    }
  };

  useEffect(() => {
    if (!selectedOrg) {
      setInspectSummary(null);
      return;
    }
    setInspectTab('OVERVIEW');
    setNewClientPasscode('');
    setStudentIdentifier('');
    setNewStudentPassword('');
    void loadOrgSummary(selectedOrg.id);
  }, [selectedOrg]);

  const availableAllocations = data.portalAllocations.filter((a) => a.status === 'AVAILABLE');

  const getPortalPath = (org: Organization) =>
    org.portalPath || (org.id === 'SALAR-ORG-00001' ? '/' : `/p/${org.portalSlug || org.id}`);

  const getFullPortalUrl = (org: Organization) => `${window.location.origin}${getPortalPath(org)}`;

  const copyPortalUrl = async (id: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      setTimeout(() => setCopiedId(''), 2000);
    } catch {
      // ignore clipboard permissions
    }
  };

  const buildQuickInviteHref = (org: Organization, kind: 'whatsapp' | 'email') => {
    const url = getFullPortalUrl(org);
    const lic = data.licenses.find((l) => l.id === org.licenseId);
    const body = [
      `SALAR Tech — Client Portal Access`,
      `Institute: ${org.instituteName}`,
      `Portal URL: ${url}`,
      `License Key: ${lic?.licenseKey || 'Pending'}`,
      `Administrator Email: ${org.email}`,
      `Plan: ${org.planCode} (${org.billingCycle})`,
      `Open your Portal URL above and click Admin Gate to sign in.`,
    ].join('\n');
    if (kind === 'whatsapp') {
      return `https://wa.me/?text=${encodeURIComponent(body)}`;
    }
    return `mailto:${encodeURIComponent(org.email || '')}?subject=${encodeURIComponent(
      `${org.instituteName} — Client Portal Link & Access`
    )}&body=${encodeURIComponent(body)}`;
  };

  const filteredOrgs = data.organizations.filter((o) => {
    if (statusFilter !== 'ALL' && o.status !== statusFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    const lic = data.licenses.find((l) => l.id === o.licenseId);
    return (
      o.id.toLowerCase().includes(q) ||
      o.instituteName.toLowerCase().includes(q) ||
      o.email.toLowerCase().includes(q) ||
      o.city.toLowerCase().includes(q) ||
      (o.portalSlug || '').toLowerCase().includes(q) ||
      (o.subdomain || '').toLowerCase().includes(q) ||
      (lic?.licenseKey || '').toLowerCase().includes(q)
    );
  });

  const handleBillingCycleChange = (nextCycle: BillingCycle) => {
    setBillingCycle(nextCycle);
    const daysByCycle: Record<BillingCycle, number> = {
      TRIAL: 14,
      MONTHLY: 30,
      QUARTERLY: 90,
      YEARLY: 365,
      CUSTOM: 30,
    };
    const base = startDate || todayStr();
    setExpirationDate(addDaysStr(base, daysByCycle[nextCycle]));
    if (nextCycle === 'TRIAL') {
      setCustomPrice('0');
    } else if (customPrice === '0') {
      setCustomPrice('');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');
    const daysCount = countDaysBetween(startDate, expirationDate);
    if (daysCount <= 0) {
      setError('Expiry date must be at least 1 day after the start date.');
      return;
    }
    setSaving(true);
    try {
      const res = await salarApi.createOrganization({
        instituteName,
        shortCode: shortCode || undefined,
        contactPerson: contactPerson || undefined,
        email,
        mobile,
        country,
        state: stateName,
        city,
        website,
        customDomain: customDomain.trim() || undefined,
        activateCustomDomain: customDomain.trim() ? true : undefined,
        planCode,
        billingCycle,
        deploymentType,
        portalAllocationId: portalAllocationId || undefined,
        customPrice: customPrice ? Number(customPrice) : null,
        initialAdminPasscode: initialAdminPasscode.trim() || undefined,
        startDate,
        expirationDate,
        trialDays: billingCycle === 'TRIAL' ? daysCount : undefined,
        customDays: billingCycle === 'CUSTOM' ? daysCount : undefined,
      });
      const portalPath = res.portalPath || res.organization.portalPath || `/p/${res.organization.portalSlug}`;
      const hadPasscode = Boolean(initialAdminPasscode.trim());
      setLastCreatedOrg(res.organization);
      setLastCreatedPortalPath(portalPath);
      setLastCreatedPasscodeSet(hadPasscode);
      setMessage(
        `Provisioned ${res.organization.instituteName} (${res.organization.id}) on ${billingCycle} (${startDate} to ${res.license.expirationDate.slice(
          0,
          10
        )}) with license ${res.license.licenseKey}. Exam Portal ready at ${window.location.origin}${portalPath}.`
      );
      setCreateOpen(false);
      setInstituteName('');
      setShortCode('');
      setContactPerson('');
      setEmail('');
      setMobile('');
      setCity('');
      setStateName('');
      setWebsite('');
      setCustomDomain('');
      setCustomPrice('');
      setInitialAdminPasscode('');
      setBillingCycle('MONTHLY');
      setStartDate(todayStr());
      setExpirationDate(addDaysStr(todayStr(), 30));
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to register client organization.');
    } finally {
      setSaving(false);
    }
  };

  const handleOpenEditOrg = (org: Organization) => {
    setError('');
    setEditOrg(org);
    setEdInstituteName(org.instituteName || '');
    setEdShortCode(org.shortCode || '');
    setEdContactPerson(org.contactPerson || '');
    setEdEmail(org.email || '');
    setEdMobile(org.mobile || '');
    setEdAddress(org.address || '');
    setEdCity(org.city || '');
    setEdState(org.state || '');
    setEdCountry(org.country || 'India');
    setEdWebsite(org.website || '');
    setEdPlanCode(org.planCode);
    setEdStudentCap(String(org.studentCapacity || 500));
    setEdExamCap(String(org.examCapacity || 100));
    setEdCustomPrice(org.customPrice !== null && org.customPrice !== undefined ? String(org.customPrice) : '');
    setEdAccessPolicy(org.clientAccessPolicy || 'BLOCK_ALL');
    setEdGraceDays(String(org.graceDays ?? 7));
  };

  const handleSaveEditOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editOrg) return;
    setError('');
    setMessage('');
    setSaving(true);
    try {
      const res = await salarApi.updateOrganization(editOrg.id, {
        instituteName: edInstituteName.trim(),
        shortCode: edShortCode.trim() || editOrg.shortCode,
        contactPerson: edContactPerson.trim(),
        email: edEmail.trim(),
        mobile: edMobile.trim(),
        address: edAddress.trim(),
        city: edCity.trim(),
        state: edState.trim(),
        country: edCountry.trim(),
        website: edWebsite.trim(),
        planCode: edPlanCode,
        studentCapacity: Number(edStudentCap) || editOrg.studentCapacity,
        examCapacity: Number(edExamCap) || editOrg.examCapacity,
        customPrice: edCustomPrice.trim() !== '' ? Number(edCustomPrice) : null,
        clientAccessPolicy: edAccessPolicy,
        graceDays: Number(edGraceDays) || 7,
      });
      setMessage(`Updated client organization profile & capacity for ${res.organization.instituteName}.`);
      if (selectedOrg?.id === res.organization.id) {
        setSelectedOrg(res.organization);
        await loadOrgSummary(res.organization.id);
      }
      setEditOrg(null);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update client organization.');
    } finally {
      setSaving(false);
    }
  };

  const handleOpenChangeDomain = (org: Organization) => {
    setError('');
    setEditSlug(org.portalSlug || '');
    setEditSubdomain(org.subdomain || '');
    setEditCustomDomain(org.customDomain || '');
    setKeepOldRedirect(true);
    setActivateCustomDomain(true);
    setDomainOrg(org);
  };

  const handleSaveDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!domainOrg) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const cleanedCustom = editCustomDomain.trim();
      const cleanedSub = editSubdomain.trim();
      const res = await salarApi.changeClientDomain(domainOrg.id, {
        portalSlug: domainOrg.id === 'SALAR-ORG-00001' ? undefined : editSlug.trim(),
        subdomain: cleanedSub || undefined,
        customDomain: cleanedCustom,
        keepOldRedirect,
        activateCustomDomain: cleanedCustom ? activateCustomDomain : false,
        activateSubdomain: cleanedSub ? true : false,
      });
      const domainSummary = res.organization.customDomain
        ? `${res.organization.customDomain} / ${res.organization.subdomain}`
        : res.organization.subdomain;
      const vercelNote =
        res.vercelAttach?.attempted && !res.vercelAttach.ok && res.vercelAttach.detail
          ? ` Also add ${res.organization.customDomain} in Vercel → Project Settings → Domains.`
          : '';
      setMessage(
        `Connected portal routing for ${res.organization.instituteName}: ${window.location.origin}${getPortalPath(
          res.organization
        )} (${domainSummary}).${vercelNote}`
      );
      setDomainOrg(null);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update client domain.');
    } finally {
      setSaving(false);
    }
  };

  const handleResetAdminPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrg) return;
    setError('');
    setMessage('');
    if (newClientPasscode.trim().length < 6) {
      setError('Client Admin passcode must be at least 6 characters.');
      return;
    }
    setPasscodeSaving(true);
    try {
      const res = await salarApi.resetOrganizationPassword(selectedOrg.id, {
        target: 'ADMIN',
        newPassword: newClientPasscode.trim(),
      });
      setMessage(res.message || `Reset Admin passcode for ${selectedOrg.instituteName}.`);
      setNewClientPasscode('');
      await loadOrgSummary(selectedOrg.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to reset client admin passcode.');
    } finally {
      setPasscodeSaving(false);
    }
  };

  const handleResetStudentPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrg) return;
    setError('');
    setMessage('');
    if (!studentIdentifier.trim()) {
      setError('Select or enter a Student UID / Email.');
      return;
    }
    if (newStudentPassword.trim().length < 6) {
      setError('Student password must be at least 6 characters.');
      return;
    }
    setPasscodeSaving(true);
    try {
      const res = await salarApi.resetOrganizationPassword(selectedOrg.id, {
        target: 'STUDENT',
        studentIdentifier: studentIdentifier.trim(),
        newPassword: newStudentPassword.trim(),
      });
      setMessage(res.message || `Updated student password for ${studentIdentifier.trim()}.`);
      setNewStudentPassword('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to reset student password.');
    } finally {
      setPasscodeSaving(false);
    }
  };

  const handleToggleStatus = async (org: Organization, nextStatus: 'ACTIVE' | 'SUSPENDED') => {
    setError('');
    setMessage('');
    setSaving(true);
    try {
      await salarApi.updateOrganization(org.id, { status: nextStatus });
      setMessage(`Updated ${org.instituteName} status to ${nextStatus}.`);
      if (selectedOrg?.id === org.id) {
        await loadOrgSummary(org.id);
      }
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update organization.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmArchive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!archiveOrg) return;
    setError('');
    setMessage('');
    setSaving(true);
    try {
      await salarApi.archiveOrganization(archiveOrg.id, archiveReason.trim() || 'Archived by Platform Owner');
      setMessage(`Safely archived ${archiveOrg.instituteName} (${archiveOrg.id}) with snapshot preserved.`);
      if (selectedOrg?.id === archiveOrg.id) setSelectedOrg(null);
      setArchiveOrg(null);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to archive organization.');
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreOrg = async (org: Organization) => {
    setError('');
    setMessage('');
    setSaving(true);
    try {
      await salarApi.restoreOrganization(org.id);
      setMessage(`Restored ${org.instituteName} (${org.id}) to ACTIVE.`);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to restore organization.');
    } finally {
      setSaving(false);
    }
  };

  const handleOpenValidityModal = (org: Organization) => {
    setError('');
    const lic = data.licenses.find((l) => l.id === org.licenseId);
    const startVal = (lic?.activationDate || todayStr()).slice(0, 10);
    const isTrialNow = org.billingCycle === 'TRIAL';
    setValidityOrg(org);
    setValidityMode(isTrialNow ? 'TRIAL' : 'CUSTOM_DATE');
    setValidityCycle(isTrialNow ? 'TRIAL' : org.billingCycle);
    setValidityStart(todayStr());
    setValidityEnd(
      lic && new Date(lic.expirationDate).getTime() > Date.now() && isTrialNow
        ? lic.expirationDate.slice(0, 10)
        : addDaysStr(todayStr(), 14)
    );
    setValidityNotes(lic?.notes || (startVal ? '' : ''));
  };

  const handleSaveValidity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validityOrg) return;
    setError('');
    setMessage('');

    if (validityMode === 'QUICK_RENEW') {
      await handleRenewLicense(validityOrg);
      setValidityOrg(null);
      return;
    }

    const daysCount = countDaysBetween(validityStart, validityEnd);
    if (daysCount <= 0) {
      setError('Expiry date must be after the start date.');
      return;
    }

    setSaving(true);
    try {
      const targetCycle: BillingCycle = validityMode === 'TRIAL' ? 'TRIAL' : validityCycle;
      const res = await salarApi.assignClientValidity(validityOrg.id, {
        mode: validityMode,
        billingCycle: targetCycle,
        startDate: validityStart,
        expirationDate: validityEnd,
        days: daysCount,
        notes: validityNotes.trim() || undefined,
      });
      setMessage(
        `${targetCycle === 'TRIAL' ? 'Assigned Trial' : 'Updated Validity'} for ${
          res.organization.instituteName
        }: ${validityStart} to ${res.license.expirationDate.slice(0, 10)} (${daysCount} days).`
      );
      setValidityOrg(null);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update client validity dates.');
    } finally {
      setSaving(false);
    }
  };

  const handleRenewLicense = async (org: Organization) => {
    if (!org.licenseId) {
      setError(`No active license record found for ${org.instituteName}.`);
      return;
    }
    setError('');
    setMessage('');
    setSaving(true);
    try {
      const res = await salarApi.renewLicense(org.licenseId);
      setMessage(
        `Renewed license ${res.license.licenseKey} for ${org.instituteName} until ${res.license.expirationDate.slice(
          0,
          10
        )} (portal restored).`
      );
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to renew client license.');
    } finally {
      setSaving(false);
    }
  };

  const handleOpenDelete = (org: Organization) => {
    setError('');
    setDeleteCreateBackup(false);
    setDeleteOrg(org);
  };

  const handleConfirmDelete = async () => {
    if (!deleteOrg) return;
    setError('');
    setMessage('');
    setSaving(true);
    try {
      const res = await salarApi.deleteOrganization(deleteOrg.id, { createBackup: deleteCreateBackup });
      if (lastCreatedOrg?.id === deleteOrg.id) {
        setLastCreatedOrg(null);
        setLastCreatedPortalPath('');
      }
      if (selectedOrg?.id === deleteOrg.id) {
        setSelectedOrg(null);
      }
      const freedText =
        res.freedAllocCodes && res.freedAllocCodes.length > 0
          ? ` Released allocation ${res.freedAllocCodes.join(', ')} back to AVAILABLE.`
          : '';
      const bkpText = res.backupArchiveName ? ` Backup saved: ${res.backupArchiveName}.` : '';
      setMessage(`Deleted client ${deleteOrg.instituteName} (${deleteOrg.id}) and its isolated database.${freedText}${bkpText}`);
      setDeleteOrg(null);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete client organization.');
    } finally {
      setSaving(false);
    }
  };

  const openInspectEditPayment = (p: SaasPaymentRecord) => {
    setError('');
    setInspectEditPay(p);
    setInspectEditStatus(p.status);
    setInspectEditMode(p.paymentMode || 'UPI');
    setInspectEditAmount(String(p.amount));
    setInspectEditUtr(p.utrOrReference || p.gatewayPaymentId);
    setInspectEditDate((p.paidDate || p.createdAt).slice(0, 10));
    setInspectEditPayer(p.payerName || '');
    setInspectEditNotes(p.notes || '');
  };

  const handleInspectEditPaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectEditPay || !selectedOrg) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const res = await salarApi.updatePayment(inspectEditPay.id, {
        status: inspectEditStatus,
        paymentMode: inspectEditMode,
        amount: inspectEditAmount.trim() ? Number(inspectEditAmount) : undefined,
        utrOrReference: inspectEditUtr.trim(),
        paidDate: inspectEditDate,
        payerName: inspectEditPayer.trim(),
        notes: inspectEditNotes.trim(),
        recalculateValidity: true,
      });
      setMessage(`Updated payment ${res.payment.utrOrReference || res.payment.gatewayPaymentId} (${res.payment.status}).`);
      setInspectEditPay(null);
      await Promise.all([loadOrgSummary(selectedOrg.id), onRefresh()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update payment.');
    } finally {
      setSaving(false);
    }
  };

  const handleInspectDeletePaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectDeletePay || !selectedOrg) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      await salarApi.deletePayment(inspectDeletePay.id, {
        reason: inspectDeleteReason.trim() || 'Deleted by Platform Owner',
        recalculateValidity: inspectDeleteRecalc,
      });
      setMessage(`Deleted payment ${inspectDeletePay.utrOrReference || inspectDeletePay.gatewayPaymentId}. Client portal updated.`);
      setInspectDeletePay(null);
      setInspectDeleteReason('');
      await Promise.all([loadOrgSummary(selectedOrg.id), onRefresh()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete payment.');
    } finally {
      setSaving(false);
    }
  };

  const openInspectEditInvoice = (inv: SubscriptionInvoice) => {
    setError('');
    setInspectEditInv(inv);
    setInspectEditInvSubtotal(String(inv.subtotal));
    setInspectEditInvGstPercent(String(inv.gstPercent ?? data.systemSettings.defaultGstPercent ?? 18));
    setInspectEditInvDueDate((inv.dueDate || inv.createdAt).slice(0, 10));
    setInspectEditInvDesc(inv.description || '');
    setInspectEditInvStatus(inv.status);
  };

  const handleInspectEditInvoiceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectEditInv || !selectedOrg) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const res = await salarApi.updateInvoice(inspectEditInv.id, {
        subtotal: inspectEditInvSubtotal.trim() ? Number(inspectEditInvSubtotal) : undefined,
        gstPercent: inspectEditInvGstPercent.trim() ? Number(inspectEditInvGstPercent) : undefined,
        dueDate: inspectEditInvDueDate,
        description: inspectEditInvDesc.trim(),
        status: inspectEditInvStatus,
      });
      setMessage(`Updated invoice ${res.invoice.invoiceNumber} (${res.invoice.status}). Client portal synced.`);
      setInspectEditInv(null);
      await Promise.all([loadOrgSummary(selectedOrg.id), onRefresh()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update invoice.');
    } finally {
      setSaving(false);
    }
  };

  const handleInspectDeleteInvoiceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectDeleteInv || !selectedOrg) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const res = await salarApi.deleteInvoice(inspectDeleteInv.id, {
        deleteLinkedPayments: inspectDeleteInvLinkedPayments,
        reason: inspectDeleteInvReason.trim() || 'Deleted by Platform Owner',
      });
      setMessage(
        `Deleted invoice ${res.invoiceNumber}${
          res.deletedPaymentsCount > 0 ? ` and ${res.deletedPaymentsCount} linked payment(s)` : ''
        }. Hidden from Client Portal.`
      );
      setInspectDeleteInv(null);
      setInspectDeleteInvReason('');
      await Promise.all([loadOrgSummary(selectedOrg.id), onRefresh()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete invoice.');
    } finally {
      setSaving(false);
    }
  };

  const persistence = data.persistenceStatus || data.infrastructure.persistenceStatus;

  const handleExportSnapshot = async () => {
    setError('');
    setMessage('');
    setSaving(true);
    try {
      const bundle = await salarApi.exportPersistenceSnapshot();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `salar-platform-snapshot-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setMessage('Downloaded portable SALAR platform snapshot (.json).');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to export platform snapshot.');
    } finally {
      setSaving(false);
    }
  };

  const handleImportSnapshot = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setMessage('');
    setSaving(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const res = await salarApi.importPersistenceSnapshot(parsed);
      setMessage(
        `Restored ${res.organizationsCount} client organization(s) and ${res.tenantsCount} tenant store(s) from snapshot.`
      );
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Invalid or corrupted platform snapshot file.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {persistence && !persistence.persistent && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 space-y-2.5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="text-xs leading-relaxed">
                <p className="font-bold text-amber-950">
                  Ephemeral Serverless Storage (/tmp) — Connect Cloud KV or Blob for Permanent Persistence
                </p>
                <p className="mt-0.5 text-amber-900">
                  Add <span className="font-mono font-semibold">UPSTASH_REDIS_REST_URL</span> +{' '}
                  <span className="font-mono font-semibold">UPSTASH_REDIS_REST_TOKEN</span> (or{' '}
                  <span className="font-mono font-semibold">BLOB_READ_WRITE_TOKEN</span>) in deployment settings.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={saving}
                onClick={handleExportSnapshot}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-amber-300 rounded-lg text-xs font-semibold text-amber-900 hover:bg-amber-100"
              >
                <Download className="w-3.5 h-3.5" />
                Download Snapshot
              </button>
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-900 text-white rounded-lg text-xs font-semibold hover:bg-amber-950 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                Restore Snapshot
                <input type="file" accept="application/json,.json" onChange={handleImportSnapshot} className="hidden" />
              </label>
            </div>
          </div>
        </div>
      )}

      {persistence && persistence.persistent && persistence.isVercel && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <Cloud className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>
              <span className="font-semibold">Cloud Persistence Active:</span> {persistence.providerLabel}
              {persistence.lastSyncedAt ? ` · Synced ${new Date(persistence.lastSyncedAt).toLocaleTimeString()}` : ''}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={handleExportSnapshot}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-emerald-300 rounded font-semibold text-emerald-800 hover:bg-emerald-100"
            >
              <Download className="w-3 h-3" />
              Export Snapshot
            </button>
            <label className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-emerald-300 rounded font-semibold text-emerald-800 hover:bg-emerald-100 cursor-pointer">
              <Upload className="w-3 h-3" />
              Restore Snapshot
              <input type="file" accept="application/json,.json" onChange={handleImportSnapshot} className="hidden" />
            </label>
          </div>
        </div>
      )}

      {message && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex flex-wrap items-center justify-between gap-2">
          <span>{message}</span>
          {lastCreatedPortalPath && (
            <div className="inline-flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => copyPortalUrl('banner', `${window.location.origin}${lastCreatedPortalPath}`)}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-emerald-300 rounded font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                {copiedId === 'banner' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedId === 'banner' ? 'Copied Link' : 'Copy Portal Link'}
              </button>
              {lastCreatedOrg && (
                <button
                  type="button"
                  onClick={() => {
                    setShareAutoInvite(false);
                    setShareOrg(lastCreatedOrg);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-emerald-300 rounded font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  <Share2 className="w-3 h-3" />
                  Share Portal
                </button>
              )}
              <a
                href={lastCreatedPortalPath}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#0032A0] text-white rounded font-semibold hover:bg-[#00257a]"
                title={lastCreatedPasscodeSet ? 'Open Client Exam Portal' : 'Open Portal & Claim Admin Gate'}
              >
                <ExternalLink className="w-3 h-3" />
                Open Client Exam Portal
              </a>
            </div>
          )}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{error}</div>
      )}

      {/* Toolbar */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-1 flex-col sm:flex-row sm:flex-wrap sm:items-center gap-3 min-w-0">
          <div className="relative flex-1 min-w-0 sm:min-w-[220px] max-w-md w-full">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search institute, org ID, license key, portal slug..."
              className="w-full pl-9 pr-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0032A0]"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            className="w-full sm:w-auto px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
          >
            <option value="ALL">All Statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="SUSPENDED">Suspended</option>
            <option value="ARCHIVED">Archived</option>
          </select>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
          <a
            href="/p/salar-test"
            target="_blank"
            rel="noopener noreferrer"
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2.5 sm:py-2 border border-blue-200 bg-blue-50 hover:bg-blue-100 text-[#0032A0] text-xs font-semibold rounded-lg transition-colors whitespace-nowrap"
          >
            <ExternalLink className="w-4 h-4" />
            Open SALAR Portal Test
          </a>
          <button
            type="button"
            onClick={() => {
              setError('');
              setCreateOpen(true);
            }}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 sm:py-2 bg-[#0032A0] hover:bg-[#00257a] text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Register Client Organization
          </button>
        </div>
      </div>

      {/* Mobile Card List (< md) */}
      <div className="md:hidden space-y-3">
        {filteredOrgs.map((org) => {
          const lic = data.licenses.find((l) => l.id === org.licenseId);
          const tenant = data.tenants.find((t) => t.id === org.tenantId);
          const alloc = data.portalAllocations.find((a) => a.id === org.portalAllocationId);
          const binding = data.portalBindings?.find((b) => b.organizationId === org.id);
          const portalPath = getPortalPath(org);
          const fullPortalUrl = getFullPortalUrl(org);
          const dbId = org.databaseId || tenant?.databaseId || binding?.databaseId || 'salar_tenant_001';
          const dbStatus = binding?.databaseStatus || (org.status === 'ACTIVE' ? tenant?.status || 'ACTIVE' : org.status);
          const effectiveLicenseStatus = binding?.licenseStatus || lic?.status || 'NONE';

          return (
            <div key={org.id} className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold text-sm text-[#0F172A] truncate">{org.instituteName}</p>
                  <p className="text-[11px] font-mono text-[#0032A0]">
                    {org.id} {alloc ? `· ${alloc.code}` : ''}
                    {org.billingCycle === 'TRIAL' ? ' · TRIAL PLAN' : ''}
                  </p>
                  <p className="text-xs text-slate-500 truncate">
                    {org.email} · {org.planCode}
                  </p>
                </div>
                <span
                  className={`shrink-0 text-[11px] font-mono px-2 py-0.5 rounded font-semibold ${
                    effectiveLicenseStatus === 'ACTIVE'
                      ? 'bg-emerald-50 text-emerald-700'
                      : effectiveLicenseStatus === 'REVOKED'
                      ? 'bg-red-50 text-red-700'
                      : 'bg-amber-50 text-amber-800'
                  }`}
                >
                  {effectiveLicenseStatus}
                </span>
              </div>

              <div className="p-2.5 rounded-lg bg-slate-50 border border-[#E2E8F0] space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <a
                    href={portalPath}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono font-semibold text-[#0032A0] hover:underline truncate"
                  >
                    {fullPortalUrl}
                  </a>
                  <button
                    type="button"
                    onClick={() => copyPortalUrl(`m-${org.id}`, fullPortalUrl)}
                    className="p-1.5 rounded border border-[#E2E8F0] bg-white text-slate-600 shrink-0"
                    title="Copy Portal Link"
                  >
                    {copiedId === `m-${org.id}` ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px] font-mono text-slate-600 pt-1 border-t border-slate-200/80">
                  <span className="truncate">
                    {org.billingCycle} · {lic?.licenseKey || '—'}
                  </span>
                  <span className="text-right">
                    Exp: {lic ? lic.expirationDate.slice(0, 10) : '—'}
                  </span>
                  <span className="truncate">DB: {dbId} ({dbStatus})</span>
                  <span className="text-right">Client: {org.status}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <a
                  href={portalPath}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open
                </a>
                <button
                  type="button"
                  onClick={() => handleOpenEditOrg(org)}
                  className="p-2 rounded-lg border border-[#E2E8F0] text-slate-700"
                  title="Edit Client"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShareAutoInvite(false);
                    setShareOrg(org);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg text-[#0032A0]"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  Share
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenChangeDomain(org)}
                  className="p-2 rounded-lg border border-[#E2E8F0] text-slate-600"
                  title="Change Domain"
                >
                  <Globe className="w-3.5 h-3.5" />
                </button>
                {org.status === 'ACTIVE' ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleToggleStatus(org, 'SUSPENDED')}
                    className="p-2 rounded-lg border border-amber-200 text-amber-700"
                    title="Suspend Client"
                  >
                    <PauseCircle className="w-3.5 h-3.5" />
                  </button>
                ) : org.status === 'SUSPENDED' ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleToggleStatus(org, 'ACTIVE')}
                    className="p-2 rounded-lg border border-emerald-200 text-emerald-700"
                    title="Activate Client"
                  >
                    <PlayCircle className="w-3.5 h-3.5" />
                  </button>
                ) : org.status === 'ARCHIVED' ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleRestoreOrg(org)}
                    className="p-2 rounded-lg border border-emerald-200 text-emerald-700"
                    title="Restore Client"
                  >
                    <ArchiveRestore className="w-3.5 h-3.5" />
                  </button>
                ) : null}
                {!isProtectedOrg(org) && org.status !== 'ARCHIVED' && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setArchiveReason('Archived by Platform Owner');
                      setArchiveOrg(org);
                    }}
                    className="p-2 rounded-lg border border-slate-200 text-slate-600"
                    title="Archive Client"
                  >
                    <Archive className="w-3.5 h-3.5" />
                  </button>
                )}
                {!isProtectedOrg(org) && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleOpenDelete(org)}
                    className="p-2 rounded-lg border border-red-200 text-red-600 hover:bg-red-50"
                    title="Delete Client"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedOrg(org)}
                  className="ml-auto px-2.5 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
                >
                  Inspect 360°
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Desktop Client License & Portal Binding Table (md+) */}
      <div className="hidden md:block bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-slate-50 text-[11px] font-mono text-slate-500 uppercase">
                <th className="py-3 px-4">Client Name</th>
                <th className="py-3 px-4">License Key</th>
                <th className="py-3 px-4">Client Portal URL</th>
                <th className="py-3 px-4">Database Status</th>
                <th className="py-3 px-4">License Status</th>
                <th className="py-3 px-4">Expiry Date</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredOrgs.map((org) => {
                const lic = data.licenses.find((l) => l.id === org.licenseId);
                const tenant = data.tenants.find((t) => t.id === org.tenantId);
                const alloc = data.portalAllocations.find((a) => a.id === org.portalAllocationId);
                const binding = data.portalBindings?.find((b) => b.organizationId === org.id);
                const portalPath = getPortalPath(org);
                const fullPortalUrl = getFullPortalUrl(org);
                const dbId = org.databaseId || tenant?.databaseId || binding?.databaseId || 'salar_tenant_001';
                const dbStatus = binding?.databaseStatus || (org.status === 'ACTIVE' ? tenant?.status || 'ACTIVE' : org.status);
                const effectiveLicenseStatus = binding?.licenseStatus || lic?.status || 'NONE';

                return (
                  <tr key={org.id} className="hover:bg-slate-50/70 align-top">
                    <td className="py-3.5 px-4">
                      <p className="font-semibold text-[#0F172A]">{org.instituteName}</p>
                      <p className="text-xs font-mono text-[#0032A0]">
                        {org.id} {alloc ? `· ${alloc.code}` : ''}
                        {org.billingCycle === 'TRIAL' ? ' · TRIAL PLAN' : ''}
                      </p>
                      <p className="text-xs text-slate-500">
                        {org.email} · {org.planCode}
                      </p>
                    </td>

                    <td className="py-3.5 px-4">
                      <p className="text-xs font-mono font-semibold text-[#0F172A]">
                        {lic?.licenseKey || '—'}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500">
                        {org.billingCycle} · {org.studentCapacity} stu
                      </p>
                    </td>

                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-1.5">
                        <a
                          href={portalPath}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs font-mono font-semibold text-[#0032A0] hover:underline truncate max-w-[200px]"
                          title={fullPortalUrl}
                        >
                          {fullPortalUrl}
                        </a>
                        <button
                          type="button"
                          onClick={() => copyPortalUrl(org.id, fullPortalUrl)}
                          className="p-1 rounded border border-[#E2E8F0] text-slate-500 hover:text-[#0032A0] hover:bg-slate-50 shrink-0"
                          title="Copy Portal Link"
                        >
                          {copiedId === org.id ? (
                            <Check className="w-3 h-3 text-emerald-600" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                      </div>
                      <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                        {org.subdomain}
                        {binding?.domainStatus ? ` · ${binding.domainStatus}` : ''}
                      </p>
                      {org.customDomain && (
                        <p className="text-[11px] font-mono text-[#0032A0]">{org.customDomain}</p>
                      )}
                    </td>

                    <td className="py-3.5 px-4">
                      <div className="inline-flex items-center gap-1 text-xs font-mono font-semibold text-[#0F172A]">
                        <Database className="w-3.5 h-3.5 text-[#0032A0]" />
                        <span>{dbId}</span>
                      </div>
                      <p className="mt-1">
                        <span
                          className={`inline-block text-[11px] font-mono px-2 py-0.5 rounded font-semibold ${
                            dbStatus === 'ACTIVE'
                              ? 'bg-emerald-50 text-emerald-700'
                              : dbStatus === 'SUSPENDED'
                              ? 'bg-amber-50 text-amber-800'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {dbStatus}
                        </span>
                      </p>
                    </td>

                    <td className="py-3.5 px-4">
                      <span
                        className={`inline-block text-[11px] font-mono px-2 py-0.5 rounded font-semibold ${
                          effectiveLicenseStatus === 'ACTIVE'
                            ? 'bg-emerald-50 text-emerald-700'
                            : effectiveLicenseStatus === 'SUSPENDED' || effectiveLicenseStatus === 'EXPIRED'
                            ? 'bg-amber-50 text-amber-800'
                            : effectiveLicenseStatus === 'REVOKED'
                            ? 'bg-red-50 text-red-700'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {effectiveLicenseStatus}
                      </span>
                      <p className="text-[11px] font-mono text-slate-500 mt-1">Client: {org.status}</p>
                    </td>

                    <td className="py-3.5 px-4 text-xs font-mono text-slate-700 tabular-nums whitespace-nowrap">
                      {lic ? (
                        <button
                          type="button"
                          onClick={() => lic.status !== 'REVOKED' && handleOpenValidityModal(org)}
                          className="text-left group"
                          title="Click to assign Trial or change expiry date"
                        >
                          <span className="block group-hover:text-[#0032A0] group-hover:underline">
                            {lic.expirationDate.slice(0, 10)}
                          </span>
                          {(() => {
                            const rem = getDaysRemaining(lic.expirationDate);
                            if (rem === null) return null;
                            return (
                              <span
                                className={`block text-[10px] mt-0.5 ${
                                  rem <= 0
                                    ? 'text-red-600 font-semibold'
                                    : rem <= 7
                                    ? 'text-amber-700 font-semibold'
                                    : org.billingCycle === 'TRIAL'
                                    ? 'text-[#0032A0]'
                                    : 'text-slate-400'
                                }`}
                              >
                                {rem <= 0
                                  ? 'Expired'
                                  : `${rem}d left${org.billingCycle === 'TRIAL' ? ' · TRIAL' : ''}`}
                              </span>
                            );
                          })()}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>

                    <td className="py-3.5 px-4 text-right">
                      <div className="inline-flex flex-wrap justify-end items-center gap-1 max-w-[280px]">
                        <button
                          type="button"
                          onClick={() => handleOpenEditOrg(org)}
                          className="p-1.5 rounded border border-[#E2E8F0] text-slate-600 hover:text-[#0032A0] hover:bg-slate-50"
                          title="Edit Client Organization"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => copyPortalUrl(`act-${org.id}`, fullPortalUrl)}
                          className="p-1.5 rounded border border-[#E2E8F0] text-slate-600 hover:text-[#0032A0] hover:bg-slate-50"
                          title="Copy Portal Link"
                        >
                          {copiedId === `act-${org.id}` ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>

                        <a
                          href={portalPath}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="p-1.5 rounded border border-[#E2E8F0] text-slate-600 hover:text-[#0032A0] hover:bg-slate-50"
                          title="Open Client Portal"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>

                        <a
                          href={buildQuickInviteHref(org, 'whatsapp')}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="p-1.5 rounded border border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                          title="Share on WhatsApp"
                        >
                          <MessageSquareShare className="w-3.5 h-3.5" />
                        </a>

                        <a
                          href={buildQuickInviteHref(org, 'email')}
                          className="p-1.5 rounded border border-[#E2E8F0] text-slate-600 hover:text-[#0032A0] hover:bg-slate-50"
                          title="Share by Email"
                        >
                          <Mail className="w-3.5 h-3.5" />
                        </a>

                        <button
                          type="button"
                          onClick={() => {
                            setShareAutoInvite(true);
                            setShareOrg(org);
                          }}
                          className="p-1.5 rounded border border-[#E2E8F0] text-[#0032A0] hover:bg-blue-50"
                          title="Generate Admin Invitation & Share Portal"
                        >
                          <Send className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleOpenChangeDomain(org)}
                          className="p-1.5 rounded border border-[#E2E8F0] text-slate-600 hover:text-[#0032A0] hover:bg-slate-50"
                          title="Change Domain / Portal URL"
                        >
                          <Globe className="w-3.5 h-3.5" />
                        </button>

                        {onReassignPortal && org.portalAllocationId && !isProtectedOrg(org) && (
                          <button
                            type="button"
                            onClick={() => onReassignPortal(org.portalAllocationId!)}
                            className="p-1.5 rounded border border-[#E2E8F0] text-slate-600 hover:text-[#0032A0] hover:bg-slate-50"
                            title="Release / Replace Client's Portal Slot (Archives Current Client)"
                          >
                            <ArrowRightLeft className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {org.status === 'ACTIVE' ? (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => handleToggleStatus(org, 'SUSPENDED')}
                            className="p-1.5 rounded border border-amber-200 text-amber-700 hover:bg-amber-50"
                            title="Suspend Client"
                          >
                            <PauseCircle className="w-3.5 h-3.5" />
                          </button>
                        ) : org.status === 'SUSPENDED' ? (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => handleToggleStatus(org, 'ACTIVE')}
                            className="p-1.5 rounded border border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                            title="Activate Client"
                          >
                            <PlayCircle className="w-3.5 h-3.5" />
                          </button>
                        ) : org.status === 'ARCHIVED' ? (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => handleRestoreOrg(org)}
                            className="p-1.5 rounded border border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                            title="Restore Archived Client"
                          >
                            <ArchiveRestore className="w-3.5 h-3.5" />
                          </button>
                        ) : null}

                        {!isProtectedOrg(org) && org.status !== 'ARCHIVED' && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => {
                              setArchiveReason('Archived by Platform Owner');
                              setArchiveOrg(org);
                            }}
                            className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-100"
                            title="Archive Client Safely"
                          >
                            <Archive className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {lic && lic.status !== 'REVOKED' && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => handleOpenValidityModal(org)}
                            className="p-1.5 rounded border border-[#E2E8F0] text-[#0032A0] hover:bg-blue-50"
                            title="Assign Trial / Validity Dates"
                          >
                            <CalendarPlus className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {!isProtectedOrg(org) && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => handleOpenDelete(org)}
                            className="p-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50"
                            title="Delete Client Permanently"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => setSelectedOrg(org)}
                          className="px-2 py-1 text-[11px] font-semibold border border-[#E2E8F0] rounded hover:bg-slate-50"
                        >
                          Inspect 360°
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

      {/* Edit Client Organization Modal */}
      {editOrg && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-2xl max-h-[92dvh] overflow-y-auto p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <p className="text-xs font-mono text-[#0032A0]">{editOrg.id}</p>
                <h3 className="font-display font-bold text-base text-[#0F172A]">
                  Edit Client Organization — {editOrg.instituteName}
                </h3>
              </div>
              <button type="button" onClick={() => setEditOrg(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEditOrg} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Institute Name *</label>
                  <input
                    type="text"
                    required
                    value={edInstituteName}
                    onChange={(e) => setEdInstituteName(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Short Code</label>
                  <input
                    type="text"
                    maxLength={6}
                    value={edShortCode}
                    onChange={(e) => setEdShortCode(e.target.value.toUpperCase())}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Contact Person</label>
                  <input
                    type="text"
                    value={edContactPerson}
                    onChange={(e) => setEdContactPerson(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Admin Email *</label>
                  <input
                    type="email"
                    required
                    value={edEmail}
                    onChange={(e) => setEdEmail(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Mobile</label>
                  <input
                    type="text"
                    value={edMobile}
                    onChange={(e) => setEdMobile(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">City</label>
                  <input
                    type="text"
                    value={edCity}
                    onChange={(e) => setEdCity(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">State</label>
                  <input
                    type="text"
                    value={edState}
                    onChange={(e) => setEdState(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Country</label>
                  <input
                    type="text"
                    value={edCountry}
                    onChange={(e) => setEdCountry(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Address</label>
                  <input
                    type="text"
                    value={edAddress}
                    onChange={(e) => setEdAddress(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Website</label>
                  <input
                    type="text"
                    value={edWebsite}
                    onChange={(e) => setEdWebsite(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Plan Tier</label>
                  <select
                    value={edPlanCode}
                    onChange={(e) => setEdPlanCode(e.target.value as PlanCode)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    <option value="STARTER">STARTER</option>
                    <option value="PRO">PRO</option>
                    <option value="ENTERPRISE">ENTERPRISE</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Student Capacity</label>
                  <input
                    type="number"
                    min={10}
                    required
                    value={edStudentCap}
                    onChange={(e) => setEdStudentCap(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Exam Capacity</label>
                  <input
                    type="number"
                    min={5}
                    required
                    value={edExamCap}
                    onChange={(e) => setEdExamCap(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Custom Price Override (INR)</label>
                  <input
                    type="number"
                    min={0}
                    value={edCustomPrice}
                    onChange={(e) => setEdCustomPrice(e.target.value)}
                    placeholder="Plan default"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Expiry Policy</label>
                  <select
                    value={edAccessPolicy}
                    onChange={(e) => setEdAccessPolicy(e.target.value as ClientAccessPolicy)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    <option value="BLOCK_ALL">BLOCK_ALL</option>
                    <option value="READ_ONLY">READ_ONLY</option>
                    <option value="GRACE_PERIOD">GRACE_PERIOD</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Grace Period Days</label>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={edGraceDays}
                    onChange={(e) => setEdGraceDays(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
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
                  disabled={saving}
                  className="px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
                >
                  {saving ? 'Saving Changes...' : 'Save Client Profile'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Archive Organization Modal */}
      {archiveOrg && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-md p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs font-mono text-amber-700">{archiveOrg.id}</p>
                <h3 className="font-display font-bold text-base text-[#0F172A]">
                  Archive Client Safely — {archiveOrg.instituteName}
                </h3>
              </div>
              <button type="button" onClick={() => setArchiveOrg(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmArchive} className="space-y-4">
              <p className="text-xs text-slate-600">
                Archiving suspends public portal access while preserving a full snapshot of the organization, domain routing, licenses, and tenant data so it can be restored anytime.
              </p>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Archive Reason *</label>
                <input
                  type="text"
                  required
                  value={archiveReason}
                  onChange={(e) => setArchiveReason(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setArchiveOrg(null)}
                  className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg"
                >
                  {saving ? 'Archiving...' : 'Archive Client'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Share Client Portal Modal */}
      <ShareClientPortalModal
        org={shareOrg}
        data={data}
        autoGenerateInvite={shareAutoInvite}
        onClose={() => {
          setShareOrg(null);
          setShareAutoInvite(false);
        }}
        onRefresh={onRefresh}
      />

      {/* Change Domain / Portal URL Modal */}
      {domainOrg && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-lg max-h-[92dvh] overflow-y-auto p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <p className="text-xs font-mono text-[#0032A0]">{domainOrg.id}</p>
                <h3 className="font-display font-bold text-base text-[#0F172A]">
                  Change Portal URL &amp; Domain — {domainOrg.instituteName}
                </h3>
              </div>
              <button type="button" onClick={() => setDomainOrg(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveDomain} className="space-y-3.5">
              {error && (
                <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2 text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}
              {domainOrg.id !== 'SALAR-ORG-00001' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Verified App Portal Slug (`/p/&lt;slug&gt;`)
                  </label>
                  <input
                    type="text"
                    required
                    value={editSlug}
                    onChange={(e) => setEditSlug(e.target.value.toLowerCase())}
                    placeholder="apex-iit-academy"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Platform Subdomain
                </label>
                <input
                  type="text"
                  value={editSubdomain}
                  onChange={(e) => setEditSubdomain(e.target.value.toLowerCase())}
                  placeholder="apex.salartech.com"
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Client Custom Domain (Optional)
                </label>
                <input
                  type="text"
                  value={editCustomDomain}
                  onChange={(e) => setEditCustomDomain(e.target.value.toLowerCase())}
                  placeholder="portal.apexacademy.in"
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Enter domain name only (e.g. <span className="font-mono">exam.institute.com</span>). Protocol or trailing slashes are cleaned automatically.
                </p>
              </div>
              {editCustomDomain.trim() && (
                <div className="bg-slate-50 border border-[#E2E8F0] rounded-lg p-3 space-y-2 text-xs">
                  <label className="flex items-start gap-2 text-slate-800 font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activateCustomDomain}
                      onChange={(e) => setActivateCustomDomain(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-[#0032A0]"
                    />
                    <span>
                      Connect &amp; activate custom domain host routing immediately
                    </span>
                  </label>
                  <div className="text-[11px] text-slate-600 space-y-1 pl-5">
                    <p>
                      Point subdomain DNS <span className="font-semibold">CNAME</span> to{' '}
                      <code className="font-mono bg-white px-1.5 py-0.5 rounded border border-[#E2E8F0]">
                        {window.location.hostname.endsWith('.vercel.app')
                          ? 'cname.vercel-dns.com'
                          : window.location.hostname}
                      </code>
                    </p>
                    <p>
                      Or root domain <span className="font-semibold">A Record (@)</span> to{' '}
                      <code className="font-mono bg-white px-1.5 py-0.5 rounded border border-[#E2E8F0]">76.76.21.21</code>{' '}
                      and attach the domain in Vercel Settings → Domains if hosted on Vercel.
                    </p>
                  </div>
                </div>
              )}
              <label className="flex items-start gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={keepOldRedirect}
                  onChange={(e) => setKeepOldRedirect(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300"
                />
                <span>
                  Keep redirect active from the previous portal URL to the new URL cleanly.
                </span>
              </label>
              <div className="flex justify-end gap-2 pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setDomainOrg(null)}
                  className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
                >
                  {saving ? 'Connecting...' : 'Save & Connect Domain'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Organization Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-2xl max-h-[92dvh] overflow-y-auto">
            <div className="px-4 sm:px-6 py-4 border-b border-[#E2E8F0] flex items-center justify-between sticky top-0 bg-white z-10">
              <div className="flex items-center gap-2">
                <Building2 className="w-4 h-4 text-[#0032A0]" />
                <h2 className="font-display font-bold text-base text-[#0F172A]">
                  Register Client Organization
                </h2>
              </div>
              <button type="button" onClick={() => setCreateOpen(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="p-4 sm:p-6 space-y-4">
              {error && (
                <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2 text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Institute Name *</label>
                  <input
                    type="text"
                    required
                    value={instituteName}
                    onChange={(e) => setInstituteName(e.target.value)}
                    placeholder="e.g. Apex IIT Academy"
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Short Code</label>
                  <input
                    type="text"
                    maxLength={4}
                    value={shortCode}
                    onChange={(e) => setShortCode(e.target.value.toUpperCase())}
                    placeholder="APX"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Contact Person</label>
                  <input
                    type="text"
                    value={contactPerson}
                    onChange={(e) => setContactPerson(e.target.value)}
                    placeholder="Director name"
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Admin Email *</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@institute.com"
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Mobile</label>
                  <input
                    type="text"
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    placeholder="+91 98XXXXXXXX"
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">City</label>
                  <input
                    type="text"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">State</label>
                  <input
                    type="text"
                    value={stateName}
                    onChange={(e) => setStateName(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Country</label>
                  <input
                    type="text"
                    value={country}
                    onChange={(e) => setCountry(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Custom Domain (Optional)</label>
                  <input
                    type="text"
                    value={customDomain}
                    onChange={(e) => setCustomDomain(e.target.value)}
                    placeholder="portal.apexacademy.in"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Website</label>
                  <input
                    type="text"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                    placeholder="https://..."
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Plan</label>
                  <select
                    value={planCode}
                    onChange={(e) => setPlanCode(e.target.value as PlanCode)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    {data.licensePlans.map((p) => (
                      <option key={p.id} value={p.code}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Access / Billing Type</label>
                  <select
                    value={billingCycle}
                    onChange={(e) => handleBillingCycleChange(e.target.value as BillingCycle)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    <option value="TRIAL">Trial (Date-Based)</option>
                    <option value="MONTHLY">Monthly</option>
                    <option value="QUARTERLY">Quarterly</option>
                    <option value="YEARLY">Yearly</option>
                    <option value="CUSTOM">Custom Validity Date</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Deployment</label>
                  <select
                    value={deploymentType}
                    onChange={(e) => setDeploymentType(e.target.value as DeploymentType)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    <option value="SHARED_MULTI_TENANT">Shared Multi-Tenant</option>
                    <option value="DEDICATED">Dedicated</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Custom Price (INR)</label>
                  <input
                    type="number"
                    value={customPrice}
                    onChange={(e) => setCustomPrice(e.target.value)}
                    placeholder={billingCycle === 'TRIAL' ? '0 (Free Trial)' : 'Plan default'}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>

              <div className="p-3.5 bg-slate-50 border border-[#E2E8F0] rounded-lg space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#0F172A]">
                    {billingCycle === 'TRIAL' ? 'Trial Validity Date Window' : 'Access Start & Expiry Dates'}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[
                      { label: '3d Trial', days: 3 },
                      { label: '7d Trial', days: 7 },
                      { label: '14d Trial', days: 14 },
                      { label: '30d Trial', days: 30 },
                      { label: '90d', days: 90 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          const base = startDate || todayStr();
                          if (preset.days <= 30 && billingCycle !== 'CUSTOM') {
                            setBillingCycle('TRIAL');
                            setCustomPrice('0');
                          }
                          setExpirationDate(addDaysStr(base, preset.days));
                        }}
                        className={`px-2 py-1 text-[11px] font-mono rounded border transition-colors ${
                          countDaysBetween(startDate, expirationDate) === preset.days
                            ? 'bg-[#0032A0] text-white border-[#0032A0]'
                            : 'bg-white text-slate-700 border-[#E2E8F0] hover:border-[#0032A0]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">Start Date</label>
                    <input
                      type="date"
                      required
                      value={startDate}
                      onChange={(e) => {
                        const nextStart = e.target.value;
                        const prevDays = Math.max(1, countDaysBetween(startDate, expirationDate));
                        setStartDate(nextStart);
                        if (nextStart) {
                          setExpirationDate(addDaysStr(nextStart, prevDays));
                        }
                      }}
                      className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      {billingCycle === 'TRIAL' ? 'Trial End / Expiry Date' : 'Expiry Date'}
                    </label>
                    <input
                      type="date"
                      required
                      min={addDaysStr(startDate, 1)}
                      value={expirationDate}
                      onChange={(e) => setExpirationDate(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg bg-white"
                    />
                  </div>
                  <div className="text-xs font-mono text-slate-600 pb-2">
                    Duration:{' '}
                    <strong className="text-[#0032A0]">
                      {countDaysBetween(startDate, expirationDate)} days
                    </strong>
                    {billingCycle === 'TRIAL' ? ' · Free Trial' : ''}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Portal Allocation Slot ({availableAllocations.length} available)
                  </label>
                  <select
                    value={portalAllocationId}
                    onChange={(e) => setPortalAllocationId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    <option value="">Auto-assign matching available allocation</option>
                    {availableAllocations.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} — {a.name} ({a.deploymentType}, {a.capacityStudents} students)
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Initial Client Admin Passcode (Optional)
                  </label>
                  <input
                    type="text"
                    value={initialAdminPasscode}
                    onChange={(e) => setInitialAdminPasscode(e.target.value)}
                    placeholder="Min 6 chars (or client claims on first visit)"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>

              <div className="pt-3 border-t border-[#E2E8F0] flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 border border-[#E2E8F0] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#0032A0] hover:bg-[#00257a] rounded-lg disabled:opacity-60"
                >
                  {saving ? 'Provisioning Client...' : 'Create Client, Tenant & Signed License'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 360° Inspect Organization Drawer/Modal */}
      {selectedOrg && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-3xl max-h-[92dvh] overflow-y-auto p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between border-b border-[#E2E8F0] pb-3 gap-3">
              <div>
                <p className="text-xs font-mono text-[#0032A0]">
                  {selectedOrg.id} · {selectedOrg.status}
                  {inspectSummary?.accessEvaluation ? ` · ACCESS: ${inspectSummary.accessEvaluation.accessMode}` : ''}
                </p>
                <h3 className="font-display font-bold text-lg text-[#0F172A]">{selectedOrg.instituteName}</h3>
              </div>
              <button type="button" onClick={() => setSelectedOrg(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 6 Inspect Tabs */}
            <div className="flex flex-wrap gap-1.5 border-b border-[#E2E8F0] pb-3">
              {(
                [
                  { id: 'OVERVIEW', label: 'Overview & Limits' },
                  { id: 'PAYMENTS', label: `Payments & Invoices (${inspectSummary?.payments.length ?? 0})` },
                  { id: 'SUBSCRIPTIONS', label: `Subscriptions (${inspectSummary?.subscriptionHistory.length ?? 0})` },
                  { id: 'TRIALS', label: `Trial History (${inspectSummary?.trialHistory.length ?? 0})` },
                  { id: 'LOGINS', label: `Login Activity (${inspectSummary?.loginActivity.length ?? 0})` },
                  { id: 'PASSWORDS', label: 'Password Reset' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setInspectTab(tab.id)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                    inspectTab === tab.id ? 'bg-[#0032A0] text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {inspectLoading && !inspectSummary ? (
              <p className="py-8 text-center text-xs font-mono text-slate-500">
                Loading live client organization summary...
              </p>
            ) : inspectTab === 'OVERVIEW' ? (
              <div className="space-y-4">
                <div className="p-3 rounded-lg bg-blue-50/70 border border-blue-200 space-y-1.5 text-xs">
                  <p className="text-[11px] font-mono font-semibold text-[#0032A0] uppercase">
                    Dedicated Client Portal Link
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-[#0F172A] truncate">
                      {getFullPortalUrl(selectedOrg)}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyPortalUrl('inspect', getFullPortalUrl(selectedOrg))}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-blue-200 rounded font-semibold text-[#0032A0] shrink-0"
                    >
                      {copiedId === 'inspect' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedId === 'inspect' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-lg bg-slate-50 border border-[#E2E8F0]">
                    <p className="text-slate-500">Independent Database ID</p>
                    <p className="font-mono font-semibold text-[#0F172A] mt-0.5">
                      {selectedOrg.databaseId || 'salar_tenant_001'}
                    </p>
                    <p className="text-[11px] font-mono text-slate-400">{selectedOrg.tenantId}</p>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-50 border border-[#E2E8F0]">
                    <p className="text-slate-500">Portal Subdomain &amp; Allocation</p>
                    <p className="font-mono font-semibold text-[#0F172A] mt-0.5 break-all">{selectedOrg.subdomain}</p>
                    <p className="text-[11px] font-mono text-slate-400">{selectedOrg.portalAllocationId || 'Unbound'}</p>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-50 border border-[#E2E8F0]">
                    <p className="text-slate-500">Administrator Account</p>
                    <p className="font-semibold text-[#0F172A] mt-0.5">{selectedOrg.contactPerson}</p>
                    <p className="text-slate-600 break-all">{selectedOrg.email}</p>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-50 border border-[#E2E8F0]">
                    <p className="text-slate-500">Plan, Limits &amp; Enforcement Policy</p>
                    <p className="font-mono text-[#0F172A] mt-0.5">
                      {selectedOrg.planCode} · {selectedOrg.studentCapacity} stu · {selectedOrg.examCapacity} exams
                    </p>
                    <p className="text-[11px] font-mono text-[#0032A0] mt-0.5">
                      Policy: {selectedOrg.clientAccessPolicy || 'BLOCK_ALL'} ({selectedOrg.graceDays ?? 7}d grace)
                    </p>
                  </div>
                </div>
              </div>
            ) : inspectTab === 'PAYMENTS' ? (
              <div className="space-y-4">
                <div>
                  <h4 className="text-xs font-mono font-bold uppercase text-slate-500 mb-2">Invoices</h4>
                  <div className="border border-[#E2E8F0] rounded-lg overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 border-b border-[#E2E8F0] font-mono text-[11px] text-slate-500">
                        <tr>
                          <th className="py-2 px-3">Invoice</th>
                          <th className="py-2 px-3">Total / Paid / Due</th>
                          <th className="py-2 px-3">Due Date</th>
                          <th className="py-2 px-3">Status</th>
                          <th className="py-2 px-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {inspectSummary?.invoices.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="py-4 text-center text-slate-500">
                              No invoices generated yet.
                            </td>
                          </tr>
                        ) : (
                          inspectSummary?.invoices.map((inv) => {
                            const paid = inv.paidAmount ?? (inv.status === 'PAID' ? inv.totalAmount : 0);
                            const due = inv.balanceDue ?? Math.max(0, inv.totalAmount - paid);
                            return (
                              <tr key={inv.id}>
                                <td className="py-2 px-3 font-mono font-semibold text-[#0F172A]">{inv.invoiceNumber}</td>
                                <td className="py-2 px-3 font-mono">
                                  {formatCurrencyINR(inv.totalAmount)} · Paid {formatCurrencyINR(paid)} · Due{' '}
                                  {formatCurrencyINR(due)}
                                </td>
                                <td className="py-2 px-3 font-mono">{inv.dueDate.slice(0, 10)}</td>
                                <td className="py-2 px-3 font-mono font-semibold">{inv.status}</td>
                                <td className="py-2 px-3 text-right whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={saving}
                                      onClick={() => openInspectEditInvoice(inv)}
                                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold border border-[#E2E8F0] text-slate-700 rounded hover:bg-slate-50"
                                    >
                                      <Pencil className="w-3 h-3" />
                                      Edit
                                    </button>
                                    <button
                                      type="button"
                                      disabled={saving}
                                      onClick={() => {
                                        setError('');
                                        setInspectDeleteInv(inv);
                                        setInspectDeleteInvReason('Accidentally generated invoice');
                                        setInspectDeleteInvLinkedPayments(true);
                                      }}
                                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold border border-red-200 text-red-700 rounded hover:bg-red-50"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                      Delete
                                    </button>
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
                <div>
                  <h4 className="text-xs font-mono font-bold uppercase text-slate-500 mb-2">Payments</h4>
                  <div className="border border-[#E2E8F0] rounded-lg overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 border-b border-[#E2E8F0] font-mono text-[11px] text-slate-500">
                        <tr>
                          <th className="py-2 px-3">Payment / UTR</th>
                          <th className="py-2 px-3">Amount</th>
                          <th className="py-2 px-3">Verification</th>
                          <th className="py-2 px-3">Status</th>
                          <th className="py-2 px-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {inspectSummary?.payments.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="py-4 text-center text-slate-500">
                              No payments recorded yet.
                            </td>
                          </tr>
                        ) : (
                          inspectSummary?.payments.map((p) => (
                            <tr key={p.id}>
                              <td className="py-2 px-3 font-mono">
                                <div className="font-semibold text-[#0F172A]">{p.gatewayPaymentId}</div>
                                <div className="text-[11px] text-slate-500">{p.utrOrReference || '—'}</div>
                              </td>
                              <td className="py-2 px-3 font-mono">{formatCurrencyINR(p.amount)}</td>
                              <td className="py-2 px-3 font-mono text-[11px]">{p.verificationSource || 'CLIENT_SUBMITTED'}</td>
                              <td className="py-2 px-3 font-mono font-semibold">{p.status}</td>
                              <td className="py-2 px-3 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={saving}
                                    onClick={() => openInspectEditPayment(p)}
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold border border-[#E2E8F0] text-slate-700 rounded hover:bg-slate-50"
                                  >
                                    <Pencil className="w-3 h-3" />
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    disabled={saving}
                                    onClick={() => {
                                      setError('');
                                      setInspectDeletePay(p);
                                      setInspectDeleteReason('Accidentally created payment entry');
                                      setInspectDeleteRecalc(false);
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold border border-red-200 text-red-700 rounded hover:bg-red-50"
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
              </div>
            ) : inspectTab === 'SUBSCRIPTIONS' ? (
              <div className="space-y-4 text-xs">
                {inspectSummary?.subscription && (
                  <div className="p-3.5 rounded-lg bg-slate-50 border border-[#E2E8F0] grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono">
                    <div>
                      <p className="text-slate-500">Plan / Cycle</p>
                      <p className="font-bold text-[#0F172A]">
                        {inspectSummary.subscription.planCode} ({inspectSummary.subscription.billingCycle})
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Status</p>
                      <p className="font-bold text-[#0032A0]">{inspectSummary.subscription.status}</p>
                    </div>
                    <div>
                      <p className="text-slate-500">Amount</p>
                      <p className="font-bold text-[#0F172A]">{formatCurrencyINR(inspectSummary.subscription.totalAmount)}</p>
                    </div>
                    <div>
                      <p className="text-slate-500">Period End</p>
                      <p className="font-bold text-[#0F172A]">{inspectSummary.subscription.currentPeriodEnd.slice(0, 10)}</p>
                    </div>
                  </div>
                )}
                <div className="border border-[#E2E8F0] rounded-lg overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-[#E2E8F0] font-mono text-[11px] text-slate-500">
                      <tr>
                        <th className="py-2 px-3">Timestamp</th>
                        <th className="py-2 px-3">Action</th>
                        <th className="py-2 px-3">Transition</th>
                        <th className="py-2 px-3">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {inspectSummary?.subscriptionHistory.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="py-4 text-center text-slate-500">
                            No subscription lifecycle history recorded.
                          </td>
                        </tr>
                      ) : (
                        inspectSummary?.subscriptionHistory.map((h) => (
                          <tr key={h.id}>
                            <td className="py-2 px-3 font-mono text-slate-500 whitespace-nowrap">
                              {new Date(h.timestamp).toLocaleString()}
                            </td>
                            <td className="py-2 px-3 font-mono font-semibold text-[#0032A0]">{h.action}</td>
                            <td className="py-2 px-3 font-mono">
                              {h.fromPlanCode || '—'} → {h.toPlanCode || '—'} ({h.toStatus || '—'})
                            </td>
                            <td className="py-2 px-3 text-slate-600">{h.reason}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : inspectTab === 'TRIALS' ? (
              <div className="border border-[#E2E8F0] rounded-lg overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-[#E2E8F0] font-mono text-[11px] text-slate-500">
                    <tr>
                      <th className="py-2 px-3">Timestamp</th>
                      <th className="py-2 px-3">Action</th>
                      <th className="py-2 px-3">Expiry Window</th>
                      <th className="py-2 px-3">Policy &amp; Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {inspectSummary?.trialHistory.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-slate-500">
                          No trial events recorded for this organization.
                        </td>
                      </tr>
                    ) : (
                      inspectSummary?.trialHistory.map((t) => (
                        <tr key={t.id}>
                          <td className="py-2 px-3 font-mono text-slate-500 whitespace-nowrap">
                            {new Date(t.timestamp).toLocaleString()}
                          </td>
                          <td className="py-2 px-3 font-mono font-semibold text-[#0032A0]">{t.action}</td>
                          <td className="py-2 px-3 font-mono">
                            {t.fromExpiryDate ? t.fromExpiryDate.slice(0, 10) : '—'} →{' '}
                            {t.toExpiryDate ? t.toExpiryDate.slice(0, 10) : '—'}
                          </td>
                          <td className="py-2 px-3 text-slate-600">
                            {t.policy ? `[${t.policy}] ` : ''}
                            {t.notes}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            ) : inspectTab === 'LOGINS' ? (
              <div className="border border-[#E2E8F0] rounded-lg overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-[#E2E8F0] font-mono text-[11px] text-slate-500">
                    <tr>
                      <th className="py-2 px-3">Time</th>
                      <th className="py-2 px-3">Role / Account</th>
                      <th className="py-2 px-3">IP</th>
                      <th className="py-2 px-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {inspectSummary?.loginActivity.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-slate-500">
                          No login activity recorded yet for this client.
                        </td>
                      </tr>
                    ) : (
                      inspectSummary?.loginActivity.map((ev) => (
                        <tr key={ev.id}>
                          <td className="py-2 px-3 font-mono text-slate-500 whitespace-nowrap">
                            {new Date(ev.timestamp).toLocaleString()}
                          </td>
                          <td className="py-2 px-3">
                            <span className="font-mono font-semibold text-[#0F172A]">{ev.role}</span> · {ev.userEmail}
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-500">{ev.ip}</td>
                          <td className="py-2 px-3 font-mono font-semibold">
                            <span
                              className={
                                ev.status === 'SUCCESS'
                                  ? 'text-emerald-700'
                                  : ev.status === 'BLOCKED'
                                  ? 'text-amber-700'
                                  : 'text-red-700'
                              }
                            >
                              {ev.status}
                            </span>
                            {ev.reason ? <span className="block font-sans font-normal text-slate-500">{ev.reason}</span> : null}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="space-y-4">
                <form
                  onSubmit={handleResetAdminPassword}
                  className="p-4 rounded-lg bg-slate-50 border border-[#E2E8F0] space-y-2.5"
                >
                  <label className="block text-xs font-semibold text-[#0F172A] flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-[#0032A0]" />
                    Reset Client Admin Gate Passcode
                  </label>
                  <p className="text-[11px] text-slate-500">
                    Hashes a fresh PBKDF2-SHA256 passcode into this tenant&apos;s isolated security gate.
                  </p>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <input
                      type="text"
                      value={newClientPasscode}
                      onChange={(e) => setNewClientPasscode(e.target.value)}
                      placeholder="New admin passcode (min 6 chars)"
                      className="flex-1 px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg bg-white"
                    />
                    <button
                      type="submit"
                      disabled={passcodeSaving}
                      className="px-4 py-2 text-xs font-semibold bg-[#0F172A] text-white rounded-lg hover:bg-slate-800 disabled:opacity-60 shrink-0"
                    >
                      {passcodeSaving ? 'Resetting...' : 'Reset Admin Passcode'}
                    </button>
                  </div>
                </form>

                {selectedOrg.id !== 'SALAR-ORG-00001' && (
                  <form
                    onSubmit={handleResetStudentPassword}
                    className="p-4 rounded-lg bg-slate-50 border border-[#E2E8F0] space-y-2.5"
                  >
                    <label className="block text-xs font-semibold text-[#0F172A] flex items-center gap-1.5">
                      <UserCheck className="w-3.5 h-3.5 text-[#0032A0]" />
                      Reset Student Portal Account Password
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {inspectSummary && inspectSummary.students.length > 0 ? (
                        <select
                          value={studentIdentifier}
                          onChange={(e) => setStudentIdentifier(e.target.value)}
                          className="px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white"
                        >
                          <option value="">Select tenant student...</option>
                          {inspectSummary.students.map((st) => (
                            <option key={st.id} value={st.uid || st.email}>
                              {st.name} ({st.email})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={studentIdentifier}
                          onChange={(e) => setStudentIdentifier(e.target.value)}
                          placeholder="Student Email or UID"
                          className="px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg bg-white"
                        />
                      )}
                      <input
                        type="text"
                        value={newStudentPassword}
                        onChange={(e) => setNewStudentPassword(e.target.value)}
                        placeholder="New student password (min 6 chars)"
                        className="px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg bg-white"
                      />
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={passcodeSaving}
                        className="px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a] disabled:opacity-60"
                      >
                        {passcodeSaving ? 'Updating...' : 'Reset Student Password'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#E2E8F0]">
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={`/api/owner/organizations/${encodeURIComponent(selectedOrg.id)}/export`}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50 text-slate-700"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Tenant JSON
                </a>
                <button
                  type="button"
                  onClick={() => {
                    const o = selectedOrg;
                    setSelectedOrg(null);
                    handleOpenEditOrg(o);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50 text-slate-700"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  Edit Client
                </button>
                {!isProtectedOrg(selectedOrg) && (
                  <button
                    type="button"
                    onClick={() => {
                      const o = selectedOrg;
                      setSelectedOrg(null);
                      handleOpenDelete(o);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-red-200 text-red-600 rounded-lg hover:bg-red-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete Client
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const o = selectedOrg;
                    setSelectedOrg(null);
                    setShareAutoInvite(false);
                    setShareOrg(o);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50 text-[#0032A0]"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  Share Portal
                </button>
                <a
                  href={getPortalPath(selectedOrg)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open Portal
                </a>
                <button
                  type="button"
                  onClick={() => setSelectedOrg(null)}
                  className="px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Client Organization Confirmation Modal */}
      {deleteOrg && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-md p-5 sm:p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-full bg-red-50 border border-red-200 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5 text-red-600" />
                </div>
                <div>
                  <p className="text-xs font-mono font-semibold text-red-600 uppercase">Delete Client Organization</p>
                  <h3 className="font-display font-bold text-base text-[#0F172A] mt-0.5">
                    {deleteOrg.instituteName}
                  </h3>
                  <p className="text-xs font-mono text-slate-500">
                    {deleteOrg.id} · DB: {deleteOrg.databaseId || deleteOrg.tenantId}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDeleteOrg(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 rounded-lg bg-red-50/70 border border-red-200 text-xs text-red-800 space-y-1">
              <p className="font-semibold">This permanently deletes:</p>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>Client portal routing ({getPortalPath(deleteOrg)}) and domain bindings</li>
                <li>Independent tenant database ({deleteOrg.databaseId || deleteOrg.tenantId}) and all tenant records</li>
                <li>Assigned license, subscriptions, and active client sessions</li>
              </ul>
              {deleteOrg.portalAllocationId && (
                <p className="pt-1 text-emerald-800 font-semibold">
                  Allocation slot ({deleteOrg.portalAllocationId}) will be released back to AVAILABLE for reuse.
                </p>
              )}
            </div>

            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={deleteCreateBackup}
                onChange={(e) => setDeleteCreateBackup(e.target.checked)}
                className="mt-0.5 rounded border-slate-300"
              />
              <span>Create an encrypted AES-256-GCM backup archive before deleting this client.</span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
              <button
                type="button"
                disabled={saving}
                onClick={() => setDeleteOrg(null)}
                className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleConfirmDelete}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg disabled:opacity-60"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {saving ? 'Deleting Client...' : 'Delete Client Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Assign Trial / Validity Dates Modal */}
      {validityOrg && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-lg max-h-[92dvh] overflow-y-auto p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <p className="text-xs font-mono text-[#0032A0]">{validityOrg.id}</p>
                <h3 className="font-display font-bold text-base text-[#0F172A]">
                  Assign Trial &amp; Validity Dates — {validityOrg.instituteName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setValidityOrg(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {(() => {
              const currentLic = data.licenses.find((l) => l.id === validityOrg.licenseId);
              return (
                <div className="p-3 bg-slate-50 border border-[#E2E8F0] rounded-lg text-xs font-mono flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate-600">
                    Current: <strong className="text-[#0F172A]">{validityOrg.billingCycle}</strong> ·{' '}
                    {currentLic?.status || validityOrg.status}
                  </span>
                  <span className="text-[#0032A0] font-semibold">
                    Expires: {currentLic ? currentLic.expirationDate.slice(0, 10) : '—'}
                  </span>
                </div>
              );
            })()}

            <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setValidityMode('TRIAL');
                  setValidityCycle('TRIAL');
                  setValidityEnd(addDaysStr(validityStart || todayStr(), 14));
                }}
                className={`px-2.5 py-2 text-xs font-semibold rounded-md transition-colors ${
                  validityMode === 'TRIAL' ? 'bg-white text-[#0032A0] shadow-xs' : 'text-slate-600 hover:text-[#0F172A]'
                }`}
              >
                Assign Trial
              </button>
              <button
                type="button"
                onClick={() => {
                  setValidityMode('CUSTOM_DATE');
                  setValidityCycle(validityOrg.billingCycle === 'TRIAL' ? 'CUSTOM' : validityOrg.billingCycle);
                }}
                className={`px-2.5 py-2 text-xs font-semibold rounded-md transition-colors ${
                  validityMode === 'CUSTOM_DATE'
                    ? 'bg-white text-[#0032A0] shadow-xs'
                    : 'text-slate-600 hover:text-[#0F172A]'
                }`}
              >
                Custom Dates
              </button>
              <button
                type="button"
                onClick={() => setValidityMode('QUICK_RENEW')}
                className={`px-2.5 py-2 text-xs font-semibold rounded-md transition-colors ${
                  validityMode === 'QUICK_RENEW'
                    ? 'bg-white text-[#0032A0] shadow-xs'
                    : 'text-slate-600 hover:text-[#0F172A]'
                }`}
              >
                Quick Renew
              </button>
            </div>

            <form onSubmit={handleSaveValidity} className="space-y-4">
              {validityMode === 'QUICK_RENEW' ? (
                <div className="p-4 bg-blue-50/70 border border-blue-200 rounded-lg text-xs text-slate-700 space-y-1.5">
                  <p className="font-semibold text-[#0032A0]">
                    Extend {validityOrg.instituteName} by 1 full {validityOrg.billingCycle} cycle
                  </p>
                  <p>
                    Restores ACTIVE portal access automatically and re-signs the organization license key.
                  </p>
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Quick Duration Presets
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {[3, 7, 14, 30, 60, 90, 365].map((days) => (
                        <button
                          key={days}
                          type="button"
                          onClick={() => {
                            const base = validityStart || todayStr();
                            setValidityEnd(addDaysStr(base, days));
                          }}
                          className={`px-2.5 py-1.5 text-xs font-mono rounded-lg border transition-colors ${
                            countDaysBetween(validityStart, validityEnd) === days
                              ? 'bg-[#0032A0] text-white border-[#0032A0]'
                              : 'bg-white text-slate-700 border-[#E2E8F0] hover:border-[#0032A0]'
                          }`}
                        >
                          {days === 365 ? '1 Year' : `${days} Days`}
                        </button>
                      ))}
                    </div>
                  </div>

                  {validityMode === 'CUSTOM_DATE' && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        License Type Label
                      </label>
                      <select
                        value={validityCycle}
                        onChange={(e) => setValidityCycle(e.target.value as BillingCycle)}
                        className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
                      >
                        <option value="TRIAL">TRIAL (Date-Based Trial)</option>
                        <option value="CUSTOM">CUSTOM (Exact Expiry Date)</option>
                        <option value="MONTHLY">MONTHLY</option>
                        <option value="QUARTERLY">QUARTERLY</option>
                        <option value="YEARLY">YEARLY</option>
                      </select>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Start Date
                      </label>
                      <input
                        type="date"
                        required
                        value={validityStart}
                        onChange={(e) => {
                          const nextStart = e.target.value;
                          const prevDays = Math.max(1, countDaysBetween(validityStart, validityEnd));
                          setValidityStart(nextStart);
                          if (nextStart) setValidityEnd(addDaysStr(nextStart, prevDays));
                        }}
                        className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        {validityMode === 'TRIAL' ? 'Trial End Date *' : 'Expiry Date *'}
                      </label>
                      <input
                        type="date"
                        required
                        min={addDaysStr(validityStart, 1)}
                        value={validityEnd}
                        onChange={(e) => setValidityEnd(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
                      />
                    </div>
                  </div>

                  <div className="px-3 py-2 bg-slate-50 border border-[#E2E8F0] rounded-lg text-xs font-mono flex items-center justify-between">
                    <span className="text-slate-600">Assigned Period:</span>
                    <span className="font-bold text-[#0032A0]">
                      {countDaysBetween(validityStart, validityEnd)} days ({validityStart} to {validityEnd})
                    </span>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Note (Optional)
                    </label>
                    <input
                      type="text"
                      value={validityNotes}
                      onChange={(e) => setValidityNotes(e.target.value)}
                      placeholder="e.g. 14-day pilot demo approved by SALAR Owner"
                      className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                    />
                  </div>
                </>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setValidityOrg(null)}
                  className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-60"
                >
                  <CalendarPlus className="w-3.5 h-3.5" />
                  {saving
                    ? 'Saving...'
                    : validityMode === 'QUICK_RENEW'
                    ? 'Renew 1 Cycle'
                    : validityMode === 'TRIAL'
                    ? 'Save Trial Dates'
                    : 'Save Validity Dates'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Inspect Edit Payment Modal */}
      {inspectEditPay && (
        <div className="fixed inset-0 z-[60] bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleInspectEditPaymentSubmit}
            className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-md max-h-[92dvh] overflow-y-auto p-5 space-y-3"
          >
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
              <h3 className="font-display font-bold text-base text-[#0F172A]">Edit Payment Entry</h3>
              <button type="button" onClick={() => setInspectEditPay(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Status</label>
                <select
                  value={inspectEditStatus}
                  onChange={(e) => setInspectEditStatus(e.target.value as SaasPaymentRecord['status'])}
                  className="w-full px-2.5 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white"
                >
                  <option value="VERIFIED">VERIFIED</option>
                  <option value="PENDING">PENDING</option>
                  <option value="FAILED">FAILED</option>
                  <option value="REJECTED">REJECTED</option>
                  <option value="REFUNDED">REFUNDED</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Mode</label>
                <select
                  value={inspectEditMode}
                  onChange={(e) => setInspectEditMode(e.target.value as ManualPaymentMode)}
                  className="w-full px-2.5 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white"
                >
                  <option value="UPI">UPI</option>
                  <option value="NEFT_IMPS_RTGS">NEFT / IMPS / RTGS</option>
                  <option value="BANK_TRANSFER">Bank Transfer</option>
                  <option value="CHEQUE">Cheque</option>
                  <option value="CASH">Cash</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Amount (INR)</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={inspectEditAmount}
                  onChange={(e) => setInspectEditAmount(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Date</label>
                <input
                  type="date"
                  required
                  value={inspectEditDate}
                  onChange={(e) => setInspectEditDate(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">UTR / Reference *</label>
              <input
                type="text"
                minLength={4}
                required
                value={inspectEditUtr}
                onChange={(e) => setInspectEditUtr(e.target.value)}
                className="w-full px-2.5 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Payer Name</label>
              <input
                type="text"
                value={inspectEditPayer}
                onChange={(e) => setInspectEditPayer(e.target.value)}
                className="w-full px-2.5 py-2 text-xs border border-[#E2E8F0] rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Notes</label>
              <input
                type="text"
                value={inspectEditNotes}
                onChange={(e) => setInspectEditNotes(e.target.value)}
                className="w-full px-2.5 py-2 text-xs border border-[#E2E8F0] rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => setInspectEditPay(null)}
                className="px-3.5 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-3.5 py-1.5 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
              >
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Inspect Delete Payment Confirmation Modal */}
      {inspectDeletePay && (
        <div className="fixed inset-0 z-[60] bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleInspectDeletePaymentSubmit}
            className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-md p-5 space-y-3"
          >
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
              <h3 className="font-display font-bold text-base text-[#0F172A]">Delete Payment Entry</h3>
              <button type="button" onClick={() => setInspectDeletePay(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-red-900 bg-red-50 border border-red-200 rounded-lg p-3">
              Permanently delete <strong>{inspectDeletePay.utrOrReference || inspectDeletePay.gatewayPaymentId}</strong> ({formatCurrencyINR(inspectDeletePay.amount)})? Clients will immediately stop seeing this payment and the invoice due balance will recalculate.
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Reason</label>
              <input
                type="text"
                value={inspectDeleteReason}
                onChange={(e) => setInspectDeleteReason(e.target.value)}
                className="w-full px-2.5 py-2 text-xs border border-[#E2E8F0] rounded-lg"
              />
            </div>
            {inspectDeletePay.status === 'VERIFIED' && (
              <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={inspectDeleteRecalc}
                  onChange={(e) => setInspectDeleteRecalc(e.target.checked)}
                  className="mt-0.5"
                />
                <span>Also mark subscription PAST_DUE if linked invoice becomes unpaid</span>
              </label>
            )}
            <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => setInspectDeletePay(null)}
                className="px-3.5 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-3.5 py-1.5 text-xs font-semibold bg-red-600 text-white rounded-lg"
              >
                {saving ? 'Deleting...' : 'Delete Payment'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Inspect Edit Invoice Modal */}
      {inspectEditInv && (
        <div className="fixed inset-0 z-[60] bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleInspectEditInvoiceSubmit}
            className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-md max-h-[92dvh] overflow-y-auto p-5 space-y-3"
          >
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
              <div>
                <p className="text-[11px] font-mono text-[#0032A0]">{inspectEditInv.invoiceNumber}</p>
                <h3 className="font-display font-bold text-base text-[#0F172A]">Edit Invoice</h3>
              </div>
              <button type="button" onClick={() => setInspectEditInv(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Subtotal (INR)</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={inspectEditInvSubtotal}
                  onChange={(e) => setInspectEditInvSubtotal(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">GST (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  required
                  value={inspectEditInvGstPercent}
                  onChange={(e) => setInspectEditInvGstPercent(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Due Date</label>
                <input
                  type="date"
                  required
                  value={inspectEditInvDueDate}
                  onChange={(e) => setInspectEditInvDueDate(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Status</label>
                <select
                  value={inspectEditInvStatus}
                  onChange={(e) => setInspectEditInvStatus(e.target.value as SubscriptionInvoice['status'])}
                  className="w-full px-2.5 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white"
                >
                  <option value="PENDING">PENDING</option>
                  <option value="OVERDUE">OVERDUE</option>
                  <option value="VOID">VOID</option>
                  {(inspectEditInv.status === 'PAID' || inspectEditInv.status === 'PARTIAL' || inspectEditInv.status === 'REFUNDED') && (
                    <option value={inspectEditInv.status}>{inspectEditInv.status}</option>
                  )}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
              <input
                type="text"
                required
                value={inspectEditInvDesc}
                onChange={(e) => setInspectEditInvDesc(e.target.value)}
                className="w-full px-2.5 py-2 text-xs border border-[#E2E8F0] rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => setInspectEditInv(null)}
                className="px-3.5 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-3.5 py-1.5 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
              >
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Inspect Delete Invoice Confirmation Modal */}
      {inspectDeleteInv && (() => {
        const linkedCount = (inspectSummary?.payments || []).filter((p) => p.invoiceId === inspectDeleteInv.id).length;
        return (
          <div className="fixed inset-0 z-[60] bg-slate-900/50 flex items-center justify-center p-4">
            <form
              onSubmit={handleInspectDeleteInvoiceSubmit}
              className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-md p-5 space-y-3"
            >
              <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
                <h3 className="font-display font-bold text-base text-[#0F172A]">Delete Invoice</h3>
                <button type="button" onClick={() => setInspectDeleteInv(null)} className="text-slate-400 hover:text-slate-700">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <p className="text-xs text-red-900 bg-red-50 border border-red-200 rounded-lg p-3">
                Permanently delete invoice <strong>{inspectDeleteInv.invoiceNumber}</strong> ({formatCurrencyINR(inspectDeleteInv.totalAmount)})? Clients will immediately stop seeing it on their portal and payment page.
              </p>
              {linkedCount > 0 && (
                <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={inspectDeleteInvLinkedPayments}
                    onChange={(e) => setInspectDeleteInvLinkedPayments(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>Also remove {linkedCount} linked payment record(s)</span>
                </label>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Reason</label>
                <input
                  type="text"
                  value={inspectDeleteInvReason}
                  onChange={(e) => setInspectDeleteInvReason(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs border border-[#E2E8F0] rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setInspectDeleteInv(null)}
                  className="px-3.5 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-3.5 py-1.5 text-xs font-semibold bg-red-600 text-white rounded-lg"
                >
                  {saving ? 'Deleting...' : 'Delete Invoice'}
                </button>
              </div>
            </form>
          </div>
        );
      })()}
    </div>
  );
};
