import React, { useRef, useState } from 'react';
import {
  FileText,
  ImagePlus,
  KeyRound,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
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
  summarizePdfQuestionDrafts,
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
  onSendImagesToBulk: (files: File[]) => void;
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
  const [pageRange, setPageRange] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [keyPaste, setKeyPaste] = useState('');
  const [localStatus, setLocalStatus] = useState('');
  const [localError, setLocalError] = useState('');
  const [previewMathId, setPreviewMathId] = useState<string | null>(null);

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
    try {
      const count = await getPdfPageCount(file);
      setPageCount(count);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Could not read PDF pages: ${err.message}`
          : 'Could not read PDF file. Ensure it is not password-protected or corrupted.'
      );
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
      let totalPages = pageCount;
      if (totalPages <= 0) {
        totalPages = await getPdfPageCount(pdfFile);
        setPageCount(totalPages);
      }
      const pages = parsePageRangeSelection(pageRange, totalPages);
      if (pages.length === 0) {
        setError(`Enter a valid page range between 1 and ${totalPages}.`);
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

        const rendered = await renderPdfPagesAsDataUrls(pdfFile, batchPages, {
          scale: 1.75,
          maxWidth: 1500,
          format: 'image/jpeg',
          quality: 0.85,
        });

        setStatus(`Extracting questions from ${label} (${Math.min(i + BATCH_SIZE, pages.length)}/${pages.length})...`);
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
          'No questions could be extracted from the selected PDF pages. Try selecting clearer pages or click "Split Pages as Images" instead.'
        );
        setStatus('');
        return;
      }

      onChangeDrafts((prev) => [...prev, ...collected]);
      setStatus(`Extracted ${collected.length} question(s) from ${pages.length} page(s). Review keys below, then click Save & Sync.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'PDF question extraction failed.';
      setError(msg);
      setStatus('');
    } finally {
      setExtracting(false);
    }
  };

  const handleSplitToImages = async () => {
    if (!pdfFile) {
      setError('Select a PDF question paper first.');
      return;
    }
    setError('');
    setSplitting(true);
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
      onSendImagesToBulk(files);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not convert PDF pages to images.');
      setStatus('');
    } finally {
      setSplitting(false);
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
  };

  const summary = summarizePdfQuestionDrafts(drafts);
  const busy = disabled || extracting || splitting;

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
              {pageCount > 0 ? ` · ${pageCount} page(s)` : ' · Reading pages...'} · Click to replace PDF
            </p>
          </div>
        ) : (
          <div>
            <Upload className="w-6 h-6 text-[#0032A0] mx-auto mb-2" />
            <p className="text-xs font-bold text-[#0F172A]">
              Drop or Click to Upload Question Paper PDF
            </p>
            <p className="text-[11px] text-[#0032A0] mt-1">
              Extract structured MCQ / Numerical text &amp; math formulas with AI, or split PDF pages into images instantly
            </p>
          </div>
        )}
      </div>

      {/* Page Range + Two Import Actions */}
      {pdfFile && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white border border-[#E2E8F0] rounded-xl px-3.5 py-3">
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
              className="w-36 px-2.5 py-1.5 text-xs font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#0032A0]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSplitToImages()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-emerald-300 bg-white hover:bg-emerald-50 text-[#059669] rounded-lg disabled:opacity-50"
            >
              <ImagePlus className="w-3.5 h-3.5" />
              {splitting ? 'Splitting Pages...' : 'Split Pages as Images'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleExtractWithAi()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#0032A0] hover:bg-[#00257a] text-white rounded-lg disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {extracting ? 'Extracting Questions...' : 'AI Extract Questions'}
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
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSplitToImages()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#059669] hover:bg-emerald-700 text-white rounded-md disabled:opacity-50"
            >
              <ImagePlus className="w-3.5 h-3.5" />
              Split Pages as Images Instead
            </button>
          )}
        </div>
      )}

      {/* Extracted Questions Review List */}
      {drafts.length > 0 && (
        <div className="space-y-3">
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
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleAddBlankQuestion}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold border border-[#E2E8F0] bg-white hover:bg-slate-50 text-slate-700 rounded-md"
              >
                <Plus className="w-3 h-3" />
                Add Question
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

          {/* Editable Draft Cards */}
          <div className="max-h-96 overflow-y-auto space-y-2.5 pr-1">
            {drafts.map((q, idx) => (
              <div
                key={q.id}
                className="bg-white border border-[#E2E8F0] rounded-lg p-3 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-mono font-bold text-[#0032A0]">Q{idx + 1}</span>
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

                {/* Answer Key Selector */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
                  <span className="text-[11px] font-semibold text-slate-600">Correct Answer:</span>
                  {q.questionType === 'NUMERICAL' ? (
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
                  ) : q.questionType === 'MULTI_MCQ' ? (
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
                  ) : (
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
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
