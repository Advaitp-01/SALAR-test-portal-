import {
  detectAnswerTypeAndKey,
  formatMatrixAnswerKey,
  isMatrixGridFormat,
  normalizeMatrixAnswerKey,
  normalizeMultiAnswerKey,
  parseMatrixAnswerKey,
  sortSubjectNames,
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
  if (typeUpper === 'MATRIX' || typeUpper === 'MATRIX_MATCH') return 'MATRIX';
  if (typeUpper === 'PASSAGE' || typeUpper === 'COMPREHENSION' || typeUpper === 'PARAGRAPH') return 'PASSAGE';
  if (!mcqOnly && (typeUpper === 'NUMERICAL' || typeUpper === 'INTEGER')) {
    return 'NUMERICAL';
  }
  if (detectedFromKey) {
    if (detectedFromKey.questionType === 'MATRIX') return mcqOnly ? 'SINGLE_MCQ' : 'MATRIX';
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
  if (mode === 'MATRIX') {
    return normalizeMatrixAnswerKey(trimmed);
  }
  if (mode === 'MULTI_MCQ' || mode === 'PASSAGE') {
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
  matrixCount: number;
  passageCount: number;
  missingKeyCount: number;
} {
  let singleCount = 0;
  let multiCount = 0;
  let numericalCount = 0;
  let matrixCount = 0;
  let passageCount = 0;
  let missingKeyCount = 0;
  for (const item of items) {
    if (item.questionType === 'MULTI_MCQ') {
      multiCount += 1;
      if (!normalizeMultiAnswerKey(item.answerKey)) missingKeyCount += 1;
    } else if (item.questionType === 'NUMERICAL') {
      numericalCount += 1;
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(item.answerKey.trim())) missingKeyCount += 1;
    } else if (item.questionType === 'MATRIX') {
      matrixCount += 1;
      if (!normalizeMatrixAnswerKey(item.answerKey)) missingKeyCount += 1;
    } else if (item.questionType === 'PASSAGE') {
      passageCount += 1;
      if (!normalizeMultiAnswerKey(item.answerKey)) missingKeyCount += 1;
    } else {
      singleCount += 1;
      if (!['A', 'B', 'C', 'D'].includes(item.answerKey.trim().toUpperCase())) missingKeyCount += 1;
    }
  }
  return { singleCount, multiCount, numericalCount, matrixCount, passageCount, missingKeyCount };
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
    } else if (q.questionType === 'MATRIX') {
      if (!normalizeMatrixAnswerKey(q.answerKey)) {
        return `Please set a Matrix Match answer (A-p,q; B-r… or A–D) for Q${num} before saving.`;
      }
    } else if (q.questionType === 'PASSAGE') {
      if (!normalizeMultiAnswerKey(q.answerKey)) {
        return `Please select answer option(s) (A–D) for Passage Q${num} before saving.`;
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

export const PDF_LEGACY_POLYFILL_HEADER = [
  'if(typeof Promise.withResolvers!=="function"){Promise.withResolvers=function(){var res,rej,promise=new Promise(function(r,j){res=r;rej=j});return{promise:promise,resolve:res,reject:rej};};}',
  'if(typeof Array.prototype.toSpliced!=="function"){Object.defineProperty(Array.prototype,"toSpliced",{value:function(){var c=this.slice();c.splice.apply(c,arguments);return c;},writable:true,configurable:true});}',
  'if(typeof ArrayBuffer!=="undefined"&&typeof ArrayBuffer.prototype.transferToFixedLength!=="function"){Object.defineProperty(ArrayBuffer.prototype,"transferToFixedLength",{value:function(n){var len=n===undefined?this.byteLength:Math.max(0,n>>>0);var out=new ArrayBuffer(len);new Uint8Array(out).set(new Uint8Array(this,0,Math.min(len,this.byteLength)));return out;},writable:true,configurable:true});}',
  'if(typeof ArrayBuffer!=="undefined"&&typeof ArrayBuffer.prototype.transfer!=="function"){Object.defineProperty(ArrayBuffer.prototype,"transfer",{value:function(n){return this.transferToFixedLength(n);},writable:true,configurable:true});}',
  'if(typeof URL!=="undefined"&&typeof URL.parse!=="function"){URL.parse=function(u,b){try{return new URL(u,b);}catch(_e){return null;}};};',
].join('');

interface LegacyGlobalLike {
  Promise?: {
    new <T>(executor: (resolve: (v: T | PromiseLike<T>) => void, reject: (r?: unknown) => void) => void): Promise<T>;
    withResolvers?: <T>() => {
      promise: Promise<T>;
      resolve: (value: T | PromiseLike<T>) => void;
      reject: (reason?: unknown) => void;
    };
  };
  Array?: {
    prototype: {
      toSpliced?: (...args: unknown[]) => unknown[];
      slice: () => unknown[];
      splice: (...args: unknown[]) => unknown[];
    };
  };
  ArrayBuffer?: {
    new (length: number): ArrayBuffer;
    prototype: {
      transferToFixedLength?: (newByteLength?: number) => ArrayBuffer;
      transfer?: (newByteLength?: number) => ArrayBuffer;
    };
  };
  URL?: {
    new (url: string | URL, base?: string | URL): URL;
    parse?: (url: string | URL, base?: string | URL) => URL | null;
  };
}

/**
 * Polyfills APIs required by pdfjs-dist v6 on older browsers such as
 * Chrome 109 on Windows 7, Safari < 17.4, and Firefox < 121.
 */
export function installPdfLegacyPolyfills(target: LegacyGlobalLike = globalThis as unknown as LegacyGlobalLike): boolean {
  let installedAny = false;
  if (target.Promise && typeof target.Promise.withResolvers !== 'function') {
    const PromiseCtor = target.Promise;
    Object.defineProperty(PromiseCtor, 'withResolvers', {
      value: function withResolvers<T>() {
        let resolve!: (value: T | PromiseLike<T>) => void;
        let reject!: (reason?: unknown) => void;
        const promise = new PromiseCtor<T>((res, rej) => {
          resolve = res;
          reject = rej;
        });
        return { promise, resolve, reject };
      },
      writable: true,
      configurable: true,
    });
    installedAny = true;
  }
  if (target.Array?.prototype && typeof target.Array.prototype.toSpliced !== 'function') {
    Object.defineProperty(target.Array.prototype, 'toSpliced', {
      value: function toSpliced(this: unknown[], ...args: unknown[]) {
        const copy = this.slice();
        Array.prototype.splice.apply(copy, args as [number, number, ...unknown[]]);
        return copy;
      },
      writable: true,
      configurable: true,
    });
    installedAny = true;
  }
  if (target.ArrayBuffer?.prototype && typeof target.ArrayBuffer.prototype.transferToFixedLength !== 'function') {
    const BufferCtor = target.ArrayBuffer;
    Object.defineProperty(target.ArrayBuffer.prototype, 'transferToFixedLength', {
      value: function transferToFixedLength(this: ArrayBuffer, newByteLength?: number) {
        const len = newByteLength === undefined ? this.byteLength : Math.max(0, newByteLength >>> 0);
        const out = new BufferCtor(len);
        new Uint8Array(out).set(new Uint8Array(this, 0, Math.min(len, this.byteLength)));
        return out;
      },
      writable: true,
      configurable: true,
    });
    installedAny = true;
  }
  if (target.ArrayBuffer?.prototype && typeof target.ArrayBuffer.prototype.transfer !== 'function') {
    Object.defineProperty(target.ArrayBuffer.prototype, 'transfer', {
      value: function transfer(this: ArrayBuffer & { transferToFixedLength: (n?: number) => ArrayBuffer }, newByteLength?: number) {
        return this.transferToFixedLength(newByteLength);
      },
      writable: true,
      configurable: true,
    });
    installedAny = true;
  }
  if (target.URL && typeof target.URL.parse !== 'function') {
    const UrlCtor = target.URL;
    Object.defineProperty(UrlCtor, 'parse', {
      value: function parse(url: string | URL, base?: string | URL) {
        try {
          return new UrlCtor(url, base);
        } catch {
          return null;
        }
      },
      writable: true,
      configurable: true,
    });
    installedAny = true;
  }
  return installedAny;
}

const hadLegacyGapAtLoad =
  typeof Promise !== 'undefined' &&
  (typeof (Promise as unknown as { withResolvers?: unknown }).withResolvers !== 'function' ||
    typeof (Array.prototype as unknown as { toSpliced?: unknown }).toSpliced !== 'function' ||
    (typeof ArrayBuffer !== 'undefined' &&
      typeof (ArrayBuffer.prototype as unknown as { transferToFixedLength?: unknown }).transferToFixedLength !== 'function'));

let cachedLegacyWorkerUrlPromise: Promise<string> | null = null;

async function resolvePdfWorkerSrc(workerAssetUrl: string): Promise<string> {
  if (!hadLegacyGapAtLoad) return workerAssetUrl;
  if (!cachedLegacyWorkerUrlPromise) {
    cachedLegacyWorkerUrlPromise = (async () => {
      try {
        const resp = await fetch(workerAssetUrl);
        if (!resp.ok) return workerAssetUrl;
        const workerCode = await resp.text();
        const blob = new Blob([`${PDF_LEGACY_POLYFILL_HEADER}\n${workerCode}`], {
          type: 'text/javascript',
        });
        return URL.createObjectURL(blob);
      } catch {
        return workerAssetUrl;
      }
    })();
  }
  return cachedLegacyWorkerUrlPromise;
}

async function loadPdfJsLib() {
  installPdfLegacyPolyfills();
  const [pdfjs, workerMod] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = await resolvePdfWorkerSrc(workerMod.default);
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

export interface PdfTextItemBox {
  str: string;
  /** X coordinate from left edge in PDF viewport coordinates (top-left origin, px or pt) */
  x: number;
  /** Y coordinate from top edge in PDF viewport coordinates (top-left origin, px or pt) */
  y: number;
  width: number;
  height: number;
}

export interface PdfQuestionCropBox {
  /** Parsed printed question number when available */
  printedNumber: number;
  /** Crop region in the same coordinate space as pageWidth / pageHeight (top-left origin) */
  x: number;
  y: number;
  width: number;
  height: number;
  column: 0 | 1;
  /** Optional continuation region (e.g. options (b)(c)(d) overflowing to top of next column) */
  continuation?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  /** Auto-detected question type from section headers / question text */
  detectedType?: BulkQuestionMode;
  /** Auto-detected subject (e.g. Physics, Chemistry, Mathematics, Biology, Mental Ability, Other) */
  detectedSubject?: string;
  /** Optional section header label (e.g. "Matrix Match", "Integer Type") */
  sectionLabel?: string;
  /** Optional linked Passage / Direction label */
  passageLabel?: string;
  /** Optional shared passage crop region on the same page */
  passageBox?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  /** Extracted plain text inside the crop box for smart type/key classification */
  questionText?: string;
}

export interface DetectedPdfAnswerEntry {
  questionType: BulkQuestionMode;
  answerKey: string;
}

/**
 * Normalizes a short coaching-paper or answer-key column header into a canonical subject name.
 */
export function normalizePdfSubjectLabel(raw: string): string | null {
  const cleaned = String(raw || '')
    .replace(/[^a-zA-Z.&/\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
  if (!cleaned || cleaned.length > 32) return null;
  if (/^(?:PHY|PHYS|PHYSICS|PH)\.?$/.test(cleaned)) return 'Physics';
  if (/^(?:CHEM|CHEMISTRY|CH)\.?$/.test(cleaned)) return 'Chemistry';
  if (/^(?:MAT|MATH|MATHS|MATHEMATICS|MT)\.?$/.test(cleaned)) return 'Mathematics';
  if (/^(?:BIO|BIOLOGY|BOTANY|ZOOLOGY|BOT|ZOO|BI)\.?$/.test(cleaned)) return 'Biology';
  if (/^(?:M\.?\s*A\.?|MENTAL\s*ABILITY|REASONING|LOGICAL\s*REASONING|APTITUDE|MAT\s*\/\s*IQ|IQ)$/.test(cleaned)) {
    return 'Mental Ability';
  }
  if (/^(?:OTHER|OTHERS|G\.?\s*K\.?|GENERAL\s*KNOWLEDGE|GENERAL\s*AWARENESS|ENGLISH|ENG|EVS|CS|COMPUTER|SOCIAL\s*STUDIES|SST)$/.test(cleaned)) {
    return 'Other';
  }
  return null;
}

/**
 * Detects a standalone PCM/PCMB/Foundation subject section banner on a question page, such as:
 * - "PHYSICS"
 * - "PART - I : PHYSICS"
 * - "SECTION - B : CHEMISTRY"
 * - "SUBJECT: MATHEMATICS"
 * - "MENTAL ABILITY (MAT)"
 */
export function detectPdfSubjectHeaderFromText(line: string): string | null {
  const s = String(line || '').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 85) return null;
  // Reject question-like lines starting with "1." / "(a)" or ending with "?"
  if (/^(?:\d{1,3}\s*[.)]|\(?[a-dA-D][.)])/.test(s) || /\?$/.test(s)) return null;

  // Direct standalone label ("PHY", "PHYSICS", "CHEMISTRY", "MATHEMATICS", "BIOLOGY", "M.A.")
  const direct = normalizePdfSubjectLabel(s);
  if (direct) return direct;

  // Prefixed banner ("PART - A : PHYSICS", "SECTION II - CHEMISTRY", "SUBJECT: BIOLOGY")
  const bannerMatch = s.match(
    /^(?:(?:PART|SECTION|SEC|GROUP|SUBJECT|SUB)\s*[-–:\s]*(?:[IVX\d]+|[A-F])\s*[-–:.\s]+|(?:SUBJECT|SUB)\s*[-–:]\s*)([A-Za-z.\s/&]{2,30})(?:\s*\([^)]{0,24}\))?\s*(?:[-–:].{0,40})?$/i
  );
  if (bannerMatch) {
    return normalizePdfSubjectLabel(bannerMatch[1]);
  }

  // Trailing marks or parenthetical tag ("PHYSICS (25 Marks)", "CHEMISTRY (Q. 1 to 25)", "BIOLOGY - BOTANY")
  const headMatch = s.match(
    /^(PHYSICS|CHEMISTRY|MATHEMATICS|MATHS|BIOLOGY|BOTANY|ZOOLOGY|MENTAL\s+ABILITY|REASONING|GENERAL\s+KNOWLEDGE)\s*(?:\(|[-–:])/i
  );
  if (headMatch) {
    return normalizePdfSubjectLabel(headMatch[1]);
  }

  return null;
}

/**
 * Detects a JEE/NEET/coaching exam section header from a single line of PDF text.
 */
export function detectPdfSectionTypeFromText(line: string): { type: BulkQuestionMode; label: string } | null {
  const s = String(line || '').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 140) return null;
  if (/(?:MATRIX\s*[-–]?\s*MATCH|MATCH\s+THE\s+(?:COLUMN|FOLLOWING|LIST)|COLUMN\s*[-–]?\s*I\s+(?:WITH|AND)\s+COLUMN\s*[-–]?\s*II|LIST\s*[-–]?\s*I\s+(?:WITH|AND)\s+LIST\s*[-–]?\s*II)/i.test(s)) {
    return { type: 'MATRIX', label: 'Matrix Match' };
  }
  if (/(?:PARAGRAPH\s+FOR\s+QUESTION|LINKED\s+COMPREHENSION|COMPREHENSION\s*(?:[-–:\d]|TYPE|PASSAGE)|READ\s+THE\s+FOLLOWING\s+PASSAGE|^PASSAGE\s*[-–:\d]|^DIRECTIONS?\s*(?:\(|for|[-–:]))/i.test(s)) {
    return { type: 'PASSAGE', label: 'Passage' };
  }
  if (/(?:INTEGER\s*(?:VALUE|TYPE|ANSWER)|NUMERICAL\s*(?:VALUE|TYPE|ANSWER)|SINGLE\s*DIGIT\s*INTEGER|NON[\s-]*NEGATIVE\s*INTEGER|FILL\s+IN\s+THE\s+BLANK)/i.test(s)) {
    return { type: 'NUMERICAL', label: 'Integer / Numerical' };
  }
  if (/(?:ONE\s+OR\s+MORE\s+(?:THAN\s+ONE\s+)?(?:OPTIONS?\s+)?(?:IS|ARE\s+)?CORRECT|MORE\s+THAN\s+ONE\s+(?:OPTION|CORRECT)|MULTIPLE\s+(?:CHOICE|CORRECT|ANSWER)|MULTI\s*CORRECT)/i.test(s)) {
    return { type: 'MULTI_MCQ', label: 'Multiple MCQ' };
  }
  if (/(?:ONLY\s+ONE\s+(?:OPTION\s+)?(?:IS\s+)?CORRECT|ONE\s+OPTION\s+CORRECT|SINGLE\s+(?:CHOICE|CORRECT)|SINGLE\s+MCQ)/i.test(s)) {
    return { type: 'SINGLE_MCQ', label: 'Single MCQ' };
  }
  return null;
}

/**
 * Parses passage / direction range markers such as:
 * - "Paragraph for Question Nos. 16 to 18"
 * - "Comprehension - 1 (Q. 12 - 14)"
 * - "Direction : Below given are letter/number series..."
 */
export function parsePassageRangeLabel(line: string): { label: string; from?: number; to?: number } | null {
  const s = String(line || '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const isPassageHeader =
    /(?:PARAGRAPH\s+FOR\s+QUESTION|LINKED\s+COMPREHENSION|COMPREHENSION\s*(?:[-–:]?\s*\d|TYPE)|PASSAGE\s*[-–:]?\s*\d|^DIRECTIONS?\s*[:\-–(])/i.test(s);
  if (!isPassageHeader) return null;

  const rangeMatch = s.match(/(?:Q(?:uestion)?s?\.?\s*(?:Nos?\.?)?\s*)?(\d{1,3})\s*(?:to|[-–—&])\s*(\d{1,3})/i);
  if (rangeMatch) {
    const from = Number(rangeMatch[1]);
    const to = Number(rangeMatch[2]);
    if (from >= 1 && to >= from && to - from <= 12) {
      const prefix = /^direction/i.test(s) ? 'Direction' : /^comprehension/i.test(s) ? 'Passage' : 'Passage';
      return { label: `${prefix} (Q${from}–Q${to})`, from, to };
    }
  }
  const label = /^direction/i.test(s) ? 'Direction' : 'Passage';
  return { label };
}

/**
 * Classifies a single question's type using its extracted text and active section context.
 */
export function detectPdfQuestionTypeFromText(
  text: string,
  sectionType?: BulkQuestionMode | null,
  passageActive?: boolean
): BulkQuestionMode {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  // Explicit per-question Matrix Match indicators override section defaults
  if (
    /(?:MATCH\s+(?:THE\s+)?(?:COLUMN|LIST|FOLLOWING)|COLUMN\s*[-–]?\s*I\b.*COLUMN\s*[-–]?\s*II\b|LIST\s*[-–]?\s*I\b.*LIST\s*[-–]?\s*II\b)/i.test(s) ||
    (/\(\s*p\s*\)/i.test(s) && /\(\s*q\s*\)/i.test(s) && /\(\s*r\s*\)/i.test(s) && /\(\s*s\s*\)/i.test(s))
  ) {
    return 'MATRIX';
  }
  if (passageActive || sectionType === 'PASSAGE') {
    return 'PASSAGE';
  }
  if (sectionType === 'MATRIX') return 'MATRIX';
  if (sectionType === 'MULTI_MCQ') return 'MULTI_MCQ';
  if (sectionType === 'NUMERICAL') return 'NUMERICAL';

  // Without a section header, check whether options (a)/(b)/(c)/(d) exist
  const hasOptionA = /(?:^|\s)[(\[]\s*[Aa]\s*[)\]]|\bA\s*\)/.test(s);
  const hasOptionB = /(?:^|\s)[(\[]\s*[Bb]\s*[)\]]|\bB\s*\)/.test(s);
  const hasOptionC = /(?:^|\s)[(\[]\s*[Cc]\s*[)\]]|\bC\s*\)/.test(s);
  if (!hasOptionA && !hasOptionB && !hasOptionC && s.length > 25) {
    if (/(?:INTEGER|NUMERICAL|VALUE\s+OF|FIND\s+THE|CALCULATE|HOW\s+MANY|EQUAL\s+TO\s+_{2,}|_{3,})/i.test(s)) {
      return 'NUMERICAL';
    }
  }
  return 'SINGLE_MCQ';
}

interface TextLine {
  xMin: number;
  xMax: number;
  yTop: number;
  yBottom: number;
  text: string;
}

const QUESTION_MARKER_PATTERNS: RegExp[] = [
  // Q1. / Q.1 / Q 1 / Q-1 / Question 1
  /^(?:QUESTION|QUE|Q)\.?\s*[-:]?\s*(\d{1,3})\s*(?:[.):\-]|\s|$)/i,
  // (1) or [1]
  /^[\[(]\s*(\d{1,3})\s*[\])]\s+(?=\S)/,
  // 1. / 1) / 1: followed by space or question text (including blanks "_" and math symbols)
  /^(\d{1,3})\s*[.):]\s*(?=[A-Za-z_([{"'“₹$√∑∫Δπθ‘’\-–])/,
  // 1. or 1) standing alone at start of line (e.g. number token separated from question text)
  /^(\d{1,3})\s*[.)]$/,
];

function parseQuestionMarkerFromLine(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  // Never match decimal numbers like "2.5" or large years like "2024"
  if (/^\d+\.\d+/.test(trimmed)) return null;
  // Never match option markers
  if (/^\(?[A-Da-d][.)]\s*/.test(trimmed)) return null;
  // Never match section headers like "Section 1" or "Part 2"
  if (/^(?:SECTION|PART|CHAPTER|SET|PAGE|FIG|FIGURE|TABLE|EXAMPLE|SOL|SOLUTION|HINT|ANS|ANSWER|DIRECTION|DIRECTIONS|CONTACT|CONTANCT|TIME|DATE|MAX|CLASS|STUDENT|SCHOOL)\b/i.test(trimmed)) {
    return null;
  }

  for (const re of QUESTION_MARKER_PATTERNS) {
    const match = trimmed.match(re);
    if (!match) continue;
    const num = Number(match[1]);
    if (!Number.isInteger(num) || num < 1 || num > 300) continue;
    return num;
  }
  return null;
}

function groupItemsIntoLines(items: PdfTextItemBox[], yTolerance: number): TextLine[] {
  const cleaned = items
    .filter((it) => it && typeof it.str === 'string' && it.str.trim().length > 0)
    .map((it) => ({
      str: it.str,
      x: Number.isFinite(it.x) ? it.x : 0,
      y: Number.isFinite(it.y) ? it.y : 0,
      width: Math.max(0, Number.isFinite(it.width) ? it.width : 0),
      height: Math.max(6, Number.isFinite(it.height) ? it.height : 10),
    }))
    .sort((a, b) => a.y - b.y || a.x - b.x);

  const lines: Array<{ items: typeof cleaned; yMid: number }> = [];
  for (const it of cleaned) {
    const mid = it.y + it.height * 0.5;
    let bucket = lines.find((ln) => Math.abs(ln.yMid - mid) <= yTolerance);
    if (!bucket) {
      bucket = { items: [it], yMid: mid };
      lines.push(bucket);
    } else {
      bucket.items.push(it);
      bucket.yMid =
        bucket.items.reduce((sum, cur) => sum + cur.y + cur.height * 0.5, 0) / bucket.items.length;
    }
  }

  return lines
    .map((ln) => {
      ln.items.sort((a, b) => a.x - b.x);
      let text = '';
      let prevEnd = -Infinity;
      let xMin = Infinity;
      let xMax = -Infinity;
      let yTop = Infinity;
      let yBottom = -Infinity;
      for (const it of ln.items) {
        const gap = it.x - prevEnd;
        if (text && gap > Math.max(1.5, it.height * 0.16)) {
          text += ' ';
        }
        text += it.str;
        prevEnd = it.x + it.width;
        xMin = Math.min(xMin, it.x);
        xMax = Math.max(xMax, it.x + it.width);
        yTop = Math.min(yTop, it.y);
        yBottom = Math.max(yBottom, it.y + it.height);
      }
      return {
        xMin,
        xMax,
        yTop,
        yBottom,
        text: text.replace(/\s+/g, ' ').trim(),
      };
    })
    .filter((ln) => ln.text.length > 0)
    .sort((a, b) => a.yTop - b.yTop || a.xMin - b.xMin);
}

function findVerticalGutter(items: PdfTextItemBox[], pageWidth: number): number | null {
  if (pageWidth <= 0 || items.length < 12) return null;
  const nonEmpty = items.filter(
    (it) => it.str.trim().length > 0 && it.width < pageWidth * 0.48
  );
  if (nonEmpty.length < 12) return null;

  const leftEdge = pageWidth * 0.36;
  const rightEdge = pageWidth * 0.64;
  const leftCount = nonEmpty.filter((it) => it.x + it.width * 0.5 < leftEdge).length;
  const rightCount = nonEmpty.filter((it) => it.x + it.width * 0.5 > rightEdge).length;
  if (leftCount < 5 || rightCount < 5) return null;

  const bucketCount = 40;
  const bandStart = pageWidth * 0.38;
  const bandEnd = pageWidth * 0.62;
  const bandWidth = bandEnd - bandStart;
  const hits = new Array<number>(bucketCount).fill(0);

  for (const it of nonEmpty) {
    const x0 = it.x;
    const x1 = it.x + Math.max(2, it.width);
    if (x1 <= bandStart || x0 >= bandEnd) continue;
    const b0 = Math.max(0, Math.floor(((x0 - bandStart) / bandWidth) * bucketCount));
    const b1 = Math.min(bucketCount - 1, Math.floor(((x1 - bandStart) / bandWidth) * bucketCount));
    for (let b = b0; b <= b1; b += 1) hits[b] += 1;
  }

  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  const threshold = Math.max(0, Math.floor(nonEmpty.length * 0.01));

  for (let b = 0; b < bucketCount; b += 1) {
    if (hits[b] <= threshold) {
      if (curStart === -1) curStart = b;
      curLen += 1;
      if (curLen > bestLen) {
        bestLen = curLen;
        bestStart = curStart;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }

  if (bestLen < 2) return null;
  return bandStart + ((bestStart + bestLen * 0.5) / bucketCount) * bandWidth;
}

/**
 * Detects whether a PDF page uses a two-column exam layout by looking for
 * a clear vertical gutter near the horizontal center of the page.
 * Automatically ignores wide full-page headers (institute title, student name
 * lines, contact lines) on page 1 so two-column question papers split accurately.
 */
export function detectPdfPageColumns(
  items: PdfTextItemBox[],
  pageWidth: number
): number | null {
  if (pageWidth <= 0 || items.length < 12) return null;
  const direct = findVerticalGutter(items, pageWidth);
  if (direct !== null) return direct;

  // Retry ignoring the top header region (common on page 1 of exam papers)
  const maxY = Math.max(...items.map((it) => it.y + it.height));
  for (const skipFrac of [0.18, 0.25, 0.32]) {
    const minY = maxY * skipFrac;
    const body = items.filter((it) => it.y >= minY);
    const gutter = findVerticalGutter(body, pageWidth);
    if (gutter !== null) return gutter;
  }
  return null;
}

/**
 * Detects an answer-key sheet/table page (such as "1 B  2 B  3 C ... 50 C")
 * and returns a map of questionNumber -> { questionType, answerKey }.
 */
export function extractAnswerKeyTableFromTextItems(
  items: PdfTextItemBox[]
): {
  isAnswerKeyPage: boolean;
  keys: Map<number, DetectedPdfAnswerEntry>;
  subjects: Map<number, string>;
} {
  const keys = new Map<number, DetectedPdfAnswerEntry>();
  const subjects = new Map<number, string>();
  const nonEmpty = items
    .filter((it) => it && typeof it.str === 'string' && it.str.trim().length > 0)
    .map((it) => ({
      str: it.str.replace(/\s+/g, ' ').trim(),
      x: it.x,
      y: it.y,
      width: Math.max(0, it.width || 0),
      height: Math.max(6, it.height || 10),
    }));

  if (nonEmpty.length < 8) {
    return { isAnswerKeyPage: false, keys, subjects };
  }

  const hasAnswerKeyHeading = nonEmpty.some((it) =>
    /(?:ANSWER\s*KEY|ANSWERS\s*(?:&|AND)\s*SOLUTIONS|OFFICIAL\s*KEY)/i.test(it.str)
  );

  // Locate any subject column headers (e.g. "PHY", "CHEM", "MAT", "BIO", "M.A.", "Other")
  const subjectHeaders: Array<{ subject: string; xCenter: number; xLeft: number; yBottom: number }> = [];
  for (const it of nonEmpty) {
    const subj = normalizePdfSubjectLabel(it.str);
    if (!subj) continue;
    subjectHeaders.push({
      subject: subj,
      xCenter: it.x + it.width * 0.5,
      xLeft: it.x,
      yBottom: it.y + it.height,
    });
  }
  subjectHeaders.sort((a, b) => a.yBottom - b.yBottom || a.xLeft - b.xLeft);

  // Group headers into table header rows and pick the row with the most subject labels
  const headerRows: Array<typeof subjectHeaders> = [];
  for (const h of subjectHeaders) {
    const row = headerRows.find((r) => Math.abs(r[0].yBottom - h.yBottom) <= 18);
    if (row) row.push(h);
    else headerRows.push([h]);
  }
  const activeHeaderRow = headerRows.sort((a, b) => b.length - a.length)[0] || [];
  activeHeaderRow.sort((a, b) => a.xLeft - b.xLeft);

  const keyPositions = new Map<number, { x: number; y: number }>();

  // Pass 1: inline tokens like "10 B", "49. A", "12) C", "15-D", "18. A,C", "21. A-p,q; B-r; C-s; D-p", "25 4"
  const consumed = new Set<number>();
  for (let i = 0; i < nonEmpty.length; i += 1) {
    const cur = nonEmpty[i];
    const s = cur.str;

    // Matrix inline: "21. A-p,q; B-r; C-s; D-p" or "21 A-p, B-q, C-r, D-s"
    const matMatch = s.match(/^(\d{1,3})\s*[.):\-]?\s*([A-Da-d]\s*(?:->|→|:|-|=)\s*[p-tP-T].*)$/);
    if (matMatch && isMatrixGridFormat(matMatch[2])) {
      const qNum = Number(matMatch[1]);
      const normMat = formatMatrixAnswerKey(parseMatrixAnswerKey(matMatch[2]));
      if (qNum >= 1 && qNum <= 300 && normMat) {
        keys.set(qNum, { questionType: 'MATRIX', answerKey: normMat });
        keyPositions.set(qNum, { x: cur.x, y: cur.y });
        consumed.add(i);
        continue;
      }
    }

    const m = s.match(/^(\d{1,3})\s*[.):\-]?\s*[\[(]?\s*([A-Da-d])\s*[\])]?$/);
    if (m) {
      const qNum = Number(m[1]);
      if (qNum >= 1 && qNum <= 300) {
        keys.set(qNum, { questionType: 'SINGLE_MCQ', answerKey: m[2].toUpperCase() });
        keyPositions.set(qNum, { x: cur.x, y: cur.y });
        consumed.add(i);
      }
      continue;
    }
    const multi = s.match(/^(\d{1,3})\s*[.):\-]?\s*([A-Da-d](?:\s*[,+/]\s*[A-Da-d]){1,3})$/);
    if (multi) {
      const qNum = Number(multi[1]);
      const norm = normalizeMultiAnswerKey(multi[2]);
      if (qNum >= 1 && qNum <= 300 && norm) {
        keys.set(qNum, {
          questionType: norm.includes(',') ? 'MULTI_MCQ' : 'SINGLE_MCQ',
          answerKey: norm,
        });
        keyPositions.set(qNum, { x: cur.x, y: cur.y });
        consumed.add(i);
        continue;
      }
    }

    // Integer/Numerical inline (only when page has Answer Key heading or punctuation delimiter)
    const numAns = s.match(/^(\d{1,3})\s*[.):\-]\s*([+-]?(?:\d+\.?\d*|\.\d+))$/);
    if (numAns && hasAnswerKeyHeading) {
      const qNum = Number(numAns[1]);
      if (qNum >= 1 && qNum <= 300) {
        keys.set(qNum, { questionType: 'NUMERICAL', answerKey: numAns[2].replace(/^\+/, '') });
        keyPositions.set(qNum, { x: cur.x, y: cur.y });
        consumed.add(i);
      }
    }
  }

  // Pass 2: split column tokens on same Y row (e.g. "1" at x=131 and "B" / "A,C" / "4" / "A-p,q" at x=148)
  for (let i = 0; i < nonEmpty.length; i += 1) {
    if (consumed.has(i)) continue;
    const cur = nonEmpty[i];
    const numMatch = cur.str.match(/^(\d{1,3})[.):]?$/);
    if (!numMatch) continue;
    const qNum = Number(numMatch[1]);
    if (qNum < 1 || qNum > 300) continue;

    let bestIdx = -1;
    let bestDx = Infinity;
    let bestEntry: DetectedPdfAnswerEntry | null = null;
    for (let j = 0; j < nonEmpty.length; j += 1) {
      if (j === i || consumed.has(j)) continue;
      const cand = nonEmpty[j];
      const dy = Math.abs(cand.y + cand.height * 0.5 - (cur.y + cur.height * 0.5));
      if (dy > Math.max(8, cur.height * 0.8)) continue;
      const dx = cand.x - (cur.x + cur.width);
      if (dx < -4 || dx > Math.max(90, cur.height * 10)) continue;

      if (isMatrixGridFormat(cand.str)) {
        const normMat = formatMatrixAnswerKey(parseMatrixAnswerKey(cand.str));
        if (normMat && dx < bestDx) {
          bestDx = dx;
          bestIdx = j;
          bestEntry = { questionType: 'MATRIX', answerKey: normMat };
        }
      } else if (/^[(\[]?[A-Da-d][)\]]?$/.test(cand.str) && dx < bestDx) {
        const letter = cand.str.replace(/[^A-Da-d]/g, '').toUpperCase();
        bestDx = dx;
        bestIdx = j;
        bestEntry = { questionType: 'SINGLE_MCQ', answerKey: letter };
      } else if (/^[A-Da-d](?:\s*[,+/]\s*[A-Da-d]){1,3}$/.test(cand.str) && dx < bestDx) {
        const norm = normalizeMultiAnswerKey(cand.str);
        if (norm) {
          bestDx = dx;
          bestIdx = j;
          bestEntry = { questionType: norm.includes(',') ? 'MULTI_MCQ' : 'SINGLE_MCQ', answerKey: norm };
        }
      } else if (hasAnswerKeyHeading && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(cand.str) && dx < bestDx) {
        bestDx = dx;
        bestIdx = j;
        bestEntry = { questionType: 'NUMERICAL', answerKey: cand.str.replace(/^\+/, '') };
      }
    }
    if (bestIdx !== -1 && bestEntry) {
      keys.set(qNum, bestEntry);
      keyPositions.set(qNum, { x: cur.x, y: cur.y });
      consumed.add(i);
      consumed.add(bestIdx);
    }
  }

  // Assign subjects from column header row (works cleanly for tables like "PHY | CHEM | MAT | BIO | M.A. | Other")
  if (activeHeaderRow.length >= 2) {
    const headerRowY = Math.min(...activeHeaderRow.map((h) => h.yBottom));
    keyPositions.forEach((pos, qNum) => {
      if (pos.y < headerRowY - 6) return;
      let matchedSubject: string | null = null;
      for (let hIdx = 0; hIdx < activeHeaderRow.length; hIdx += 1) {
        const h = activeHeaderRow[hIdx];
        const prev = activeHeaderRow[hIdx - 1];
        const next = activeHeaderRow[hIdx + 1];
        const leftBound = prev ? prev.xLeft + (h.xLeft - prev.xLeft) * 0.55 : h.xLeft - 36;
        const rightBound = next ? h.xLeft + (next.xLeft - h.xLeft) * 0.55 : Infinity;
        if (pos.x >= leftBound && pos.x < rightBound) {
          matchedSubject = h.subject;
          break;
        }
      }
      if (!matchedSubject) {
        // Fallback: closest header left of or equal to token X
        const leftHeaders = activeHeaderRow.filter((h) => h.xLeft <= pos.x + 12);
        if (leftHeaders.length > 0) {
          matchedSubject = leftHeaders[leftHeaders.length - 1].subject;
        }
      }
      if (matchedSubject) subjects.set(qNum, matchedSubject);
    });
  }

  // Determine whether the page itself is an Answer Key sheet (and not a question paper)
  const longTextCount = nonEmpty.filter((it) => it.str.length >= 28 && !isMatrixGridFormat(it.str)).length;
  const isAnswerKeyPage =
    keys.size >= 5 &&
    (consumed.size >= nonEmpty.length * 0.45 || (hasAnswerKeyHeading && keys.size >= 8)) &&
    longTextCount <= 2;

  return { isAnswerKeyPage, keys, subjects };
}

/**
 * Splits a PDF page's text boxes (top-left origin) into ordered one-to-one
 * question crop rectangles (Q1, Q2, Q3, ...), supporting both single-column
 * and two-column exam papers, full-width page-1 headers, and cross-column
 * option continuations (e.g. Q11 (a) on left column, (b)(c)(d) on right column).
 */
export function detectQuestionCropsFromTextItems(
  items: PdfTextItemBox[],
  pageWidth: number,
  pageHeight: number,
  options?: {
    expectedStartNumber?: number;
    initialSubject?: string;
    paddingX?: number;
    paddingY?: number;
  }
): PdfQuestionCropBox[] {
  if (pageWidth <= 0 || pageHeight <= 0 || items.length === 0) return [];
  const validItems = items.filter((it) => it && typeof it.str === 'string' && it.str.trim().length > 0);
  if (validItems.length === 0) return [];

  // Never try to crop an Answer Key table page into fake questions
  const keyCheck = extractAnswerKeyTableFromTextItems(validItems);
  if (keyCheck.isAnswerKeyPage) return [];

  const avgHeight =
    validItems.reduce((sum, it) => sum + Math.max(6, Math.min(36, it.height || 10)), 0) / validItems.length;
  const yTolerance = Math.max(3, avgHeight * 0.45);
  const padX = options?.paddingX ?? Math.max(6, pageWidth * 0.008);
  const padY = options?.paddingY ?? Math.max(4, avgHeight * 0.3);

  const splitX = detectPdfPageColumns(validItems, pageWidth);

  // Exclude wide full-page header items (titles, "Student's Name : _______", etc.) when splitting columns
  const columnCandidateItems =
    splitX !== null
      ? validItems.filter((it) => it.width < pageWidth * 0.52)
      : validItems;

  const columns: Array<{ col: 0 | 1; x0: number; x1: number; colItems: PdfTextItemBox[] }> =
    splitX !== null
      ? [
          {
            col: 0,
            x0: 0,
            x1: splitX - 3,
            colItems: columnCandidateItems.filter((it) => it.x < splitX - 2 && it.x + it.width * 0.5 < splitX + 6),
          },
          {
            col: 1,
            x0: splitX + 3,
            x1: pageWidth,
            colItems: columnCandidateItems.filter((it) => it.x >= splitX - 4),
          },
        ]
      : [{ col: 0, x0: 0, x1: pageWidth, colItems: columnCandidateItems }];

  // Ignore top header region above the first genuine question number on column 0 (e.g. "Student's Name", "Contanct : 1) ___")
  let headerCutoffY = 0;
  if (splitX !== null) {
    const col0Lines = groupItemsIntoLines(columns[0].colItems, yTolerance);
    const col0Left = col0Lines.length > 0 ? Math.min(...col0Lines.map((l) => l.xMin)) : 0;
    const firstCol0Q = col0Lines.find(
      (ln) =>
        ln.xMin - col0Left <= Math.max(24, splitX * 0.14) &&
        parseQuestionMarkerFromLine(ln.text) !== null
    );
    if (firstCol0Q && firstCol0Q.yTop > pageHeight * 0.12) {
      headerCutoffY = Math.max(0, firstCol0Q.yTop - Math.max(padY * 1.4, avgHeight * 0.6));
    }
  }

  const rawCrops: PdfQuestionCropBox[] = [];
  let runningExpected = options?.expectedStartNumber ?? null;
  let runningSubject: string | null = options?.initialSubject || null;
  let col0LastCropIndex = -1;

  // Check full-width header/banner lines for an initial subject heading (e.g. "PART - I : PHYSICS")
  if (splitX !== null) {
    const wideHeaders = validItems
      .filter((it) => it.width >= pageWidth * 0.12 && it.y < pageHeight * 0.25)
      .sort((a, b) => a.y - b.y);
    for (const wh of wideHeaders) {
      const s = detectPdfSubjectHeaderFromText(wh.str);
      if (s) {
        runningSubject = s;
        break;
      }
    }
  }

  for (const colDef of columns) {
    const scopedItems =
      headerCutoffY > 0
        ? colDef.colItems.filter((it) => it.y >= headerCutoffY)
        : colDef.colItems;
    const lines = groupItemsIntoLines(scopedItems, yTolerance);
    if (lines.length === 0) continue;

    const colXMin = Math.max(colDef.x0, Math.min(...lines.map((l) => l.xMin)) - padX);
    const colXMax = Math.min(colDef.x1, Math.max(...lines.map((l) => l.xMax)) + padX);
    const colLeftAnchor = Math.min(...lines.map((l) => l.xMin));
    const indentTolerance = Math.max(24, (colDef.x1 - colDef.x0) * 0.14);

    const candidates: Array<{ lineIdx: number; num: number; yTop: number }> = [];
    for (let i = 0; i < lines.length; i += 1) {
      const ln = lines[i];
      if (ln.xMin - colLeftAnchor > indentTolerance) continue;
      if (ln.yTop > pageHeight * 0.94 && /^\d{1,3}$/.test(ln.text)) continue;
      const parsed = parseQuestionMarkerFromLine(ln.text);
      if (parsed === null) continue;
      candidates.push({ lineIdx: i, num: parsed, yTop: ln.yTop });
    }

    if (candidates.length === 0) continue;

    const accepted: Array<{ lineIdx: number; num: number; yTop: number }> = [];
    for (const cand of candidates) {
      if (accepted.length === 0) {
        if (runningExpected !== null && cand.num < runningExpected && cand.num <= 3 && runningExpected > 4) {
          continue;
        }
        accepted.push(cand);
        continue;
      }
      const prev = accepted[accepted.length - 1];
      if (cand.num > prev.num && cand.num - prev.num <= 5) {
        accepted.push(cand);
      } else if (cand.num === 1 && prev.num >= 5) {
        continue;
      }
    }

    if (accepted.length === 0) continue;

    // If column 1 begins with leftover continuation lines (e.g. "(b)(c)(d)" of Q11) above its first question number,
    // stitch that region seamlessly onto the last crop of column 0!
    if (colDef.col === 1 && col0LastCropIndex !== -1 && accepted[0].lineIdx > 0) {
      const contLines = lines.slice(0, accepted[0].lineIdx);
      const hasOptionLike = contLines.some((l) => /^\(?[a-dA-D][.)]/.test(l.text.trim()) || l.text.trim().length > 2);
      if (hasOptionLike) {
        const contLastBottom = Math.max(...contLines.map((l) => l.yBottom));
        const contGap = Math.max(0, accepted[0].yTop - contLastBottom);
        const contTop = Math.max(0, contLines[0].yTop - Math.min(padY, 6));
        const contBottom = Math.min(
          pageHeight,
          Math.min(accepted[0].yTop - 1, contLastBottom + Math.max(2, Math.min(padY, contGap * 0.55)))
        );
        if (contBottom - contTop >= avgHeight * 0.9) {
          rawCrops[col0LastCropIndex].continuation = {
            x: Math.max(0, colXMin),
            y: contTop,
            width: Math.max(20, Math.min(pageWidth - Math.max(0, colXMin), colXMax - Math.max(0, colXMin))),
            height: contBottom - contTop,
          };
        }
      }
    }

    const footerLines = lines.filter((l) => !(l.yTop > pageHeight * 0.94 && /^\d{1,3}$/.test(l.text)));
    const lastContentY = Math.min(
      pageHeight,
      Math.max(...(footerLines.length > 0 ? footerLines : lines).map((l) => l.yBottom))
    );

    let runningSectionType: BulkQuestionMode | null = null;
    let runningSectionLabel = '';
    let activePassage: { label: string; from?: number; to?: number; box?: { x: number; y: number; width: number; height: number } } | null = null;

    // Scan lines inside this column for subject headers, section headers, and passage / direction blocks
    const subjectAtLine = new Map<number, string>();
    const sectionAtLine = new Map<number, { type: BulkQuestionMode; label: string }>();
    const passageAtLine = new Map<number, { label: string; from?: number; to?: number }>();
    for (let i = 0; i < lines.length; i += 1) {
      const subj = detectPdfSubjectHeaderFromText(lines[i].text);
      if (subj) subjectAtLine.set(i, subj);
      const sec = detectPdfSectionTypeFromText(lines[i].text);
      if (sec) sectionAtLine.set(i, sec);
      const pRange = parsePassageRangeLabel(lines[i].text);
      if (pRange) passageAtLine.set(i, pRange);
    }

    for (let idx = 0; idx < accepted.length; idx += 1) {
      const cur = accepted[idx];
      const next = accepted[idx + 1];
      const prevEndIdx = idx === 0 ? 0 : accepted[idx - 1].lineIdx;

      // Apply any subject header, section header, or passage block sitting between the previous question and this question
      for (let li = prevEndIdx; li < cur.lineIdx; li += 1) {
        const subj = subjectAtLine.get(li);
        if (subj) {
          runningSubject = subj;
          // New subject resets active section type unless overridden right below
          runningSectionType = null;
          runningSectionLabel = '';
          activePassage = null;
        }
        const sec = sectionAtLine.get(li);
        if (sec && sec.type !== 'PASSAGE') {
          runningSectionType = sec.type;
          runningSectionLabel = sec.label;
          if (activePassage && activePassage.to === undefined) activePassage = null;
        }
        const pHdr = passageAtLine.get(li);
        if (pHdr) {
          const pLines = lines.slice(li, cur.lineIdx);
          const pLastBottom = pLines.length > 0 ? Math.max(...pLines.map((l) => l.yBottom)) : lines[li].yBottom;
          const pTop = Math.max(0, lines[li].yTop - Math.min(padY, 6));
          const pBottom = Math.min(pageHeight, Math.min(cur.yTop - 1, pLastBottom + Math.max(2, padY * 0.5)));
          activePassage = {
            ...pHdr,
            box:
              pBottom - pTop >= avgHeight * 0.9
                ? {
                    x: Math.max(0, colXMin),
                    y: pTop,
                    width: Math.max(20, Math.min(pageWidth - Math.max(0, colXMin), colXMax - Math.max(0, colXMin))),
                    height: pBottom - pTop,
                  }
                : undefined,
          };
        }
      }

      // Check if an active passage covers this question number
      let passageForQ: typeof activePassage = null;
      if (activePassage) {
        if (activePassage.from !== undefined && activePassage.to !== undefined) {
          if (cur.num >= activePassage.from && cur.num <= activePassage.to) {
            passageForQ = activePassage;
          } else if (cur.num > activePassage.to) {
            activePassage = null;
          }
        } else if (activePassage.label === 'Direction' && (idx === 0 || cur.num - (accepted[0]?.num ?? cur.num) <= 6)) {
          passageForQ = activePassage;
        }
      }

      // Exclude trailing subject headers / section headers / passage blocks that belong to the NEXT question from THIS question's crop
      let effectiveEndLineIdx = next ? next.lineIdx : footerLines.length;
      if (next) {
        for (let li = cur.lineIdx + 1; li < next.lineIdx; li += 1) {
          if (subjectAtLine.has(li) || sectionAtLine.has(li) || passageAtLine.has(li)) {
            effectiveEndLineIdx = li;
            break;
          }
        }
      }

      const curSlice = lines.slice(cur.lineIdx, Math.max(cur.lineIdx + 1, effectiveEndLineIdx));
      const curLastBottom = curSlice.length > 0
        ? Math.max(...curSlice.map((l) => l.yBottom))
        : lastContentY;
      const curText = curSlice.map((l) => l.text).join(' ');

      const boundaryYTop =
        next && effectiveEndLineIdx < next.lineIdx && lines[effectiveEndLineIdx]
          ? lines[effectiveEndLineIdx].yTop
          : next?.yTop;

      const cropTop = Math.max(0, cur.yTop - Math.min(padY, Math.max(4, avgHeight * 0.32)));
      let rawBottom: number;
      if (boundaryYTop !== undefined) {
        const gapToNext = boundaryYTop - curLastBottom;
        if (gapToNext > avgHeight * 1.15) {
          rawBottom = Math.max(curLastBottom + padY, boundaryYTop - Math.max(2, padY * 0.45));
        } else if (gapToNext > 0) {
          rawBottom = Math.min(boundaryYTop - 1, curLastBottom + Math.max(2, gapToNext * 0.55));
        } else {
          rawBottom = Math.max(cur.yTop + avgHeight * 1.5, boundaryYTop - 1);
        }
      } else {
        rawBottom = lastContentY + padY;
      }
      const cropBottom = Math.min(pageHeight, rawBottom);
      const cropHeight = cropBottom - cropTop;

      if (cropHeight < avgHeight * 1.2) continue;

      const detectedType = detectPdfQuestionTypeFromText(
        curText,
        runningSectionType,
        Boolean(passageForQ && passageForQ.label !== 'Direction')
      );

      rawCrops.push({
        printedNumber: cur.num,
        x: Math.max(0, colXMin),
        y: cropTop,
        width: Math.max(20, Math.min(pageWidth - Math.max(0, colXMin), colXMax - Math.max(0, colXMin))),
        height: cropHeight,
        column: colDef.col,
        detectedType,
        detectedSubject: runningSubject || undefined,
        sectionLabel: runningSectionLabel || undefined,
        passageLabel: passageForQ?.label,
        passageBox: passageForQ?.box,
        questionText: curText,
      });
      if (colDef.col === 0) col0LastCropIndex = rawCrops.length - 1;
      runningExpected = cur.num + 1;
    }
  }

  return rawCrops;
}

export interface DetectedPassageEntry {
  label: string;
  imageFile?: File;
  text?: string;
}

export interface SplitPdfQuestionsResult {
  files: File[];
  croppedQuestionCount: number;
  fallbackWholePages: number[];
  answerKeyPages: number[];
  blankPagesSkipped: number[];
  detectedAnswerKeys: Map<number, DetectedPdfAnswerEntry>;
  detectedTypes: Map<number, BulkQuestionMode>;
  detectedSubjects: Map<number, string>;
  detectedPassages: Map<number, DetectedPassageEntry>;
  sectionCounts: {
    single: number;
    multi: number;
    numerical: number;
    matrix: number;
    passage: number;
  };
  subjectCounts: Array<{ subject: string; count: number }>;
  totalPagesProcessed: number;
}

function isCanvasMostlyBlank(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  const sampleW = 64;
  const sampleH = 64;
  const tmp = document.createElement('canvas');
  tmp.width = sampleW;
  tmp.height = sampleH;
  const tctx = tmp.getContext('2d');
  if (!tctx) return false;
  tctx.drawImage(canvas, 0, 0, sampleW, sampleH);
  const { data } = tctx.getImageData(0, 0, sampleW, sampleH);
  let darkPixels = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) {
      darkPixels += 1;
      if (darkPixels > 4) return false;
    }
  }
  return true;
}

/**
 * Erases thin horizontal header lines or vertical column-divider lines that fall
 * inside the outer margin band of a cropped question image.
 */
function stripOuterBorderRules(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  if (width < 24 || height < 24) return;
  const imgData = ctx.getImageData(0, 0, width, height);
  const { data } = imgData;
  const isDark = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    return data[idx] < 160 && data[idx + 1] < 160 && data[idx + 2] < 160;
  };
  const clearPixel = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    data[idx] = 255;
    data[idx + 1] = 255;
    data[idx + 2] = 255;
    data[idx + 3] = 255;
  };

  let changed = false;
  const bandX = Math.min(18, Math.floor(width * 0.04));
  const bandY = Math.min(14, Math.floor(height * 0.12));

  // Horizontal rules in top / bottom outer band
  for (let y = 0; y < bandY; y += 1) {
    let dark = 0;
    for (let x = 0; x < width; x += 1) if (isDark(x, y)) dark += 1;
    if (dark / width > 0.55) {
      for (let x = 0; x < width; x += 1) clearPixel(x, y);
      changed = true;
    }
  }
  for (let y = height - bandY; y < height; y += 1) {
    let dark = 0;
    for (let x = 0; x < width; x += 1) if (isDark(x, y)) dark += 1;
    if (dark / width > 0.55) {
      for (let x = 0; x < width; x += 1) clearPixel(x, y);
      changed = true;
    }
  }

  // Vertical column-divider rules in left / right outer band
  for (let x = 0; x < bandX; x += 1) {
    let dark = 0;
    for (let y = 0; y < height; y += 1) if (isDark(x, y)) dark += 1;
    if (dark / height > 0.55) {
      for (let y = 0; y < height; y += 1) clearPixel(x, y);
      changed = true;
    }
  }
  for (let x = width - bandX; x < width; x += 1) {
    let dark = 0;
    for (let y = 0; y < height; y += 1) if (isDark(x, y)) dark += 1;
    if (dark / height > 0.55) {
      for (let y = 0; y < height; y += 1) clearPixel(x, y);
      changed = true;
    }
  }

  if (changed) {
    ctx.putImageData(imgData, 0, 0);
  }
}

/**
 * Trims excess pure-white vertical padding on a cropped question image while
 * preserving the left margin alignment across Q1, Q2, Q3... and leaving a
 * uniform crisp white pad around the text.
 */
function trimVerticalWhitespace(source: HTMLCanvasElement, padY = 10): HTMLCanvasElement {
  const ctx = source.getContext('2d');
  if (!ctx) return source;
  const { width, height } = source;
  if (width < 10 || height < 24) return source;
  const { data } = ctx.getImageData(0, 0, width, height);
  const rowHasInk = (y: number) => {
    const base = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const i = base + x * 4;
      if (data[i] < 242 || data[i + 1] < 242 || data[i + 2] < 242) return true;
    }
    return false;
  };
  let top = 0;
  while (top < height && !rowHasInk(top)) top += 1;
  if (top >= height) return source;
  let bottom = height - 1;
  while (bottom > top && !rowHasInk(bottom)) bottom -= 1;

  const outTop = Math.max(0, top - padY);
  const outBottom = Math.min(height - 1, bottom + padY);
  const outH = outBottom - outTop + 1;
  if (outH >= height - 4) return source;

  const out = document.createElement('canvas');
  out.width = width;
  out.height = outH;
  const octx = out.getContext('2d');
  if (!octx) return source;
  octx.fillStyle = '#FFFFFF';
  octx.fillRect(0, 0, width, outH);
  octx.drawImage(source, 0, outTop, width, outH, 0, 0, width, outH);
  return out;
}

/**
 * Renders selected PDF pages and crops individual one-to-one question images
 * named Q1.png, Q2.png, Q3.png... using the PDF text layer when available.
 * Automatically detects and parses Answer Key pages (like "1 B 2 C ... 50 C"),
 * stitches cross-column option continuations (e.g. Q11 (b)(c)(d)), strips stray
 * header/column rule lines, and skips completely blank trailing pages.
 */
export async function renderPdfQuestionsToImageFiles(
  file: File,
  pageNumbers: number[],
  options?: {
    scale?: number;
    maxWidth?: number;
    startNumber?: number;
    onProgress?: (done: number, total: number, message: string) => void;
  }
): Promise<SplitPdfQuestionsResult> {
  const pdfjs = await loadPdfJsLib();
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data });
  const pdfDoc = await loadingTask.promise;

  const scale = options?.scale ?? 3.0;
  const maxWidth = options?.maxWidth ?? 2200;
  const files: File[] = [];
  const fallbackWholePages: number[] = [];
  const answerKeyPages: number[] = [];
  const blankPagesSkipped: number[] = [];
  const detectedAnswerKeys = new Map<number, DetectedPdfAnswerEntry>();
  const detectedTypes = new Map<number, BulkQuestionMode>();
  const detectedSubjects = new Map<number, string>();
  const answerKeySubjects = new Map<number, string>();
  const detectedPassages = new Map<number, DetectedPassageEntry>();
  const sectionCounts = { single: 0, multi: 0, numerical: 0, matrix: 0, passage: 0 };
  const passageFileCache = new Map<string, File>();
  let croppedQuestionCount = 0;
  let nextQNumber = Math.max(1, options?.startNumber ?? 1);
  let lastPrintedNumber: number | undefined;
  let lastDetectedSubject: string | undefined;

  try {
    for (let i = 0; i < pageNumbers.length; i += 1) {
      const pageNum = pageNumbers[i];
      if (pageNum < 1 || pageNum > pdfDoc.numPages) continue;

      options?.onProgress?.(i, pageNumbers.length, `Scanning PDF page ${pageNum} of ${pageNumbers.length}...`);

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

      let mappedItems: PdfTextItemBox[] = [];
      let crops: PdfQuestionCropBox[] = [];
      try {
        const textContent = await page.getTextContent();
        for (const rawItem of textContent.items) {
          if (!rawItem || typeof rawItem !== 'object' || !('str' in rawItem)) continue;
          const item = rawItem as { str?: string; transform?: number[]; width?: number; height?: number };
          if (!item.str || !item.str.trim() || !Array.isArray(item.transform) || item.transform.length < 6) {
            continue;
          }
          const tx = pdfjs.Util.transform(viewport.transform, item.transform);
          const fontHeight = Math.max(6, Math.hypot(tx[2], tx[3]) || (item.height || 10) * effectiveScale);
          const itemWidth = Math.max(0, (item.width || 0) * effectiveScale);
          const x = tx[4];
          const y = tx[5] - fontHeight * 0.85;
          mappedItems.push({ str: item.str, x, y, width: itemWidth, height: fontHeight });
        }

        // Check if this page is an Answer Key table first!
        const keyResult = extractAnswerKeyTableFromTextItems(mappedItems);
        if (keyResult.isAnswerKeyPage) {
          answerKeyPages.push(pageNum);
          keyResult.keys.forEach((entry, qNum) => detectedAnswerKeys.set(qNum, entry));
          keyResult.subjects.forEach((subj, qNum) => answerKeySubjects.set(qNum, subj));
          options?.onProgress?.(
            i + 1,
            pageNumbers.length,
            `Detected ${keyResult.keys.size} answer key(s)${keyResult.subjects.size > 0 ? ' + subjects' : ''} on page ${pageNum}`
          );
          continue;
        }

        crops = detectQuestionCropsFromTextItems(mappedItems, canvas.width, canvas.height, {
          expectedStartNumber: lastPrintedNumber !== undefined ? lastPrintedNumber + 1 : undefined,
          initialSubject: lastDetectedSubject,
        });
      } catch {
        crops = [];
      }

      // Skip completely blank pages (e.g. trailing blank Page 4)
      if (mappedItems.length === 0 && isCanvasMostlyBlank(canvas)) {
        blankPagesSkipped.push(pageNum);
        options?.onProgress?.(i + 1, pageNumbers.length, `Skipped blank page ${pageNum}`);
        continue;
      }

      if (crops.length === 0) {
        fallbackWholePages.push(pageNum);
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png', 0.94));
        if (blob) {
          files.push(
            new File([blob], `Page_${pageNum}.png`, {
              type: 'image/png',
            })
          );
        }
      } else {
        for (const box of crops) {
          const sx = Math.max(0, Math.floor(box.x));
          const sy = Math.max(0, Math.floor(box.y));
          const sw = Math.max(1, Math.min(canvas.width - sx, Math.ceil(box.width)));
          const sh = Math.max(1, Math.min(canvas.height - sy, Math.ceil(box.height)));

          const outerPad = 10;
          let cw = sw + outerPad * 2;
          let ch = sh + outerPad * 2;
          let contDraw: { cx: number; cy: number; cw: number; ch: number } | null = null;
          if (box.continuation) {
            const cx = Math.max(0, Math.floor(box.continuation.x));
            const cy = Math.max(0, Math.floor(box.continuation.y));
            const ccw = Math.max(1, Math.min(canvas.width - cx, Math.ceil(box.continuation.width)));
            const cch = Math.max(1, Math.min(canvas.height - cy, Math.ceil(box.continuation.height)));
            cw = Math.max(cw, ccw + outerPad * 2);
            ch = sh + cch + outerPad * 2 + 4;
            contDraw = { cx, cy, cw: ccw, ch: cch };
          }

          const qCanvas = document.createElement('canvas');
          qCanvas.width = cw;
          qCanvas.height = ch;
          const qCtx = qCanvas.getContext('2d');
          if (!qCtx) continue;
          qCtx.fillStyle = '#FFFFFF';
          qCtx.fillRect(0, 0, qCanvas.width, qCanvas.height);
          qCtx.drawImage(canvas, sx, sy, sw, sh, outerPad, outerPad, sw, sh);
          if (contDraw) {
            qCtx.drawImage(
              canvas,
              contDraw.cx,
              contDraw.cy,
              contDraw.cw,
              contDraw.ch,
              outerPad,
              outerPad + sh + 4,
              contDraw.cw,
              contDraw.ch
            );
          }

          // Erase any header/column divider rule lines and tighten vertical whitespace cleanly
          stripOuterBorderRules(qCanvas);
          const cleanCanvas = trimVerticalWhitespace(qCanvas, 10);

          const blob = await new Promise<Blob | null>((resolve) => cleanCanvas.toBlob(resolve, 'image/png', 0.96));
          if (!blob) continue;

          const labelNum = box.printedNumber > 0 ? box.printedNumber : nextQNumber;
          const finalFileName =
            files.some((f) => f.name === `Q${labelNum}.png`) ? `Q${nextQNumber}.png` : `Q${labelNum}.png`;
          files.push(
            new File([blob], finalFileName, {
              type: 'image/png',
            })
          );

          // Record auto-detected question type & subject
          const qType = box.detectedType || 'SINGLE_MCQ';
          detectedTypes.set(labelNum, qType);
          if (box.detectedSubject) {
            detectedSubjects.set(labelNum, box.detectedSubject);
            lastDetectedSubject = box.detectedSubject;
          }
          if (qType === 'MULTI_MCQ') sectionCounts.multi += 1;
          else if (qType === 'NUMERICAL') sectionCounts.numerical += 1;
          else if (qType === 'MATRIX') sectionCounts.matrix += 1;
          else if (qType === 'PASSAGE') sectionCounts.passage += 1;
          else sectionCounts.single += 1;

          // Crop and attach shared Passage / Direction block image if present
          if (box.passageLabel && box.passageBox) {
            const pKey = `${pageNum}_${Math.round(box.passageBox.x)}_${Math.round(box.passageBox.y)}`;
            let pFile = passageFileCache.get(pKey);
            if (!pFile) {
              const px = Math.max(0, Math.floor(box.passageBox.x));
              const py = Math.max(0, Math.floor(box.passageBox.y));
              const pw = Math.max(1, Math.min(canvas.width - px, Math.ceil(box.passageBox.width)));
              const ph = Math.max(1, Math.min(canvas.height - py, Math.ceil(box.passageBox.height)));
              const pCanvas = document.createElement('canvas');
              pCanvas.width = pw + 16;
              pCanvas.height = ph + 16;
              const pCtx = pCanvas.getContext('2d');
              if (pCtx) {
                pCtx.fillStyle = '#FFFFFF';
                pCtx.fillRect(0, 0, pCanvas.width, pCanvas.height);
                pCtx.drawImage(canvas, px, py, pw, ph, 8, 8, pw, ph);
                stripOuterBorderRules(pCanvas);
                const cleanPassage = trimVerticalWhitespace(pCanvas, 8);
                const pBlob = await new Promise<Blob | null>((resolve) =>
                  cleanPassage.toBlob(resolve, 'image/png', 0.94)
                );
                if (pBlob) {
                  pFile = new File([pBlob], `Passage_${passageFileCache.size + 1}.png`, { type: 'image/png' });
                  passageFileCache.set(pKey, pFile);
                }
              }
            }
            detectedPassages.set(labelNum, {
              label: box.passageLabel,
              imageFile: pFile,
            });
          }

          croppedQuestionCount += 1;
          nextQNumber += 1;
          lastPrintedNumber = box.printedNumber;
        }
      }

      options?.onProgress?.(
        i + 1,
        pageNumbers.length,
        `Processed page ${pageNum} of ${pageNumbers.length} · Found ${croppedQuestionCount} question(s)`
      );
    }
  } finally {
    await loadingTask.destroy();
  }

  // Merge answer-key inferred types when a key explicitly reveals MATRIX, MULTI_MCQ, or NUMERICAL
  detectedAnswerKeys.forEach((entry, qNum) => {
    if (entry.questionType === 'MATRIX' || entry.questionType === 'MULTI_MCQ' || entry.questionType === 'NUMERICAL') {
      detectedTypes.set(qNum, entry.questionType);
    }
  });

  // Answer Key table column subjects (e.g. PHY | CHEM | MAT | BIO | M.A. | Other) are authoritative
  answerKeySubjects.forEach((subj, qNum) => {
    detectedSubjects.set(qNum, subj);
  });

  // Build ordered subject counts summary
  const subjectMap = new Map<string, number>();
  detectedSubjects.forEach((subj) => {
    subjectMap.set(subj, (subjectMap.get(subj) || 0) + 1);
  });
  const subjectCounts = sortSubjectNames(Array.from(subjectMap.keys())).map((subject) => ({
    subject,
    count: subjectMap.get(subject) || 0,
  }));

  return {
    files,
    croppedQuestionCount,
    fallbackWholePages,
    answerKeyPages,
    blankPagesSkipped,
    detectedAnswerKeys,
    detectedTypes,
    detectedSubjects,
    detectedPassages,
    sectionCounts,
    subjectCounts,
    totalPagesProcessed: pageNumbers.length,
  };
}

