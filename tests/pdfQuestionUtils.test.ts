import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  detectPdfPageColumns,
  detectPdfQuestionTypeFromText,
  detectPdfSectionTypeFromText,
  detectPdfSubjectHeaderFromText,
  detectQuestionCropsFromTextItems,
  extractAnswerKeyTableFromTextItems,
  formatPdfBytes,
  installPdfLegacyPolyfills,
  isValidPdfFile,
  normalizeExtractedPdfQuestions,
  normalizePdfSubjectLabel,
  parsePageRangeSelection,
  parsePassageRangeLabel,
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

    const fakeArrayBufferCtor = class FakeArrayBuffer {
      constructor(length: number) {
        return new ArrayBuffer(length) as unknown as FakeArrayBuffer;
      }
    };
    const fakeGlobal = {
      Promise: fakePromise,
      Array: fakeArrayCtor,
      ArrayBuffer: fakeArrayBufferCtor,
      URL: fakeUrlCtor,
    } as unknown as NonNullable<Parameters<typeof installPdfLegacyPolyfills>[0]>;

    const installed = installPdfLegacyPolyfills(fakeGlobal);
    assert.equal(installed, true);
    assert.equal(typeof fakeGlobal.Promise?.withResolvers, 'function');
    assert.equal(typeof fakeGlobal.Array?.prototype.toSpliced, 'function');
    assert.equal(typeof fakeGlobal.ArrayBuffer?.prototype.transferToFixedLength, 'function');
    assert.equal(typeof fakeGlobal.ArrayBuffer?.prototype.transfer, 'function');
    assert.equal(typeof fakeGlobal.URL?.parse, 'function');

    const deferred = fakeGlobal.Promise!.withResolvers!<string>();
    deferred.resolve('ok');
    assert.equal(await (deferred.promise as unknown as { promise: Promise<string> }).promise, 'ok');

    const arr = ['a', 'b', 'c'] as unknown as { toSpliced: (s: number, d: number, i?: string) => string[] };
    Object.setPrototypeOf(arr, fakeGlobal.Array!.prototype);
    assert.deepEqual(arr.toSpliced(1, 1, 'x'), ['a', 'x', 'c']);

    const srcBuf = new Uint8Array([10, 20, 30, 40, 50]).buffer;
    const shrunk = fakeGlobal.ArrayBuffer!.prototype.transferToFixedLength!.call(srcBuf, 3);
    assert.deepEqual(Array.from(new Uint8Array(shrunk)), [10, 20, 30]);
    const grown = fakeGlobal.ArrayBuffer!.prototype.transferToFixedLength!.call(srcBuf, 7);
    assert.deepEqual(Array.from(new Uint8Array(grown)), [10, 20, 30, 40, 50, 0, 0]);

    assert.equal(fakeGlobal.URL!.parse!('not-a-url'), null);
    assert.ok(fakeGlobal.URL!.parse!('https://example.com') !== null);
    assert.ok(PDF_LEGACY_POLYFILL_HEADER.includes('Promise.withResolvers'));
    assert.ok(PDF_LEGACY_POLYFILL_HEADER.includes('toSpliced'));
    assert.ok(PDF_LEGACY_POLYFILL_HEADER.includes('transferToFixedLength'));
    // Second call is idempotent
    assert.equal(installPdfLegacyPolyfills(fakeGlobal), false);
  });

  it('detects answer key tables with inline and split-column pairs without flagging question pages', () => {
    const tableItems = [
      { str: 'PHY', x: 120, y: 120, width: 30, height: 10 },
      { str: 'CHEM', x: 180, y: 120, width: 36, height: 10 },
      { str: '1', x: 120, y: 140, width: 8, height: 10 },
      { str: 'B', x: 138, y: 140, width: 9, height: 10 },
      { str: '2', x: 120, y: 156, width: 8, height: 10 },
      { str: 'A', x: 138, y: 156, width: 9, height: 10 },
      { str: '3', x: 120, y: 172, width: 8, height: 10 },
      { str: 'C', x: 138, y: 172, width: 9, height: 10 },
      { str: '10 B', x: 180, y: 140, width: 26, height: 10 },
      { str: '49. A', x: 180, y: 156, width: 30, height: 10 },
      { str: '50) C', x: 180, y: 172, width: 30, height: 10 },
    ];
    const tableResult = extractAnswerKeyTableFromTextItems(tableItems);
    assert.equal(tableResult.isAnswerKeyPage, true);
    assert.deepEqual(tableResult.keys.get(1), { questionType: 'SINGLE_MCQ', answerKey: 'B' });
    assert.deepEqual(tableResult.keys.get(2), { questionType: 'SINGLE_MCQ', answerKey: 'A' });
    assert.deepEqual(tableResult.keys.get(3), { questionType: 'SINGLE_MCQ', answerKey: 'C' });
    assert.deepEqual(tableResult.keys.get(10), { questionType: 'SINGLE_MCQ', answerKey: 'B' });
    assert.deepEqual(tableResult.keys.get(49), { questionType: 'SINGLE_MCQ', answerKey: 'A' });
    assert.deepEqual(tableResult.keys.get(50), { questionType: 'SINGLE_MCQ', answerKey: 'C' });

    const questionPageItems = [
      { str: '1. The kinetic energy of a body of mass 2 kg moving with velocity 2 m/s is', x: 50, y: 100, width: 340, height: 12 },
      { str: '(a) 8 J (b) 4 J (c) 2 J (d) 16 J', x: 60, y: 120, width: 220, height: 11 },
      { str: '2. The wave speed in a stretched string depends on tension and linear density', x: 50, y: 160, width: 360, height: 12 },
      { str: '3. If the volume of a solid body is reduced to half by cutting it then density', x: 50, y: 200, width: 360, height: 12 },
      { str: '1 B', x: 50, y: 240, width: 20, height: 10 },
      { str: '2 A', x: 50, y: 256, width: 20, height: 10 },
      { str: '3 C', x: 50, y: 272, width: 20, height: 10 },
      { str: '4 D', x: 50, y: 288, width: 20, height: 10 },
      { str: '5 A', x: 50, y: 304, width: 20, height: 10 },
    ];
    assert.equal(extractAnswerKeyTableFromTextItems(questionPageItems).isAnswerKeyPage, false);
  });

  it('handles page-1 full-width header, Q11 cross-column continuation, and underscore starter stems', () => {
    const page1Items = [
      // Full-width header banner (should not hide gutter or become a question)
      { str: "Giri sir's GURUKUL CLASSES", x: 180, y: 40, width: 490, height: 22 },
      { str: "Student's Name : ___________________________", x: 60, y: 100, width: 720, height: 14 },
      { str: "School's Name : ____________________________", x: 60, y: 130, width: 720, height: 14 },
      { str: 'Contanct : 1) _____________ 2) _____________', x: 60, y: 160, width: 720, height: 14 },
      // Column 0
      { str: '10. In hydrogen peroxide, mass ratio of H to O is', x: 50, y: 240, width: 280, height: 12 },
      { str: '(a) 1 : 8  (b) 1 : 16', x: 60, y: 260, width: 160, height: 11 },
      { str: '(c) 8 : 1  (d) 16 : 1', x: 60, y: 276, width: 160, height: 11 },
      { str: '11. Cathode rays are', x: 50, y: 330, width: 150, height: 12 },
      { str: '(a) Deflected towards positive plate', x: 60, y: 352, width: 210, height: 11 },
      // Column 1 starts with Q11 continuation options before Q12
      { str: '(b) Deflected towards negative plate', x: 470, y: 240, width: 220, height: 11 },
      { str: '(c) Deflected towards either plate', x: 470, y: 258, width: 210, height: 11 },
      { str: '(d) Not deflected', x: 470, y: 276, width: 120, height: 11 },
      { str: '12. Statement - 1 : H2 is a non-polar covalent compound.', x: 460, y: 310, width: 320, height: 12 },
      { str: '(a) Both true  (b) Only 1  (c) Only 2  (d) Both false', x: 470, y: 332, width: 260, height: 11 },
      // Underscore-starter question
      { str: '13. _ _ fp_fpv_ _ vfpv_p', x: 460, y: 400, width: 190, height: 12 },
      { str: '(a) Vfppvf  (b) pvvfpf  (c) pfpfvp  (d) vvpffv', x: 470, y: 422, width: 260, height: 11 },
    ];

    const splitX = detectPdfPageColumns(page1Items, 892);
    assert.ok(splitX !== null && splitX > 360 && splitX < 470);

    const crops = detectQuestionCropsFromTextItems(page1Items, 892, 1260);
    assert.deepEqual(
      crops.map((c) => c.printedNumber),
      [10, 11, 12, 13]
    );
    const q11 = crops.find((c) => c.printedNumber === 11);
    assert.ok(q11?.continuation, 'Q11 should stitch spilled options (b)(c)(d) from top of column 2');
    assert.ok((q11?.continuation?.y ?? 0) < 250);
    assert.ok((q11?.continuation?.height ?? 0) > 35);
    assert.ok(crops[0].y > 190, 'Top full-width header must be excluded from Q10 crop');
  });

  it('detects section headers, Matrix Match, Integer/Numerical, Multi-MCQ, and Passage blocks', () => {
    assert.equal(detectPdfSectionTypeFromText('SECTION - I : Single Choice (Only one option correct)')?.type, 'SINGLE_MCQ');
    assert.equal(detectPdfSectionTypeFromText('SECTION - II : One or more than one correct')?.type, 'MULTI_MCQ');
    assert.equal(detectPdfSectionTypeFromText('SECTION - III : Integer Value Type')?.type, 'NUMERICAL');
    assert.equal(detectPdfSectionTypeFromText('SECTION - IV : Matrix Match Type')?.type, 'MATRIX');
    assert.equal(detectPdfSectionTypeFromText('Paragraph for Question Nos. 16 to 18')?.type, 'PASSAGE');

    assert.deepEqual(parsePassageRangeLabel('Paragraph for Question Nos. 16 to 18'), {
      label: 'Passage (Q16–Q18)',
      from: 16,
      to: 18,
    });

    assert.equal(
      detectPdfQuestionTypeFromText('Match Column-I with Column-II: (A) Speed (p) m/s (q) kg (r) N (s) J'),
      'MATRIX'
    );
    assert.equal(detectPdfQuestionTypeFromText('Find the integer value of k for which the series converges.', 'NUMERICAL'), 'NUMERICAL');
    assert.equal(detectPdfQuestionTypeFromText('Based on the passage, the velocity is (a) 2 (b) 4 (c) 6 (d) 8', null, true), 'PASSAGE');

    // Answer key page with mixed Single, Multi, Integer, and Matrix Match keys
    const mixedKeyItems = [
      { str: 'ANSWER KEY', x: 100, y: 40, width: 120, height: 14 },
      { str: '1. B', x: 80, y: 80, width: 40, height: 11 },
      { str: '2. A,C', x: 80, y: 100, width: 50, height: 11 },
      { str: '3. 4', x: 80, y: 120, width: 40, height: 11 },
      { str: '4. -3.5', x: 80, y: 140, width: 50, height: 11 },
      { str: '5. A-p,q; B-r; C-s; D-p', x: 80, y: 160, width: 150, height: 11 },
      { str: '6. D', x: 80, y: 180, width: 40, height: 11 },
      { str: '7. B,D', x: 80, y: 200, width: 50, height: 11 },
      { str: '8. 12', x: 80, y: 220, width: 40, height: 11 },
    ];
    const mixedRes = extractAnswerKeyTableFromTextItems(mixedKeyItems);
    assert.equal(mixedRes.isAnswerKeyPage, true);
    assert.deepEqual(mixedRes.keys.get(1), { questionType: 'SINGLE_MCQ', answerKey: 'B' });
    assert.deepEqual(mixedRes.keys.get(2), { questionType: 'MULTI_MCQ', answerKey: 'A,C' });
    assert.deepEqual(mixedRes.keys.get(3), { questionType: 'NUMERICAL', answerKey: '4' });
    assert.deepEqual(mixedRes.keys.get(4), { questionType: 'NUMERICAL', answerKey: '-3.5' });
    assert.deepEqual(mixedRes.keys.get(5), { questionType: 'MATRIX', answerKey: 'A-p,q; B-r; C-s; D-p' });

    // Passage block attached cleanly to Q16 & Q17 without bleeding into Q15
    const passageItems = [
      { str: '15. Previous standalone question', x: 50, y: 80, width: 220, height: 12 },
      { str: '(a) 1  (b) 2  (c) 3  (d) 4', x: 60, y: 102, width: 180, height: 11 },
      { str: 'Paragraph for Question Nos. 16 to 17', x: 50, y: 150, width: 260, height: 12 },
      { str: 'A particle moves with constant acceleration a = 2 m/s^2.', x: 50, y: 170, width: 340, height: 11 },
      { str: '16. Velocity after 4 seconds is', x: 50, y: 210, width: 220, height: 12 },
      { str: '(a) 4 m/s  (b) 8 m/s  (c) 12 m/s  (d) 16 m/s', x: 60, y: 232, width: 260, height: 11 },
      { str: '17. Match Column-I with Column-II (p) a (q) b (r) c (s) d', x: 50, y: 270, width: 360, height: 12 },
      { str: '(A) Speed (p) scalar', x: 60, y: 292, width: 150, height: 11 },
    ];
    const pCrops = detectQuestionCropsFromTextItems(passageItems, 800, 1000);
    assert.deepEqual(pCrops.map((c) => c.printedNumber), [15, 16, 17]);
    assert.equal(pCrops[0].detectedType, 'SINGLE_MCQ');
    assert.ok(pCrops[0].y + pCrops[0].height < 150, 'Q15 must end before the Passage header');
    assert.equal(pCrops[1].detectedType, 'PASSAGE');
    assert.equal(pCrops[1].passageLabel, 'Passage (Q16–Q17)');
    assert.ok(pCrops[1].passageBox && pCrops[1].passageBox.height > 20);
    assert.equal(pCrops[2].detectedType, 'MATRIX');
    assert.equal(pCrops[2].passageLabel, 'Passage (Q16–Q17)');
  });

  it('separates PCM, PCMB, Mental Ability, and Other from headers and Answer Key table columns', () => {
    assert.equal(normalizePdfSubjectLabel('PHY'), 'Physics');
    assert.equal(normalizePdfSubjectLabel('CHEM'), 'Chemistry');
    assert.equal(normalizePdfSubjectLabel('MAT'), 'Mathematics');
    assert.equal(normalizePdfSubjectLabel('BIO'), 'Biology');
    assert.equal(normalizePdfSubjectLabel('M.A.'), 'Mental Ability');
    assert.equal(normalizePdfSubjectLabel('Other'), 'Other');

    assert.equal(detectPdfSubjectHeaderFromText('PART - I : PHYSICS'), 'Physics');
    assert.equal(detectPdfSubjectHeaderFromText('SECTION - II : CHEMISTRY (25 Marks)'), 'Chemistry');
    assert.equal(detectPdfSubjectHeaderFromText('MATHEMATICS'), 'Mathematics');
    assert.equal(detectPdfSubjectHeaderFromText('BIOLOGY'), 'Biology');
    assert.equal(detectPdfSubjectHeaderFromText('1. Physics defines force as?'), null);

    // GPAT-style Answer Key table with 6 subject columns
    const keyTable = [
      { str: 'PHY', x: 80, y: 80, width: 28, height: 10 },
      { str: 'CHEM', x: 140, y: 80, width: 34, height: 10 },
      { str: 'MAT', x: 200, y: 80, width: 26, height: 10 },
      { str: 'BIO', x: 260, y: 80, width: 24, height: 10 },
      { str: 'M.A.', x: 320, y: 80, width: 28, height: 10 },
      { str: 'Other', x: 380, y: 80, width: 32, height: 10 },
      { str: '1', x: 80, y: 100, width: 8, height: 10 }, { str: 'B', x: 96, y: 100, width: 9, height: 10 },
      { str: '9', x: 140, y: 100, width: 8, height: 10 }, { str: 'A', x: 156, y: 100, width: 9, height: 10 },
      { str: '17', x: 200, y: 100, width: 12, height: 10 }, { str: 'C', x: 218, y: 100, width: 9, height: 10 },
      { str: '25', x: 260, y: 100, width: 12, height: 10 }, { str: 'D', x: 278, y: 100, width: 9, height: 10 },
      { str: '33', x: 320, y: 100, width: 12, height: 10 }, { str: 'B', x: 338, y: 100, width: 9, height: 10 },
      { str: '41', x: 380, y: 100, width: 12, height: 10 }, { str: 'A', x: 398, y: 100, width: 9, height: 10 },
    ];
    const parsedKey = extractAnswerKeyTableFromTextItems(keyTable);
    assert.equal(parsedKey.isAnswerKeyPage, true);
    assert.equal(parsedKey.subjects.get(1), 'Physics');
    assert.equal(parsedKey.subjects.get(9), 'Chemistry');
    assert.equal(parsedKey.subjects.get(17), 'Mathematics');
    assert.equal(parsedKey.subjects.get(25), 'Biology');
    assert.equal(parsedKey.subjects.get(33), 'Mental Ability');
    assert.equal(parsedKey.subjects.get(41), 'Other');

    // Question page with PHYSICS and CHEMISTRY banners
    const pcmItems = [
      { str: 'PART - I : PHYSICS', x: 50, y: 40, width: 180, height: 13 },
      { str: '1. SI unit of force is', x: 50, y: 70, width: 160, height: 12 },
      { str: '(a) N  (b) J  (c) W  (d) Pa', x: 60, y: 92, width: 180, height: 11 },
      { str: 'PART - II : CHEMISTRY', x: 50, y: 140, width: 190, height: 13 },
      { str: '2. Atomic number of carbon is', x: 50, y: 170, width: 200, height: 12 },
      { str: '(a) 4  (b) 6  (c) 8  (d) 12', x: 60, y: 192, width: 180, height: 11 },
    ];
    const pcmCrops = detectQuestionCropsFromTextItems(pcmItems, 800, 1000);
    assert.deepEqual(pcmCrops.map((c) => [c.printedNumber, c.detectedSubject]), [
      [1, 'Physics'],
      [2, 'Chemistry'],
    ]);
    assert.ok(pcmCrops[0].y + pcmCrops[0].height < 140, 'Q1 crop must exclude CHEMISTRY banner below it');
  });
});

