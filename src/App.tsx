/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { collection, doc, getDoc, getDocs, query, where } from './lib/tenantDb';
import { Clock, FileText, Play, RefreshCw, ShieldAlert } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { db } from './lib/firebase';
import { salarApi } from './lib/salarApi';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PublicPortal } from './components/PublicPortal';
import type { AdminModule, Exam, StudentModule } from './types/portal';

const DirectCbtEntry = lazy(() => import('./components/DirectCbtEntry').then((m) => ({ default: m.DirectCbtEntry })));
const PublicParentResultView = lazy(() =>
  import('./components/PublicParentResultView').then((m) => ({ default: m.PublicParentResultView }))
);
const AdminGateModal = lazy(() => import('./components/AdminGateModal').then((m) => ({ default: m.AdminGateModal })));
const CBTExamInterface = lazy(() =>
  import('./components/CBTExamInterface').then((m) => ({ default: m.CBTExamInterface }))
);
const AdminLayout = lazy(() => import('./components/admin/AdminLayout').then((m) => ({ default: m.AdminLayout })));
const DashboardView = lazy(() =>
  import('./components/admin/DashboardView').then((m) => ({ default: m.DashboardView }))
);
const StudentsView = lazy(() => import('./components/admin/StudentsView').then((m) => ({ default: m.StudentsView })));
const FacultyView = lazy(() => import('./components/admin/FacultyView').then((m) => ({ default: m.FacultyView })));
const BatchesView = lazy(() => import('./components/admin/BatchesView').then((m) => ({ default: m.BatchesView })));
const QuestionBankView = lazy(() =>
  import('./components/admin/QuestionBankView').then((m) => ({ default: m.QuestionBankView }))
);
const ExamsView = lazy(() => import('./components/admin/ExamsView').then((m) => ({ default: m.ExamsView })));
const AttendanceView = lazy(() =>
  import('./components/admin/AttendanceView').then((m) => ({ default: m.AttendanceView }))
);
const StudyMaterialView = lazy(() =>
  import('./components/admin/StudyMaterialView').then((m) => ({ default: m.StudyMaterialView }))
);
const NotificationsView = lazy(() =>
  import('./components/admin/NotificationsView').then((m) => ({ default: m.NotificationsView }))
);
const ResultsView = lazy(() => import('./components/admin/ResultsView').then((m) => ({ default: m.ResultsView })));
const EvaluationView = lazy(() =>
  import('./components/admin/EvaluationView').then((m) => ({ default: m.EvaluationView }))
);
const PaymentsView = lazy(() => import('./components/admin/PaymentsView').then((m) => ({ default: m.PaymentsView })));
const SubscriptionBillingView = lazy(() =>
  import('./components/admin/SubscriptionBillingView').then((m) => ({ default: m.SubscriptionBillingView }))
);
const CoursesView = lazy(() => import('./components/admin/CoursesView').then((m) => ({ default: m.CoursesView })));
const TestSeriesView = lazy(() =>
  import('./components/admin/TestSeriesView').then((m) => ({ default: m.TestSeriesView }))
);
const SettingsView = lazy(() => import('./components/admin/SettingsView').then((m) => ({ default: m.SettingsView })));

const StudentLayout = lazy(() =>
  import('./components/student/StudentLayout').then((m) => ({ default: m.StudentLayout }))
);
const StudentDashboardView = lazy(() =>
  import('./components/student/StudentDashboardView').then((m) => ({ default: m.StudentDashboardView }))
);
const StudentExamsView = lazy(() =>
  import('./components/student/StudentExamsView').then((m) => ({ default: m.StudentExamsView }))
);
const StudentCoursesView = lazy(() =>
  import('./components/student/StudentCoursesView').then((m) => ({ default: m.StudentCoursesView }))
);
const StudentTestSeriesView = lazy(() =>
  import('./components/student/StudentTestSeriesView').then((m) => ({ default: m.StudentTestSeriesView }))
);
const StudentPurchasesView = lazy(() =>
  import('./components/student/StudentPurchasesView').then((m) => ({ default: m.StudentPurchasesView }))
);
const StudentProfileView = lazy(() =>
  import('./components/student/StudentProfileView').then((m) => ({ default: m.StudentProfileView }))
);

const OwnerLoginView = lazy(() =>
  import('./components/owner/OwnerLoginView').then((m) => ({ default: m.OwnerLoginView }))
);
const OwnerDashboardShell = lazy(() =>
  import('./components/owner/OwnerDashboardShell').then((m) => ({ default: m.OwnerDashboardShell }))
);
const ClientManualPayView = lazy(() =>
  import('./components/owner/ClientManualPayView').then((m) => ({ default: m.ClientManualPayView }))
);

const RouteLoadingFallback: React.FC<{ label?: string }> = ({ label = 'Loading module...' }) => (
  <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
    <div className="bg-white border border-[#E2E8F0] rounded-xl px-6 py-4 text-xs font-mono text-slate-600">
      {label}
    </div>
  </div>
);

function normalizePath(pathname: string): string {
  const clean = pathname.replace(/\/+$/, '');
  return clean || '/';
}

const PortalShell: React.FC = () => {
  const { authReady, role, isAdminUnlocked, firebaseUser, settings, tenantContext, refreshTenantContext, isIsolatedTenant, tenantNotFound } = useAuth();
  const [pathname, setPathname] = useState<string>(() => normalizePath(window.location.pathname));
  const [ownerAuthChecked, setOwnerAuthChecked] = useState(false);
  const [ownerAuthenticated, setOwnerAuthenticated] = useState(false);

  const [adminGateOpen, setAdminGateOpen] = useState(false);
  const [adminModule, setAdminModule] = useState<AdminModule>('dashboard');
  const [studentModule, setStudentModule] = useState<StudentModule>('dashboard');
  const [activeCbtExam, setActiveCbtExam] = useState<Exam | null>(null);
  const [overviewExam, setOverviewExam] = useState<Exam | null>(null);

  const navigateTo = useCallback((targetPath: string, replace = false) => {
    const normalized = normalizePath(targetPath);
    if (replace) {
      window.history.replaceState({}, '', targetPath);
    } else {
      window.history.pushState({}, '', targetPath);
    }
    setPathname(normalized);
    window.dispatchEvent(new Event('salar-route-change'));
  }, []);

  // Listen to browser back/forward SPA history and programmatic route redirects
  useEffect(() => {
    const handlePop = () => {
      setPathname(normalizePath(window.location.pathname));
    };
    window.addEventListener('popstate', handlePop);
    window.addEventListener('salar-route-change', handlePop);
    return () => {
      window.removeEventListener('popstate', handlePop);
      window.removeEventListener('salar-route-change', handlePop);
    };
  }, []);

  // Verify Owner session whenever navigating to /owner or /owner/dashboard
  const isOwnerRoute = pathname === '/owner' || pathname === '/owner/dashboard';

  useEffect(() => {
    if (!isOwnerRoute) return;
    if (ownerAuthenticated && pathname === '/owner/dashboard') {
      setOwnerAuthChecked(true);
      return;
    }
    let active = true;
    setOwnerAuthChecked(false);
    salarApi
      .getSession()
      .then((res) => {
        if (!active) return;
        const authed = Boolean(res.authenticated);
        setOwnerAuthenticated(authed);
        setOwnerAuthChecked(true);
        if (authed && pathname === '/owner') {
          navigateTo('/owner/dashboard', true);
        } else if (!authed && pathname === '/owner/dashboard') {
          navigateTo('/owner', true);
        }
      })
      .catch(() => {
        if (!active) return;
        setOwnerAuthenticated(false);
        setOwnerAuthChecked(true);
        if (pathname === '/owner/dashboard') {
          navigateTo('/owner', true);
        }
      });
    return () => {
      active = false;
    };
  }, [isOwnerRoute, pathname, ownerAuthenticated, navigateTo]);

  // Support direct ?cbt=<code> or ?exam=<id> (with optional ?view=overview) after student login
  useEffect(() => {
    if (isOwnerRoute || !authReady || !firebaseUser || role !== 'STUDENT') return;
    const params = new URLSearchParams(window.location.search);
    const examId = params.get('exam');
    const cbtCode = params.get('cbt');
    const viewMode = params.get('view');
    if (!examId && !cbtCode) return;

    let active = true;

    const openResolvedExam = (resolved: Exam | null) => {
      if (!active || !resolved || resolved.status !== 'LIVE') return;
      if (viewMode === 'overview') {
        setOverviewExam(resolved);
      } else {
        setActiveCbtExam(resolved);
      }
    };

    if (examId && /^[a-zA-Z0-9_-]{1,128}$/.test(examId)) {
      getDoc(doc(db, 'exams', examId))
        .then((snap) => {
          if (!snap.exists()) return;
          openResolvedExam({ id: snap.id, ...(snap.data() as Omit<Exam, 'id'>) });
        })
        .catch(() => {});
    } else if (cbtCode) {
      const normalized = cbtCode.trim().toUpperCase();
      getDocs(query(collection(db, 'exams'), where('status', '==', 'LIVE')))
        .then((snap) => {
          const found = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<Exam, 'id'>) }))
            .find((ex) => ex.code.trim().toUpperCase() === normalized || ex.id === cbtCode.trim());
          openResolvedExam(found || null);
        })
        .catch(() => {});
    }

    return () => {
      active = false;
    };
  }, [isOwnerRoute, authReady, firebaseUser, role]);

  const paySlugMatch = pathname.match(/^\/p\/([^/]+)\/pay$/i);
  const isPayRoute = pathname === '/pay' || Boolean(paySlugMatch);
  const resultSearchParams = new URLSearchParams(window.location.search);
  const sharedResultId = resultSearchParams.get('result')?.trim() || '';
  const sharedResultToken = resultSearchParams.get('t')?.trim() || '';
  const sharedOrgParam = resultSearchParams.get('org')?.trim() || resultSearchParams.get('orgId')?.trim() || '';
  const slugRouteMatch = pathname.match(/^\/p\/([^/]+)/i);
  const activeSlugParam = slugRouteMatch?.[1] ? decodeURIComponent(slugRouteMatch[1]) : undefined;
  const isSharedResultRoute = !isOwnerRoute && !isPayRoute && Boolean(sharedResultId && sharedResultToken);

  // Dynamically reflect active Client Institute or Owner Console in browser tab title, meta tags & favicon
  useEffect(() => {
    const activeName =
      (isIsolatedTenant ? tenantContext?.instituteName || settings.instituteName : settings.instituteName) ||
      'Examination Portal';

    let nextTitle = `${activeName} | Online Examination & Learning Portal`;
    let nextDesc = `Computer-Based Test (CBT), Question Bank, Courses, and Academic Management Portal for ${activeName}.`;

    if (isOwnerRoute) {
      nextTitle = 'SALAR Tech | Platform Owner Governance Console';
      nextDesc = 'Multi-tenant SaaS client, license, domain, and examination infrastructure console.';
    } else if (isPayRoute) {
      nextTitle = isIsolatedTenant ? `${activeName} | Subscription Payment` : 'Subscription Payment | SALAR Tech';
    } else if (tenantNotFound) {
      nextTitle = 'Portal Not Found | SALAR Tech';
    } else if (tenantContext?.found && tenantContext.accessBlocked) {
      nextTitle = `${activeName} | Portal Suspended`;
    } else if (!authReady && (pathname.startsWith('/p/') || pathname === '/test')) {
      nextTitle = tenantContext?.instituteName
        ? `${tenantContext.instituteName} | Online Examination & Learning Portal`
        : 'Loading Client Portal | SALAR Tech';
    } else if (role === 'SUPER_ADMIN' || isAdminUnlocked) {
      nextTitle = `Admin Console | ${activeName}`;
    } else if (role === 'STUDENT' && firebaseUser) {
      nextTitle = activeCbtExam ? `${activeCbtExam.title} | ${activeName}` : `Student Portal | ${activeName}`;
    } else if (!isIsolatedTenant && tenantContext?.organizationId === 'SALAR-ORG-00001') {
      nextTitle = `${activeName} | Online Test & Academic Portal`;
    }

    document.title = nextTitle;

    const updateMeta = (selector: string, content: string) => {
      const el = document.querySelector(selector);
      if (el) el.setAttribute('content', content);
    };
    updateMeta('meta[name="description"]', nextDesc);
    updateMeta('meta[property="og:title"]', nextTitle);
    updateMeta('meta[property="og:description"]', nextDesc);

    const salarIconDataUri =
      "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48' fill='none'%3E%3Crect width='48' height='48' rx='10' fill='%23080808'/%3E%3Cpath d='M5.5 27.2V16C5.5 10.201 10.201 5.5 16 5.5H32C37.799 5.5 42.5 10.201 42.5 16V16.8' stroke='%239BFF00' stroke-width='4.3'/%3E%3Cpath d='M42.5 20.8V32C42.5 37.799 37.799 42.5 32 42.5H16C10.201 42.5 5.5 37.799 5.5 32V31.2' stroke='%239BFF00' stroke-width='4.3'/%3E%3Cpath d='M32.5 15.8H20.8C18.149 15.8 16 17.636 16 19.9C16 22.164 18.149 24 20.8 24H27.2C29.851 24 32 25.836 32 28.1C32 30.364 29.851 32.2 27.2 32.2H15.5' stroke='%239BFF00' stroke-width='4.3'/%3E%3C/svg%3E";
    const customFavicon =
      settings.faviconUrl &&
      settings.faviconUrl !== '/assets/gurukul/favicon.png' &&
      settings.faviconUrl !== '/salar-icon.svg'
        ? settings.faviconUrl
        : '';
    const iconHref = isOwnerRoute
      ? salarIconDataUri
      : customFavicon || (isIsolatedTenant && settings.logoUrl ? settings.logoUrl : salarIconDataUri);
    if (iconHref) {
      document.querySelectorAll('link[rel*="icon"]').forEach((el) => el.remove());
      const iconEl = document.createElement('link');
      iconEl.rel = 'icon';
      if (iconHref.endsWith('.svg') || iconHref.startsWith('data:image/svg+xml')) {
        iconEl.type = 'image/svg+xml';
      }
      iconEl.href = iconHref;
      document.head.appendChild(iconEl);
    }
  }, [
    isOwnerRoute,
    isPayRoute,
    tenantNotFound,
    tenantContext,
    isIsolatedTenant,
    settings.instituteName,
    settings.faviconUrl,
    settings.logoUrl,
    authReady,
    pathname,
    role,
    isAdminUnlocked,
    firebaseUser,
    activeCbtExam,
  ]);

  // Client Manual Payment Submission Route (/pay?org=... or /p/:slug/pay)
  if (isPayRoute) {
    const backPath = paySlugMatch ? `/p/${paySlugMatch[1]}` : tenantContext?.portalPath || '/';
    return (
      <Suspense fallback={<RouteLoadingFallback label="Loading payment console..." />}>
        <ClientManualPayView onBackToPortal={(portalPath) => navigateTo(paySlugMatch ? `/p/${paySlugMatch[1]}` : portalPath || backPath)} />
      </Suspense>
    );
  }

  // -------------------------------------------------------------------------
  // SALAR TECH PLATFORM OWNER ROUTES (/owner & /owner/dashboard)
  // -------------------------------------------------------------------------
  if (isOwnerRoute) {
    if (!ownerAuthChecked) {
      return <RouteLoadingFallback label="Verifying SALAR Tech Owner Governance Session..." />;
    }

    if (ownerAuthenticated && pathname === '/owner/dashboard') {
      return (
        <Suspense fallback={<RouteLoadingFallback label="Loading SALAR Tech Owner Control Room..." />}>
          <OwnerDashboardShell
            onBackToClientPortal={() => navigateTo('/')}
            onSessionExpired={() => {
              setOwnerAuthenticated(false);
              navigateTo('/owner', true);
            }}
          />
        </Suspense>
      );
    }

    return (
      <Suspense fallback={<RouteLoadingFallback label="Loading Owner Sign-In..." />}>
        <OwnerLoginView
          onBackToClientPortal={() => navigateTo('/')}
          onAuthenticated={() => {
            setOwnerAuthenticated(true);
            navigateTo('/owner/dashboard');
          }}
        />
      </Suspense>
    );
  }

  // Unknown /p/:slug or ?org= client link
  if (tenantNotFound) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-[#E2E8F0] rounded-xl p-7 text-center space-y-4">
          <div className="w-12 h-12 rounded-xl bg-slate-100 border border-[#E2E8F0] text-slate-700 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <h1 className="font-display font-bold text-lg text-[#0F172A]">Portal Not Found</h1>
          <p className="text-xs text-slate-600 leading-relaxed">
            This client portal link is unavailable or has been archived. Please verify the institute URL.
          </p>
          <div className="flex items-center justify-center pt-2">
            <button
              type="button"
              onClick={() => navigateTo('/')}
              className="px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a]"
            >
              Return to Main Portal
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Enforce license/organization suspension lockout on client portal routes (no Owner portal link shown)
  if (tenantContext?.found && tenantContext.accessBlocked) {
    const portalHome = tenantContext.portalPath || '/';
    const payPath = tenantContext.isDefaultRoot
      ? `/pay?org=${encodeURIComponent(tenantContext.organizationId || '')}`
      : `${portalHome}/pay`;
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-[#E2E8F0] rounded-xl p-7 text-center space-y-4">
          <div className="w-12 h-12 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <h1 className="font-display font-bold text-lg text-[#0F172A]">Portal Access Restricted</h1>
          <p className="text-xs text-slate-600 leading-relaxed">{tenantContext.blockReason}</p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => void refreshTenantContext()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#0032A0]" />
              Re-check Portal Status
            </button>
            <button
              type="button"
              onClick={() => navigateTo(payPath)}
              className="px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a]"
            >
              Submit Payment / Support
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Public Parent / Student Result Share Link (?result=...&t=...)
  if (isSharedResultRoute) {
    const portalHome = tenantContext?.portalPath || (activeSlugParam ? `/p/${activeSlugParam}` : '/');
    return (
      <Suspense fallback={<RouteLoadingFallback label="Loading Scorecard..." />}>
        <PublicParentResultView
          shareId={sharedResultId}
          shareToken={sharedResultToken}
          orgId={sharedOrgParam || tenantContext?.organizationId}
          portalSlug={activeSlugParam || tenantContext?.portalSlug}
          onOpenPortal={() => navigateTo(portalHome)}
        />
      </Suspense>
    );
  }

  if (!authReady) {
    return (
      <RouteLoadingFallback label={`Initializing ${tenantContext?.instituteName || 'Examination'} Portal...`} />
    );
  }

  // Admin Console (SUPER_ADMIN or unlocked via Secure Faculty Gate)
  if (role === 'SUPER_ADMIN' || isAdminUnlocked) {
    return (
      <Suspense fallback={<RouteLoadingFallback label="Loading Admin Console..." />}>
        <AdminLayout activeModule={adminModule} onSelectModule={setAdminModule}>
          <Suspense
            fallback={
              <div className="bg-white border border-[#E2E8F0] rounded-xl px-6 py-8 text-xs font-mono text-slate-500">
                Loading admin module...
              </div>
            }
          >
            <React.Fragment key={firebaseUser?.uid || 'passcode'}>
              {adminModule === 'dashboard' && <DashboardView onNavigate={setAdminModule} />}
              {adminModule === 'students' && <StudentsView />}
              {adminModule === 'faculty' && <FacultyView />}
              {adminModule === 'batches' && <BatchesView />}
              {adminModule === 'question-bank' && <QuestionBankView />}
              {adminModule === 'exams' && <ExamsView />}
              {adminModule === 'attendance' && <AttendanceView />}
              {adminModule === 'study-material' && <StudyMaterialView />}
              {adminModule === 'notifications' && <NotificationsView />}
              {adminModule === 'results' && <ResultsView />}
              {adminModule === 'evaluation' && <EvaluationView />}
              {adminModule === 'payments' && <PaymentsView />}
              {adminModule === 'subscription' && <SubscriptionBillingView />}
              {adminModule === 'courses' && <CoursesView />}
              {adminModule === 'test-series' && <TestSeriesView />}
              {adminModule === 'settings' && <SettingsView />}
            </React.Fragment>
          </Suspense>
        </AdminLayout>
      </Suspense>
    );
  }

  // Student Portal + CBT Examination Engine
  if (role === 'STUDENT' && firebaseUser) {
    if (activeCbtExam) {
      return (
        <Suspense fallback={<RouteLoadingFallback label="Launching CBT Examination Engine..." />}>
          <CBTExamInterface
            exam={activeCbtExam}
            onExit={() => {
              setActiveCbtExam(null);
              setOverviewExam(null);
              if (window.location.search.includes('exam=') || window.location.search.includes('cbt=')) {
                window.history.replaceState({}, '', window.location.pathname);
              }
            }}
          />
        </Suspense>
      );
    }

    if (overviewExam) {
      return (
        <Suspense fallback={<RouteLoadingFallback label="Loading Student Portal..." />}>
          <StudentLayout activeModule={studentModule} onSelectModule={setStudentModule}>
          <div className="max-w-2xl mx-auto bg-white border border-[#E2E8F0] rounded-xl p-6 sm:p-8 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
              <span className="px-2.5 py-1 bg-blue-50 border border-blue-200 rounded font-bold text-[#0032A0]">
                {overviewExam.code}
              </span>
              <span className="text-slate-500">
                {overviewExam.classLevel} · {overviewExam.examTag || overviewExam.target}
              </span>
            </div>
            <div>
              <h1 className="font-display text-2xl font-bold text-[#0F172A]">{overviewExam.title}</h1>
              <p className="text-sm text-slate-600 mt-1">
                {overviewExam.subject || 'Examination Paper'} · {settings.instituteName}
              </p>
            </div>
            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="p-3 bg-slate-50 border border-[#E2E8F0] rounded-lg">
                <p className="text-[11px] font-mono text-slate-500 uppercase">Duration</p>
                <p className="font-mono text-base font-bold text-[#0F172A] mt-0.5 tabular-nums">
                  {overviewExam.durationMinutes} mins
                </p>
              </div>
              <div className="p-3 bg-slate-50 border border-[#E2E8F0] rounded-lg">
                <p className="text-[11px] font-mono text-slate-500 uppercase">Questions</p>
                <p className="font-mono text-base font-bold text-[#0032A0] mt-0.5 tabular-nums">
                  {overviewExam.questionCount || 0}
                </p>
              </div>
              <div className="p-3 bg-slate-50 border border-[#E2E8F0] rounded-lg">
                <p className="text-[11px] font-mono text-slate-500 uppercase">Total Marks</p>
                <p className="font-mono text-base font-bold text-emerald-700 mt-0.5 tabular-nums">
                  {overviewExam.totalMarks}
                </p>
              </div>
            </div>
            {overviewExam.instructions && (
              <div className="p-4 bg-slate-50 border border-[#E2E8F0] rounded-lg text-xs text-slate-700 space-y-1.5">
                <p className="font-semibold text-[#0F172A] flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-[#0032A0]" />
                  Examination Instructions
                </p>
                <p className="leading-relaxed whitespace-pre-line">{overviewExam.instructions}</p>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => {
                  setOverviewExam(null);
                  window.history.replaceState({}, '', window.location.pathname);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 text-slate-700 rounded-lg"
              >
                <Clock className="w-3.5 h-3.5" />
                Back to Student Portal
              </button>
              <button
                type="button"
                onClick={() => setActiveCbtExam(overviewExam)}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg"
              >
                <Play className="w-4 h-4" />
                Start CBT Examination
              </button>
            </div>
          </div>
        </StudentLayout>
        </Suspense>
      );
    }

    return (
      <Suspense fallback={<RouteLoadingFallback label="Loading Student Portal..." />}>
        <StudentLayout activeModule={studentModule} onSelectModule={setStudentModule}>
          <Suspense
            fallback={
              <div className="bg-white border border-[#E2E8F0] rounded-xl px-6 py-8 text-xs font-mono text-slate-500">
                Loading student module...
              </div>
            }
          >
            {studentModule === 'dashboard' && (
              <StudentDashboardView onNavigate={setStudentModule} onLaunchExam={setActiveCbtExam} />
            )}
            {studentModule === 'exams' && <StudentExamsView onLaunchExam={setActiveCbtExam} />}
            {studentModule === 'courses' && <StudentCoursesView onLaunchExam={setActiveCbtExam} />}
            {studentModule === 'test-series' && <StudentTestSeriesView onLaunchExam={setActiveCbtExam} />}
            {studentModule === 'purchases' && <StudentPurchasesView />}
            {studentModule === 'profile' && <StudentProfileView />}
          </Suspense>
        </StudentLayout>
      </Suspense>
    );
  }

  const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const directCbtParam = searchParams?.get('cbt') || '';
  const directExamParam = searchParams?.get('exam') || '';
  const pendingExamCode = directCbtParam || directExamParam;

  if ((directCbtParam || directExamParam) && !isOwnerRoute) {
    return (
      <Suspense fallback={<RouteLoadingFallback label="Loading CBT Test Link..." />}>
        <DirectCbtEntry
          codeOrId={directCbtParam || directExamParam}
          isIdLookup={!directCbtParam && Boolean(directExamParam)}
          orgId={tenantContext?.organizationId}
          portalSlug={tenantContext?.portalSlug}
          fallbackInstituteName={
            isIsolatedTenant
              ? tenantContext?.instituteName || settings.instituteName
              : settings.instituteName
          }
          logoUrl={settings.logoUrl}
          onExitToPortal={() => {
            window.history.replaceState({}, '', window.location.pathname);
            window.dispatchEvent(new Event('salar-route-change'));
          }}
        />
      </Suspense>
    );
  }

  // Public Landing & Authentication Portal
  return (
    <>
      <PublicPortal
        onOpenAdminGate={() => setAdminGateOpen(true)}
        tenantInstituteName={tenantContext?.instituteName}
        tenantOrgId={tenantContext?.organizationId}
        pendingExamCode={pendingExamCode}
      />
      {adminGateOpen && (
        <Suspense fallback={null}>
          <AdminGateModal
            isOpen={adminGateOpen}
            onClose={() => setAdminGateOpen(false)}
            onSuccess={() => {
              setAdminGateOpen(false);
              setAdminModule('dashboard');
            }}
          />
        </Suspense>
      )}
    </>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <PortalShell />
      </AuthProvider>
    </ErrorBoundary>
  );
}
