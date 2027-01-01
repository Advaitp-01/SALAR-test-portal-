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

export const PDF_LEGACY_POLYFILL_HEADER = [
  'if(typeof Promise.withResolvers!=="function"){Promise.withResolvers=function(){var res,rej,promise=new Promise(function(r,j){res=r;rej=j});return{promise:promise,resolve:res,reject:rej};};}',
  'if(typeof Array.prototype.toSpliced!=="function"){Object.defineProperty(Array.prototype,"toSpliced",{value:function(){var c=this.slice();c.splice.apply(c,arguments);return c;},writable:true,configurable:true});}',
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
    typeof (Array.prototype as unknown as { toSpliced?: unknown }).toSpliced !== 'function');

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
  // 1. / 1) / 1: followed by space or letter (avoids decimals like 2.5 or 1.00)
  /^(\d{1,3})\s*[.):]\s*(?=[A-Za-z([{"'“₹$√∑∫Δπθ])/,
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
  if (/^(?:SECTION|PART|CHAPTER|SET|PAGE|FIG|FIGURE|TABLE|EXAMPLE|SOL|SOLUTION|HINT|ANS|ANSWER)\b/i.test(trimmed)) {
    return null;
  }

  for (const re of QUESTION_MARKER_PATTERNS) {
    const match = trimmed.match(re);
    if (!match) continue;
    const num = Number(match[1]);
    if (!Number.isInteger(num) || num < 1 || num > 300) continue;
    // Extra guard for standalone integer followed by bare punctuation with very long non-question noise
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

/**
 * Detects whether a PDF page uses a two-column exam layout by looking for
 * a clear vertical gutter near the horizontal center of the page.
 * Returns the X coordinate of the column split, or null for single-column pages.
 */
export function detectPdfPageColumns(
  items: PdfTextItemBox[],
  pageWidth: number
): number | null {
  if (pageWidth <= 0 || items.length < 12) return null;
  const nonEmpty = items.filter((it) => it.str.trim().length > 0);
  if (nonEmpty.length < 12) return null;

  const leftEdge = pageWidth * 0.36;
  const rightEdge = pageWidth * 0.64;
  const leftCount = nonEmpty.filter((it) => it.x + it.width * 0.5 < leftEdge).length;
  const rightCount = nonEmpty.filter((it) => it.x + it.width * 0.5 > rightEdge).length;
  if (leftCount < 5 || rightCount < 5) return null;

  const bucketCount = 30;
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

  // Find the widest run of near-zero-density buckets in the middle band
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  const threshold = Math.max(0, Math.floor(nonEmpty.length * 0.008));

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

  // Require at least ~2% of page width as a clear vertical gutter
  if (bestLen < 2) return null;
  const gutterCenter = bandStart + ((bestStart + bestLen * 0.5) / bucketCount) * bandWidth;
  return gutterCenter;
}

/**
 * Splits a PDF page's text boxes (top-left origin) into ordered one-to-one
 * question crop rectangles (Q1, Q2, Q3, ...), supporting both single-column
 * and two-column exam papers.
 */
export function detectQuestionCropsFromTextItems(
  items: PdfTextItemBox[],
  pageWidth: number,
  pageHeight: number,
  options?: {
    expectedStartNumber?: number;
    paddingX?: number;
    paddingY?: number;
  }
): PdfQuestionCropBox[] {
  if (pageWidth <= 0 || pageHeight <= 0 || items.length === 0) return [];
  const validItems = items.filter((it) => it && typeof it.str === 'string' && it.str.trim().length > 0);
  if (validItems.length === 0) return [];

  const avgHeight =
    validItems.reduce((sum, it) => sum + Math.max(6, Math.min(36, it.height || 10)), 0) / validItems.length;
  const yTolerance = Math.max(3, avgHeight * 0.45);
  const padX = options?.paddingX ?? Math.max(6, pageWidth * 0.015);
  const padY = options?.paddingY ?? Math.max(6, avgHeight * 0.65);

  const splitX = detectPdfPageColumns(validItems, pageWidth);

  const columns: Array<{ col: 0 | 1; x0: number; x1: number; colItems: PdfTextItemBox[] }> =
    splitX !== null
      ? [
          {
            col: 0,
            x0: 0,
            x1: splitX,
            colItems: validItems.filter((it) => it.x + it.width * 0.35 < splitX),
          },
          {
            col: 1,
            x0: splitX,
            x1: pageWidth,
            colItems: validItems.filter((it) => it.x + it.width * 0.35 >= splitX),
          },
        ]
      : [{ col: 0, x0: 0, x1: pageWidth, colItems: validItems }];

  // Gather candidate marker lines per column
  const rawCrops: PdfQuestionCropBox[] = [];
  let runningExpected = options?.expectedStartNumber ?? null;

  for (const colDef of columns) {
    const lines = groupItemsIntoLines(colDef.colItems, yTolerance);
    if (lines.length === 0) continue;

    // Ignore very tiny header/footer lines if outside question flow
    const colXMin = Math.max(colDef.x0, Math.min(...lines.map((l) => l.xMin)) - padX);
    const colXMax = Math.min(colDef.x1, Math.max(...lines.map((l) => l.xMax)) + padX);
    const colLeftAnchor = Math.min(...lines.map((l) => l.xMin));
    const indentTolerance = Math.max(24, (colDef.x1 - colDef.x0) * 0.14);

    // Filter candidate question starts
    const candidates: Array<{ lineIdx: number; num: number; yTop: number }> = [];
    for (let i = 0; i < lines.length; i += 1) {
      const ln = lines[i];
      // Must start close to the column's left margin
      if (ln.xMin - colLeftAnchor > indentTolerance) continue;
      // Ignore pure bottom page-number lines (last 6% of page height with only digits)
      if (ln.yTop > pageHeight * 0.94 && /^\d{1,3}$/.test(ln.text)) continue;

      const parsed = parseQuestionMarkerFromLine(ln.text);
      if (parsed === null) continue;
      candidates.push({ lineIdx: i, num: parsed, yTop: ln.yTop });
    }

    if (candidates.length === 0) continue;

    // Keep strictly increasing question numbers to filter out false matches like
    // sub-bullet "1.", "2." statements inside a question body
    const accepted: Array<{ lineIdx: number; num: number; yTop: number }> = [];
    for (const cand of candidates) {
      if (accepted.length === 0) {
        if (runningExpected !== null && cand.num < runningExpected && cand.num <= 3 && runningExpected > 4) {
          // Probably a numbered statement inside a continued question from previous column/page
          continue;
        }
        accepted.push(cand);
        continue;
      }
      const prev = accepted[accepted.length - 1];
      if (cand.num > prev.num && cand.num - prev.num <= 5) {
        accepted.push(cand);
      } else if (cand.num === 1 && prev.num >= 5) {
        // Ignore a stray "1." list item inside Q6+
        continue;
      }
    }

    if (accepted.length === 0) continue;

    const lastContentY = Math.min(pageHeight, Math.max(...lines.map((l) => l.yBottom)));
    for (let idx = 0; idx < accepted.length; idx += 1) {
      const cur = accepted[idx];
      const next = accepted[idx + 1];
      const cropTop = Math.max(0, cur.yTop - padY);
      const rawBottom = next ? Math.max(cur.yTop + avgHeight * 2, next.yTop - padY * 0.6) : lastContentY + padY;
      const cropBottom = Math.min(pageHeight, rawBottom);
      const cropHeight = cropBottom - cropTop;

      if (cropHeight < avgHeight * 1.4) continue;

      rawCrops.push({
        printedNumber: cur.num,
        x: Math.max(0, colXMin),
        y: cropTop,
        width: Math.max(20, Math.min(pageWidth - Math.max(0, colXMin), colXMax - Math.max(0, colXMin))),
        height: cropHeight,
        column: colDef.col,
      });
      runningExpected = cur.num + 1;
    }
  }

  return rawCrops;
}

export interface SplitPdfQuestionsResult {
  files: File[];
  croppedQuestionCount: number;
  fallbackWholePages: number[];
  totalPagesProcessed: number;
}

/**
 * Renders selected PDF pages and crops individual one-to-one question images
 * named Q1.png, Q2.png, Q3.png... using the PDF text layer when available.
 * Pages without detectable question markers (e.g. scanned image PDFs) are
 * kept whole so no question is ever lost.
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

  const scale = options?.scale ?? 2.0;
  const maxWidth = options?.maxWidth ?? 1800;
  const files: File[] = [];
  const fallbackWholePages: number[] = [];
  let croppedQuestionCount = 0;
  let nextQNumber = Math.max(1, options?.startNumber ?? 1);
  let lastPrintedNumber: number | undefined;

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

      // Read text items and map PDF coordinates into canvas viewport pixels (top-left origin)
      let crops: PdfQuestionCropBox[] = [];
      try {
        const textContent = await page.getTextContent();
        const mappedItems: PdfTextItemBox[] = [];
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
          // tx[5] is baseline Y in canvas coords; top of glyphs sits roughly fontHeight above it
          const y = tx[5] - fontHeight * 0.85;
          mappedItems.push({ str: item.str, x, y, width: itemWidth, height: fontHeight });
        }

        crops = detectQuestionCropsFromTextItems(mappedItems, canvas.width, canvas.height, {
          expectedStartNumber: lastPrintedNumber !== undefined ? lastPrintedNumber + 1 : undefined,
        });
      } catch {
        crops = [];
      }

      if (crops.length === 0) {
        // Scanned or unstructured page: keep the full page safely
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

          const qCanvas = document.createElement('canvas');
          qCanvas.width = sw + 16;
          qCanvas.height = sh + 16;
          const qCtx = qCanvas.getContext('2d');
          if (!qCtx) continue;
          qCtx.fillStyle = '#FFFFFF';
          qCtx.fillRect(0, 0, qCanvas.width, qCanvas.height);
          qCtx.drawImage(canvas, sx, sy, sw, sh, 8, 8, sw, sh);

          const blob = await new Promise<Blob | null>((resolve) => qCanvas.toBlob(resolve, 'image/png', 0.95));
          if (!blob) continue;

          const labelNum = box.printedNumber > 0 ? box.printedNumber : nextQNumber;
          // Ensure unique sequential filename ordering even if a PDF restarts numbering on another section
          const finalFileName =
            files.some((f) => f.name === `Q${labelNum}.png`) ? `Q${nextQNumber}.png` : `Q${labelNum}.png`;
          files.push(
            new File([blob], finalFileName, {
              type: 'image/png',
            })
          );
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

  return {
    files,
    croppedQuestionCount,
    fallbackWholePages,
    totalPagesProcessed: pageNumbers.length,
  };
}

