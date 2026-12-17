import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_GENERATED_LABELS,
  generateNumberSequence,
  isArabicText,
  parseLabelLines,
} from './textLabelGenerator';

test('parseLabelLines parses multiline Arabic and Latin names and ignores empty lines', () => {
  const lines = parseLabelLines('  سارة أحمد  \n\n  Adam Ali \n   \nليلى  ');
  assert.deepEqual(lines, ['سارة أحمد', 'Adam Ali', 'ليلى']);
});

test('generateNumberSequence formats zero-padded ascending and descending ranges safely', () => {
  const seq = generateNumberSequence({
    prefix: 'Box-',
    suffix: '',
    start: 1,
    end: 5,
    step: 2,
    padWidth: 3,
  });
  assert.deepEqual(seq, ['Box-001', 'Box-003', 'Box-005']);

  const desc = generateNumberSequence({
    prefix: '#',
    suffix: '!',
    start: 10,
    end: 8,
    step: 1,
    padWidth: 2,
  });
  assert.deepEqual(desc, ['#10!', '#09!', '#08!']);
});

test('generateNumberSequence caps output at MAX_GENERATED_LABELS', () => {
  const seq = generateNumberSequence({
    prefix: '',
    suffix: '',
    start: 1,
    end: 999,
    step: 1,
    padWidth: 0,
  });
  assert.equal(seq.length, MAX_GENERATED_LABELS);
});

test('isArabicText distinguishes Arabic script vs Latin script', () => {
  assert.equal(isArabicText('ملصق اسم'), true);
  assert.equal(isArabicText('Sticker 01'), false);
});
