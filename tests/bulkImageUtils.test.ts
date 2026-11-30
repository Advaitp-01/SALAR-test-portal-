import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectAnswerTypeAndKey,
  normalizeMultiAnswerKey,
  parseQuickAnswerKeys,
  sanitizeNumericalInput,
  summarizeBulkDrafts,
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
    ];
    assert.deepEqual(summarizeBulkDrafts(validBatch), {
      singleCount: 1,
      multiCount: 1,
      numericalCount: 1,
    });
    assert.equal(validateBulkDrafts(validBatch), null);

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
