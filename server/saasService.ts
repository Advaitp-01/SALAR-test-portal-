import crypto from 'node:crypto';
import { flushCloudWrites } from './cloudPersistence.ts';
import {
  ALL_ORG_CONFIG_TYPES,
  buildOrganizationConfigRecords,
  buildPortalPublicState,
  publishOrganizationSyncToFirestore,
} from './firestoreSync.ts';
import {
  addPeriodToIso,
  appendAuditLog,
  appendLicenseEvent,
  computePlanPrice,
  generateLicenseKey,
  readSalarDb,
  runSalarTransaction,
  signLicensePayload,
} from './salarStore.ts';
import type {
  AccessEvaluation,
  BillingCycle,
  ClientAccessPolicy,
  ClientLoginEvent,
  LicensePlan,
  LicenseRecord,
  LicenseStatus,
  ManualPaymentMode,
  Organization,
  OrganizationConfigurationRecord,
  OrganizationConfigurationType,
  PaymentReceiptData,
  PlanCode,
  SaasPaymentRecord,
  SalarDatabaseSchema,
  SubscriptionHistoryEntry,
  SubscriptionInvoice,
  SubscriptionRecord,
  SupportTicket,
  TrialHistoryEntry,
  VerificationSource,
} from './salarTypes.ts';

export type { AccessEvaluation } from './salarTypes.ts';

export class DomainHttpError extends Error {
  status: number;
  extra?: Record<string, unknown>;
  constructor(status: number, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const PLAN_TIER_RANK: Record<PlanCode, number> = {
  STARTER: 1,
  PRO: 2,
  ENTERPRISE: 3,
};

export function evaluateOrganizationAccess(
  db: SalarDatabaseSchema,
  org: Organization,
  nowMs = Date.now()
): AccessEvaluation {
  const license = db.licenses.find((l) => l.id === org.licenseId);
  const sub = db.subscriptions.find((s) => s.organizationId === org.id);
  const accessPolicy: ClientAccessPolicy = org.clientAccessPolicy || 'BLOCK_ALL';
  const graceDays = typeof org.graceDays === 'number' && org.graceDays >= 0 ? org.graceDays : 7;

  const expIso = license?.expirationDate || sub?.currentPeriodEnd || '';
  const expMs = expIso ? new Date(expIso).getTime() : 0;
  const isTrial = (license?.billingCycle || sub?.billingCycle || org.billingCycle) === 'TRIAL';
  const isExpiredByDate = Boolean(expMs && expMs <= nowMs);

  let effectiveLicenseStatus: LicenseStatus = license?.status || 'ACTIVE';
  if (effectiveLicenseStatus === 'ACTIVE' && isExpiredByDate) {
    effectiveLicenseStatus = 'EXPIRED';
  }

  const trialDaysRemaining = expMs ? Math.max(0, Math.ceil((expMs - nowMs) / 86400000)) : 0;

  // Hard blocks that always override expiry grace/read-only policies
  if (org.status === 'ARCHIVED') {
    return {
      effectiveLicenseStatus: effectiveLicenseStatus === 'REVOKED' ? 'REVOKED' : 'RELEASED',
      accessPolicy,
      accessMode: 'BLOCKED',
      blocked: true,
      readOnly: false,
      inGracePeriod: false,
      graceDaysRemaining: 0,
      trialDaysRemaining,
      isTrial,
      isExpiredByDate,
      blockReason: `Portal account for ${org.instituteName} (${org.id}) has been archived by Platform Owner.`,
    };
  }

  if (org.status === 'SUSPENDED' || sub?.status === 'SUSPENDED') {
    return {
      effectiveLicenseStatus: 'SUSPENDED',
      accessPolicy,
      accessMode: 'BLOCKED',
      blocked: true,
      readOnly: false,
      inGracePeriod: false,
      graceDaysRemaining: 0,
      trialDaysRemaining,
      isTrial,
      isExpiredByDate,
      blockReason:
        org.suspendReason ||
        `Portal access for ${org.instituteName} (${org.id}) is suspended by Platform Owner.`,
    };
  }

  if (sub?.status === 'CANCELLED') {
    return {
      effectiveLicenseStatus: 'SUSPENDED',
      accessPolicy,
      accessMode: 'BLOCKED',
      blocked: true,
      readOnly: false,
      inGracePeriod: false,
      graceDaysRemaining: 0,
      trialDaysRemaining,
      isTrial,
      isExpiredByDate,
      blockReason:
        sub.cancelReason ||
        `Subscription for ${org.instituteName} (${org.id}) has been cancelled.`,
    };
  }

  if (license && ['SUSPENDED', 'REVOKED', 'RELEASED'].includes(effectiveLicenseStatus)) {
    return {
      effectiveLicenseStatus,
      accessPolicy,
      accessMode: 'BLOCKED',
      blocked: true,
      readOnly: false,
      inGracePeriod: false,
      graceDaysRemaining: 0,
      trialDaysRemaining,
      isTrial,
      isExpiredByDate,
      blockReason: `License for ${org.instituteName} (${org.id}) is currently ${effectiveLicenseStatus}.`,
    };
  }

  // Expired / Past due handling respects configurable accessPolicy
  const expiredState =
    effectiveLicenseStatus === 'EXPIRED' ||
    effectiveLicenseStatus === 'GRACE_PERIOD' ||
    sub?.status === 'EXPIRED' ||
    sub?.status === 'PAST_DUE' ||
    sub?.status === 'GRACE_PERIOD' ||
    isExpiredByDate;

  if (expiredState) {
    if (accessPolicy === 'READ_ONLY') {
      return {
        effectiveLicenseStatus: 'EXPIRED',
        accessPolicy,
        accessMode: 'READ_ONLY',
        blocked: false,
        readOnly: true,
        inGracePeriod: false,
        graceDaysRemaining: 0,
        trialDaysRemaining: 0,
        isTrial,
        isExpiredByDate: true,
        blockReason: `${isTrial ? 'Trial' : 'Subscription'} expired for ${org.instituteName}. Portal is in Read-Only mode until renewed.`,
      };
    }
    if (accessPolicy === 'GRACE_PERIOD' && expMs > 0) {
      const graceEndMs = expMs + graceDays * 86400000;
      if (nowMs < graceEndMs) {
        const graceDaysRemaining = Math.max(1, Math.ceil((graceEndMs - nowMs) / 86400000));
        return {
          effectiveLicenseStatus: 'GRACE_PERIOD',
          accessPolicy,
          accessMode: 'GRACE_PERIOD',
          blocked: false,
          readOnly: false,
          inGracePeriod: true,
          graceDaysRemaining,
          trialDaysRemaining: 0,
          isTrial,
          isExpiredByDate: true,
          blockReason: `${isTrial ? 'Trial' : 'Subscription'} ended — Grace Period active (${graceDaysRemaining} day(s) left).`,
        };
      }
    }
    return {
      effectiveLicenseStatus: 'EXPIRED',
      accessPolicy,
      accessMode: 'BLOCKED',
      blocked: true,
      readOnly: false,
      inGracePeriod: false,
      graceDaysRemaining: 0,
      trialDaysRemaining: 0,
      isTrial,
      isExpiredByDate: true,
      blockReason: `${isTrial ? 'Trial' : 'Subscription'} for ${org.instituteName} (${org.id}) has expired.`,
    };
  }

  return {
    effectiveLicenseStatus: 'ACTIVE',
    accessPolicy,
    accessMode: 'FULL',
    blocked: false,
    readOnly: false,
    inGracePeriod: false,
    graceDaysRemaining: 0,
    trialDaysRemaining,
    isTrial,
    isExpiredByDate: false,
    blockReason: null,
  };
}

export function getNextReceiptNumber(db: SalarDatabaseSchema): string {
  db.counters.receiptSeq = (db.counters.receiptSeq || 0) + 1;
  return `SALAR-RCPT-${new Date().getFullYear()}-${String(db.counters.receiptSeq).padStart(4, '0')}`;
}

export function getNextInvoiceNumber(db: SalarDatabaseSchema): string {
  db.counters.invoiceSeq = (db.counters.invoiceSeq || 0) + 1;
  return `SALAR-INV-${new Date().getFullYear()}-${String(db.counters.invoiceSeq).padStart(4, '0')}`;
}

export function appendSubscriptionHistory(
  db: SalarDatabaseSchema,
  entry: Omit<SubscriptionHistoryEntry, 'id' | 'timestamp'>
): void {
  db.subscriptionHistory.unshift({
    id: `subh-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    timestamp: new Date().toISOString(),
    ...entry,
  });
  if (db.subscriptionHistory.length > 500) db.subscriptionHistory.length = 500;
}

export function appendTrialHistory(
  db: SalarDatabaseSchema,
  entry: Omit<TrialHistoryEntry, 'id' | 'timestamp'>
): void {
  db.trialHistory.unshift({
    id: `trh-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    timestamp: new Date().toISOString(),
    ...entry,
  });
  if (db.trialHistory.length > 500) db.trialHistory.length = 500;
}

export function pushOwnerNotification(
  db: SalarDatabaseSchema,
  item: {
    title: string;
    message: string;
    severity?: 'INFO' | 'WARNING' | 'CRITICAL';
    category?: 'BILLING' | 'SECURITY' | 'INFRASTRUCTURE' | 'LICENSE' | 'REASSIGNMENT' | 'SUPPORT' | 'TRIAL';
  }
): void {
  db.notifications.unshift({
    id: `notif-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    title: item.title,
    message: item.message,
    severity: item.severity || 'INFO',
    category: item.category || 'BILLING',
    read: false,
    createdAt: new Date().toISOString(),
  });
  if (db.notifications.length > 200) db.notifications.length = 200;
}

export function parseDateInput(raw: unknown, endOfDay = false): Date | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  const dt = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? new Date(`${trimmed}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`)
    : new Date(trimmed);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function recalculateInvoice(db: SalarDatabaseSchema, invoiceId: string): SubscriptionInvoice | undefined {
  const inv = db.subscriptionInvoices.find((i) => i.id === invoiceId);
  if (!inv) return undefined;

  const relatedPayments = db.payments.filter((p) => p.invoiceId === inv.id);
  const verifiedTotal =
    Math.round(
      relatedPayments
        .filter((p) => p.status === 'VERIFIED')
        .reduce((sum, p) => sum + (Number(p.amount) || 0), 0) * 100
    ) / 100;

  const refundedTotal =
    Math.round(
      relatedPayments
        .filter((p) => p.status === 'REFUNDED')
        .reduce((sum, p) => sum + (Number(p.amount) || 0), 0) * 100
    ) / 100;

  inv.paidAmount = verifiedTotal;
  inv.balanceDue = Math.max(0, Math.round((inv.totalAmount - verifiedTotal) * 100) / 100);

  if (inv.status === 'VOID') {
    return inv;
  }

  if (verifiedTotal >= inv.totalAmount && inv.totalAmount > 0) {
    inv.status = 'PAID';
    if (!inv.paidAt) {
      const latestVerified = relatedPayments
        .filter((p) => p.status === 'VERIFIED')
        .sort((a, b) => String(b.verifiedAt || b.createdAt).localeCompare(String(a.verifiedAt || a.createdAt)))[0];
      inv.paidAt = latestVerified?.verifiedAt || new Date().toISOString();
    }
  } else if (verifiedTotal > 0) {
    inv.status = 'PARTIAL';
    inv.paidAt = undefined;
  } else if (refundedTotal > 0 && verifiedTotal === 0) {
    inv.status = 'REFUNDED';
    inv.paidAt = undefined;
  } else {
    const dueMs = inv.dueDate ? new Date(`${inv.dueDate.slice(0, 10)}T23:59:59.999Z`).getTime() : 0;
    inv.status = dueMs && dueMs < Date.now() ? 'OVERDUE' : 'PENDING';
    inv.paidAt = undefined;
  }
  return inv;
}

/**
 * Ensures Organization, SubscriptionRecord, LicenseRecord (with signed HMAC), and TenantRecord match.
 */
export function syncSubAndLicenseForPeriod(
  db: SalarDatabaseSchema,
  params: {
    org: Organization;
    plan?: LicensePlan;
    billingCycle?: BillingCycle;
    startIso: string;
    endIso: string;
    status: 'ACTIVE' | 'EXPIRED' | 'SUSPENDED' | 'CANCELLED';
    actor: string;
    reason: string;
    notes?: string;
    autoRenew?: boolean;
  }
): { sub: SubscriptionRecord; lic: LicenseRecord } {
  const now = new Date().toISOString();
  const org = params.org;
  const plan =
    params.plan ||
    db.licensePlans.find((p) => p.id === org.planId || p.code === org.planCode) ||
    db.licensePlans[1] ||
    db.licensePlans[0];
  const cycle = params.billingCycle || org.billingCycle;

  const baseAmount = cycle === 'TRIAL' ? 0 : computePlanPrice(plan, cycle, org.customPrice);
  const gstPercent = db.systemSettings.defaultGstPercent || 18;
  const gstAmount = Math.round((baseAmount * gstPercent) / 100);
  const totalAmount = baseAmount + gstAmount;

  org.planId = plan.id;
  org.planCode = plan.code;
  org.billingCycle = cycle;
  org.studentCapacity = org.studentCapacity || plan.studentLimit;
  org.examCapacity = org.examCapacity || plan.examLimit;
  org.storageLimitMb = org.storageLimitMb || plan.storageLimitMb;
  if (org.status !== 'ARCHIVED') {
    org.status = params.status === 'ACTIVE' || params.status === 'EXPIRED' ? 'ACTIVE' : 'SUSPENDED';
  }
  org.updatedAt = now;

  const tenant = db.tenants.find((t) => t.id === org.tenantId);
  if (tenant && tenant.status !== 'ARCHIVED') {
    tenant.status = params.status === 'ACTIVE' || params.status === 'EXPIRED' ? 'ACTIVE' : 'SUSPENDED';
    tenant.updatedAt = now;
  }

  let lic = db.licenses.find((l) => l.id === org.licenseId || l.organizationId === org.id);
  if (!lic) {
    const key = generateLicenseKey(org.shortCode, plan.code);
    lic = {
      id: `lic-${crypto.randomBytes(5).toString('hex')}`,
      licenseKey: key,
      signature: signLicensePayload(key, org.id, plan.code, params.endIso),
      organizationId: org.id,
      tenantId: org.tenantId,
      planId: plan.id,
      planCode: plan.code,
      portalAllocationId: org.portalAllocationId,
      issueDate: now,
      activationDate: params.startIso,
      expirationDate: params.endIso,
      renewalDate: params.endIso,
      billingCycle: cycle,
      studentLimit: org.studentCapacity,
      examLimit: org.examCapacity,
      storageLimitMb: org.storageLimitMb,
      priceAmount: baseAmount,
      featurePermissions: plan.features,
      status: params.status === 'ACTIVE' ? 'ACTIVE' : params.status === 'EXPIRED' ? 'EXPIRED' : 'SUSPENDED',
      notes: params.notes,
      createdAt: now,
      updatedAt: now,
    };
    db.licenses.unshift(lic);
    org.licenseId = lic.id;
  } else {
    const prevLicStatus = lic.status;
    if (lic.status === 'REVOKED') {
      throw new DomainHttpError(409, 'License is REVOKED and cannot be reactivated. Issue a fresh license first.');
    }
    lic.planId = plan.id;
    lic.planCode = plan.code;
    lic.billingCycle = cycle;
    lic.activationDate = params.startIso;
    lic.expirationDate = params.endIso;
    lic.renewalDate = params.endIso;
    lic.studentLimit = org.studentCapacity;
    lic.examLimit = org.examCapacity;
    lic.storageLimitMb = org.storageLimitMb;
    lic.priceAmount = baseAmount;
    lic.featurePermissions = plan.features;
    if (params.notes !== undefined) lic.notes = params.notes;
    const nextLicStatus: LicenseStatus =
      params.status === 'ACTIVE' ? 'ACTIVE' : params.status === 'EXPIRED' ? 'EXPIRED' : 'SUSPENDED';
    lic.status = nextLicStatus;
    lic.signature = signLicensePayload(lic.licenseKey, org.id, plan.code, params.endIso);
    lic.updatedAt = now;
    if (prevLicStatus !== nextLicStatus) {
      appendLicenseEvent(db, {
        licenseId: lic.id,
        licenseKey: lic.licenseKey,
        fromStatus: prevLicStatus,
        toStatus: nextLicStatus,
        actor: params.actor,
        reason: params.reason,
      });
    }
  }

  let sub = db.subscriptions.find((s) => s.organizationId === org.id);
  if (!sub) {
    sub = {
      id: `sub-${crypto.randomBytes(4).toString('hex')}`,
      organizationId: org.id,
      organizationName: org.instituteName,
      planId: plan.id,
      planCode: plan.code,
      billingCycle: cycle,
      baseAmount,
      gstPercent,
      gstAmount,
      totalAmount,
      currency: 'INR',
      status: params.status,
      currentPeriodStart: params.startIso,
      currentPeriodEnd: params.endIso,
      autoRenew: params.autoRenew ?? cycle !== 'TRIAL',
      createdAt: now,
      updatedAt: now,
    };
    db.subscriptions.unshift(sub);
  } else {
    sub.organizationName = org.instituteName;
    sub.planId = plan.id;
    sub.planCode = plan.code;
    sub.billingCycle = cycle;
    sub.baseAmount = baseAmount;
    sub.gstPercent = gstPercent;
    sub.gstAmount = gstAmount;
    sub.totalAmount = totalAmount;
    sub.status = params.status;
    sub.currentPeriodStart = params.startIso;
    sub.currentPeriodEnd = params.endIso;
    if (params.autoRenew !== undefined) sub.autoRenew = params.autoRenew;
    if (params.status === 'ACTIVE') {
      sub.cancelledAt = undefined;
      sub.cancelReason = undefined;
      sub.suspendedAt = undefined;
    }
    sub.updatedAt = now;
  }

  return { sub, lic };
}

/**
 * Records a payment (full, partial, with existing invoice OR creating a direct invoice).
 */
export function recordPaymentTx(
  db: SalarDatabaseSchema,
  input: {
    invoiceId?: string;
    organizationId?: string;
    amount?: number;
    paymentMode: ManualPaymentMode;
    utrOrReference: string;
    payerName?: string;
    paidDate?: string;
    receiptUrl?: string;
    notes?: string;
    status?: 'PENDING' | 'VERIFIED' | 'FAILED' | 'REFUNDED' | 'REJECTED';
    approveImmediately?: boolean;
    submittedBy: 'OWNER' | 'CLIENT_PORTAL';
    verificationSource?: VerificationSource;
    actor: string;
    ip: string;
    extendSubscription?: boolean;
    failureReason?: string;
  }
): { payment: SaasPaymentRecord; invoice: SubscriptionInvoice; subscription?: SubscriptionRecord } {
  const now = new Date().toISOString();
  const utrOrReference = String(input.utrOrReference || '').trim();
  if (utrOrReference.length < 4 || utrOrReference.length > 80) {
    throw new DomainHttpError(400, 'Enter a valid Transaction / UTR Reference ID (4–80 characters).');
  }

  let inv: SubscriptionInvoice | undefined;
  let org: Organization | undefined;

  if (input.invoiceId) {
    inv = db.subscriptionInvoices.find((i) => i.id === input.invoiceId);
    if (!inv) throw new DomainHttpError(404, 'Invoice not found.');
    org = db.organizations.find((o) => o.id === inv!.organizationId);
  } else if (input.organizationId) {
    org = db.organizations.find((o) => o.id === input.organizationId);
  }

  if (!org) throw new DomainHttpError(404, 'Client organization not found.');

  // Never allow client-submitted portal payments to self-verify
  const targetStatus: SaasPaymentRecord['status'] =
    input.submittedBy === 'CLIENT_PORTAL'
      ? 'PENDING'
      : input.status || (input.approveImmediately === false ? 'PENDING' : 'VERIFIED');

  // If no invoiceId was passed (direct manual payment by Owner), create an authoritative GST invoice
  if (!inv) {
    if (input.submittedBy === 'CLIENT_PORTAL') {
      throw new DomainHttpError(400, 'An open invoice ID is required for client portal payment submission.');
    }
    const rawAmount = Number(input.amount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      throw new DomainHttpError(400, 'Enter a valid positive payment amount.');
    }
    const gstPercent = db.systemSettings.defaultGstPercent || 18;
    const subtotal = Math.round((rawAmount / (1 + gstPercent / 100)) * 100) / 100;
    const gstAmount = Math.round((rawAmount - subtotal) * 100) / 100;
    const sub = db.subscriptions.find((s) => s.organizationId === org!.id);
    inv = {
      id: `inv-${crypto.randomBytes(4).toString('hex')}`,
      invoiceNumber: getNextInvoiceNumber(db),
      subscriptionId: sub?.id || 'manual',
      organizationId: org.id,
      organizationName: org.instituteName,
      subtotal,
      gstPercent,
      gstAmount,
      totalAmount: Math.round(rawAmount * 100) / 100,
      paidAmount: 0,
      balanceDue: Math.round(rawAmount * 100) / 100,
      dueDate: (input.paidDate || now).slice(0, 10),
      status: 'PENDING',
      description: input.notes?.trim() || `${org.planCode} Manual Payment (${input.paymentMode})`,
      createdAt: now,
    };
    db.subscriptionInvoices.unshift(inv);
  }

  if (inv.status === 'VOID') {
    throw new DomainHttpError(409, `Invoice ${inv.invoiceNumber} is VOID and cannot accept payments.`);
  }

  const remainingBalance =
    typeof inv.balanceDue === 'number'
      ? inv.balanceDue
      : Math.max(0, inv.totalAmount - (inv.paidAmount || 0));

  if (inv.status === 'PAID' || remainingBalance <= 0) {
    throw new DomainHttpError(409, `Invoice ${inv.invoiceNumber} is already paid in full.`);
  }

  let payAmount: number;
  if (input.submittedBy === 'CLIENT_PORTAL') {
    payAmount = remainingBalance;
  } else if (input.amount !== undefined && input.amount !== null) {
    const parsedAmt = Math.round(Number(input.amount) * 100) / 100;
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      throw new DomainHttpError(400, 'Payment amount must be greater than zero.');
    }
    payAmount = parsedAmt;
  } else {
    payAmount = remainingBalance;
  }

  if (!Number.isFinite(payAmount) || payAmount <= 0) {
    throw new DomainHttpError(400, 'Payment amount must be greater than zero.');
  }
  if (payAmount > remainingBalance + 0.01) {
    throw new DomainHttpError(
      400,
      `Payment amount ₹${payAmount} exceeds remaining invoice balance ₹${remainingBalance}.`
    );
  }

  // Prevent duplicate transaction references (across organization or same invoice)
  const normRef = utrOrReference.toLowerCase();
  const duplicate = db.payments.find(
    (p) =>
      p.status !== 'REJECTED' &&
      p.status !== 'FAILED' &&
      ((p.utrOrReference || p.gatewayPaymentId || '').toLowerCase() === normRef ||
        p.idempotencyKey === `manual:${inv!.id}:${normRef}`)
  );
  if (duplicate) {
    throw new DomainHttpError(
      409,
      `Duplicate transaction blocked: Reference "${utrOrReference}" already exists on ${duplicate.gatewayOrderId}.`
    );
  }

  // Ensure manual actions are NEVER tagged as GATEWAY_VERIFIED
  const verificationSource: VerificationSource =
    input.submittedBy === 'CLIENT_PORTAL'
      ? 'CLIENT_SUBMITTED'
      : input.verificationSource === 'GATEWAY_VERIFIED'
      ? 'GATEWAY_VERIFIED'
      : 'MANUAL_OWNER';

  const proportionalGst =
    inv.totalAmount > 0 ? Math.round((inv.gstAmount * (payAmount / inv.totalAmount)) * 100) / 100 : 0;
  const isPartial = payAmount < remainingBalance - 0.01;

  const payment: SaasPaymentRecord = {
    id: `pay-${crypto.randomBytes(4).toString('hex')}`,
    invoiceId: inv.id,
    subscriptionId: inv.subscriptionId,
    organizationId: org.id,
    organizationName: org.instituteName,
    gateway: input.paymentMode === 'BANK_TRANSFER' || input.paymentMode === 'NEFT_IMPS_RTGS' ? 'BANK_TRANSFER' : 'MANUAL',
    paymentMode: input.paymentMode,
    gatewayOrderId: `MAN-${inv.invoiceNumber}`,
    gatewayPaymentId: utrOrReference,
    utrOrReference,
    payerName: (input.payerName || org.contactPerson || org.instituteName).trim(),
    paidDate: (input.paidDate || now).slice(0, 10),
    receiptUrl: input.receiptUrl?.trim() || undefined,
    receiptNumber: targetStatus === 'VERIFIED' ? getNextReceiptNumber(db) : undefined,
    notes: input.notes?.trim() || undefined,
    idempotencyKey: `manual:${inv.id}:${normRef}`,
    amount: payAmount,
    gstAmount: proportionalGst,
    currency: 'INR',
    status: targetStatus,
    signatureVerified: verificationSource === 'GATEWAY_VERIFIED' && targetStatus === 'VERIFIED',
    verificationSource,
    partialPayment: isPartial,
    verifiedOnServerBy: targetStatus === 'VERIFIED' ? input.actor : undefined,
    statusUpdatedAt: now,
    statusUpdatedBy: input.actor,
    failureReason: targetStatus === 'FAILED' ? input.failureReason || 'Payment failed' : undefined,
    rejectionReason: targetStatus === 'REJECTED' ? input.failureReason || 'Payment rejected' : undefined,
    submittedBy: input.submittedBy,
    createdAt: now,
    verifiedAt: targetStatus === 'VERIFIED' ? now : undefined,
  };

  db.payments.unshift(payment);
  const updatedInv = recalculateInvoice(db, inv.id)!;

  let updatedSub: SubscriptionRecord | undefined;
  const shouldExtend =
    targetStatus === 'VERIFIED' &&
    updatedInv.status === 'PAID' &&
    (input.extendSubscription ?? db.systemSettings.manualGateway?.autoExtendOnApproval !== false);

  if (shouldExtend) {
    updatedSub = applyVerifiedPaymentValidity(db, org, payment, input.actor);
  } else if (targetStatus === 'VERIFIED') {
    // Even on partial payment, clear past-due grace warning if currently active
    updatedSub = db.subscriptions.find((s) => s.organizationId === org!.id);
  }

  if (input.submittedBy === 'CLIENT_PORTAL') {
    pushOwnerNotification(db, {
      title: `Payment Submitted: ${org.instituteName}`,
      message: `${org.instituteName} (${org.id}) submitted ${input.paymentMode} ref ${utrOrReference} for ₹${payAmount} (${inv.invoiceNumber}).`,
      severity: 'INFO',
      category: 'BILLING',
    });
  }

  appendAuditLog(db, {
    actor: input.actor,
    actorType: input.submittedBy === 'CLIENT_PORTAL' ? 'SYSTEM' : 'OWNER',
    action: `PAYMENT_RECORDED_${targetStatus}`,
    resourceType: 'Payment',
    resourceId: payment.id,
    ip: input.ip,
    details: `${org.instituteName}: ${input.paymentMode} ₹${payAmount} (${utrOrReference}) [${verificationSource}, inv=${inv.invoiceNumber} ${updatedInv.status}].`,
    status: 'SUCCESS',
  });

  return { payment, invoice: updatedInv, subscription: updatedSub };
}

export function createClientUpgradeInvoiceTx(
  db: SalarDatabaseSchema,
  input: {
    organizationId: string;
    planCode: PlanCode;
    billingCycle: BillingCycle;
    actor?: string;
    ip?: string;
  }
): { invoice: SubscriptionInvoice; plan: LicensePlan; reused: boolean } {
  const org = db.organizations.find((o) => o.id === input.organizationId);
  if (!org) throw new DomainHttpError(404, 'Client organization not found.');
  if (org.status === 'ARCHIVED') {
    throw new DomainHttpError(409, 'Archived organization cannot create upgrade invoices.');
  }

  const planCode = String(input.planCode || '').toUpperCase() as PlanCode;
  const billingCycle = String(input.billingCycle || '').toUpperCase() as BillingCycle;
  if (!['MONTHLY', 'QUARTERLY', 'YEARLY'].includes(billingCycle)) {
    throw new DomainHttpError(400, 'Select a paid billing cycle (MONTHLY, QUARTERLY, or YEARLY).');
  }

  const plan = db.licensePlans.find((p) => p.code === planCode && p.isActive !== false);
  if (!plan) {
    throw new DomainHttpError(404, `Active subscription plan "${planCode}" not found.`);
  }

  const subtotal = computePlanPrice(plan, billingCycle, null);
  if (!Number.isFinite(subtotal) || subtotal <= 0) {
    throw new DomainHttpError(400, 'Selected plan does not have a valid paid tariff configured.');
  }
  const gstPercent = db.systemSettings.defaultGstPercent || 18;
  const gstAmount = Math.round((subtotal * gstPercent) / 100);
  const totalAmount = subtotal + gstAmount;

  const existingOpen = db.subscriptionInvoices.find(
    (inv) =>
      inv.organizationId === org.id &&
      (inv.status === 'PENDING' || inv.status === 'OVERDUE') &&
      (inv.paidAmount || 0) === 0 &&
      inv.planCode === plan.code &&
      inv.billingCycle === billingCycle &&
      inv.totalAmount === totalAmount
  );
  if (existingOpen) {
    return { invoice: existingOpen, plan, reused: true };
  }

  const sub = db.subscriptions.find((s) => s.organizationId === org.id);
  const now = new Date().toISOString();
  const invoice: SubscriptionInvoice = {
    id: `inv-${crypto.randomBytes(4).toString('hex')}`,
    invoiceNumber: getNextInvoiceNumber(db),
    subscriptionId: sub?.id || 'upgrade-checkout',
    organizationId: org.id,
    organizationName: org.instituteName,
    subtotal,
    gstPercent,
    gstAmount,
    totalAmount,
    paidAmount: 0,
    balanceDue: totalAmount,
    dueDate: now.slice(0, 10),
    status: 'PENDING',
    planCode: plan.code,
    billingCycle,
    description: `${plan.name} (${billingCycle}) — Self-Service Upgrade`,
    createdAt: now,
  };
  db.subscriptionInvoices.unshift(invoice);

  pushOwnerNotification(db, {
    title: `Upgrade Checkout Started: ${org.instituteName}`,
    message: `${org.instituteName} (${org.id}) generated GST invoice ${invoice.invoiceNumber} for ${plan.name} (${billingCycle}) — ₹${totalAmount}.`,
    severity: 'INFO',
    category: 'BILLING',
  });

  appendAuditLog(db, {
    actor: input.actor || org.email || org.id,
    actorType: 'SYSTEM',
    action: 'UPGRADE_INVOICE_CREATED',
    resourceType: 'Invoice',
    resourceId: invoice.id,
    ip: input.ip || '127.0.0.1',
    details: `${org.instituteName}: Generated ${invoice.invoiceNumber} for ${plan.code} (${billingCycle}) ₹${totalAmount}.`,
    status: 'SUCCESS',
  });

  return { invoice, plan, reused: false };
}

function applyVerifiedPaymentValidity(
  db: SalarDatabaseSchema,
  org: Organization,
  payment: SaasPaymentRecord,
  actor: string
): SubscriptionRecord {
  const now = new Date().toISOString();
  const sub = db.subscriptions.find((s) => s.organizationId === org.id);
  const lic = db.licenses.find((l) => l.id === org.licenseId || l.organizationId === org.id);
  const inv = payment.invoiceId
    ? db.subscriptionInvoices.find((i) => i.id === payment.invoiceId)
    : undefined;

  const wasTrial = (lic?.billingCycle || sub?.billingCycle || org.billingCycle) === 'TRIAL';
  const prevPlanCode = sub?.planCode || org.planCode;
  const prevEnd = sub?.currentPeriodEnd || lic?.expirationDate;

  const targetPlan = inv?.planCode
    ? db.licensePlans.find((p) => p.code === inv.planCode)
    : undefined;
  if (targetPlan && targetPlan.code !== org.planCode) {
    org.studentCapacity = targetPlan.studentLimit;
    org.examCapacity = targetPlan.examLimit;
    org.storageLimitMb = targetPlan.storageLimitMb;
  }
  if (wasTrial || (inv?.planCode && org.customPrice === 0)) {
    org.customPrice = null;
  }

  const currentEndMs = sub?.currentPeriodEnd ? new Date(sub.currentPeriodEnd).getTime() : 0;
  const baseStartIso = !wasTrial && currentEndMs > Date.now() ? sub!.currentPeriodEnd : now;
  const targetCycle: BillingCycle =
    (inv?.billingCycle && inv.billingCycle !== 'TRIAL' ? inv.billingCycle : null) ||
    (sub?.billingCycle && sub.billingCycle !== 'TRIAL' ? sub.billingCycle : null) ||
    (org.billingCycle !== 'TRIAL' ? org.billingCycle : 'MONTHLY');
  const nextEndIso = addPeriodToIso(baseStartIso, targetCycle);

  const synced = syncSubAndLicenseForPeriod(db, {
    org,
    plan: targetPlan,
    billingCycle: targetCycle,
    startIso: wasTrial ? now : sub?.currentPeriodStart || now,
    endIso: nextEndIso,
    status: 'ACTIVE',
    actor,
    autoRenew: true,
    notes: wasTrial ? `Converted from Trial to ${targetPlan?.code || org.planCode} (${targetCycle})` : lic?.notes,
    reason: `Verified payment ${payment.utrOrReference || payment.gatewayPaymentId} (${payment.verificationSource || 'MANUAL_OWNER'}).`,
  });

  if (wasTrial) {
    appendTrialHistory(db, {
      organizationId: org.id,
      organizationName: org.instituteName,
      action: 'CONVERTED_TO_PAID',
      fromStartDate: lic?.activationDate,
      toStartDate: now,
      fromExpiryDate: prevEnd,
      toExpiryDate: nextEndIso,
      actor,
      notes: `Converted from Trial to ${synced.sub.planCode} (${targetCycle}) via verified payment ${payment.receiptNumber || payment.utrOrReference}.`,
    });
  }

  appendSubscriptionHistory(db, {
    subscriptionId: synced.sub.id,
    organizationId: org.id,
    organizationName: org.instituteName,
    action: wasTrial ? 'CONVERTED_FROM_TRIAL' : 'EXTENDED',
    fromPlanCode: prevPlanCode,
    toPlanCode: synced.sub.planCode,
    fromPeriodEnd: prevEnd,
    toPeriodEnd: nextEndIso,
    amount: payment.amount,
    actor,
    reason: `Payment ${payment.receiptNumber || payment.utrOrReference} verified -> ${wasTrial ? 'upgraded to paid plan' : 'validity extended'} until ${nextEndIso.slice(0, 10)}.`,
  });

  return synced.sub;
}

/**
 * Updates an existing payment status or transaction metadata, recalculating invoice & subscription state.
 */
export function updatePaymentStatusTx(
  db: SalarDatabaseSchema,
  input: {
    paymentId: string;
    status?: SaasPaymentRecord['status'];
    paymentMode?: ManualPaymentMode;
    utrOrReference?: string;
    paidDate?: string;
    payerName?: string;
    receiptUrl?: string;
    amount?: number;
    notes?: string;
    reason?: string;
    recalculateValidity?: boolean;
    actor: string;
    ip: string;
  }
): { payment: SaasPaymentRecord; invoice?: SubscriptionInvoice; subscription?: SubscriptionRecord } {
  const pay = db.payments.find((p) => p.id === input.paymentId);
  if (!pay) throw new DomainHttpError(404, 'Payment record not found.');

  const org = db.organizations.find((o) => o.id === pay.organizationId);
  const now = new Date().toISOString();
  const prevStatus = pay.status;
  const nextStatus = input.status || pay.status;

  if (input.utrOrReference !== undefined) {
    const cleanRef = input.utrOrReference.trim();
    if (cleanRef.length < 4) {
      throw new DomainHttpError(400, 'Transaction / UTR reference must be at least 4 characters.');
    }
    const dup = db.payments.find(
      (other) =>
        other.id !== pay.id &&
        other.status !== 'REJECTED' &&
        other.status !== 'FAILED' &&
        (other.utrOrReference || other.gatewayPaymentId || '').toLowerCase() === cleanRef.toLowerCase()
    );
    if (dup) {
      throw new DomainHttpError(409, `Duplicate transaction reference "${cleanRef}" already exists.`);
    }
    pay.utrOrReference = cleanRef;
    pay.gatewayPaymentId = cleanRef;
    if (pay.invoiceId) {
      pay.idempotencyKey = `manual:${pay.invoiceId}:${cleanRef.toLowerCase()}`;
    }
  }

  if (input.paymentMode) {
    pay.paymentMode = input.paymentMode;
    pay.gateway = input.paymentMode === 'BANK_TRANSFER' || input.paymentMode === 'NEFT_IMPS_RTGS' ? 'BANK_TRANSFER' : 'MANUAL';
  }
  if (input.paidDate) pay.paidDate = input.paidDate.slice(0, 10);
  if (input.payerName !== undefined) pay.payerName = input.payerName.trim();
  if (input.receiptUrl !== undefined) pay.receiptUrl = input.receiptUrl.trim() || undefined;
  if (input.notes !== undefined) pay.notes = input.notes.trim() || undefined;

  if (input.amount !== undefined) {
    const amt = Math.round(Number(input.amount) * 100) / 100;
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new DomainHttpError(400, 'Payment amount must be positive.');
    }
    pay.amount = amt;
    const linkedInv = pay.invoiceId ? db.subscriptionInvoices.find((i) => i.id === pay.invoiceId) : undefined;
    if (linkedInv && linkedInv.totalAmount > 0) {
      pay.gstAmount = Math.round((linkedInv.gstAmount * (amt / linkedInv.totalAmount)) * 100) / 100;
      pay.partialPayment = amt < linkedInv.totalAmount - 0.01;
    }
  }

  pay.status = nextStatus;
  pay.statusUpdatedAt = now;
  pay.statusUpdatedBy = input.actor;
  // Preserve manual vs gateway distinction strictly
  if (!pay.verificationSource) {
    pay.verificationSource = pay.submittedBy === 'CLIENT_PORTAL' ? 'CLIENT_SUBMITTED' : 'MANUAL_OWNER';
  }

  if (nextStatus === 'VERIFIED') {
    if (!pay.receiptNumber) pay.receiptNumber = getNextReceiptNumber(db);
    pay.verifiedOnServerBy = input.actor;
    pay.verifiedAt = now;
    pay.rejectionReason = undefined;
    pay.failureReason = undefined;
    pay.refundedAt = undefined;
    pay.signatureVerified = pay.verificationSource === 'GATEWAY_VERIFIED';
  } else if (nextStatus === 'REFUNDED') {
    pay.refundedAt = now;
    pay.signatureVerified = false;
  } else if (nextStatus === 'FAILED') {
    pay.receiptNumber = undefined;
    pay.failureReason = input.reason?.trim() || pay.failureReason || 'Marked failed by Platform Owner';
    pay.signatureVerified = false;
  } else if (nextStatus === 'REJECTED') {
    pay.receiptNumber = undefined;
    pay.rejectionReason = input.reason?.trim() || pay.rejectionReason || 'Rejected by Platform Owner';
    pay.signatureVerified = false;
  } else if (nextStatus === 'PENDING') {
    pay.receiptNumber = undefined;
    pay.signatureVerified = false;
    pay.verifiedAt = undefined;
    pay.rejectionReason = undefined;
    pay.failureReason = undefined;
  }

  const inv = pay.invoiceId ? recalculateInvoice(db, pay.invoiceId) : undefined;
  let sub = org ? db.subscriptions.find((s) => s.organizationId === org.id) : undefined;

  if (org) {
    if (prevStatus !== 'VERIFIED' && nextStatus === 'VERIFIED' && inv && inv.status === 'PAID') {
      if (input.recalculateValidity ?? db.systemSettings.manualGateway?.autoExtendOnApproval !== false) {
        sub = applyVerifiedPaymentValidity(db, org, pay, input.actor);
      }
    } else if (prevStatus === 'VERIFIED' && (nextStatus === 'REFUNDED' || nextStatus === 'FAILED' || nextStatus === 'REJECTED')) {
      // Revert validity period when a verified payment is refunded/failed unless another paid invoice covers it
      if (input.recalculateValidity !== false && sub && (!inv || inv.status !== 'PAID')) {
        sub.status = 'PAST_DUE';
        sub.updatedAt = now;
        appendSubscriptionHistory(db, {
          subscriptionId: sub.id,
          organizationId: org.id,
          organizationName: org.instituteName,
          action: 'SUSPENDED',
          fromStatus: 'ACTIVE',
          toStatus: 'PAST_DUE',
          amount: pay.amount,
          actor: input.actor,
          reason: `Payment ${pay.receiptNumber || pay.utrOrReference} changed from VERIFIED to ${nextStatus}.`,
        });
      }
    }
  }

  appendAuditLog(db, {
    actor: input.actor,
    actorType: 'OWNER',
    action: `PAYMENT_STATUS_${nextStatus}`,
    resourceType: 'Payment',
    resourceId: pay.id,
    ip: input.ip,
    details: `Payment ${pay.utrOrReference || pay.id} (${pay.organizationName}) changed ${prevStatus} -> ${nextStatus} (₹${pay.amount})${input.reason ? ` (${input.reason})` : ''}.`,
    status: 'SUCCESS',
  });

  return { payment: pay, invoice: inv, subscription: sub };
}

/**
 * Permanently deletes an accidentally created payment record so the client portal
 * and receipt endpoints can no longer view it, recalculates invoice balances, and
 * optionally reverts subscription status if a verified payment kept the invoice paid.
 */
export function deletePaymentTx(
  db: SalarDatabaseSchema,
  input: {
    paymentId: string;
    reason?: string;
    recalculateValidity?: boolean;
    actor: string;
    ip: string;
  }
): {
  deletedPaymentId: string;
  organizationId: string;
  invoice?: SubscriptionInvoice;
  subscription?: SubscriptionRecord;
} {
  const idx = db.payments.findIndex((p) => p.id === input.paymentId);
  if (idx === -1) throw new DomainHttpError(404, 'Payment record not found.');

  const pay = db.payments[idx];
  const now = new Date().toISOString();
  const org = db.organizations.find((o) => o.id === pay.organizationId);

  // Remove payment completely so client billing/receipts/configs never expose deleted entry
  db.payments.splice(idx, 1);

  const inv = pay.invoiceId ? recalculateInvoice(db, pay.invoiceId) : undefined;
  const sub = org ? db.subscriptions.find((s) => s.organizationId === org.id) : undefined;

  if (
    org &&
    sub &&
    pay.status === 'VERIFIED' &&
    input.recalculateValidity === true &&
    (!inv || inv.status !== 'PAID') &&
    sub.status === 'ACTIVE'
  ) {
    sub.status = 'PAST_DUE';
    sub.updatedAt = now;
    appendSubscriptionHistory(db, {
      subscriptionId: sub.id,
      organizationId: org.id,
      organizationName: org.instituteName,
      action: 'SUSPENDED',
      fromStatus: 'ACTIVE',
      toStatus: 'PAST_DUE',
      amount: pay.amount,
      actor: input.actor,
      reason:
        input.reason?.trim() ||
        `Deleted verified payment ${pay.receiptNumber || pay.utrOrReference || pay.id} -> reverted subscription to PAST_DUE.`,
    });
  }

  appendAuditLog(db, {
    actor: input.actor,
    actorType: 'OWNER',
    action: 'PAYMENT_DELETED',
    resourceType: 'Payment',
    resourceId: pay.id,
    ip: input.ip,
    details: `Deleted payment ${pay.utrOrReference || pay.gatewayPaymentId || pay.id} (${pay.organizationName}, ₹${pay.amount}, was ${pay.status})${
      inv ? ` -> Invoice ${inv.invoiceNumber} now ${inv.status} (due ₹${inv.balanceDue ?? inv.totalAmount})` : ''
    }${input.reason ? ` | Reason: ${input.reason.trim()}` : ''}.`,
    status: 'SUCCESS',
  });

  return {
    deletedPaymentId: pay.id,
    organizationId: pay.organizationId,
    invoice: inv,
    subscription: sub,
  };
}

/**
 * Updates an existing subscription invoice's subtotal, GST %, due date, description, or status
 * and recalculates balanceDue & payment reconciliation state.
 */
export function updateInvoiceTx(
  db: SalarDatabaseSchema,
  input: {
    invoiceId: string;
    subtotal?: number;
    gstPercent?: number;
    dueDate?: string;
    description?: string;
    status?: SubscriptionInvoice['status'];
    actor: string;
    ip: string;
  }
): { invoice: SubscriptionInvoice } {
  const inv = db.subscriptionInvoices.find((i) => i.id === input.invoiceId);
  if (!inv) throw new DomainHttpError(404, 'Invoice not found.');

  const prevTotal = inv.totalAmount;
  const prevStatus = inv.status;

  if (input.subtotal !== undefined) {
    const sub = Math.round(Number(input.subtotal) * 100) / 100;
    if (!Number.isFinite(sub) || sub < 0) {
      throw new DomainHttpError(400, 'Invoice subtotal must be zero or positive.');
    }
    inv.subtotal = sub;
  }

  if (input.gstPercent !== undefined) {
    const gst = Math.round(Number(input.gstPercent) * 100) / 100;
    if (!Number.isFinite(gst) || gst < 0 || gst > 100) {
      throw new DomainHttpError(400, 'GST percent must be between 0 and 100.');
    }
    inv.gstPercent = gst;
  }

  inv.gstAmount = Math.round((inv.subtotal * inv.gstPercent) / 100);
  inv.totalAmount = Math.round((inv.subtotal + inv.gstAmount) * 100) / 100;

  if (input.dueDate !== undefined && input.dueDate.trim()) {
    const parsedDue = parseDateInput(input.dueDate);
    if (!parsedDue) {
      throw new DomainHttpError(400, 'Provide a valid invoice due date.');
    }
    inv.dueDate = input.dueDate.trim().slice(0, 10);
  }

  if (input.description !== undefined) {
    const cleanDesc = input.description.trim();
    if (!cleanDesc) {
      throw new DomainHttpError(400, 'Invoice description cannot be empty.');
    }
    inv.description = cleanDesc.slice(0, 240);
  }

  if (input.status === 'VOID') {
    inv.status = 'VOID';
    inv.balanceDue = 0;
    inv.paidAt = undefined;
  } else {
    if (inv.status === 'VOID' && input.status) {
      inv.status = 'PENDING';
    }
    recalculateInvoice(db, inv.id);
    if ((inv.paidAmount || 0) === 0 && (input.status === 'PENDING' || input.status === 'OVERDUE')) {
      inv.status = input.status;
    }
  }

  appendAuditLog(db, {
    actor: input.actor,
    actorType: 'OWNER',
    action: 'INVOICE_UPDATED',
    resourceType: 'SubscriptionInvoice',
    resourceId: inv.invoiceNumber,
    ip: input.ip,
    details: `Updated invoice ${inv.invoiceNumber} (${inv.organizationName}): ₹${prevTotal} (${prevStatus}) -> ₹${inv.totalAmount} (${inv.status}).`,
    status: 'SUCCESS',
  });

  return { invoice: inv };
}

/**
 * Permanently deletes an accidentally generated invoice from the database and removes it from
 * Client Portal billing views. Optionally deletes any payment entries linked to that invoice.
 */
export function deleteInvoiceTx(
  db: SalarDatabaseSchema,
  input: {
    invoiceId: string;
    deleteLinkedPayments?: boolean;
    reason?: string;
    actor: string;
    ip: string;
  }
): {
  deletedInvoiceId: string;
  invoiceNumber: string;
  organizationId: string;
  deletedPaymentsCount: number;
} {
  const idx = db.subscriptionInvoices.findIndex((i) => i.id === input.invoiceId);
  if (idx === -1) throw new DomainHttpError(404, 'Invoice not found.');

  const inv = db.subscriptionInvoices[idx];
  db.subscriptionInvoices.splice(idx, 1);

  let deletedPaymentsCount = 0;
  if (input.deleteLinkedPayments !== false) {
    const remainingPayments = db.payments.filter((p) => p.invoiceId !== inv.id);
    deletedPaymentsCount = db.payments.length - remainingPayments.length;
    db.payments = remainingPayments;
  }

  appendAuditLog(db, {
    actor: input.actor,
    actorType: 'OWNER',
    action: 'INVOICE_DELETED',
    resourceType: 'SubscriptionInvoice',
    resourceId: inv.invoiceNumber,
    ip: input.ip,
    details: `Deleted invoice ${inv.invoiceNumber} (${inv.organizationName}, ₹${inv.totalAmount}, status=${inv.status})${
      deletedPaymentsCount > 0 ? ` and removed ${deletedPaymentsCount} linked payment(s)` : ''
    }${input.reason ? ` | Reason: ${input.reason.trim()}` : ''}.`,
    status: 'SUCCESS',
  });

  return {
    deletedInvoiceId: inv.id,
    invoiceNumber: inv.invoiceNumber,
    organizationId: inv.organizationId,
    deletedPaymentsCount,
  };
}

export function buildPaymentReceipt(db: SalarDatabaseSchema, paymentId: string): PaymentReceiptData {
  const pay = db.payments.find((p) => p.id === paymentId);
  if (!pay) throw new DomainHttpError(404, 'Payment record not found.');
  const org = db.organizations.find((o) => o.id === pay.organizationId);
  const inv = db.subscriptionInvoices.find((i) => i.id === pay.invoiceId);
  const sub = db.subscriptions.find((s) => s.id === pay.subscriptionId || s.organizationId === pay.organizationId);

  const source: VerificationSource =
    pay.verificationSource || (pay.submittedBy === 'CLIENT_PORTAL' ? 'CLIENT_SUBMITTED' : 'MANUAL_OWNER');
  const verificationLabel =
    source === 'GATEWAY_VERIFIED'
      ? 'Gateway-Verified Online Payment'
      : source === 'CLIENT_SUBMITTED'
      ? pay.status === 'VERIFIED'
        ? 'Client Manual Submission (Verified by Owner)'
        : 'Client Manual Submission (Unverified Gateway)'
      : 'Manually Recorded by Platform Owner (Offline / Bank / UPI)';

  const subtotal = Math.round((pay.amount - (pay.gstAmount || 0)) * 100) / 100;
  return {
    receiptNumber:
      pay.receiptNumber ||
      `SALAR-DRAFT-${pay.id.slice(-6).toUpperCase()}`,
    paymentId: pay.id,
    invoiceId: pay.invoiceId,
    invoiceNumber: inv?.invoiceNumber || pay.gatewayOrderId,
    organizationId: pay.organizationId,
    instituteName: org?.instituteName || pay.organizationName,
    billingEmail: org?.email || '',
    gstNumber: db.systemSettings.gstNumber || 'N/A',
    platformName: db.systemSettings.platformName || 'SALAR Tech SaaS Platform',
    amount: pay.amount,
    gstAmount: pay.gstAmount || 0,
    subtotal,
    currency: pay.currency || 'INR',
    paymentMode: pay.paymentMode || pay.gateway,
    gateway: pay.gateway,
    verificationSource: source,
    verificationLabel,
    utrOrReference: pay.utrOrReference || pay.gatewayPaymentId,
    payerName: pay.payerName || pay.organizationName,
    paidDate: pay.paidDate || pay.createdAt.slice(0, 10),
    verifiedAt: pay.verifiedAt || pay.createdAt,
    status: pay.status,
    description: inv?.description || pay.notes || 'SaaS Subscription Payment',
    billingCycle: sub?.billingCycle || org?.billingCycle || 'MONTHLY',
    planCode: sub?.planCode || org?.planCode || 'PRO',
    periodStart: sub?.currentPeriodStart,
    periodEnd: sub?.currentPeriodEnd,
    issuedAt: new Date().toISOString(),
  };
}

/**
 * Trial Management Lifecycle: ACTIVATE, EXTEND, SET_DATES, END_IMMEDIATELY, CONVERT_TO_PAID, SET_POLICY
 */
export function manageTrialTx(
  db: SalarDatabaseSchema,
  input: {
    organizationId: string;
    action: 'ACTIVATE' | 'EXTEND' | 'SET_DATES' | 'END_IMMEDIATELY' | 'CONVERT_TO_PAID' | 'SET_POLICY';
    days?: number;
    startDate?: string;
    expirationDate?: string;
    planCode?: PlanCode;
    billingCycle?: BillingCycle;
    customPrice?: number | null;
    generateInvoice?: boolean;
    markPaid?: boolean;
    paymentMode?: ManualPaymentMode;
    utrOrReference?: string;
    accessPolicy?: ClientAccessPolicy;
    graceDays?: number;
    notes?: string;
    actor: string;
    ip: string;
  }
): {
  organization: Organization;
  license: LicenseRecord;
  subscription: SubscriptionRecord;
  invoice?: SubscriptionInvoice;
} {
  const org = db.organizations.find((o) => o.id === input.organizationId);
  if (!org) throw new DomainHttpError(404, 'Client organization not found.');
  if (org.status === 'ARCHIVED') {
    throw new DomainHttpError(409, 'Archived client must be restored before managing trials.');
  }

  const lic = db.licenses.find((l) => l.id === org.licenseId || l.organizationId === org.id);
  const prevStart = lic?.activationDate || lic?.issueDate;
  const prevExp = lic?.expirationDate;
  const now = new Date();
  const nowIso = now.toISOString();

  if (input.accessPolicy) {
    if (!['BLOCK_ALL', 'READ_ONLY', 'GRACE_PERIOD'].includes(input.accessPolicy)) {
      throw new DomainHttpError(400, 'Invalid trial expiry access policy.');
    }
    org.clientAccessPolicy = input.accessPolicy;
  }
  if (typeof input.graceDays === 'number' && input.graceDays >= 0 && input.graceDays <= 60) {
    org.graceDays = Math.floor(input.graceDays);
  }

  if (input.action === 'SET_POLICY') {
    org.updatedAt = nowIso;
    const synced = syncSubAndLicenseForPeriod(db, {
      org,
      startIso: prevStart || nowIso,
      endIso: prevExp || addPeriodToIso(nowIso, org.billingCycle, 14),
      status: prevExp && new Date(prevExp).getTime() <= now.getTime() ? 'EXPIRED' : 'ACTIVE',
      actor: input.actor,
      reason: `Updated expiry policy to ${org.clientAccessPolicy}`,
    });
    appendTrialHistory(db, {
      organizationId: org.id,
      organizationName: org.instituteName,
      action: 'POLICY_CHANGED',
      policy: org.clientAccessPolicy,
      fromExpiryDate: prevExp,
      toExpiryDate: prevExp,
      actor: input.actor,
      notes: input.notes || `Expiry access policy set to ${org.clientAccessPolicy} (graceDays=${org.graceDays ?? 7}).`,
    });
    appendAuditLog(db, {
      actor: input.actor,
      actorType: 'OWNER',
      action: 'TRIAL_POLICY_UPDATED',
      resourceType: 'Organization',
      resourceId: org.id,
      ip: input.ip,
      details: `${org.instituteName}: Policy -> ${org.clientAccessPolicy} (grace=${org.graceDays ?? 7}d).`,
      status: 'SUCCESS',
    });
    return { organization: org, license: synced.lic, subscription: synced.sub };
  }

  if (input.action === 'END_IMMEDIATELY') {
    const endedIso = new Date(Date.now() - 1000).toISOString();
    const startIso = prevStart && new Date(prevStart).getTime() < Date.now() ? prevStart : new Date(Date.now() - 86400000).toISOString();
    const synced = syncSubAndLicenseForPeriod(db, {
      org,
      billingCycle: 'TRIAL',
      startIso,
      endIso: endedIso,
      status: 'EXPIRED',
      actor: input.actor,
      reason: input.notes || 'Trial ended immediately by Platform Owner.',
      notes: input.notes ?? lic?.notes,
      autoRenew: false,
    });
    appendTrialHistory(db, {
      organizationId: org.id,
      organizationName: org.instituteName,
      action: 'ENDED_IMMEDIATELY',
      fromStartDate: prevStart,
      toStartDate: startIso,
      fromExpiryDate: prevExp,
      toExpiryDate: endedIso,
      policy: org.clientAccessPolicy,
      actor: input.actor,
      notes: input.notes || 'Trial terminated immediately by Owner.',
    });
    appendAuditLog(db, {
      actor: input.actor,
      actorType: 'OWNER',
      action: 'TRIAL_ENDED_IMMEDIATELY',
      resourceType: 'Organization',
      resourceId: org.id,
      ip: input.ip,
      details: `Ended trial immediately for ${org.instituteName}. Policy: ${org.clientAccessPolicy || 'BLOCK_ALL'}.`,
      status: 'SUCCESS',
    });
    return { organization: org, license: synced.lic, subscription: synced.sub };
  }

  if (input.action === 'CONVERT_TO_PAID') {
    const prevPlanCode = org.planCode;
    const planCode = (input.planCode || org.planCode || 'PRO') as PlanCode;
    const targetCycle: BillingCycle =
      input.billingCycle && input.billingCycle !== 'TRIAL' ? input.billingCycle : 'MONTHLY';
    const plan = db.licensePlans.find((p) => p.code === planCode) || db.licensePlans[1];
    if (input.customPrice !== undefined) {
      org.customPrice = input.customPrice;
    } else if (org.customPrice === 0) {
      org.customPrice = null;
    }

    const startDt = parseDateInput(input.startDate, false) || now;
    const expDt =
      parseDateInput(input.expirationDate, true) ||
      new Date(
        addPeriodToIso(
          startDt.toISOString(),
          targetCycle,
          Number(input.days) > 0 ? Number(input.days) : 30
        )
      );
    if (expDt.getTime() <= startDt.getTime()) {
      throw new DomainHttpError(400, 'Subscription expiry date must be after start date.');
    }

    const synced = syncSubAndLicenseForPeriod(db, {
      org,
      plan,
      billingCycle: targetCycle,
      startIso: startDt.toISOString(),
      endIso: expDt.toISOString(),
      status: 'ACTIVE',
      actor: input.actor,
      reason: `Converted from Trial to ${plan.code} (${targetCycle}).`,
      notes: input.notes ?? 'Converted from trial to paid plan.',
      autoRenew: true,
    });

    let createdInvoice: SubscriptionInvoice | undefined;
    if (input.generateInvoice !== false && synced.sub.totalAmount > 0) {
      createdInvoice = {
        id: `inv-${crypto.randomBytes(4).toString('hex')}`,
        invoiceNumber: getNextInvoiceNumber(db),
        subscriptionId: synced.sub.id,
        organizationId: org.id,
        organizationName: org.instituteName,
        subtotal: synced.sub.baseAmount,
        gstPercent: synced.sub.gstPercent,
        gstAmount: synced.sub.gstAmount,
        totalAmount: synced.sub.totalAmount,
        paidAmount: 0,
        balanceDue: synced.sub.totalAmount,
        dueDate: nowIso.slice(0, 10),
        status: 'PENDING',
        description: `${plan.name} (${targetCycle}) — Trial Conversion`,
        createdAt: nowIso,
      };
      db.subscriptionInvoices.unshift(createdInvoice);

      if (input.markPaid && input.utrOrReference) {
        const payRes = recordPaymentTx(db, {
          invoiceId: createdInvoice.id,
          paymentMode: input.paymentMode || 'UPI',
          utrOrReference: input.utrOrReference,
          notes: input.notes || 'Recorded during trial conversion',
          submittedBy: 'OWNER',
          actor: input.actor,
          ip: input.ip,
          extendSubscription: false,
        });
        createdInvoice = payRes.invoice;
      }
    }

    appendTrialHistory(db, {
      organizationId: org.id,
      organizationName: org.instituteName,
      action: 'CONVERTED_TO_PAID',
      fromStartDate: prevStart,
      toStartDate: startDt.toISOString(),
      fromExpiryDate: prevExp,
      toExpiryDate: expDt.toISOString(),
      actor: input.actor,
      notes: input.notes || `Converted to ${plan.code} (${targetCycle}).`,
    });
    appendSubscriptionHistory(db, {
      subscriptionId: synced.sub.id,
      organizationId: org.id,
      organizationName: org.instituteName,
      action: 'CONVERTED_FROM_TRIAL',
      fromPlanCode: prevPlanCode,
      toPlanCode: plan.code,
      toStatus: synced.sub.status,
      toPeriodEnd: expDt.toISOString(),
      amount: synced.sub.totalAmount,
      actor: input.actor,
      reason: input.notes || `Converted trial to ${plan.code} ${targetCycle}.`,
    });
    appendAuditLog(db, {
      actor: input.actor,
      actorType: 'OWNER',
      action: 'TRIAL_CONVERTED_TO_PAID',
      resourceType: 'Organization',
      resourceId: org.id,
      ip: input.ip,
      details: `${org.instituteName}: Converted Trial -> ${plan.code} (${targetCycle}).`,
      status: 'SUCCESS',
    });

    return { organization: org, license: synced.lic, subscription: synced.sub, invoice: createdInvoice };
  }

  // ACTIVATE, EXTEND, SET_DATES
  const plan = input.planCode
    ? db.licensePlans.find((p) => p.code === input.planCode) || db.licensePlans[1]
    : undefined;
  org.customPrice = 0;

  let startIso = prevStart || nowIso;
  let expIso = prevExp || addPeriodToIso(nowIso, 'TRIAL', 14);

  if (input.action === 'ACTIVATE') {
    const startDt = parseDateInput(input.startDate, false) || now;
    const days = Number(input.days) > 0 ? Math.floor(Number(input.days)) : 14;
    const expDt = parseDateInput(input.expirationDate, true) || new Date(addPeriodToIso(startDt.toISOString(), 'TRIAL', days));
    if (expDt.getTime() <= startDt.getTime()) {
      throw new DomainHttpError(400, 'Trial expiry date must be after start date.');
    }
    startIso = startDt.toISOString();
    expIso = expDt.toISOString();
  } else if (input.action === 'EXTEND') {
    const extraDays = Number(input.days);
    if (!Number.isFinite(extraDays) || extraDays <= 0 || extraDays > 3650) {
      throw new DomainHttpError(400, 'Provide a valid number of days (1–3650) to extend trial.');
    }
    const baseMs = prevExp && new Date(prevExp).getTime() > Date.now() ? new Date(prevExp).getTime() : Date.now();
    expIso = new Date(baseMs + extraDays * 86400000).toISOString();
    startIso = prevStart || nowIso;
  } else if (input.action === 'SET_DATES') {
    const startDt = parseDateInput(input.startDate, false) || (prevStart ? new Date(prevStart) : now);
    const expDt = parseDateInput(input.expirationDate, true);
    if (!expDt) {
      throw new DomainHttpError(400, 'Valid trial expiry date is required.');
    }
    if (expDt.getTime() <= startDt.getTime()) {
      throw new DomainHttpError(400, 'Trial expiry date must be after start date.');
    }
    startIso = startDt.toISOString();
    expIso = expDt.toISOString();
  }

  const isFuture = new Date(expIso).getTime() > Date.now();
  const synced = syncSubAndLicenseForPeriod(db, {
    org,
    plan,
    billingCycle: 'TRIAL',
    startIso,
    endIso: expIso,
    status: isFuture ? 'ACTIVE' : 'EXPIRED',
    actor: input.actor,
    reason: input.notes || `Trial ${input.action.toLowerCase()} (${startIso.slice(0, 10)} to ${expIso.slice(0, 10)})`,
    notes: input.notes ?? lic?.notes,
    autoRenew: false,
  });

  appendTrialHistory(db, {
    organizationId: org.id,
    organizationName: org.instituteName,
    action: input.action === 'ACTIVATE' ? 'ACTIVATED' : input.action === 'EXTEND' ? 'EXTENDED' : 'UPDATED_DATES',
    fromStartDate: prevStart,
    toStartDate: startIso,
    fromExpiryDate: prevExp,
    toExpiryDate: expIso,
    policy: org.clientAccessPolicy,
    actor: input.actor,
    notes: input.notes || `Trial ${input.action} -> expires ${expIso.slice(0, 10)}.`,
  });

  appendAuditLog(db, {
    actor: input.actor,
    actorType: 'OWNER',
    action: `TRIAL_${input.action}`,
    resourceType: 'Organization',
    resourceId: org.id,
    ip: input.ip,
    details: `${org.instituteName}: Trial ${input.action} (${startIso.slice(0, 10)} -> ${expIso.slice(0, 10)}).`,
    status: 'SUCCESS',
  });

  return { organization: org, license: synced.lic, subscription: synced.sub };
}

/**
 * Full Subscription Lifecycle Management
 */
export function manageSubscriptionTx(
  db: SalarDatabaseSchema,
  input: {
    organizationId: string;
    action:
      | 'CREATE'
      | 'ACTIVATE'
      | 'UPGRADE'
      | 'DOWNGRADE'
      | 'EXTEND'
      | 'RENEW'
      | 'CANCEL'
      | 'SUSPEND'
      | 'REACTIVATE'
      | 'UPDATE_EXPIRY'
      | 'ASSIGN_PLAN';
    planCode?: PlanCode;
    billingCycle?: BillingCycle;
    customPrice?: number | null;
    extraDays?: number;
    startDate?: string;
    expirationDate?: string;
    autoRenew?: boolean;
    reason?: string;
    generateInvoice?: boolean;
    actor: string;
    ip: string;
  }
): {
  organization: Organization;
  subscription: SubscriptionRecord;
  license: LicenseRecord;
  invoice?: SubscriptionInvoice;
} {
  const org = db.organizations.find((o) => o.id === input.organizationId);
  if (!org) throw new DomainHttpError(404, 'Client organization not found.');
  if (org.status === 'ARCHIVED') {
    throw new DomainHttpError(409, 'Archived client cannot be modified until restored.');
  }

  const existingSub = db.subscriptions.find((s) => s.organizationId === org.id);
  const existingLic = db.licenses.find((l) => l.id === org.licenseId || l.organizationId === org.id);
  const now = new Date();
  const nowIso = now.toISOString();

  const prevPlanCode = existingSub?.planCode || org.planCode;
  const prevStatus = existingSub?.status || 'ACTIVE';
  const prevEnd = existingSub?.currentPeriodEnd || existingLic?.expirationDate;

  if (input.action === 'CANCEL') {
    const cancelReason = input.reason?.trim() || 'Subscription cancelled by Platform Owner.';
    const endIso = prevEnd || nowIso;
    const synced = syncSubAndLicenseForPeriod(db, {
      org,
      startIso: existingSub?.currentPeriodStart || nowIso,
      endIso,
      status: 'CANCELLED',
      actor: input.actor,
      reason: cancelReason,
      autoRenew: false,
    });
    synced.sub.cancelledAt = nowIso;
    synced.sub.cancelReason = cancelReason;
    synced.sub.notes = cancelReason;

    appendSubscriptionHistory(db, {
      subscriptionId: synced.sub.id,
      organizationId: org.id,
      organizationName: org.instituteName,
      action: 'CANCELLED',
      fromPlanCode: prevPlanCode,
      toPlanCode: synced.sub.planCode,
      fromStatus: prevStatus,
      toStatus: 'CANCELLED',
      fromPeriodEnd: prevEnd,
      toPeriodEnd: endIso,
      actor: input.actor,
      reason: cancelReason,
    });
    appendAuditLog(db, {
      actor: input.actor,
      actorType: 'OWNER',
      action: 'SUBSCRIPTION_CANCELLED',
      resourceType: 'Subscription',
      resourceId: synced.sub.id,
      ip: input.ip,
      details: `${org.instituteName}: Cancelled (${cancelReason}).`,
      status: 'SUCCESS',
    });
    return { organization: org, subscription: synced.sub, license: synced.lic };
  }

  if (input.action === 'SUSPEND') {
    const suspendReason = input.reason?.trim() || 'Subscription suspended by Platform Owner.';
    const synced = syncSubAndLicenseForPeriod(db, {
      org,
      startIso: existingSub?.currentPeriodStart || nowIso,
      endIso: prevEnd || addPeriodToIso(nowIso, org.billingCycle, 30),
      status: 'SUSPENDED',
      actor: input.actor,
      reason: suspendReason,
    });
    synced.sub.suspendedAt = nowIso;
    org.suspendedAt = nowIso;
    org.suspendReason = suspendReason;

    appendSubscriptionHistory(db, {
      subscriptionId: synced.sub.id,
      organizationId: org.id,
      organizationName: org.instituteName,
      action: 'SUSPENDED',
      fromPlanCode: prevPlanCode,
      toPlanCode: synced.sub.planCode,
      fromStatus: prevStatus,
      toStatus: 'SUSPENDED',
      actor: input.actor,
      reason: suspendReason,
    });
    appendAuditLog(db, {
      actor: input.actor,
      actorType: 'OWNER',
      action: 'SUBSCRIPTION_SUSPENDED',
      resourceType: 'Subscription',
      resourceId: synced.sub.id,
      ip: input.ip,
      details: `${org.instituteName}: Suspended (${suspendReason}).`,
      status: 'SUCCESS',
    });
    return { organization: org, subscription: synced.sub, license: synced.lic };
  }

  // Resolve target plan
  const requestedPlanCode = (input.planCode || prevPlanCode) as PlanCode;
  const targetPlan = db.licensePlans.find((p) => p.code === requestedPlanCode);
  if (!targetPlan) throw new DomainHttpError(404, `Plan "${requestedPlanCode}" not found.`);

  if (input.action === 'UPGRADE' && PLAN_TIER_RANK[targetPlan.code] <= PLAN_TIER_RANK[prevPlanCode]) {
    throw new DomainHttpError(400, `Upgrade requires selecting a higher tier than current plan (${prevPlanCode}).`);
  }
  if (input.action === 'DOWNGRADE' && PLAN_TIER_RANK[targetPlan.code] >= PLAN_TIER_RANK[prevPlanCode]) {
    throw new DomainHttpError(400, `Downgrade requires selecting a lower tier than current plan (${prevPlanCode}).`);
  }

  const nextCycle: BillingCycle = input.billingCycle || existingSub?.billingCycle || org.billingCycle;
  if (input.customPrice !== undefined) {
    org.customPrice = input.customPrice;
  } else if (nextCycle !== 'TRIAL' && org.customPrice === 0) {
    org.customPrice = null;
  }

  // Update capacity to match new plan when plan changes
  if (targetPlan.code !== prevPlanCode) {
    org.studentCapacity = targetPlan.studentLimit;
    org.examCapacity = targetPlan.examLimit;
    org.storageLimitMb = targetPlan.storageLimitMb;
  }

  let startIso = existingSub?.currentPeriodStart || nowIso;
  let endIso = prevEnd || addPeriodToIso(nowIso, nextCycle, 30);

  if (input.action === 'CREATE' || input.action === 'ACTIVATE' || input.action === 'ASSIGN_PLAN') {
    const startDt = parseDateInput(input.startDate, false) || now;
    const expDt =
      parseDateInput(input.expirationDate, true) ||
      new Date(addPeriodToIso(startDt.toISOString(), nextCycle, Number(input.extraDays) || 30));
    if (expDt.getTime() <= startDt.getTime()) {
      throw new DomainHttpError(400, 'Subscription expiry date must be after start date.');
    }
    startIso = startDt.toISOString();
    endIso = expDt.toISOString();
  } else if (input.action === 'EXTEND' || input.action === 'RENEW') {
    const currentEndMs = prevEnd ? new Date(prevEnd).getTime() : Date.now();
    const baseIso = currentEndMs > Date.now() ? prevEnd! : nowIso;
    const extraDays = Number(input.extraDays);
    if (input.action === 'EXTEND') {
      if (!Number.isFinite(extraDays) || extraDays <= 0) {
        throw new DomainHttpError(400, 'Provide valid extraDays (> 0) to extend subscription.');
      }
      endIso = addPeriodToIso(baseIso, 'CUSTOM', extraDays);
    } else {
      endIso = extraDays > 0 ? addPeriodToIso(baseIso, 'CUSTOM', extraDays) : addPeriodToIso(baseIso, nextCycle);
    }
  } else if (input.action === 'REACTIVATE') {
    const endMs = prevEnd ? new Date(prevEnd).getTime() : 0;
    if (!endMs || endMs <= Date.now()) {
      endIso = addPeriodToIso(nowIso, nextCycle, Number(input.extraDays) || 30);
    }
    org.suspendedAt = undefined;
    org.suspendReason = undefined;
  } else if (input.action === 'UPDATE_EXPIRY') {
    const startDt = parseDateInput(input.startDate, false) || new Date(startIso);
    const expDt = parseDateInput(input.expirationDate, true);
    if (!expDt) throw new DomainHttpError(400, 'Valid expirationDate is required.');
    if (expDt.getTime() <= startDt.getTime()) {
      throw new DomainHttpError(400, 'Expiry date must be after period start date.');
    }
    startIso = startDt.toISOString();
    endIso = expDt.toISOString();
  } else if (input.action === 'UPGRADE' || input.action === 'DOWNGRADE') {
    if (input.expirationDate) {
      const expDt = parseDateInput(input.expirationDate, true);
      if (!expDt || expDt.getTime() <= Date.now()) {
        throw new DomainHttpError(400, 'Updated expiration date must be in the future.');
      }
      endIso = expDt.toISOString();
    } else if (!prevEnd || new Date(prevEnd).getTime() <= Date.now()) {
      endIso = addPeriodToIso(nowIso, nextCycle, 30);
    }
  }

  const isFutureEnd = new Date(endIso).getTime() > Date.now();
  const reason =
    input.reason?.trim() ||
    `Subscription ${input.action.toLowerCase().replace('_', ' ')} (${targetPlan.code} · ${nextCycle})`;

  const synced = syncSubAndLicenseForPeriod(db, {
    org,
    plan: targetPlan,
    billingCycle: nextCycle,
    startIso,
    endIso,
    status: isFutureEnd ? 'ACTIVE' : 'EXPIRED',
    actor: input.actor,
    reason,
    autoRenew: input.autoRenew ?? existingSub?.autoRenew ?? nextCycle !== 'TRIAL',
  });

  if (input.reason) synced.sub.notes = input.reason.trim();

  let createdInvoice: SubscriptionInvoice | undefined;
  if (input.generateInvoice && synced.sub.totalAmount > 0 && nextCycle !== 'TRIAL') {
    createdInvoice = {
      id: `inv-${crypto.randomBytes(4).toString('hex')}`,
      invoiceNumber: getNextInvoiceNumber(db),
      subscriptionId: synced.sub.id,
      organizationId: org.id,
      organizationName: org.instituteName,
      subtotal: synced.sub.baseAmount,
      gstPercent: synced.sub.gstPercent,
      gstAmount: synced.sub.gstAmount,
      totalAmount: synced.sub.totalAmount,
      paidAmount: 0,
      balanceDue: synced.sub.totalAmount,
      dueDate: nowIso.slice(0, 10),
      status: 'PENDING',
      description: `${targetPlan.name} (${nextCycle}) — ${input.action}`,
      createdAt: nowIso,
    };
    db.subscriptionInvoices.unshift(createdInvoice);
  }

  const actionHistoryMap: Record<string, SubscriptionHistoryEntry['action']> = {
    CREATE: 'CREATED',
    ACTIVATE: 'ACTIVATED',
    UPGRADE: 'UPGRADED',
    DOWNGRADE: 'DOWNGRADED',
    EXTEND: 'EXTENDED',
    RENEW: 'RENEWED',
    CANCEL: 'CANCELLED',
    SUSPEND: 'SUSPENDED',
    REACTIVATE: 'REACTIVATED',
    UPDATE_EXPIRY: 'UPDATED_EXPIRY',
    ASSIGN_PLAN: 'PLAN_ASSIGNED',
  };

  appendSubscriptionHistory(db, {
    subscriptionId: synced.sub.id,
    organizationId: org.id,
    organizationName: org.instituteName,
    action: actionHistoryMap[input.action],
    fromPlanCode: prevPlanCode,
    toPlanCode: targetPlan.code,
    fromStatus: prevStatus,
    toStatus: synced.sub.status,
    fromPeriodEnd: prevEnd,
    toPeriodEnd: endIso,
    amount: synced.sub.totalAmount,
    actor: input.actor,
    reason,
  });

  if (nextCycle === 'TRIAL') {
    appendTrialHistory(db, {
      organizationId: org.id,
      organizationName: org.instituteName,
      action: 'ACTIVATED',
      fromStartDate: existingSub?.currentPeriodStart,
      toStartDate: startIso,
      fromExpiryDate: prevEnd,
      toExpiryDate: endIso,
      policy: org.clientAccessPolicy,
      actor: input.actor,
      notes: reason,
    });
  }

  appendAuditLog(db, {
    actor: input.actor,
    actorType: 'OWNER',
    action: `SUBSCRIPTION_${input.action}`,
    resourceType: 'Subscription',
    resourceId: synced.sub.id,
    ip: input.ip,
    details: `${org.instituteName}: ${reason} (ends ${endIso.slice(0, 10)}).`,
    status: 'SUCCESS',
  });

  return { organization: org, subscription: synced.sub, license: synced.lic, invoice: createdInvoice };
}

export function findPrimaryLicense(
  db: SalarDatabaseSchema,
  org: Organization
): LicenseRecord | undefined {
  if (org.licenseId) {
    const exact = db.licenses.find((l) => l.id === org.licenseId);
    if (exact) return exact;
  }
  return (
    db.licenses.find(
      (l) => l.organizationId === org.id && l.status !== 'RELEASED' && l.status !== 'REVOKED'
    ) || db.licenses.find((l) => l.organizationId === org.id)
  );
}

/**
 * Records a Client Portal admin or student login attempt (non-blocking helper).
 */
export async function logClientLoginActivity(
  entry: Omit<ClientLoginEvent, 'id' | 'timestamp'>
): Promise<void> {
  try {
    await runSalarTransaction((db) => {
      db.clientLoginLogs.unshift({
        id: `clog-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        timestamp: new Date().toISOString(),
        ...entry,
      });
      if (db.clientLoginLogs.length > 500) db.clientLoginLogs.length = 500;
    });
    await flushCloudWrites();
  } catch {
    // non-fatal activity log failure
  }
}

export function resolveOrganizationFromRequestParams(
  db: SalarDatabaseSchema,
  orgParam: string,
  slugParam: string,
  hostHeader: string
): { org?: Organization; redirectToPath?: string } {
  let redirectToPath: string | undefined;
  let org = orgParam ? db.organizations.find((o) => o.id.toLowerCase() === orgParam.toLowerCase()) : undefined;

  if (!org && slugParam) {
    const normalizedSlug = slugParam === 'test' ? 'salar-test' : slugParam;
    org = db.organizations.find(
      (o) =>
        o.portalSlug.toLowerCase() === normalizedSlug ||
        o.id.toLowerCase() === normalizedSlug ||
        o.shortCode.toLowerCase() === normalizedSlug
    );
    if (!org) {
      const redirectedOrg = db.organizations.find(
        (o) =>
          o.status !== 'ARCHIVED' &&
          Array.isArray(o.previousPortalSlugs) &&
          o.previousPortalSlugs.some((prev) => prev.toLowerCase() === normalizedSlug)
      );
      if (redirectedOrg) {
        org = redirectedOrg;
        redirectToPath = redirectedOrg.portalPath || `/p/${redirectedOrg.portalSlug}`;
      }
    }
  }

  if (!org && hostHeader) {
    const normalizedHost = hostHeader.replace(/^www\./, '');
    const dom =
      db.tenantDomains.find((d) => d.isActive && d.domain.toLowerCase() === hostHeader) ||
      db.tenantDomains.find(
        (d) => d.isActive && d.domain.toLowerCase().replace(/^www\./, '') === normalizedHost
      );
    if (dom) {
      if (dom.redirectToDomain) {
        const targetDom = db.tenantDomains.find(
          (d) => d.isActive && d.domain.toLowerCase() === dom.redirectToDomain!.toLowerCase()
        );
        if (targetDom) {
          org = db.organizations.find((o) => o.id === targetDom.organizationId && o.status !== 'ARCHIVED');
        }
      } else {
        org = db.organizations.find((o) => o.id === dom.organizationId && o.status !== 'ARCHIVED');
      }
    }
    if (!org) {
      const wildcardBase = (process.env.WILDCARD_DOMAIN_BASE || 'salartech.com').trim().toLowerCase();
      if (hostHeader.endsWith(`.${wildcardBase}`)) {
        const subLabel = hostHeader.slice(0, hostHeader.length - wildcardBase.length - 1);
        if (subLabel && !subLabel.includes('.')) {
          org = db.organizations.find((o) => o.status !== 'ARCHIVED' && o.portalSlug.toLowerCase() === subLabel);
        }
      }
    }
  }

  return { org, redirectToPath };
}

export function createSupportTicketTx(
  db: SalarDatabaseSchema,
  input: {
    organizationId: string;
    submittedByEmail: string;
    submittedByName: string;
    category?: SupportTicket['category'];
    priority?: SupportTicket['priority'];
    subject: string;
    message: string;
    ip: string;
  }
): SupportTicket {
  const org = db.organizations.find((o) => o.id === input.organizationId);
  if (!org) throw new DomainHttpError(404, 'Organization not found.');
  const subject = input.subject.trim();
  const message = input.message.trim();
  if (subject.length < 3 || message.length < 5) {
    throw new DomainHttpError(400, 'Provide a clear subject and description (min 5 chars).');
  }
  const now = new Date().toISOString();
  const ticket: SupportTicket = {
    id: `tkt-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    organizationId: org.id,
    organizationName: org.instituteName,
    portalSlug: org.portalSlug,
    submittedByEmail: (input.submittedByEmail || org.email).trim(),
    submittedByName: (input.submittedByName || org.contactPerson || org.instituteName).trim(),
    category: input.category || 'BILLING',
    priority: input.priority || 'MEDIUM',
    subject: subject.slice(0, 140),
    message: message.slice(0, 2000),
    status: 'OPEN',
    createdAt: now,
    updatedAt: now,
  };
  db.supportTickets.unshift(ticket);
  pushOwnerNotification(db, {
    title: `Client Inquiry: ${org.instituteName}`,
    message: `[${ticket.category}] ${ticket.subject} — submitted by ${ticket.submittedByEmail}`,
    severity: ticket.priority === 'URGENT' || ticket.priority === 'HIGH' ? 'WARNING' : 'INFO',
    category: 'SUPPORT',
  });
  appendAuditLog(db, {
    actor: ticket.submittedByEmail,
    actorType: 'SYSTEM',
    action: 'SUPPORT_TICKET_CREATED',
    resourceType: 'SupportTicket',
    resourceId: ticket.id,
    ip: input.ip,
    details: `${org.instituteName}: [${ticket.category}] ${ticket.subject}`,
    status: 'SUCCESS',
  });
  return ticket;
}

export function checkOrgAccessGuard(orgId: string): {
  org: Organization;
  evalResult: AccessEvaluation;
} | null {
  const db = readSalarDb();
  const org = db.organizations.find((o) => o.id === orgId);
  if (!org) return null;
  return {
    org,
    evalResult: evaluateOrganizationAccess(db, org),
  };
}

const orgConfigRegistry = new Map<string, OrganizationConfigurationRecord>();
const portalPublicStateRegistry = new Map<string, Record<string, unknown>>();

export function getOrganizationConfigRecords(
  orgId: string,
  types?: OrganizationConfigurationType[]
): OrganizationConfigurationRecord[] {
  const db = readSalarDb();
  const org = db.organizations.find((o) => o.id === orgId);
  if (!org) return [];
  const requested = types && types.length > 0 ? types : ALL_ORG_CONFIG_TYPES;
  const evalResult = evaluateOrganizationAccess(db, org);
  return buildOrganizationConfigRecords(db, org, requested, org.lastSyncedBy || 'OWNER', evalResult);
}

export function getCachedPortalPublicState(orgId: string): Record<string, unknown> | null {
  return portalPublicStateRegistry.get(orgId) || null;
}

export interface SyncedTxOptions {
  actor?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  orgIds?: string[] | 'ALL' | ((result: any, db: SalarDatabaseSchema) => Array<string | undefined | null> | 'ALL');
  configTypes: OrganizationConfigurationType[];
  syncRootInstitute?: boolean;
  expectedOrgId?: string;
  expectedVersion?: number;
}

/**
 * Executes a serialized atomic database mutation, increments organization config versions,
 * persists state to durable cloud storage + centralized Firestore organizationConfigs/portalPublicStates,
 * and ensures all caches/listeners are invalidated before returning.
 */
export async function runSyncedTransaction<T>(
  opts: SyncedTxOptions,
  fn: (db: SalarDatabaseSchema) => T | Promise<T>
): Promise<T> {
  const recordsToPublish: OrganizationConfigurationRecord[] = [];
  const publicStatesToPublish: Array<Record<string, unknown>> = [];
  let rootInstitutePatch: {
    instituteName: string;
    email?: string;
    phone?: string;
    address?: string;
    website?: string;
    logoUrl?: string;
    updatedAt: string;
  } | null = null;

  const result = await runSalarTransaction(async (db) => {
    if (opts.expectedOrgId && typeof opts.expectedVersion === 'number') {
      const targetOrg = db.organizations.find((o) => o.id === opts.expectedOrgId);
      if (targetOrg && (targetOrg.configVersion || 1) !== opts.expectedVersion) {
        throw new DomainHttpError(
          409,
          'Configuration was updated by another session. Refresh before saving.',
          { currentVersion: targetOrg.configVersion || 1 }
        );
      }
    }

    const txResult = await fn(db);

    const resolvedIdsSpec =
      typeof opts.orgIds === 'function' ? opts.orgIds(txResult, db) : opts.orgIds || [];

    const targetOrgs: Organization[] =
      resolvedIdsSpec === 'ALL'
        ? db.organizations
        : Array.from(new Set(resolvedIdsSpec.filter((id): id is string => Boolean(id))))
            .map((id) => db.organizations.find((o) => o.id === id))
            .filter((o): o is Organization => Boolean(o));

    const actor = (opts.actor || 'OWNER').trim() || 'OWNER';
    const nowIso = new Date().toISOString();

    for (const org of targetOrgs) {
      org.configVersion = (Number(org.configVersion) || 1) + 1;
      org.lastSyncedBy = actor;
      const evalResult = evaluateOrganizationAccess(db, org);
      const recs = buildOrganizationConfigRecords(db, org, opts.configTypes, actor, evalResult);
      const pub = buildPortalPublicState(db, org, evalResult);

      recs.forEach((rec) => {
        orgConfigRegistry.set(`${rec.organizationId}__${rec.configurationType}`, rec);
        recordsToPublish.push(rec);
      });
      portalPublicStateRegistry.set(org.id, pub);
      publicStatesToPublish.push(pub);

      if (opts.syncRootInstitute && org.id === 'SALAR-ORG-00001') {
        rootInstitutePatch = {
          instituteName: org.instituteName,
          email: org.email || '',
          phone: org.mobile || '',
          address: [org.address, org.city, org.state, org.country].filter(Boolean).join(', '),
          website: org.website || '',
          logoUrl: org.logoUrl || '',
          updatedAt: nowIso,
        };
      }
    }

    return txResult;
  });

  await flushCloudWrites();
  if (recordsToPublish.length > 0 || publicStatesToPublish.length > 0 || rootInstitutePatch) {
    await publishOrganizationSyncToFirestore({
      records: recordsToPublish,
      publicStates: publicStatesToPublish,
      rootInstitutePatch,
    });
  }

  return result;
}

