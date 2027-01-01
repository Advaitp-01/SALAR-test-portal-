export type BulkQuestionMode = 'SINGLE_MCQ' | 'MULTI_MCQ' | 'NUMERICAL' | 'MATRIX' | 'PASSAGE';

export interface BulkImageDraft {
  id: string;
  file: File;
  fileName: string;
  previewUrl: string;
  questionType: BulkQuestionMode;
  answerKey: string;
  detectedBy?: 'DEFAULT' | 'PASTE' | 'AI';
  subject?: string;
  sectionLabel?: string;
  passageLabel?: string;
  passageFile?: File;
  passagePreviewUrl?: string;
  passageText?: string;
}

export const PDF_SUBJECT_ORDER = [
  'Physics',
  'Chemistry',
  'Mathematics',
  'Biology',
  'Mental Ability',
  'Other',
] as const;

export interface SubjectBadgeStyle {
  badge: string;
  chipActive: string;
  chipIdle: string;
  headerBg: string;
  headerText: string;
  dot: string;
}

const DEFAULT_SUBJECT_STYLE: SubjectBadgeStyle = {
  badge: 'bg-slate-100 text-slate-800 border-slate-300',
  chipActive: 'bg-slate-800 text-white border-slate-800',
  chipIdle: 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100',
  headerBg: 'bg-slate-100 border-slate-300',
  headerText: 'text-slate-800',
  dot: 'bg-slate-500',
};

export function getSubjectBadgeStyle(subject?: string): SubjectBadgeStyle {
  const key = String(subject || '').trim().toLowerCase();
  if (key.includes('phy')) {
    return {
      badge: 'bg-sky-50 text-sky-800 border-sky-200',
      chipActive: 'bg-sky-700 text-white border-sky-700',
      chipIdle: 'bg-sky-50 text-sky-800 border-sky-200 hover:bg-sky-100',
      headerBg: 'bg-sky-50 border-sky-200',
      headerText: 'text-sky-900',
      dot: 'bg-sky-600',
    };
  }
  if (key.includes('chem')) {
    return {
      badge: 'bg-orange-50 text-orange-800 border-orange-200',
      chipActive: 'bg-orange-700 text-white border-orange-700',
      chipIdle: 'bg-orange-50 text-orange-800 border-orange-200 hover:bg-orange-100',
      headerBg: 'bg-orange-50 border-orange-200',
      headerText: 'text-orange-900',
      dot: 'bg-orange-600',
    };
  }
  if (key.includes('math') || key === 'mat') {
    return {
      badge: 'bg-indigo-50 text-indigo-800 border-indigo-200',
      chipActive: 'bg-indigo-700 text-white border-indigo-700',
      chipIdle: 'bg-indigo-50 text-indigo-800 border-indigo-200 hover:bg-indigo-100',
      headerBg: 'bg-indigo-50 border-indigo-200',
      headerText: 'text-indigo-900',
      dot: 'bg-indigo-600',
    };
  }
  if (key.includes('bio') || key.includes('bot') || key.includes('zoo')) {
    return {
      badge: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      chipActive: 'bg-emerald-700 text-white border-emerald-700',
      chipIdle: 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100',
      headerBg: 'bg-emerald-50 border-emerald-200',
      headerText: 'text-emerald-900',
      dot: 'bg-emerald-600',
    };
  }
  if (key.includes('mental') || key.includes('reason') || key === 'm.a.' || key === 'ma' || key.includes('aptitude')) {
    return {
      badge: 'bg-rose-50 text-rose-800 border-rose-200',
      chipActive: 'bg-rose-700 text-white border-rose-700',
      chipIdle: 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100',
      headerBg: 'bg-rose-50 border-rose-200',
      headerText: 'text-rose-900',
      dot: 'bg-rose-600',
    };
  }
  return DEFAULT_SUBJECT_STYLE;
}

export function sortSubjectNames(names: string[]): string[] {
  const rank = (name: string) => {
    const idx = (PDF_SUBJECT_ORDER as readonly string[]).indexOf(name);
    return idx === -1 ? PDF_SUBJECT_ORDER.length + 1 : idx;
  };
  return [...names].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function summarizeSubjects<T extends { subject?: string }>(
  items: T[],
  fallbackSubject?: string
): Array<{ subject: string; count: number }> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const subj = (item.subject || fallbackSubject || '').trim();
    if (!subj) continue;
    counts.set(subj, (counts.get(subj) || 0) + 1);
  }
  return sortSubjectNames(Array.from(counts.keys())).map((subject) => ({
    subject,
    count: counts.get(subject) || 0,
  }));
}

export interface ParsedBulkAnswerEntry {
  questionType: BulkQuestionMode;
  answerKey: string;
}

export function sortImageFilesNaturally(files: File[]): File[] {
  return [...files].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  );
}

export function isValidImageFile(file: File): boolean {
  if (file.type && file.type.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name);
}

/**
 * Normalizes a multi-option string (e.g. "c, a", "AC", "A+C") into canonical sorted "A,C" format.
 */
export function normalizeMultiAnswerKey(raw: string): string {
  const order = ['A', 'B', 'C', 'D'];
  const picked = new Set<string>();
  for (const ch of raw.toUpperCase()) {
    if (order.includes(ch)) picked.add(ch);
  }
  return order.filter((ch) => picked.has(ch)).join(',');
}

/**
 * Toggles an option letter in a MULTI_MCQ comma-separated answer key.
 */
export function toggleMultiAnswerOption(current: string, letter: 'A' | 'B' | 'C' | 'D'): string {
  const order = ['A', 'B', 'C', 'D'];
  const picked = new Set(
    current
      .toUpperCase()
      .split(',')
      .map((s) => s.trim())
      .filter((s) => order.includes(s))
  );
  if (picked.has(letter)) {
    picked.delete(letter);
  } else {
    picked.add(letter);
  }
  return order.filter((ch) => picked.has(ch)).join(',');
}

/**
 * Sanitizes a numerical answer key (allows optional leading +/- and single decimal point).
 */
export function sanitizeNumericalInput(raw: string): string {
  const cleaned = raw.replace(/[^\d.+\-]/g, '');
  const signMatch = cleaned.match(/^[+\-]?/);
  const sign = signMatch ? signMatch[0] : '';
  const body = cleaned.slice(sign.length).replace(/[+\-]/g, '');
  const dotIdx = body.indexOf('.');
  if (dotIdx === -1) return `${sign}${body}`;
  return `${sign}${body.slice(0, dotIdx + 1)}${body.slice(dotIdx + 1).replace(/\./g, '')}`;
}

export const MATRIX_ROWS = ['A', 'B', 'C', 'D'] as const;
export const MATRIX_COLS = ['p', 'q', 'r', 's', 't'] as const;

export type MatrixRow = (typeof MATRIX_ROWS)[number];
export type MatrixCol = (typeof MATRIX_COLS)[number];

/**
 * Parses a Matrix Match answer string such as "A-p,q; B-r; C-s; D-p" or "A->p,r B->q"
 * into a normalized row->sorted-cols map.
 */
export function parseMatrixAnswerKey(raw: string): Record<MatrixRow, MatrixCol[]> {
  const result: Record<MatrixRow, MatrixCol[]> = { A: [], B: [], C: [], D: [] };
  const cleaned = String(raw || '').trim();
  if (!cleaned) return result;
  const pairRegex = /\(?\s*([A-Da-d])\s*\)?\s*(?:->|→|:|-|=)\s*\(?\s*([p-tP-T](?:\s*[,+/&]\s*[p-tP-T])*)\s*\)?/g;
  let m: RegExpExecArray | null;
  while ((m = pairRegex.exec(cleaned)) !== null) {
    const row = m[1].toUpperCase() as MatrixRow;
    const cols = m[2]
      .toLowerCase()
      .split(/[,+/&\s]+/)
      .filter((c): c is MatrixCol => (MATRIX_COLS as readonly string[]).includes(c));
    const existing = new Set<MatrixCol>(result[row]);
    cols.forEach((c) => existing.add(c));
    result[row] = MATRIX_COLS.filter((c) => existing.has(c));
  }
  return result;
}

/**
 * Formats a row->cols matrix map into canonical string "A-p,q; B-r; C-s; D-p".
 */
export function formatMatrixAnswerKey(map: Record<MatrixRow, MatrixCol[]>): string {
  const parts: string[] = [];
  for (const row of MATRIX_ROWS) {
    const cols = MATRIX_COLS.filter((c) => (map[row] || []).includes(c));
    if (cols.length > 0) parts.push(`${row}-${cols.join(',')}`);
  }
  return parts.join('; ');
}

export function normalizeMatrixAnswerKey(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/[-:→>]/.test(trimmed)) {
    return formatMatrixAnswerKey(parseMatrixAnswerKey(trimmed));
  }
  // MCQ-coded matrix match option (A-D)
  const single = normalizeMultiAnswerKey(trimmed).split(',')[0] || '';
  return single;
}

export function toggleMatrixCell(current: string, row: MatrixRow, col: MatrixCol): string {
  const map = parseMatrixAnswerKey(current);
  const set = new Set<MatrixCol>(map[row]);
  if (set.has(col)) set.delete(col);
  else set.add(col);
  map[row] = MATRIX_COLS.filter((c) => set.has(c));
  return formatMatrixAnswerKey(map);
}

export function isMatrixGridFormat(raw: string): boolean {
  return /[A-Da-d]\s*\)?\s*(?:->|→|:|-|=)\s*\(?\s*[p-tP-T]/.test(String(raw || ''));
}

export interface DetectAnswerOptions {
  mcqOnly?: boolean;
}

/**
 * Automatically detects whether a single answer key token is:
 * - NUMERICAL (e.g. "42", "-3.14", "0.5", "+12") unless options.mcqOnly is true
 * - MULTI_MCQ (e.g. "A,C", "AC", "A+B+D", "B/D")
 * - SINGLE_MCQ (e.g. "A", "B", "C", "D")
 */
export function detectAnswerTypeAndKey(
  rawValue: string,
  options?: DetectAnswerOptions
): ParsedBulkAnswerEntry | null {
  let cleaned = rawValue.trim();
  if (!cleaned) return null;

  // Strip surrounding brackets/parens and common trailing delimiters
  cleaned = cleaned.replace(/^[\[(]+|[\]),;\s]+$/g, '').trim();
  if (!cleaned) return null;

  // 0. Matrix match check (e.g. "A-p,q; B-r; C-s; D-p", "A->p, B->q, C->r, D->s")
  if (!options?.mcqOnly && isMatrixGridFormat(cleaned)) {
    const normalizedMatrix = formatMatrixAnswerKey(parseMatrixAnswerKey(cleaned));
    if (normalizedMatrix) {
      return {
        questionType: 'MATRIX',
        answerKey: normalizedMatrix,
      };
    }
  }

  // 1. Numerical check (integers, decimals, signed values) — skipped when mcqOnly is active
  if (!options?.mcqOnly && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(cleaned)) {
    const normalizedNum = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
    return {
      questionType: 'NUMERICAL',
      answerKey: normalizedNum.startsWith('.') ? `0${normalizedNum}` : normalizedNum,
    };
  }

  // 2. Option letter(s) check (A-D with optional separators , + / & space)
  const strippedSeparators = cleaned.replace(/[,+/&\s]+/g, '');
  if (/^[A-Da-d]{1,4}$/.test(strippedSeparators)) {
    const normalized = normalizeMultiAnswerKey(strippedSeparators);
    const parts = normalized.split(',').filter(Boolean);
    if (parts.length === 1) {
      return {
        questionType: 'SINGLE_MCQ',
        answerKey: parts[0],
      };
    }
    if (parts.length >= 2) {
      return {
        questionType: 'MULTI_MCQ',
        answerKey: parts.join(','),
      };
    }
  }

  return null;
}

/**
 * Parses quick answer keys pasted in mixed Single / Multiple / Numerical formats:
 * - Indexed punctuated pairs: "1. A, 2. A,C, 3. 42, 4. -3.5" or "(1) A (2) B" or "Q1: A  Q2: B+D"
 * - Space / tab / newline indexed pairs: "1 B 2 B 3 C 4 D ..." or "1 B\n2 C\n3 42"
 * - Multi-line / semicolon / pipe lists: "A\nA,C\n42\n-3.5" or "A; A,C; 42"
 * - Comma / space sequential lists: "A, AC, 42, B+D" or "A AC 42"
 * - Compact single-MCQ string: "ABCDA" (for multiple images)
 */
export function parseQuickAnswerKeys(
  raw: string,
  count: number,
  options?: DetectAnswerOptions
): Map<number, ParsedBulkAnswerEntry> {
  const result = new Map<number, ParsedBulkAnswerEntry>();
  const trimmed = raw.trim();
  if (!trimmed || count <= 0) return result;

  // 1. Indexed punctuated / Q-prefixed markers: "1. A", "2) A,C", "(3) B", "[4] C", "3: 42", "Q4- -3.5", "Q5 AC"
  const markerRegex =
    /(?:^|[\s,;|])(?:(?:q|qu|ques|question)\s*(\d{1,3})\s*(?:[.:)\-=]|\s+)|[([]?(\d{1,3})\s*[.:)\]\-=])\s*/gi;
  const markers: Array<{ idxNum: number; valueStart: number; markerStart: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = markerRegex.exec(trimmed)) !== null) {
    const numStr = match[1] || match[2];
    const idxNum = Number(numStr) - 1;
    markers.push({
      idxNum,
      markerStart: match.index,
      valueStart: match.index + match[0].length,
    });
  }

  if (markers.length > 0) {
    for (let i = 0; i < markers.length; i += 1) {
      const curr = markers[i];
      const nextStart = i + 1 < markers.length ? markers[i + 1].markerStart : trimmed.length;
      const rawSlice = trimmed.slice(curr.valueStart, nextStart).replace(/[,;|\s]+$/g, '').trim();
      const parsed = detectAnswerTypeAndKey(rawSlice, options);
      if (parsed && curr.idxNum >= 0 && curr.idxNum < count) {
        result.set(curr.idxNum, parsed);
      }
    }
    if (result.size > 0) return result;
  }

  // 2. Unpunctuated space / tab / newline indexed pairs: "1 B 2 B 3 C 4 D 5 A ..." or "1 A, C 2 B"
  let collapsedOptionSpaces = trimmed;
  for (let pass = 0; pass < 3; pass += 1) {
    collapsedOptionSpaces = collapsedOptionSpaces.replace(
      /\b([A-Da-d](?:[,+/&][A-Da-d])*)\s*([,+/&])\s*([A-Da-d])\b/gi,
      '$1$2$3'
    );
  }
  const tokens = collapsedOptionSpaces
    .split(/[\s;|]+/)
    .map((t) => t.replace(/[,;:]+$/g, '').trim())
    .filter(Boolean);

  if (tokens.length >= 2) {
    const cleanIdxToken = (tok: string) =>
      tok
        .replace(/^(?:question|ques|qu|q)\s*/i, '')
        .replace(/^[(\[]+|[).:\]\-=]+$/g, '');

    if (tokens.length === 2) {
      const idxRaw = cleanIdxToken(tokens[0]);
      if (/^\d{1,3}$/.test(idxRaw) && Number(idxRaw) === 1) {
        const singlePairParsed = detectAnswerTypeAndKey(tokens[1], { mcqOnly: true });
        if (singlePairParsed) {
          result.set(0, singlePairParsed);
          return result;
        }
      }
    }

    if (tokens.length >= 4) {
      const pairs: Array<{ idxNum: number; parsed: ParsedBulkAnswerEntry | null }> = [];
      for (let i = 0; i + 1 < tokens.length; i += 2) {
        const idxRaw = cleanIdxToken(tokens[i]);
        if (!/^\d{1,3}$/.test(idxRaw)) {
          pairs.length = 0;
          break;
        }
        const idxNum = Number(idxRaw);
        if (idxNum < 1 || idxNum > Math.max(count, 200)) {
          pairs.length = 0;
          break;
        }
        const valParsed = detectAnswerTypeAndKey(tokens[i + 1], { mcqOnly: false });
        if (!valParsed) {
          pairs.length = 0;
          break;
        }
        pairs.push({ idxNum, parsed: valParsed });
      }

      const indicesStrictlyAscending =
        pairs.length >= 2 &&
        pairs[0].idxNum <= 5 &&
        pairs.every((p, k) => k === 0 || p.idxNum > pairs[k - 1].idxNum);
      const hasMcqAnswers = pairs.some((p) => p.parsed && p.parsed.questionType !== 'NUMERICAL');
      const sequentialOneBased =
        pairs.length >= 2 &&
        pairs[0].idxNum === 1 &&
        pairs.every((p, k) => k === 0 || p.idxNum === pairs[k - 1].idxNum + 1);

      if (indicesStrictlyAscending && (hasMcqAnswers || sequentialOneBased)) {
        for (const pair of pairs) {
          if (pair.idxNum - 1 < count && pair.parsed) {
            if (options?.mcqOnly && pair.parsed.questionType === 'NUMERICAL') continue;
            result.set(pair.idxNum - 1, pair.parsed);
          }
        }
        if (result.size > 0) return result;
      }
    }
  }

  // 3. Multi-line, semicolon, or pipe separated (preserves commas inside "A,C")
  if (/[\n;|]/.test(trimmed)) {
    const chunks = trimmed
      .split(/[\n;|]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    chunks.slice(0, count).forEach((chunk, idx) => {
      const parsed = detectAnswerTypeAndKey(chunk, options);
      if (parsed) result.set(idx, parsed);
    });
    if (result.size > 0) return result;
  }

  // 4. Comma-separated sequential tokens ("A, AC, 42, -3.5, B+D")
  if (trimmed.includes(',')) {
    const chunks = trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    chunks.slice(0, count).forEach((chunk, idx) => {
      const parsed = detectAnswerTypeAndKey(chunk, options);
      if (parsed) result.set(idx, parsed);
    });
    if (result.size > 0) return result;
  }

  // 5. Whitespace-separated sequential tokens ("A AC 42 -3.5")
  if (/\s/.test(trimmed)) {
    const chunks = trimmed.split(/\s+/).filter(Boolean);
    chunks.slice(0, count).forEach((chunk, idx) => {
      const parsed = detectAnswerTypeAndKey(chunk, options);
      if (parsed) result.set(idx, parsed);
    });
    if (result.size > 0) return result;
  }

  // 6. Compact string ("ABCD" when multiple questions, or single token like "AC" / "42")
  if (count > 1 && /^[A-Da-d]{2,}$/.test(trimmed)) {
    trimmed
      .split('')
      .slice(0, count)
      .forEach((ch, idx) => {
        result.set(idx, { questionType: 'SINGLE_MCQ', answerKey: ch.toUpperCase() });
      });
    return result;
  }

  const singleParsed = detectAnswerTypeAndKey(trimmed, options);
  if (singleParsed) {
    result.set(0, singleParsed);
  }
  return result;
}

export function summarizeBulkDrafts(items: BulkImageDraft[]): {
  singleCount: number;
  multiCount: number;
  numericalCount: number;
  matrixCount: number;
  passageCount: number;
} {
  let singleCount = 0;
  let multiCount = 0;
  let numericalCount = 0;
  let matrixCount = 0;
  let passageCount = 0;
  for (const item of items) {
    if (item.questionType === 'MULTI_MCQ') multiCount += 1;
    else if (item.questionType === 'NUMERICAL') numericalCount += 1;
    else if (item.questionType === 'MATRIX') matrixCount += 1;
    else if (item.questionType === 'PASSAGE') passageCount += 1;
    else singleCount += 1;
  }
  return { singleCount, multiCount, numericalCount, matrixCount, passageCount };
}

/**
 * Validates that every bulk item has a valid answer key matching its questionType before cloud upload.
 */
export function validateBulkDrafts(items: BulkImageDraft[]): string | null {
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const num = i + 1;
    if (item.questionType === 'SINGLE_MCQ') {
      if (!['A', 'B', 'C', 'D'].includes(item.answerKey.trim().toUpperCase())) {
        return `Please choose a single answer option (A–D) for Q${num} (${item.fileName}).`;
      }
    } else if (item.questionType === 'MULTI_MCQ') {
      const norm = normalizeMultiAnswerKey(item.answerKey);
      if (!norm) {
        return `Please select at least 1 option (e.g. A,C) for Multiple Choice Q${num} (${item.fileName}).`;
      }
    } else if (item.questionType === 'NUMERICAL') {
      const val = item.answerKey.trim();
      if (!val || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(val)) {
        return `Please enter a valid numerical answer (e.g. 42 or -3.5) for Q${num} (${item.fileName}).`;
      }
    } else if (item.questionType === 'MATRIX') {
      const norm = normalizeMatrixAnswerKey(item.answerKey);
      if (!norm) {
        return `Please set Matrix Match answer (either grid A-p,q; B-r… or MCQ option A–D) for Q${num} (${item.fileName}).`;
      }
    } else if (item.questionType === 'PASSAGE') {
      const norm = normalizeMultiAnswerKey(item.answerKey);
      if (!norm) {
        return `Please select the answer option(s) (A–D) for Passage Q${num} (${item.fileName}).`;
      }
    }
  }
  return null;
}

/**
 * Resizes an image file to a clean JPEG/PNG base64 data payload for fast AI OCR key/type detection.
 */
export function fileToResizedDataUrl(file: File, maxDim = 1500): Promise<{ base64Data: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Unable to read ${file.name}`));
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) {
        reject(new Error(`Empty file ${file.name}`));
        return;
      }
      const img = new Image();
      img.onerror = () => {
        resolve({ base64Data: dataUrl, mimeType: file.type || 'image/png' });
      };
      img.onload = () => {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h || (w <= maxDim && h <= maxDim)) {
          resolve({ base64Data: dataUrl, mimeType: file.type || 'image/png' });
          return;
        }
        const scale = Math.min(maxDim / w, maxDim / h);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ base64Data: dataUrl, mimeType: file.type || 'image/png' });
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const outUrl = canvas.toDataURL('image/jpeg', 0.86);
        resolve({ base64Data: outUrl, mimeType: 'image/jpeg' });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}
