import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  ImagePlus,
  KeyRound,
  LayoutList,
  Pencil,
  Plus,
  Scissors,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  normalizeMatrixAnswerKey,
  normalizeMultiAnswerKey,
  parseQuickAnswerKeys,
  sanitizeNumericalInput,
  toggleMultiAnswerOption,
  type BulkQuestionMode,
} from '../../lib/bulkImageUtils';
import {
  formatPdfBytes,
  getPdfPageCount,
  isValidPdfFile,
  normalizeExtractedPdfQuestions,
  parsePageRangeSelection,
  renderPdfPagesAsDataUrls,
  renderPdfPagesToImageFiles,
  renderPdfQuestionsToImageFiles,
  summarizePdfQuestionDrafts,
  type DetectedPassageEntry,
  type DetectedPdfAnswerEntry,
  type PdfQuestionDraft,
  type RawExtractedQuestion,
} from '../../lib/pdfQuestionUtils';
import { extractMathQuestionsWithOCR } from '../../lib/portalService';
import { MathText } from '../MathText';

interface PdfQuestionImportPanelProps {
  defaultClass: string;
  defaultExamCategory: string;
  mcqOnly: boolean;
  onChangeMcqOnly: (checked: boolean) => void;
  posMarks: number;
  negMarks: number;
  onChangePosMarks: (val: number) => void;
  onChangeNegMarks: (val: number) => void;
  pdfFile: File | null;
  onChangePdfFile: (file: File | null) => void;
  attachPdfToExam: boolean;
  onChangeAttachPdfToExam: (checked: boolean) => void;
  drafts: PdfQuestionDraft[];
  onChangeDrafts: React.Dispatch<React.SetStateAction<PdfQuestionDraft[]>>;
  disabled?: boolean;
  onStatusChange?: (text: string) => void;
  onErrorChange?: (text: string) => void;
  onSendImagesToBulk: (
    files: File[],
    summaryMessage?: string,
    autoAnswerKeys?: Map<number, DetectedPdfAnswerEntry>,
    meta?: {
      detectedTypes?: Map<number, BulkQuestionMode>;
      detectedSubjects?: Map<number, string>;
      detectedPassages?: Map<number, DetectedPassageEntry>;
    }
  ) => void;
}

function hasValidAnswerKey(q: PdfQuestionDraft): boolean {
  if (q.questionType === 'MULTI_MCQ' || q.questionType === 'PASSAGE') {
    return Boolean(normalizeMultiAnswerKey(q.answerKey));
  }
  if (q.questionType === 'NUMERICAL') {
    return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(q.answerKey.trim());
  }
  if (q.questionType === 'MATRIX') {
    return Boolean(normalizeMatrixAnswerKey(q.answerKey));
  }
  return ['A', 'B', 'C', 'D'].includes(q.answerKey.trim().toUpperCase());
}

export const PdfQuestionImportPanel: React.FC<PdfQuestionImportPanelProps> = ({
  defaultClass,
  defaultExamCategory,
  mcqOnly,
  onChangeMcqOnly,
  posMarks,
  negMarks,
  onChangePosMarks,
  onChangeNegMarks,
  pdfFile,
  onChangePdfFile,
  attachPdfToExam,
  onChangeAttachPdfToExam,
  drafts,
  onChangeDrafts,
  disabled = false,
  onStatusChange,
  onErrorChange,
  onSendImagesToBulk,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [pageCount, setPageCount] = useState<number>(0);
  const [readingPages, setReadingPages] = useState(false);
  const [pagePreviewUnavailable, setPagePreviewUnavailable] = useState(false);
  const [pageRange, setPageRange] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [splittingMode, setSplittingMode] = useState<'questions' | 'pages' | null>(null);
  const [keyPaste, setKeyPaste] = useState('');
  const [localStatus, setLocalStatus] = useState('');
  const [localError, setLocalError] = useState('');
  const [viewMode, setViewMode] = useState<'single' | 'list'>('single');
  const [activeIdx, setActiveIdx] = useState(0);
  const [editingSingle, setEditingSingle] = useState(false);
  const [previewMathId, setPreviewMathId] = useState<string | null>(null);

  useEffect(() => {
    if (drafts.length === 0) {
      setActiveIdx(0);
      setEditingSingle(false);
      return;
    }
    if (activeIdx >= drafts.length) {
      setActiveIdx(drafts.length - 1);
    }
  }, [drafts.length, activeIdx]);

  useEffect(() => {
    if (viewMode !== 'single' || drafts.length <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        setActiveIdx((cur) => Math.max(0, cur - 1));
      } else if (e.key === 'ArrowRight') {
        setActiveIdx((cur) => Math.min(drafts.length - 1, cur + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, drafts.length]);

  const setStatus = (msg: string) => {
    setLocalStatus(msg);
    onStatusChange?.(msg);
  };

  const setError = (msg: string) => {
    setLocalError(msg);
    onErrorChange?.(msg);
  };

  const handleSelectPdf = async (file: File | null) => {
    if (!file) return;
    if (!isValidPdfFile(file)) {
      setError('Please select a valid PDF question paper (.pdf).');
      return;
    }
    setError('');
    setStatus('');
    onChangePdfFile(file);
    setPageRange('');
    setPageCount(0);
    setPagePreviewUnavailable(false);
    setReadingPages(true);
    try {
      const count = await getPdfPageCount(file);
      setPageCount(count);
    } catch {
      setPagePreviewUnavailable(true);
      setStatus('Direct PDF mode ready — click "AI Extract Questions" to read this PDF directly without needing the browser PDF reader.');
    } finally {
      setReadingPages(false);
    }
  };

  const handleExtractWithAi = async () => {
    if (!pdfFile) {
      setError('Select a PDF question paper first.');
      return;
    }
    setError('');
    setExtracting(true);
    try {
      const extractDirectFromRawPdf = async () => {
        setStatus(`Uploading "${pdfFile.name}" directly for AI extraction (Q1, Q2, Q3...)...`);
        const rawExtracted = await extractMathQuestionsWithOCR({
          file: pdfFile,
          defaultClass,
          defaultExamCategory,
          mcqOnly,
        });
        const normalized = normalizeExtractedPdfQuestions(
          rawExtracted as unknown as RawExtractedQuestion[],
          {
            mcqOnly,
            startNumber: drafts.length + 1,
            idPrefix: `pdfq_direct_${Date.now()}`,
          }
        );
        if (normalized.length === 0) {
          setError('No questions could be extracted from this PDF. Ensure the PDF is readable and not password-protected.');
          setStatus('');
          return;
        }
        const nextStartIndex = drafts.length;
        onChangeDrafts((prev) => [...prev, ...normalized]);
        setActiveIdx(nextStartIndex);
        setViewMode('single');
        setEditingSingle(false);
        setStatus(
          `Extracted ${normalized.length} question(s) (Q${nextStartIndex + 1}–Q${nextStartIndex + normalized.length}) directly from PDF! Review Q1, Q2, Q3 below, then click Save & Sync.`
        );
      };

      const wantAllPages = !pageRange.trim();
      if (pagePreviewUnavailable && wantAllPages) {
        await extractDirectFromRawPdf();
        return;
      }

      let totalPages = pageCount;
      let pages: number[] = [];
      let canUseBrowserRenderer = !pagePreviewUnavailable;

      if (canUseBrowserRenderer) {
        try {
          if (totalPages <= 0) {
            totalPages = await getPdfPageCount(pdfFile);
            setPageCount(totalPages);
          }
          pages = parsePageRangeSelection(pageRange, totalPages);
          if (pages.length === 0) {
            setError(`Enter a valid page range between 1 and ${totalPages}.`);
            return;
          }
        } catch {
          canUseBrowserRenderer = false;
          setPagePreviewUnavailable(true);
        }
      }

      if (!canUseBrowserRenderer) {
        await extractDirectFromRawPdf();
        return;
      }

      const BATCH_SIZE = 2;
      const collected: PdfQuestionDraft[] = [];

      for (let i = 0; i < pages.length; i += BATCH_SIZE) {
        const batchPages = pages.slice(i, i + BATCH_SIZE);
        const label =
          batchPages.length === 1
            ? `page ${batchPages[0]}`
            : `pages ${batchPages[0]}–${batchPages[batchPages.length - 1]}`;
        setStatus(`Rendering ${label} of ${totalPages}...`);

        let rendered;
        try {
          rendered = await renderPdfPagesAsDataUrls(pdfFile, batchPages, {
            scale: 1.75,
            maxWidth: 1500,
            format: 'image/jpeg',
            quality: 0.85,
          });
        } catch {
          // If browser canvas rendering fails mid-way on an older browser, fall back seamlessly to raw PDF upload
          if (i === 0 && collected.length === 0) {
            setPagePreviewUnavailable(true);
            await extractDirectFromRawPdf();
            return;
          }
          throw new Error(`Could not render ${label} in this browser.`);
        }

        setStatus(`Extracting Q${drafts.length + collected.length + 1}+ from ${label} (${Math.min(i + BATCH_SIZE, pages.length)}/${pages.length})...`);
        const rawExtracted = await extractMathQuestionsWithOCR({
          images: rendered.map((p) => ({
            fileBase64: p.base64Data,
            mimeType: p.mimeType,
            pageNumber: p.pageNumber,
          })),
          defaultClass,
          defaultExamCategory,
          mcqOnly,
        });

        const normalized = normalizeExtractedPdfQuestions(
          rawExtracted as unknown as RawExtractedQuestion[],
          {
            mcqOnly,
            startNumber: drafts.length + collected.length + 1,
            pageHint: batchPages[0],
            idPrefix: `pdfq_${Date.now()}_${i}`,
          }
        );
        collected.push(...normalized);
      }

      if (collected.length === 0) {
        setError(
          'No questions could be extracted from the selected PDF pages. Try "Split Q1, Q2, Q3 Images" instead.'
        );
        setStatus('');
        return;
      }

      const nextStartIndex = drafts.length;
      onChangeDrafts((prev) => [...prev, ...collected]);
      setActiveIdx(nextStartIndex);
      setViewMode('single');
      setEditingSingle(false);
      setStatus(
        `Extracted ${collected.length} question(s) (Q${nextStartIndex + 1}–Q${nextStartIndex + collected.length}). Browse Q1, Q2, Q3 below, verify answer keys, then click Save & Sync.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'PDF question extraction failed.';
      setError(msg);
      setStatus('');
    } finally {
      setExtracting(false);
    }
  };

  const handleSplitIntoQuestions = async () => {
    if (!pdfFile) {
      setError('Select a PDF question paper first.');
      return;
    }
    setError('');
    setSplitting(true);
    setSplittingMode('questions');
    try {
      let totalPages = pageCount;
      if (totalPages <= 0) {
        totalPages = await getPdfPageCount(pdfFile);
        setPageCount(totalPages);
      }
      const pages = parsePageRangeSelection(pageRange, totalPages);
      if (pages.length === 0) {
        setError(`Enter a valid page range between 1 and ${totalPages} (e.g. 1-5 or leave blank for all).`);
        return;
      }

      const result = await renderPdfQuestionsToImageFiles(pdfFile, pages, {
        onProgress: (_done, _total, msg) => {
          setStatus(msg);
        },
      });

      if (result.files.length === 0) {
        setError('Could not generate images from this PDF.');
        setStatus('');
        return;
      }

      const parts: string[] = [];
      if (result.croppedQuestionCount > 0) {
        parts.push(`Split ${result.croppedQuestionCount} question(s) (Q1–Q${result.croppedQuestionCount})`);
      } else {
        parts.push(`Sent ${result.files.length} full page image(s)`);
      }
      const typeParts: string[] = [];
      if (result.sectionCounts.single > 0) typeParts.push(`Single: ${result.sectionCounts.single}`);
      if (result.sectionCounts.multi > 0) typeParts.push(`Multi: ${result.sectionCounts.multi}`);
      if (result.sectionCounts.numerical > 0) typeParts.push(`Int/Num: ${result.sectionCounts.numerical}`);
      if (result.sectionCounts.matrix > 0) typeParts.push(`Matrix: ${result.sectionCounts.matrix}`);
      if (result.sectionCounts.passage > 0) typeParts.push(`Passage: ${result.sectionCounts.passage}`);
      if (typeParts.length > 1) parts.push(typeParts.join(', '));
      if (result.subjectCounts.length >= 2) {
        parts.push(result.subjectCounts.map((s) => `${s.subject}: ${s.count}`).join(', '));
      } else if (result.subjectCounts.length === 1) {
        parts.push(`Subject: ${result.subjectCounts[0].subject}`);
      }
      if (result.detectedAnswerKeys.size > 0) {
        parts.push(`auto-applied ${result.detectedAnswerKeys.size} answer key(s) from page ${result.answerKeyPages.join(', ')}`);
      }
      if (result.blankPagesSkipped.length > 0) {
        parts.push(`skipped ${result.blankPagesSkipped.length} blank page(s)`);
      }
      if (result.fallbackWholePages.length > 0) {
        parts.push(`page(s) ${result.fallbackWholePages.join(', ')} kept whole`);
      }
      const note = `${parts.join(' · ')}!`;

      setStatus('');
      onSendImagesToBulk(
        result.files,
        note,
        result.detectedAnswerKeys.size > 0 ? result.detectedAnswerKeys : undefined,
        {
          detectedTypes: result.detectedTypes,
          detectedSubjects: result.detectedSubjects,
          detectedPassages: result.detectedPassages,
        }
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not split PDF into questions.');
      setStatus('');
    } finally {
      setSplitting(false);
      setSplittingMode(null);
    }
  };

  const handleSplitWholePages = async () => {
    if (!pdfFile) {
      setError('Select a PDF question paper first.');
      return;
    }
    setError('');
    setSplitting(true);
    setSplittingMode('pages');
    try {
      let totalPages = pageCount;
      if (totalPages <= 0) {
        totalPages = await getPdfPageCount(pdfFile);
        setPageCount(totalPages);
      }
      const pages = parsePageRangeSelection(pageRange, totalPages);
      if (pages.length === 0) {
        setError(`Enter a valid page range between 1 and ${totalPages} (e.g. 1-5 or leave blank for all).`);
        return;
      }

      const files = await renderPdfPagesToImageFiles(pdfFile, pages, {
        scale: 1.85,
        maxWidth: 1600,
        onProgress: (done, total, pNum) => {
          setStatus(`Converting PDF page ${pNum} to image (${done}/${total})...`);
        },
      });
      setStatus('');
      onSendImagesToBulk(files, `Converted ${files.length} PDF page(s) to images.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not convert PDF pages to images.');
      setStatus('');
    } finally {
      setSplitting(false);
      setSplittingMode(null);
    }
  };

  const handleApplyKeys = () => {
    if (drafts.length === 0) return;
    const parsed = parseQuickAnswerKeys(keyPaste, drafts.length, { mcqOnly });
    if (parsed.size === 0) {
      setError('Paste keys like "1.A 2.B 3.C" or "1 B 2 C 3 D" or "A, B, C, D".');
      return;
    }
    setError('');
    onChangeDrafts((prev) =>
      prev.map((q, idx) => {
        const entry = parsed.get(idx);
        if (!entry) return q;
        const nextType = mcqOnly && entry.questionType === 'NUMERICAL' ? 'SINGLE_MCQ' : entry.questionType;
        return {
          ...q,
          questionType: nextType,
          answerKey: entry.answerKey,
          options:
            nextType === 'NUMERICAL'
              ? []
              : q.options.length === 4
              ? q.options
              : [
                  { id: 'A', text: '' },
                  { id: 'B', text: '' },
                  { id: 'C', text: '' },
                  { id: 'D', text: '' },
                ],
        };
      })
    );
    setStatus(`Applied answer key(s) to ${parsed.size} question(s).`);
  };

  const handleSetType = (id: string, nextType: BulkQuestionMode) => {
    setError('');
    onChangeDrafts((prev) =>
      prev.map((q) => {
        if (q.id !== id || q.questionType === nextType) return q;
        let nextKey = q.answerKey;
        if (nextType === 'NUMERICAL') {
          nextKey = /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(q.answerKey.trim()) ? q.answerKey.trim() : '';
        } else if (nextType === 'MULTI_MCQ') {
          nextKey = normalizeMultiAnswerKey(q.answerKey);
        } else {
          nextKey = normalizeMultiAnswerKey(q.answerKey).split(',')[0] || '';
        }
        return {
          ...q,
          questionType: nextType,
          answerKey: nextKey,
          options:
            nextType === 'NUMERICAL'
              ? []
              : q.options.length === 4
              ? q.options
              : [
                  { id: 'A', text: '' },
                  { id: 'B', text: '' },
                  { id: 'C', text: '' },
                  { id: 'D', text: '' },
                ],
        };
      })
    );
  };

  const handleAddBlankQuestion = () => {
    const nextIdx = drafts.length;
    onChangeDrafts((prev) => [
      ...prev,
      {
        id: `pdfq_manual_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title: `Question ${prev.length + 1}`,
        questionText: '',
        questionType: 'SINGLE_MCQ',
        options: [
          { id: 'A', text: '' },
          { id: 'B', text: '' },
          { id: 'C', text: '' },
          { id: 'D', text: '' },
        ],
        answerKey: '',
        explanation: '',
        chapter: '',
        topic: '',
        difficulty: 'MEDIUM',
      },
    ]);
    setActiveIdx(nextIdx);
    setEditingSingle(true);
  };

  const renderAnswerKeyEditor = (q: PdfQuestionDraft) => {
    if (q.questionType === 'NUMERICAL') {
      return (
        <input
          type="text"
          inputMode="decimal"
          value={q.answerKey}
          onChange={(e) => {
            const sanitized = sanitizeNumericalInput(e.target.value);
            onChangeDrafts((prev) =>
              prev.map((item) => (item.id === q.id ? { ...item, answerKey: sanitized } : item))
            );
          }}
          placeholder="e.g. 42 or -3.5"
          className="w-32 px-2.5 py-1 text-xs font-mono border border-amber-300 bg-amber-50/40 rounded-md focus:outline-none focus:border-[#0032A0]"
        />
      );
    }
    if (q.questionType === 'MULTI_MCQ') {
      return (
        <div className="flex items-center gap-1">
          {(['A', 'B', 'C', 'D'] as const).map((letter) => {
            const picked = q.answerKey
              .split(',')
              .map((s) => s.trim())
              .includes(letter);
            return (
              <button
                key={letter}
                type="button"
                onClick={() =>
                  onChangeDrafts((prev) =>
                    prev.map((item) =>
                      item.id === q.id
                        ? { ...item, answerKey: toggleMultiAnswerOption(item.answerKey, letter) }
                        : item
                    )
                  )
                }
                className={`w-7 h-7 text-xs font-mono font-bold rounded border transition-colors ${
                  picked
                    ? 'bg-[#0032A0] text-white border-[#0032A0]'
                    : 'bg-white text-slate-600 border-[#E2E8F0] hover:bg-slate-50'
                }`}
              >
                {letter}
              </button>
            );
          })}
        </div>
      );
    }
    return (
      <div className="flex items-center gap-1">
        {(['A', 'B', 'C', 'D'] as const).map((letter) => {
          const active = q.answerKey === letter;
          return (
            <button
              key={letter}
              type="button"
              onClick={() =>
                onChangeDrafts((prev) =>
                  prev.map((item) => (item.id === q.id ? { ...item, answerKey: letter } : item))
                )
              }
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
    );
  };

  const renderTypeSwitch = (q: PdfQuestionDraft) => (
    <div className="flex items-center rounded-md border border-[#E2E8F0] overflow-hidden flex-wrap">
      {(
        [
          { mode: 'SINGLE_MCQ', short: 'Single' },
          { mode: 'MULTI_MCQ', short: 'Multi' },
          { mode: 'NUMERICAL', short: 'Int/Num' },
          { mode: 'MATRIX', short: 'Matrix' },
          { mode: 'PASSAGE', short: 'Passage' },
        ] as const
      ).map((m) => (
        <button
          key={m.mode}
          type="button"
          onClick={() => handleSetType(q.id, m.mode)}
          className={`px-2 py-1 text-[10px] font-semibold transition-colors ${
            q.questionType === m.mode
              ? 'bg-[#0F172A] text-white'
              : 'bg-white text-slate-500 hover:bg-slate-50'
          }`}
        >
          {m.short}
        </button>
      ))}
    </div>
  );

  const summary = summarizePdfQuestionDrafts(drafts);
  const busy = disabled || extracting || splitting;
  const activeDraft = drafts[activeIdx] || drafts[0] || null;

  return (
    <div className="space-y-4">
      {/* Settings: MCQ Only + Custom Marking + Attach Original PDF */}
      <div className="bg-slate-50 border border-[#E2E8F0] rounded-xl px-3.5 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#0F172A] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={mcqOnly}
              onChange={(e) => onChangeMcqOnly(e.target.checked)}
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
                value={posMarks}
                onChange={(e) => onChangePosMarks(Number(e.target.value))}
                className="w-16 px-2 py-1 text-xs font-mono bg-white border border-[#E2E8F0] rounded-md focus:outline-none focus:border-[#0032A0]"
              />
            </label>
            <label className="flex items-center gap-1.5 font-semibold text-slate-700">
              <span>Negative (-)</span>
              <input
                type="number"
                min={0}
                step="0.25"
                value={negMarks}
                onChange={(e) => onChangeNegMarks(Number(e.target.value))}
                className="w-16 px-2 py-1 text-xs font-mono bg-white border border-[#E2E8F0] rounded-md focus:outline-none focus:border-[#0032A0]"
              />
            </label>
          </div>
        </div>

        <label className="inline-flex items-center gap-2 text-[11px] font-medium text-slate-600 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={attachPdfToExam}
            onChange={(e) => onChangeAttachPdfToExam(e.target.checked)}
            className="h-3.5 w-3.5 accent-[#0032A0]"
          />
          <span>Also save original PDF file as downloadable reference paper on this exam</span>
        </label>
      </div>

      {/* PDF Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const dropped = e.dataTransfer.files?.[0];
          if (dropped) void handleSelectPdf(dropped);
        }}
        onClick={() => inputRef.current?.click()}
        className={`border-2 border-dashed rounded-xl px-4 py-6 text-center cursor-pointer transition-colors ${
          dragOver
            ? 'border-[#0032A0] bg-blue-50'
            : 'border-blue-300 hover:border-[#0032A0] bg-blue-50/20 hover:bg-blue-50/40'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0] || null;
            e.currentTarget.value = '';
            void handleSelectPdf(f);
          }}
        />
        {pdfFile ? (
          <div className="space-y-1">
            <FileText className="w-6 h-6 text-[#0032A0] mx-auto" />
            <p className="text-xs font-bold text-[#0F172A] break-all">{pdfFile.name}</p>
            <p className="text-[11px] font-mono text-slate-600">
              {formatPdfBytes(pdfFile.size)}
              {pageCount > 0
                ? ` · ${pageCount} page(s)`
                : readingPages
                ? ' · Reading pages...'
                : ' · Ready'} · Click to replace PDF
            </p>
          </div>
        ) : (
          <div>
            <Upload className="w-6 h-6 text-[#0032A0] mx-auto mb-2" />
            <p className="text-xs font-bold text-[#0F172A]">
              Drop or Click to Upload Question Paper PDF
            </p>
            <p className="text-[11px] text-[#0032A0] mt-1">
              Split every question one-to-one as Q1, Q2, Q3… (instant image crops or AI text &amp; math extraction)
            </p>
          </div>
        )}
      </div>

      {/* Page Range + One-to-One Split / AI Extract Controls */}
      {pdfFile && (
        <div className="flex flex-col gap-2.5 bg-white border border-[#E2E8F0] rounded-xl px-3.5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 text-xs">
              <label htmlFor="pdf-page-range" className="font-semibold text-slate-700 whitespace-nowrap">
                Pages
              </label>
              <input
                id="pdf-page-range"
                type="text"
                value={pageRange}
                onChange={(e) => setPageRange(e.target.value)}
                placeholder={pageCount > 0 ? `All (1-${pageCount})` : 'All pages'}
                className="w-32 px-2.5 py-1.5 text-xs font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#0032A0]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSplitIntoQuestions()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-[#059669] hover:bg-emerald-700 text-white rounded-lg disabled:opacity-50"
              >
                <Scissors className="w-3.5 h-3.5" />
                {splitting && splittingMode === 'questions' ? 'Splitting Q1, Q2, Q3...' : 'Split Q1, Q2, Q3 + Auto-Key'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleExtractWithAi()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {extracting ? 'Extracting Q1, Q2, Q3...' : 'AI Extract Questions'}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pt-1 border-t border-slate-100">
            <span>Works for both 1-column and 2-column question papers.</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSplitWholePages()}
              className="inline-flex items-center gap-1 font-semibold text-slate-600 hover:text-[#0032A0] disabled:opacity-50"
            >
              <ImagePlus className="w-3 h-3" />
              {splitting && splittingMode === 'pages' ? 'Converting Pages...' : 'Whole Pages as Images'}
            </button>
          </div>
        </div>
      )}

      {localStatus && (
        <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-lg text-xs font-mono text-[#0032A0]">
          {localStatus}
        </div>
      )}

      {localError && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 space-y-2">
          <p className="font-medium leading-relaxed">{localError}</p>
          {pdfFile && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleExtractWithAi()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-md disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Extract PDF Directly (No Browser Reader)
              </button>
              {!pagePreviewUnavailable && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSplitIntoQuestions()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#059669] hover:bg-emerald-700 text-white rounded-md disabled:opacity-50"
                >
                  <Scissors className="w-3.5 h-3.5" />
                  Split Q1, Q2, Q3 Images Instead
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Extracted Questions One-by-One & All-List Viewer */}
      {drafts.length > 0 && (
        <div className="space-y-3">
          {/* Summary + View Switch + Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
              <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                Single: {summary.singleCount}
              </span>
              <span className="px-2 py-0.5 rounded bg-blue-50 text-[#0032A0] border border-blue-200 font-semibold">
                Multi: {summary.multiCount}
              </span>
              <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                Numerical: {summary.numericalCount}
              </span>
              {summary.missingKeyCount > 0 && (
                <span className="px-2 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 font-semibold">
                  Missing Key: {summary.missingKeyCount}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center rounded-md border border-[#E2E8F0] overflow-hidden bg-white">
                <button
                  type="button"
                  onClick={() => setViewMode('single')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    viewMode === 'single'
                      ? 'bg-[#0032A0] text-white'
                      : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Square className="w-3 h-3" />
                  One by One
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    viewMode === 'list'
                      ? 'bg-[#0032A0] text-white'
                      : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <LayoutList className="w-3 h-3" />
                  All ({drafts.length})
                </button>
              </div>
              <button
                type="button"
                onClick={handleAddBlankQuestion}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 text-slate-700 rounded-md"
              >
                <Plus className="w-3 h-3" />
                Add Q{drafts.length + 1}
              </button>
              <button
                type="button"
                onClick={() => onChangeDrafts([])}
                className="px-2.5 py-1 text-[11px] font-semibold text-red-600 hover:bg-red-50 rounded-md"
              >
                Clear All
              </button>
            </div>
          </div>

          {/* Quick Smart Paste Answer Keys */}
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <KeyRound className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={keyPaste}
                onChange={(e) => setKeyPaste(e.target.value)}
                placeholder="Smart Paste Keys: 1.A  2.A,C  3.42  or  1 B 2 C 3 D ..."
                className="w-full pl-8 pr-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#0032A0]"
              />
            </div>
            <button
              type="button"
              onClick={handleApplyKeys}
              className="px-4 py-2 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg shrink-0"
            >
              Auto-Detect &amp; Apply
            </button>
          </div>

          {/* ONE-BY-ONE VIEW: Q1, Q2, Q3 Navigator + Focused Question Card */}
          {viewMode === 'single' && activeDraft && (
            <div className="space-y-3">
              {/* Question Number Strip */}
              <div className="bg-slate-50 border border-[#E2E8F0] rounded-xl p-2.5">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-semibold text-slate-600">
                    Jump to Question (Use ← / → keys)
                  </span>
                  <span className="text-[11px] font-mono text-slate-500">
                    {drafts.length - summary.missingKeyCount}/{drafts.length} keyed
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto pr-1">
                  {drafts.map((item, idx) => {
                    const isActive = idx === activeIdx;
                    const keyed = hasValidAnswerKey(item);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setActiveIdx(idx);
                          setEditingSingle(false);
                        }}
                        className={`min-w-[40px] px-2 py-1 text-[11px] font-mono font-bold rounded-md border transition-colors ${
                          isActive
                            ? 'bg-[#0032A0] text-white border-[#0032A0] shadow-sm'
                            : keyed
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                            : 'bg-white text-amber-800 border-amber-300 hover:bg-amber-50'
                        }`}
                      >
                        Q{idx + 1}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Active Single Question Card */}
              <div className="bg-white border-2 border-[#0032A0]/25 rounded-xl p-4 space-y-3.5 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-1 rounded-md bg-[#0032A0] text-white text-xs font-mono font-bold">
                      Q{activeIdx + 1}
                    </span>
                    <span className="text-xs font-mono text-slate-500">
                      of {drafts.length}
                    </span>
                    {activeDraft.pageHint && (
                      <span className="text-[11px] font-mono text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
                        Page {activeDraft.pageHint}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setEditingSingle((v) => !v)}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-[#0032A0] bg-blue-50 hover:bg-blue-100 rounded-md"
                    >
                      {editingSingle ? <Eye className="w-3 h-3" /> : <Pencil className="w-3 h-3" />}
                      {editingSingle ? 'Preview Mode' : 'Edit Text'}
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    {renderTypeSwitch(activeDraft)}
                    <button
                      type="button"
                      onClick={() => {
                        const removeId = activeDraft.id;
                        onChangeDrafts((prev) => prev.filter((item) => item.id !== removeId));
                      }}
                      className="p-1.5 text-red-500 hover:bg-red-50 rounded"
                      aria-label={`Remove question ${activeIdx + 1}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {editingSingle ? (
                  <div className="space-y-2.5">
                    <textarea
                      rows={3}
                      value={activeDraft.questionText}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChangeDrafts((prev) =>
                          prev.map((item) =>
                            item.id === activeDraft.id ? { ...item, questionText: val } : item
                          )
                        );
                      }}
                      placeholder="Question text (supports LaTeX like $x^2 + 1$)"
                      className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#0032A0]"
                    />
                    {activeDraft.questionType !== 'NUMERICAL' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {activeDraft.options.map((opt) => (
                          <div key={opt.id} className="flex items-center gap-2">
                            <span className="text-xs font-mono font-bold text-slate-600 w-5 shrink-0">
                              {opt.id})
                            </span>
                            <input
                              type="text"
                              value={opt.text}
                              onChange={(e) => {
                                const val = e.target.value;
                                onChangeDrafts((prev) =>
                                  prev.map((item) =>
                                    item.id === activeDraft.id
                                      ? {
                                          ...item,
                                          options: item.options.map((o) =>
                                            o.id === opt.id ? { ...o, text: val } : o
                                          ),
                                        }
                                      : item
                                  )
                                );
                              }}
                              placeholder={`Option ${opt.id}`}
                              className="flex-1 px-2.5 py-1.5 text-xs border border-[#E2E8F0] rounded-md focus:outline-none focus:border-[#0032A0]"
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="text-sm leading-relaxed text-[#0F172A] bg-slate-50/70 border border-[#E2E8F0] rounded-lg p-3.5 min-h-[60px]">
                      <MathText text={activeDraft.questionText || '(Empty question text — click Edit Text)'} />
                    </div>
                    {activeDraft.questionType !== 'NUMERICAL' && activeDraft.options.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {activeDraft.options.map((opt) => {
                          const isSelected =
                            activeDraft.questionType === 'MULTI_MCQ'
                              ? activeDraft.answerKey
                                  .split(',')
                                  .map((s) => s.trim())
                                  .includes(opt.id)
                              : activeDraft.answerKey === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => {
                                if (activeDraft.questionType === 'MULTI_MCQ') {
                                  onChangeDrafts((prev) =>
                                    prev.map((item) =>
                                      item.id === activeDraft.id
                                        ? {
                                            ...item,
                                            answerKey: toggleMultiAnswerOption(item.answerKey, opt.id),
                                          }
                                        : item
                                    )
                                  );
                                } else {
                                  onChangeDrafts((prev) =>
                                    prev.map((item) =>
                                      item.id === activeDraft.id ? { ...item, answerKey: opt.id } : item
                                    )
                                  );
                                }
                              }}
                              className={`flex items-start gap-2 text-left text-xs p-2.5 rounded-lg border transition-colors ${
                                isSelected
                                  ? 'bg-emerald-50 border-[#059669] text-[#0F172A]'
                                  : 'bg-white border-[#E2E8F0] hover:border-[#0032A0] text-slate-700'
                              }`}
                            >
                              <span
                                className={`font-mono font-bold w-5 h-5 rounded flex items-center justify-center shrink-0 text-[11px] ${
                                  isSelected
                                    ? 'bg-[#059669] text-white'
                                    : 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {opt.id}
                              </span>
                              <div className="min-w-0 flex-1 pt-0.5">
                                <MathText text={opt.text || '—'} />
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Answer Key + Prev / Next Controls */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-slate-600">Correct Answer:</span>
                    {renderAnswerKeyEditor(activeDraft)}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={activeIdx <= 0}
                      onClick={() => {
                        setActiveIdx((cur) => Math.max(0, cur - 1));
                        setEditingSingle(false);
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 text-slate-700 rounded-lg disabled:opacity-40"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      {activeIdx > 0 ? `Q${activeIdx}` : 'Prev'}
                    </button>
                    <button
                      type="button"
                      disabled={activeIdx >= drafts.length - 1}
                      onClick={() => {
                        setActiveIdx((cur) => Math.min(drafts.length - 1, cur + 1));
                        setEditingSingle(false);
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-40"
                    >
                      {activeIdx < drafts.length - 1 ? `Next (Q${activeIdx + 2})` : 'Last'}
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ALL QUESTIONS STACKED LIST VIEW */}
          {viewMode === 'list' && (
            <div className="max-h-96 overflow-y-auto space-y-2.5 pr-1">
              {drafts.map((q, idx) => (
                <div
                  key={q.id}
                  className="bg-white border border-[#E2E8F0] rounded-lg p-3 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveIdx(idx);
                          setViewMode('single');
                          setEditingSingle(false);
                        }}
                        className="px-2 py-0.5 rounded bg-blue-50 text-[#0032A0] border border-blue-200 text-xs font-mono font-bold hover:bg-blue-100"
                        title={`Open Q${idx + 1} one-by-one`}
                      >
                        Q{idx + 1}
                      </button>
                      {q.pageHint && (
                        <span className="text-[10px] font-mono text-slate-500">Page {q.pageHint}</span>
                      )}
                      <button
                        type="button"
                        onClick={() => setPreviewMathId((cur) => (cur === q.id ? null : q.id))}
                        className="text-[10px] font-semibold text-[#0032A0] hover:underline"
                      >
                        {previewMathId === q.id ? 'Hide Preview' : 'Math Preview'}
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      {renderTypeSwitch(q)}
                      <button
                        type="button"
                        onClick={() => onChangeDrafts((prev) => prev.filter((item) => item.id !== q.id))}
                        className="p-1 text-red-500 hover:bg-red-50 rounded"
                        aria-label={`Remove question ${idx + 1}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {previewMathId === q.id ? (
                    <div className="p-2.5 bg-slate-50 border border-[#E2E8F0] rounded text-xs text-[#0F172A] space-y-1.5">
                      <MathText text={q.questionText || '(Empty question text)'} />
                      {q.questionType !== 'NUMERICAL' && q.options.length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 pt-1">
                          {q.options.map((opt) => (
                            <div key={opt.id} className="flex items-start gap-1.5 text-[11px] text-slate-700">
                              <span className="font-mono font-bold">{opt.id})</span>
                              <MathText text={opt.text || '—'} />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <textarea
                      rows={2}
                      value={q.questionText}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChangeDrafts((prev) =>
                          prev.map((item) => (item.id === q.id ? { ...item, questionText: val } : item))
                        );
                      }}
                      placeholder="Question text (supports LaTeX like $x^2 + 1$)"
                      className="w-full px-2.5 py-1.5 text-xs border border-[#E2E8F0] rounded-md focus:outline-none focus:border-[#0032A0]"
                    />
                  )}

                  {q.questionType !== 'NUMERICAL' && previewMathId !== q.id && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {q.options.map((opt) => (
                        <div key={opt.id} className="flex items-center gap-1.5">
                          <span className="text-[11px] font-mono font-bold text-slate-600 w-4 shrink-0">
                            {opt.id}
                          </span>
                          <input
                            type="text"
                            value={opt.text}
                            onChange={(e) => {
                              const val = e.target.value;
                              onChangeDrafts((prev) =>
                                prev.map((item) =>
                                  item.id === q.id
                                    ? {
                                        ...item,
                                        options: item.options.map((o) =>
                                          o.id === opt.id ? { ...o, text: val } : o
                                        ),
                                      }
                                    : item
                                )
                              );
                            }}
                            placeholder={`Option ${opt.id}`}
                            className="flex-1 px-2 py-1 text-xs border border-[#E2E8F0] rounded focus:outline-none focus:border-[#0032A0]"
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
                    <span className="text-[11px] font-semibold text-slate-600">Correct Answer:</span>
                    {renderAnswerKeyEditor(q)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
