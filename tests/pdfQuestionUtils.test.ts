import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  detectPdfPageColumns,
  detectQuestionCropsFromTextItems,
  formatPdfBytes,
  installPdfLegacyPolyfills,
  isValidPdfFile,
  normalizeExtractedPdfQuestions,
  parsePageRangeSelection,
  PDF_LEGACY_POLYFILL_HEADER,
  summarizePdfQuestionDrafts,
  validatePdfQuestionDrafts,
} from '../src/lib/pdfQuestionUtils.ts';

describe('pdfQuestionUtils', () => {
  it('validates PDF files by MIME type or extension', () => {
    assert.equal(isValidPdfFile({ type: 'application/pdf', name: 'paper.bin' }), true);
    assert.equal(isValidPdfFile({ type: '', name: 'GPAT_2026_Paper.PDF' }), true);
    assert.equal(isValidPdfFile({ type: 'image/png', name: 'q1.png' }), false);
  });

  it('parses page range selections cleanly and clamps bounds', () => {
    assert.deepEqual(parsePageRangeSelection('', 5), [1, 2, 3, 4, 5]);
    assert.deepEqual(parsePageRangeSelection('1-3, 5, 2, 99', 6), [1, 2, 3, 5]);
    assert.deepEqual(parsePageRangeSelection('4-2', 5), [2, 3, 4]);
    assert.deepEqual(parsePageRangeSelection('abc', 5), []);
  });

  it('normalizes extracted questions and blocks numerical when mcqOnly is true', () => {
    const raw = [
      {
        title: 'Kinematics Q1',
        questionText: 'Velocity is $v = u + at$. Find unit.',
        questionType: 'SINGLE_MCQ',
        options: [
          { id: 'A', text: 'm/s' },
          { id: 'B', text: 'm/s^2' },
          { id: 'C', text: 'kg' },
          { id: 'D', text: 'N' },
        ],
        correctAnswer: 'A',
      },
      {
        questionText: 'Choose all primes.',
        questionType: 'MULTI_MCQ',
        options: [
          { id: 'A', text: '2' },
          { id: 'B', text: '4' },
          { id: 'C', text: '5' },
          { id: 'D', text: '9' },
        ],
        correctAnswer: 'c, a',
      },
      {
        questionText: 'Find value of 6 * 7',
        questionType: 'NUMERICAL',
        options: [],
        correctAnswer: '42',
      },
    ];

    const mixed = normalizeExtractedPdfQuestions(raw, { mcqOnly: false, startNumber: 1, pageHint: 1 });
    assert.equal(mixed.length, 3);
    assert.equal(mixed[0].questionType, 'SINGLE_MCQ');
    assert.equal(mixed[0].answerKey, 'A');
    assert.equal(mixed[1].questionType, 'MULTI_MCQ');
    assert.equal(mixed[1].answerKey, 'A,C');
    assert.equal(mixed[2].questionType, 'NUMERICAL');
    assert.equal(mixed[2].answerKey, '42');
    assert.equal(mixed[2].options.length, 0);

    const mcqOnly = normalizeExtractedPdfQuestions(raw, { mcqOnly: true, startNumber: 1 });
    assert.equal(mcqOnly[2].questionType, 'SINGLE_MCQ');
    assert.equal(mcqOnly[2].answerKey, '');
    assert.equal(mcqOnly[2].options.length, 4);

    const summary = summarizePdfQuestionDrafts(mcqOnly);
    assert.equal(summary.singleCount, 2);
    assert.equal(summary.multiCount, 1);
    assert.equal(summary.numericalCount, 0);
    assert.equal(summary.missingKeyCount, 1);
  });

  it('validates answer keys before saving extracted PDF questions', () => {
    const missing = normalizeExtractedPdfQuestions(
      [{ questionText: 'Q text', questionType: 'SINGLE_MCQ', options: [{ id: 'A', text: '1' }], correctAnswer: '' }],
      { mcqOnly: true }
    );
    assert.match(validatePdfQuestionDrafts(missing) || '', /answer key/i);

    const valid = normalizeExtractedPdfQuestions(
      [{ questionText: 'Q text', questionType: 'SINGLE_MCQ', options: [{ id: 'A', text: '1' }], correctAnswer: 'B' }],
      { mcqOnly: true }
    );
    assert.equal(validatePdfQuestionDrafts(valid), null);
  });

  it('formats PDF file sizes cleanly', () => {
    assert.equal(formatPdfBytes(512), '512 B');
    assert.equal(formatPdfBytes(2048), '2.0 KB');
    assert.equal(formatPdfBytes(2 * 1024 * 1024), '2.00 MB');
  });

  it('splits single-column PDF text into ordered Q1, Q2, Q3 crop regions', () => {
    const items = [
      { str: '1. Find the derivative of x^2.', x: 60, y: 100, width: 220, height: 14 },
      { str: '(A) x  (B) 2x  (C) x^2  (D) 2', x: 70, y: 126, width: 210, height: 13 },
      { str: '2.5 m/s is the initial velocity.', x: 70, y: 148, width: 200, height: 13 },
      { str: '2. Unit of force is:', x: 60, y: 210, width: 160, height: 14 },
      { str: '(A) Joule  (B) Newton  (C) Watt  (D) Ohm', x: 70, y: 236, width: 250, height: 13 },
      { str: 'Q3. Value of pi is approximately:', x: 60, y: 310, width: 220, height: 14 },
      { str: '(A) 2.14  (B) 3.14  (C) 4.14  (D) 1.41', x: 70, y: 336, width: 240, height: 13 },
    ];
    assert.equal(detectPdfPageColumns(items, 800), null);
    const crops = detectQuestionCropsFromTextItems(items, 800, 1100);
    assert.deepEqual(
      crops.map((c) => c.printedNumber),
      [1, 2, 3]
    );
    assert.ok(crops[0].y < crops[1].y && crops[1].y < crops[2].y);
    // Ensure Q1 crop contains the "2.5 m/s" line without falsely splitting it
    assert.ok(crops[0].y + crops[0].height > 148);
  });

  it('detects two-column exam papers and returns Q1, Q2, Q3, Q4 in reading order', () => {
    const items = [
      // Left column
      { str: '1. Left top question stem', x: 50, y: 100, width: 210, height: 13 },
      { str: '(A) Opt1', x: 60, y: 124, width: 80, height: 12 },
      { str: '(B) Opt2', x: 180, y: 124, width: 80, height: 12 },
      { str: '(C) Opt3', x: 60, y: 144, width: 80, height: 12 },
      { str: '(D) Opt4', x: 180, y: 144, width: 80, height: 12 },
      { str: '2. Left bottom question stem', x: 50, y: 260, width: 220, height: 13 },
      { str: '(A) Opt1', x: 60, y: 284, width: 80, height: 12 },
      { str: '(B) Opt2', x: 180, y: 284, width: 80, height: 12 },
      { str: '(C) Opt3', x: 60, y: 304, width: 80, height: 12 },
      // Right column
      { str: '3. Right top question stem', x: 470, y: 100, width: 220, height: 13 },
      { str: '(A) Opt1', x: 480, y: 124, width: 80, height: 12 },
      { str: '(B) Opt2', x: 600, y: 124, width: 80, height: 12 },
      { str: '(C) Opt3', x: 480, y: 144, width: 80, height: 12 },
      { str: '(D) Opt4', x: 600, y: 144, width: 80, height: 12 },
      { str: '4. Right bottom question stem', x: 470, y: 260, width: 230, height: 13 },
      { str: '(A) Opt1', x: 480, y: 284, width: 80, height: 12 },
      { str: '(B) Opt2', x: 600, y: 284, width: 80, height: 12 },
      { str: '(C) Opt3', x: 480, y: 304, width: 80, height: 12 },
    ];
    const splitX = detectPdfPageColumns(items, 800);
    assert.ok(splitX !== null && splitX > 300 && splitX < 500);
    const crops = detectQuestionCropsFromTextItems(items, 800, 1100);
    assert.deepEqual(
      crops.map((c) => ({ n: c.printedNumber, col: c.column })),
      [
        { n: 1, col: 0 },
        { n: 2, col: 0 },
        { n: 3, col: 1 },
        { n: 4, col: 1 },
      ]
    );
  });

  it('returns empty crops for scanned/empty PDF text layers so whole-page fallback runs', () => {
    assert.deepEqual(detectQuestionCropsFromTextItems([], 800, 1100), []);
    assert.deepEqual(detectPdfPageColumns([], 800), null);
  });

  it('installs Promise.withResolvers, Array.prototype.toSpliced, and URL.parse polyfills for older browsers', async () => {
    const fakePromise = class FakePromise<T> {
      promise: Promise<T>;
      constructor(executor: (resolve: (v: T | PromiseLike<T>) => void, reject: (r?: unknown) => void) => void) {
        this.promise = new Promise<T>(executor);
      }
      then = undefined;
    };
    const fakeArrayCtor = { prototype: { slice: Array.prototype.slice, splice: Array.prototype.splice } };
    const fakeUrlCtor = class FakeUrl {
      raw: string;
      constructor(u: string | URL) {
        const s = String(u);
        if (!s.startsWith('http')) throw new Error('Invalid URL');
        this.raw = s;
      }
    };

    const fakeGlobal = {
      Promise: fakePromise,
      Array: fakeArrayCtor,
      URL: fakeUrlCtor,
    } as unknown as NonNullable<Parameters<typeof installPdfLegacyPolyfills>[0]>;

    const installed = installPdfLegacyPolyfills(fakeGlobal);
    assert.equal(installed, true);
    assert.equal(typeof fakeGlobal.Promise?.withResolvers, 'function');
    assert.equal(typeof fakeGlobal.Array?.prototype.toSpliced, 'function');
    assert.equal(typeof fakeGlobal.URL?.parse, 'function');

    const deferred = fakeGlobal.Promise!.withResolvers!<string>();
    deferred.resolve('ok');
    assert.equal(await (deferred.promise as unknown as { promise: Promise<string> }).promise, 'ok');

    const arr = ['a', 'b', 'c'] as unknown as { toSpliced: (s: number, d: number, i?: string) => string[] };
    Object.setPrototypeOf(arr, fakeGlobal.Array!.prototype);
    assert.deepEqual(arr.toSpliced(1, 1, 'x'), ['a', 'x', 'c']);
    assert.equal(fakeGlobal.URL!.parse!('not-a-url'), null);
    assert.ok(fakeGlobal.URL!.parse!('https://example.com') !== null);
    assert.ok(PDF_LEGACY_POLYFILL_HEADER.includes('Promise.withResolvers'));
    assert.ok(PDF_LEGACY_POLYFILL_HEADER.includes('toSpliced'));
    // Second call is idempotent
    assert.equal(installPdfLegacyPolyfills(fakeGlobal), false);
  });
});

