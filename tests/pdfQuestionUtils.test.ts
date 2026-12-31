import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatPdfBytes,
  isValidPdfFile,
  normalizeExtractedPdfQuestions,
  parsePageRangeSelection,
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
});
