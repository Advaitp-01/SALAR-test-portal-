import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  notifyCloudAuthNeeded,
  onSnapshot,
  orderBy,
  query,
  updateDoc,
  writeBatch,
} from '../../lib/tenantDb';
import {
  BarChart3,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Database,
  Edit2,
  FileText,
  Folder,
  FolderPlus,
  Globe,
  ImagePlus,
  KeyRound,
  Layers,
  Play,
  Plus,
  ScanText,
  Search,
  Share2,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import {
  isMatrixGridFormat,
  isValidImageFile,
  normalizeMatrixAnswerKey,
  normalizeMultiAnswerKey,
  parseQuickAnswerKeys,
  sanitizeNumericalInput,
  sortImageFilesNaturally,
  getSubjectBadgeStyle,
  summarizeBulkDrafts,
  summarizeSubjects,
  toggleMultiAnswerOption,
  validateBulkDrafts,
  type BulkImageDraft,
  type BulkQuestionMode,
} from '../../lib/bulkImageUtils';
import {
  cloneExamIsolated,
  deleteExamCompletely,
  detectBulkQuestionImagesWithAI,
  extractMathQuestionsWithOCR,
  importBankQuestionsIntoExam,
  publishPublicCbtSnapshot,
  scanAnswerKeySheetWithAI,
  toggleExamStatus,
  uploadFileToServer,
} from '../../lib/portalService';
import { useAuth } from '../../context/AuthContext';
import { mergeExamAttempts, useAdminServerCbtSync } from '../../lib/cbtAdminSync';
import {
  validatePdfQuestionDrafts,
  type DetectedPassageEntry,
  type DetectedPdfAnswerEntry,
  type PdfQuestionDraft,
} from '../../lib/pdfQuestionUtils';
import { CBTExamInterface } from '../CBTExamInterface';
import { MatrixMatchGrid } from '../common/MatrixMatchGrid';
import { MathText } from '../MathText';
import { PdfQuestionImportPanel } from './PdfQuestionImportPanel';
import { ShareExamModal } from './ShareExamModal';
import type {
  Batch,
  Exam,
  ExamAttempt,
  ExamQuestion,
  Question,
  QuestionType,
  StudentProfile,
} from '../../types/portal';

interface ToastItem {
  id: string;
  message: string;
  variant?: 'success' | 'error';
}

const EXAM_TAG_PRESETS: Array<{
  label: string;
  target: Exam['target'];
  pos: number;
  neg: number;
  defaultInstructions: string;
}> = [
  {
    label: 'JEE Mains (+4/-1)',
    target: 'JEE Main',
    pos: 4,
    neg: 1,
    defaultInstructions: 'Read each question carefully. Marks: +4 correct, -1 wrong.',
  },
  {
    label: 'JEE Advanced (+4/-1)',
    target: 'JEE Advanced',
    pos: 4,
    neg: 1,
    defaultInstructions: 'Read each question carefully. Marks: +4 correct, -1 wrong.',
  },
  {
    label: 'MHT-CET (+2/-0)',
    target: 'MHT-CET',
    pos: 2,
    neg: 0,
    defaultInstructions: 'Read each question carefully. Marks: +2 correct, 0 negative marking.',
  },
  {
    label: 'NEET (+4/-1)',
    target: 'NEET',
    pos: 4,
    neg: 1,
    defaultInstructions: 'Read each question carefully. Marks: +4 correct, -1 wrong.',
  },
  {
    label: 'PCMB Foundation (+4/-0)',
    target: 'PCMB Foundation',
    pos: 4,
    neg: 0,
    defaultInstructions: 'Read each question carefully. Marks: +4 correct, 0 negative marking.',
  },
];

const PRESET_CLASS_OPTIONS = [
  'Class 7th',
  'Class 8th',
  'Class 9th',
  'Class 10th',
  'Class 11th',
  'Class 12th',
  'Dropper / Repeater',
  'All Classes',
];

const SUBJECT_OPTIONS = [
  'Combined PCMB',
  'Physics',
  'Chemistry',
  'Mathematics',
  'Biology',
  'Combined PCM',
];

const QUESTION_SUBJECT_OPTIONS = [
  'Physics',
  'Chemistry',
  'Mathematics',
  'Biology',
  'Mental Ability',
  'Other',
  'Combined PCMB',
  'Combined PCM',
];

function generateExamCode(prefix = 'EX'): string {
  const clean = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4) || 'EX';
  return `${clean}-${1000 + Math.floor(Math.random() * 8999)}`;
}

function buildDefaultMarkingInstructions(pos: number, neg: number): string {
  return neg === 0
    ? `Read each question carefully. Marks: +${pos} correct, 0 negative marking.`
    : `Read each question carefully. Marks: +${pos} correct, -${neg} wrong.`;
}

function getPresetMarksFromExam(ex?: Exam | null): { pos: number; neg: number } {
  if (!ex) return { pos: 4, neg: 1 };
  if (
    typeof ex.defaultPositiveMarks === 'number' &&
    Number.isFinite(ex.defaultPositiveMarks) &&
    ex.defaultPositiveMarks >= 0
  ) {
    return {
      pos: ex.defaultPositiveMarks,
      neg:
        typeof ex.defaultNegativeMarks === 'number' &&
        Number.isFinite(ex.defaultNegativeMarks) &&
        ex.defaultNegativeMarks >= 0
          ? Math.abs(ex.defaultNegativeMarks)
          : 0,
    };
  }
  const tag = (ex.examTag || ex.target || '').toUpperCase();
  if (tag.includes('MHT-CET')) return { pos: 2, neg: 0 };
  if (tag.includes('FOUNDATION')) return { pos: 4, neg: 0 };
  return { pos: 4, neg: 1 };
}

function isMcqOnlyByDefaultForExam(ex?: Exam | null): boolean {
  const tag = (ex?.examTag || ex?.target || '').toUpperCase();
  return tag.includes('NEET') || tag.includes('MHT-CET') || tag.includes('FOUNDATION');
}

export const ExamsView: React.FC = () => {
  const {
    tenantContext,
    settings,
    syncStatus,
    firebaseUser,
    isCloudDeviceConnected,
    isIsolatedTenant,
    cloudAuthNeeded,
    cloudSyncVersion,
    signInWithGoogle,
  } = useAuth();
  const needsCloudAuth = !isIsolatedTenant && (!isCloudDeviceConnected || cloudAuthNeeded);
  const examCodePrefix =
    tenantContext?.portalPath === '/'
      ? 'GC'
      : (tenantContext?.instituteName || settings.instituteName || 'EX')
          .split(/\s+/)
          .map((w) => w[0] || '')
          .join('')
          .slice(0, 3)
          .toUpperCase() || 'EX';
  const [exams, setExams] = useState<Exam[]>([]);
  const [bankQuestions, setBankQuestions] = useState<Question[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [students, setStudents] = useState<StudentProfile[]>([]);
  const [firestoreAttempts, setFirestoreAttempts] = useState<ExamAttempt[]>([]);

  const { serverAttempts } = useAdminServerCbtSync(
    !isIsolatedTenant,
    tenantContext?.organizationId
  );

  const attempts = useMemo(
    () =>
      isIsolatedTenant
        ? firestoreAttempts
        : mergeExamAttempts(firestoreAttempts, serverAttempts),
    [isIsolatedTenant, firestoreAttempts, serverAttempts]
  );

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'LIVE' | 'DRAFT'>('ALL');
  const [subjectFilter, setSubjectFilter] = useState<string>('All Subjects');
  const [folderFilter, setFolderFilter] = useState<string>('ALL');

  // Toast queue
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const pushToast = useCallback((message: string, variant: 'success' | 'error' = 'success') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-4), { id, message, variant }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  // Create / Edit Exam Folder Modal
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderModalTitle, setFolderModalTitle] = useState<'Create Exam Folder*' | 'Create Online Exam' | 'Edit Exam Folder'>('Create Exam Folder*');
  const [folderModalTab, setFolderModalTab] = useState<'info' | 'questions' | 'students'>('info');
  const [editingExam, setEditingExam] = useState<Exam | null>(null);
  const [createMode, setCreateMode] = useState<'blank' | 'copy' | 'bank'>('blank');
  const [showAdvancedModePicker, setShowAdvancedModePicker] = useState(false);
  const [sourceExamId, setSourceExamId] = useState('');
  const [selectedBankIds, setSelectedBankIds] = useState<string[]>([]);

  // Exam Folder Form State
  const [folderName, setFolderName] = useState('');
  const [title, setTitle] = useState('');
  const [code, setCode] = useState(() => generateExamCode(examCodePrefix));
  const [classLevel, setClassLevel] = useState<string>('Class 11th');
  const [customClassMode, setCustomClassMode] = useState(false);
  const [customClassInput, setCustomClassInput] = useState('');
  const [selectedPresetLabel, setSelectedPresetLabel] = useState('JEE Mains (+4/-1)');
  const [target, setTarget] = useState<string>('JEE Main');
  const [isCustomExamTag, setIsCustomExamTag] = useState(false);
  const [customExamNameInput, setCustomExamNameInput] = useState('');
  const [defaultPosMarks, setDefaultPosMarks] = useState<number>(4);
  const [defaultNegMarks, setDefaultNegMarks] = useState<number>(1);
  const [applyMarkingToExisting, setApplyMarkingToExisting] = useState(false);
  const [subject, setSubject] = useState('Combined PCMB');
  const [customSubjectMode, setCustomSubjectMode] = useState(false);
  const [customSubjectInput, setCustomSubjectInput] = useState('');
  const [passingMarks, setPassingMarks] = useState(0);
  const [durationMinutes, setDurationMinutes] = useState(180);
  const [totalMarks, setTotalMarks] = useState(0);
  const [publishImmediate, setPublishImmediate] = useState(true);
  const [webcamEnabled, setWebcamEnabled] = useState(true);
  const [randomizeQuestions, setRandomizeQuestions] = useState(false);
  const [isPublic, setIsPublic] = useState(true);
  const [isPaid, setIsPaid] = useState(false);
  const [feeAmount, setFeeAmount] = useState<number>(100);
  const [autoAssignAfterPay, setAutoAssignAfterPay] = useState(true);
  const [storeDescription, setStoreDescription] = useState('');
  const [instructions, setInstructions] = useState('Read each question carefully. Marks: +4 correct, -1 wrong.');
  const [startAt, setStartAt] = useState('');
  const [endAt, setEndAt] = useState('');
  const [folderSaving, setFolderSaving] = useState(false);
  const [folderError, setFolderError] = useState('');
  const [folderAssignedBatches, setFolderAssignedBatches] = useState<string[]>([]);

  // Questions inside Folder Modal (tab 2)
  const [examQuestions, setExamQuestions] = useState<ExamQuestion[]>([]);
  const [questionSubView, setQuestionSubView] = useState<'list' | 'import-bank' | 'ocr'>('list');
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [ocrFile, setOcrFile] = useState<File | null>(null);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrError, setOcrError] = useState('');
  const [ocrDrafts, setOcrDrafts] = useState<Array<Partial<Question>>>([]);

  // Create / Edit Question Modal ([Q1])
  const [questionModalOpen, setQuestionModalOpen] = useState(false);
  const [qTargetExamId, setQTargetExamId] = useState('');
  const [qFallbackExam, setQFallbackExam] = useState<Exam | null>(null);
  const [qTargetExamQuestionsCount, setQTargetExamQuestionsCount] = useState(0);
  const [qEditingId, setQEditingId] = useState<string | null>(null);
  const [qEditingOrderIndex, setQEditingOrderIndex] = useState<number>(0);
  const [qIsDirty, setQIsDirty] = useState(false);
  const [qSavedBadge, setQSavedBadge] = useState('');
  const [qClassLevel, setQClassLevel] = useState<string>('Class 11th');
  const [qCustomClassMode, setQCustomClassMode] = useState(false);
  const [qCustomClassInput, setQCustomClassInput] = useState('');
  const [qSubject, setQSubject] = useState('Physics');
  const [qText, setQText] = useState('');
  const [qImageUrl, setQImageUrl] = useState('');
  const [qUploadingImage, setQUploadingImage] = useState(false);
  const [qDragOver, setQDragOver] = useState(false);
  const [qType, setQType] = useState<QuestionType>('SINGLE_MCQ');
  const [qCorrectAnswer, setQCorrectAnswer] = useState('A');
  const [showOptionTexts, setShowOptionTexts] = useState(false);
  const [qOptions, setQOptions] = useState([
    { id: 'A', text: '' },
    { id: 'B', text: '' },
    { id: 'C', text: '' },
    { id: 'D', text: '' },
  ]);
  const [qPosMarks, setQPosMarks] = useState(4);
  const [qNegMarks, setQNegMarks] = useState(1);
  const [qSaving, setQSaving] = useState(false);
  const [qError, setQError] = useState('');
  const [qModalMode, setQModalMode] = useState<'single' | 'bulk' | 'pdf'>('single');
  const [bulkDefaultMode, setBulkDefaultMode] = useState<BulkQuestionMode>('SINGLE_MCQ');
  const [bulkMcqOnly, setBulkMcqOnly] = useState(false);
  const [bulkImages, setBulkImages] = useState<BulkImageDraft[]>([]);
  const [bulkKeyPaste, setBulkKeyPaste] = useState('');
  const [bulkDragOver, setBulkDragOver] = useState(false);
  const [bulkDetecting, setBulkDetecting] = useState(false);
  const [bulkStatusText, setBulkStatusText] = useState('');
  const [pdfImportFile, setPdfImportFile] = useState<File | null>(null);
  const [pdfImportDrafts, setPdfImportDrafts] = useState<PdfQuestionDraft[]>([]);
  const [pdfAttachOriginal, setPdfAttachOriginal] = useState(true);
  const [pdfImportStatus, setPdfImportStatus] = useState('');
  const [bulkPreviewIdx, setBulkPreviewIdx] = useState<number | null>(null);
  const [bulkViewMode, setBulkViewMode] = useState<'paper' | 'single' | 'compact'>('paper');
  const [bulkTypeFilter, setBulkTypeFilter] = useState<'ALL' | BulkQuestionMode>('ALL');
  const [bulkSubjectFilter, setBulkSubjectFilter] = useState<string>('ALL');
  const [savedSubjectFilter, setSavedSubjectFilter] = useState<string>('ALL');
  const [bulkSingleIdx, setBulkSingleIdx] = useState(0);
  const [linkingCloud, setLinkingCloud] = useState(false);
  const qUploadInputRef = useRef<HTMLInputElement | null>(null);
  const qReplaceInputRef = useRef<HTMLInputElement | null>(null);
  const bulkUploadInputRef = useRef<HTMLInputElement | null>(null);
  const bulkKeySheetInputRef = useRef<HTMLInputElement | null>(null);

  // Analytics, Share Modal & CBT Preview
  const [analyticsExam, setAnalyticsExam] = useState<Exam | null>(null);
  const [shareModalExam, setShareModalExam] = useState<Exam | null>(null);
  const [cbtTestExam, setCbtTestExam] = useState<Exam | null>(null);

  const formatActionError = useCallback(
    (err: unknown, fallbackMessage: string): string => {
      const raw = err instanceof Error ? err.message : String(err || '');
      let msg = raw;
      try {
        const parsed = JSON.parse(raw) as { error?: string };
        if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
          msg = parsed.error.trim();
        }
      } catch {
        // non-JSON message
      }
      const lower = msg.toLowerCase();
      if (
        !isIsolatedTenant &&
        (lower.includes('permission-denied') || lower.includes('missing or insufficient permissions'))
      ) {
        if (!isCloudDeviceConnected) {
          notifyCloudAuthNeeded(msg);
          return 'Cloud Firestore requires your authorized Google admin account before saving. Click "Link Cloud Account Now" below (or in the top banner) and try again.';
        }
        return 'Firestore permission denied. Verify you are signed in with an authorized admin email and that the latest rules are deployed.';
      }
      return msg || fallbackMessage;
    },
    [isCloudDeviceConnected, isIsolatedTenant]
  );

  const handleInlineLinkCloud = async () => {
    setLinkingCloud(true);
    try {
      const res = await signInWithGoogle('SUPER_ADMIN');
      if (res.redirecting) {
        pushToast('Redirecting to Google Sign-In...');
        return;
      }
      if (res.error) {
        pushToast(res.error, 'error');
      } else {
        setQError('');
        setFolderError('');
        pushToast('Cloud Firestore account linked! You can save now.');
      }
    } finally {
      setLinkingCloud(false);
    }
  };

  const syncExamSnapshotQuietly = useCallback(
    async (examObj: Exam) => {
      try {
        await publishPublicCbtSnapshot({
          orgId: tenantContext?.organizationId || 'SALAR-ORG-00001',
          instituteName: tenantContext?.instituteName || settings.instituteName,
          exam: examObj,
          portalPaymentConfig: {
            upiId: settings.portalConfig?.upiId || '',
            upiPayeeName: settings.portalConfig?.upiPayeeName || settings.instituteName || '',
            bankDetails: settings.portalConfig?.bankDetails || '',
          },
        });
      } catch {
        // non-blocking background sync
      }
    },
    [
      settings.instituteName,
      settings.portalConfig?.bankDetails,
      settings.portalConfig?.upiId,
      settings.portalConfig?.upiPayeeName,
      tenantContext?.instituteName,
      tenantContext?.organizationId,
    ]
  );

  useEffect(() => {
    const u1 = onSnapshot(
      collection(db, 'exams'),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Exam, 'id'>) }));
        list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
        setExams(list);
      },
      (err) => {
        const formatted = formatActionError(err, 'Unable to load exams list.');
        console.error('Exams listener error:', formatted);
      }
    );
    const u2 = onSnapshot(
      collection(db, 'questions'),
      (snap) => setBankQuestions(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Question, 'id'>) }))),
      () => {}
    );
    const u3 = onSnapshot(
      collection(db, 'batches'),
      (snap) => setBatches(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Batch, 'id'>) }))),
      () => {}
    );
    const u4 = onSnapshot(
      collection(db, 'students'),
      (snap) => setStudents(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StudentProfile, 'id'>) }))),
      () => {}
    );
    const u5 = onSnapshot(
      collection(db, 'examAttempts'),
      (snap) => setFirestoreAttempts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExamAttempt, 'id'>) }))),
      () => {}
    );
    return () => {
      u1();
      u2();
      u3();
      u4();
      u5();
    };
  }, [formatActionError, firebaseUser?.uid, isCloudDeviceConnected, cloudSyncVersion]);

  // Load isolated questions for the active editing exam inside Folder Modal
  useEffect(() => {
    if (!editingExam) {
      setExamQuestions([]);
      return;
    }
    const unsub = onSnapshot(
      query(collection(db, 'exams', editingExam.id, 'questions'), orderBy('orderIndex', 'asc')),
      (snap) => setExamQuestions(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExamQuestion, 'id'>) }))),
      (err) => {
        console.error('Exam questions listener error:', err);
      }
    );
    return () => unsub();
  }, [editingExam]);

  // Keep Q count accurate for selected exam in Create Question modal
  useEffect(() => {
    if (!questionModalOpen || !qTargetExamId) return;
    const unsub = onSnapshot(
      collection(db, 'exams', qTargetExamId, 'questions'),
      (snap) => setQTargetExamQuestionsCount(snap.size),
      () => {}
    );
    return () => unsub();
  }, [questionModalOpen, qTargetExamId]);

  const handleUploadQuestionImageFile = useCallback(
    async (file: File) => {
      if (!file.type.startsWith('image/')) {
        setQError('Please select a PNG, JPG, JPEG, or WebP image file.');
        return;
      }
      setQError('');
      setQUploadingImage(true);
      try {
        const res = await uploadFileToServer(file);
        setQImageUrl(res.url);
        setQIsDirty(true);
        setQSavedBadge('');
      } catch (err) {
        setQError(err instanceof Error ? err.message : 'Failed to upload image.');
      } finally {
        setQUploadingImage(false);
      }
    },
    []
  );

  // Ctrl+V clipboard screenshot paste anywhere inside Create Question dialog
  useEffect(() => {
    if (!questionModalOpen) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            const ext = blob.type.split('/')[1] || 'png';
            const pastedFile = new File([blob], `pasted-question-${Date.now()}.${ext}`, { type: blob.type });
            void handleUploadQuestionImageFile(pastedFile);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [questionModalOpen, handleUploadQuestionImageFile]);

  const liveCount = useMemo(() => exams.filter((e) => e.status === 'LIVE').length, [exams]);

  const subjectPills = useMemo(() => {
    const base = ['All Subjects', 'Physics', 'Chemistry', 'Mathematics', 'Biology', 'Combined PCM', 'Combined PCMB'];
    const extras = new Set<string>();
    exams.forEach((ex) => {
      if (ex.subject && !base.includes(ex.subject)) extras.add(ex.subject);
    });
    return [...base, ...Array.from(extras)];
  }, [exams]);

  const folderSummaries = useMemo(() => {
    const map = new Map<string, Exam[]>();
    exams.forEach((ex) => {
      const f = ex.folderName?.trim() || 'General';
      if (!map.has(f)) map.set(f, []);
      map.get(f)!.push(ex);
    });
    return Array.from(map.entries());
  }, [exams]);

  const filteredExams = useMemo(() => {
    const s = search.trim().toLowerCase();
    return exams.filter((ex) => {
      if (statusFilter !== 'ALL' && ex.status !== statusFilter) return false;
      const exSubj = ex.subject || 'Combined PCMB';
      if (subjectFilter !== 'All Subjects' && exSubj !== subjectFilter) return false;
      const exFolder = ex.folderName?.trim() || 'General';
      if (folderFilter !== 'ALL' && exFolder !== folderFilter) return false;
      if (s) {
        return (
          ex.title.toLowerCase().includes(s) ||
          ex.code.toLowerCase().includes(s) ||
          exFolder.toLowerCase().includes(s)
        );
      }
      return true;
    });
  }, [exams, statusFilter, subjectFilter, folderFilter, search]);

  const groupedFilteredExams = useMemo(() => {
    const map = new Map<string, Exam[]>();
    filteredExams.forEach((ex) => {
      const f = ex.folderName?.trim() || 'General';
      if (!map.has(f)) map.set(f, []);
      map.get(f)!.push(ex);
    });
    return Array.from(map.entries());
  }, [filteredExams]);

  const classOptions = useMemo(() => {
    const extras = new Set<string>();
    exams.forEach((ex) => {
      if (ex.classLevel && !PRESET_CLASS_OPTIONS.includes(ex.classLevel)) {
        extras.add(ex.classLevel);
      }
    });
    return [...PRESET_CLASS_OPTIONS, ...Array.from(extras)];
  }, [exams]);

  const subjectDropdownOptions = useMemo(() => {
    const extras = new Set<string>();
    exams.forEach((ex) => {
      if (ex.subject && !SUBJECT_OPTIONS.includes(ex.subject)) {
        extras.add(ex.subject);
      }
    });
    return [...SUBJECT_OPTIONS, ...Array.from(extras)];
  }, [exams]);

  const openCreateFolderModal = (presetFolder?: string, isOnlineExamClick = false) => {
    setEditingExam(null);
    setFolderError('');
    setFolderModalTitle(isOnlineExamClick ? 'Create Online Exam' : 'Create Exam Folder*');
    setFolderModalTab('info');
    setCreateMode('blank');
    setShowAdvancedModePicker(isOnlineExamClick);
    setSourceExamId(exams[0]?.id || '');
    setSelectedBankIds([]);
    setFolderName(presetFolder || '');
    setTitle('');
    setCode(generateExamCode(examCodePrefix));
    setClassLevel('Class 11th');
    setCustomClassMode(false);
    setCustomClassInput('');
    setSelectedPresetLabel('JEE Mains (+4/-1)');
    setTarget('JEE Main');
    setIsCustomExamTag(false);
    setCustomExamNameInput('');
    setDefaultPosMarks(4);
    setDefaultNegMarks(1);
    setApplyMarkingToExisting(false);
    setSubject('Combined PCMB');
    setCustomSubjectMode(false);
    setCustomSubjectInput('');
    setPassingMarks(0);
    setDurationMinutes(180);
    setTotalMarks(0);
    setPublishImmediate(true);
    setWebcamEnabled(true);
    setRandomizeQuestions(false);
    setIsPublic(true);
    setIsPaid(false);
    setFeeAmount(100);
    setAutoAssignAfterPay(true);
    setStoreDescription('');
    setInstructions('Read each question carefully. Marks: +4 correct, -1 wrong.');
    setStartAt('');
    setEndAt('');
    setFolderAssignedBatches([]);
    setQuestionSubView('list');
    setOcrError('');
    setFolderModalOpen(true);
  };

  const openEditExamModal = (ex: Exam, initialTab: 'info' | 'questions' | 'students' = 'info') => {
    setEditingExam(ex);
    setFolderError('');
    setFolderModalTitle('Edit Exam Folder');
    setFolderModalTab(initialTab);
    setShowAdvancedModePicker(false);
    setFolderName(ex.folderName || '');
    setTitle(ex.title);
    setCode(ex.code);
    setClassLevel(ex.classLevel || 'Class 11th');
    setCustomClassMode(false);
    setCustomClassInput('');
    const marks = getPresetMarksFromExam(ex);
    setDefaultPosMarks(marks.pos);
    setDefaultNegMarks(marks.neg);
    setApplyMarkingToExisting(false);

    const matchingPreset = EXAM_TAG_PRESETS.find((p) => p.target === ex.target);
    if (matchingPreset) {
      setIsCustomExamTag(false);
      setCustomExamNameInput('');
      setTarget(matchingPreset.target);
      setSelectedPresetLabel(ex.examTag || matchingPreset.label);
    } else {
      setIsCustomExamTag(true);
      setCustomExamNameInput(ex.target || '');
      setTarget(ex.target || '');
      setSelectedPresetLabel(ex.examTag || `${ex.target || 'Custom'} (+${marks.pos}/-${marks.neg})`);
    }
    setSubject(ex.subject || 'Combined PCMB');
    setCustomSubjectMode(false);
    setCustomSubjectInput('');
    setPassingMarks(ex.passingMarks ?? 0);
    setDurationMinutes(ex.durationMinutes || 180);
    setTotalMarks(ex.totalMarks || 0);
    setPublishImmediate(ex.status === 'LIVE');
    setWebcamEnabled(Boolean(ex.webcamEnabled));
    setRandomizeQuestions(Boolean(ex.randomizeQuestions));
    setIsPublic(ex.isPublic !== false);
    setIsPaid(Boolean(ex.isPaid));
    setFeeAmount(typeof ex.feeAmount === 'number' && ex.feeAmount > 0 ? ex.feeAmount : 100);
    setAutoAssignAfterPay(ex.autoAssignAfterPay !== false);
    setStoreDescription(ex.storeDescription || '');
    setInstructions(ex.instructions || buildDefaultMarkingInstructions(marks.pos, marks.neg));
    setStartAt(ex.startAt || '');
    setEndAt(ex.endAt || '');
    setFolderAssignedBatches(ex.assignedBatchIds || []);
    setQuestionSubView('list');
    setOcrError('');
    setFolderModalOpen(true);
  };

  const maybeUpdateAutoMarkingInstructions = (nextPos: number, nextNeg: number) => {
    const trimmed = instructions.trim();
    if (!trimmed || /^Read each question carefully\. Marks: \+\d+(?:\.\d+)? correct,/i.test(trimmed)) {
      setInstructions(buildDefaultMarkingInstructions(nextPos, nextNeg));
    }
  };

  const handleSelectTagPreset = (preset: (typeof EXAM_TAG_PRESETS)[number]) => {
    setIsCustomExamTag(false);
    setCustomExamNameInput('');
    setSelectedPresetLabel(preset.label);
    setTarget(preset.target);
    setDefaultPosMarks(preset.pos);
    setDefaultNegMarks(preset.neg);
    if (editingExam && examQuestions.length > 0) {
      setApplyMarkingToExisting(true);
    }
    if ((preset.target === 'NEET' || preset.target === 'PCMB Foundation') && (subject === 'Combined PCM' || subject === 'Mathematics')) {
      setSubject('Combined PCMB');
    }
    maybeUpdateAutoMarkingInstructions(preset.pos, preset.neg);
  };

  const handleSelectCustomExamTag = () => {
    setIsCustomExamTag(true);
    if (!customExamNameInput.trim()) {
      setCustomExamNameInput(EXAM_TAG_PRESETS.some((p) => p.target === target) ? '' : target);
    }
  };

  const clearBulkImageDrafts = useCallback((itemsToClear?: BulkImageDraft[]) => {
    setBulkImages((prev) => {
      (itemsToClear || prev).forEach((item) => {
        if (item.previewUrl.startsWith('blob:')) {
          URL.revokeObjectURL(item.previewUrl);
        }
      });
      return [];
    });
    setBulkKeyPaste('');
    setBulkStatusText('');
    setBulkDetecting(false);
    if (bulkUploadInputRef.current) bulkUploadInputRef.current.value = '';
    if (bulkKeySheetInputRef.current) bulkKeySheetInputRef.current.value = '';
  }, []);

  const closeQuestionModal = useCallback(() => {
    clearBulkImageDrafts();
    setPdfImportFile(null);
    setPdfImportDrafts([]);
    setPdfImportStatus('');
    setQuestionModalOpen(false);
  }, [clearBulkImageDrafts]);

  const openQuestionBuilderForExam = (ex: Exam, initialMode: 'single' | 'bulk' | 'pdf' = 'single') => {
    const preset = getPresetMarksFromExam(ex);
    clearBulkImageDrafts();
    setPdfImportFile(null);
    setPdfImportDrafts([]);
    setPdfImportStatus('');
    setPdfAttachOriginal(true);
    setQModalMode(initialMode);
    setBulkDefaultMode('SINGLE_MCQ');
    setBulkMcqOnly(isMcqOnlyByDefaultForExam(ex));
    setQTargetExamId(ex.id);
    setQFallbackExam(ex);
    setQTargetExamQuestionsCount(ex.questionCount || 0);
    setQEditingId(null);
    setQEditingOrderIndex(ex.questionCount || 0);
    setQIsDirty(false);
    setQSavedBadge('');
    setQClassLevel(ex.classLevel || 'Class 11th');
    setQCustomClassMode(false);
    setQCustomClassInput('');
    setQSubject(
      ex.subject === 'Combined PCM' || ex.subject === 'Combined PCMB'
        ? 'Combined PCMB'
        : ex.subject || 'Combined PCMB'
    );
    setQText('');
    setQImageUrl('');
    setQType('SINGLE_MCQ');
    setQCorrectAnswer('A');
    setShowOptionTexts(false);
    setQOptions([
      { id: 'A', text: '' },
      { id: 'B', text: '' },
      { id: 'C', text: '' },
      { id: 'D', text: '' },
    ]);
    setQPosMarks(preset.pos);
    setQNegMarks(preset.neg);
    setQError('');
    if (qUploadInputRef.current) qUploadInputRef.current.value = '';
    if (qReplaceInputRef.current) qReplaceInputRef.current.value = '';
    setQuestionModalOpen(true);
  };

  const openQuestionEditorForExam = (ex: Exam, q: ExamQuestion, displayIdx: number) => {
    clearBulkImageDrafts();
    const preset = getPresetMarksFromExam(ex);
    setQModalMode('single');
    setQTargetExamId(ex.id);
    setQFallbackExam(ex);
    setQTargetExamQuestionsCount(examQuestions.length || ex.questionCount || displayIdx + 1);
    setQEditingId(q.id);
    setQEditingOrderIndex(typeof q.orderIndex === 'number' ? q.orderIndex : displayIdx);
    setQIsDirty(false);
    setQSavedBadge(`Q${displayIdx + 1}`);
    setQClassLevel(ex.classLevel || 'Class 11th');
    setQCustomClassMode(false);
    setQCustomClassInput('');
    setQSubject(
      q.subject ||
        (ex.subject === 'Combined PCM' || ex.subject === 'Combined PCMB'
          ? 'Combined PCMB'
          : ex.subject || 'Combined PCMB')
    );
    setQText(q.questionText || '');
    setQImageUrl(q.questionImageUrl || '');
    setQType(q.questionType || 'SINGLE_MCQ');
    setQCorrectAnswer(q.correctAnswer || '');
    const opts = ['A', 'B', 'C', 'D'].map((id) => {
      const found = (q.options || []).find((o) => o.id === id);
      return { id, text: found?.text || '' };
    });
    setQOptions(opts);
    setShowOptionTexts(opts.some((o) => Boolean(o.text.trim())));
    setQPosMarks(q.positiveMarks !== undefined && Number.isFinite(Number(q.positiveMarks)) ? Number(q.positiveMarks) : preset.pos);
    setQNegMarks(q.negativeMarks !== undefined && Number.isFinite(Number(q.negativeMarks)) ? Math.abs(Number(q.negativeMarks)) : preset.neg);
    setQError('');
    if (qUploadInputRef.current) qUploadInputRef.current.value = '';
    if (qReplaceInputRef.current) qReplaceInputRef.current.value = '';
    setQuestionModalOpen(true);
  };

  const targetExamOptions = useMemo(() => {
    const map = new Map<string, Exam>();
    exams.forEach((ex) => map.set(ex.id, ex));
    if (qFallbackExam && !map.has(qFallbackExam.id)) {
      map.set(qFallbackExam.id, qFallbackExam);
    }
    if (editingExam && !map.has(editingExam.id)) {
      map.set(editingExam.id, editingExam);
    }
    return Array.from(map.values());
  }, [exams, qFallbackExam, editingExam]);

  const resolveTargetExam = useCallback(
    (examId?: string): Exam | null => {
      const targetId = examId || qTargetExamId;
      if (!targetId) return null;
      return (
        exams.find((x) => x.id === targetId) ||
        (qFallbackExam && qFallbackExam.id === targetId ? qFallbackExam : null) ||
        (editingExam && editingExam.id === targetId ? editingExam : null)
      );
    },
    [exams, qTargetExamId, qFallbackExam, editingExam]
  );

  const handleSelectTargetExamInQuestionModal = (examId: string) => {
    setQTargetExamId(examId);
    setQEditingId(null);
    setQIsDirty(Boolean(qText.trim() || qImageUrl.trim()));
    setQSavedBadge('');
    const chosen = resolveTargetExam(examId);
    if (chosen) {
      setQFallbackExam(chosen);
      setQTargetExamQuestionsCount(chosen.questionCount || 0);
      const preset = getPresetMarksFromExam(chosen);
      setQClassLevel(chosen.classLevel || 'Class 11th');
      setQCustomClassMode(false);
      setQCustomClassInput('');
      setQPosMarks(preset.pos);
      setQNegMarks(preset.neg);
      setBulkMcqOnly(isMcqOnlyByDefaultForExam(chosen));
      if (
        chosen.subject &&
        QUESTION_SUBJECT_OPTIONS.includes(chosen.subject) &&
        chosen.subject !== 'Combined PCM' &&
        chosen.subject !== 'Combined PCMB'
      ) {
        setQSubject(chosen.subject);
      }
    }
  };

  const handleSaveFolderOrExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setFolderError('');
    if (!folderName.trim() || !title.trim()) {
      const msg = 'Please enter both Folder Name and Exam Name.';
      setFolderError(msg);
      pushToast(msg, 'error');
      return;
    }

    const finalClassLevel = (customClassMode ? customClassInput : classLevel).trim();
    if (!finalClassLevel) {
      const msg = 'Please select or enter a Class / Batch name.';
      setFolderError(msg);
      pushToast(msg, 'error');
      return;
    }

    const finalTarget = (isCustomExamTag ? customExamNameInput : target).trim();
    if (!finalTarget) {
      const msg = 'Please select an Exam Tag or enter a Custom Exam Name.';
      setFolderError(msg);
      pushToast(msg, 'error');
      return;
    }

    const finalSubject = (customSubjectMode ? customSubjectInput : subject).trim() || 'Combined PCMB';
    const rawPos = Number(defaultPosMarks);
    const safePos = Number.isFinite(rawPos) && rawPos >= 0 ? rawPos : 4;
    const rawNeg = Number(defaultNegMarks);
    const safeNeg = Number.isFinite(rawNeg) && rawNeg >= 0 ? Math.abs(rawNeg) : 0;

    const matchedPreset = !isCustomExamTag
      ? EXAM_TAG_PRESETS.find((p) => p.target === finalTarget && p.pos === safePos && p.neg === safeNeg)
      : undefined;
    const finalExamTag = matchedPreset ? matchedPreset.label : `${finalTarget} (+${safePos}/-${safeNeg})`;

    setFolderSaving(true);
    const now = new Date().toISOString();
    const assignedCount = students.filter((s) => s.batchId && folderAssignedBatches.includes(s.batchId)).length;

    try {
      if (editingExam) {
        const nextStatus: 'LIVE' | 'DRAFT' = publishImmediate ? 'LIVE' : 'DRAFT';
        let nextTotalMarks = editingExam.totalMarks || 0;

        if (applyMarkingToExisting) {
          const existingQSnap = await getDocs(collection(db, 'exams', editingExam.id, 'questions'));
          if (existingQSnap.size > 0) {
            const CHUNK = 40;
            const docs = existingQSnap.docs;
            for (let i = 0; i < docs.length; i += CHUNK) {
              const batch = writeBatch(db);
              docs.slice(i, i + CHUNK).forEach((qd) => {
                batch.update(qd.ref, {
                  positiveMarks: safePos,
                  negativeMarks: safeNeg,
                });
              });
              await batch.commit();
            }
            nextTotalMarks = docs.length * safePos;
          }
        }

        const updatedPayload = {
          title: title.trim(),
          code: code.trim() || editingExam.code,
          classLevel: finalClassLevel,
          target: finalTarget,
          subject: finalSubject,
          examTag: finalExamTag,
          folderName: folderName.trim(),
          examType: finalExamTag,
          durationMinutes: Number(durationMinutes) || 180,
          passingMarks: Number(passingMarks) || 0,
          defaultPositiveMarks: safePos,
          defaultNegativeMarks: safeNeg,
          totalMarks: nextTotalMarks,
          openingDate: startAt ? startAt.slice(0, 10) : editingExam.openingDate || now.slice(0, 10),
          startAt: startAt || '',
          endAt: endAt || '',
          status: nextStatus,
          isPublic,
          isPaid,
          feeAmount: isPaid ? Math.max(0, Number(feeAmount) || 0) : 0,
          autoAssignAfterPay: isPaid ? autoAssignAfterPay : false,
          storeDescription: isPaid ? storeDescription.trim().slice(0, 600) : '',
          webcamEnabled,
          randomizeQuestions,
          assignedBatchIds: folderAssignedBatches,
          assignedCount,
          instructions: instructions.trim(),
          updatedAt: now,
        };
        await updateDoc(doc(db, 'exams', editingExam.id), updatedPayload);
        if (nextStatus !== editingExam.status) {
          await toggleExamStatus(editingExam.id, nextStatus);
        }
        const refreshedExam: Exam = { ...editingExam, ...updatedPayload };
        setEditingExam(refreshedExam);
        if (nextStatus === 'LIVE') {
          void syncExamSnapshotQuietly(refreshedExam);
        }
        pushToast(
          applyMarkingToExisting
            ? `Exam "${title.trim()}" & existing questions updated (+${safePos}/-${safeNeg}).`
            : `Exam "${title.trim()}" updated successfully.`
        );
        setFolderModalOpen(false);
        return;
      }

      if (createMode === 'copy' && sourceExamId) {
        const src = exams.find((x) => x.id === sourceExamId);
        if (src) {
          const newId = await cloneExamIsolated(src, title.trim(), code.trim() || generateExamCode(examCodePrefix));
          if (publishImmediate) {
            await toggleExamStatus(newId, 'LIVE');
          }
          pushToast(`Exam "${title.trim()}" cloned successfully!`);
          setFolderModalOpen(false);
          return;
        }
      }

      const initialStatus: 'LIVE' | 'DRAFT' = publishImmediate ? 'LIVE' : 'DRAFT';
      const generatedCode = code.trim() || generateExamCode(examCodePrefix);

      const payload: Omit<Exam, 'id'> = {
        title: title.trim(),
        code: generatedCode,
        classLevel: finalClassLevel,
        target: finalTarget,
        subject: finalSubject,
        examTag: finalExamTag,
        folderName: folderName.trim(),
        examType: finalExamTag,
        durationMinutes: Number(durationMinutes) || 180,
        totalMarks: Number(totalMarks) || 0,
        passingMarks: Number(passingMarks) || 0,
        defaultPositiveMarks: safePos,
        defaultNegativeMarks: safeNeg,
        questionCount: 0,
        openingDate: startAt ? startAt.slice(0, 10) : now.slice(0, 10),
        startAt: startAt || '',
        endAt: endAt || '',
        status: initialStatus,
        isPublic,
        isPaid,
        feeAmount: isPaid ? Math.max(0, Number(feeAmount) || 0) : 0,
        autoAssignAfterPay: isPaid ? autoAssignAfterPay : false,
        storeDescription: isPaid ? storeDescription.trim().slice(0, 600) : '',
        webcamEnabled,
        randomizeQuestions,
        assignedCount,
        assignedBatchIds: folderAssignedBatches,
        pdfUrl: '',
        answerKeyNotes: '',
        instructions: instructions.trim(),
        createdAt: now,
        updatedAt: now,
      };

      const newRef = await addDoc(collection(db, 'exams'), payload);
      const createdExam: Exam = { id: newRef.id, ...payload };

      if (createMode === 'bank' && selectedBankIds.length > 0) {
        const chosen = bankQuestions.filter((q) => selectedBankIds.includes(q.id));
        await importBankQuestionsIntoExam(createdExam, chosen);
        const importedTotalMarks = chosen.reduce((s, q) => s + Number(q.positiveMarks ?? 4), 0);
        const finalExam = { ...createdExam, questionCount: chosen.length, totalMarks: importedTotalMarks };
        if (initialStatus === 'LIVE') {
          void syncExamSnapshotQuietly(finalExam);
        }
        pushToast(`Exam "${title.trim()}" created with ${chosen.length} bank questions!`);
        setFolderModalOpen(false);
        return;
      }

      if (initialStatus === 'LIVE') {
        void syncExamSnapshotQuietly(createdExam);
      }

      // Close Create Exam Folder modal, fire toast & launch Q1 Question Builder immediately!
      setFolderModalOpen(false);
      pushToast(`Exam folder "${folderName.trim()}" (${finalClassLevel}) created! Now upload or type your questions.`);
      openQuestionBuilderForExam(createdExam);
    } catch (err) {
      const msg = formatActionError(err, 'Failed to save exam folder. Please try again.');
      setFolderError(msg);
      pushToast(msg, 'error');
    } finally {
      setFolderSaving(false);
    }
  };

  const handleSaveBatchAssignmentsInModal = async () => {
    if (!editingExam) return;
    setFolderError('');
    try {
      const assignedCount = students.filter((s) => s.batchId && folderAssignedBatches.includes(s.batchId)).length;
      await updateDoc(doc(db, 'exams', editingExam.id), {
        assignedBatchIds: folderAssignedBatches,
        assignedCount,
        isPublic,
        updatedAt: new Date().toISOString(),
      });
      setEditingExam({ ...editingExam, assignedBatchIds: folderAssignedBatches, assignedCount, isPublic });
      pushToast(`Updated student & batch access for "${editingExam.title}".`);
    } catch (err) {
      const msg = formatActionError(err, 'Failed to update student & batch assignments.');
      setFolderError(msg);
      pushToast(msg, 'error');
    }
  };

  const hasUnsavedQuestionContent = Boolean(qText.trim() || qImageUrl.trim());

  const persistCurrentQuestion = async (): Promise<Exam | null> => {
    const targetExam = resolveTargetExam();
    if (!targetExam) {
      setQError('Please select an Exam Folder / Paper first.');
      return null;
    }
    if (!qText.trim() && !qImageUrl.trim()) {
      setQError('Please enter question text OR upload/paste a question image.');
      return null;
    }
    if (!qCorrectAnswer.trim()) {
      setQError('Please specify the Correct Answer Key.');
      return null;
    }

    setQError('');
    setQSaving(true);
    const now = new Date().toISOString();
    const rawPos = Number(qPosMarks);
    const pos = Number.isFinite(rawPos) && rawPos >= 0 ? rawPos : 0;
    const rawNeg = Number(qNegMarks);
    const neg = Number.isFinite(rawNeg) && rawNeg >= 0 ? Math.abs(rawNeg) : 0;
    const isMcq = qType === 'SINGLE_MCQ' || qType === 'MULTI_MCQ' || qType === 'IMAGE_BASED';

    try {
      const existingSnap = await getDocs(collection(db, 'exams', targetExam.id, 'questions'));
      const currentDocs: Array<{ id: string } & Partial<ExamQuestion>> = existingSnap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Partial<ExamQuestion>),
      }));

      let nextCount = currentDocs.length;
      let nextTotalMarks = 0;
      let savedQuestionNumber = 1;

      if (qEditingId && currentDocs.some((d) => d.id === qEditingId)) {
        const orderNum = qEditingOrderIndex;
        savedQuestionNumber = orderNum + 1;
        await updateDoc(doc(db, 'exams', targetExam.id, 'questions', qEditingId), {
          examStatus: targetExam.status,
          subject: qSubject,
          questionText: qText.trim(),
          questionImageUrl: qImageUrl.trim(),
          questionType: qType,
          options: isMcq ? qOptions.map((o) => ({ id: o.id, text: o.text.trim() })) : [],
          correctAnswer: qCorrectAnswer.trim(),
          positiveMarks: pos,
          negativeMarks: neg,
        });

        nextCount = currentDocs.length;
        nextTotalMarks = currentDocs.reduce((sum, d) => {
          if (d.id === qEditingId) return sum + pos;
          return sum + Number(d.positiveMarks || 0);
        }, 0);
        setQSavedBadge(`Q${savedQuestionNumber} updated`);
        pushToast(`Question Q${savedQuestionNumber} updated in "${targetExam.title}".`);
      } else {
        const maxOrder = currentDocs.reduce(
          (max, d) => Math.max(max, typeof d.orderIndex === 'number' ? d.orderIndex : -1),
          -1
        );
        const nextIndex = Math.max(currentDocs.length, maxOrder + 1);
        nextCount = currentDocs.length + 1;
        savedQuestionNumber = nextCount;
        nextTotalMarks =
          currentDocs.reduce((sum, d) => sum + Number(d.positiveMarks || 0), 0) + pos;

        const createdQRef = await addDoc(collection(db, 'exams', targetExam.id, 'questions'), {
          examId: targetExam.id,
          examStatus: targetExam.status,
          orderIndex: nextIndex,
          title: `Question ${nextCount}`,
          subject: qSubject,
          questionText: qText.trim(),
          questionImageUrl: qImageUrl.trim(),
          questionType: qType,
          options: isMcq ? qOptions.map((o) => ({ id: o.id, text: o.text.trim() })) : [],
          correctAnswer: qCorrectAnswer.trim(),
          explanation: '',
          positiveMarks: pos,
          negativeMarks: neg,
          difficulty: 'MEDIUM',
          chapter: '',
          topic: '',
          createdAt: now,
        });

        setQEditingId(createdQRef.id);
        setQEditingOrderIndex(nextIndex);
        setQSavedBadge(`Q${savedQuestionNumber} saved`);
        pushToast(`Question Q${nextCount} saved to "${targetExam.title}".`);
      }

      await updateDoc(doc(db, 'exams', targetExam.id), {
        questionCount: nextCount,
        totalMarks: nextTotalMarks,
        updatedAt: now,
      });

      const updatedExam: Exam = {
        ...targetExam,
        questionCount: nextCount,
        totalMarks: nextTotalMarks,
        updatedAt: now,
      };
      setQFallbackExam(updatedExam);
      if (editingExam && editingExam.id === targetExam.id) {
        setEditingExam(updatedExam);
      }
      setQTargetExamQuestionsCount(nextCount);
      setQIsDirty(false);
      void syncExamSnapshotQuietly(updatedExam);
      return updatedExam;
    } catch (err) {
      const msg = formatActionError(err, 'Failed to save question.');
      setQError(msg);
      pushToast(msg, 'error');
      return null;
    } finally {
      setQSaving(false);
    }
  };

  const resetQuestionInputsForNext = () => {
    setQEditingId(null);
    setQIsDirty(false);
    setQSavedBadge('');
    setQText('');
    setQImageUrl('');
    setQCorrectAnswer(qType === 'NUMERICAL' || qType === 'INTEGER' || qType === 'MULTI_MCQ' ? '' : 'A');
    setShowOptionTexts(false);
    setQOptions([
      { id: 'A', text: '' },
      { id: 'B', text: '' },
      { id: 'C', text: '' },
      { id: 'D', text: '' },
    ]);
    setQError('');
    if (qUploadInputRef.current) qUploadInputRef.current.value = '';
    if (qReplaceInputRef.current) qReplaceInputRef.current.value = '';
  };

  const handleQuestionSave = async () => {
    await persistCurrentQuestion();
  };

  const handleQuestionSaveAndNext = async () => {
    // If current question was already saved via Save and hasn't been edited since, advance cleanly without duplicating!
    if (qEditingId && !qIsDirty) {
      resetQuestionInputsForNext();
      return;
    }
    const saved = await persistCurrentQuestion();
    if (saved) {
      resetQuestionInputsForNext();
    }
  };

  const handleQuestionFinishAndShare = async () => {
    let targetExam = resolveTargetExam();
    const needsSave = hasUnsavedQuestionContent && (!qEditingId || qIsDirty);
    if (needsSave) {
      const saved = await persistCurrentQuestion();
      if (!saved) return;
      targetExam = saved;
    }
    closeQuestionModal();
    if (targetExam) {
      void syncExamSnapshotQuietly(targetExam);
      shareExamLink(targetExam);
    }
  };

  const handleQuestionFinish = async () => {
    let targetExam = resolveTargetExam();
    const needsSave = hasUnsavedQuestionContent && (!qEditingId || qIsDirty);
    if (needsSave) {
      const saved = await persistCurrentQuestion();
      if (!saved) return;
      targetExam = saved;
    }
    if (targetExam) {
      void syncExamSnapshotQuietly(targetExam);
    }
    closeQuestionModal();
  };

  const handleAddBulkImageFiles = (
    fileList: FileList | File[],
    autoAnswerKeys?: Map<number, DetectedPdfAnswerEntry>,
    meta?: {
      detectedTypes?: Map<number, BulkQuestionMode>;
      detectedSubjects?: Map<number, string>;
      detectedPassages?: Map<number, DetectedPassageEntry>;
    }
  ) => {
    const valid = sortImageFilesNaturally(Array.from(fileList).filter(isValidImageFile));
    if (valid.length === 0) {
      setQError('Please select valid question images (PNG, JPG, JPEG, WebP).');
      return;
    }
    setQError('');
    const passageUrlCache = new Map<File, string>();
    const defaultAnswer =
      bulkDefaultMode === 'NUMERICAL' ? '' : bulkDefaultMode === 'MULTI_MCQ' ? 'A,B' : bulkDefaultMode === 'MATRIX' ? '' : 'A';
    const newDrafts: BulkImageDraft[] = valid.map((file, idx) => {
      const qNumMatch = file.name.match(/^Q(\d+)\./i);
      const qNum = qNumMatch ? Number(qNumMatch[1]) : idx + 1;
      const detected = autoAnswerKeys?.get(qNum);
      const autoType = meta?.detectedTypes?.get(qNum);
      const autoSubject = meta?.detectedSubjects?.get(qNum);
      const passage = meta?.detectedPassages?.get(qNum);
      let qType: BulkQuestionMode = bulkDefaultMode;
      if (detected) {
        qType = bulkMcqOnly && detected.questionType === 'NUMERICAL' ? 'SINGLE_MCQ' : detected.questionType;
      } else if (autoType) {
        qType = bulkMcqOnly && autoType === 'NUMERICAL' ? 'SINGLE_MCQ' : autoType;
      }
      // Keep Passage label/type even when answer key is a single MCQ letter
      if (passage && passage.label !== 'Direction' && qType === 'SINGLE_MCQ') {
        qType = 'PASSAGE';
      }
      const qKey = detected
        ? bulkMcqOnly && detected.questionType === 'NUMERICAL'
          ? ''
          : detected.answerKey
        : qType === 'MATRIX'
        ? ''
        : qType === 'NUMERICAL'
        ? ''
        : defaultAnswer;

      let passagePreviewUrl: string | undefined;
      if (passage?.imageFile) {
        passagePreviewUrl = passageUrlCache.get(passage.imageFile);
        if (!passagePreviewUrl) {
          passagePreviewUrl = URL.createObjectURL(passage.imageFile);
          passageUrlCache.set(passage.imageFile, passagePreviewUrl);
        }
      }

      return {
        id: `blk_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        fileName: file.name,
        previewUrl: URL.createObjectURL(file),
        questionType: qType,
        answerKey: qKey,
        detectedBy: detected ? 'PASTE' : autoType ? 'AI' : 'DEFAULT',
        subject: autoSubject,
        passageLabel: passage?.label,
        passageFile: passage?.imageFile,
        passagePreviewUrl,
        passageText: passage?.text,
      };
    });
    setBulkImages((prev) => {
      const combined = [...prev, ...newDrafts];
      combined.sort((a, b) =>
        a.fileName.localeCompare(b.fileName, undefined, { numeric: true, sensitivity: 'base' })
      );
      return combined;
    });
    if ((autoAnswerKeys && autoAnswerKeys.size > 0) || meta?.detectedTypes?.size || meta?.detectedSubjects?.size) {
      setBulkViewMode('paper');
      setBulkTypeFilter('ALL');
      setBulkSubjectFilter('ALL');
      setBulkSingleIdx(0);
    } else {
      pushToast(`Prepared ${valid.length} image(s) in order!`);
    }
  };

  const handleRemoveBulkImage = (id: string) => {
    setBulkImages((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target && target.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((item) => item.id !== id);
    });
  };

  const convertBulkDraftToMode = (item: BulkImageDraft, nextMode: BulkQuestionMode): BulkImageDraft => {
    if (item.questionType === nextMode) return item;
    let nextKey = item.answerKey;
    if (nextMode === 'NUMERICAL') {
      nextKey = /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(item.answerKey.trim()) ? item.answerKey.trim() : '';
    } else if (nextMode === 'MATRIX') {
      nextKey = normalizeMatrixAnswerKey(item.answerKey);
    } else if (nextMode === 'MULTI_MCQ') {
      const norm = normalizeMultiAnswerKey(item.answerKey);
      nextKey = norm || 'A,B';
    } else if (nextMode === 'PASSAGE') {
      const norm = normalizeMultiAnswerKey(item.answerKey);
      nextKey = norm || 'A';
    } else {
      const single = normalizeMultiAnswerKey(item.answerKey).split(',')[0];
      nextKey = single || 'A';
    }
    return {
      ...item,
      questionType: nextMode,
      answerKey: nextKey,
    };
  };

  const handleSetBulkItemMode = (id: string, nextMode: BulkQuestionMode) => {
    setQError('');
    setBulkImages((prev) =>
      prev.map((item) => (item.id === id ? convertBulkDraftToMode(item, nextMode) : item))
    );
  };

  const handleSetAllBulkMode = (nextMode: BulkQuestionMode) => {
    setBulkDefaultMode(nextMode);
    if (nextMode === 'NUMERICAL') {
      setBulkMcqOnly(false);
    }
    if (bulkImages.length > 0) {
      setQError('');
      setBulkImages((prev) => prev.map((item) => convertBulkDraftToMode(item, nextMode)));
    }
  };

  const handleSetBulkItemAnswer = (id: string, rawValue: string) => {
    setQError('');
    setBulkImages((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        if (item.questionType === 'NUMERICAL') {
          return { ...item, answerKey: sanitizeNumericalInput(rawValue) };
        }
        if (item.questionType === 'MATRIX') {
          return { ...item, answerKey: normalizeMatrixAnswerKey(rawValue) };
        }
        if (item.questionType === 'MULTI_MCQ' || item.questionType === 'PASSAGE') {
          return { ...item, answerKey: normalizeMultiAnswerKey(rawValue) };
        }
        return { ...item, answerKey: rawValue.toUpperCase() };
      })
    );
  };

  const handleToggleBulkMultiOption = (id: string, letter: 'A' | 'B' | 'C' | 'D') => {
    setQError('');
    setBulkImages((prev) =>
      prev.map((item) =>
        item.id === id
          ? { ...item, answerKey: toggleMultiAnswerOption(item.answerKey, letter) }
          : item
      )
    );
  };

  const handleApplyBulkAnswerKeys = () => {
    if (bulkImages.length === 0) return;
    const parsed = parseQuickAnswerKeys(bulkKeyPaste, bulkImages.length, { mcqOnly: bulkMcqOnly });
    if (parsed.size === 0) {
      setQError(
        bulkMcqOnly
          ? 'No MCQ keys detected. Paste keys like "1 B 2 B 3 C 4 D" or "1. A, 2. A,C" (disable MCQ Only to allow numerical/matrix keys).'
          : 'Could not detect keys. Try "1.A  2.A,C  3.42  4.A-p,q;B-r;C-s;D-p".'
      );
      return;
    }
    setQError('');
    let single = 0;
    let multi = 0;
    let numerical = 0;
    setBulkImages((prev) =>
      prev.map((item, idx) => {
        const entry = parsed.get(idx);
        if (!entry) return item;
        if (entry.questionType === 'MULTI_MCQ') multi += 1;
        else if (entry.questionType === 'NUMERICAL') numerical += 1;
        else single += 1;
        return {
          ...item,
          questionType: entry.questionType,
          answerKey: entry.answerKey,
          detectedBy: 'PASTE',
        };
      })
    );
    const parts: string[] = [];
    if (single) parts.push(`${single} Single`);
    if (multi) parts.push(`${multi} Multiple`);
    if (numerical) parts.push(`${numerical} Numerical`);
    pushToast(`Auto-detected & applied ${parsed.size} keys (${parts.join(', ')})!`);
  };

  const handleScanAnswerKeySheet = async (file: File) => {
    if (bulkImages.length === 0) {
      setQError('Upload your question images first, then scan the Answer Key sheet.');
      return;
    }
    setQError('');
    setBulkDetecting(true);
    setBulkStatusText(
      bulkMcqOnly
        ? 'Scanning Answer Key Sheet (MCQ Only)...'
        : 'Scanning Answer Key Sheet with AI (Single / Multi / Numerical)...'
    );
    try {
      const detected = await scanAnswerKeySheetWithAI({
        file,
        expectedCount: bulkImages.length,
        mcqOnly: bulkMcqOnly,
      });
      if (detected.length === 0) {
        setQError('No answer keys could be read from that image. Try a clearer crop or Quick Paste.');
        return;
      }
      const byIndex = new Map(detected.map((d) => [d.index - 1, d]));
      let matched = 0;
      setBulkImages((prev) =>
        prev.map((item, idx) => {
          const hit = byIndex.get(idx);
          if (!hit) return item;
          matched += 1;
          return {
            ...item,
            questionType: hit.questionType,
            answerKey:
              hit.answerKey ||
              (hit.questionType === 'NUMERICAL' ? '' : hit.questionType === 'MULTI_MCQ' ? 'A,B' : 'A'),
            detectedBy: 'AI',
          };
        })
      );
      pushToast(`AI scanned ${matched} answer key(s) from your sheet!`);
    } catch (err) {
      const msg = formatActionError(err, 'Answer Key sheet scan failed.');
      setQError(msg);
      pushToast(msg, 'error');
    } finally {
      setBulkDetecting(false);
      setBulkStatusText('');
    }
  };

  const handleAiDetectBulkImages = async () => {
    if (bulkImages.length === 0) return;
    setQError('');
    setBulkDetecting(true);
    setBulkStatusText(`Detecting types & keys for ${bulkImages.length} image(s)...`);
    try {
      const payload = bulkImages.map((item, idx) => ({
        index: idx + 1,
        file: item.file,
      }));
      const detectedMap = await detectBulkQuestionImagesWithAI(
        payload,
        (done, total) => {
          setBulkStatusText(`AI analyzing question images ${done}/${total}...`);
        },
        { mcqOnly: bulkMcqOnly }
      );

      let updatedCount = 0;
      setBulkImages((prev) =>
        prev.map((item, idx) => {
          const hit = detectedMap.get(idx + 1);
          if (!hit) return item;
          updatedCount += 1;
          let resolvedKey = hit.answerKey;
          if (!resolvedKey) {
            if (hit.questionType === 'NUMERICAL') resolvedKey = '';
            else if (hit.questionType === 'MULTI_MCQ') resolvedKey = 'A,B';
            else resolvedKey = 'A';
          }
          return {
            ...item,
            questionType: hit.questionType,
            answerKey: resolvedKey,
            detectedBy: 'AI',
          };
        })
      );
      pushToast(`AI detected types & keys for ${updatedCount}/${bulkImages.length} question image(s)!`);
    } catch (err) {
      const msg = formatActionError(err, 'AI detection failed for question images.');
      setQError(msg);
      pushToast(msg, 'error');
    } finally {
      setBulkDetecting(false);
      setBulkStatusText('');
    }
  };

  const handleCommitBulkImages = async (shareAfter: boolean) => {
    const targetExam = resolveTargetExam();
    if (!targetExam) {
      setQError('Please select an Exam Folder / Paper first.');
      return;
    }
    if (bulkImages.length === 0) {
      setQError('Please drop or select at least 1 question image first.');
      return;
    }
    const validationErr = validateBulkDrafts(bulkImages);
    if (validationErr) {
      setQError(validationErr);
      return;
    }

    setQError('');
    setQSaving(true);
    const total = bulkImages.length;
    const fallbackMarks = getPresetMarksFromExam(targetExam);
    const rawPos = Number(qPosMarks);
    const pos = Number.isFinite(rawPos) && rawPos >= 0 ? rawPos : fallbackMarks.pos;
    const rawNeg = Number(qNegMarks);
    const neg = Number.isFinite(rawNeg) && rawNeg >= 0 ? Math.abs(rawNeg) : fallbackMarks.neg;
    const now = new Date().toISOString();

    try {
      const uploadedUrls: string[] = new Array(total);
      let completedUploads = 0;
      const CONCURRENCY = 4;

      for (let start = 0; start < total; start += CONCURRENCY) {
        const slice = bulkImages.slice(start, start + CONCURRENCY);
        await Promise.all(
          slice.map(async (item, offset) => {
            const res = await uploadFileToServer(item.file);
            uploadedUrls[start + offset] = res.url;
            completedUploads += 1;
            setBulkStatusText(`Preparing images ${completedUploads}/${total}...`);
          })
        );
      }

      // Upload shared Passage / Direction images once each (deduplicated by File reference)
      const passageUploadedUrls = new Map<File, string>();
      const uniquePassageFiles = Array.from(
        new Set(bulkImages.map((it) => it.passageFile).filter((f): f is File => Boolean(f)))
      );
      for (const pf of uniquePassageFiles) {
        setBulkStatusText(`Uploading shared passage (${passageUploadedUrls.size + 1}/${uniquePassageFiles.length})...`);
        const pRes = await uploadFileToServer(pf);
        passageUploadedUrls.set(pf, pRes.url);
      }

      setBulkStatusText('Reading existing exam structure...');
      const existingSnap = await getDocs(collection(db, 'exams', targetExam.id, 'questions'));
      const currentDocs: Array<{ id: string } & Partial<ExamQuestion>> = existingSnap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Partial<ExamQuestion>),
      }));
      const maxOrder = currentDocs.reduce(
        (max, d) => Math.max(max, typeof d.orderIndex === 'number' ? d.orderIndex : -1),
        -1
      );
      const startIndex = Math.max(currentDocs.length, maxOrder + 1);
      const existingMarks = currentDocs.reduce((sum, d) => sum + Number(d.positiveMarks || 0), 0);

      // Write in compact chunks of 8 docs per batch so Data URLs never exceed Firestore's 10 MiB batch payload cap
      const CHUNK_SIZE = 8;
      for (let chunkStart = 0; chunkStart < total; chunkStart += CHUNK_SIZE) {
        const chunkEnd = Math.min(total, chunkStart + CHUNK_SIZE);
        setBulkStatusText(`Syncing Q${chunkStart + 1}–Q${chunkEnd} of ${total} to Cloud...`);
        const batch = writeBatch(db);
        for (let i = chunkStart; i < chunkEnd; i += 1) {
          const item = bulkImages[i];
          const orderIdx = startIndex + i;
          const displayNum = currentDocs.length + i + 1;
          const qRef = doc(collection(db, 'exams', targetExam.id, 'questions'));
          const isNumerical = item.questionType === 'NUMERICAL';
          const isMatrixGrid = item.questionType === 'MATRIX' && isMatrixGridFormat(item.answerKey);
          const normalizedKey =
            item.questionType === 'MULTI_MCQ' || item.questionType === 'PASSAGE'
              ? normalizeMultiAnswerKey(item.answerKey)
              : item.questionType === 'MATRIX'
              ? normalizeMatrixAnswerKey(item.answerKey)
              : item.answerKey.trim().toUpperCase();
          const passageUrl = item.passageFile ? passageUploadedUrls.get(item.passageFile) : undefined;
          batch.set(qRef, {
            examId: targetExam.id,
            examStatus: targetExam.status,
            orderIndex: orderIdx,
            title: `Question ${displayNum}`,
            subject: item.subject || qSubject,
            questionText: '',
            questionImageUrl: uploadedUrls[i],
            ...(passageUrl ? { passageImageUrl: passageUrl } : {}),
            ...(item.passageLabel ? { passageLabel: item.passageLabel } : {}),
            ...(item.passageText ? { passageText: item.passageText } : {}),
            questionType: item.questionType,
            options:
              isNumerical || isMatrixGrid
                ? []
                : [
                    { id: 'A', text: '' },
                    { id: 'B', text: '' },
                    { id: 'C', text: '' },
                    { id: 'D', text: '' },
                  ],
            correctAnswer: normalizedKey,
            explanation: '',
            positiveMarks: pos,
            negativeMarks: neg,
            difficulty: 'MEDIUM',
            chapter: '',
            topic: '',
            createdAt: now,
          });
        }
        await batch.commit();
      }

      const nextCount = currentDocs.length + total;
      const nextTotalMarks = existingMarks + total * pos;
      await updateDoc(doc(db, 'exams', targetExam.id), {
        questionCount: nextCount,
        totalMarks: nextTotalMarks,
        updatedAt: now,
      });

      const updatedExam: Exam = {
        ...targetExam,
        questionCount: nextCount,
        totalMarks: nextTotalMarks,
        updatedAt: now,
      };
      setQFallbackExam(updatedExam);
      if (editingExam && editingExam.id === targetExam.id) {
        setEditingExam(updatedExam);
      }
      setQTargetExamQuestionsCount(nextCount);

      if (shareAfter || updatedExam.status === 'LIVE') {
        setBulkStatusText('Syncing Public CBT Link...');
        await syncExamSnapshotQuietly(updatedExam);
      }

      closeQuestionModal();
      pushToast(`Attached ${total} question image(s) to "${targetExam.title}"!`);
      if (shareAfter) {
        shareExamLink(updatedExam);
      }
    } catch (err) {
      const msg = formatActionError(err, 'Failed to attach bulk question images.');
      setQError(msg);
      pushToast(msg, 'error');
    } finally {
      setBulkStatusText('');
      setQSaving(false);
    }
  };

  const handleCommitPdfQuestions = async (shareAfter: boolean) => {
    const targetExam = resolveTargetExam();
    if (!targetExam) {
      setQError('Please select an Exam Folder / Paper first.');
      return;
    }
    const validationErr = validatePdfQuestionDrafts(pdfImportDrafts);
    if (validationErr) {
      setQError(validationErr);
      return;
    }

    setQError('');
    setQSaving(true);
    const total = pdfImportDrafts.length;
    const fallbackMarks = getPresetMarksFromExam(targetExam);
    const rawPos = Number(qPosMarks);
    const pos = Number.isFinite(rawPos) && rawPos >= 0 ? rawPos : fallbackMarks.pos;
    const rawNeg = Number(qNegMarks);
    const neg = Number.isFinite(rawNeg) && rawNeg >= 0 ? Math.abs(rawNeg) : fallbackMarks.neg;
    const now = new Date().toISOString();

    try {
      let uploadedPdfUrl = targetExam.pdfUrl || '';
      if (pdfAttachOriginal && pdfImportFile) {
        setPdfImportStatus('Uploading original reference PDF...');
        const up = await uploadFileToServer(pdfImportFile);
        uploadedPdfUrl = up.url;
      }

      setPdfImportStatus('Reading existing exam structure...');
      const existingSnap = await getDocs(collection(db, 'exams', targetExam.id, 'questions'));
      const currentDocs: Array<{ id: string } & Partial<ExamQuestion>> = existingSnap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Partial<ExamQuestion>),
      }));
      const maxOrder = currentDocs.reduce(
        (max, d) => Math.max(max, typeof d.orderIndex === 'number' ? d.orderIndex : -1),
        -1
      );
      const startIndex = Math.max(currentDocs.length, maxOrder + 1);
      const existingMarks = currentDocs.reduce((sum, d) => sum + Number(d.positiveMarks || 0), 0);

      const CHUNK_SIZE = 15;
      for (let chunkStart = 0; chunkStart < total; chunkStart += CHUNK_SIZE) {
        const chunkEnd = Math.min(total, chunkStart + CHUNK_SIZE);
        setPdfImportStatus(`Syncing Q${chunkStart + 1}–Q${chunkEnd} of ${total} to Cloud...`);
        const batch = writeBatch(db);
        for (let i = chunkStart; i < chunkEnd; i += 1) {
          const item = pdfImportDrafts[i];
          const orderIdx = startIndex + i;
          const displayNum = currentDocs.length + i + 1;
          const qRef = doc(collection(db, 'exams', targetExam.id, 'questions'));
          const isNumerical = item.questionType === 'NUMERICAL';
          const normalizedKey =
            item.questionType === 'MULTI_MCQ'
              ? normalizeMultiAnswerKey(item.answerKey)
              : item.answerKey.trim().toUpperCase();
          batch.set(qRef, {
            examId: targetExam.id,
            examStatus: targetExam.status,
            orderIndex: orderIdx,
            title: item.title || `Question ${displayNum}`,
            subject: qSubject,
            questionText: item.questionText.trim(),
            questionImageUrl: '',
            questionType: item.questionType,
            options: isNumerical
              ? []
              : item.options.length === 4
              ? item.options.map((o) => ({ id: o.id, text: o.text.trim() }))
              : [
                  { id: 'A', text: '' },
                  { id: 'B', text: '' },
                  { id: 'C', text: '' },
                  { id: 'D', text: '' },
                ],
            correctAnswer: normalizedKey,
            explanation: item.explanation || '',
            positiveMarks: pos,
            negativeMarks: neg,
            difficulty: item.difficulty || 'MEDIUM',
            chapter: item.chapter || '',
            topic: item.topic || '',
            createdAt: now,
          });
        }
        await batch.commit();
      }

      const nextCount = currentDocs.length + total;
      const nextTotalMarks = existingMarks + total * pos;
      await updateDoc(doc(db, 'exams', targetExam.id), {
        questionCount: nextCount,
        totalMarks: nextTotalMarks,
        ...(uploadedPdfUrl ? { pdfUrl: uploadedPdfUrl } : {}),
        updatedAt: now,
      });

      const updatedExam: Exam = {
        ...targetExam,
        questionCount: nextCount,
        totalMarks: nextTotalMarks,
        ...(uploadedPdfUrl ? { pdfUrl: uploadedPdfUrl } : {}),
        updatedAt: now,
      };
      setQFallbackExam(updatedExam);
      if (editingExam && editingExam.id === targetExam.id) {
        setEditingExam(updatedExam);
      }
      setQTargetExamQuestionsCount(nextCount);

      if (shareAfter || updatedExam.status === 'LIVE') {
        setPdfImportStatus('Syncing Public CBT Link...');
        await syncExamSnapshotQuietly(updatedExam);
      }

      closeQuestionModal();
      pushToast(`Imported ${total} question(s) from PDF into "${targetExam.title}"!`);
      if (shareAfter) {
        shareExamLink(updatedExam);
      }
    } catch (err) {
      const msg = formatActionError(err, 'Failed to save PDF questions.');
      setQError(msg);
      pushToast(msg, 'error');
    } finally {
      setPdfImportStatus('');
      setQSaving(false);
    }
  };

  const handleOpenBulkImagesShortcut = () => {
    const preferredExam = editingExam || exams[0];
    if (!preferredExam) {
      pushToast('Create an Exam Folder first, then drop 10–100 question images at once!');
      openCreateFolderModal(undefined, false);
      return;
    }
    openQuestionBuilderForExam(preferredExam, 'bulk');
  };

  const handleOpenPdfImportShortcut = () => {
    const preferredExam = editingExam || exams[0];
    if (!preferredExam) {
      pushToast('Create an Exam Folder first, then upload your Question Paper PDF!');
      openCreateFolderModal(undefined, false);
      return;
    }
    openQuestionBuilderForExam(preferredExam, 'pdf');
  };

  const toggleAnswerKeyOption = (optId: string) => {
    setQIsDirty(true);
    setQSavedBadge('');
    if (qType === 'MULTI_MCQ') {
      const current = new Set(
        qCorrectAnswer
          .split(',')
          .map((x) => x.trim().toUpperCase())
          .filter(Boolean)
      );
      if (current.has(optId)) current.delete(optId);
      else current.add(optId);
      setQCorrectAnswer(Array.from(current).sort().join(','));
    } else {
      setQCorrectAnswer(optId);
    }
  };

  const handleDeleteExamQuestion = async (q: ExamQuestion) => {
    if (!editingExam) return;
    try {
      await deleteDoc(doc(db, 'exams', editingExam.id, 'questions', q.id));
      const remaining = examQuestions.filter((item) => item.id !== q.id);
      const nextCount = remaining.length;
      const nextMarks = remaining.reduce((sum, item) => sum + Number(item.positiveMarks || 0), 0);
      await updateDoc(doc(db, 'exams', editingExam.id), {
        questionCount: nextCount,
        totalMarks: nextMarks,
        updatedAt: new Date().toISOString(),
      });
      const updated = { ...editingExam, questionCount: nextCount, totalMarks: nextMarks };
      setEditingExam(updated);
      if (updated.status === 'LIVE') {
        void syncExamSnapshotQuietly(updated);
      }
      pushToast('Question removed from paper.');
    } catch (err) {
      pushToast(formatActionError(err, 'Failed to remove question.'), 'error');
    }
  };

  const handleUploadExamPdf = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.currentTarget.value = '';
    if (!file || !editingExam) return;
    setUploadingPdf(true);
    try {
      const res = await uploadFileToServer(file);
      await updateDoc(doc(db, 'exams', editingExam.id), {
        pdfUrl: res.url,
        updatedAt: new Date().toISOString(),
      });
      setEditingExam({ ...editingExam, pdfUrl: res.url });
      pushToast('Exam reference PDF attached.');
    } catch (err) {
      pushToast(formatActionError(err, 'Failed to upload exam PDF.'), 'error');
    } finally {
      setUploadingPdf(false);
    }
  };

  const handleRunExamOCR = async () => {
    if (!ocrFile || !editingExam) return;
    setOcrError('');
    setOcrLoading(true);
    try {
      const extracted = await extractMathQuestionsWithOCR({
        file: ocrFile,
        defaultClass: editingExam.classLevel === 'All Classes' ? 'Class 12th' : editingExam.classLevel,
        defaultExamCategory: editingExam.target,
      });
      setOcrDrafts(extracted);
      if (extracted.length === 0) {
        setOcrError('No questions were detected in the uploaded file. Try a clearer image or PDF.');
      }
    } catch (err) {
      const msg = formatActionError(err, 'OCR extraction failed.');
      setOcrError(msg);
      pushToast(msg, 'error');
    } finally {
      setOcrLoading(false);
    }
  };

  const handleCommitExamOCR = async () => {
    if (!editingExam || ocrDrafts.length === 0) return;
    setOcrError('');
    const now = new Date().toISOString();
    try {
      const batch = writeBatch(db);
      let addedMarks = 0;
      const validTypes = new Set<QuestionType>(['SINGLE_MCQ', 'MULTI_MCQ', 'NUMERICAL', 'INTEGER', 'IMAGE_BASED']);
      const validDiffs = new Set(['EASY', 'MEDIUM', 'HARD']);

      const examPreset = getPresetMarksFromExam(editingExam);
      ocrDrafts.forEach((d, idx) => {
        const rawPos = Number(d.positiveMarks);
        const pos = Number.isFinite(rawPos) && rawPos >= 0 ? rawPos : examPreset.pos;
        const rawNeg = Number(d.negativeMarks);
        const neg = Number.isFinite(rawNeg) && rawNeg >= 0 ? Math.abs(rawNeg) : examPreset.neg;
        addedMarks += pos;
        const qTypeVal: QuestionType = validTypes.has(d.questionType as QuestionType)
          ? (d.questionType as QuestionType)
          : 'SINGLE_MCQ';
        const diffVal = validDiffs.has(String(d.difficulty)) ? d.difficulty : 'MEDIUM';
        batch.set(doc(collection(db, 'exams', editingExam.id, 'questions')), {
          examId: editingExam.id,
          examStatus: editingExam.status,
          orderIndex: examQuestions.length + idx,
          title: (d.title || `Q${examQuestions.length + idx + 1}`).slice(0, 240),
          subject: d.subject || editingExam.subject || 'Combined PCMB',
          questionText: (d.questionText || `Extracted Question ${idx + 1}`).slice(0, 14500),
          questionImageUrl: '',
          questionType: qTypeVal,
          options: Array.isArray(d.options) ? d.options.slice(0, 8) : [],
          correctAnswer: String(d.correctAnswer || '').slice(0, 490),
          explanation: String(d.explanation || '').slice(0, 9500),
          positiveMarks: pos,
          negativeMarks: neg,
          difficulty: diffVal,
          chapter: String(d.chapter || '').slice(0, 110),
          topic: String(d.topic || '').slice(0, 110),
          createdAt: now,
        });
      });
      const existingMarks = examQuestions.reduce((sum, q) => sum + Number(q.positiveMarks || 0), 0);
      const nextCount = examQuestions.length + ocrDrafts.length;
      const nextMarks = existingMarks + addedMarks;
      batch.update(doc(db, 'exams', editingExam.id), {
        questionCount: nextCount,
        totalMarks: nextMarks,
        updatedAt: now,
      });
      await batch.commit();
      const updated = { ...editingExam, questionCount: nextCount, totalMarks: nextMarks };
      setEditingExam(updated);
      if (updated.status === 'LIVE') {
        void syncExamSnapshotQuietly(updated);
      }
      setOcrDrafts([]);
      setQuestionSubView('list');
      pushToast(`Imported ${ocrDrafts.length} OCR questions into "${editingExam.title}".`);
    } catch (err) {
      const msg = formatActionError(err, 'Failed to save OCR questions.');
      setOcrError(msg);
      pushToast(msg, 'error');
    }
  };

  const shareExamLink = (ex: Exam) => {
    setShareModalExam(ex);
  };

  const handleClone = async (ex: Exam) => {
    try {
      await cloneExamIsolated(ex, `${ex.title} (Copy)`, `${ex.code}-COPY`);
      pushToast(`Cloned "${ex.title}" cleanly.`);
    } catch (err) {
      pushToast(formatActionError(err, 'Failed to clone exam.'), 'error');
    }
  };

  if (cbtTestExam) {
    return <CBTExamInterface exam={cbtTestExam} isPreviewMode onExit={() => setCbtTestExam(null)} />;
  }

  const resolvedModalClass = (customClassMode ? customClassInput : classLevel).trim() || 'All Classes';
  const classLabelForModal = resolvedModalClass;

  const matchingClassStudents = students.filter(
    (s) => resolvedModalClass === 'All Classes' || s.classLevel === resolvedModalClass
  );

  return (
    <div className="space-y-5">
      {/* Page Header (Matches Screenshot 1) */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#0F172A]">Exam Management</h1>
          <p className="text-xs font-mono text-slate-500 mt-1 tabular-nums">
            Organized by Examination Folders · {exams.length} Papers ·{' '}
            <span className="text-emerald-700 font-semibold">{liveCount} Live</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-mono font-semibold rounded-lg border ${
              needsCloudAuth
                ? 'bg-amber-50 border-amber-200 text-amber-800'
                : syncStatus === 'SYNCED'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                : 'bg-slate-100 border-[#E2E8F0] text-slate-600'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {needsCloudAuth ? 'Cloud Auth Required' : syncStatus === 'SYNCED' ? 'Cloud Sync Active' : 'Offline Mode'}
          </span>
          <button
            type="button"
            onClick={handleOpenPdfImportShortcut}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold border border-blue-300 bg-blue-50 text-[#0032A0] rounded-lg hover:bg-blue-100 transition-colors"
          >
            <FileText className="w-4 h-4" />
            Upload PDF
          </button>
          <button
            type="button"
            onClick={handleOpenBulkImagesShortcut}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold border border-emerald-300 bg-emerald-50 text-[#059669] rounded-lg hover:bg-emerald-100 transition-colors"
          >
            <ImagePlus className="w-4 h-4" />
            Bulk Images
          </button>
          <button
            type="button"
            onClick={() => openCreateFolderModal(undefined, false)}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#0F172A] text-white rounded-lg hover:bg-slate-800 transition-colors"
          >
            <FolderPlus className="w-4 h-4" />
            Create Exam Folder
          </button>
          <button
            type="button"
            onClick={() => openCreateFolderModal(undefined, true)}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a] transition-colors"
          >
            <Plus className="w-4 h-4" />
            Create Online Exam
          </button>
        </div>
      </div>

      {/* Filter Chrome: Subject Pills + Search + Status + Folder Pills */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Subject Pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            {subjectPills.map((subj) => (
              <button
                key={subj}
                type="button"
                onClick={() => setSubjectFilter(subj)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                  subjectFilter === subj
                    ? 'bg-[#0F172A] text-white border-[#0F172A]'
                    : 'bg-white text-slate-600 border-[#E2E8F0] hover:bg-slate-50'
                }`}
              >
                {subj}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(['ALL', 'LIVE', 'DRAFT'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setStatusFilter(f)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                    statusFilter === f ? 'bg-white text-[#0032A0] shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f === 'ALL' ? 'All' : f === 'LIVE' ? 'Live' : 'Draft'}
                </button>
              ))}
            </div>
            <div className="relative w-full sm:w-auto sm:min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search title, code, folder..."
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
              />
            </div>
          </div>
        </div>

        {/* Folder Filter Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={() => setFolderFilter('ALL')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
              folderFilter === 'ALL'
                ? 'bg-[#0032A0] text-white border-[#0032A0]'
                : 'bg-slate-50 text-slate-700 border-[#E2E8F0] hover:bg-slate-100'
            }`}
          >
            All Folders ({exams.length})
          </button>
          {folderSummaries.map(([fName, fExams]) => (
            <button
              key={fName}
              type="button"
              onClick={() => setFolderFilter(fName)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                folderFilter === fName
                  ? 'bg-[#0032A0] text-white border-[#0032A0]'
                  : 'bg-white text-slate-700 border-[#E2E8F0] hover:bg-slate-50'
              }`}
            >
              <Folder className="w-3 h-3" />
              {fName} ({fExams.length})
            </button>
          ))}
        </div>
      </div>

      {/* Folder-Grouped Exam Cards (Matches Screenshot 1 Background List) */}
      {groupedFilteredExams.length === 0 ? (
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-12 text-center">
          <Folder className="w-10 h-10 text-slate-300 mx-auto mb-3" />
          <p className="font-display font-bold text-base text-[#0F172A]">No Exam Folders Found</p>
          <p className="text-xs text-slate-500 mt-1">
            Click &ldquo;Create Exam Folder&rdquo; to create your first folder and add questions directly.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {groupedFilteredExams.map(([fName, fExams]) => {
            const firstExam = fExams[0];
            return (
              <div key={fName} className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
                {/* Folder Header */}
                <div className="px-5 py-3.5 bg-slate-50/80 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <Folder className="w-4 h-4 text-[#0032A0]" />
                      <h2 className="font-display font-bold text-base text-[#0F172A]">{fName}</h2>
                      <span className="px-2 py-0.5 text-[11px] font-mono font-semibold bg-white border border-[#E2E8F0] rounded text-slate-600">
                        {fExams.length} {fExams.length === 1 ? 'Exam' : 'Exams'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {firstExam?.subject || 'Combined PCMB'} · {firstExam?.examTag || firstExam?.target}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openCreateFolderModal(fName, true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] bg-white text-[#0032A0] hover:bg-blue-50 rounded-lg"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Paper to Folder
                  </button>
                </div>

                {/* Exams Inside Folder */}
                <div className="divide-y divide-slate-100">
                  {fExams.map((ex) => (
                    <div
                      key={ex.id}
                      className="px-5 py-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4 hover:bg-slate-50/50 transition-colors"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-500">
                          <span className="font-bold text-[#0032A0]">{ex.code}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-slate-700">{ex.subject || 'Combined PCMB'}</span>
                          <span aria-hidden="true">·</span>
                          <span>{ex.classLevel}</span>
                          <span aria-hidden="true">·</span>
                          <span>{ex.examTag || ex.target}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            {ex.durationMinutes} min · {ex.totalMarks} Marks
                          </span>
                          {ex.webcamEnabled && (
                            <span className="px-1.5 py-0.5 bg-blue-50 text-[#0032A0] rounded text-[10px]">
                              Webcam
                            </span>
                          )}
                          {ex.randomizeQuestions && (
                            <span className="px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded text-[10px]">
                              Randomized
                            </span>
                          )}
                          {ex.isPaid && Number(ex.feeAmount || 0) > 0 && (
                            <span
                              className="px-1.5 py-0.5 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded text-[10px] font-bold"
                              title={
                                ex.autoAssignAfterPay !== false
                                  ? 'Sold on Home Screen · Auto-assigned after payment'
                                  : 'Sold on Home Screen · Manual verification'
                              }
                            >
                              ₹{Number(ex.feeAmount)} Paid{ex.autoAssignAfterPay !== false ? ' · Auto-Assign' : ''}
                            </span>
                          )}
                        </div>
                        <h3 className="font-display font-bold text-sm sm:text-base text-[#0F172A] truncate">
                          {ex.title}
                        </h3>
                      </div>

                      {/* Action Buttons Bar (Matches Screenshot 1) */}
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditExamModal(ex, 'questions')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 text-slate-700 rounded-lg"
                        >
                          <FileText className="w-3.5 h-3.5 text-[#0032A0]" />
                          Questions ({ex.questionCount || 0})
                        </button>
                        <button
                          type="button"
                          onClick={() => openQuestionBuilderForExam(ex)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-blue-50 text-[#0032A0] rounded-lg"
                          title="Add Question directly"
                        >
                          <Plus className="w-3.5 h-3.5" />Q
                        </button>
                        <button
                          type="button"
                          onClick={() => shareExamLink(ex)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 text-slate-700 rounded-lg"
                        >
                          <Share2 className="w-3.5 h-3.5 text-slate-500" />
                          Share
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditExamModal(ex, 'info')}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg border ${
                            ex.isPaid && Number(ex.feeAmount || 0) > 0
                              ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                              : 'bg-white border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                          }`}
                          title="Sell this exam on the home screen (no login required for students)"
                        >
                          {ex.isPaid && Number(ex.feeAmount || 0) > 0 ? `₹${Number(ex.feeAmount)} Paid` : '₹ Sell'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setCbtTestExam(ex)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg"
                        >
                          <Play className="w-3.5 h-3.5" />
                          Start CBT
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const next = ex.status === 'LIVE' ? 'DRAFT' : 'LIVE';
                            try {
                              await toggleExamStatus(ex.id, next);
                              void syncExamSnapshotQuietly({ ...ex, status: next });
                              pushToast(`"${ex.title}" is now ${next}.`);
                            } catch (err) {
                              pushToast(formatActionError(err, 'Failed to change exam status.'), 'error');
                            }
                          }}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg border ${
                            ex.status === 'LIVE'
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                              : 'bg-slate-100 border-slate-200 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          <Globe className="w-3 h-3" />
                          {ex.status === 'LIVE' ? 'Live' : 'Draft'}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditExamModal(ex, 'info')}
                          className="p-1.5 text-slate-500 hover:text-[#0032A0] hover:bg-slate-100 rounded-lg border border-transparent hover:border-[#E2E8F0]"
                          title="Edit Folder & Exam Settings"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditExamModal(ex, 'students')}
                          className="p-1.5 text-slate-500 hover:text-[#0032A0] hover:bg-slate-100 rounded-lg border border-transparent hover:border-[#E2E8F0]"
                          title="Assign Students & Batches"
                        >
                          <Users className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleClone(ex)}
                          className="p-1.5 text-slate-500 hover:text-[#0032A0] hover:bg-slate-100 rounded-lg border border-transparent hover:border-[#E2E8F0]"
                          title="Clone Exam"
                        >
                          <Layers className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setAnalyticsExam(ex)}
                          className="p-1.5 text-slate-500 hover:text-[#0032A0] hover:bg-slate-100 rounded-lg border border-transparent hover:border-[#E2E8F0]"
                          title="Analytics"
                        >
                          <BarChart3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await deleteExamCompletely(ex.id);
                              pushToast(`Deleted exam "${ex.title}".`);
                            } catch (err) {
                              pushToast(formatActionError(err, 'Failed to delete exam.'), 'error');
                            }
                          }}
                          className="p-1.5 text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg border border-transparent hover:border-red-200"
                          title="Delete Exam"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* =====================================================================
          MODAL 1: Create / Edit Exam Folder (Matches Screenshot 1)
         ===================================================================== */}
      {folderModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden shadow-xl">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-[#E2E8F0] shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <FolderPlus className="w-5 h-5 text-[#0032A0] shrink-0" />
                <h2 className="font-display font-bold text-base text-[#0F172A] truncate">{folderModalTitle}</h2>
              </div>
              <button
                type="button"
                onClick={() => setFolderModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg shrink-0"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 3 Tabs: Folder Info | Questions (N) | Students (Class) */}
            <div className="flex items-center gap-4 sm:gap-6 px-4 sm:px-6 border-b border-[#E2E8F0] bg-slate-50/50 shrink-0 overflow-x-auto whitespace-nowrap">
              <button
                type="button"
                onClick={() => setFolderModalTab('info')}
                className={`inline-flex items-center gap-1.5 py-3 text-xs font-semibold border-b-2 transition-colors ${
                  folderModalTab === 'info'
                    ? 'border-[#0032A0] text-[#0032A0]'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                <Folder className="w-3.5 h-3.5" />
                Folder Info
              </button>
              <button
                type="button"
                onClick={() => setFolderModalTab('questions')}
                className={`inline-flex items-center gap-1.5 py-3 text-xs font-semibold border-b-2 transition-colors ${
                  folderModalTab === 'questions'
                    ? 'border-[#0032A0] text-[#0032A0]'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                Questions ({editingExam ? examQuestions.length : 0})
              </button>
              <button
                type="button"
                onClick={() => setFolderModalTab('students')}
                className={`inline-flex items-center gap-1.5 py-3 text-xs font-semibold border-b-2 transition-colors ${
                  folderModalTab === 'students'
                    ? 'border-[#0032A0] text-[#0032A0]'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                Students ({classLabelForModal})
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5">
              {folderError && (
                <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 space-y-2">
                  <p className="font-medium leading-relaxed">{folderError}</p>
                  {needsCloudAuth && (
                    <button
                      type="button"
                      disabled={linkingCloud}
                      onClick={handleInlineLinkCloud}
                      className="px-3 py-1.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-md disabled:opacity-60"
                    >
                      {linkingCloud ? 'Linking Cloud Account...' : 'Link Cloud Account Now'}
                    </button>
                  )}
                </div>
              )}

              {/* TAB 1: FOLDER INFO */}
              {folderModalTab === 'info' && (
                <form id="exam-folder-form" onSubmit={handleSaveFolderOrExam} className="space-y-4">
                  {!editingExam && showAdvancedModePicker && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
                      {[
                        { id: 'blank', label: '1. Blank Paper' },
                        { id: 'copy', label: '2. Copy Previous Exam' },
                        { id: 'bank', label: '3. Import From Bank' },
                      ].map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setCreateMode(m.id as typeof createMode)}
                          className={`py-1.5 text-xs font-semibold rounded-md transition-colors ${
                            createMode === m.id ? 'bg-white text-[#0032A0] shadow-xs' : 'text-slate-600'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  )}

                  {!editingExam && createMode === 'copy' && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Source Exam to Copy
                      </label>
                      <select
                        required
                        value={sourceExamId}
                        onChange={(e) => setSourceExamId(e.target.value)}
                        className="w-full px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white"
                      >
                        <option value="">Select source exam...</option>
                        {exams.map((ex) => (
                          <option key={ex.id} value={ex.id}>
                            [{ex.code}] {ex.title} — {ex.questionCount || 0} Qs
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Row 1: Folder Name * & Exam Name * */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                        Folder Name <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        value={folderName}
                        onChange={(e) => setFolderName(e.target.value)}
                        placeholder="e.g. 11th PCMB Mock Paper 1"
                        className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                        Exam Name <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="e.g. Class 11th Mock Test"
                        className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>
                  </div>

                  {/* Row 2: Class / Section & Exam Name / Custom Marking */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                        Class / Section
                      </label>
                      <select
                        value={customClassMode ? '__CUSTOM__' : classLevel}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '__CUSTOM__') {
                            setCustomClassMode(true);
                            setCustomClassInput(PRESET_CLASS_OPTIONS.includes(classLevel) ? '' : classLevel);
                          } else {
                            setCustomClassMode(false);
                            setClassLevel(val);
                          }
                        }}
                        className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white focus:outline-none focus:border-[#2563EB]"
                      >
                        {classOptions.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                        <option value="__CUSTOM__">+ Custom Class / Batch...</option>
                      </select>
                      {customClassMode && (
                        <input
                          type="text"
                          required
                          maxLength={60}
                          value={customClassInput}
                          onChange={(e) => setCustomClassInput(e.target.value)}
                          placeholder="e.g. Class 10th, GPAT Batch, B.Pharm..."
                          className="mt-2 w-full px-3 py-2 text-sm border border-[#0032A0] rounded-lg focus:outline-none"
                        />
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                        Exam Tag / Custom Exam Name
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        {EXAM_TAG_PRESETS.map((preset) => {
                          const active = !isCustomExamTag && target === preset.target;
                          return (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() => handleSelectTagPreset(preset)}
                              className={`px-2.5 py-2 text-xs font-semibold rounded-lg border transition-colors text-center ${
                                active
                                  ? 'bg-[#0032A0] text-white border-[#0032A0]'
                                  : 'bg-white text-slate-700 border-[#E2E8F0] hover:bg-slate-50'
                              }`}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          onClick={handleSelectCustomExamTag}
                          className={`px-2.5 py-2 text-xs font-semibold rounded-lg border transition-colors text-center ${
                            isCustomExamTag
                              ? 'bg-[#0032A0] text-white border-[#0032A0]'
                              : 'bg-white text-[#0032A0] border-dashed border-[#0032A0]/60 hover:bg-blue-50'
                          }`}
                        >
                          + Custom Exam
                        </button>
                      </div>
                      {isCustomExamTag && (
                        <input
                          type="text"
                          required
                          maxLength={80}
                          value={customExamNameInput}
                          onChange={(e) => setCustomExamNameInput(e.target.value)}
                          placeholder="e.g. GPAT, CUET, Olympiad, Board Mock..."
                          className="mt-2 w-full px-3 py-2 text-sm border border-[#0032A0] rounded-lg focus:outline-none"
                        />
                      )}
                    </div>
                  </div>

                  {/* Custom Marking per Question */}
                  <div className="p-3 bg-slate-50 border border-[#E2E8F0] rounded-lg space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#0F172A]">
                        Custom Marking Scheme (Default per Question)
                      </span>
                      <span className="text-[11px] font-mono text-[#0032A0] font-semibold">
                        +{Number.isFinite(Number(defaultPosMarks)) ? defaultPosMarks : 0} / -{Number.isFinite(Number(defaultNegMarks)) ? Math.abs(Number(defaultNegMarks)) : 0}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Correct Marks (+)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step="0.25"
                          value={defaultPosMarks}
                          onChange={(e) => {
                            const v = Math.max(0, Number(e.target.value));
                            setDefaultPosMarks(v);
                            maybeUpdateAutoMarkingInstructions(v, defaultNegMarks);
                            if (editingExam && examQuestions.length > 0) {
                              setApplyMarkingToExisting(true);
                            }
                          }}
                          className="w-full px-3 py-1.5 text-sm font-mono bg-white border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Negative Marks (-, 0 for none)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step="0.25"
                          value={defaultNegMarks}
                          onChange={(e) => {
                            const v = Math.max(0, Number(e.target.value));
                            setDefaultNegMarks(v);
                            maybeUpdateAutoMarkingInstructions(defaultPosMarks, v);
                            if (editingExam && examQuestions.length > 0) {
                              setApplyMarkingToExisting(true);
                            }
                          }}
                          className="w-full px-3 py-1.5 text-sm font-mono bg-white border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                        />
                      </div>
                    </div>
                    {editingExam && examQuestions.length > 0 && (
                      <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-1">
                        <input
                          type="checkbox"
                          checked={applyMarkingToExisting}
                          onChange={(e) => setApplyMarkingToExisting(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[#0032A0]"
                        />
                        <span>
                          Apply (+{defaultPosMarks}/-{defaultNegMarks}) marking to all {examQuestions.length} existing question(s) &amp; recalculate total marks
                        </span>
                      </label>
                    )}
                  </div>

                  {/* Row 3: Subject, Passing marks, Duration */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="sm:col-span-1">
                      <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                        Subject
                      </label>
                      <select
                        value={customSubjectMode ? '__CUSTOM__' : subject}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '__CUSTOM__') {
                            setCustomSubjectMode(true);
                            setCustomSubjectInput(SUBJECT_OPTIONS.includes(subject) ? '' : subject);
                          } else {
                            setCustomSubjectMode(false);
                            setSubject(val);
                          }
                        }}
                        className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white focus:outline-none focus:border-[#2563EB]"
                      >
                        {subjectDropdownOptions.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                        <option value="__CUSTOM__">+ Custom Subject...</option>
                      </select>
                      {customSubjectMode && (
                        <input
                          type="text"
                          maxLength={80}
                          value={customSubjectInput}
                          onChange={(e) => setCustomSubjectInput(e.target.value)}
                          placeholder="e.g. Pharmacology, English..."
                          className="mt-2 w-full px-3 py-1.5 text-sm border border-[#0032A0] rounded-lg focus:outline-none"
                        />
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                        Passing marks
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={passingMarks}
                        onChange={(e) => setPassingMarks(Number(e.target.value))}
                        className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg font-mono focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                        Duration (mins)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={600}
                        value={durationMinutes}
                        onChange={(e) => setDurationMinutes(Number(e.target.value))}
                        className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg font-mono focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>
                  </div>

                  {/* Row 4: Toggles (Publish, Webcam, Randomize) + Exam Code pill */}
                  <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                    <div className="flex flex-wrap items-center gap-5">
                      <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={publishImmediate}
                          onClick={() => setPublishImmediate((v) => !v)}
                          className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${
                            publishImmediate ? 'bg-[#0032A0]' : 'bg-slate-300'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                              publishImmediate ? 'translate-x-4.5' : 'translate-x-0.5'
                            }`}
                          />
                        </button>
                        <span className="text-xs font-semibold text-[#0F172A]">Publish</span>
                      </label>

                      <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={webcamEnabled}
                          onClick={() => setWebcamEnabled((v) => !v)}
                          className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${
                            webcamEnabled ? 'bg-[#0032A0]' : 'bg-slate-300'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                              webcamEnabled ? 'translate-x-4.5' : 'translate-x-0.5'
                            }`}
                          />
                        </button>
                        <span className="text-xs font-semibold text-[#0F172A]">Webcam</span>
                      </label>

                      <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={randomizeQuestions}
                          onClick={() => setRandomizeQuestions((v) => !v)}
                          className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${
                            randomizeQuestions ? 'bg-[#0032A0]' : 'bg-slate-300'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                              randomizeQuestions ? 'translate-x-4.5' : 'translate-x-0.5'
                            }`}
                          />
                        </button>
                        <span className="text-xs font-semibold text-[#0F172A]">Randomize</span>
                      </label>
                    </div>

                    <div className="flex items-center gap-1.5 text-xs font-mono text-slate-500">
                      <span>Code:</span>
                      <input
                        type="text"
                        value={code}
                        onChange={(e) => setCode(e.target.value)}
                        className="w-24 px-2 py-1 text-xs font-mono border border-[#E2E8F0] rounded bg-slate-50 text-[#0032A0] font-semibold"
                      />
                    </div>
                  </div>

                  {/* Row 4b: Paid Exam & Home Screen Store */}
                  <div className={`border rounded-xl p-4 space-y-3 transition-colors ${isPaid ? 'bg-emerald-50/50 border-emerald-200' : 'bg-slate-50/60 border-[#E2E8F0]'}`}>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isPaid}
                          onClick={() => setIsPaid((v) => !v)}
                          className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${
                            isPaid ? 'bg-emerald-600' : 'bg-slate-300'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                              isPaid ? 'translate-x-4.5' : 'translate-x-0.5'
                            }`}
                          />
                        </button>
                        <div>
                          <span className="text-xs font-bold text-[#0F172A] block">
                            Sell on Home Screen (Paid Exam)
                          </span>
                          <span className="text-[11px] text-slate-500 block">
                            Show a Buy Exam button on the home screen and student portal
                          </span>
                        </div>
                      </label>
                      {isPaid && (
                        <span className="px-2.5 py-1 rounded-md bg-emerald-100 text-emerald-800 text-[11px] font-mono font-bold">
                          ₹{Math.max(0, Number(feeAmount) || 0)}
                        </span>
                      )}
                    </div>

                    {isPaid && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                            Exam Fee (₹ INR) *
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={100000}
                            value={feeAmount}
                            onChange={(e) => setFeeAmount(Number(e.target.value))}
                            placeholder="e.g. 100"
                            className="w-full px-3 py-2 text-sm border border-emerald-200 bg-white rounded-lg font-mono font-bold text-[#0F172A] focus:outline-none focus:border-emerald-500"
                          />
                        </div>
                        <div className="sm:col-span-2 flex items-end">
                          <label className="inline-flex items-start gap-2.5 cursor-pointer select-none p-2.5 rounded-lg bg-white border border-emerald-200 w-full">
                            <input
                              type="checkbox"
                              checked={autoAssignAfterPay}
                              onChange={(e) => setAutoAssignAfterPay(e.target.checked)}
                              className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                            />
                            <span className="text-xs leading-snug">
                              <strong className="text-[#0F172A] block">Auto-Assign Immediately After Payment</strong>
                              <span className="text-[11px] text-slate-500">
                                Students get instant CBT access as soon as they submit payment (uncheck for manual admin UTR verification).
                              </span>
                            </span>
                          </label>
                        </div>
                        <div className="sm:col-span-3">
                          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                            Short Store Description (Optional)
                          </label>
                          <input
                            type="text"
                            maxLength={600}
                            value={storeDescription}
                            onChange={(e) => setStoreDescription(e.target.value)}
                            placeholder="e.g. Full-length GPAT mock test with instant rank & CBT scorecard"
                            className="w-full px-3 py-2 text-xs border border-emerald-200 bg-white rounded-lg focus:outline-none focus:border-emerald-500"
                          />
                        </div>
                        {!settings.portalConfig?.upiId?.trim() && (
                          <p className="sm:col-span-3 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                            Tip: Add your institute UPI ID in Settings &rarr; Branding &amp; Payment Info so students can scan &amp; pay directly with Google Pay / PhonePe / Paytm.
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Row 5: Bank selection if Import mode */}
                  {!editingExam && createMode === 'bank' && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Select Questions from Question Bank ({selectedBankIds.length} selected)
                      </label>
                      <div className="max-h-40 overflow-y-auto border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
                        {bankQuestions.map((q) => (
                          <label key={q.id} className="flex items-start gap-2.5 p-2.5 text-xs cursor-pointer hover:bg-slate-50">
                            <input
                              type="checkbox"
                              checked={selectedBankIds.includes(q.id)}
                              onChange={() =>
                                setSelectedBankIds((prev) =>
                                  prev.includes(q.id) ? prev.filter((id) => id !== q.id) : [...prev, q.id]
                                )
                              }
                              className="mt-0.5"
                            />
                            <div className="min-w-0">
                              <p className="font-semibold text-[#0F172A]">{q.title}</p>
                              <p className="font-mono text-slate-500">
                                {q.classLevel} · {q.examCategory} · +{q.positiveMarks}/-{q.negativeMarks}
                              </p>
                            </div>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Row 6: Instructions */}
                  <div>
                    <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                      Instructions
                    </label>
                    <textarea
                      rows={2}
                      value={instructions}
                      onChange={(e) => setInstructions(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>

                  {/* Row 7: Start at & End at */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                        Start at (optional — opens)
                      </label>
                      <input
                        type="datetime-local"
                        value={startAt}
                        onChange={(e) => setStartAt(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                        End at (optional — window closes)
                      </label>
                      <input
                        type="datetime-local"
                        value={endAt}
                        onChange={(e) => setEndAt(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>
                  </div>
                </form>
              )}

              {/* TAB 2: QUESTIONS (N) */}
              {folderModalTab === 'questions' && (
                <div className="space-y-4">
                  {!editingExam ? (
                    <div className="border border-dashed border-[#E2E8F0] rounded-xl p-8 text-center space-y-2">
                      <FileText className="w-8 h-8 text-slate-300 mx-auto" />
                      <p className="text-sm font-semibold text-[#0F172A]">Save Folder First to Add Questions</p>
                      <p className="text-xs text-slate-500">
                        Click &ldquo;Create Folder &rarr; Add Questions&rdquo; below to create this exam folder and immediately open the Q1 Question Builder.
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openQuestionBuilderForExam(editingExam, 'single')}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg hover:bg-[#00257a]"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            Add Question [Q{examQuestions.length + 1}]
                          </button>
                          <button
                            type="button"
                            onClick={() => openQuestionBuilderForExam(editingExam, 'pdf')}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-blue-300 bg-blue-50 text-[#0032A0] rounded-lg hover:bg-blue-100"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            Upload PDF Paper
                          </button>
                          <button
                            type="button"
                            onClick={() => openQuestionBuilderForExam(editingExam, 'bulk')}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-emerald-300 bg-emerald-50 text-[#059669] rounded-lg hover:bg-emerald-100"
                          >
                            <ImagePlus className="w-3.5 h-3.5" />
                            Bulk Upload Images
                          </button>
                          <button
                            type="button"
                            onClick={() => setQuestionSubView(questionSubView === 'import-bank' ? 'list' : 'import-bank')}
                            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border ${
                              questionSubView === 'import-bank'
                                ? 'bg-blue-50 border-[#0032A0] text-[#0032A0]'
                                : 'border-[#E2E8F0] text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <Database className="w-3.5 h-3.5" />
                            Import from Bank
                          </button>
                          <button
                            type="button"
                            onClick={() => setQuestionSubView(questionSubView === 'ocr' ? 'list' : 'ocr')}
                            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border ${
                              questionSubView === 'ocr'
                                ? 'bg-blue-50 border-[#0032A0] text-[#0032A0]'
                                : 'border-[#E2E8F0] text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <ScanText className="w-3.5 h-3.5" />
                            PDF / Image OCR
                          </button>
                        </div>

                        <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-[#E2E8F0] rounded-lg cursor-pointer hover:bg-slate-50">
                          <Upload className="w-3.5 h-3.5 text-[#0032A0]" />
                          {uploadingPdf ? 'Uploading PDF...' : editingExam.pdfUrl ? 'Replace PDF' : 'Upload Exam PDF'}
                          <input type="file" accept="application/pdf" onChange={handleUploadExamPdf} className="hidden" />
                        </label>
                      </div>

                      {questionSubView === 'import-bank' && (
                        <div className="space-y-3 border border-[#E2E8F0] rounded-xl p-4">
                          <div className="max-h-60 overflow-y-auto divide-y divide-[#E2E8F0]">
                            {bankQuestions.map((q) => (
                              <label key={q.id} className="flex items-start gap-3 p-2.5 text-xs cursor-pointer hover:bg-slate-50">
                                <input
                                  type="checkbox"
                                  checked={selectedBankIds.includes(q.id)}
                                  onChange={() =>
                                    setSelectedBankIds((prev) =>
                                      prev.includes(q.id) ? prev.filter((id) => id !== q.id) : [...prev, q.id]
                                    )
                                  }
                                />
                                <div>
                                  <p className="font-semibold text-[#0F172A]">{q.title}</p>
                                  <MathText text={q.questionText} className="text-slate-600" />
                                </div>
                              </label>
                            ))}
                          </div>
                          <button
                            type="button"
                            disabled={selectedBankIds.length === 0}
                            onClick={async () => {
                              try {
                                const chosen = bankQuestions.filter((q) => selectedBankIds.includes(q.id));
                                await importBankQuestionsIntoExam(editingExam, chosen);
                                const addedMarks = chosen.reduce((s, q) => s + Number(q.positiveMarks || 4), 0);
                                const nextCount = examQuestions.length + chosen.length;
                                const nextMarks = (editingExam.totalMarks || 0) + addedMarks;
                                const updated = { ...editingExam, questionCount: nextCount, totalMarks: nextMarks };
                                setEditingExam(updated);
                                if (updated.status === 'LIVE') {
                                  void syncExamSnapshotQuietly(updated);
                                }
                                pushToast(`Imported ${chosen.length} questions from Bank.`);
                                setSelectedBankIds([]);
                                setQuestionSubView('list');
                              } catch (err) {
                                pushToast(formatActionError(err, 'Failed to import questions from Bank.'), 'error');
                              }
                            }}
                            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg disabled:opacity-50"
                          >
                            <Database className="w-3.5 h-3.5" />
                            Import {selectedBankIds.length} Selected
                          </button>
                        </div>
                      )}

                      {questionSubView === 'ocr' && (
                        <div className="space-y-3 border border-[#E2E8F0] rounded-xl p-4">
                          <div className="flex flex-wrap items-center gap-3">
                            <input
                              type="file"
                              accept="image/*,application/pdf"
                              onChange={(e) => {
                                setOcrFile(e.target.files?.[0] || null);
                                setOcrError('');
                              }}
                              className="text-xs"
                            />
                            <button
                              type="button"
                              disabled={!ocrFile || ocrLoading}
                              onClick={handleRunExamOCR}
                              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg disabled:opacity-50"
                            >
                              <ScanText className="w-4 h-4" />
                              {ocrLoading ? 'Extracting...' : 'Extract PCMB Questions'}
                            </button>
                          </div>
                          {ocrError && (
                            <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
                              {ocrError}
                            </div>
                          )}
                          {ocrDrafts.length > 0 && (
                            <div className="space-y-2 pt-2">
                              <p className="text-xs font-semibold text-emerald-700">
                                Extracted {ocrDrafts.length} questions. Review and click Save to Paper:
                              </p>
                              {ocrDrafts.map((d, i) => (
                                <div key={i} className="p-2.5 bg-slate-50 border border-[#E2E8F0] rounded text-xs">
                                  <MathText text={d.questionText || ''} />
                                </div>
                              ))}
                              <button
                                type="button"
                                onClick={handleCommitExamOCR}
                                className="px-4 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-lg"
                              >
                                Save All to Exam Paper
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {questionSubView === 'list' && (() => {
                        const savedSubjectList = summarizeSubjects(
                          examQuestions,
                          editingExam.subject || 'Combined PCMB'
                        );
                        const filteredSaved = examQuestions
                          .map((q, idx) => ({ q, idx, subj: (q.subject || editingExam.subject || 'Combined PCMB').trim() }))
                          .filter(({ subj }) => savedSubjectFilter === 'ALL' || subj === savedSubjectFilter);
                        return (
                          <div className="space-y-3">
                            {examQuestions.length > 0 && savedSubjectList.length >= 2 && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                                <button
                                  type="button"
                                  onClick={() => setSavedSubjectFilter('ALL')}
                                  className={`px-2.5 py-1 rounded-md border transition-colors ${
                                    savedSubjectFilter === 'ALL'
                                      ? 'bg-[#0F172A] text-white border-[#0F172A]'
                                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                                  }`}
                                >
                                  All ({examQuestions.length})
                                </button>
                                {savedSubjectList.map(({ subject: sName, count }) => {
                                  const st = getSubjectBadgeStyle(sName);
                                  const active = savedSubjectFilter === sName;
                                  return (
                                    <button
                                      key={sName}
                                      type="button"
                                      onClick={() => setSavedSubjectFilter(sName)}
                                      className={`px-2.5 py-1 rounded-md border transition-colors ${
                                        active ? st.chipActive : st.chipIdle
                                      }`}
                                    >
                                      {sName} ({count})
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                            {examQuestions.length === 0 ? (
                              <div className="border border-dashed border-[#E2E8F0] rounded-xl p-8 text-center text-xs text-slate-500">
                                No questions added yet. Click &ldquo;Add Question [Q1]&rdquo; above to type or paste a screenshot!
                              </div>
                            ) : (
                              <div className="bg-white border border-[#E2E8F0] rounded-xl divide-y divide-slate-200 overflow-hidden">
                                {filteredSaved.map(({ q, idx, subj }, renderIdx) => {
                                  const prevSubj = renderIdx > 0 ? filteredSaved[renderIdx - 1].subj : null;
                                  const showSubjBanner = savedSubjectList.length >= 2 && subj !== prevSubj;
                                  const st = getSubjectBadgeStyle(subj);
                                  const sectionTotal = savedSubjectList.find((x) => x.subject === subj)?.count;
                                  return (
                                    <React.Fragment key={q.id}>
                                      {showSubjBanner && (
                                        <div className={`px-4 py-2 border-y flex items-center justify-between text-xs font-bold uppercase tracking-wider ${st.headerBg} ${st.headerText}`}>
                                          <span className="inline-flex items-center gap-2">
                                            <span className={`w-2.5 h-2.5 rounded-full ${st.dot}`} />
                                            {subj}
                                          </span>
                                          {sectionTotal ? (
                                            <span className="font-mono text-[10px] font-semibold normal-case tracking-normal opacity-80">
                                              {sectionTotal} question{sectionTotal === 1 ? '' : 's'}
                                            </span>
                                          ) : null}
                                        </div>
                                      )}
                                      <div className="px-4 sm:px-5 py-3.5 bg-white space-y-2">
                                        {q.passageImageUrl && (
                                          <div className="bg-teal-50/40 border border-teal-200 rounded-lg p-2.5">
                                            <p className="text-[10px] font-mono font-bold uppercase tracking-wider text-teal-800 mb-1">
                                              {q.passageLabel || 'Passage'}
                                            </p>
                                            <img
                                              src={q.passageImageUrl}
                                              alt={q.passageLabel || 'Passage'}
                                              className="max-w-full w-auto h-auto object-contain bg-white block"
                                            />
                                          </div>
                                        )}
                                        {q.questionText && (
                                          <div className="text-sm text-slate-800">
                                            <MathText text={q.questionText} />
                                          </div>
                                        )}
                                        {q.questionImageUrl && (
                                          <div className="bg-white py-1 text-left">
                                            <img
                                              src={q.questionImageUrl}
                                              alt={`Question ${idx + 1}`}
                                              className="max-w-full w-auto h-auto object-contain block"
                                            />
                                          </div>
                                        )}
                                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs font-mono">
                                          <div className="flex flex-wrap items-center gap-2">
                                            <span className="font-bold text-[#0032A0]">Q{idx + 1}</span>
                                            <span className={`px-1.5 py-0.5 text-[10px] font-bold uppercase rounded border ${st.badge}`}>
                                              {subj}
                                            </span>
                                            <span className="text-slate-500 text-[11px]">
                                              {q.questionType} · +{q.positiveMarks}/-{q.negativeMarks}
                                            </span>
                                            <span className="text-emerald-700 font-semibold">
                                              Key: {q.correctAnswer}
                                            </span>
                                          </div>
                                          <div className="flex items-center gap-1">
                                            <button
                                              type="button"
                                              onClick={() => openQuestionEditorForExam(editingExam, q, idx)}
                                              className="text-slate-600 hover:text-[#0032A0] hover:bg-blue-50 p-1 rounded"
                                              title={`Edit Q${idx + 1}`}
                                            >
                                              <Edit2 className="w-4 h-4" />
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => handleDeleteExamQuestion(q)}
                                              className="text-red-600 hover:bg-red-50 p-1 rounded"
                                              title={`Delete Q${idx + 1}`}
                                            >
                                              <Trash2 className="w-4 h-4" />
                                            </button>
                                          </div>
                                        </div>
                                      </div>
                                    </React.Fragment>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </>
                  )}
                </div>
              )}

              {/* TAB 3: STUDENTS (Class) */}
              {folderModalTab === 'students' && (
                <div className="space-y-4">
                  <div className="p-3.5 bg-slate-50 border border-[#E2E8F0] rounded-lg flex items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold text-[#0F172A]">Open to all {classLabelForModal} students</p>
                      <p className="text-[11px] text-slate-500">
                        {matchingClassStudents.length} registered students currently match {classLabelForModal}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={isPublic}
                      onChange={(e) => setIsPublic(e.target.checked)}
                      className="h-4 w-4 accent-[#0032A0]"
                    />
                  </div>

                  <div>
                    <p className="text-xs font-semibold text-[#0F172A] mb-2">Assign Specific Batches</p>
                    <div className="space-y-1.5 max-h-56 overflow-y-auto">
                      {batches.length === 0 ? (
                        <p className="text-xs text-slate-500">No batches created yet.</p>
                      ) : (
                        batches.map((b) => (
                          <label key={b.id} className="flex items-center justify-between gap-2 p-2.5 border border-[#E2E8F0] rounded-lg text-xs cursor-pointer hover:bg-slate-50">
                            <div className="flex items-center gap-2.5">
                              <input
                                type="checkbox"
                                checked={folderAssignedBatches.includes(b.id)}
                                onChange={() =>
                                  setFolderAssignedBatches((prev) =>
                                    prev.includes(b.id) ? prev.filter((id) => id !== b.id) : [...prev, b.id]
                                  )
                                }
                              />
                              <span className="font-semibold text-[#0F172A]">{b.name}</span>
                            </div>
                            <span className="font-mono text-slate-500">{b.classLevel}</span>
                          </label>
                        ))
                      )}
                    </div>
                  </div>

                  {editingExam && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={handleSaveBatchAssignmentsInModal}
                        className="px-4 py-2 text-xs font-semibold bg-[#0032A0] text-white rounded-lg"
                      >
                        Save Student Access
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="flex items-center justify-end gap-2.5 px-6 py-3.5 border-t border-[#E2E8F0] bg-slate-50/70 shrink-0">
              <button
                type="button"
                onClick={() => setFolderModalOpen(false)}
                className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] bg-white text-slate-700 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              {folderModalTab === 'info' && (
                <button
                  type="submit"
                  form="exam-folder-form"
                  disabled={folderSaving}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-60"
                >
                  <FolderPlus className="w-4 h-4" />
                  {folderSaving
                    ? 'Saving...'
                    : editingExam
                    ? 'Save Changes'
                    : createMode === 'blank'
                    ? 'Create Folder \u2192 Add Questions'
                    : 'Create Exam'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL 2: Create Question [Q1] (Matches Screenshot 2)
         ===================================================================== */}
      {questionModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div
            className={`bg-white border border-[#E2E8F0] rounded-xl w-full ${
              !qEditingId && (qModalMode === 'pdf' || (qModalMode === 'bulk' && bulkImages.length > 0 && bulkViewMode !== 'compact'))
                ? 'max-w-5xl'
                : 'max-w-2xl'
            } max-h-[92vh] flex flex-col overflow-hidden shadow-xl transition-[max-width] duration-150`}
          >
            {/* Header */}
            <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-[#E2E8F0] shrink-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="font-display font-bold text-base text-[#0F172A]">
                  {qEditingId ? 'Edit Question' : 'Create Question'}
                </h2>
                <span className="px-2 py-0.5 text-xs font-mono font-bold bg-[#0032A0] text-white rounded">
                  Q{qEditingId ? qEditingOrderIndex + 1 : qTargetExamQuestionsCount + 1}
                </span>
                {qSavedBadge && !qIsDirty && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded">
                    <Check className="w-3 h-3" />
                    {qSavedBadge}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={closeQuestionModal}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg"
                aria-label="Close question builder"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-4">
              {/* Top 3-column Assignment Row */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-6">
                  <label className="block text-xs font-semibold text-[#0032A0] mb-1">
                    Assign to Exam Folder / Paper <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={qTargetExamId}
                    onChange={(e) => handleSelectTargetExamInQuestionModal(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white focus:outline-none focus:border-[#2563EB]"
                  >
                    {targetExamOptions.length === 0 && <option value="">No exam folder selected</option>}
                    {targetExamOptions.map((ex) => (
                      <option key={ex.id} value={ex.id}>
                        [{ex.code}] {ex.title} — {ex.classLevel} ({ex.folderName || 'General'})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-xs font-semibold text-[#0032A0] mb-1">
                    Target Class <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={qCustomClassMode ? '__CUSTOM__' : qClassLevel}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '__CUSTOM__') {
                        setQCustomClassMode(true);
                        setQCustomClassInput('');
                      } else {
                        setQCustomClassMode(false);
                        setQClassLevel(val);
                      }
                      setQIsDirty(true);
                    }}
                    className="w-full px-2.5 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white focus:outline-none focus:border-[#2563EB]"
                  >
                    {Array.from(
                      new Set([
                        ...classOptions,
                        ...(qClassLevel ? [qClassLevel] : []),
                      ])
                    ).map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                    <option value="__CUSTOM__">+ Custom Class...</option>
                  </select>
                  {qCustomClassMode && (
                    <input
                      type="text"
                      maxLength={60}
                      value={qCustomClassInput}
                      onChange={(e) => {
                        setQCustomClassInput(e.target.value);
                        setQClassLevel(e.target.value);
                        setQIsDirty(true);
                      }}
                      placeholder="Custom class name..."
                      className="mt-1.5 w-full px-2.5 py-1.5 text-xs border border-[#0032A0] rounded-lg focus:outline-none"
                    />
                  )}
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-xs font-semibold text-[#0032A0] mb-1">
                    Subject
                  </label>
                  <select
                    value={qSubject}
                    onChange={(e) => {
                      setQSubject(e.target.value);
                      setQIsDirty(true);
                    }}
                    className="w-full px-2.5 py-2 text-xs border border-[#E2E8F0] rounded-lg bg-white focus:outline-none focus:border-[#2563EB]"
                  >
                    {Array.from(
                      new Set([
                        ...QUESTION_SUBJECT_OPTIONS,
                        ...(qSubject ? [qSubject] : []),
                      ])
                    ).map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Mode Switcher: Single Question (Q#) vs Bulk Upload Images vs Upload PDF Paper */}
              {!qEditingId && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setQModalMode('single');
                      setQError('');
                    }}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                      qModalMode === 'single'
                        ? 'bg-[#0032A0] text-white border-[#0032A0]'
                        : 'bg-white text-slate-700 border-[#E2E8F0] hover:bg-slate-50'
                    }`}
                  >
                    Single Question (Q{qTargetExamQuestionsCount + 1})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQModalMode('bulk');
                      setQError('');
                    }}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                      qModalMode === 'bulk'
                        ? 'bg-[#059669] text-white border-[#059669]'
                        : 'bg-white text-[#059669] border-emerald-300 hover:bg-emerald-50'
                    }`}
                  >
                    <ImagePlus className="w-3.5 h-3.5" />
                    Bulk Upload Images (Fast{bulkImages.length > 0 ? ` · ${bulkImages.length}` : ''})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQModalMode('pdf');
                      setQError('');
                    }}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                      qModalMode === 'pdf'
                        ? 'bg-[#0032A0] text-white border-[#0032A0]'
                        : 'bg-white text-[#0032A0] border-blue-300 hover:bg-blue-50'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Upload PDF Paper{pdfImportDrafts.length > 0 ? ` · ${pdfImportDrafts.length}` : ''}
                  </button>
                </div>
              )}

              {qModalMode === 'pdf' && !qEditingId ? (
                <div className="space-y-3">
                  <PdfQuestionImportPanel
                    defaultClass={qClassLevel}
                    defaultExamCategory={resolveTargetExam()?.target || resolveTargetExam()?.examType || 'JEE Main'}
                    mcqOnly={bulkMcqOnly}
                    onChangeMcqOnly={(checked) => {
                      setBulkMcqOnly(checked);
                      if (checked && bulkDefaultMode === 'NUMERICAL') {
                        setBulkDefaultMode('SINGLE_MCQ');
                      }
                    }}
                    posMarks={qPosMarks}
                    negMarks={qNegMarks}
                    onChangePosMarks={setQPosMarks}
                    onChangeNegMarks={setQNegMarks}
                    pdfFile={pdfImportFile}
                    onChangePdfFile={setPdfImportFile}
                    attachPdfToExam={pdfAttachOriginal}
                    onChangeAttachPdfToExam={setPdfAttachOriginal}
                    drafts={pdfImportDrafts}
                    onChangeDrafts={setPdfImportDrafts}
                    disabled={qSaving}
                    onStatusChange={setPdfImportStatus}
                    onErrorChange={setQError}
                    onSendImagesToBulk={(files, summaryMessage, autoAnswerKeys, meta) => {
                      setQModalMode('bulk');
                      setBulkViewMode('paper');
                      setBulkTypeFilter('ALL');
                      setBulkSubjectFilter('ALL');
                      setBulkSingleIdx(0);
                      handleAddBulkImageFiles(files, autoAnswerKeys, meta);
                      if (summaryMessage) {
                        setBulkStatusText(summaryMessage);
                        pushToast(summaryMessage);
                      }
                    }}
                  />
                  {pdfImportStatus && qSaving && (
                    <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-lg text-xs font-mono text-[#0032A0]">
                      {pdfImportStatus}
                    </div>
                  )}
                  {qError && needsCloudAuth && (
                    <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 space-y-2">
                      <p className="font-medium leading-relaxed">{qError}</p>
                      <button
                        type="button"
                        disabled={linkingCloud}
                        onClick={handleInlineLinkCloud}
                        className="px-3 py-1.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-md disabled:opacity-60"
                      >
                        {linkingCloud ? 'Linking Cloud Account...' : 'Link Cloud Account Now'}
                      </button>
                    </div>
                  )}
                </div>
              ) : qModalMode === 'bulk' && !qEditingId ? (
                <div className="space-y-4">
                  {/* Default Type + Custom Marking + MCQ-Only Guard */}
                  <div className="bg-slate-50 border border-[#E2E8F0] rounded-xl px-3.5 py-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-[11px] font-bold text-[#0F172A]">
                          Default Answer Type {bulkImages.length > 0 ? '(or click to switch all)' : ''}
                        </p>
                        <p className="text-[10px] text-slate-500">
                          Single MCQ, Multiple Choice (e.g. A,C), or Numerical (e.g. 42, -3.5) — mix freely per question!
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {(
                          [
                            { mode: 'SINGLE_MCQ', label: 'Single' },
                            { mode: 'MULTI_MCQ', label: 'Multiple' },
                            { mode: 'NUMERICAL', label: 'Numerical' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.mode}
                            type="button"
                            onClick={() => handleSetAllBulkMode(opt.mode)}
                            className={`px-2.5 py-1 text-[11px] font-semibold rounded-md border transition-colors ${
                              bulkDefaultMode === opt.mode
                                ? 'bg-[#0032A0] text-white border-[#0032A0]'
                                : 'bg-white text-slate-600 border-[#E2E8F0] hover:bg-slate-100'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#0F172A] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={bulkMcqOnly}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setBulkMcqOnly(checked);
                            if (checked && bulkDefaultMode === 'NUMERICAL') {
                              setBulkDefaultMode('SINGLE_MCQ');
                            }
                          }}
                          className="h-3.5 w-3.5 accent-[#0032A0]"
                        />
                        <span>MCQ Only (Block Numerical Auto-Assign)</span>
                      </label>

                      <div className="flex items-center gap-2 text-xs">
                        <label className="flex items-center gap-1.5 font-semibold text-slate-700">
                          <span>Marks (+)</span>
                          <input
                            type="number"
                            min={0}
                            step="0.25"
                            value={qPosMarks}
                            onChange={(e) => setQPosMarks(Number(e.target.value))}
                            className="w-16 px-2 py-1 text-xs font-mono bg-white border border-[#E2E8F0] rounded-md focus:outline-none focus:border-[#0032A0]"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 font-semibold text-slate-700">
                          <span>Negative (-)</span>
                          <input
                            type="number"
                            min={0}
                            step="0.25"
                            value={qNegMarks}
                            onChange={(e) => setQNegMarks(Number(e.target.value))}
                            className="w-16 px-2 py-1 text-xs font-mono bg-white border border-[#E2E8F0] rounded-md focus:outline-none focus:border-[#0032A0]"
                          />
                        </label>
                      </div>
                    </div>
                  </div>

                  {/* Green Dashed Multi-Image Dropzone */}
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setBulkDragOver(true);
                    }}
                    onDragLeave={() => setBulkDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setBulkDragOver(false);
                      if (e.dataTransfer.files?.length) {
                        handleAddBulkImageFiles(e.dataTransfer.files);
                      }
                    }}
                    onClick={() => bulkUploadInputRef.current?.click()}
                    className={`border-2 border-dashed rounded-xl px-4 py-6 text-center cursor-pointer transition-colors ${
                      bulkDragOver
                        ? 'border-emerald-600 bg-emerald-50'
                        : 'border-emerald-400 hover:border-emerald-500 bg-emerald-50/15 hover:bg-emerald-50/35'
                    }`}
                  >
                    <input
                      ref={bulkUploadInputRef}
                      type="file"
                      multiple
                      accept="image/png,image/jpeg,image/webp,image/*"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          handleAddBulkImageFiles(e.target.files);
                        }
                        e.currentTarget.value = '';
                      }}
                    />
                    <Upload className="w-6 h-6 text-[#059669] mx-auto mb-2" />
                    <p className="text-xs font-bold text-[#0F172A]">
                      Drop or Click to Select 10–100 Question Images at Once
                    </p>
                    <p className="text-[11px] font-medium text-[#059669] mt-1">
                      Auto-sorted in numeric order (1.png, 2.png, ... 50.png) · Single / Multiple / Numerical Answer Keys
                    </p>
                  </div>

                  {/* Smart Answer Key Paste + AI Detection + Scrollable Prepared List */}
                  {bulkImages.length > 0 && (() => {
                    const summary = summarizeBulkDrafts(bulkImages);
                    const subjectSummary = summarizeSubjects(bulkImages);
                    const hasDetectedSubjects = subjectSummary.length > 0;
                    const filteredBulkEntries = bulkImages
                      .map((item, idx) => ({ item, idx }))
                      .filter(
                        ({ item }) =>
                          (bulkTypeFilter === 'ALL' || item.questionType === bulkTypeFilter) &&
                          (bulkSubjectFilter === 'ALL' || (item.subject || qSubject) === bulkSubjectFilter)
                      );
                    const TYPE_BADGE: Record<BulkQuestionMode, { label: string; cls: string }> = {
                      SINGLE_MCQ: { label: 'Single', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
                      MULTI_MCQ: { label: 'Multi', cls: 'bg-blue-50 text-[#0032A0] border-blue-200' },
                      NUMERICAL: { label: 'Int/Num', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
                      MATRIX: { label: 'Matrix', cls: 'bg-purple-50 text-purple-800 border-purple-200' },
                      PASSAGE: { label: 'Passage', cls: 'bg-teal-50 text-teal-800 border-teal-200' },
                    };
                    const TYPE_MODES: ReadonlyArray<{ mode: BulkQuestionMode; short: string }> = [
                      { mode: 'SINGLE_MCQ', short: 'Single' },
                      { mode: 'MULTI_MCQ', short: 'Multi' },
                      { mode: 'NUMERICAL', short: 'Int/Num' },
                      { mode: 'MATRIX', short: 'Matrix' },
                      { mode: 'PASSAGE', short: 'Passage' },
                    ];
                    return (
                      <div className="space-y-3">
                        {/* AI Smart Tools + Interactive Type Filter Counts */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                            <button
                              type="button"
                              onClick={() => setBulkTypeFilter('ALL')}
                              className={`px-2 py-0.5 rounded border font-semibold transition-colors ${
                                bulkTypeFilter === 'ALL'
                                  ? 'bg-[#0F172A] text-white border-[#0F172A]'
                                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                              }`}
                            >
                              All: {bulkImages.length}
                            </button>
                            <button
                              type="button"
                              onClick={() => setBulkTypeFilter('SINGLE_MCQ')}
                              className={`px-2 py-0.5 rounded border font-semibold transition-colors ${
                                bulkTypeFilter === 'SINGLE_MCQ'
                                  ? 'bg-emerald-700 text-white border-emerald-700'
                                  : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                              }`}
                            >
                              Single: {summary.singleCount}
                            </button>
                            <button
                              type="button"
                              onClick={() => setBulkTypeFilter('MULTI_MCQ')}
                              className={`px-2 py-0.5 rounded border font-semibold transition-colors ${
                                bulkTypeFilter === 'MULTI_MCQ'
                                  ? 'bg-[#0032A0] text-white border-[#0032A0]'
                                  : 'bg-blue-50 text-[#0032A0] border-blue-200 hover:bg-blue-100'
                              }`}
                            >
                              Multi: {summary.multiCount}
                            </button>
                            <button
                              type="button"
                              onClick={() => setBulkTypeFilter('NUMERICAL')}
                              className={`px-2 py-0.5 rounded border font-semibold transition-colors ${
                                bulkTypeFilter === 'NUMERICAL'
                                  ? 'bg-amber-700 text-white border-amber-700'
                                  : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                              }`}
                            >
                              Int/Num: {summary.numericalCount}
                            </button>
                            <button
                              type="button"
                              onClick={() => setBulkTypeFilter('MATRIX')}
                              className={`px-2 py-0.5 rounded border font-semibold transition-colors ${
                                bulkTypeFilter === 'MATRIX'
                                  ? 'bg-purple-700 text-white border-purple-700'
                                  : 'bg-purple-50 text-purple-800 border-purple-200 hover:bg-purple-100'
                              }`}
                            >
                              Matrix: {summary.matrixCount}
                            </button>
                            <button
                              type="button"
                              onClick={() => setBulkTypeFilter('PASSAGE')}
                              className={`px-2 py-0.5 rounded border font-semibold transition-colors ${
                                bulkTypeFilter === 'PASSAGE'
                                  ? 'bg-teal-700 text-white border-teal-700'
                                  : 'bg-teal-50 text-teal-800 border-teal-200 hover:bg-teal-100'
                              }`}
                            >
                              Passage: {summary.passageCount}
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              ref={bulkKeySheetInputRef}
                              type="file"
                              accept="image/png,image/jpeg,image/webp,image/*"
                              className="hidden"
                              onChange={(e) => {
                                const sheet = e.target.files?.[0];
                                e.currentTarget.value = '';
                                if (sheet) void handleScanAnswerKeySheet(sheet);
                              }}
                            />
                            <button
                              type="button"
                              disabled={bulkDetecting || qSaving}
                              onClick={() => bulkKeySheetInputRef.current?.click()}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 rounded-lg disabled:opacity-50"
                            >
                              <ScanText className="w-3.5 h-3.5 text-[#0032A0]" />
                              Scan Answer Key Sheet
                            </button>
                            <button
                              type="button"
                              disabled={bulkDetecting || qSaving}
                              onClick={() => void handleAiDetectBulkImages()}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold bg-blue-50 hover:bg-blue-100 text-[#0032A0] border border-blue-200 rounded-lg disabled:opacity-50"
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              {bulkDetecting ? 'Detecting...' : 'AI Detect Types & Keys'}
                            </button>
                          </div>
                        </div>

                        {/* Subject Section Filter Chips (PCM / PCMB / Mental Ability / Other) */}
                        {hasDetectedSubjects && (
                          <div className="flex flex-wrap items-center gap-1.5 bg-slate-50 border border-[#E2E8F0] rounded-lg px-2.5 py-2 text-[11px] font-semibold">
                            <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 mr-1">
                              Subjects:
                            </span>
                            <button
                              type="button"
                              onClick={() => setBulkSubjectFilter('ALL')}
                              className={`px-2.5 py-0.5 rounded-md border transition-colors ${
                                bulkSubjectFilter === 'ALL'
                                  ? 'bg-[#0F172A] text-white border-[#0F172A]'
                                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                              }`}
                            >
                              All ({bulkImages.length})
                            </button>
                            {subjectSummary.map(({ subject: sName, count }) => {
                              const st = getSubjectBadgeStyle(sName);
                              const active = bulkSubjectFilter === sName;
                              return (
                                <button
                                  key={sName}
                                  type="button"
                                  onClick={() => setBulkSubjectFilter(sName)}
                                  className={`px-2.5 py-0.5 rounded-md border transition-colors ${
                                    active ? st.chipActive : st.chipIdle
                                  }`}
                                >
                                  {sName} ({count})
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {/* Quick Paste Smart Auto-Detector */}
                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                          <div className="relative flex-1 min-w-[200px]">
                            <KeyRound className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              value={bulkKeyPaste}
                              onChange={(e) => setBulkKeyPaste(e.target.value)}
                              placeholder="Smart Paste: 1.A  2.A,C  3.42  4.-3.5  (auto-detects Single / Multi / Numerical)"
                              className="w-full pl-8 pr-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#0032A0]"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={handleApplyBulkAnswerKeys}
                            className="px-4 py-2 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg shrink-0"
                          >
                            Auto-Detect &amp; Apply
                          </button>
                        </div>

                        {/* View Mode Switcher: Proper Paper View / One by One / Compact */}
                        <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-[#E2E8F0] rounded-lg px-3 py-2">
                          <span className="text-[11px] font-semibold text-slate-700">
                            Display Format ({bulkImages.length} Question{bulkImages.length === 1 ? '' : 's'})
                          </span>
                          <div className="flex items-center rounded-md border border-[#E2E8F0] overflow-hidden bg-white">
                            {(
                              [
                                { id: 'paper', label: 'Paper View (1, 2, 3…)' },
                                { id: 'single', label: 'One by One' },
                                { id: 'compact', label: 'Compact List' },
                              ] as const
                            ).map((tab) => (
                              <button
                                key={tab.id}
                                type="button"
                                onClick={() => {
                                  setBulkViewMode(tab.id);
                                  if (bulkSingleIdx >= bulkImages.length) setBulkSingleIdx(0);
                                }}
                                className={`px-3 py-1 text-[11px] font-semibold transition-colors ${
                                  bulkViewMode === tab.id
                                    ? 'bg-[#0032A0] text-white'
                                    : 'text-slate-600 hover:bg-slate-50'
                                }`}
                              >
                                {tab.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {bulkViewMode === 'paper' ? (
                          <div className="max-h-[66vh] overflow-y-auto bg-white border border-[#E2E8F0] rounded-xl divide-y divide-slate-200">
                            {filteredBulkEntries.length === 0 ? (
                              <div className="p-8 text-center text-xs text-slate-500">
                                No questions match this filter. Click <strong>All</strong> to view the full paper.
                              </div>
                            ) : (
                              filteredBulkEntries.map(({ item, idx }, renderIdx) => {
                                const badge = TYPE_BADGE[item.questionType];
                                const itemSubj = (item.subject || qSubject).trim();
                                const prevSubj =
                                  renderIdx > 0
                                    ? (filteredBulkEntries[renderIdx - 1].item.subject || qSubject).trim()
                                    : null;
                                const showSubjBanner = subjectSummary.length >= 2 && itemSubj !== prevSubj;
                                const subjStyle = getSubjectBadgeStyle(itemSubj);
                                const sectionTotal = subjectSummary.find((x) => x.subject === itemSubj)?.count;
                                const isMatrixGrid =
                                  item.questionType === 'MATRIX' &&
                                  (isMatrixGridFormat(item.answerKey) || !['A', 'B', 'C', 'D'].includes(item.answerKey.trim().toUpperCase()));
                                return (
                                  <React.Fragment key={item.id}>
                                    {showSubjBanner && (
                                      <div className={`sticky top-0 z-10 px-4 sm:px-5 py-2 border-y flex items-center justify-between text-xs font-bold uppercase tracking-wider ${subjStyle.headerBg} ${subjStyle.headerText}`}>
                                        <span className="inline-flex items-center gap-2">
                                          <span className={`w-2.5 h-2.5 rounded-full ${subjStyle.dot}`} />
                                          {itemSubj}
                                        </span>
                                        {sectionTotal ? (
                                          <span className="font-mono text-[10px] font-semibold normal-case tracking-normal opacity-80">
                                            {sectionTotal} question{sectionTotal === 1 ? '' : 's'}
                                          </span>
                                        ) : null}
                                      </div>
                                    )}
                                    <div className="px-4 sm:px-5 py-3.5 bg-white hover:bg-slate-50/40 transition-colors">
                                      {item.passagePreviewUrl && (
                                        <div className="mb-2.5 bg-teal-50/40 border border-teal-200 rounded-lg p-2.5">
                                          <p className="text-[10px] font-mono font-bold uppercase tracking-wider text-teal-800 mb-1">
                                            {item.passageLabel || 'Passage'}
                                          </p>
                                          <img
                                            src={item.passagePreviewUrl}
                                            alt={item.passageLabel || 'Passage'}
                                            className="max-w-full w-auto h-auto object-contain bg-white block"
                                          />
                                        </div>
                                      )}
                                      <div
                                        onClick={() => setBulkPreviewIdx(idx)}
                                        title="Click to zoom full PDF crop"
                                        className="cursor-zoom-in text-left bg-white"
                                      >
                                        <img
                                          src={item.previewUrl}
                                          alt={`Question ${idx + 1}`}
                                          className="max-w-full w-auto h-auto object-contain block"
                                        />
                                      </div>

                                      <div className="mt-2.5 flex flex-wrap items-start justify-between gap-2 pt-2 border-t border-slate-100">
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span className="text-[11px] font-mono font-bold text-[#0032A0]">
                                            Q{idx + 1}
                                          </span>
                                          <select
                                            value={itemSubj}
                                            onChange={(e) => {
                                              const nextSubj = e.target.value;
                                              setBulkImages((prev) =>
                                                prev.map((row) =>
                                                  row.id === item.id ? { ...row, subject: nextSubj } : row
                                                )
                                              );
                                            }}
                                            aria-label={`Subject for Q${idx + 1}`}
                                            className={`px-1.5 py-0.5 text-[10px] font-mono font-bold rounded border cursor-pointer focus:outline-none ${subjStyle.badge}`}
                                          >
                                            {QUESTION_SUBJECT_OPTIONS.map((opt) => (
                                              <option key={opt} value={opt}>
                                                {opt}
                                              </option>
                                            ))}
                                          </select>
                                          <span className={`px-1.5 py-0.5 text-[9px] font-mono font-bold uppercase rounded border ${badge.cls}`}>
                                            {badge.label}
                                          </span>

                                        {item.questionType === 'NUMERICAL' ? (
                                          <input
                                            type="text"
                                            inputMode="decimal"
                                            value={item.answerKey}
                                            onChange={(e) => handleSetBulkItemAnswer(item.id, e.target.value)}
                                            placeholder="e.g. 4 or -3.5"
                                            className="w-28 px-2 py-1 text-xs font-mono border border-amber-300 bg-amber-50/40 rounded focus:outline-none focus:border-[#0032A0]"
                                          />
                                        ) : item.questionType === 'MATRIX' ? (
                                          <div className="flex flex-wrap items-center gap-2.5">
                                            <MatrixMatchGrid
                                              compact
                                              value={isMatrixGrid ? item.answerKey : ''}
                                              onChange={(nextVal) =>
                                                setBulkImages((prev) =>
                                                  prev.map((row) =>
                                                    row.id === item.id ? { ...row, answerKey: nextVal } : row
                                                  )
                                                )
                                              }
                                            />
                                            <div className="flex flex-col gap-1">
                                              <span className="text-[10px] font-mono text-slate-500">Or MCQ option:</span>
                                              <div className="flex items-center gap-1">
                                                {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                                                  const active = item.answerKey.trim().toUpperCase() === letter;
                                                  return (
                                                    <button
                                                      key={letter}
                                                      type="button"
                                                      onClick={() => handleSetBulkItemAnswer(item.id, letter)}
                                                      className={`min-w-[32px] h-6 px-1.5 text-[10px] font-mono font-bold rounded border transition-colors ${
                                                        active
                                                          ? 'bg-purple-700 text-white border-purple-700'
                                                          : 'bg-white text-slate-700 border-slate-300 hover:border-purple-600'
                                                      }`}
                                                    >
                                                      ({letter.toLowerCase()})
                                                    </button>
                                                  );
                                                })}
                                              </div>
                                            </div>
                                          </div>
                                        ) : item.questionType === 'MULTI_MCQ' || item.questionType === 'PASSAGE' ? (
                                          <div className="flex items-center gap-1.5" title="Select all correct option(s)">
                                            {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                                              const picked = item.answerKey.split(',').map((s) => s.trim()).includes(letter);
                                              return (
                                                <button
                                                  key={letter}
                                                  type="button"
                                                  onClick={() => handleToggleBulkMultiOption(item.id, letter)}
                                                  className={`min-w-[38px] h-7 px-2.5 text-xs font-mono font-bold rounded border transition-colors ${
                                                    picked
                                                      ? item.questionType === 'PASSAGE'
                                                        ? 'bg-teal-700 text-white border-teal-700'
                                                        : 'bg-[#0032A0] text-white border-[#0032A0]'
                                                      : 'bg-white text-slate-700 border-slate-300 hover:border-[#0032A0] hover:bg-blue-50'
                                                  }`}
                                                >
                                                  ({letter.toLowerCase()})
                                                </button>
                                              );
                                            })}
                                          </div>
                                        ) : (
                                          <div className="flex items-center gap-1.5">
                                            {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                                              const active = item.answerKey === letter;
                                              return (
                                                <button
                                                  key={letter}
                                                  type="button"
                                                  onClick={() => handleSetBulkItemAnswer(item.id, letter)}
                                                  className={`min-w-[38px] h-7 px-2.5 text-xs font-mono font-bold rounded border transition-colors ${
                                                    active
                                                      ? 'bg-[#059669] text-white border-[#059669]'
                                                      : 'bg-white text-slate-700 border-slate-300 hover:border-[#0032A0] hover:bg-blue-50'
                                                  }`}
                                                >
                                                  ({letter.toLowerCase()})
                                                </button>
                                              );
                                            })}
                                          </div>
                                        )}

                                        {item.answerKey ? (
                                          <span className="text-[10px] font-mono font-bold text-emerald-700">
                                            Key: {item.answerKey}
                                          </span>
                                        ) : (
                                          <span className="text-[10px] font-semibold text-amber-700">
                                            Pick answer
                                          </span>
                                        )}
                                      </div>

                                      <div className="flex items-center gap-2">
                                        <span className="text-[10px] font-mono text-slate-400 hidden sm:inline">
                                          {item.fileName}
                                        </span>
                                        <div className="flex items-center rounded border border-[#E2E8F0] overflow-hidden shrink-0">
                                          {TYPE_MODES.map((m) => (
                                            <button
                                              key={m.mode}
                                              type="button"
                                              onClick={() => handleSetBulkItemMode(item.id, m.mode)}
                                              className={`px-1.5 py-0.5 text-[10px] font-semibold transition-colors ${
                                                item.questionType === m.mode
                                                  ? 'bg-[#0F172A] text-white'
                                                  : 'bg-white text-slate-500 hover:bg-slate-50'
                                              }`}
                                            >
                                              {m.short}
                                            </button>
                                          ))}
                                        </div>
                                        <button
                                          type="button"
                                          onClick={() => handleRemoveBulkImage(item.id)}
                                          className="p-1 text-red-500 hover:bg-red-50 rounded shrink-0"
                                          aria-label={`Remove ${item.fileName}`}
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                    </div>
                                    </div>
                                  </React.Fragment>
                                );
                              })
                            )}
                          </div>
                        ) : bulkViewMode === 'single' ? (
                          (() => {
                            const safeIdx = Math.min(bulkSingleIdx, Math.max(0, bulkImages.length - 1));
                            const cur = bulkImages[safeIdx];
                            if (!cur) return null;
                            return (
                              <div className="space-y-3">
                                <div className="bg-slate-50 border border-[#E2E8F0] rounded-xl p-2.5">
                                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto pr-1">
                                    {bulkImages.map((row, idx) => (
                                      <button
                                        key={row.id}
                                        type="button"
                                        onClick={() => setBulkSingleIdx(idx)}
                                        className={`min-w-[40px] px-2 py-1 text-[11px] font-mono font-bold rounded-md border transition-colors ${
                                          idx === safeIdx
                                            ? 'bg-[#0032A0] text-white border-[#0032A0] shadow-sm'
                                            : row.answerKey
                                            ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                                            : 'bg-white text-amber-800 border-amber-300 hover:bg-amber-50'
                                        }`}
                                      >
                                        Q{idx + 1}
                                      </button>
                                    ))}
                                  </div>
                                </div>

                                <div className="bg-white border-2 border-[#0032A0]/20 rounded-xl shadow-sm overflow-hidden">
                                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-50 border-b border-[#E2E8F0]">
                                    <div className="flex items-center gap-2">
                                      <span className="px-2.5 py-0.5 rounded bg-[#0032A0] text-white text-xs font-mono font-bold">
                                        Q{safeIdx + 1}
                                      </span>
                                      <select
                                        value={(cur.subject || qSubject).trim()}
                                        onChange={(e) => {
                                          const nextSubj = e.target.value;
                                          setBulkImages((prev) =>
                                            prev.map((row) =>
                                              row.id === cur.id ? { ...row, subject: nextSubj } : row
                                            )
                                          );
                                        }}
                                        aria-label={`Subject for Q${safeIdx + 1}`}
                                        className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded border cursor-pointer focus:outline-none ${
                                          getSubjectBadgeStyle(cur.subject || qSubject).badge
                                        }`}
                                      >
                                        {QUESTION_SUBJECT_OPTIONS.map((opt) => (
                                          <option key={opt} value={opt}>
                                            {opt}
                                          </option>
                                        ))}
                                      </select>
                                      <span className="text-xs font-mono text-slate-500">
                                        of {bulkImages.length} · {cur.fileName}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                      <div className="flex items-center rounded-md border border-[#E2E8F0] overflow-hidden shrink-0">
                                        {TYPE_MODES.map((m) => (
                                          <button
                                            key={m.mode}
                                            type="button"
                                            onClick={() => handleSetBulkItemMode(cur.id, m.mode)}
                                            className={`px-2 py-1 text-[10px] font-semibold ${
                                              cur.questionType === m.mode
                                                ? 'bg-[#0F172A] text-white'
                                                : 'bg-white text-slate-500 hover:bg-slate-50'
                                            }`}
                                          >
                                            {m.short}
                                          </button>
                                        ))}
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => handleRemoveBulkImage(cur.id)}
                                        className="p-1.5 text-red-500 hover:bg-red-50 rounded"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  </div>

                                  {cur.passagePreviewUrl && (
                                    <div className="mx-5 mt-4 bg-teal-50/40 border border-teal-200 rounded-lg p-3">
                                      <p className="text-[10px] font-mono font-bold uppercase tracking-wider text-teal-800 mb-1">
                                        {cur.passageLabel || 'Passage'}
                                      </p>
                                      <img
                                        src={cur.passagePreviewUrl}
                                        alt={cur.passageLabel || 'Passage'}
                                        className="max-w-full w-auto h-auto object-contain bg-white block"
                                      />
                                    </div>
                                  )}

                                  <div
                                    onClick={() => setBulkPreviewIdx(safeIdx)}
                                    className="px-5 py-5 bg-white flex justify-start cursor-zoom-in min-h-[160px]"
                                  >
                                    <img
                                      src={cur.previewUrl}
                                      alt={`Question ${safeIdx + 1}`}
                                      className="max-w-full w-auto h-auto object-contain"
                                    />
                                  </div>

                                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-slate-50 border-t border-[#E2E8F0]">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="text-xs font-semibold text-slate-600">Answer:</span>
                                      {cur.questionType === 'NUMERICAL' ? (
                                        <input
                                          type="text"
                                          inputMode="decimal"
                                          value={cur.answerKey}
                                          onChange={(e) => handleSetBulkItemAnswer(cur.id, e.target.value)}
                                          placeholder="e.g. 42"
                                          className="w-28 px-2.5 py-1.5 text-xs font-mono border border-amber-300 bg-amber-50/40 rounded-md"
                                        />
                                      ) : cur.questionType === 'MATRIX' ? (
                                        <div className="flex flex-wrap items-center gap-3">
                                          <MatrixMatchGrid
                                            compact
                                            value={isMatrixGridFormat(cur.answerKey) ? cur.answerKey : ''}
                                            onChange={(nextVal) =>
                                              setBulkImages((prev) =>
                                                prev.map((row) =>
                                                  row.id === cur.id ? { ...row, answerKey: nextVal } : row
                                                )
                                              )
                                            }
                                          />
                                          <div className="flex items-center gap-1">
                                            {(['A', 'B', 'C', 'D'] as const).map((letter) => (
                                              <button
                                                key={letter}
                                                type="button"
                                                onClick={() => handleSetBulkItemAnswer(cur.id, letter)}
                                                className={`min-w-[34px] h-7 px-2 text-xs font-mono font-bold rounded border ${
                                                  cur.answerKey.trim().toUpperCase() === letter
                                                    ? 'bg-purple-700 text-white border-purple-700'
                                                    : 'bg-white text-slate-700 border-slate-300'
                                                }`}
                                              >
                                                ({letter.toLowerCase()})
                                              </button>
                                            ))}
                                          </div>
                                        </div>
                                      ) : cur.questionType === 'MULTI_MCQ' || cur.questionType === 'PASSAGE' ? (
                                        (['A', 'B', 'C', 'D'] as const).map((letter) => {
                                          const picked = cur.answerKey.split(',').map((s) => s.trim()).includes(letter);
                                          return (
                                            <button
                                              key={letter}
                                              type="button"
                                              onClick={() => handleToggleBulkMultiOption(cur.id, letter)}
                                              className={`min-w-[42px] h-8 px-2.5 text-xs font-mono font-bold rounded-md border ${
                                                picked
                                                  ? cur.questionType === 'PASSAGE'
                                                    ? 'bg-teal-700 text-white border-teal-700'
                                                    : 'bg-[#0032A0] text-white border-[#0032A0]'
                                                  : 'bg-white text-slate-700 border-slate-300 hover:border-[#0032A0]'
                                              }`}
                                            >
                                              ({letter.toLowerCase()})
                                            </button>
                                          );
                                        })
                                      ) : (
                                        (['A', 'B', 'C', 'D'] as const).map((letter) => {
                                          const active = cur.answerKey === letter;
                                          return (
                                            <button
                                              key={letter}
                                              type="button"
                                              onClick={() => handleSetBulkItemAnswer(cur.id, letter)}
                                              className={`min-w-[42px] h-8 px-2.5 text-xs font-mono font-bold rounded-md border ${
                                                active
                                                  ? 'bg-[#059669] text-white border-[#059669]'
                                                  : 'bg-white text-slate-700 border-slate-300 hover:border-[#0032A0]'
                                              }`}
                                            >
                                              ({letter.toLowerCase()})
                                            </button>
                                          );
                                        })
                                      )}
                                    </div>

                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        disabled={safeIdx <= 0}
                                        onClick={() => setBulkSingleIdx((i) => Math.max(0, i - 1))}
                                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 rounded-lg disabled:opacity-40"
                                      >
                                        <ChevronLeft className="w-3.5 h-3.5" />
                                        {safeIdx > 0 ? `Q${safeIdx}` : 'Prev'}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={safeIdx >= bulkImages.length - 1}
                                        onClick={() => setBulkSingleIdx((i) => Math.min(bulkImages.length - 1, i + 1))}
                                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-40"
                                      >
                                        {safeIdx < bulkImages.length - 1 ? `Next (Q${safeIdx + 2})` : 'Last'}
                                        <ChevronRight className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            );
                          })()
                        ) : (
                          <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
                            {bulkImages.map((item, idx) => (
                              <div
                                key={item.id}
                                className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 p-2.5 bg-white border border-[#E2E8F0] rounded-lg"
                              >
                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                  <span className="text-xs font-mono font-bold text-[#0032A0] w-7 shrink-0">
                                    Q{idx + 1}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setBulkPreviewIdx(idx)}
                                    title={`Inspect Q${idx + 1} (${item.fileName})`}
                                    className="w-12 h-10 bg-slate-50 border border-[#E2E8F0] hover:border-[#0032A0] rounded shrink-0 overflow-hidden transition-colors cursor-zoom-in"
                                  >
                                    <img
                                      src={item.previewUrl}
                                      alt={item.fileName}
                                      className="w-full h-full object-contain"
                                    />
                                  </button>
                                    <div className="min-w-0 flex-1">
                                      <p className="text-xs font-mono text-slate-700 truncate">
                                        {item.fileName}
                                      </p>
                                      <div className="flex flex-wrap items-center gap-1 mt-0.5">
                                        <select
                                          value={(item.subject || qSubject).trim()}
                                          onChange={(e) => {
                                            const nextSubj = e.target.value;
                                            setBulkImages((prev) =>
                                              prev.map((row) =>
                                                row.id === item.id ? { ...row, subject: nextSubj } : row
                                              )
                                            );
                                          }}
                                          aria-label={`Subject for Q${idx + 1}`}
                                          className={`px-1 py-0.5 text-[9px] font-mono font-bold rounded border cursor-pointer focus:outline-none ${
                                            getSubjectBadgeStyle(item.subject || qSubject).badge
                                          }`}
                                        >
                                          {QUESTION_SUBJECT_OPTIONS.map((opt) => (
                                            <option key={opt} value={opt}>
                                              {opt}
                                            </option>
                                          ))}
                                        </select>
                                        {item.detectedBy && item.detectedBy !== 'DEFAULT' && (
                                          <span className="inline-block text-[9px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                                            {item.detectedBy === 'AI' ? 'AI Detected' : 'Key Parsed'}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                </div>

                                <div className="flex items-center rounded-md border border-[#E2E8F0] overflow-hidden shrink-0">
                                  {TYPE_MODES.map((m) => (
                                    <button
                                      key={m.mode}
                                      type="button"
                                      onClick={() => handleSetBulkItemMode(item.id, m.mode)}
                                      className={`px-1.5 py-1 text-[10px] font-semibold transition-colors ${
                                        item.questionType === m.mode
                                          ? 'bg-[#0F172A] text-white'
                                          : 'bg-white text-slate-500 hover:bg-slate-50'
                                      }`}
                                    >
                                      {m.short}
                                    </button>
                                  ))}
                                </div>

                                {item.questionType === 'NUMERICAL' ? (
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={item.answerKey}
                                    onChange={(e) => handleSetBulkItemAnswer(item.id, e.target.value)}
                                    placeholder="e.g. 42 or -3.5"
                                    className="w-28 px-2.5 py-1.5 text-xs font-mono border border-amber-300 bg-amber-50/40 rounded-md focus:outline-none focus:border-[#0032A0] shrink-0"
                                  />
                                ) : item.questionType === 'MATRIX' ? (
                                  <input
                                    type="text"
                                    value={item.answerKey}
                                    onChange={(e) =>
                                      setBulkImages((prev) =>
                                        prev.map((row) =>
                                          row.id === item.id ? { ...row, answerKey: e.target.value } : row
                                        )
                                      )
                                    }
                                    placeholder="A-p,q;B-r or A"
                                    className="w-36 px-2 py-1.5 text-xs font-mono border border-purple-300 bg-purple-50/40 rounded-md focus:outline-none focus:border-purple-700 shrink-0"
                                  />
                                ) : item.questionType === 'MULTI_MCQ' || item.questionType === 'PASSAGE' ? (
                                  <div className="flex items-center gap-1 shrink-0" title="Select all correct options">
                                    {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                                      const picked = item.answerKey
                                        .split(',')
                                        .map((s) => s.trim())
                                        .includes(letter);
                                      return (
                                        <button
                                          key={letter}
                                          type="button"
                                          onClick={() => handleToggleBulkMultiOption(item.id, letter)}
                                          className={`w-7 h-7 text-xs font-mono font-bold rounded border transition-colors ${
                                            picked
                                              ? item.questionType === 'PASSAGE'
                                                ? 'bg-teal-700 text-white border-teal-700'
                                                : 'bg-[#0032A0] text-white border-[#0032A0]'
                                              : 'bg-white text-slate-600 border-[#E2E8F0] hover:bg-slate-50'
                                          }`}
                                        >
                                          {letter}
                                        </button>
                                      );
                                    })}
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-1 shrink-0">
                                    {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                                      const active = item.answerKey === letter;
                                      return (
                                        <button
                                          key={letter}
                                          type="button"
                                          onClick={() => handleSetBulkItemAnswer(item.id, letter)}
                                          className={`w-7 h-7 text-xs font-mono font-bold rounded border transition-colors ${
                                            active
                                              ? 'bg-[#059669] text-white border-[#059669]'
                                              : 'bg-white text-slate-600 border-[#E2E8F0] hover:bg-slate-50'
                                          }`}
                                        >
                                          {letter}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}

                                <button
                                  type="button"
                                  onClick={() => handleRemoveBulkImage(item.id)}
                                  className="p-1.5 text-red-500 hover:bg-red-50 rounded shrink-0"
                                  aria-label={`Remove ${item.fileName}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {bulkStatusText && (
                    <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-lg text-xs font-mono text-[#0032A0]">
                      {bulkStatusText}
                    </div>
                  )}

                  {qError && (
                    <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 space-y-2">
                      <p className="font-medium leading-relaxed">{qError}</p>
                      {needsCloudAuth && (
                        <button
                          type="button"
                          disabled={linkingCloud}
                          onClick={handleInlineLinkCloud}
                          className="px-3 py-1.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-md disabled:opacity-60"
                        >
                          {linkingCloud ? 'Linking Cloud Account...' : 'Link Cloud Account Now'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {/* Question text */}
                  <div>
                    <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                      Question text (optional if problem is in image)
                    </label>
                    <textarea
                      rows={2}
                      value={qText}
                      onChange={(e) => {
                        setQText(e.target.value);
                        setQIsDirty(true);
                        setQSavedBadge('');
                      }}
                      placeholder="Type the question (or upload an image below)"
                      className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>

                  {/* Question Image / Diagram Dropzone + Ctrl+V */}
                  <div>
                    <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                      Question Image / Diagram
                    </label>
                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        setQDragOver(true);
                      }}
                      onDragLeave={() => setQDragOver(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setQDragOver(false);
                        const file = e.dataTransfer.files?.[0];
                        if (file) void handleUploadQuestionImageFile(file);
                      }}
                      className={`border-2 border-dashed rounded-xl p-5 text-center transition-colors ${
                        qDragOver
                          ? 'border-[#0032A0] bg-blue-50/50'
                          : 'border-[#CBD5E1] hover:border-[#2563EB] bg-white'
                      }`}
                    >
                      {qUploadingImage ? (
                        <p className="text-xs font-mono text-[#0032A0]">Uploading image...</p>
                      ) : qImageUrl ? (
                        <div className="space-y-3">
                          <img
                            src={qImageUrl}
                            alt="Question Diagram Preview"
                            className="max-h-44 mx-auto rounded-lg border border-[#E2E8F0] object-contain"
                          />
                          <div className="flex items-center justify-center gap-3 text-xs">
                            <label className="font-semibold text-[#0032A0] underline cursor-pointer">
                              Replace image
                              <input
                                ref={qReplaceInputRef}
                                type="file"
                                accept="image/png,image/jpeg,image/webp"
                                className="hidden"
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  e.currentTarget.value = '';
                                  if (file) void handleUploadQuestionImageFile(file);
                                }}
                              />
                            </label>
                            <button
                              type="button"
                              onClick={() => {
                                setQImageUrl('');
                                setQIsDirty(true);
                                setQSavedBadge('');
                              }}
                              className="font-semibold text-red-600 hover:underline"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          <Upload className="w-5 h-5 text-[#2563EB] mx-auto" />
                          <p className="text-xs text-slate-600">
                            Drag &amp; drop or{' '}
                            <label className="text-[#0032A0] font-semibold underline cursor-pointer">
                              browse question image (PNG, JPG, JPEG, WebP)
                              <input
                                ref={qUploadInputRef}
                                type="file"
                                accept="image/png,image/jpeg,image/webp"
                                className="hidden"
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  e.currentTarget.value = '';
                                  if (file) void handleUploadQuestionImageFile(file);
                                }}
                              />
                            </label>
                          </p>
                          <p className="text-[11px] text-slate-400">
                            Tip: You can also press Ctrl+V anywhere inside this dialog to paste a screenshot.
                          </p>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Question Type */}
                  <div>
                    <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                      Question type
                    </label>
                    <select
                      value={qType}
                      onChange={(e) => {
                        const nextType = e.target.value as QuestionType;
                        setQType(nextType);
                        setQIsDirty(true);
                        setQSavedBadge('');
                        if (nextType === 'NUMERICAL' || nextType === 'INTEGER') {
                          setQCorrectAnswer('');
                        } else if (!['A', 'B', 'C', 'D'].includes(qCorrectAnswer)) {
                          setQCorrectAnswer('A');
                        }
                      }}
                      className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white focus:outline-none focus:border-[#2563EB]"
                    >
                      <option value="SINGLE_MCQ">MCQ — Single</option>
                      <option value="MULTI_MCQ">MCQ — Multiple</option>
                      <option value="NUMERICAL">Numerical</option>
                      <option value="INTEGER">Integer</option>
                      <option value="IMAGE_BASED">Image Based</option>
                    </select>
                  </div>

                  {/* Correct Answer Key */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-[#0F172A]">Correct Answer Key</label>
                      {(qType === 'SINGLE_MCQ' || qType === 'MULTI_MCQ' || qType === 'IMAGE_BASED') && (
                        <button
                          type="button"
                          onClick={() => setShowOptionTexts((v) => !v)}
                          className="text-xs font-semibold text-[#0032A0] hover:underline"
                        >
                          {showOptionTexts ? 'Hide Option Text' : '+ Edit Option Text (Optional)'}
                        </button>
                      )}
                    </div>

                    {qType === 'SINGLE_MCQ' || qType === 'MULTI_MCQ' || qType === 'IMAGE_BASED' ? (
                      <>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                          {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                            const selected =
                              qType === 'MULTI_MCQ'
                                ? qCorrectAnswer
                                    .split(',')
                                    .map((s) => s.trim())
                                    .includes(letter)
                                : qCorrectAnswer === letter;
                            return (
                              <button
                                key={letter}
                                type="button"
                                onClick={() => toggleAnswerKeyOption(letter)}
                                className={`py-2.5 rounded-lg border font-display font-bold text-sm transition-colors ${
                                  selected
                                    ? 'bg-[#0032A0] text-white border-[#0032A0]'
                                    : 'bg-white text-[#0F172A] border-[#E2E8F0] hover:bg-slate-50'
                                }`}
                              >
                                {letter}
                              </button>
                            );
                          })}
                        </div>

                        {showOptionTexts && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                            {qOptions.map((opt, idx) => (
                              <input
                                key={opt.id}
                                type="text"
                                value={opt.text}
                                onChange={(e) => {
                                  const next = [...qOptions];
                                  next[idx] = { ...opt, text: e.target.value };
                                  setQOptions(next);
                                  setQIsDirty(true);
                                  setQSavedBadge('');
                                }}
                                placeholder={`Option ${opt.id} text (optional, KaTeX supported)`}
                                className="px-3 py-2 text-xs border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                              />
                            ))}
                          </div>
                        )}
                      </>
                    ) : (
                      <input
                        type="text"
                        value={qCorrectAnswer}
                        onChange={(e) => {
                          setQCorrectAnswer(e.target.value);
                          setQIsDirty(true);
                          setQSavedBadge('');
                        }}
                        placeholder={`Enter exact ${qType === 'INTEGER' ? 'integer' : 'numerical'} answer key`}
                        className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                      />
                    )}
                  </div>

                  {/* Marks (+) & Negative (-) */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">Marks (+)</label>
                      <input
                        type="number"
                        min={0}
                        step="0.5"
                        value={qPosMarks}
                        onChange={(e) => {
                          setQPosMarks(Number(e.target.value));
                          setQIsDirty(true);
                          setQSavedBadge('');
                        }}
                        className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">Negative (-)</label>
                      <input
                        type="number"
                        min={0}
                        step="0.25"
                        value={qNegMarks}
                        onChange={(e) => {
                          setQNegMarks(Number(e.target.value));
                          setQIsDirty(true);
                          setQSavedBadge('');
                        }}
                        className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>
                  </div>

                  {qError && (
                    <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 space-y-2">
                      <p className="font-medium leading-relaxed">{qError}</p>
                      {needsCloudAuth && (
                        <button
                          type="button"
                          disabled={linkingCloud}
                          onClick={handleInlineLinkCloud}
                          className="px-3 py-1.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-md disabled:opacity-60"
                        >
                          {linkingCloud ? 'Linking Cloud Account...' : 'Link Cloud Account Now'}
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Footer Action Buttons */}
            <div className="flex flex-wrap items-center justify-end gap-2 px-4 sm:px-6 py-3.5 border-t border-[#E2E8F0] bg-slate-50/70 shrink-0">
              {qModalMode === 'pdf' && !qEditingId ? (
                <>
                  <button
                    type="button"
                    disabled={qSaving || pdfImportDrafts.length === 0}
                    onClick={() => void handleCommitPdfQuestions(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#059669] hover:bg-emerald-700 text-white rounded-lg disabled:opacity-50"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    Save All {pdfImportDrafts.length} &amp; Share Link
                  </button>
                  <button
                    type="button"
                    disabled={qSaving || pdfImportDrafts.length === 0}
                    onClick={() => void handleCommitPdfQuestions(false)}
                    className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {qSaving ? 'Syncing...' : `Save All ${pdfImportDrafts.length} PDF Questions & Sync`}
                  </button>
                </>
              ) : qModalMode === 'bulk' && !qEditingId ? (
                <>
                  <button
                    type="button"
                    disabled={qSaving || bulkImages.length === 0}
                    onClick={() => void handleCommitBulkImages(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#059669] hover:bg-emerald-700 text-white rounded-lg disabled:opacity-50"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    Attach All {bulkImages.length} &amp; Share Link
                  </button>
                  <button
                    type="button"
                    disabled={qSaving || bulkImages.length === 0}
                    onClick={() => void handleCommitBulkImages(false)}
                    className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {qSaving ? 'Syncing...' : `Attach All ${bulkImages.length} Images & Sync`}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={qSaving || qUploadingImage}
                    onClick={handleQuestionSave}
                    className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 text-slate-700 rounded-lg disabled:opacity-50"
                  >
                    {qSaving ? 'Saving...' : qEditingId ? 'Save Update' : 'Save'}
                  </button>
                  <button
                    type="button"
                    disabled={qSaving || qUploadingImage}
                    onClick={handleQuestionSaveAndNext}
                    className="px-4 py-2 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 text-[#0F172A] rounded-lg disabled:opacity-50"
                  >
                    {qSaving ? 'Saving...' : '+ Save & Add Next'}
                  </button>
                  <button
                    type="button"
                    disabled={qSaving || qUploadingImage}
                    onClick={handleQuestionFinishAndShare}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#059669] hover:bg-emerald-700 text-white rounded-lg disabled:opacity-50"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    Finish &amp; Share Link
                  </button>
                  <button
                    type="button"
                    disabled={qSaving || qUploadingImage}
                    onClick={handleQuestionFinish}
                    className="px-5 py-2 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-50"
                  >
                    Finish
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Exam Analytics Modal */}
      {analyticsExam && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-lg max-h-[92dvh] overflow-y-auto p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <h3 className="font-display font-bold text-base">Analytics — {analyticsExam.title}</h3>
              <button type="button" onClick={() => setAnalyticsExam(null)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            {(() => {
              const exAttempts = attempts.filter((a) => a.examId === analyticsExam.id);
              const avgScore =
                exAttempts.length > 0
                  ? Math.round(
                      (exAttempts.reduce((acc, a) => acc + Number(a.finalScore ?? a.autoScore ?? 0), 0) /
                        exAttempts.length) *
                        10
                    ) / 10
                  : 0;
              const topScore =
                exAttempts.length > 0
                  ? Math.max(...exAttempts.map((a) => Number(a.finalScore ?? a.autoScore ?? 0)))
                  : 0;
              return (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-center">
                  <div className="p-3 bg-slate-50 border border-[#E2E8F0] rounded-lg">
                    <p className="text-[11px] font-mono text-slate-500">ATTEMPTS</p>
                    <p className="font-mono text-xl font-bold text-[#0F172A]">{exAttempts.length}</p>
                  </div>
                  <div className="p-3 bg-slate-50 border border-[#E2E8F0] rounded-lg">
                    <p className="text-[11px] font-mono text-slate-500">AVG SCORE</p>
                    <p className="font-mono text-xl font-bold text-[#0032A0]">{avgScore}</p>
                  </div>
                  <div className="p-3 bg-slate-50 border border-[#E2E8F0] rounded-lg">
                    <p className="text-[11px] font-mono text-slate-500">TOP SCORE</p>
                    <p className="font-mono text-xl font-bold text-emerald-700">{topScore}</p>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Share Online Examination to Students Modal */}
      {shareModalExam && (
        <ShareExamModal
          exam={shareModalExam}
          instituteName={tenantContext?.instituteName || settings.instituteName}
          tenantContext={tenantContext}
          onClose={() => setShareModalExam(null)}
          onTestCbt={(targetEx) => setCbtTestExam(targetEx)}
          onCopied={(msg) => pushToast(msg)}
        />
      )}

      {/* One-by-One Q1, Q2, Q3 Cropped Image Inspector */}
      {bulkPreviewIdx !== null && bulkImages[bulkPreviewIdx] && (() => {
        const previewItem = bulkImages[bulkPreviewIdx];
        return (
          <div
            className="fixed inset-0 z-[80] bg-slate-950/75 flex items-center justify-center p-4"
            onClick={() => setBulkPreviewIdx(null)}
          >
            <div
              className="bg-white rounded-xl border border-[#E2E8F0] shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#E2E8F0] bg-slate-50">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="px-2.5 py-0.5 rounded bg-[#0032A0] text-white text-xs font-mono font-bold">
                    Q{bulkPreviewIdx + 1}
                  </span>
                  <span className="text-xs font-mono text-slate-600 truncate">
                    {previewItem.fileName} · {bulkPreviewIdx + 1} of {bulkImages.length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setBulkPreviewIdx(null)}
                  className="p-1.5 text-slate-500 hover:bg-slate-200 rounded-md"
                  aria-label="Close image preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 overflow-auto p-4 bg-slate-100 flex items-center justify-center min-h-[260px]">
                <img
                  src={previewItem.previewUrl}
                  alt={`Q${bulkPreviewIdx + 1} ${previewItem.fileName}`}
                  className="max-w-full max-h-[60vh] object-contain bg-white border border-[#E2E8F0] rounded shadow-sm"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-[#E2E8F0] bg-white">
                <div className="flex items-center gap-2">
                  <div className="flex items-center rounded-md border border-[#E2E8F0] overflow-hidden">
                    {(
                      [
                        { mode: 'SINGLE_MCQ', short: 'Single' },
                        { mode: 'MULTI_MCQ', short: 'Multi' },
                        { mode: 'NUMERICAL', short: 'Num' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.mode}
                        type="button"
                        onClick={() => handleSetBulkItemMode(previewItem.id, m.mode)}
                        className={`px-2 py-1 text-[10px] font-semibold ${
                          previewItem.questionType === m.mode
                            ? 'bg-[#0F172A] text-white'
                            : 'bg-white text-slate-500 hover:bg-slate-50'
                        }`}
                      >
                        {m.short}
                      </button>
                    ))}
                  </div>
                  {previewItem.questionType === 'NUMERICAL' ? (
                    <input
                      type="text"
                      inputMode="decimal"
                      value={previewItem.answerKey}
                      onChange={(e) => {
                        const sanitized = sanitizeNumericalInput(e.target.value);
                        setBulkImages((prev) =>
                          prev.map((row) =>
                            row.id === previewItem.id ? { ...row, answerKey: sanitized } : row
                          )
                        );
                      }}
                      placeholder="Answer"
                      className="w-24 px-2 py-1 text-xs font-mono border border-amber-300 bg-amber-50/40 rounded-md"
                    />
                  ) : (
                    <div className="flex items-center gap-1">
                      {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                        const active =
                          previewItem.questionType === 'MULTI_MCQ'
                            ? previewItem.answerKey
                                .split(',')
                                .map((s) => s.trim())
                                .includes(letter)
                            : previewItem.answerKey === letter;
                        return (
                          <button
                            key={letter}
                            type="button"
                            onClick={() =>
                              setBulkImages((prev) =>
                                prev.map((row) =>
                                  row.id === previewItem.id
                                    ? {
                                        ...row,
                                        answerKey:
                                          row.questionType === 'MULTI_MCQ'
                                            ? toggleMultiAnswerOption(row.answerKey, letter)
                                            : letter,
                                      }
                                    : row
                                )
                              )
                            }
                            className={`w-7 h-7 text-xs font-mono font-bold rounded border ${
                              active
                                ? previewItem.questionType === 'MULTI_MCQ'
                                  ? 'bg-[#0032A0] text-white border-[#0032A0]'
                                  : 'bg-[#059669] text-white border-[#059669]'
                                : 'bg-white text-slate-600 border-[#E2E8F0] hover:bg-slate-50'
                            }`}
                          >
                            {letter}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={bulkPreviewIdx <= 0}
                    onClick={() => setBulkPreviewIdx((i) => (i !== null && i > 0 ? i - 1 : i))}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 rounded-lg disabled:opacity-40"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    {bulkPreviewIdx > 0 ? `Q${bulkPreviewIdx}` : 'Prev'}
                  </button>
                  <button
                    type="button"
                    disabled={bulkPreviewIdx >= bulkImages.length - 1}
                    onClick={() =>
                      setBulkPreviewIdx((i) =>
                        i !== null && i < bulkImages.length - 1 ? i + 1 : i
                      )
                    }
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-40"
                  >
                    {bulkPreviewIdx < bulkImages.length - 1 ? `Next (Q${bulkPreviewIdx + 2})` : 'Last'}
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Bottom-Right Stacked Toast Notifications (Matches Screenshot 2) */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-4 z-[70] flex flex-col gap-2 sm:w-full sm:max-w-sm pointer-events-none">
          {toasts.map((t) => (
            <div
              key={t.id}
              className="pointer-events-auto bg-[#0F172A] text-white border border-slate-700 rounded-lg px-4 py-3 shadow-lg flex items-center justify-between gap-3 text-xs"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <CheckCircle2
                  className={`w-4 h-4 shrink-0 ${
                    t.variant === 'error' ? 'text-red-400' : 'text-emerald-400'
                  }`}
                />
                <span className="truncate font-medium">{t.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
                className="text-slate-400 hover:text-white shrink-0"
                aria-label="Dismiss notification"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
