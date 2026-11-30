import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Award,
  BarChart3,
  CheckCircle2,
  Download,
  ExternalLink,
  GraduationCap,
  Printer,
  ShieldCheck,
  Target,
  Trophy,
} from 'lucide-react';
import { generateStudentResultPdf } from '../lib/resultPdf';
import { MathText } from './MathText';
import type { ExamAttempt } from '../types/portal';

interface PublicParentResultViewProps {
  shareId: string;
  shareToken: string;
  orgId?: string;
  portalSlug?: string;
  onOpenPortal: () => void;
}

interface PublicResultResponse {
  ok: boolean;
  error?: string;
  orgId?: string;
  portalSlug?: string;
  institute?: {
    instituteName: string;
    tagline?: string;
    logoUrl?: string;
    address?: string;
    phone?: string;
    whatsapp?: string;
    email?: string;
  };
  rank?: number;
  totalCandidates?: number;
  examTarget?: string;
  examSubject?: string;
  attempt?: ExamAttempt;
}

export const PublicParentResultView: React.FC<PublicParentResultViewProps> = ({
  shareId,
  shareToken,
  orgId,
  portalSlug,
  onOpenPortal,
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState<PublicResultResponse | null>(null);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');

    const params = new URLSearchParams();
    params.set('id', shareId);
    params.set('t', shareToken);
    if (orgId) params.set('orgId', orgId);
    if (portalSlug) params.set('slug', portalSlug);

    fetch(`/api/public/cbt/result?${params.toString()}`, {
      cache: 'no-store',
    })
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as PublicResultResponse;
        if (!res.ok || !json.ok || !json.attempt) {
          throw new Error(json.error || 'Unable to load shared student scorecard.');
        }
        return json;
      })
      .then((json) => {
        if (!active) return;
        setData(json);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load shared student scorecard.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [shareId, shareToken, orgId, portalSlug]);

  const handleDownloadPdf = () => {
    if (!data?.attempt) return;
    setDownloading(true);
    try {
      generateStudentResultPdf({
        attempt: data.attempt,
        instituteName: data.institute?.instituteName || 'Examination Portal',
        rank: data.rank,
        totalCandidates: data.totalCandidates,
        examTarget: data.examTarget,
        examSubject: data.examSubject,
        includeQuestions: true,
      });
    } finally {
      setDownloading(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="bg-white border border-[#E2E8F0] rounded-xl px-6 py-4 text-xs font-mono text-slate-600">
          Loading Official Student Result Card...
        </div>
      </div>
    );
  }

  if (error || !data?.attempt) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-[#E2E8F0] rounded-2xl p-7 text-center space-y-4">
          <div className="w-12 h-12 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h1 className="font-display font-bold text-lg text-[#0F172A]">Result Link Unavailable</h1>
          <p className="text-xs text-slate-600 leading-relaxed">
            {error || 'This result card link is invalid, hidden, or has expired.'}
          </p>
          <button
            type="button"
            onClick={onOpenPortal}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a]"
          >
            Open Examination Portal
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  const attempt = data.attempt;
  const instituteName = data.institute?.instituteName || 'Examination Portal';
  const finalScore = attempt.finalScore ?? attempt.autoScore ?? 0;
  const totalMarks = attempt.totalMarks || 0;
  const percentage =
    attempt.percentage ?? (totalMarks > 0 ? Math.max(0, Math.round((finalScore / totalMarks) * 100)) : 0);
  const accuracy = attempt.accuracy ?? 0;
  const qResults = attempt.questionResults || [];

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col">
      {/* Institute Top Bar */}
      <header className="bg-[#0032A0] text-white shadow-sm print:bg-white print:text-[#0F172A] print:border-b print:border-slate-300">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            {data.institute?.logoUrl ? (
              <img
                src={data.institute.logoUrl}
                alt={instituteName}
                referrerPolicy="no-referrer"
                className="w-11 h-11 rounded-xl object-cover bg-white p-0.5 shrink-0"
              />
            ) : (
              <div className="w-11 h-11 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
                <GraduationCap className="w-6 h-6 text-white" />
              </div>
            )}
            <div className="min-w-0">
              <p className="font-display font-bold text-base sm:text-lg tracking-tight truncate">
                {instituteName}
              </p>
              <p className="text-[11px] font-mono text-blue-100 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                Verified Official Parent &amp; Student Scorecard
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <button
              type="button"
              onClick={handleDownloadPdf}
              disabled={downloading}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-emerald-500 hover:bg-emerald-600 text-white rounded-lg shadow-sm"
            >
              <Download className="w-3.5 h-3.5" />
              {downloading ? 'Preparing PDF...' : 'Download Official PDF'}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-white/15 hover:bg-white/25 text-white rounded-lg border border-white/20"
            >
              <Printer className="w-3.5 h-3.5" />
              Print
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Student Summary Card */}
        <section className="bg-white border border-[#E2E8F0] rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-100 pb-4">
            <div className="space-y-1">
              <span className="inline-block px-2.5 py-0.5 rounded bg-blue-50 border border-blue-200 text-[#0032A0] font-mono text-[11px] font-bold">
                {attempt.examCode || 'CBT'} {data.examTarget ? `· ${data.examTarget}` : ''}
              </span>
              <h1 className="font-display font-bold text-xl sm:text-2xl text-[#0F172A]">
                {attempt.studentName}
              </h1>
              <p className="text-xs font-mono text-slate-500">
                Roll No: <strong className="text-slate-700">{attempt.rollNumber || attempt.studentUid.slice(0, 10)}</strong> ·{' '}
                Class: <strong className="text-slate-700">{attempt.classLevel || 'Student'}</strong>
              </p>
            </div>
            <div className="sm:text-right space-y-1">
              <p className="text-sm font-semibold text-[#0F172A]">{attempt.examTitle}</p>
              <p className="text-xs font-mono text-slate-500">
                Submitted:{' '}
                {attempt.submittedAt
                  ? new Date(attempt.submittedAt).toLocaleString('en-IN', {
                      day: '2-digit',
                      month: 'short',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : 'Completed'}
              </p>
              {data.rank && (
                <p className="inline-flex items-center gap-1 text-xs font-mono font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded">
                  <Trophy className="w-3.5 h-3.5" />
                  Exam Rank #{data.rank}
                  {data.totalCandidates ? ` of ${data.totalCandidates}` : ''}
                </p>
              )}
            </div>
          </div>

          {/* 4 KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-3.5">
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 mb-1">
                <span>FINAL SCORE</span>
                <Award className="w-4 h-4 text-[#0032A0]" />
              </div>
              <p className="font-mono text-xl sm:text-2xl font-bold text-[#0032A0] tabular-nums">
                {finalScore} <span className="text-xs font-normal text-slate-500">/ {totalMarks}</span>
              </p>
            </div>
            <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3.5">
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 mb-1">
                <span>PERCENTAGE</span>
                <BarChart3 className="w-4 h-4 text-emerald-600" />
              </div>
              <p className="font-mono text-xl sm:text-2xl font-bold text-emerald-700 tabular-nums">
                {percentage}%
              </p>
            </div>
            <div className="bg-slate-50 border border-[#E2E8F0] rounded-xl p-3.5">
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 mb-1">
                <span>ACCURACY</span>
                <Target className="w-4 h-4 text-[#2563EB]" />
              </div>
              <p className="font-mono text-xl sm:text-2xl font-bold text-[#0F172A] tabular-nums">
                {accuracy}%
              </p>
            </div>
            <div className="bg-slate-50 border border-[#E2E8F0] rounded-xl p-3.5">
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 mb-1">
                <span>C / I / SKIP</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              </div>
              <p className="font-mono text-lg sm:text-xl font-bold text-[#0F172A] tabular-nums">
                {attempt.correctCount ?? 0} / {attempt.incorrectCount ?? 0} / {attempt.unattemptedCount ?? 0}
              </p>
            </div>
          </div>
        </section>

        {/* Question-wise Breakdown */}
        {qResults.length > 0 && (
          <section className="bg-white border border-[#E2E8F0] rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-display font-bold text-base text-[#0F172A]">
                Question-by-Question Performance ({qResults.length})
              </h2>
              <button
                type="button"
                onClick={handleDownloadPdf}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0032A0] hover:underline print:hidden"
              >
                <Download className="w-3.5 h-3.5" />
                Save PDF Copy
              </button>
            </div>

            <div className="space-y-3">
              {qResults.map((qr, idx) => (
                <div key={qr.questionId || idx} className="border border-[#E2E8F0] rounded-xl p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs font-mono">
                    <span className="font-bold text-[#0032A0]">
                      Q{idx + 1} · {qr.questionType}
                    </span>
                    <span
                      className={`font-semibold ${
                        qr.status === 'CORRECT'
                          ? 'text-emerald-700'
                          : qr.status === 'INCORRECT'
                          ? 'text-red-600'
                          : qr.status === 'OVERRIDDEN'
                          ? 'text-[#0032A0]'
                          : 'text-slate-500'
                      }`}
                    >
                      {qr.status} ({qr.marksAwarded > 0 ? `+${qr.marksAwarded}` : qr.marksAwarded}/{qr.maxMarks})
                    </span>
                  </div>
                  <div className="text-sm text-[#0F172A]">
                    <MathText text={qr.questionText || qr.title || `Question ${idx + 1}`} />
                  </div>
                  <div className="flex flex-wrap gap-4 text-xs font-mono pt-1 text-slate-600">
                    <span>
                      Student Response: <strong className="text-[#0F172A]">{qr.candidateAnswer || 'Unattempted'}</strong>
                    </span>
                    <span>
                      Official Key: <strong className="text-emerald-700">{qr.officialAnswer || '—'}</strong>
                    </span>
                  </div>
                  {qr.comment && (
                    <p className="text-xs text-[#0032A0] bg-blue-50 rounded px-2.5 py-1.5">
                      Evaluator note: {qr.comment}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Footer */}
        <footer className="text-center text-[11px] text-slate-500 py-4 space-y-2">
          <p>
            Issued by <strong>{instituteName}</strong>
            {data.institute?.phone ? ` · Helpline: ${data.institute.phone}` : ''}
          </p>
          <button
            type="button"
            onClick={onOpenPortal}
            className="inline-flex items-center gap-1 text-xs font-semibold text-[#0032A0] hover:underline print:hidden"
          >
            Visit Institute Portal
            <ExternalLink className="w-3 h-3" />
          </button>
        </footer>
      </main>
    </div>
  );
};
