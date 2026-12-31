import {
  detectAnswerTypeAndKey,
  normalizeMultiAnswerKey,
  type BulkQuestionMode,
} from './bulkImageUtils.ts';

export interface PdfOptionDraft {
  id: 'A' | 'B' | 'C' | 'D';
  text: string;
}

export interface PdfQuestionDraft {
  id: string;
  title: string;
  questionText: string;
  questionType: BulkQuestionMode;
  options: PdfOptionDraft[];
  answerKey: string;
  explanation: string;
  chapter: string;
  topic: string;
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  pageHint?: number;
}

export interface RawExtractedQuestion {
  title?: unknown;
  questionText?: unknown;
  questionType?: unknown;
  options?: unknown;
  correctAnswer?: unknown;
  explanation?: unknown;
  chapter?: unknown;
  topic?: unknown;
  difficulty?: unknown;
}

export function isValidPdfFile(file: { type?: string; name?: string }): boolean {
  const mime = (file.type || '').toLowerCase().trim();
  if (mime === 'application/pdf' || mime === 'application/x-pdf') return true;
  return /\.pdf$/i.test((file.name || '').trim());
}

/**
 * Parses a human page range like "1-3, 5, 8-10" into sorted unique 1-based page numbers.
 * Empty/whitespace input returns all pages [1..totalPages].
 */
export function parsePageRangeSelection(raw: string, totalPages: number): number[] {
  const safeTotal = Math.max(0, Math.floor(totalPages));
  if (safeTotal === 0) return [];
  const trimmed = raw.trim();
  if (!trimmed) {
    return Array.from({ length: safeTotal }, (_, i) => i + 1);
  }

  const picked = new Set<number>();
  const parts = trimmed.split(/[,;\s]+/).filter(Boolean);
  for (const part of parts) {
    const rangeMatch = part.match(/^(\d{1,4})\s*[-–—]\s*(\d{1,4})$/);
    if (rangeMatch) {
      const start = Math.max(1, Math.min(safeTotal, Number(rangeMatch[1])));
      const end = Math.max(1, Math.min(safeTotal, Number(rangeMatch[2])));
      const lo = Math.min(start, end);
      const hi = Math.max(start, end);
      for (let p = lo; p <= hi; p += 1) picked.add(p);
      continue;
    }
    if (/^\d{1,4}$/.test(part)) {
      const p = Number(part);
      if (p >= 1 && p <= safeTotal) picked.add(p);
    }
  }

  return Array.from(picked).sort((a, b) => a - b);
}

const OPTION_IDS: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];

function normalizeOptions(rawOptions: unknown): PdfOptionDraft[] {
  const map = new Map<string, string>();
  if (Array.isArray(rawOptions)) {
    rawOptions.forEach((opt, idx) => {
      if (opt && typeof opt === 'object') {
        const obj = opt as { id?: unknown; text?: unknown };
        const rawId = typeof obj.id === 'string' ? obj.id.trim().toUpperCase().replace(/[^A-D]/g, '') : '';
        const id = OPTION_IDS.includes(rawId as 'A' | 'B' | 'C' | 'D')
          ? rawId
          : OPTION_IDS[idx] || '';
        const text = typeof obj.text === 'string' ? obj.text.trim() : '';
        if (id) map.set(id, text);
      } else if (typeof opt === 'string' && idx < 4) {
        map.set(OPTION_IDS[idx], opt.trim());
      }
    });
  }
  return OPTION_IDS.map((id) => ({ id, text: map.get(id) || '' }));
}

function normalizeQuestionType(
  rawType: unknown,
  rawAnswer: string,
  options: PdfOptionDraft[],
  mcqOnly: boolean
): BulkQuestionMode {
  const typeUpper = typeof rawType === 'string' ? rawType.trim().toUpperCase() : '';
  const hasAnyOptionText = options.some((o) => o.text.trim().length > 0);
  const detectedFromKey = rawAnswer ? detectAnswerTypeAndKey(rawAnswer, { mcqOnly }) : null;

  if (typeUpper === 'MULTI_MCQ') return 'MULTI_MCQ';
  if (!mcqOnly && (typeUpper === 'NUMERICAL' || typeUpper === 'INTEGER')) {
    return 'NUMERICAL';
  }
  if (detectedFromKey) {
    if (detectedFromKey.questionType === 'MULTI_MCQ') return 'MULTI_MCQ';
    if (!mcqOnly && detectedFromKey.questionType === 'NUMERICAL' && !hasAnyOptionText) {
      return 'NUMERICAL';
    }
    return 'SINGLE_MCQ';
  }
  if (!mcqOnly && !hasAnyOptionText && typeUpper !== 'SINGLE_MCQ' && typeUpper !== 'IMAGE_BASED') {
    return 'NUMERICAL';
  }
  return 'SINGLE_MCQ';
}

function normalizeAnswerForMode(rawAnswer: string, mode: BulkQuestionMode): string {
  const trimmed = rawAnswer.trim();
  if (!trimmed) return '';
  if (mode === 'NUMERICAL') {
    const cleaned = trimmed.replace(/[^\d.+\-]/g, '');
    return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(cleaned) ? cleaned.replace(/^\+/, '') : '';
  }
  if (mode === 'MULTI_MCQ') {
    return normalizeMultiAnswerKey(trimmed);
  }
  const single = normalizeMultiAnswerKey(trimmed).split(',')[0];
  return ['A', 'B', 'C', 'D'].includes(single) ? single : '';
}

export function normalizeExtractedPdfQuestions(
  rawList: RawExtractedQuestion[],
  options?: { mcqOnly?: boolean; startNumber?: number; pageHint?: number; idPrefix?: string }
): PdfQuestionDraft[] {
  const mcqOnly = Boolean(options?.mcqOnly);
  const startNumber = Math.max(1, options?.startNumber ?? 1);
  const idPrefix = options?.idPrefix || `pdfq_${Date.now()}`;
  const out: PdfQuestionDraft[] = [];

  for (let i = 0; i < rawList.length; i += 1) {
    const raw = rawList[i];
    if (!raw || typeof raw !== 'object') continue;
    const questionText = typeof raw.questionText === 'string' ? raw.questionText.trim() : '';
    const titleRaw = typeof raw.title === 'string' ? raw.title.trim() : '';
    const parsedOptions = normalizeOptions(raw.options);
    const hasOptionText = parsedOptions.some((o) => o.text.length > 0);
    if (!questionText && !hasOptionText) continue;

    const rawAnswer = typeof raw.correctAnswer === 'string' ? raw.correctAnswer.trim() : '';
    const questionType = normalizeQuestionType(raw.questionType, rawAnswer, parsedOptions, mcqOnly);
    const answerKey = normalizeAnswerForMode(rawAnswer, questionType);
    const diffUpper = typeof raw.difficulty === 'string' ? raw.difficulty.trim().toUpperCase() : 'MEDIUM';
    const difficulty: 'EASY' | 'MEDIUM' | 'HARD' =
      diffUpper === 'EASY' || diffUpper === 'HARD' ? diffUpper : 'MEDIUM';

    const num = startNumber + out.length;
    out.push({
      id: `${idPrefix}_${out.length}_${Math.random().toString(36).slice(2, 7)}`,
      title: titleRaw || `Question ${num}`,
      questionText: questionText || titleRaw,
      questionType,
      options: questionType === 'NUMERICAL' ? [] : parsedOptions,
      answerKey,
      explanation: typeof raw.explanation === 'string' ? raw.explanation.trim() : '',
      chapter: typeof raw.chapter === 'string' ? raw.chapter.trim() : '',
      topic: typeof raw.topic === 'string' ? raw.topic.trim() : '',
      difficulty,
      pageHint: options?.pageHint,
    });
  }

  return out;
}

export function summarizePdfQuestionDrafts(items: PdfQuestionDraft[]): {
  singleCount: number;
  multiCount: number;
  numericalCount: number;
  missingKeyCount: number;
} {
  let singleCount = 0;
  let multiCount = 0;
  let numericalCount = 0;
  let missingKeyCount = 0;
  for (const item of items) {
    if (item.questionType === 'MULTI_MCQ') {
      multiCount += 1;
      if (!normalizeMultiAnswerKey(item.answerKey)) missingKeyCount += 1;
    } else if (item.questionType === 'NUMERICAL') {
      numericalCount += 1;
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(item.answerKey.trim())) missingKeyCount += 1;
    } else {
      singleCount += 1;
      if (!['A', 'B', 'C', 'D'].includes(item.answerKey.trim().toUpperCase())) missingKeyCount += 1;
    }
  }
  return { singleCount, multiCount, numericalCount, missingKeyCount };
}

export function validatePdfQuestionDrafts(items: PdfQuestionDraft[]): string | null {
  if (items.length === 0) return 'No extracted questions to save.';
  for (let i = 0; i < items.length; i += 1) {
    const q = items[i];
    const num = i + 1;
    if (!q.questionText.trim()) {
      return `Question text is empty for Q${num}. Please fill or remove Q${num}.`;
    }
    if (q.questionType === 'SINGLE_MCQ') {
      if (!['A', 'B', 'C', 'D'].includes(q.answerKey.trim().toUpperCase())) {
        return `Please choose an answer key (A–D) for Q${num} before saving.`;
      }
    } else if (q.questionType === 'MULTI_MCQ') {
      if (!normalizeMultiAnswerKey(q.answerKey)) {
        return `Please select at least 1 option (e.g. A,C) for Multiple Choice Q${num} before saving.`;
      }
    } else if (q.questionType === 'NUMERICAL') {
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(q.answerKey.trim())) {
        return `Please enter a valid numerical answer (e.g. 42 or -3.5) for Q${num} before saving.`;
      }
    }
  }
  return null;
}

export function formatPdfBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function loadPdfJsLib() {
  const [pdfjs, workerMod] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
  return pdfjs;
}

export async function getPdfPageCount(file: File): Promise<number> {
  const pdfjs = await loadPdfJsLib();
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data });
  try {
    const doc = await loadingTask.promise;
    return doc.numPages;
  } finally {
    await loadingTask.destroy();
  }
}

export interface RenderedPdfPage {
  pageNumber: number;
  base64Data: string;
  mimeType: 'image/jpeg' | 'image/png';
}

export async function renderPdfPagesAsDataUrls(
  file: File,
  pageNumbers: number[],
  options?: {
    scale?: number;
    maxWidth?: number;
    format?: 'image/jpeg' | 'image/png';
    quality?: number;
    onProgress?: (done: number, total: number, pageNumber: number) => void;
  }
): Promise<RenderedPdfPage[]> {
  const pdfjs = await loadPdfJsLib();
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data });
  const pdfDoc = await loadingTask.promise;
  const out: RenderedPdfPage[] = [];
  const scale = options?.scale ?? 1.75;
  const maxWidth = options?.maxWidth ?? 1500;
  const format = options?.format ?? 'image/jpeg';
  const quality = options?.quality ?? 0.86;

  try {
    for (let i = 0; i < pageNumbers.length; i += 1) {
      const pageNum = pageNumbers[i];
      if (pageNum < 1 || pageNum > pdfDoc.numPages) continue;
      const page = await pdfDoc.getPage(pageNum);
      const baseViewport = page.getViewport({ scale });
      const effectiveScale =
        baseViewport.width > maxWidth ? scale * (maxWidth / baseViewport.width) : scale;
      const viewport = page.getViewport({ scale: effectiveScale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error(`Unable to initialize canvas for PDF page ${pageNum}.`);
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      const base64Data = canvas.toDataURL(format, quality);
      out.push({ pageNumber: pageNum, base64Data, mimeType: format });
      options?.onProgress?.(i + 1, pageNumbers.length, pageNum);
    }
  } finally {
    await loadingTask.destroy();
  }

  return out;
}

export async function renderPdfPagesToImageFiles(
  file: File,
  pageNumbers: number[],
  options?: {
    scale?: number;
    maxWidth?: number;
    onProgress?: (done: number, total: number, pageNumber: number) => void;
  }
): Promise<File[]> {
  const rendered = await renderPdfPagesAsDataUrls(file, pageNumbers, {
    scale: options?.scale ?? 1.85,
    maxWidth: options?.maxWidth ?? 1600,
    format: 'image/png',
    quality: 0.92,
    onProgress: options?.onProgress,
  });
  const baseName = file.name.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'page';
  const files: File[] = [];
  for (const page of rendered) {
    const resp = await fetch(page.base64Data);
    const blob = await resp.blob();
    files.push(
      new File([blob], `${baseName}_page_${page.pageNumber}.png`, {
        type: 'image/png',
      })
    );
  }
  return files;
}
