import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectAnswerTypeAndKey,
  normalizeMultiAnswerKey,
  parseQuickAnswerKeys,
  sanitizeNumericalInput,
  summarizeBulkDrafts,
  summarizeSubjects,
  toggleMultiAnswerOption,
  validateBulkDrafts,
  type BulkImageDraft,
} from '../src/lib/bulkImageUtils';

function makeDraft(
  overrides: Partial<BulkImageDraft> & { questionType: BulkImageDraft['questionType']; answerKey: string }
): BulkImageDraft {
  return {
    id: 'test-1',
    file: {} as File,
    fileName: '1.png',
    previewUrl: 'blob:1',
    ...overrides,
  };
}

describe('bulkImageUtils — Single, Multiple & Numerical Key Detection', () => {
  it('classifies single option letters into SINGLE_MCQ', () => {
    assert.deepEqual(detectAnswerTypeAndKey('a'), { questionType: 'SINGLE_MCQ', answerKey: 'A' });
    assert.deepEqual(detectAnswerTypeAndKey(' (D) '), { questionType: 'SINGLE_MCQ', answerKey: 'D' });
  });

  it('classifies multiple option tokens into sorted MULTI_MCQ', () => {
    assert.deepEqual(detectAnswerTypeAndKey('c, a'), { questionType: 'MULTI_MCQ', answerKey: 'A,C' });
    assert.deepEqual(detectAnswerTypeAndKey('BD'), { questionType: 'MULTI_MCQ', answerKey: 'B,D' });
    assert.deepEqual(detectAnswerTypeAndKey('D+A+B'), {
      questionType: 'MULTI_MCQ',
      answerKey: 'A,B,D',
    });
    assert.equal(normalizeMultiAnswerKey('b / c / a'), 'A,B,C');
  });

  it('classifies integers, signed values, and decimals into NUMERICAL', () => {
    assert.deepEqual(detectAnswerTypeAndKey('42'), { questionType: 'NUMERICAL', answerKey: '42' });
    assert.deepEqual(detectAnswerTypeAndKey('-3.5'), {
      questionType: 'NUMERICAL',
      answerKey: '-3.5',
    });
    assert.deepEqual(detectAnswerTypeAndKey('+.25'), {
      questionType: 'NUMERICAL',
      answerKey: '0.25',
    });
  });

  it('parses mixed indexed answer keys cleanly across Single, Multi, and Numerical', () => {
    const parsed = parseQuickAnswerKeys('1. A, 2. A,C, 3. 42, 4. -3.5, 5. B+D', 5);
    assert.equal(parsed.size, 5);
    assert.deepEqual(parsed.get(0), { questionType: 'SINGLE_MCQ', answerKey: 'A' });
    assert.deepEqual(parsed.get(1), { questionType: 'MULTI_MCQ', answerKey: 'A,C' });
    assert.deepEqual(parsed.get(2), { questionType: 'NUMERICAL', answerKey: '42' });
    assert.deepEqual(parsed.get(3), { questionType: 'NUMERICAL', answerKey: '-3.5' });
    assert.deepEqual(parsed.get(4), { questionType: 'MULTI_MCQ', answerKey: 'B,D' });
  });

  it('parses Q-prefixed, multiline, semicolon, comma, and compact single-MCQ formats', () => {
    const qPrefixed = parseQuickAnswerKeys('Q1: B  Q2: A,D  Q3: 108', 3);
    assert.deepEqual(qPrefixed.get(0), { questionType: 'SINGLE_MCQ', answerKey: 'B' });
    assert.deepEqual(qPrefixed.get(1), { questionType: 'MULTI_MCQ', answerKey: 'A,D' });
    assert.deepEqual(qPrefixed.get(2), { questionType: 'NUMERICAL', answerKey: '108' });

    const multiline = parseQuickAnswerKeys('C\nA,B,D\n-12.5', 3);
    assert.deepEqual(multiline.get(0), { questionType: 'SINGLE_MCQ', answerKey: 'C' });
    assert.deepEqual(multiline.get(1), { questionType: 'MULTI_MCQ', answerKey: 'A,B,D' });
    assert.deepEqual(multiline.get(2), { questionType: 'NUMERICAL', answerKey: '-12.5' });

    const semicolon = parseQuickAnswerKeys('A; B,C; 0.75', 3);
    assert.deepEqual(semicolon.get(0), { questionType: 'SINGLE_MCQ', answerKey: 'A' });
    assert.deepEqual(semicolon.get(1), { questionType: 'MULTI_MCQ', answerKey: 'B,C' });
    assert.deepEqual(semicolon.get(2), { questionType: 'NUMERICAL', answerKey: '0.75' });

    const commaSeq = parseQuickAnswerKeys('A, AC, 42, BD', 4);
    assert.deepEqual(commaSeq.get(0), { questionType: 'SINGLE_MCQ', answerKey: 'A' });
    assert.deepEqual(commaSeq.get(1), { questionType: 'MULTI_MCQ', answerKey: 'A,C' });
    assert.deepEqual(commaSeq.get(2), { questionType: 'NUMERICAL', answerKey: '42' });
    assert.deepEqual(commaSeq.get(3), { questionType: 'MULTI_MCQ', answerKey: 'B,D' });

    const compact = parseQuickAnswerKeys('ABCDA', 5);
    assert.equal(compact.size, 5);
    assert.deepEqual(compact.get(4), { questionType: 'SINGLE_MCQ', answerKey: 'A' });
  });

  it('parses unpunctuated space/tab/newline MCQ pairs and ignores trailing orphan digits', () => {
    const userPaste = '1 B 2 B 3 C 4 D 5 A 6 B 7 A 8 A 9 A 10 B 11 A 12 B 13 A 14 C 1';
    const parsed = parseQuickAnswerKeys(userPaste, 50);
    assert.equal(parsed.size, 14);
    assert.deepEqual(parsed.get(0), { questionType: 'SINGLE_MCQ', answerKey: 'B' });
    assert.deepEqual(parsed.get(1), { questionType: 'SINGLE_MCQ', answerKey: 'B' });
    assert.deepEqual(parsed.get(2), { questionType: 'SINGLE_MCQ', answerKey: 'C' });
    assert.deepEqual(parsed.get(3), { questionType: 'SINGLE_MCQ', answerKey: 'D' });
    assert.deepEqual(parsed.get(13), { questionType: 'SINGLE_MCQ', answerKey: 'C' });
    assert.equal(
      Array.from(parsed.values()).filter((v) => v.questionType === 'NUMERICAL').length,
      0
    );

    const singlePair = parseQuickAnswerKeys('1 B', 5);
    assert.equal(singlePair.size, 1);
    assert.deepEqual(singlePair.get(0), { questionType: 'SINGLE_MCQ', answerKey: 'B' });

    const spacedMulti = parseQuickAnswerKeys('1 A, C 2 B 3 B+D', 5);
    assert.equal(spacedMulti.size, 3);
    assert.deepEqual(spacedMulti.get(0), { questionType: 'MULTI_MCQ', answerKey: 'A,C' });
    assert.deepEqual(spacedMulti.get(1), { questionType: 'SINGLE_MCQ', answerKey: 'B' });
    assert.deepEqual(spacedMulti.get(2), { questionType: 'MULTI_MCQ', answerKey: 'B,D' });

    const tabular = parseQuickAnswerKeys('1\tA\n2\tB\n3\tA,C', 5);
    assert.equal(tabular.size, 3);
    assert.deepEqual(tabular.get(0), { questionType: 'SINGLE_MCQ', answerKey: 'A' });
    assert.deepEqual(tabular.get(1), { questionType: 'SINGLE_MCQ', answerKey: 'B' });
    assert.deepEqual(tabular.get(2), { questionType: 'MULTI_MCQ', answerKey: 'A,C' });

    const parensAndBrackets = parseQuickAnswerKeys('(1) B (2) C [3] D [4] A', 4);
    assert.equal(parensAndBrackets.size, 4);
    assert.deepEqual(parensAndBrackets.get(0), { questionType: 'SINGLE_MCQ', answerKey: 'B' });
    assert.deepEqual(parensAndBrackets.get(3), { questionType: 'SINGLE_MCQ', answerKey: 'A' });
  });

  it('keeps flat & indexed numericals working when mcqOnly is false, and blocks them when mcqOnly is true', () => {
    const flatNums = parseQuickAnswerKeys('42 15 8 10', 4);
    assert.equal(flatNums.size, 4);
    assert.deepEqual(flatNums.get(0), { questionType: 'NUMERICAL', answerKey: '42' });
    assert.deepEqual(flatNums.get(3), { questionType: 'NUMERICAL', answerKey: '10' });

    const seqNums = parseQuickAnswerKeys('1 2 3 4', 4);
    assert.equal(seqNums.size, 4);
    assert.equal(seqNums.get(0)?.questionType, 'NUMERICAL');

    const indexedNums = parseQuickAnswerKeys('1 42 2 15 3 8', 3);
    assert.equal(indexedNums.size, 3);
    assert.deepEqual(indexedNums.get(0), { questionType: 'NUMERICAL', answerKey: '42' });
    assert.deepEqual(indexedNums.get(2), { questionType: 'NUMERICAL', answerKey: '8' });

    assert.equal(detectAnswerTypeAndKey('42', { mcqOnly: true }), null);
    assert.deepEqual(detectAnswerTypeAndKey('B', { mcqOnly: true }), {
      questionType: 'SINGLE_MCQ',
      answerKey: 'B',
    });

    const mcqOnlyMixed = parseQuickAnswerKeys('1. A, 2. A,C, 3. 42, 4. -3.5', 4, { mcqOnly: true });
    assert.equal(mcqOnlyMixed.size, 2);
    assert.deepEqual(mcqOnlyMixed.get(0), { questionType: 'SINGLE_MCQ', answerKey: 'A' });
    assert.deepEqual(mcqOnlyMixed.get(1), { questionType: 'MULTI_MCQ', answerKey: 'A,C' });

    const mcqOnlyFlatNums = parseQuickAnswerKeys('42 15 8 10', 4, { mcqOnly: true });
    assert.equal(mcqOnlyFlatNums.size, 0);
  });

  it('toggles multi options in canonical A-D order and sanitizes numerical typing', () => {
    let key = '';
    key = toggleMultiAnswerOption(key, 'C');
    key = toggleMultiAnswerOption(key, 'A');
    assert.equal(key, 'A,C');
    key = toggleMultiAnswerOption(key, 'C');
    assert.equal(key, 'A');

    assert.equal(sanitizeNumericalInput('-12..5a6'), '-12.56');
    assert.equal(sanitizeNumericalInput('4-2.5'), '42.5');
  });

  it('summarizes and validates mixed bulk drafts before upload', () => {
    const validBatch: BulkImageDraft[] = [
      makeDraft({ id: '1', fileName: '1.png', questionType: 'SINGLE_MCQ', answerKey: 'B' }),
      makeDraft({ id: '2', fileName: '2.png', questionType: 'MULTI_MCQ', answerKey: 'A,C' }),
      makeDraft({ id: '3', fileName: '3.png', questionType: 'NUMERICAL', answerKey: '-3.5' }),
      makeDraft({ id: '4', fileName: '4.png', questionType: 'MATRIX', answerKey: 'A-p,q; B-r; C-s; D-p' }),
      makeDraft({ id: '5', fileName: '5.png', questionType: 'PASSAGE', answerKey: 'C' }),
    ];
    assert.deepEqual(summarizeBulkDrafts(validBatch), {
      singleCount: 1,
      multiCount: 1,
      numericalCount: 1,
      matrixCount: 1,
      passageCount: 1,
    });
    assert.equal(validateBulkDrafts(validBatch), null);
    assert.deepEqual(detectAnswerTypeAndKey('A-p,q; B-r; C-s; D-p'), {
      questionType: 'MATRIX',
      answerKey: 'A-p,q; B-r; C-s; D-p',
    });

    assert.deepEqual(
      summarizeSubjects([
        { subject: 'Other' },
        { subject: 'Biology' },
        { subject: 'Physics' },
        { subject: 'Mathematics' },
        { subject: 'Chemistry' },
        { subject: 'Physics' },
        { subject: 'Mental Ability' },
      ]),
      [
        { subject: 'Physics', count: 2 },
        { subject: 'Chemistry', count: 1 },
        { subject: 'Mathematics', count: 1 },
        { subject: 'Biology', count: 1 },
        { subject: 'Mental Ability', count: 1 },
        { subject: 'Other', count: 1 },
      ]
    );

    const missingNum = [
      makeDraft({ id: '1', fileName: 'q1.png', questionType: 'NUMERICAL', answerKey: '' }),
    ];
    assert.match(validateBulkDrafts(missingNum) || '', /valid numerical answer/i);

    const badNum = [
      makeDraft({ id: '1', fileName: 'q1.png', questionType: 'NUMERICAL', answerKey: '-' }),
    ];
    assert.match(validateBulkDrafts(badNum) || '', /valid numerical answer/i);

    const emptyMulti = [
      makeDraft({ id: '1', fileName: 'q2.png', questionType: 'MULTI_MCQ', answerKey: '' }),
    ];
    assert.match(validateBulkDrafts(emptyMulti) || '', /at least 1 option/i);
  });
});
