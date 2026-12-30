import React, { useState } from 'react';
import {
  AlertTriangle,
  Award,
  Bell,
  BookOpen,
  CalendarCheck,
  Check,
  ClipboardCheck,
  Clock,
  Copy,
  CreditCard,
  Database,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  GraduationCap,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Receipt,
  Settings,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { firebaseProjectId, firestoreDatabaseId, isAuthorizedAdminEmail } from '../../lib/firebase';
import { formatCurrencyINR } from '../../lib/portalService';
import { useAuth } from '../../context/AuthContext';
import type { AdminModule } from '../../types/portal';

interface AdminLayoutProps {
  activeModule: AdminModule;
  onSelectModule: (mod: AdminModule) => void;
  children: React.ReactNode;
}

const SIDEBAR_ITEMS: Array<{ id: AdminModule; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'students', label: 'Students', icon: Users },
  { id: 'faculty', label: 'Teachers / Faculty Directory', icon: GraduationCap },
  { id: 'batches', label: 'Batches', icon: Layers },
  { id: 'question-bank', label: 'Question Bank', icon: Database },
  { id: 'exams', label: 'Exams', icon: FileText },
  { id: 'attendance', label: 'Attendance', icon: CalendarCheck },
  { id: 'study-material', label: 'Study Material', icon: BookOpen },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'results', label: 'Results & Recording', icon: Award },
  { id: 'evaluation', label: 'Evaluation', icon: ClipboardCheck },
  { id: 'payments', label: 'Payments', icon: CreditCard },
  { id: 'subscription', label: 'Plan & Billing', icon: Receipt },
  { id: 'courses', label: 'Courses', icon: Package },
  { id: 'test-series', label: 'Test Series', icon: FileSpreadsheet },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export const AdminLayout: React.FC<AdminLayoutProps> = ({ activeModule, onSelectModule, children }) => {
  const {
    settings,
    tenantContext,
    firebaseUser,
    isIsolatedTenant,
    isCloudDeviceConnected,
    linkedCloudDevice,
    cloudAuthNeeded,
    cloudLinkError,
    cloudSyncState,
    cloudSyncMessage,
    popupAuthSupported,
    needsEmailVerification,
    needsEmailProviderSetup,
    clearCloudLinkError,
    signInWithGoogle,
    signInWithGoogleRedirectFallback,
    signInAdminWithPasswordForCloud,
    sendAdminVerificationEmail,
    recheckAdminEmailVerification,
    logout,
  } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [linkingCloud, setLinkingCloud] = useState(false);
  const [redirectingCloud, setRedirectingCloud] = useState(false);
  const [cloudPassword, setCloudPassword] = useState('');
  const [passwordSyncing, setPasswordSyncing] = useState(false);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyInfo, setVerifyInfo] = useState('');
  const [localCloudError, setLocalCloudError] = useState('');
  const [copiedDomain, setCopiedDomain] = useState(false);
  const instituteInitial = (settings.instituteName.trim().charAt(0) || 'S').toUpperCase();
  const activeCloudError = localCloudError || cloudLinkError;
  const isAuthBusy =
    linkingCloud ||
    redirectingCloud ||
    passwordSyncing ||
    verifyBusy ||
    cloudSyncState === 'CONNECTING' ||
    cloudSyncState === 'REDIRECTING';
  const isStudentAccountBlocking = Boolean(
    firebaseUser && !isCloudDeviceConnected && !isAuthorizedAdminEmail(firebaseUser.email)
  );
  const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
  const isUnauthorizedDomain =
    activeCloudError.includes('unauthorized-domain') || activeCloudError.includes('Authorized domains');
  const isPopupBlocked =
    !popupAuthSupported ||
    activeCloudError.includes('popup-blocked') ||
    activeCloudError.includes('window.open') ||
    activeCloudError.includes('operation-not-supported') ||
    activeCloudError.includes('Brave Shields') ||
    activeCloudError.includes('Redirect Sign-In');

  const handleLinkCloudAccount = async () => {
    setLocalCloudError('');
    clearCloudLinkError();
    setLinkingCloud(true);
    try {
      const res = await signInWithGoogle('SUPER_ADMIN');
      if (res.redirecting) {
        setRedirectingCloud(true);
        return;
      }
      if (res.error) {
        setLocalCloudError(res.error);
      }
    } finally {
      setLinkingCloud(false);
    }
  };

  const handleRedirectLinkCloud = async () => {
    setLocalCloudError('');
    setVerifyInfo('');
    clearCloudLinkError();
    setRedirectingCloud(true);
    try {
      const res = await signInWithGoogleRedirectFallback('SUPER_ADMIN');
      if (res.error) {
        setLocalCloudError(res.error);
        setRedirectingCloud(false);
      }
    } catch {
      setRedirectingCloud(false);
    }
  };

  const handlePasswordCloudSync = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cloudPassword.trim()) {
      setLocalCloudError('Enter your admin password for gurukulclassestech@gmail.com to sync Cloud Firestore.');
      return;
    }
    setLocalCloudError('');
    setVerifyInfo('');
    clearCloudLinkError();
    setPasswordSyncing(true);
    try {
      const res = await signInAdminWithPasswordForCloud('gurukulclassestech@gmail.com', cloudPassword);
      if (res.ok) {
        setCloudPassword('');
      } else if (res.error) {
        setLocalCloudError(res.error);
      }
    } finally {
      setPasswordSyncing(false);
    }
  };

  const handleSendVerifyEmail = async () => {
    setVerifyBusy(true);
    setLocalCloudError('');
    setVerifyInfo('');
    try {
      const res = await sendAdminVerificationEmail();
      if (res.ok) {
        setVerifyInfo('Verification email sent to gurukulclassestech@gmail.com. Click the link in your inbox, then click "I Verified — Sync Now".');
      } else {
        setLocalCloudError(res.error || 'Could not send verification email.');
      }
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleRecheckVerify = async () => {
    setVerifyBusy(true);
    setLocalCloudError('');
    setVerifyInfo('');
    try {
      const res = await recheckAdminEmailVerification();
      if (!res.ok) {
        setLocalCloudError(res.error || 'Email is not verified yet.');
      }
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleCopyHost = () => {
    if (!currentHost) return;
    navigator.clipboard.writeText(currentHost).catch(() => {});
    setCopiedDomain(true);
    setTimeout(() => setCopiedDomain(false), 2000);
  };

  const navContent = (
    <div className="flex flex-col h-full bg-white border-r border-[#E2E8F0]">
      {/* Brand header */}
      <div className="px-4 h-16 border-b border-[#E2E8F0] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {settings.logoUrl ? (
            <img
              src={settings.logoUrl}
              alt={settings.instituteName}
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded object-cover shrink-0"
            />
          ) : (
            <span className="w-8 h-8 rounded bg-[#0032A0] text-white font-display font-bold text-sm flex items-center justify-center shrink-0">
              {instituteInitial}
            </span>
          )}
          <div className="min-w-0">
            <p className="font-display font-bold text-sm text-[#0F172A] truncate">{settings.instituteName}</p>
            <p className="text-[11px] font-mono text-slate-500 truncate">ADMIN CONSOLE · SALAR TECH</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="lg:hidden p-1.5 text-slate-500 hover:text-slate-800"
          aria-label="Close navigation menu"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* 15 Nav Items */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {SIDEBAR_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeModule === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectModule(item.id);
                setMobileOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors text-left ${
                isActive
                  ? 'bg-[#0032A0] text-white'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-[#0F172A]'
              }`}
            >
              <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-slate-500'}`} />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Account Footer */}
      <div className="p-3 border-t border-[#E2E8F0] bg-slate-50 shrink-0 space-y-2">
        <div className="px-2 py-1 space-y-1">
          <p className="text-xs font-semibold text-[#0F172A] truncate">
            {firebaseUser?.email || tenantContext?.email || settings.email || 'Super Admin Session'}
          </p>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-mono text-slate-500">SUPER_ADMIN</p>
            {!isIsolatedTenant && isCloudDeviceConnected && (
              <span className="inline-flex items-center gap-1 text-[10px] font-mono font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                <ShieldCheck className="w-3 h-3" />
                Cloud Linked
              </span>
            )}
          </div>
          {!isIsolatedTenant && isCloudDeviceConnected && linkedCloudDevice && (
            <p className="text-[10px] font-mono text-slate-400 truncate">
              Permanent device · {linkedCloudDevice.label}
              {firebaseProjectId ? ` · ${firebaseProjectId}` : ''}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => void logout()}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-red-600 bg-white border border-[#E2E8F0] hover:bg-red-50 rounded-lg transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" />
          {!isIsolatedTenant && isCloudDeviceConnected ? 'Lock & Exit Admin' : 'Sign Out'}
        </button>
        {!isIsolatedTenant && (isCloudDeviceConnected || linkedCloudDevice) && (
          <button
            type="button"
            onClick={() => void logout({ unlinkDevice: true })}
            className="w-full text-center text-[11px] font-medium text-slate-500 hover:text-red-600 py-1 transition-colors"
          >
            Unlink This Device &amp; Sign Out
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex">
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 fixed inset-y-0 left-0 z-30">{navContent}</aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/50" onClick={() => setMobileOpen(false)} />
          <div className="relative w-72 max-w-[85vw] h-full z-10">{navContent}</div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Mobile Top Bar */}
        <header className="lg:hidden bg-white border-b border-[#E2E8F0] px-4 h-14 flex items-center justify-between sticky top-0 z-20">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="p-2 -ml-2 text-slate-700 hover:bg-slate-100 rounded-lg"
            aria-label="Open navigation menu"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="font-display font-bold text-sm text-[#0F172A] truncate">
            {SIDEBAR_ITEMS.find((i) => i.id === activeModule)?.label || 'Admin Console'}
          </span>
          <button
            type="button"
            onClick={() => void logout()}
            className="text-xs font-semibold text-red-600 px-2 py-1"
          >
            Exit
          </button>
        </header>

        {/* Trial Plan Status Banner */}
        {tenantContext?.isTrial && (() => {
          const daysLeft =
            typeof tenantContext.trialDaysRemaining === 'number'
              ? tenantContext.trialDaysRemaining
              : tenantContext.licenseExpirationDate
              ? Math.ceil((new Date(tenantContext.licenseExpirationDate).getTime() - Date.now()) / 86400000)
              : 0;
          return (
            <div className="bg-blue-50/90 border-b border-blue-200 px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#0F172A]">
                <span className="font-mono font-bold text-[#0032A0]">TRIAL PLAN</span>
                <span className="text-slate-400" aria-hidden="true">·</span>
                <span className="font-semibold">{tenantContext.planCode || 'PRO'} Tier</span>
                <span className="text-slate-400" aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {(tenantContext.licenseStartDate || '').slice(0, 10) || 'Active'} →{' '}
                  {(tenantContext.licenseExpirationDate || '').slice(0, 10) || '—'}
                </span>
                <span className="text-slate-400" aria-hidden="true">·</span>
                <span className={`font-mono font-semibold tabular-nums ${daysLeft <= 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                  {daysLeft > 0 ? `${daysLeft}d remaining` : 'Expired'}
                </span>
                {tenantContext.trialNotes && (
                  <>
                    <span className="text-slate-400" aria-hidden="true">·</span>
                    <span className="text-slate-600">{tenantContext.trialNotes}</span>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onSelectModule('subscription')}
                  className="px-3 py-1.5 text-xs font-semibold text-[#0032A0] bg-white border border-blue-200 hover:bg-blue-100 rounded-lg whitespace-nowrap"
                >
                  Plan &amp; Invoices
                </button>
                <a
                  href={`/pay?org=${encodeURIComponent(tenantContext.organizationId || '')}`}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0032A0] hover:bg-[#00257a] rounded-lg whitespace-nowrap"
                >
                  Upgrade / Billing
                </a>
              </div>
            </div>
          );
        })()}

        {/* Read-Only Access Enforcement Banner */}
        {tenantContext?.readOnly && (
          <div className="bg-amber-50 border-b border-amber-300 px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2 text-xs text-amber-950">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <p>
                <strong className="font-semibold">Read-Only Mode Active (Server Enforced):</strong> Trial or billing period expired. Existing records and reports remain readable; creating or modifying data is disabled on the backend until renewed.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onSelectModule('subscription')}
              className="px-3 py-1.5 text-xs font-semibold bg-amber-900 text-white rounded-lg hover:bg-amber-950 whitespace-nowrap shrink-0"
            >
              View Plan &amp; Renew
            </button>
          </div>
        )}

        {/* Grace Period Warning Banner */}
        {tenantContext?.inGracePeriod && (
          <div className="bg-orange-50 border-b border-orange-300 px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2 text-xs text-orange-950">
              <Clock className="w-4 h-4 text-orange-700 shrink-0 mt-0.5" />
              <p>
                <strong className="font-semibold">
                  Grace Period Active ({tenantContext.graceDaysRemaining ?? 0} day(s) remaining):
                </strong>{' '}
                {tenantContext.pendingBalance && tenantContext.pendingBalance > 0
                  ? `Pending balance ${formatCurrencyINR(tenantContext.pendingBalance)}. `
                  : ''}
                Renew or settle invoices before grace expiry to avoid automatic suspension.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onSelectModule('subscription')}
              className="px-3 py-1.5 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a] whitespace-nowrap shrink-0"
            >
              Billing &amp; Support
            </button>
          </div>
        )}

        {/* One-time Cloud Device Link banner shown only when this device is not yet linked to authorized admin account */}
        {!isIsolatedTenant && !isCloudDeviceConnected && (
          <div className="bg-amber-50/80 border-b border-amber-200 px-4 sm:px-6 py-3 space-y-2.5">
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
              <div className="flex items-start gap-2 text-xs text-slate-700">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <p>
                  {isStudentAccountBlocking
                    ? `This browser currently has student account (${firebaseUser?.email}) active. `
                    : cloudAuthNeeded
                    ? 'Cloud Firestore requires authorization to sync Students, Exams, Attempts, and Payments. '
                    : 'Passcode session active. '}
                  Sync <span className="font-mono font-semibold">gurukulclassestech@gmail.com</span> using your admin
                  password below (no popup needed).
                </p>
              </div>
              <p className="text-[11px] font-mono text-slate-500 xl:hidden">
                Project: {firebaseProjectId || '—'} · DB: {firestoreDatabaseId} · Auth:{' '}
                {firebaseUser
                  ? `${firebaseUser.email || 'unknown'} (${firebaseUser.emailVerified ? 'verified' : 'unverified'})`
                  : 'signed out'}
              </p>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {needsEmailVerification ? (
                  <>
                    <button
                      type="button"
                      disabled={isAuthBusy}
                      onClick={() => void handleSendVerifyEmail()}
                      className="px-3 py-1.5 text-xs font-semibold text-[#0032A0] bg-white border border-blue-200 hover:bg-blue-50 disabled:opacity-60 rounded-lg whitespace-nowrap"
                    >
                      {verifyBusy ? 'Working...' : 'Send Verification Email'}
                    </button>
                    <button
                      type="button"
                      disabled={isAuthBusy}
                      onClick={() => void handleRecheckVerify()}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0032A0] hover:bg-[#00257a] disabled:opacity-60 rounded-lg whitespace-nowrap"
                    >
                      {verifyBusy ? 'Checking...' : 'I Verified — Sync Now'}
                    </button>
                  </>
                ) : (
                  <form onSubmit={handlePasswordCloudSync} className="flex flex-wrap items-center gap-2">
                    <input
                      type="password"
                      value={cloudPassword}
                      onChange={(e) => setCloudPassword(e.target.value)}
                      placeholder="Firebase admin password"
                      aria-label="Firebase admin password for Cloud Firestore auto-sync"
                      className="w-48 px-2.5 py-1.5 text-xs bg-white border border-amber-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
                    />
                    <button
                      type="submit"
                      disabled={isAuthBusy}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0032A0] hover:bg-[#00257a] disabled:opacity-60 rounded-lg whitespace-nowrap"
                    >
                      {passwordSyncing ? 'Syncing...' : 'Sync with Password'}
                    </button>
                  </form>
                )}

                <button
                  type="button"
                  disabled={isAuthBusy}
                  onClick={handleLinkCloudAccount}
                  className="px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-[#E2E8F0] hover:bg-slate-50 disabled:opacity-60 rounded-lg whitespace-nowrap"
                >
                  {redirectingCloud || cloudSyncState === 'REDIRECTING'
                    ? 'Redirecting...'
                    : linkingCloud
                    ? 'Connecting...'
                    : popupAuthSupported
                    ? 'Or Link via Google'
                    : 'Or Google Redirect'}
                </button>
              </div>
            </div>

            {verifyInfo && (
              <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg px-3 py-2 text-xs font-medium">
                {verifyInfo}
              </div>
            )}

            {isAuthBusy && cloudSyncMessage && !activeCloudError && (
              <div className="bg-blue-50 border border-blue-200 text-[#0032A0] rounded-lg px-3 py-2 text-xs font-medium">
                {cloudSyncMessage}
              </div>
            )}

            {activeCloudError && (
              <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg p-3 text-xs space-y-2">
                <p className="font-medium leading-relaxed">{activeCloudError}</p>
                <div className="flex flex-wrap items-center gap-2">
                  {needsEmailProviderSetup && firebaseProjectId && (
                    <a
                      href={`https://console.firebase.google.com/project/${firebaseProjectId}/authentication/providers`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#0032A0] text-white rounded text-[11px] font-semibold hover:bg-[#00257a]"
                    >
                      <ExternalLink className="w-3 h-3" />
                      Enable Email/Password in Firebase Console
                    </a>
                  )}
                  {isUnauthorizedDomain && currentHost && (
                    <>
                      <button
                        type="button"
                        onClick={handleCopyHost}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-red-300 rounded font-mono text-[11px] font-semibold text-red-900 hover:bg-red-100"
                      >
                        {copiedDomain ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        {copiedDomain ? `Copied ${currentHost}` : `Copy Domain: ${currentHost}`}
                      </button>
                      {firebaseProjectId && (
                        <a
                          href={`https://console.firebase.google.com/project/${firebaseProjectId}/authentication/settings`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-800 text-white rounded text-[11px] font-semibold hover:bg-red-900"
                        >
                          <ExternalLink className="w-3 h-3" />
                          Open Firebase Authorized Domains
                        </a>
                      )}
                    </>
                  )}
                  {isPopupBlocked && !needsEmailProviderSetup && (
                    <button
                      type="button"
                      disabled={isAuthBusy}
                      onClick={handleRedirectLinkCloud}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#0032A0] text-white rounded text-[11px] font-semibold hover:bg-[#00257a] disabled:opacity-60"
                    >
                      {redirectingCloud ? 'Redirecting to Google...' : 'Use Redirect Sign-In (No Popup Needed)'}
                    </button>
                  )}
                </div>
              </div>
            )}
            <p className="hidden xl:block text-[11px] font-mono text-slate-500">
              Project: {firebaseProjectId || '—'} · DB: {firestoreDatabaseId} · Browser Auth:{' '}
              {firebaseUser
                ? `${firebaseUser.email || 'unknown'} (${firebaseUser.emailVerified ? 'verified' : 'unverified'})`
                : 'signed out'}
              {currentHost ? ` · Host: ${currentHost}` : ''}
            </p>
          </div>
        )}

        {!isIsolatedTenant && isCloudDeviceConnected && cloudSyncState === 'ERROR' && activeCloudError && (
          <div className="bg-red-50 border-b border-red-200 px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-red-800">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <p className="font-medium leading-relaxed">{activeCloudError}</p>
            </div>
            <p className="text-[11px] font-mono text-red-700/80">
              {firebaseProjectId} · {firestoreDatabaseId}
            </p>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">{children}</main>
      </div>
    </div>
  );
};
