import React, { useEffect, useMemo, useState } from 'react';
import { collection, deleteDoc, doc, onSnapshot, updateDoc } from '../../lib/tenantDb';
import {
  AlertCircle,
  AlertTriangle,
  Award,
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  Link2,
  MessageCircle,
  RefreshCw,
  Search,
  Share2,
  Trash2,
  Trophy,
  X,
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { db } from '../../lib/firebase';
import { handleFirestoreError, OperationType } from '../../lib/firestoreError';
import { exportToCsv } from '../../lib/portalService';
import { generateStudentResultPdf } from '../../lib/resultPdf';
import { useAuth } from '../../context/AuthContext';
import {
  deleteServerAttempts,
  mergeExamAttempts,
  mergeStudentsList,
  publishServerAttempts,
  shareServerResult,
  updateServerAttempt,
  useAdminServerCbtSync,
} from '../../lib/cbtAdminSync';
import { MathText } from '../MathText';
import type { Exam, ExamAttempt, StudentProfile } from '../../types/portal';

function normalizeWhatsappDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  return digits;
}

export const ResultsView: React.FC = () => {
  const { tenantContext, isIsolatedTenant, firebaseUser, isCloudDeviceConnected, cloudSyncVersion, settings } = useAuth();
  const [firestoreAttempts, setFirestoreAttempts] = useState<ExamAttempt[]>([]);
  const [firestoreStudents, setFirestoreStudents] = useState<StudentProfile[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [firestoreLoaded, setFirestoreLoaded] = useState(false);

  const {
    serverAttempts,
    serverStudents,
    serverLoaded,
    serverError,
    refreshServerRecords,
  } = useAdminServerCbtSync(true, tenantContext?.organizationId);

  const attempts = useMemo(
    () => mergeExamAttempts(firestoreAttempts, serverAttempts),
    [firestoreAttempts, serverAttempts]
  );

  const students = useMemo(
    () => mergeStudentsList(firestoreStudents, serverStudents),
    [firestoreStudents, serverStudents]
  );

  const loading = !firestoreLoaded && !serverLoaded;

  const [selectedExamId, setSelectedExamId] = useState('ALL');
  const [classFilter, setClassFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'SUBMITTED' | 'EVALUATED' | 'IN_PROGRESS'>('ALL');
  const [search, setSearch] = useState('');
  const [syncingNow, setSyncingNow] = useState(false);

  const [detailAttempt, setDetailAttempt] = useState<ExamAttempt | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Edit Result Details Modal state
  const [editAttempt, setEditAttempt] = useState<ExamAttempt | null>(null);
  const [editName, setEditName] = useState('');
  const [editRoll, setEditRoll] = useState('');
  const [editClass, setEditClass] = useState('');
  const [editStatus, setEditStatus] = useState<'IN_PROGRESS' | 'SUBMITTED' | 'EVALUATED'>('SUBMITTED');
  const [editScore, setEditScore] = useState('0');
  const [editTotalMarks, setEditTotalMarks] = useState('100');
  const [editPercentage, setEditPercentage] = useState('0');
  const [editAccuracy, setEditAccuracy] = useState('0');
  const [editCorrect, setEditCorrect] = useState('0');
  const [editIncorrect, setEditIncorrect] = useState('0');
  const [editUnattempted, setEditUnattempted] = useState('0');
  const [editAdjustment, setEditAdjustment] = useState('0');
  const [editPublished, setEditPublished] = useState(true);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState('');

  // Remove / Delete Result Confirmation Modal state
  const [deleteTargets, setDeleteTargets] = useState<ExamAttempt[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // Share Result with Parent (PDF + WhatsApp Link) Modal state
  const [shareAttempt, setShareAttempt] = useState<ExamAttempt | null>(null);
  const [sharePhone, setSharePhone] = useState('');
  const [includePdfQuestions, setIncludePdfQuestions] = useState(true);
  const [shareLoading, setShareLoading] = useState(false);
  const [shareError, setShareError] = useState('');
  const [shareUrl, setShareUrl] = useState('');
  const [copiedShare, setCopiedShare] = useState(false);
  const [pdfNotice, setPdfNotice] = useState('');

  useEffect(() => {
    const u1 = onSnapshot(
      collection(db, 'examAttempts'),
      (snap) => {
        setFirestoreAttempts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExamAttempt, 'id'>) })));
        setFirestoreLoaded(true);
      },
      () => setFirestoreLoaded(true)
    );
    const u2 = onSnapshot(
      collection(db, 'exams'),
      (snap) => {
        setExams(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Exam, 'id'>) })));
      },
      () => {}
    );
    const u3 = onSnapshot(
      collection(db, 'students'),
      (snap) => {
        setFirestoreStudents(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StudentProfile, 'id'>) })));
      },
      () => {}
    );
    return () => {
      u1();
      u2();
      u3();
    };
  }, [firebaseUser?.uid, isCloudDeviceConnected, cloudSyncVersion]);

  const examMap = useMemo(() => {
    const m = new Map<string, Exam>();
    exams.forEach((ex) => m.set(ex.id, ex));
    return m;
  }, [exams]);

  const examFilterOptions = useMemo(() => {
    const map = new Map<string, { id: string; code: string; title: string }>();
    exams.forEach((ex) => map.set(ex.id, { id: ex.id, code: ex.code, title: ex.title }));
    attempts.forEach((a) => {
      if (a.examId && !map.has(a.examId)) {
        map.set(a.examId, { id: a.examId, code: a.examCode || 'CBT', title: a.examTitle });
      }
    });
    return Array.from(map.values());
  }, [exams, attempts]);

  // Compute rank & cohort count per exam among submitted/evaluated attempts
  const { rankMap, cohortCountMap } = useMemo(() => {
    const map = new Map<string, number>();
    const counts = new Map<string, number>();
    const byExam = new Map<string, ExamAttempt[]>();
    attempts.forEach((a) => {
      if (a.status === 'IN_PROGRESS') return;
      const list = byExam.get(a.examId) || [];
      list.push(a);
      byExam.set(a.examId, list);
    });
    byExam.forEach((list, exId) => {
      counts.set(exId, list.length);
      const sorted = [...list].sort(
        (a, b) => (b.finalScore ?? b.autoScore ?? 0) - (a.finalScore ?? a.autoScore ?? 0)
      );
      sorted.forEach((att, idx) => {
        map.set(att.id, idx + 1);
      });
    });
    return { rankMap: map, cohortCountMap: counts };
  }, [attempts]);

  const resolveStudentPhone = (att: ExamAttempt): string => {
    const withMobile = att as ExamAttempt & { studentMobile?: string };
    if (withMobile.studentMobile) return withMobile.studentMobile;
    const match = students.find(
      (s) =>
        s.id === att.studentId ||
        s.id === att.studentUid ||
        (s.uid && s.uid === att.studentUid) ||
        (att.rollNumber && s.rollNumber && s.rollNumber === att.rollNumber)
    );
    return match?.whatsapp || match?.mobile || '';
  };

  const filteredAttempts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...attempts]
      .filter((a) => {
        if (selectedExamId !== 'ALL' && a.examId !== selectedExamId) return false;
        if (classFilter !== 'ALL' && a.classLevel !== classFilter) return false;
        if (statusFilter !== 'ALL' && a.status !== statusFilter) return false;
        if (!q) return true;
        return (
          a.studentName.toLowerCase().includes(q) ||
          (a.rollNumber || '').toLowerCase().includes(q) ||
          a.examTitle.toLowerCase().includes(q) ||
          (a.examCode || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (b.submittedAt || b.startedAt || '').localeCompare(a.submittedAt || a.startedAt || ''));
  }, [attempts, selectedExamId, classFilter, statusFilter, search]);

  const stats = useMemo(() => {
    const completed = filteredAttempts.filter((a) => a.status !== 'IN_PROGRESS');
    if (completed.length === 0) {
      return { total: filteredAttempts.length, completed: 0, avgPct: 0, topScore: 0 };
    }
    const avgPct =
      Math.round((completed.reduce((s, a) => s + Number(a.percentage || 0), 0) / completed.length) * 10) / 10;
    const topScore = Math.max(...completed.map((a) => Number(a.finalScore ?? a.autoScore ?? 0)));
    return { total: filteredAttempts.length, completed: completed.length, avgPct, topScore };
  }, [filteredAttempts]);

  const distributionData = useMemo(() => {
    const buckets = [
      { range: '0-20%', count: 0 },
      { range: '21-40%', count: 0 },
      { range: '41-60%', count: 0 },
      { range: '61-80%', count: 0 },
      { range: '81-100%', count: 0 },
    ];
    filteredAttempts
      .filter((a) => a.status !== 'IN_PROGRESS')
      .forEach((a) => {
        const pct = Math.max(0, Number(a.percentage || 0));
        if (pct <= 20) buckets[0].count += 1;
        else if (pct <= 40) buckets[1].count += 1;
        else if (pct <= 60) buckets[2].count += 1;
        else if (pct <= 80) buckets[3].count += 1;
        else buckets[4].count += 1;
      });
    return buckets;
  }, [filteredAttempts]);

  const handleManualSync = async () => {
    setSyncingNow(true);
    try {
      await refreshServerRecords();
    } finally {
      setSyncingNow(false);
    }
  };

  const togglePublishResult = async (att: ExamAttempt) => {
    setTogglingId(att.id);
    try {
      const nextVal = !(att.resultsPublished ?? true);
      if (isIsolatedTenant) {
        await updateDoc(doc(db, 'examAttempts', att.id), {
          resultsPublished: nextVal,
          updatedAt: new Date().toISOString(),
        });
      } else {
        let firestoreOk = false;
        if (firebaseUser && !att.id.startsWith('att_') && !att.id.startsWith('qj_')) {
          try {
            await updateDoc(doc(db, 'examAttempts', att.id), {
              resultsPublished: nextVal,
              updatedAt: new Date().toISOString(),
            });
            firestoreOk = true;
          } catch {
            // Fallback/Quick Join records may exist only in the server runtime store
          }
        }
        const serverOk = await publishServerAttempts({
          orgId: tenantContext?.organizationId,
          attempts: [att],
          resultsPublished: nextVal,
        });
        if (!firestoreOk && !serverOk) {
          throw new Error('Failed to update result visibility.');
        }
        await refreshServerRecords();
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `examAttempts/${att.id}`);
    } finally {
      setTogglingId(null);
    }
  };

  const handleBulkPublishExam = async (publish: boolean) => {
    const targets = filteredAttempts.filter((a) => a.status !== 'IN_PROGRESS');
    if (targets.length === 0) return;

    if (isIsolatedTenant) {
      for (const att of targets) {
        try {
          await updateDoc(doc(db, 'examAttempts', att.id), {
            resultsPublished: publish,
            updatedAt: new Date().toISOString(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `examAttempts/${att.id}`);
          break;
        }
      }
      return;
    }

    if (firebaseUser) {
      for (const att of targets) {
        if (att.id.startsWith('att_') || att.id.startsWith('qj_')) continue;
        try {
          await updateDoc(doc(db, 'examAttempts', att.id), {
            resultsPublished: publish,
            updatedAt: new Date().toISOString(),
          });
        } catch {
          // ignore server-only records
        }
      }
    }
    await publishServerAttempts({
      orgId: tenantContext?.organizationId,
      attempts: targets,
      resultsPublished: publish,
    });
    await refreshServerRecords();
  };

  const handleDownloadPdf = (att: ExamAttempt, includeQs = true) => {
    const ex = examMap.get(att.examId);
    const { filename } = generateStudentResultPdf({
      attempt: att,
      instituteName: settings.instituteName || tenantContext?.instituteName || 'Examination Portal',
      rank: rankMap.get(att.id),
      totalCandidates: cohortCountMap.get(att.examId),
      examTarget: ex?.examTag || ex?.target,
      examSubject: ex?.subject,
      includeQuestions: includeQs,
    });
    setPdfNotice(`Saved ${filename}`);
    window.setTimeout(() => setPdfNotice(''), 3500);
  };

  const showActionNotice = (msg: string) => {
    setPdfNotice(msg);
    window.setTimeout(() => setPdfNotice(''), 4000);
  };

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allFilteredSelected =
    filteredAttempts.length > 0 && filteredAttempts.every((a) => selectedIds.has(a.id));

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredAttempts.map((a) => a.id)));
    }
  };

  const openEditModal = (att: ExamAttempt) => {
    setEditAttempt(att);
    setEditName(att.studentName || '');
    setEditRoll(att.rollNumber || '');
    setEditClass(att.classLevel || 'Class 12th');
    setEditStatus(att.status || 'SUBMITTED');
    setEditScore(String(att.finalScore ?? att.autoScore ?? 0));
    setEditTotalMarks(String(att.totalMarks || 100));
    setEditPercentage(String(att.percentage ?? 0));
    setEditAccuracy(String(att.accuracy ?? 0));
    setEditCorrect(String(att.correctCount ?? 0));
    setEditIncorrect(String(att.incorrectCount ?? 0));
    setEditUnattempted(String(att.unattemptedCount ?? 0));
    setEditAdjustment(String(att.manualAdjustment ?? 0));
    setEditPublished(att.resultsPublished ?? true);
    setEditError('');
  };

  const handleEditScoreOrTotalChange = (nextScoreStr: string, nextTotalStr: string) => {
    setEditScore(nextScoreStr);
    setEditTotalMarks(nextTotalStr);
    const s = Number(nextScoreStr);
    const t = Number(nextTotalStr);
    if (Number.isFinite(s) && Number.isFinite(t) && t > 0) {
      setEditPercentage(String(Math.round((s / t) * 1000) / 10));
    }
  };

  const handleEditCountsChange = (cStr: string, iStr: string) => {
    setEditCorrect(cStr);
    setEditIncorrect(iStr);
    const c = Math.max(0, Number(cStr) || 0);
    const i = Math.max(0, Number(iStr) || 0);
    const tot = c + i;
    setEditAccuracy(tot > 0 ? String(Math.round((c / tot) * 1000) / 10) : '0');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editAttempt) return;
    const cleanName = editName.trim().slice(0, 120);
    if (cleanName.length < 2) {
      setEditError('Student Name is required.');
      return;
    }
    const cleanTotal = Math.max(1, Number(editTotalMarks) || 1);
    const cleanScore = Number(editScore) || 0;
    const cleanPct = Number(editPercentage) || 0;
    const cleanAcc = Number(editAccuracy) || 0;
    const cleanCorrect = Math.max(0, Math.round(Number(editCorrect) || 0));
    const cleanIncorrect = Math.max(0, Math.round(Number(editIncorrect) || 0));
    const cleanUnattempted = Math.max(0, Math.round(Number(editUnattempted) || 0));
    const cleanAdjustment = Number(editAdjustment) || 0;
    const now = new Date().toISOString();

    const firestoreSafeUpdates = {
      studentName: cleanName,
      rollNumber: editRoll.trim().slice(0, 40),
      classLevel: editClass.trim().slice(0, 40),
      status: editStatus,
      finalScore: cleanScore,
      totalMarks: cleanTotal,
      manualAdjustment: cleanAdjustment,
      percentage: cleanPct,
      accuracy: cleanAcc,
      correctCount: cleanCorrect,
      incorrectCount: cleanIncorrect,
      unattemptedCount: cleanUnattempted,
      resultsPublished: editPublished,
      updatedAt: now,
      ...(editStatus !== 'IN_PROGRESS' && !editAttempt.submittedAt ? { submittedAt: now } : {}),
    };

    setEditSaving(true);
    setEditError('');
    try {
      let firestoreOk = false;
      if (isIsolatedTenant) {
        await updateDoc(doc(db, 'examAttempts', editAttempt.id), firestoreSafeUpdates);
        firestoreOk = true;
      } else if (firebaseUser && !editAttempt.id.startsWith('att_') && !editAttempt.id.startsWith('qj_')) {
        try {
          await updateDoc(doc(db, 'examAttempts', editAttempt.id), firestoreSafeUpdates);
          firestoreOk = true;
        } catch {
          // Server-stored attempts (e.g. Quick Join) are updated below
        }
      }

      const serverRes = await updateServerAttempt({
        orgId: tenantContext?.organizationId,
        attemptId: editAttempt.id,
        attemptStub: editAttempt,
        updates: firestoreSafeUpdates,
      });

      if (!firestoreOk && !serverRes.ok) {
        setEditError(serverRes.error || 'Unable to update result details.');
        return;
      }

      await refreshServerRecords();
      if (detailAttempt?.id === editAttempt.id) {
        setDetailAttempt({ ...detailAttempt, ...firestoreSafeUpdates });
      }
      setEditAttempt(null);
      showActionNotice(`Updated result details for ${cleanName}.`);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Failed to update result.');
    } finally {
      setEditSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (deleteTargets.length === 0) return;
    setDeleting(true);
    setDeleteError('');
    try {
      let anyFirestoreDeleted = false;
      const targetIds = deleteTargets.map((a) => a.id);

      for (const att of deleteTargets) {
        if (isIsolatedTenant) {
          try {
            await deleteDoc(doc(db, 'examAttempts', att.id));
            anyFirestoreDeleted = true;
          } catch {
            // fallback to bulk delete endpoint below
          }
        } else if (firebaseUser && !att.id.startsWith('att_') && !att.id.startsWith('qj_')) {
          try {
            await deleteDoc(doc(db, 'examAttempts', att.id));
            anyFirestoreDeleted = true;
          } catch {
            // Quick Join attempts live in server runtime store
          }
        }
        try {
          if (att.examId && att.studentUid) {
            window.localStorage.removeItem(`salar_cbt_local_${att.examId}_${att.studentUid}`);
          }
        } catch {
          // ignore storage errors
        }
      }

      const serverDel = await deleteServerAttempts({
        orgId: tenantContext?.organizationId,
        attemptIds: targetIds,
      });

      if (!anyFirestoreDeleted && !serverDel.ok) {
        setDeleteError(serverDel.error || 'Unable to remove selected result record(s).');
        return;
      }

      await refreshServerRecords();
      const deletedSet = new Set(targetIds);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        targetIds.forEach((id) => next.delete(id));
        return next;
      });
      if (detailAttempt && deletedSet.has(detailAttempt.id)) {
        setDetailAttempt(null);
      }
      if (editAttempt && deletedSet.has(editAttempt.id)) {
        setEditAttempt(null);
      }
      const count = deleteTargets.length;
      setDeleteTargets([]);
      showActionNotice(`Removed ${count} result record${count > 1 ? 's' : ''}.`);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to remove result(s).');
    } finally {
      setDeleting(false);
    }
  };

  const buildShareLink = (res: { shareId: string; shareToken: string; orgId: string; portalSlug?: string }) => {
    const origin = window.location.origin;
    if (res.portalSlug && res.orgId !== 'SALAR-ORG-00001') {
      return `${origin}/p/${encodeURIComponent(res.portalSlug)}?result=${encodeURIComponent(
        res.shareId
      )}&t=${encodeURIComponent(res.shareToken)}`;
    }
    return `${origin}/?result=${encodeURIComponent(res.shareId)}&t=${encodeURIComponent(
      res.shareToken
    )}&org=${encodeURIComponent(res.orgId)}`;
  };

  const generateParentShareLink = async (att: ExamAttempt) => {
    setShareLoading(true);
    setShareError('');
    try {
      const ex = examMap.get(att.examId);
      const res = await shareServerResult({
        orgId: tenantContext?.organizationId,
        attempt: att,
        instituteName: settings.instituteName || tenantContext?.instituteName,
        rank: rankMap.get(att.id),
        totalCandidates: cohortCountMap.get(att.examId),
        examTarget: ex?.examTag || ex?.target,
        examSubject: ex?.subject,
      });
      setShareUrl(buildShareLink(res));
    } catch (err) {
      setShareError(err instanceof Error ? err.message : 'Unable to generate verified parent result link.');
    } finally {
      setShareLoading(false);
    }
  };

  const openShareModal = (att: ExamAttempt) => {
    setShareAttempt(att);
    setSharePhone(resolveStudentPhone(att));
    setIncludePdfQuestions(true);
    setShareUrl('');
    setShareError('');
    setCopiedShare(false);
    setPdfNotice('');
    void generateParentShareLink(att);
  };

  const whatsappMessageText = useMemo(() => {
    if (!shareAttempt) return '';
    const inst = settings.instituteName || tenantContext?.instituteName || 'Examination Portal';
    const score = shareAttempt.finalScore ?? shareAttempt.autoScore ?? 0;
    const total = shareAttempt.totalMarks || 0;
    const pct = shareAttempt.percentage ?? 0;
    const acc = shareAttempt.accuracy ?? 0;
    const rank = rankMap.get(shareAttempt.id);
    const totalCand = cohortCountMap.get(shareAttempt.examId);
    const lines = [
      `*${inst} — Official Exam Result Card*`,
      '',
      `Dear Parent,`,
      `Please find the CBT examination performance report for *${shareAttempt.studentName}*${
        shareAttempt.rollNumber ? ` (Roll No: ${shareAttempt.rollNumber})` : ''
      }:`,
      '',
      `• *Exam:* ${shareAttempt.examTitle} (${shareAttempt.examCode || 'CBT'})`,
      `• *Score:* ${score} / ${total} (${pct}%)`,
      rank ? `• *Exam Rank:* #${rank}${totalCand ? ` of ${totalCand}` : ''}` : '',
      `• *Accuracy:* ${acc}% (${shareAttempt.correctCount ?? 0} Correct / ${
        shareAttempt.incorrectCount ?? 0
      } Incorrect / ${shareAttempt.unattemptedCount ?? 0} Skipped)`,
      '',
      shareUrl
        ? `*View Scorecard & Download Official PDF:*\n${shareUrl}`
        : `Result PDF Scorecard attached by ${inst}.`,
      '',
      `Regards,\n${inst}`,
    ].filter((l, i, arr) => !(l === '' && (i === 0 || arr[i - 1] === '')));

    return lines.join('\n');
  }, [shareAttempt, settings.instituteName, tenantContext?.instituteName, rankMap, cohortCountMap, shareUrl]);

  const whatsappHref = useMemo(() => {
    const encoded = encodeURIComponent(whatsappMessageText);
    const digits = normalizeWhatsappDigits(sharePhone);
    return digits ? `https://wa.me/${digits}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  }, [whatsappMessageText, sharePhone]);

  const handleCopyShareMessage = async () => {
    try {
      await navigator.clipboard.writeText(whatsappMessageText);
      setCopiedShare(true);
      window.setTimeout(() => setCopiedShare(false), 2500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleExportCsv = () => {
    const fileSlug = (tenantContext?.portalSlug || 'institute').replace(/[^a-z0-9-_]/gi, '-').toLowerCase();
    exportToCsv(
      `${fileSlug}-results-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        'Rank',
        'Student Name',
        'Roll Number',
        'Class',
        'Exam Title',
        'Exam Code',
        'Status',
        'Final Score',
        'Total Marks',
        'Percentage',
        'Accuracy',
        'Correct',
        'Incorrect',
        'Unattempted',
        'Published',
        'Submitted At',
      ],
      filteredAttempts.map((a) => [
        rankMap.get(a.id) ?? '-',
        a.studentName,
        a.rollNumber || '-',
        a.classLevel || '-',
        a.examTitle,
        a.examCode || '-',
        a.status,
        a.finalScore ?? a.autoScore ?? 0,
        a.totalMarks,
        `${a.percentage ?? 0}%`,
        `${a.accuracy ?? 0}%`,
        a.correctCount ?? 0,
        a.incorrectCount ?? 0,
        a.unattemptedCount ?? 0,
        (a.resultsPublished ?? true) ? 'YES' : 'NO',
        a.submittedAt || a.startedAt,
      ])
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#0F172A]">Results &amp; Recording</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            CBT exam submissions, rank lists, Official PDF scorecards, and Parent WhatsApp sharing
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleManualSync}
            disabled={syncingNow}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 text-slate-700 rounded-lg disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#0032A0] ${syncingNow ? 'animate-spin' : ''}`} />
            {syncingNow ? 'Syncing...' : 'Sync Results'}
          </button>
          <button
            type="button"
            onClick={() => handleBulkPublishExam(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 text-slate-700 rounded-lg"
          >
            <Eye className="w-3.5 h-3.5 text-emerald-600" />
            Publish Filtered
          </button>
          <button
            type="button"
            onClick={() => handleBulkPublishExam(false)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 text-slate-700 rounded-lg"
          >
            <EyeOff className="w-3.5 h-3.5 text-amber-600" />
            Hide Filtered
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {serverError && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900">
          <span className="inline-flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-700 shrink-0" />
            Server submission sync notice: {serverError}
          </span>
          <button
            type="button"
            onClick={handleManualSync}
            className="px-3 py-1 bg-white border border-amber-300 rounded-lg font-semibold text-amber-900 hover:bg-amber-100"
          >
            Retry Sync
          </button>
        </div>
      )}

      {pdfNotice && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5 text-xs text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          {pdfNotice}
        </div>
      )}

      {/* Summary KPIs + Distribution Chart */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs text-slate-500">Total Attempts</span>
              <Award className="w-4 h-4 text-[#0032A0]" />
            </div>
            <p className="font-mono text-2xl font-bold text-[#0F172A] tabular-nums">{stats.total}</p>
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs text-slate-500">Completed</span>
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            </div>
            <p className="font-mono text-2xl font-bold text-[#0F172A] tabular-nums">{stats.completed}</p>
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs text-slate-500">Average Score %</span>
              <BarChart3 className="w-4 h-4 text-[#2563EB]" />
            </div>
            <p className="font-mono text-2xl font-bold text-[#0032A0] tabular-nums">{stats.avgPct}%</p>
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs text-slate-500">Highest Score</span>
              <Trophy className="w-4 h-4 text-amber-600" />
            </div>
            <p className="font-mono text-2xl font-bold text-emerald-700 tabular-nums">{stats.topScore}</p>
          </div>
        </div>

        <div className="xl:col-span-7 bg-white border border-[#E2E8F0] rounded-xl p-5">
          <h2 className="font-display font-bold text-sm text-[#0F172A] mb-3">
            Percentage Distribution (Completed Submissions)
          </h2>
          <div className="h-44 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={distributionData} margin={{ top: 5, right: 10, left: -15, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="range" tick={{ fontSize: 11, fill: '#64748B' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                <Tooltip contentStyle={{ borderRadius: '8px', borderColor: '#E2E8F0', fontSize: '12px' }} />
                <Bar dataKey="count" name="Students" fill="#0032A0" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 grid grid-cols-1 md:grid-cols-4 gap-3">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search student, roll no, exam..."
            className="w-full pl-9 pr-3 py-2 text-xs border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
          />
        </div>
        <select
          value={selectedExamId}
          onChange={(e) => setSelectedExamId(e.target.value)}
          className="px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white"
        >
          <option value="ALL">All Examinations</option>
          {examFilterOptions.map((ex) => (
            <option key={ex.id} value={ex.id}>
              {ex.code} · {ex.title}
            </option>
          ))}
        </select>
        <select
          value={classFilter}
          onChange={(e) => setClassFilter(e.target.value)}
          className="px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white"
        >
          <option value="ALL">All Classes</option>
          <option value="Class 11th">Class 11th</option>
          <option value="Class 12th">Class 12th</option>
          <option value="Dropper / Repeater">Dropper / Repeater</option>
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
          className="px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white"
        >
          <option value="ALL">All Statuses</option>
          <option value="SUBMITTED">Submitted</option>
          <option value="EVALUATED">Evaluated</option>
          <option value="IN_PROGRESS">In Progress</option>
        </select>
      </div>

      {/* Selection & Bulk Remove Bar */}
      {filteredAttempts.length > 0 && (
        <div
          className={`rounded-xl px-4 py-2.5 border flex flex-wrap items-center justify-between gap-3 text-xs ${
            selectedIds.size > 0
              ? 'bg-amber-50 border-amber-200'
              : 'bg-white border-[#E2E8F0]'
          }`}
        >
          <div className="flex items-center gap-2.5">
            <label className="inline-flex items-center gap-2 font-semibold text-[#0F172A] cursor-pointer">
              <input
                type="checkbox"
                checked={allFilteredSelected}
                onChange={toggleSelectAllFiltered}
                className="rounded border-slate-300"
              />
              {selectedIds.size > 0
                ? `${selectedIds.size} result record${selectedIds.size > 1 ? 's' : ''} selected`
                : `Select results to bulk remove (${filteredAttempts.length} shown)`}
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {selectedIds.size > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="px-3 py-1.5 font-semibold border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 rounded-lg"
                >
                  Clear Selection
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const chosen = attempts.filter((a) => selectedIds.has(a.id));
                    setDeleteError('');
                    setDeleteTargets(chosen);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove Selected ({selectedIds.size})
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Results Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-[#E2E8F0] text-[11px] font-mono text-slate-500 uppercase">
                <th className="pl-3 pr-2 py-3 w-8">
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAllFiltered}
                    aria-label="Select all filtered results"
                    className="rounded border-slate-300"
                  />
                </th>
                <th className="px-3 py-3">Rank &amp; Student</th>
                <th className="px-3 py-3">Examination</th>
                <th className="px-3 py-3">Score &amp; Accuracy</th>
                <th className="px-3 py-3">Status &amp; Visibility</th>
                <th className="px-3 py-3 text-right sticky right-0 bg-slate-50 shadow-[-6px_0_10px_-8px_rgba(15,23,42,0.18)]">
                  Edit / Remove / Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-500 font-mono">
                    Loading examination attempts...
                  </td>
                </tr>
              ) : filteredAttempts.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                    No matching examination records found.
                  </td>
                </tr>
              ) : (
                filteredAttempts.map((att) => {
                  const rank = rankMap.get(att.id);
                  const published = att.resultsPublished ?? true;
                  const finalScore = att.finalScore ?? att.autoScore ?? 0;
                  const isCompleted = att.status !== 'IN_PROGRESS';
                  const isSelected = selectedIds.has(att.id);
                  return (
                    <tr key={att.id} className={isSelected ? 'bg-blue-50/40' : 'hover:bg-slate-50/80'}>
                      <td className="pl-3 pr-2 py-3 align-top">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectId(att.id)}
                          aria-label={`Select result for ${att.studentName}`}
                          className="rounded border-slate-300 mt-1"
                        />
                      </td>
                      <td className="px-3 py-3 align-top">
                        <div className="flex items-start gap-2">
                          <span className="font-mono font-bold text-[#0032A0] tabular-nums shrink-0">
                            {rank ? `#${rank}` : '—'}
                          </span>
                          <div className="min-w-0">
                            <p className="font-semibold text-[#0F172A]">{att.studentName}</p>
                            <p className="font-mono text-[11px] text-slate-500">
                              {att.rollNumber || att.studentUid.slice(0, 8)} · {att.classLevel || '—'}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3 align-top">
                        <p className="font-medium text-[#0F172A]">{att.examTitle}</p>
                        <p className="font-mono text-[11px] text-slate-500">{att.examCode || att.examId}</p>
                      </td>
                      <td className="px-3 py-3 align-top font-mono tabular-nums">
                        <div className="flex items-baseline gap-1.5">
                          <span className="font-bold text-[#0F172A]">
                            {finalScore} / {att.totalMarks}
                          </span>
                          <span className="text-[11px] font-semibold text-[#0032A0]">({att.percentage ?? 0}%)</span>
                        </div>
                        <span className="block text-[11px] text-slate-500">
                          Acc {att.accuracy ?? 0}% · {att.correctCount ?? 0}C/{att.incorrectCount ?? 0}I/
                          {att.unattemptedCount ?? 0}U
                        </span>
                      </td>
                      <td className="px-3 py-3 align-top">
                        <div className="flex flex-col items-start gap-1.5">
                          <span
                            className={`inline-block px-2 py-0.5 rounded font-mono text-[10px] font-semibold ${
                              att.status === 'EVALUATED'
                                ? 'bg-blue-50 text-[#0032A0] border border-blue-200'
                                : att.status === 'SUBMITTED'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-amber-50 text-amber-700 border border-amber-200'
                            }`}
                          >
                            {att.status}
                          </span>
                          <button
                            type="button"
                            disabled={togglingId === att.id || !isCompleted}
                            onClick={() => togglePublishResult(att)}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold border disabled:opacity-40 ${
                              published
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-slate-100 text-slate-600 border-[#E2E8F0]'
                            }`}
                          >
                            {published ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                            {published ? 'VISIBLE' : 'HIDDEN'}
                          </button>
                        </div>
                      </td>
                      <td
                        className={`px-3 py-3 text-right align-top sticky right-0 shadow-[-6px_0_10px_-8px_rgba(15,23,42,0.18)] ${
                          isSelected ? 'bg-blue-50' : 'bg-white'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-end gap-1.5 min-w-[175px]">
                          <button
                            type="button"
                            onClick={() => openEditModal(att)}
                            title="Edit Result Details"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-[#0032A0] bg-blue-50/70 border border-blue-200 hover:bg-blue-100 rounded-lg"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteError('');
                              setDeleteTargets([att]);
                            }}
                            title="Remove Result Entry"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-red-600 bg-red-50/70 border border-red-200 hover:bg-red-100 rounded-lg"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Remove
                          </button>
                          <button
                            type="button"
                            onClick={() => setDetailAttempt(att)}
                            className="px-2 py-1 text-xs font-semibold text-slate-700 border border-[#E2E8F0] hover:bg-slate-100 rounded-lg"
                          >
                            Paper
                          </button>
                          {isCompleted && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleDownloadPdf(att)}
                                title="Download Official Result PDF"
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold text-slate-700 border border-[#E2E8F0] hover:bg-slate-100 rounded-lg"
                              >
                                <FileText className="w-3.5 h-3.5 text-[#0032A0]" />
                                PDF
                              </button>
                              <button
                                type="button"
                                onClick={() => openShareModal(att)}
                                title="Share Result PDF & WhatsApp Link with Parent"
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-lg"
                              >
                                <Share2 className="w-3.5 h-3.5" />
                                Share
                              </button>
                            </>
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

      {/* Detailed Attempt Modal */}
      {detailAttempt && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display font-bold text-base text-[#0F172A]">
                  {detailAttempt.studentName} — {detailAttempt.examTitle}
                </h3>
                <p className="text-xs font-mono text-slate-500">
                  Score: {detailAttempt.finalScore ?? detailAttempt.autoScore ?? 0}/{detailAttempt.totalMarks} (
                  {detailAttempt.percentage ?? 0}%) · Accuracy: {detailAttempt.accuracy ?? 0}%
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {detailAttempt.status !== 'IN_PROGRESS' && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleDownloadPdf(detailAttempt)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50 text-slate-700"
                    >
                      <Download className="w-3.5 h-3.5 text-[#0032A0]" />
                      Download PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => openShareModal(detailAttempt)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      Share Parent
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => openEditModal(detailAttempt)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] rounded-lg hover:bg-slate-50 text-[#0032A0]"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  Edit Details
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDeleteError('');
                    setDeleteTargets([detailAttempt]);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold border border-red-200 rounded-lg hover:bg-red-50 text-red-600"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove
                </button>
                <button
                  type="button"
                  onClick={() => setDetailAttempt(null)}
                  className="p-1.5 text-slate-500 hover:text-slate-800 rounded-lg"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {(detailAttempt.questionResults || []).length === 0 ? (
                <p className="text-sm text-slate-500 text-center py-8">
                  No question-level breakdown recorded for this attempt yet.
                </p>
              ) : (
                (detailAttempt.questionResults || []).map((qRes, idx) => (
                  <div key={qRes.questionId} className="border border-[#E2E8F0] rounded-lg p-4 space-y-2">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="font-bold text-[#0032A0]">
                        Q{idx + 1} · {qRes.questionType}
                      </span>
                      <span
                        className={`font-semibold ${
                          qRes.status === 'CORRECT'
                            ? 'text-emerald-700'
                            : qRes.status === 'INCORRECT'
                            ? 'text-red-600'
                            : qRes.status === 'OVERRIDDEN'
                            ? 'text-[#0032A0]'
                            : 'text-slate-500'
                        }`}
                      >
                        {qRes.status} ({qRes.marksAwarded > 0 ? `+${qRes.marksAwarded}` : qRes.marksAwarded}/
                        {qRes.maxMarks})
                      </span>
                    </div>
                    <div className="text-sm text-[#0F172A]">
                      <MathText text={qRes.questionText} />
                    </div>
                    <div className="flex flex-wrap gap-4 text-xs font-mono pt-1">
                      <span>
                        Candidate: <strong>{qRes.candidateAnswer || 'Unattempted'}</strong>
                      </span>
                      <span>
                        Official Key: <strong className="text-emerald-700">{qRes.officialAnswer}</strong>
                      </span>
                    </div>
                    {qRes.comment && (
                      <p className="text-xs text-[#0032A0] bg-blue-50 rounded px-2.5 py-1.5">
                        Evaluator note: {qRes.comment}
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Share Result with Parent (PDF + WhatsApp Link) Modal */}
      {shareAttempt && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-2xl w-full max-w-xl overflow-hidden shadow-xl">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="font-display font-bold text-base text-[#0F172A]">
                  Share Result with Parent (PDF &amp; WhatsApp)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {shareAttempt.studentName} · {shareAttempt.examTitle} (
                  {shareAttempt.finalScore ?? shareAttempt.autoScore ?? 0}/{shareAttempt.totalMarks})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShareAttempt(null)}
                className="p-1.5 text-slate-500 hover:text-slate-800 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Parent WhatsApp Number */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Parent / Student WhatsApp Number
                </label>
                <input
                  type="tel"
                  value={sharePhone}
                  onChange={(e) => setSharePhone(e.target.value)}
                  placeholder="Enter 10-digit WhatsApp number (e.g. 9876543210)"
                  className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  {sharePhone
                    ? 'Direct WhatsApp chat link will open for this number.'
                    : 'No mobile number saved for this student — enter a number or open WhatsApp to pick a contact.'}
                </p>
              </div>

              {/* Verified Parent Link */}
              <div className="bg-slate-50 border border-[#E2E8F0] rounded-xl p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F172A]">
                    <Link2 className="w-3.5 h-3.5 text-[#0032A0]" />
                    Parent Scorecard &amp; PDF Link
                  </span>
                  {shareLoading ? (
                    <span className="text-[11px] font-mono text-[#0032A0]">Generating verified link...</span>
                  ) : shareError ? (
                    <button
                      type="button"
                      onClick={() => void generateParentShareLink(shareAttempt)}
                      className="text-[11px] font-semibold text-[#0032A0] hover:underline"
                    >
                      Retry Link
                    </button>
                  ) : (
                    <span className="text-[11px] font-mono text-emerald-700 font-semibold">READY</span>
                  )}
                </div>
                {shareError ? (
                  <p className="text-xs text-red-600">{shareError}</p>
                ) : (
                  <input
                    type="text"
                    readOnly
                    value={shareUrl || 'Preparing verified parent result link...'}
                    className="w-full px-2.5 py-1.5 text-[11px] font-mono bg-white border border-[#E2E8F0] rounded-lg text-slate-700"
                  />
                )}
              </div>

              {/* WhatsApp Message Preview */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-semibold text-slate-700">WhatsApp Message &amp; Scorecard Link</span>
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includePdfQuestions}
                      onChange={(e) => setIncludePdfQuestions(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    Include Q-by-Q table in PDF
                  </label>
                </div>
                <textarea
                  readOnly
                  rows={7}
                  value={whatsappMessageText}
                  className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-[#E2E8F0] rounded-lg text-slate-700 resize-none"
                />
              </div>

              {/* Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleDownloadPdf(shareAttempt, includePdfQuestions)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 text-slate-700 rounded-lg"
                  >
                    <Download className="w-3.5 h-3.5 text-[#0032A0]" />
                    Download PDF
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyShareMessage}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 text-slate-700 rounded-lg"
                  >
                    {copiedShare ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-slate-600" />
                        Copy Text &amp; Link
                      </>
                    )}
                  </button>
                </div>

                <a
                  href={whatsappHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg shadow-sm"
                >
                  <MessageCircle className="w-4 h-4" />
                  Send on WhatsApp
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Edit Result Details Modal */}
      {editAttempt && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveEdit}
            className="bg-white border border-[#E2E8F0] rounded-2xl w-full max-w-xl max-h-[92vh] flex flex-col overflow-hidden shadow-xl"
          >
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="font-display font-bold text-base text-[#0F172A]">Edit Result Details</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {editAttempt.examTitle} ({editAttempt.examCode || editAttempt.examId})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditAttempt(null)}
                className="p-1.5 text-slate-500 hover:text-slate-800 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              {editError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-700">{editError}</div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Student Name *</label>
                  <input
                    type="text"
                    required
                    maxLength={120}
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full px-3 py-2 border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Roll Number</label>
                  <input
                    type="text"
                    maxLength={40}
                    value={editRoll}
                    onChange={(e) => setEditRoll(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Class Level</label>
                  <input
                    type="text"
                    maxLength={40}
                    value={editClass}
                    onChange={(e) => setEditClass(e.target.value)}
                    placeholder="Class 11th / Class 12th"
                    className="w-full px-3 py-2 border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Result Status</label>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as typeof editStatus)}
                    className="w-full px-3 py-2 border border-[#E2E8F0] rounded-lg bg-white"
                  >
                    <option value="SUBMITTED">SUBMITTED</option>
                    <option value="EVALUATED">EVALUATED</option>
                    <option value="IN_PROGRESS">IN_PROGRESS</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Final Score</label>
                  <input
                    type="number"
                    step="0.5"
                    value={editScore}
                    onChange={(e) => handleEditScoreOrTotalChange(e.target.value, editTotalMarks)}
                    className="w-full px-3 py-2 font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Total Marks</label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={editTotalMarks}
                    onChange={(e) => handleEditScoreOrTotalChange(editScore, e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Percentage (%)</label>
                  <input
                    type="number"
                    step="0.1"
                    value={editPercentage}
                    onChange={(e) => setEditPercentage(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Accuracy (%)</label>
                  <input
                    type="number"
                    step="0.1"
                    value={editAccuracy}
                    onChange={(e) => setEditAccuracy(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Correct</label>
                  <input
                    type="number"
                    min="0"
                    value={editCorrect}
                    onChange={(e) => handleEditCountsChange(e.target.value, editIncorrect)}
                    className="w-full px-3 py-2 font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Incorrect</label>
                  <input
                    type="number"
                    min="0"
                    value={editIncorrect}
                    onChange={(e) => handleEditCountsChange(editCorrect, e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Unattempted</label>
                  <input
                    type="number"
                    min="0"
                    value={editUnattempted}
                    onChange={(e) => setEditUnattempted(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Adjustment (+/-)</label>
                  <input
                    type="number"
                    step="0.5"
                    value={editAdjustment}
                    onChange={(e) => setEditAdjustment(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-[#E2E8F0] rounded-lg"
                  />
                </div>
              </div>

              <label className="flex items-center justify-between gap-3 p-3 border border-[#E2E8F0] rounded-lg cursor-pointer bg-slate-50/70">
                <span className="font-semibold text-slate-700">Visible to Student &amp; Parent Links</span>
                <input
                  type="checkbox"
                  checked={editPublished}
                  onChange={(e) => setEditPublished(e.target.checked)}
                />
              </label>
            </div>

            <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditAttempt(null)}
                className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] bg-white rounded-lg text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={editSaving}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                {editSaving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Remove Result Modal */}
      {deleteTargets.length > 0 && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-2xl w-full max-w-md overflow-hidden shadow-xl">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between bg-red-50/70">
              <div className="flex items-center gap-2 text-red-700">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="font-display font-bold text-base">
                  Remove {deleteTargets.length > 1 ? `${deleteTargets.length} Result Records` : 'Result Record'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDeleteTargets([])}
                className="p-1.5 text-slate-500 hover:text-slate-800 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-xs">
              {deleteError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-700">{deleteError}</div>
              )}
              <p className="text-slate-600 leading-relaxed">
                This will permanently remove{' '}
                {deleteTargets.length === 1
                  ? 'this exam result from Results & Recording, Rank Lists, Student Portal, and any shared Parent links.'
                  : `these ${deleteTargets.length} selected exam results from Results & Recording, Rank Lists, Student Portal, and shared Parent links.`}
              </p>

              <div className="max-h-40 overflow-y-auto border border-[#E2E8F0] rounded-lg divide-y divide-slate-100 bg-slate-50">
                {deleteTargets.map((att) => (
                  <div key={att.id} className="px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-[#0F172A] truncate">{att.studentName}</p>
                      <p className="text-[11px] font-mono text-slate-500 truncate">{att.examTitle}</p>
                    </div>
                    <span className="font-mono font-bold text-slate-700 shrink-0">
                      {att.finalScore ?? att.autoScore ?? 0}/{att.totalMarks}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTargets([])}
                className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] bg-white rounded-lg text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {deleting
                  ? 'Removing...'
                  : deleteTargets.length > 1
                  ? `Remove ${deleteTargets.length} Results`
                  : 'Remove Result'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
