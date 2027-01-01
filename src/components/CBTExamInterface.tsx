import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, getDocs, orderBy, query, setDoc, updateDoc, where } from '../lib/tenantDb';
import {
  AlertCircle,
  Bookmark,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eraser,
  Grid,
  Lock,
  Send,
  ShieldAlert,
  X,
  ZoomIn,
} from 'lucide-react';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreError';
import {
  type CbtSubmissionPolicy,
  evaluateEarlySubmitAvailability,
  evaluateResumeAttemptState,
  formatCbtClock,
  getSafeDurationMinutes,
  resolveCbtSubmissionPolicy,
} from '../lib/cbtSubmissionGuard';
import { gradeExamAttempt } from '../lib/portalService';
import { triggerAdminCbtRefresh } from '../lib/cbtAdminSync';
import { getSubjectBadgeStyle, isMatrixGridFormat, sortSubjectNames } from '../lib/bulkImageUtils';
import { useAuth } from '../context/AuthContext';
import { MatrixMatchGrid } from './common/MatrixMatchGrid';
import { MathText } from './MathText';
import { ExamScorecardView } from './ExamScorecardView';
import type { Exam, ExamAttempt, ExamQuestion, StudentAnswerEntry } from '../types/portal';

export interface DirectCandidateInfo {
  uid: string;
  name: string;
  mobile: string;
  classLevel: string;
  collegeName?: string;
  rollNumber: string;
}

interface CBTExamInterfaceProps {
  exam: Exam;
  isPreviewMode?: boolean;
  initialQuestions?: ExamQuestion[];
  directCandidate?: DirectCandidateInfo | null;
  orgId?: string;
  instituteName?: string;
  skipInstructions?: boolean;
  cbtPolicy?: Partial<CbtSubmissionPolicy>;
  onExit: () => void;
}

export const CBTExamInterface: React.FC<CBTExamInterfaceProps> = ({
  exam,
  isPreviewMode = false,
  initialQuestions,
  directCandidate,
  orgId,
  instituteName,
  skipInstructions = false,
  cbtPolicy,
  onExit,
}) => {
  const { firebaseUser, studentProfile, settings, tenantContext } = useAuth();
  const safeDurationMinutes = useMemo(() => getSafeDurationMinutes(exam.durationMinutes), [exam.durationMinutes]);
  const totalDurationSeconds = safeDurationMinutes * 60;
  const policy = useMemo(
    () => resolveCbtSubmissionPolicy({ ...(settings?.portalConfig || {}), ...(cbtPolicy || {}) }),
    [settings?.portalConfig, cbtPolicy]
  );

  const [questions, setQuestions] = useState<ExamQuestion[]>(initialQuestions || []);
  const [loading, setLoading] = useState(!(initialQuestions && initialQuestions.length > 0));
  const [phase, setPhase] = useState<'instructions' | 'active' | 'submitted'>(
    skipInstructions ? 'active' : 'instructions'
  );
  const [agreed, setAgreed] = useState(skipInstructions);

  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [attemptRecord, setAttemptRecord] = useState<ExamAttempt | null>(null);
  const [answers, setAnswers] = useState<Record<string, StudentAnswerEntry>>({});
  const [currentIdx, setCurrentIdx] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(totalDurationSeconds);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [earlySubmitChecked, setEarlySubmitChecked] = useState(false);
  const [earlyLockNotice, setEarlyLockNotice] = useState('');
  const [timeExpiredModalOpen, setTimeExpiredModalOpen] = useState(false);
  const [expiredResumeInfo, setExpiredResumeInfo] = useState<{
    savedCount: number;
    expiredAtIso?: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [zoomImageUrl, setZoomImageUrl] = useState<string | null>(null);
  const [brokenImageIds, setBrokenImageIds] = useState<Record<string, boolean>>({});

  const expiresAtRef = useRef<number>(Date.now() + totalDurationSeconds * 1000);
  const startedAtRef = useRef<string>(new Date().toISOString());
  const autoSubmittedRef = useRef(false);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const examSessionStartedRef = useRef<boolean>(skipInstructions);
  const initialQuestionsRef = useRef(initialQuestions);
  initialQuestionsRef.current = initialQuestions;
  const directCandidateRef = useRef(directCandidate);
  directCandidateRef.current = directCandidate;
  const loadedSessionKeyRef = useRef<string>('');
  const handleSubmitRef = useRef<(forcedByTimer?: boolean) => Promise<void>>(async () => {});

  const activeCandidateUid = directCandidate?.uid || firebaseUser?.uid || '';
  const localProgressKey = activeCandidateUid ? `salar_cbt_local_${exam.id}_${activeCandidateUid}` : '';
  const firebaseUid = firebaseUser?.uid || '';

  // Load isolated questions for THIS exam only — guarded so parent re-renders never wipe active exam state
  useEffect(() => {
    const sessionKey = `${exam.id}::${activeCandidateUid}::${isPreviewMode ? 'preview' : 'live'}`;
    if (loadedSessionKeyRef.current === sessionKey && phaseRef.current !== 'instructions') {
      return;
    }

    let active = true;
    const load = async () => {
      const providedQuestions = initialQuestionsRef.current;
      let list: ExamQuestion[] = providedQuestions && providedQuestions.length > 0 ? [...providedQuestions] : [];
      if (list.length === 0) {
        setLoading(true);
        try {
          const qSnap = await getDocs(
            query(collection(db, 'exams', exam.id, 'questions'), orderBy('orderIndex', 'asc'))
          );
          if (!active) return;
          list = qSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExamQuestion, 'id'>) }));
        } catch (err) {
          if (!isPreviewMode && !directCandidateRef.current) {
            handleFirestoreError(err, OperationType.GET, `exams/${exam.id}/questions`);
          }
        }
      }

      if (!active) return;
      if (loadedSessionKeyRef.current === sessionKey && phaseRef.current !== 'instructions') {
        if (active) setLoading(false);
        return;
      }

      if (exam.randomizeQuestions && !isPreviewMode) {
        list = [...list].sort(() => Math.random() - 0.5);
      }
      setQuestions(list);

      // Reconcile existing Firestore / tenant attempt first when signed in
      let loadedFromCloud = false;
      let cloudQuerySucceeded = false;
      if (!isPreviewMode && firebaseUid) {
        try {
          const attSnap = await getDocs(
            query(
              collection(db, 'examAttempts'),
              where('studentUid', '==', firebaseUid),
              where('examId', '==', exam.id)
            )
          );
          if (!active) return;
          cloudQuerySucceeded = true;
          if (!attSnap.empty) {
            const sortedDocs = [...attSnap.docs].sort((a, b) => {
              const ad = a.data() as Partial<ExamAttempt>;
              const bd = b.data() as Partial<ExamAttempt>;
              const score = (st?: string) => (st === 'EVALUATED' ? 3 : st === 'SUBMITTED' ? 2 : 1);
              const diff = score(bd.status) - score(ad.status);
              if (diff !== 0) return diff;
              return (bd.updatedAt || bd.submittedAt || '').localeCompare(ad.updatedAt || ad.submittedAt || '');
            });
            const docSnap = sortedDocs[0];
            const data = { id: docSnap.id, ...(docSnap.data() as Omit<ExamAttempt, 'id'>) };
            setAttemptId(docSnap.id);
            setAttemptRecord(data);
            setAnswers(data.answers || {});
            loadedFromCloud = true;
            if (data.status === 'SUBMITTED' || data.status === 'EVALUATED') {
              loadedSessionKeyRef.current = sessionKey;
              setPhase('submitted');
              setLoading(false);
              return;
            }
            const evalRes = evaluateResumeAttemptState(data, safeDurationMinutes);
            if (evalRes.hasValidFutureWindow) {
              expiresAtRef.current = new Date(data.expiresAt!).getTime();
              startedAtRef.current = data.startedAt || startedAtRef.current;
              setSecondsLeft(evalRes.remainingSeconds);
              setExpiredResumeInfo(null);
            } else if (evalRes.expiredWhileAway) {
              // Previous abandoned IN_PROGRESS window already passed — NEVER auto-submit silently on entry!
              expiresAtRef.current = Date.now() + totalDurationSeconds * 1000;
              setSecondsLeft(totalDurationSeconds);
              setExpiredResumeInfo({
                savedCount: evalRes.savedAnswerCount,
                expiredAtIso: data.expiresAt,
              });
              examSessionStartedRef.current = false;
              setPhase('instructions');
            }
          } else if (localProgressKey) {
            // Firestore explicitly has no attempt (e.g., admin reset attempt) — clear stale local submitted lock
            try {
              const raw = window.localStorage.getItem(localProgressKey);
              if (raw) {
                const parsed = JSON.parse(raw) as { submittedRecord?: ExamAttempt };
                if (parsed?.submittedRecord) {
                  window.localStorage.removeItem(localProgressKey);
                }
              }
            } catch {
              // ignore storage errors
            }
          }
        } catch {
          // fallback to local progress if Firestore is unreachable
        }
      }

      // Restore local progress if resuming (or if Quick Join / offline mode)
      if (!loadedFromCloud && localProgressKey && !(cloudQuerySucceeded && firebaseUid)) {
        try {
          const raw = window.localStorage.getItem(localProgressKey);
          if (raw) {
            const saved = JSON.parse(raw) as {
              attemptId?: string;
              answers?: Record<string, StudentAnswerEntry>;
              expiresAt?: number;
              submittedRecord?: ExamAttempt;
            };
            if (saved.submittedRecord) {
              loadedSessionKeyRef.current = sessionKey;
              setAttemptRecord(saved.submittedRecord);
              setAnswers(saved.answers || {});
              setPhase('submitted');
              setLoading(false);
              return;
            }
            if (saved.attemptId) setAttemptId(saved.attemptId);
            if (saved.answers) setAnswers(saved.answers);
            if (typeof saved.expiresAt === 'number') {
              const localEval = evaluateResumeAttemptState(
                {
                  status: 'IN_PROGRESS',
                  answers: saved.answers || {},
                  expiresAt: new Date(saved.expiresAt).toISOString(),
                },
                safeDurationMinutes
              );
              if (localEval.hasValidFutureWindow) {
                expiresAtRef.current = saved.expiresAt;
                setSecondsLeft(localEval.remainingSeconds);
                setExpiredResumeInfo(null);
              } else if (localEval.expiredWhileAway) {
                expiresAtRef.current = Date.now() + totalDurationSeconds * 1000;
                setSecondsLeft(totalDurationSeconds);
                setExpiredResumeInfo({
                  savedCount: localEval.savedAnswerCount,
                  expiredAtIso: new Date(saved.expiresAt).toISOString(),
                });
                examSessionStartedRef.current = false;
                setPhase('instructions');
              }
            }
          }
        } catch {
          // ignore local storage errors
        }
      }
      loadedSessionKeyRef.current = sessionKey;
      if (active) setLoading(false);
    };
    load();
    return () => {
      active = false;
    };
  }, [
    exam.id,
    exam.randomizeQuestions,
    firebaseUid,
    activeCandidateUid,
    isPreviewMode,
    localProgressKey,
    safeDurationMinutes,
    totalDurationSeconds,
  ]);

  const persistAnswers = useCallback(
    async (nextAnswers: Record<string, StudentAnswerEntry>) => {
      if (localProgressKey) {
        try {
          window.localStorage.setItem(
            localProgressKey,
            JSON.stringify({
              attemptId: attemptId || undefined,
              answers: nextAnswers,
              expiresAt: expiresAtRef.current,
            })
          );
        } catch {
          // ignore
        }
      }
      if (isPreviewMode || !attemptId || !firebaseUser) return;
      try {
        await updateDoc(doc(db, 'examAttempts', attemptId), {
          answers: nextAnswers,
          updatedAt: new Date().toISOString(),
        });
      } catch {
        // Silent retry on next answer or submit
      }
    },
    [attemptId, isPreviewMode, firebaseUser, localProgressKey]
  );

  const postAttemptToServer = useCallback(
    async (attId: string, record: ExamAttempt, maxTries = 3): Promise<boolean> => {
      const mobileHint = (
        directCandidate?.mobile ||
        studentProfile?.whatsapp ||
        studentProfile?.mobile ||
        ''
      )
        .trim()
        .slice(0, 20);
      const payloadRecord = mobileHint ? { ...record, studentMobile: mobileHint } : record;
      for (let attemptIdx = 0; attemptIdx < maxTries; attemptIdx += 1) {
        try {
          const res = await fetch('/api/public/cbt/attempt', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
            },
            body: JSON.stringify({
              orgId: orgId || tenantContext?.organizationId || 'SALAR-ORG-00001',
              slug: tenantContext?.portalSlug,
              attemptId: attId,
              attempt: payloadRecord,
            }),
          });
          if (res.ok) return true;
        } catch {
          // retry on transient network error
        }
        if (attemptIdx < maxTries - 1) {
          await new Promise((r) => window.setTimeout(r, attemptIdx === 0 ? 400 : 950));
        }
      }
      return false;
    },
    [
      orgId,
      tenantContext?.organizationId,
      tenantContext?.portalSlug,
      directCandidate?.mobile,
      studentProfile?.whatsapp,
      studentProfile?.mobile,
    ]
  );

  const handleSubmitExam = useCallback(
    async (forcedByTimer = false) => {
      if (submitting) return;
      setSubmitting(true);
      setErrorMsg('');
      const graded = gradeExamAttempt(questions, answers);
      const now = new Date().toISOString();

      if (isPreviewMode) {
        setAttemptRecord({
          id: 'preview-attempt',
          examId: exam.id,
          examTitle: exam.title,
          examCode: exam.code,
          studentUid: 'preview',
          studentName: 'Admin CBT Preview',
          startedAt: startedAtRef.current || now,
          submittedAt: now,
          status: 'SUBMITTED',
          answers,
          ...graded,
          finalScore: graded.autoScore,
          manualAdjustment: 0,
        });
        setConfirmSubmit(false);
        setPhase('submitted');
        setSubmitting(false);
        return;
      }

      const resolvedUid = directCandidate?.uid || firebaseUser?.uid || `cand_${Date.now()}`;
      const resolvedName =
        (directCandidate?.name || studentProfile?.name || firebaseUser?.displayName || 'Student').trim() || 'Student';
      const isLocalOnlyId = !attemptId || attemptId.startsWith('att_');
      let resolvedAttemptId =
        attemptId || `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const startedAtIso = attemptRecord?.startedAt || startedAtRef.current || now;
      const rollNum = (directCandidate?.rollNumber || studentProfile?.rollNumber || '').slice(0, 40);
      const clsLevel = (directCandidate?.classLevel || studentProfile?.classLevel || exam.classLevel || '').slice(0, 40);

      // Note: firestoreUpdatePayload intentionally omits totalMarks so student updates satisfy firestore.rules affectedKeys().hasOnly(...)
      const firestoreUpdatePayload = {
        answers,
        questionResults: graded.questionResults,
        autoScore: graded.autoScore,
        finalScore: graded.autoScore,
        percentage: graded.percentage,
        accuracy: graded.accuracy,
        correctCount: graded.correctCount,
        incorrectCount: graded.incorrectCount,
        unattemptedCount: graded.unattemptedCount,
        submittedAt: now,
        status: 'SUBMITTED' as const,
        updatedAt: now,
      };

      const fullSubmittedRecord: ExamAttempt = {
        id: resolvedAttemptId,
        examId: exam.id,
        examTitle: exam.title,
        examCode: (exam.code || '').slice(0, 40),
        studentUid: resolvedUid,
        studentId: studentProfile?.id || resolvedUid,
        studentName: resolvedName.slice(0, 120),
        rollNumber: rollNum,
        classLevel: clsLevel,
        startedAt: startedAtIso,
        totalMarks: graded.totalMarks,
        resultsPublished: true,
        ...firestoreUpdatePayload,
      };

      let dbSaved = false;
      try {
        if (firebaseUser) {
          const tryCreateThenSubmit = async () => {
            const newRef = doc(collection(db, 'examAttempts'));
            const initPayload: Omit<ExamAttempt, 'id'> = {
              examId: exam.id,
              examTitle: exam.title.slice(0, 200),
              examCode: (exam.code || '').slice(0, 40),
              studentUid: firebaseUser.uid,
              studentId: studentProfile?.id || firebaseUser.uid,
              studentName: resolvedName.slice(0, 120),
              rollNumber: rollNum,
              classLevel: clsLevel,
              startedAt: startedAtIso,
              expiresAt: attemptRecord?.expiresAt || new Date().toISOString(),
              status: 'IN_PROGRESS',
              answers: {},
              totalMarks: graded.totalMarks,
              resultsPublished: true,
              createdAt: now,
              updatedAt: now,
            };
            await setDoc(newRef, initPayload);
            await updateDoc(newRef, firestoreUpdatePayload);
            resolvedAttemptId = newRef.id;
            fullSubmittedRecord.id = newRef.id;
            setAttemptId(newRef.id);
          };

          try {
            if (!isLocalOnlyId && attemptId) {
              try {
                await updateDoc(doc(db, 'examAttempts', attemptId), firestoreUpdatePayload);
                dbSaved = true;
              } catch (updErr) {
                const msg = updErr instanceof Error ? updErr.message.toLowerCase() : String(updErr).toLowerCase();
                if (msg.includes('not-found') || msg.includes('no document') || msg.includes('not found')) {
                  await tryCreateThenSubmit();
                  dbSaved = true;
                } else {
                  console.error('Exam attempt DB submit error:', updErr);
                }
              }
            } else {
              await tryCreateThenSubmit();
              dbSaved = true;
            }
          } catch (innerErr) {
            console.error('Exam attempt DB create/submit error:', innerErr);
          }
        }

        const serverSaved = await postAttemptToServer(resolvedAttemptId, fullSubmittedRecord, 3);

        if (!dbSaved && !serverSaved) {
          if (!forcedByTimer) {
            setErrorMsg('Unable to sync exam submission to server. Please check your connection and try again.');
          }
          return;
        }

        triggerAdminCbtRefresh();

        if (localProgressKey) {
          try {
            window.localStorage.setItem(
              localProgressKey,
              JSON.stringify({
                attemptId: resolvedAttemptId,
                answers,
                submittedRecord: fullSubmittedRecord,
              })
            );
          } catch {
            // ignore
          }
        }

        setAttemptRecord(fullSubmittedRecord);
        setConfirmSubmit(false);
        setPhase('submitted');
      } catch (err) {
        if (!forcedByTimer) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to submit exam.');
        }
      } finally {
        setSubmitting(false);
      }
    },
    [
      submitting,
      questions,
      answers,
      isPreviewMode,
      exam,
      attemptId,
      attemptRecord?.startedAt,
      attemptRecord?.expiresAt,
      firebaseUser,
      studentProfile,
      directCandidate,
      localProgressKey,
      postAttemptToServer,
    ]
  );

  handleSubmitRef.current = handleSubmitExam;

  // Countdown timer when active — kept stable across option clicks via handleSubmitRef
  useEffect(() => {
    if (phase !== 'active') return;
    const interval = setInterval(() => {
      const rem = Math.max(0, Math.floor((expiresAtRef.current - Date.now()) / 1000));
      setSecondsLeft(rem);
      if (rem === 0 && examSessionStartedRef.current && Date.now() >= expiresAtRef.current) {
        if (policy.autoSubmitOnExpiry) {
          if (!autoSubmittedRef.current) {
            autoSubmittedRef.current = true;
            void handleSubmitRef.current(true);
          }
        } else {
          setTimeExpiredModalOpen(true);
        }
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [phase, policy.autoSubmitOnExpiry]);

  const handleStartExam = async (clearPreviousAnswers = false) => {
    if (questions.length === 0) {
      setErrorMsg('This examination has no questions yet.');
      return;
    }

    setErrorMsg('');
    setEarlyLockNotice('');
    setTimeExpiredModalOpen(false);
    autoSubmittedRef.current = false;

    const now = new Date();
    const expires = new Date(now.getTime() + totalDurationSeconds * 1000);
    startedAtRef.current = now.toISOString();

    if (isPreviewMode) {
      expiresAtRef.current = expires.getTime();
      setSecondsLeft(totalDurationSeconds);
      examSessionStartedRef.current = true;
      setPhase('active');
      return;
    }

    if (!firebaseUser && !directCandidate) return;

    if (attemptId && attemptRecord?.status === 'IN_PROGRESS') {
      const resumeEval = evaluateResumeAttemptState(attemptRecord, safeDurationMinutes, now.getTime());
      if (resumeEval.hasValidFutureWindow && !clearPreviousAnswers) {
        expiresAtRef.current = new Date(attemptRecord.expiresAt!).getTime();
        startedAtRef.current = attemptRecord.startedAt || now.toISOString();
        setSecondsLeft(resumeEval.remainingSeconds);
      } else {
        // Grant a clean fresh window so resuming an expired IN_PROGRESS attempt NEVER auto-submits 1s later
        expiresAtRef.current = expires.getTime();
        setSecondsLeft(totalDurationSeconds);
        if (clearPreviousAnswers) {
          setAnswers({});
        }
        if (localProgressKey) {
          try {
            window.localStorage.setItem(
              localProgressKey,
              JSON.stringify({
                attemptId,
                answers: clearPreviousAnswers ? {} : answers,
                expiresAt: expires.getTime(),
              })
            );
          } catch {
            // ignore
          }
        }
        void postAttemptToServer(attemptId, {
          ...attemptRecord,
          expiresAt: expires.toISOString(),
          updatedAt: now.toISOString(),
        });
      }
      setExpiredResumeInfo(null);
      examSessionStartedRef.current = true;
      setPhase('active');
      return;
    }

    const totalMarks = questions.reduce((sum, q) => sum + Number(q.positiveMarks || 4), 0);

    if (!firebaseUser && directCandidate) {
      const localAttId = `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const directAttempt: ExamAttempt = {
        id: localAttId,
        examId: exam.id,
        examTitle: exam.title,
        examCode: exam.code,
        studentUid: directCandidate.uid,
        studentId: directCandidate.uid,
        studentName: directCandidate.name,
        rollNumber: directCandidate.rollNumber,
        classLevel: directCandidate.classLevel,
        startedAt: now.toISOString(),
        expiresAt: expires.toISOString(),
        status: 'IN_PROGRESS',
        answers: {},
        totalMarks,
        resultsPublished: true,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
      setAttemptId(localAttId);
      setAttemptRecord(directAttempt);
      void postAttemptToServer(localAttId, directAttempt);
      expiresAtRef.current = expires.getTime();
      setSecondsLeft(totalDurationSeconds);
      examSessionStartedRef.current = true;
      setPhase('active');
      return;
    }

    const newAttRef = doc(collection(db, 'examAttempts'));
    const payload: Omit<ExamAttempt, 'id'> = {
      examId: exam.id,
      examTitle: exam.title.slice(0, 200),
      examCode: (exam.code || '').slice(0, 40),
      studentUid: firebaseUser!.uid,
      studentId: studentProfile?.id || firebaseUser!.uid,
      studentName: (studentProfile?.name || firebaseUser!.displayName || 'Student').slice(0, 120),
      rollNumber: (studentProfile?.rollNumber || '').slice(0, 40),
      classLevel: (studentProfile?.classLevel || exam.classLevel || '').slice(0, 40),
      startedAt: now.toISOString(),
      expiresAt: expires.toISOString(),
      status: 'IN_PROGRESS',
      answers: {},
      totalMarks,
      resultsPublished: true,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    try {
      await setDoc(newAttRef, payload);
      setAttemptId(newAttRef.id);
      setAttemptRecord({ id: newAttRef.id, ...payload });
      void postAttemptToServer(newAttRef.id, { id: newAttRef.id, ...payload });
      expiresAtRef.current = expires.getTime();
      setSecondsLeft(totalDurationSeconds);
      examSessionStartedRef.current = true;
      setPhase('active');
    } catch (err) {
      // Fallback gracefully to server-tracked attempt if cloud write is blocked by browser extension
      const fallbackAttId = `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const fallbackAttempt: ExamAttempt = { id: fallbackAttId, ...payload };
      const ok = await postAttemptToServer(fallbackAttId, fallbackAttempt);
      if (ok) {
        setAttemptId(fallbackAttId);
        setAttemptRecord(fallbackAttempt);
        expiresAtRef.current = expires.getTime();
        setSecondsLeft(totalDurationSeconds);
        examSessionStartedRef.current = true;
        setPhase('active');
      } else {
        handleFirestoreError(err, OperationType.CREATE, `examAttempts/${newAttRef.id}`);
      }
    }
  };

  const currentQuestion = questions[currentIdx];

  const updateCurrentResponse = (val: string, toggleReview?: boolean) => {
    if (!currentQuestion) return;
    const prevEntry = answers[currentQuestion.id] || { response: '' };
    const next: Record<string, StudentAnswerEntry> = {
      ...answers,
      [currentQuestion.id]: {
        response: val,
        markedForReview: toggleReview !== undefined ? toggleReview : prevEntry.markedForReview,
        visited: true,
      },
    };
    setAnswers(next);
    persistAnswers(next);
  };

  const toggleMultiOption = (optId: string) => {
    if (!currentQuestion) return;
    const existingStr = answers[currentQuestion.id]?.response || '';
    const set = new Set(
      existingStr
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    );
    if (set.has(optId)) set.delete(optId);
    else set.add(optId);
    updateCurrentResponse(Array.from(set).sort().join(','));
  };

  const formatTimer = formatCbtClock;

  const paletteCounts = useMemo(() => {
    let answered = 0;
    let review = 0;
    let unanswered = 0;
    questions.forEach((q) => {
      const a = answers[q.id];
      if (a?.markedForReview) review += 1;
      else if (a?.response && a.response.trim()) answered += 1;
      else unanswered += 1;
    });
    return { answered, review, unanswered };
  }, [questions, answers]);

  const subjectSections = useMemo(() => {
    const groups = new Map<string, number[]>();
    questions.forEach((q, idx) => {
      const subj = (q.subject || exam.subject || '').trim();
      if (!subj) return;
      const list = groups.get(subj) || [];
      list.push(idx);
      groups.set(subj, list);
    });
    if (groups.size < 2) return [];
    return sortSubjectNames(Array.from(groups.keys())).map((subject) => {
      const indices = groups.get(subject) || [];
      const answeredCount = indices.filter((i) => {
        const a = answers[questions[i]?.id];
        return Boolean(a?.response && a.response.trim());
      }).length;
      return {
        subject,
        indices,
        firstIdx: indices[0] ?? 0,
        answeredCount,
        totalCount: indices.length,
      };
    });
  }, [questions, answers, exam.subject]);

  const earlySubmitCheck = useMemo(
    () =>
      evaluateEarlySubmitAvailability({
        policy,
        totalDurationSeconds,
        secondsLeft,
        isPreviewMode,
      }),
    [policy, totalDurationSeconds, secondsLeft, isPreviewMode]
  );

  const handleRequestSubmit = () => {
    setEarlyLockNotice('');
    if (!earlySubmitCheck.allowed) {
      setEarlyLockNotice(
        earlySubmitCheck.reason ||
          'Early submission before the exam timer finishes is locked by your institute.'
      );
      return;
    }
    setEarlySubmitChecked(false);
    setConfirmSubmit(true);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-8 text-center">
          <p className="font-mono text-sm text-slate-600">Loading Examination Paper...</p>
        </div>
      </div>
    );
  }

  // Phase 1: Instructions
  if (phase === 'instructions') {
    return (
      <div className="min-h-screen bg-[#F8FAFC] p-4 sm:p-8 flex items-center justify-center">
        <div className="max-w-2xl w-full bg-white border border-[#E2E8F0] rounded-xl overflow-hidden shadow-sm">
          <div className="bg-[#0032A0] text-white px-6 py-5 flex items-center justify-between">
            <div>
              <p className="text-xs font-mono text-blue-100 uppercase">
                {isPreviewMode ? 'Admin CBT Simulator' : 'Online Computer-Based Test'} · {exam.code}
              </p>
              <h1 className="font-display text-xl font-bold mt-0.5">{exam.title}</h1>
            </div>
            <button
              type="button"
              onClick={onExit}
              className="px-3 py-1.5 text-xs font-semibold bg-white/15 hover:bg-white/25 rounded-lg"
            >
              Exit
            </button>
          </div>

          <div className="p-4 sm:p-6 space-y-5">
            <div className="grid grid-cols-3 gap-2 sm:gap-3 text-center">
              <div className="p-3 bg-slate-50 border border-[#E2E8F0] rounded-lg">
                <p className="text-[11px] font-mono text-slate-500">QUESTIONS</p>
                <p className="font-mono text-lg font-bold text-[#0F172A] tabular-nums">{questions.length}</p>
              </div>
              <div className="p-3 bg-slate-50 border border-[#E2E8F0] rounded-lg">
                <p className="text-[11px] font-mono text-slate-500">DURATION</p>
                <p className="font-mono text-lg font-bold text-[#0F172A] tabular-nums">{safeDurationMinutes} min</p>
              </div>
              <div className="p-3 bg-slate-50 border border-[#E2E8F0] rounded-lg">
                <p className="text-[11px] font-mono text-slate-500">TOTAL MARKS</p>
                <p className="font-mono text-lg font-bold text-[#0032A0] tabular-nums">{exam.totalMarks}</p>
              </div>
            </div>

            {expiredResumeInfo && (
              <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg space-y-2 text-xs text-amber-900">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold">
                      {expiredResumeInfo.savedCount > 0
                        ? `Previous incomplete session detected (${expiredResumeInfo.savedCount} saved answers)`
                        : 'Earlier abandoned session had 0 saved answers'}
                    </p>
                    <p className="text-amber-800 leading-relaxed">
                      {expiredResumeInfo.savedCount > 0
                        ? 'Your previous timer window ended while you were away. Click "Resume & Continue Exam" to continue with your saved answers on a fresh timer, or submit those saved answers now.'
                        : `Your earlier test window expired without any saved answers. Clicking Start / Resume will begin with a fresh ${safeDurationMinutes}-minute timer.`}
                    </p>
                  </div>
                </div>
              </div>
            )}

            <div className="border border-[#E2E8F0] rounded-lg p-4 space-y-2 text-xs text-slate-700 leading-relaxed">
              <h2 className="font-display font-bold text-sm text-[#0F172A]">Examination Instructions</h2>
              <p className="whitespace-pre-wrap">
                {exam.instructions ||
                  '1. Answers are auto-saved continuously.\n2. The countdown timer is enforced on submission.\n3. Use the Question Palette to jump directly to any question or mark items for review.\n4. Do not refresh or close the browser tab until you click Submit Exam.'}
              </p>
              {!policy.allowEarlySubmit && (
                <p className="text-[11px] font-medium text-[#0032A0] pt-1">
                  Note: Early submission before the full {safeDurationMinutes}-minute timer completes is locked for this exam.
                </p>
              )}
              {policy.allowEarlySubmit && policy.earlySubmitLockMinutes > 0 && (
                <p className="text-[11px] font-medium text-[#0032A0] pt-1">
                  Note: Early submission is locked during the first {policy.earlySubmitLockMinutes} minutes to prevent accidental submits.
                </p>
              )}
            </div>

            {errorMsg && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{errorMsg}</div>
            )}

            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
                className="mt-0.5"
              />
              <span>I have read the marking scheme and examination instructions and am ready to begin.</span>
            </label>

            <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={onExit}
                className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg text-slate-700"
              >
                Cancel
              </button>
              {expiredResumeInfo && expiredResumeInfo.savedCount > 0 && (
                <button
                  type="button"
                  disabled={submitting || !agreed}
                  onClick={() => void handleSubmitExam(false)}
                  className="px-4 py-2 text-xs font-semibold border border-emerald-600 text-emerald-700 hover:bg-emerald-50 rounded-lg disabled:opacity-50"
                >
                  {submitting ? 'Submitting...' : 'Submit Saved Answers Now'}
                </button>
              )}
              <button
                type="button"
                disabled={!agreed || questions.length === 0}
                onClick={() => void handleStartExam(false)}
                className="px-5 py-2.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-50"
              >
                {attemptRecord?.status === 'IN_PROGRESS'
                  ? expiredResumeInfo && expiredResumeInfo.savedCount > 0
                    ? 'Resume & Continue Exam'
                    : expiredResumeInfo
                    ? 'Start Fresh Session'
                    : 'Resume Examination'
                  : 'Start Examination'}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Phase 3: Submitted Scorecard with Confetti Celebration
  if (phase === 'submitted' && attemptRecord) {
    return (
      <ExamScorecardView
        exam={exam}
        questions={questions}
        attemptRecord={attemptRecord}
        instituteName={instituteName || tenantContext?.instituteName}
        onExit={onExit}
      />
    );
  }

  // Phase 2: Active CBT Interface
  const currentEntry = currentQuestion ? answers[currentQuestion.id] : undefined;

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
      {/* Top CBT Header */}
      <header className="bg-[#0032A0] text-white px-3 sm:px-6 h-14 flex items-center justify-between gap-2 sm:gap-4 sticky top-0 z-30">
        <div className="min-w-0">
          <p className="font-display font-bold text-xs sm:text-sm truncate">{exam.title}</p>
          <p className="text-[11px] font-mono text-blue-100 truncate">
            {exam.code} · {isPreviewMode ? 'PREVIEW' : studentProfile?.rollNumber || 'CBT'}
          </p>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <div
            className={`inline-flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg font-mono text-xs font-bold tabular-nums ${
              secondsLeft <= 300 ? 'bg-red-600 text-white' : 'bg-white text-[#0032A0]'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            {formatTimer(secondsLeft)}
          </div>
          <button
            type="button"
            onClick={() => setPaletteOpen((v) => !v)}
            className="lg:hidden min-h-[38px] min-w-[38px] inline-flex items-center justify-center p-2 bg-white/15 rounded-lg"
            aria-label="Toggle question palette"
          >
            <Grid className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleRequestSubmit}
            className={`inline-flex items-center gap-1 sm:gap-1.5 px-3 sm:px-3.5 min-h-[38px] py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              earlySubmitCheck.allowed
                ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                : 'bg-white/15 hover:bg-white/25 text-white border border-white/25'
            }`}
            title={
              earlySubmitCheck.allowed
                ? 'Review and submit exam'
                : earlySubmitCheck.reason || 'Early submission locked'
            }
          >
            {earlySubmitCheck.allowed ? (
              <>
                <Send className="w-3.5 h-3.5" />
                Submit
              </>
            ) : (
              <>
                <Lock className="w-3.5 h-3.5" />
                {policy.allowEarlySubmit
                  ? `Locked (${formatTimer(earlySubmitCheck.lockRemainingSeconds)})`
                  : 'Submit Locked'}
              </>
            )}
          </button>
        </div>
      </header>

      {earlyLockNotice && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-2.5 text-xs text-amber-900">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-amber-700 shrink-0" />
              <span className="font-medium">{earlyLockNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setEarlyLockNotice('')}
              className="p-1 text-amber-700 hover:bg-amber-100 rounded"
              aria-label="Dismiss notice"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Subject Section Tabs (PCM / PCMB / Mental Ability / Other) */}
      {subjectSections.length >= 2 && (
        <div className="bg-white border-b border-[#E2E8F0] px-3 sm:px-6 py-2">
          <div className="max-w-7xl mx-auto flex items-center gap-2 overflow-x-auto no-scrollbar">
            <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-400 shrink-0 mr-1">
              Sections:
            </span>
            {subjectSections.map((sec) => {
              const style = getSubjectBadgeStyle(sec.subject);
              const isActive = (currentQuestion?.subject || exam.subject || '').trim() === sec.subject;
              return (
                <button
                  key={sec.subject}
                  type="button"
                  onClick={() => setCurrentIdx(sec.firstIdx)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap transition-colors shrink-0 ${
                    isActive ? style.chipActive : style.chipIdle
                  }`}
                >
                  <span>{sec.subject}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums ${
                      isActive ? 'bg-white/20 text-white' : 'bg-white text-slate-600'
                    }`}
                  >
                    {sec.answeredCount}/{sec.totalCount}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="flex-1 flex flex-col lg:flex-row max-w-7xl w-full mx-auto p-4 gap-5">
        {/* Question Area */}
        <div className="flex-1 bg-white border border-[#E2E8F0] rounded-xl flex flex-col justify-between overflow-hidden">
          {currentQuestion ? (
            <>
              <div className="p-5 sm:p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E2E8F0]">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                    <span className="font-bold text-[#0032A0]">
                      Question {currentIdx + 1} of {questions.length}
                    </span>
                    {(currentQuestion.subject || exam.subject) && (
                      <span
                        className={`px-2 py-0.5 rounded border text-[10px] font-bold uppercase tracking-wide ${
                          getSubjectBadgeStyle(currentQuestion.subject || exam.subject).badge
                        }`}
                      >
                        {currentQuestion.subject || exam.subject}
                      </span>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="text-slate-600">
                      {currentQuestion.questionType === 'SINGLE_MCQ'
                        ? 'Single Choice'
                        : currentQuestion.questionType === 'MULTI_MCQ'
                        ? 'Multiple Choice'
                        : currentQuestion.questionType === 'INTEGER'
                        ? 'Integer Type'
                        : currentQuestion.questionType === 'NUMERICAL'
                        ? 'Numerical Value'
                        : currentQuestion.questionType === 'MATRIX'
                        ? 'Matrix Match'
                        : currentQuestion.questionType === 'PASSAGE'
                        ? 'Passage Based'
                        : currentQuestion.questionType}
                    </span>
                  </div>
                  <div className="text-xs font-mono">
                    <span className="text-emerald-700 font-semibold">+{currentQuestion.positiveMarks}</span>
                    {' / '}
                    <span className="text-red-600 font-semibold">-{currentQuestion.negativeMarks}</span>
                  </div>
                </div>

                {(currentQuestion.passageImageUrl || currentQuestion.passageText) && (
                  <div className="rounded-lg border border-teal-200 bg-teal-50/40 p-3 space-y-2">
                    <p className="text-[11px] font-mono font-bold uppercase tracking-wider text-teal-800">
                      {currentQuestion.passageLabel || 'Passage / Comprehension'}
                    </p>
                    {currentQuestion.passageText && (
                      <div className="text-sm text-slate-800 leading-relaxed">
                        <MathText text={currentQuestion.passageText} />
                      </div>
                    )}
                    {currentQuestion.passageImageUrl && (
                      <button
                        type="button"
                        onClick={() => setZoomImageUrl(currentQuestion.passageImageUrl || null)}
                        className="block text-left bg-white p-1.5 rounded border border-teal-100 hover:border-teal-400 transition-colors"
                        title="Click to zoom passage"
                      >
                        <img
                          src={currentQuestion.passageImageUrl}
                          alt={currentQuestion.passageLabel || 'Passage'}
                          referrerPolicy="no-referrer"
                          className="max-h-[300px] max-w-full w-auto h-auto object-contain block"
                        />
                      </button>
                    )}
                  </div>
                )}

                {currentQuestion.questionText && (
                  <div className="text-base text-[#0F172A] leading-relaxed">
                    <MathText text={currentQuestion.questionText} />
                  </div>
                )}

                {currentQuestion.questionImageUrl && (
                  brokenImageIds[currentQuestion.id] ? (
                    <div className="p-4 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-800 flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>
                        Question {currentIdx + 1} diagram could not be loaded. Please ask your faculty to re-upload this image from Exams Management.
                      </span>
                    </div>
                  ) : (
                    <div className="relative inline-block group max-w-full bg-white">
                      <button
                        type="button"
                        onClick={() => setZoomImageUrl(currentQuestion.questionImageUrl || null)}
                        className="block text-left bg-white overflow-hidden transition-opacity hover:opacity-95"
                        title="Click to zoom diagram"
                      >
                        <img
                          src={currentQuestion.questionImageUrl}
                          alt={`Question ${currentIdx + 1}`}
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setBrokenImageIds((prev) => ({ ...prev, [currentQuestion.id]: true }))
                          }
                          className="max-h-[680px] max-w-full w-auto h-auto object-contain block"
                        />
                      </button>
                      <span className="mt-1 inline-flex items-center gap-1 text-[11px] font-mono text-slate-400">
                        <ZoomIn className="w-3 h-3" />
                        Tap to zoom
                      </span>
                    </div>
                  )
                )}

                {/* Options / Input */}
                {(currentQuestion.questionType === 'SINGLE_MCQ' ||
                  currentQuestion.questionType === 'IMAGE_BASED' ||
                  (currentQuestion.questionType === 'PASSAGE' && !String(currentQuestion.correctAnswer || '').includes(',')) ||
                  (currentQuestion.questionType === 'MATRIX' && !isMatrixGridFormat(currentQuestion.correctAnswer))) && (
                  <div className="space-y-2.5 pt-2">
                    {(currentQuestion.options && currentQuestion.options.length > 0
                      ? currentQuestion.options
                      : [
                          { id: 'A', text: '' },
                          { id: 'B', text: '' },
                          { id: 'C', text: '' },
                          { id: 'D', text: '' },
                        ]
                    ).map((opt) => {
                      const selected = currentEntry?.response === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => updateCurrentResponse(opt.id)}
                          className={`w-full text-left p-3.5 rounded-lg border flex items-start gap-3 transition-colors ${
                            selected
                              ? 'border-[#0032A0] bg-blue-50/70 text-[#0F172A]'
                              : 'border-[#E2E8F0] hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <span
                            className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-mono font-bold shrink-0 ${
                              selected ? 'bg-[#0032A0] text-white' : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {opt.id}
                          </span>
                          <div className="text-sm pt-0.5">
                            {opt.text ? (
                              <MathText text={opt.text} />
                            ) : (
                              <span className="text-xs font-mono text-slate-500">Option {opt.id}</span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {(currentQuestion.questionType === 'MULTI_MCQ' ||
                  (currentQuestion.questionType === 'PASSAGE' && String(currentQuestion.correctAnswer || '').includes(','))) && (
                  <div className="space-y-2.5 pt-2">
                    <p className="text-xs font-mono text-slate-500">Select all correct options:</p>
                    {(currentQuestion.options && currentQuestion.options.length > 0
                      ? currentQuestion.options
                      : [
                          { id: 'A', text: '' },
                          { id: 'B', text: '' },
                          { id: 'C', text: '' },
                          { id: 'D', text: '' },
                        ]
                    ).map((opt) => {
                      const chosen = (currentEntry?.response || '')
                        .split(',')
                        .map((s) => s.trim())
                        .includes(opt.id);
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => toggleMultiOption(opt.id)}
                          className={`w-full text-left p-3.5 rounded-lg border flex items-start gap-3 transition-colors ${
                            chosen
                              ? 'border-[#0032A0] bg-blue-50/70 text-[#0F172A]'
                              : 'border-[#E2E8F0] hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <span
                            className={`w-6 h-6 rounded flex items-center justify-center text-xs font-mono font-bold shrink-0 ${
                              chosen ? 'bg-[#0032A0] text-white' : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {opt.id}
                          </span>
                          <div className="text-sm pt-0.5">
                            {opt.text ? (
                              <MathText text={opt.text} />
                            ) : (
                              <span className="text-xs font-mono text-slate-500">Option {opt.id}</span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {(currentQuestion.questionType === 'NUMERICAL' ||
                  currentQuestion.questionType === 'INTEGER') && (
                  <div className="pt-2 max-w-xs">
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Enter {currentQuestion.questionType === 'INTEGER' ? 'Integer' : 'Numerical'} Answer
                    </label>
                    <input
                      type="text"
                      value={currentEntry?.response || ''}
                      onChange={(e) => updateCurrentResponse(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                        }
                      }}
                      placeholder="Type numeric value..."
                      className="w-full px-3.5 py-2.5 text-base font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
                    />
                  </div>
                )}

                {currentQuestion.questionType === 'MATRIX' &&
                  isMatrixGridFormat(currentQuestion.correctAnswer) && (
                    <div className="pt-2 space-y-2.5">
                      <p className="text-xs font-semibold text-slate-700">
                        Match each row (A–D) with one or more options (p–s):
                      </p>
                      <MatrixMatchGrid
                        activeColor="blue"
                        value={currentEntry?.response || ''}
                        onChange={(nextVal) => updateCurrentResponse(nextVal)}
                      />
                      {currentEntry?.response && (
                        <p className="text-xs font-mono text-[#0032A0] font-semibold">
                          Selected: {currentEntry.response}
                        </p>
                      )}
                    </div>
                  )}
              </div>

              {/* Action Bar */}
              <div className="px-4 sm:px-5 py-3.5 border-t border-[#E2E8F0] bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => updateCurrentResponse('', false)}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-700 rounded-lg"
                  >
                    <Eraser className="w-3.5 h-3.5" />
                    Clear Response
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      updateCurrentResponse(currentEntry?.response || '', !currentEntry?.markedForReview);
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-semibold border rounded-lg ${
                      currentEntry?.markedForReview
                        ? 'bg-amber-100 border-amber-300 text-amber-900'
                        : 'bg-white border-[#E2E8F0] text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <Bookmark className="w-3.5 h-3.5" />
                    {currentEntry?.markedForReview ? 'Marked for Review' : 'Mark for Review'}
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:flex items-center gap-2">
                  <button
                    type="button"
                    disabled={currentIdx === 0}
                    onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
                    className="inline-flex items-center justify-center gap-1 px-3 py-2 min-h-[40px] text-xs font-semibold border border-[#E2E8F0] bg-white rounded-lg disabled:opacity-40"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    Previous
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (currentIdx < questions.length - 1) setCurrentIdx((i) => i + 1);
                      else handleRequestSubmit();
                    }}
                    className="inline-flex items-center justify-center gap-1 px-4 py-2 min-h-[40px] text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a]"
                  >
                    {currentIdx < questions.length - 1 ? (
                      <>
                        Save &amp; Next
                        <ChevronRight className="w-4 h-4" />
                      </>
                    ) : earlySubmitCheck.allowed ? (
                      'Review & Submit'
                    ) : (
                      'Finish Review'
                    )}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="p-10 text-center text-sm text-slate-500">No questions available in this paper.</div>
          )}
        </div>

        {/* Question Palette Sidebar */}
        <aside
          className={`${
            paletteOpen ? 'fixed inset-0 z-50 bg-white p-5 pb-8 overflow-y-auto' : 'hidden'
          } lg:block lg:w-72 shrink-0 bg-white border border-[#E2E8F0] rounded-xl p-4 h-fit space-y-4`}
        >
          <div className="flex items-center justify-between">
            <h3 className="font-display font-bold text-sm text-[#0F172A]">Question Palette</h3>
            <button type="button" onClick={() => setPaletteOpen(false)} className="lg:hidden p-1.5 text-slate-500 rounded-lg hover:bg-slate-100">
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2 text-[11px] font-mono text-center">
            <div className="p-2 bg-emerald-50 border border-emerald-200 rounded text-emerald-800">
              {paletteCounts.answered} Ans
            </div>
            <div className="p-2 bg-amber-50 border border-amber-200 rounded text-amber-800">
              {paletteCounts.review} Rev
            </div>
            <div className="p-2 bg-slate-100 border border-[#E2E8F0] rounded text-slate-600">
              {paletteCounts.unanswered} Left
            </div>
          </div>

          {subjectSections.length >= 2 ? (
            <div className="space-y-4">
              {subjectSections.map((sec) => {
                const secStyle = getSubjectBadgeStyle(sec.subject);
                return (
                  <div key={sec.subject} className="space-y-2">
                    <div className={`flex items-center justify-between px-2.5 py-1 rounded-md border text-[11px] font-bold ${secStyle.headerBg} ${secStyle.headerText}`}>
                      <span className="inline-flex items-center gap-1.5">
                        <span className={`w-2 h-2 rounded-full ${secStyle.dot}`} />
                        {sec.subject}
                      </span>
                      <span className="font-mono text-[10px] tabular-nums">
                        {sec.answeredCount}/{sec.totalCount}
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-2">
                      {sec.indices.map((idx) => {
                        const q = questions[idx];
                        const entry = answers[q.id];
                        const isCurr = idx === currentIdx;
                        let style = 'bg-slate-100 text-slate-700 border-[#E2E8F0]';
                        if (entry?.markedForReview) style = 'bg-amber-500 text-white border-amber-600';
                        else if (entry?.response && entry.response.trim()) style = 'bg-emerald-600 text-white border-emerald-700';
                        return (
                          <button
                            key={q.id}
                            type="button"
                            onClick={() => {
                              setCurrentIdx(idx);
                              setPaletteOpen(false);
                            }}
                            className={`h-10 rounded-lg border font-mono text-xs font-bold transition-all ${style} ${
                              isCurr ? 'ring-2 ring-[#0032A0] ring-offset-1' : ''
                            }`}
                          >
                            {idx + 1}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-5 gap-2">
              {questions.map((q, idx) => {
                const entry = answers[q.id];
                const isCurr = idx === currentIdx;
                let style = 'bg-slate-100 text-slate-700 border-[#E2E8F0]';
                if (entry?.markedForReview) style = 'bg-amber-500 text-white border-amber-600';
                else if (entry?.response && entry.response.trim()) style = 'bg-emerald-600 text-white border-emerald-700';

                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => {
                      setCurrentIdx(idx);
                      setPaletteOpen(false);
                    }}
                    className={`h-10 rounded-lg border font-mono text-xs font-bold transition-all ${style} ${
                      isCurr ? 'ring-2 ring-[#0032A0] ring-offset-1' : ''
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
          )}
        </aside>
      </div>

      {/* Confirm Submit Modal */}
      {confirmSubmit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-md max-h-[92dvh] overflow-y-auto p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 text-[#0032A0]">
                <AlertCircle className="w-5 h-5" />
                <h3 className="font-display font-bold text-base text-[#0F172A]">Confirm Exam Submission</h3>
              </div>
              <span className="px-2.5 py-1 rounded bg-slate-100 text-[11px] font-mono font-bold text-slate-700 tabular-nums">
                {formatTimer(secondsLeft)} left
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center text-xs font-mono">
              <div className="p-2.5 bg-emerald-50 rounded-lg">
                <p className="text-emerald-700 font-bold text-base">{paletteCounts.answered}</p>
                <p className="text-slate-600">Answered</p>
              </div>
              <div className="p-2.5 bg-amber-50 rounded-lg">
                <p className="text-amber-700 font-bold text-base">{paletteCounts.review}</p>
                <p className="text-slate-600">Review</p>
              </div>
              <div className="p-2.5 bg-slate-100 rounded-lg">
                <p className="text-slate-700 font-bold text-base">{paletteCounts.unanswered}</p>
                <p className="text-slate-600">Unanswered</p>
              </div>
            </div>

            {earlySubmitCheck.isEarly && !isPreviewMode && (
              <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-lg space-y-2.5 text-xs text-amber-900">
                <div className="flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">
                      Submitting Early — {formatTimer(secondsLeft)} Time Still Remaining
                    </p>
                    <p className="text-amber-800 mt-0.5 leading-relaxed">
                      Once submitted, you cannot return to change answers or use the remaining time.
                    </p>
                  </div>
                </div>
                {earlySubmitCheck.needsCheckboxConfirm && (
                  <label className="flex items-start gap-2 pt-1 text-xs font-medium text-amber-950 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={earlySubmitChecked}
                      onChange={(e) => setEarlySubmitChecked(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>I understand my exam time is not over and I want to submit early now.</span>
                  </label>
                )}
              </div>
            )}

            {errorMsg && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{errorMsg}</div>
            )}

            <p className="text-xs text-slate-600">
              Once submitted, answers cannot be modified. Proceed to calculate your scorecard?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmSubmit(false)}
                className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg"
              >
                Continue Test
              </button>
              <button
                type="button"
                disabled={
                  submitting ||
                  (earlySubmitCheck.needsCheckboxConfirm && !earlySubmitChecked)
                }
                onClick={() => void handleSubmitExam(false)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                {submitting ? 'Submitting...' : 'Confirm & Submit'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Time Expired Prompt Modal (when Auto-Submit on Expiry is disabled) */}
      {timeExpiredModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-md p-6 space-y-4 shadow-xl">
            <div className="flex items-center gap-2.5 text-red-600">
              <Clock className="w-5 h-5" />
              <h3 className="font-display font-bold text-base text-[#0F172A]">Examination Time Ended</h3>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              The allocated {safeDurationMinutes}-minute timer for this examination has reached 00:00:00. All your
              saved responses are preserved ({paletteCounts.answered} answered, {paletteCounts.review} marked for
              review). Click below to finalize and view your scorecard.
            </p>
            {errorMsg && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{errorMsg}</div>
            )}
            <div className="flex justify-end">
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSubmitExam(true)}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                {submitting ? 'Submitting...' : 'Submit Examination Now'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Zoomed Diagram Lightbox */}
      {zoomImageUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/80 p-4"
          onClick={() => setZoomImageUrl(null)}
        >
          <div
            className="relative bg-white rounded-xl p-3 max-w-4xl max-h-[90vh] overflow-auto shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setZoomImageUrl(null)}
              className="absolute top-3 right-3 p-1.5 rounded-lg bg-slate-900/75 text-white hover:bg-slate-900"
              aria-label="Close zoomed diagram"
            >
              <X className="w-4 h-4" />
            </button>
            <img
              src={zoomImageUrl}
              alt="Zoomed question diagram"
              referrerPolicy="no-referrer"
              className="max-w-full max-h-[82vh] object-contain mx-auto rounded-lg"
            />
          </div>
        </div>
      )}
    </div>
  );
};
