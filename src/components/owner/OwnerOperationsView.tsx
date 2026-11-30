import React, { useEffect, useState } from 'react';
import {
  Bell,
  Check,
  CheckCheck,
  Download,
  FileText,
  LifeBuoy,
  MessageSquare,
  Save,
  Search,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { salarApi } from '../../lib/salarApi';
import type {
  OrganizationUser,
  OwnerBootstrapData,
  SupportTicket,
  SystemSettings,
} from '../../types/salar';

interface OwnerOperationsViewProps {
  mode: 'notifications' | 'audit-logs' | 'settings' | 'support' | 'user-access';
  data: OwnerBootstrapData;
  onRefresh: () => Promise<void>;
}

export const OwnerOperationsView: React.FC<OwnerOperationsViewProps> = ({
  mode,
  data,
  onRefresh,
}) => {
  const [auditSearch, setAuditSearch] = useState('');
  const [auditCategory, setAuditCategory] = useState<'ALL' | 'AUTH' | 'CLIENTS' | 'FAILED'>('ALL');
  const [settingsForm, setSettingsForm] = useState<SystemSettings>(data.systemSettings);

  // Notifications create form
  const [notifTitle, setNotifTitle] = useState('');
  const [notifMessage, setNotifMessage] = useState('');
  const [notifSeverity, setNotifSeverity] = useState<'INFO' | 'WARNING' | 'CRITICAL'>('INFO');

  // Support tickets state
  const [ticketFilter, setTicketFilter] = useState<'ALL' | SupportTicket['status']>('ALL');
  const [ticketSearch, setTicketSearch] = useState('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [statusDrafts, setStatusDrafts] = useState<Record<string, SupportTicket['status']>>({});

  // User access state
  const [userSearch, setUserSearch] = useState('');

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    setSettingsForm(data.systemSettings);
  }, [data.systemSettings]);

  const handleMarkRead = async (id: string) => {
    setBusy(true);
    try {
      await salarApi.markNotificationRead(id);
      await onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleMarkAllRead = async () => {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      await salarApi.markAllNotificationsRead();
      setMsg('Marked all platform notifications as read.');
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to mark notifications read.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateNotification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!notifTitle.trim() || !notifMessage.trim()) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      await salarApi.createOwnerNotification({
        title: notifTitle.trim(),
        message: notifMessage.trim(),
        severity: notifSeverity,
        category: 'SECURITY',
      });
      setNotifTitle('');
      setNotifMessage('');
      setMsg('Published platform owner alert.');
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to publish notification.');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateTicket = async (ticket: SupportTicket) => {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const nextStatus = statusDrafts[ticket.id] || ticket.status;
      const reply = replyDrafts[ticket.id] !== undefined ? replyDrafts[ticket.id] : ticket.ownerReply;
      await salarApi.updateSupportTicket(ticket.id, {
        status: nextStatus,
        ownerReply: reply,
      });
      setMsg(`Updated ticket ${ticket.id} (${nextStatus}).`);
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to update support ticket.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleUserStatus = async (
    user: OrganizationUser,
    nextStatus: 'ACTIVE' | 'SUSPENDED' | 'REVOKED'
  ) => {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      await salarApi.toggleOrgUserStatus(user.id, nextStatus);
      setMsg(`Updated user ${user.email} access status to ${nextStatus}.`);
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to update user access.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportAuditCsv = () => {
    const header = ['Timestamp', 'Actor', 'Action', 'ResourceType', 'ResourceID', 'IP', 'Status', 'Details'];
    const rows = data.auditLogs.map((l) => [
      l.timestamp,
      l.actor,
      l.action,
      l.resourceType,
      l.resourceId,
      l.ip,
      l.status,
      `"${(l.details || '').replace(/"/g, '""')}"`,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `salar-audit-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      await salarApi.updateSettings(settingsForm);
      setMsg('Platform governance settings & owner profile saved.');
      await onRefresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to update settings.');
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'support') {
    const tickets = (data.supportTickets || []).filter((t) => {
      if (ticketFilter !== 'ALL' && t.status !== ticketFilter) return false;
      const q = ticketSearch.trim().toLowerCase();
      if (!q) return true;
      return (
        t.subject.toLowerCase().includes(q) ||
        t.organizationName.toLowerCase().includes(q) ||
        t.submittedByEmail.toLowerCase().includes(q) ||
        t.message.toLowerCase().includes(q)
      );
    });

    return (
      <div className="space-y-5">
        {msg && <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">{msg}</div>}
        {err && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{err}</div>}

        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['ALL', 'OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setTicketFilter(st)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                  ticketFilter === st ? 'bg-[#0032A0] text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={ticketSearch}
              onChange={(e) => setTicketSearch(e.target.value)}
              placeholder="Search client ticket, subject..."
              className="w-full pl-9 pr-3 py-1.5 text-xs border border-[#E2E8F0] rounded-lg"
            />
          </div>
        </div>

        <div className="space-y-4">
          {tickets.length === 0 ? (
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-10 text-center text-xs text-slate-500">
              No client support tickets or billing inquiries match the filter.
            </div>
          ) : (
            tickets.map((t) => (
              <div key={t.id} className="bg-white border border-[#E2E8F0] rounded-xl p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                      <span className="font-bold text-[#0032A0]">{t.id}</span>
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700">{t.category}</span>
                      <span
                        className={`px-2 py-0.5 rounded font-semibold ${
                          t.priority === 'URGENT' || t.priority === 'HIGH'
                            ? 'bg-red-50 text-red-700'
                            : 'bg-blue-50 text-[#0032A0]'
                        }`}
                      >
                        {t.priority}
                      </span>
                      <span className="text-slate-400">{new Date(t.createdAt).toLocaleString()}</span>
                    </div>
                    <h3 className="font-display font-bold text-base text-[#0F172A] mt-1">{t.subject}</h3>
                    <p className="text-xs text-slate-500">
                      {t.organizationName} ({t.organizationId}) · From {t.submittedByName} ({t.submittedByEmail})
                    </p>
                  </div>
                  <select
                    value={statusDrafts[t.id] || t.status}
                    onChange={(e) =>
                      setStatusDrafts((prev) => ({
                        ...prev,
                        [t.id]: e.target.value as SupportTicket['status'],
                      }))
                    }
                    className="px-3 py-1.5 text-xs font-mono font-semibold border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    <option value="OPEN">OPEN</option>
                    <option value="IN_PROGRESS">IN_PROGRESS</option>
                    <option value="RESOLVED">RESOLVED</option>
                    <option value="CLOSED">CLOSED</option>
                  </select>
                </div>

                <p className="text-sm text-slate-700 bg-slate-50 border border-[#E2E8F0] rounded-lg p-3 whitespace-pre-line">
                  {t.message}
                </p>

                <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                  <div className="flex-1">
                    <label className="block text-xs font-semibold text-slate-700 mb-1 flex items-center gap-1.5">
                      <MessageSquare className="w-3.5 h-3.5 text-[#0032A0]" />
                      Owner Response (visible in Client Admin Console)
                    </label>
                    <input
                      type="text"
                      value={replyDrafts[t.id] !== undefined ? replyDrafts[t.id] : t.ownerReply || ''}
                      onChange={(e) =>
                        setReplyDrafts((prev) => ({ ...prev, [t.id]: e.target.value }))
                      }
                      placeholder="Write official response or billing resolution note..."
                      className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleUpdateTicket(t)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a] h-[38px]"
                  >
                    <LifeBuoy className="w-3.5 h-3.5" />
                    Save Reply &amp; Status
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    );
  }

  if (mode === 'user-access') {
    const q = userSearch.trim().toLowerCase();
    const orgUsers = (data.organizationUsers || []).filter((u) => {
      if (!q) return true;
      return (
        u.email.toLowerCase().includes(q) ||
        u.name.toLowerCase().includes(q) ||
        u.organizationId.toLowerCase().includes(q)
      );
    });
    const loginLogs = (data.clientLoginLogs || []).filter((ev) => {
      if (!q) return true;
      return (
        ev.userEmail.toLowerCase().includes(q) ||
        ev.organizationId.toLowerCase().includes(q) ||
        (ev.reason || '').toLowerCase().includes(q)
      );
    });

    return (
      <div className="space-y-6">
        {msg && <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">{msg}</div>}
        {err && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{err}</div>}

        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-[#0032A0]" />
            <h2 className="font-display font-bold text-sm text-[#0F172A]">
              Client Organization User Access &amp; Login Activity
            </h2>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
              placeholder="Search email, name, org ID..."
              className="w-full pl-9 pr-3 py-1.5 text-xs border border-[#E2E8F0] rounded-lg"
            />
          </div>
        </div>

        {/* Organization Users Table */}
        <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
            <h3 className="font-display font-bold text-sm text-[#0F172A]">
              Registered Organization Admins &amp; Accounts ({orgUsers.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-slate-50 text-[11px] font-mono text-slate-500 uppercase">
                  <th className="py-3 px-4">Account &amp; Email</th>
                  <th className="py-3 px-4">Organization</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Access Control</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orgUsers.map((u) => {
                  const org = data.organizations.find((o) => o.id === u.organizationId);
                  return (
                    <tr key={u.id}>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-xs text-[#0F172A]">{u.name}</p>
                        <p className="text-[11px] font-mono text-slate-500">{u.email}</p>
                      </td>
                      <td className="py-3 px-4 text-xs">
                        <p className="font-semibold text-[#0F172A]">{org?.instituteName || u.organizationId}</p>
                        <p className="text-[11px] font-mono text-[#0032A0]">{u.organizationId}</p>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600">{u.role}</td>
                      <td className="py-3 px-4">
                        <span
                          className={`text-[11px] font-mono px-2 py-0.5 rounded font-semibold ${
                            u.status === 'ACTIVE'
                              ? 'bg-emerald-50 text-emerald-700'
                              : u.status === 'SUSPENDED'
                              ? 'bg-amber-50 text-amber-800'
                              : 'bg-red-50 text-red-700'
                          }`}
                        >
                          {u.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {u.status !== 'ACTIVE' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleToggleUserStatus(u, 'ACTIVE')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-700"
                            >
                              <ShieldCheck className="w-3 h-3" />
                              Activate
                            </button>
                          )}
                          {u.status === 'ACTIVE' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleToggleUserStatus(u, 'SUSPENDED')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold border border-amber-200 text-amber-800 rounded hover:bg-amber-50"
                            >
                              <ShieldAlert className="w-3 h-3" />
                              Suspend
                            </button>
                          )}
                          {u.status !== 'REVOKED' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleToggleUserStatus(u, 'REVOKED')}
                              className="px-2.5 py-1 text-xs font-semibold border border-red-200 text-red-700 rounded hover:bg-red-50"
                            >
                              Revoke
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Client Login Events */}
        <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E2E8F0]">
            <h3 className="font-display font-bold text-sm text-[#0F172A]">
              Recent Client Portal Authentication Events ({loginLogs.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-slate-50 text-[11px] font-mono text-slate-500 uppercase">
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-4">Org &amp; Role</th>
                  <th className="py-3 px-4">User Email</th>
                  <th className="py-3 px-4">IP</th>
                  <th className="py-3 px-4">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loginLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-xs text-slate-500">
                      No client portal login events logged yet.
                    </td>
                  </tr>
                ) : (
                  loginLogs.slice(0, 80).map((ev) => (
                    <tr key={ev.id}>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {new Date(ev.timestamp).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-xs">
                        <span className="font-semibold text-[#0032A0]">{ev.organizationId}</span> · {ev.role}
                      </td>
                      <td className="py-2.5 px-4 text-xs text-[#0F172A]">{ev.userEmail}</td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-500">{ev.ip}</td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`text-[11px] font-mono px-2 py-0.5 rounded font-semibold ${
                            ev.status === 'SUCCESS'
                              ? 'bg-emerald-50 text-emerald-700'
                              : ev.status === 'BLOCKED'
                              ? 'bg-amber-50 text-amber-800'
                              : 'bg-red-50 text-red-700'
                          }`}
                        >
                          {ev.status}
                        </span>
                        {ev.reason && <p className="text-[11px] text-slate-500 mt-0.5">{ev.reason}</p>}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  if (mode === 'notifications') {
    const unread = data.notifications.filter((n) => !n.read).length;
    return (
      <div className="space-y-5">
        {msg && <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">{msg}</div>}
        {err && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{err}</div>}

        <form onSubmit={handleCreateNotification} className="bg-white border border-[#E2E8F0] rounded-xl p-5 space-y-3">
          <h3 className="font-display font-bold text-sm text-[#0F172A]">Log Governance Alert / Notification</h3>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Title *</label>
              <input
                type="text"
                required
                value={notifTitle}
                onChange={(e) => setNotifTitle(e.target.value)}
                placeholder="Alert headline"
                className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">Message *</label>
              <input
                type="text"
                required
                value={notifMessage}
                onChange={(e) => setNotifMessage(e.target.value)}
                placeholder="Operational note or billing alert"
                className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
              />
            </div>
            <div className="flex items-end gap-2">
              <select
                value={notifSeverity}
                onChange={(e) => setNotifSeverity(e.target.value as 'INFO' | 'WARNING' | 'CRITICAL')}
                className="px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
              >
                <option value="INFO">INFO</option>
                <option value="WARNING">WARNING</option>
                <option value="CRITICAL">CRITICAL</option>
              </select>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg h-[38px]"
              >
                <Send className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
          </div>
        </form>

        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] pb-3">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#0032A0]" />
              <h2 className="font-display font-bold text-base text-[#0F172A]">Platform Owner Notifications</h2>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-xs font-mono text-slate-500">{unread} Unread</span>
              {unread > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleMarkAllRead}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50"
                >
                  <CheckCheck className="w-3.5 h-3.5 text-emerald-600" />
                  Mark All Read
                </button>
              )}
            </div>
          </div>

          <div className="space-y-3">
            {data.notifications.map((n) => (
              <div
                key={n.id}
                className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  n.read ? 'bg-slate-50 border-[#E2E8F0]' : 'bg-white border-[#0032A0]'
                }`}
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded font-semibold ${
                        n.severity === 'CRITICAL'
                          ? 'bg-red-50 text-red-700'
                          : n.severity === 'WARNING'
                          ? 'bg-amber-50 text-amber-800'
                          : 'bg-blue-50 text-[#0032A0]'
                      }`}
                    >
                      {n.category} · {n.severity}
                    </span>
                    <span className="text-[11px] font-mono text-slate-400">
                      {new Date(n.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="font-semibold text-sm text-[#0F172A] mt-1">{n.title}</p>
                  <p className="text-xs text-slate-600 mt-0.5">{n.message}</p>
                </div>
                {!n.read && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleMarkRead(n.id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50 shrink-0"
                  >
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    Mark Read
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (mode === 'audit-logs') {
    const filtered = data.auditLogs.filter((l) => {
      if (auditCategory === 'AUTH') {
        const isAuth =
          l.action.includes('LOGIN') ||
          l.action.includes('OWNER_') ||
          l.action.includes('MFA') ||
          l.action.includes('SESSION') ||
          l.resourceType === 'OwnerSession' ||
          l.resourceType === 'OwnerUser';
        if (!isAuth) return false;
      } else if (auditCategory === 'CLIENTS') {
        const isClient =
          l.action.includes('ORG') ||
          l.action.includes('LICENSE') ||
          l.action.includes('DOMAIN') ||
          l.action.includes('ALLOCATION') ||
          l.action.includes('PAYMENT') ||
          l.action.includes('TRIAL') ||
          l.action.includes('SUBSCRIPTION');
        if (!isClient) return false;
      } else if (auditCategory === 'FAILED') {
        if (l.status === 'SUCCESS') return false;
      }
      const q = auditSearch.trim().toLowerCase();
      if (!q) return true;
      return (
        l.action.toLowerCase().includes(q) ||
        l.actor.toLowerCase().includes(q) ||
        l.resourceId.toLowerCase().includes(q) ||
        l.details.toLowerCase().includes(q) ||
        l.ip.toLowerCase().includes(q)
      );
    });

    return (
      <div className="space-y-4">
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
                placeholder="Filter audit logs by action, actor, resource, IP..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
              />
            </div>
            <button
              type="button"
              onClick={handleExportAuditCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50 self-start sm:self-auto"
            >
              <Download className="w-3.5 h-3.5 text-[#0032A0]" />
              Export CSV
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'ALL', label: 'All Logs' },
                { id: 'AUTH', label: 'Owner Logins & Auth' },
                { id: 'CLIENTS', label: 'Client, Trial, Sub & Billing Events' },
                { id: 'FAILED', label: 'Failed / Denied' },
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setAuditCategory(pill.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                  auditCategory === pill.id
                    ? 'bg-[#0032A0] text-white border-[#0032A0]'
                    : 'bg-slate-50 text-slate-600 border-[#E2E8F0] hover:bg-slate-100'
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center gap-2">
            <FileText className="w-4 h-4 text-[#0032A0]" />
            <h3 className="font-display font-bold text-sm text-[#0F172A]">
              Immutable Governance Audit Trail ({filtered.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-slate-50 text-[11px] font-mono text-slate-500 uppercase">
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-4">Actor &amp; IP</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-4">Details</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((l) => (
                  <tr key={l.id}>
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {new Date(l.timestamp).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs">
                      <p className="font-semibold text-[#0F172A]">{l.actor}</p>
                      <p className="text-[11px] text-slate-400">{l.ip}</p>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-[#0032A0]">
                      <p className="font-semibold">{l.action}</p>
                      <p className="text-[11px] text-slate-500">
                        {l.resourceType}: {l.resourceId}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">{l.details}</td>
                    <td className="py-3 px-4">
                      <span
                        className={`text-[11px] font-mono px-2 py-0.5 rounded font-semibold ${
                          l.status === 'SUCCESS'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-red-50 text-red-700'
                        }`}
                      >
                        {l.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  // mode === 'settings'
  return (
    <form onSubmit={handleSaveSettings} className="space-y-5">
      {msg && <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">{msg}</div>}
      {err && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{err}</div>}

      <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-2 border-b border-[#E2E8F0] pb-3">
          <Settings className="w-4 h-4 text-[#0032A0]" />
          <h2 className="font-display font-bold text-base text-[#0F172A]">
            Owner Profile, Taxation &amp; Governance Policies
          </h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Platform Brand Name</label>
            <input
              type="text"
              value={settingsForm.platformName}
              onChange={(e) => setSettingsForm({ ...settingsForm, platformName: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Owner Display Name</label>
            <input
              type="text"
              value={settingsForm.ownerDisplayName}
              onChange={(e) => setSettingsForm({ ...settingsForm, ownerDisplayName: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Owner Email</label>
            <input
              type="email"
              value={settingsForm.ownerEmail}
              onChange={(e) => setSettingsForm({ ...settingsForm, ownerEmail: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Support Email</label>
            <input
              type="email"
              value={settingsForm.supportEmail}
              onChange={(e) => setSettingsForm({ ...settingsForm, supportEmail: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">GST Number</label>
            <input
              type="text"
              value={settingsForm.gstNumber}
              onChange={(e) => setSettingsForm({ ...settingsForm, gstNumber: e.target.value })}
              className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Default GST %</label>
            <input
              type="number"
              value={settingsForm.defaultGstPercent}
              onChange={(e) => setSettingsForm({ ...settingsForm, defaultGstPercent: Number(e.target.value) })}
              className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">RPO Target (Minutes)</label>
            <input
              type="number"
              value={settingsForm.rpoTargetMinutes}
              onChange={(e) => setSettingsForm({ ...settingsForm, rpoTargetMinutes: Number(e.target.value) })}
              className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">RTO Target (Minutes)</label>
            <input
              type="number"
              value={settingsForm.rtoTargetMinutes}
              onChange={(e) => setSettingsForm({ ...settingsForm, rtoTargetMinutes: Number(e.target.value) })}
              className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Retention Days</label>
            <input
              type="number"
              value={settingsForm.retentionDays}
              onChange={(e) => setSettingsForm({ ...settingsForm, retentionDays: Number(e.target.value) })}
              className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Max Login Attempts</label>
            <input
              type="number"
              value={settingsForm.rateLimitMaxAttempts}
              onChange={(e) => setSettingsForm({ ...settingsForm, rateLimitMaxAttempts: Number(e.target.value) })}
              className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Session Timeout (Hours)</label>
            <input
              type="number"
              value={settingsForm.sessionTimeoutHours}
              onChange={(e) => setSettingsForm({ ...settingsForm, sessionTimeoutHours: Number(e.target.value) })}
              className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Active Payment Gateway</label>
            <select
              value={settingsForm.activePaymentGateway}
              onChange={(e) =>
                setSettingsForm({
                  ...settingsForm,
                  activePaymentGateway: e.target.value as SystemSettings['activePaymentGateway'],
                })
              }
              className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white"
            >
              <option value="MANUAL">MANUAL (Owner UPI / QR / Bank)</option>
              <option value="BANK_TRANSFER">BANK_TRANSFER (Manual Bank Receipt)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-6 pt-2 text-xs text-slate-700">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settingsForm.backupEncryptionEnabled}
              onChange={(e) =>
                setSettingsForm({ ...settingsForm, backupEncryptionEnabled: e.target.checked })
              }
            />
            Encrypt Backup Archives (AES-256-GCM)
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settingsForm.enforceMfaForSensitiveActions}
              onChange={(e) =>
                setSettingsForm({ ...settingsForm, enforceMfaForSensitiveActions: e.target.checked })
              }
            />
            Enforce MFA Policy for Owner Sign-In
          </label>
        </div>

        <div className="flex justify-end pt-3 border-t border-[#E2E8F0]">
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
          >
            <Save className="w-3.5 h-3.5" />
            Save Governance Settings
          </button>
        </div>
      </div>
    </form>
  );
};
