import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, Lock, Mail, ShieldCheck, X } from 'lucide-react';
import { PRIMARY_ADMIN_EMAIL } from '../lib/firebase';
import { useAuth } from '../context/AuthContext';
import { salarApi } from '../lib/salarApi';

interface AdminGateModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export const AdminGateModal: React.FC<AdminGateModalProps> = ({ isOpen, onClose, onSuccess }) => {
  const {
    unlockAdminWithToken,
    signInAdminWithPasswordForCloud,
    isIsolatedTenant,
    tenantContext,
    settings,
  } = useAuth();

  const tenantOrgId = tenantContext?.organizationId;
  const defaultAdminEmail = isIsolatedTenant
    ? tenantContext?.email || settings.email || ''
    : PRIMARY_ADMIN_EMAIL;

  const [adminEmail, setAdminEmail] = useState(defaultAdminEmail);
  const [passcode, setPasscode] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [requiresClaim, setRequiresClaim] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setError('');
    setAdminEmail(defaultAdminEmail);
    setPasscode('');

    if (isIsolatedTenant && tenantOrgId) {
      salarApi
        .getTenantAdminStatus(tenantOrgId)
        .then((d) => setRequiresClaim(Boolean(d.requiresClaim)))
        .catch(() => setRequiresClaim(false));
    } else {
      fetch('/api/auth/admin/status')
        .then((r) => r.json())
        .then((d) => setRequiresClaim(Boolean(d.requiresClaim)))
        .catch(() => setRequiresClaim(false));
    }
  }, [isOpen, isIsolatedTenant, tenantOrgId, defaultAdminEmail]);

  if (!isOpen) return null;

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const cleanEmail = adminEmail.trim();
    if (!cleanEmail) {
      setError('Please enter administrator email.');
      return;
    }
    if (!passcode.trim()) {
      setError('Please enter administrator password.');
      return;
    }
    if (requiresClaim && passcode.trim().length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    setLoading(true);
    try {
      if (isIsolatedTenant && tenantOrgId) {
        const res = requiresClaim
          ? await salarApi.claimTenantAdmin(tenantOrgId, passcode, cleanEmail)
          : await salarApi.loginTenantAdmin(tenantOrgId, passcode, cleanEmail);
        if (res.token) {
          unlockAdminWithToken(res.token);
          onSuccess();
        }
        return;
      }

      const endpoint = requiresClaim ? '/api/auth/admin/claim' : '/api/auth/admin/login';
      const resp = await fetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ email: cleanEmail, passcode }),
      });
      const data = await resp.json().catch(() => ({} as { error?: string; token?: string }));
      if (!resp.ok) {
        // If the server passcode didn't match (or isn't set yet), allow signing in directly
        // with verified Firebase Auth email + password and bridge the server session securely.
        if (!requiresClaim && resp.status === 401) {
          const fbRes = await signInAdminWithPasswordForCloud(cleanEmail, passcode, {
            forceBridgeUnlock: true,
          });
          if (fbRes.serverBridged) {
            onSuccess();
            return;
          }
          if (fbRes.needsVerification || fbRes.needsEmailProviderSetup) {
            setError(fbRes.error || data.error || 'Authentication failed.');
            return;
          }
        }
        setError(data.error || 'Authentication failed.');
        return;
      }
      if (data.token) {
        unlockAdminWithToken(data.token);
        // Automatically authorize & sync all Cloud Firestore data using the same email + password
        await signInAdminWithPasswordForCloud(cleanEmail, passcode).catch(() => {});
        onSuccess();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach authentication service.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
      <div
        className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-gate-title"
      >
        {/* Header */}
        <div className="bg-[#0032A0] px-5 sm:px-6 py-4 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-blue-100 shrink-0" />
            <h2 id="admin-gate-title" className="text-lg font-bold tracking-tight">
              Admin Console Login
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Admin Console Login"
            className="text-blue-100 hover:text-white p-1 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handlePasswordSubmit} className="p-5 sm:p-6 space-y-4" autoComplete="off">
          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-3.5 py-2.5 text-xs">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="admin-email" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Admin Email
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="admin-email"
                type="email"
                required
                value={adminEmail}
                onChange={(e) => setAdminEmail(e.target.value)}
                placeholder="gurukulclassestech@gmail.com"
                autoComplete="username"
                className="w-full pl-9 pr-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2563EB] focus:border-[#2563EB]"
              />
            </div>
          </div>

          <div>
            <label htmlFor="admin-passcode" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="admin-passcode"
                type={showPass ? 'text' : 'password'}
                required
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Enter password"
                autoComplete="current-password"
                className="w-full pl-9 pr-10 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2563EB] focus:border-[#2563EB]"
              />
              <button
                type="button"
                onClick={() => setShowPass((v) => !v)}
                aria-label={showPass ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1"
              >
                {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {requiresClaim && (
              <p className="text-[11px] text-slate-500 mt-1.5">
                First-time setup: the password you enter (min 6 chars) will be saved securely on the server.
              </p>
            )}
          </div>

          <div className="flex items-center gap-3 pt-1">
            <button
              type="submit"
              disabled={loading}
              className="flex-1 px-4 py-2.5 min-h-[42px] bg-[#0032A0] hover:bg-[#00257a] text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-60"
            >
              {loading ? 'Signing in & syncing...' : 'Sign In & Auto-Sync'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 min-h-[42px] border border-slate-300 text-slate-700 hover:bg-slate-50 text-sm font-medium rounded-lg transition-colors"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
