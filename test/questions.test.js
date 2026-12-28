'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readQuestions, answersTo } = require('../src/core/questions');

const option = (label, more = {}) => ({ label, description: `About ${label}`, ...more });
const one = { question: 'Which colour?', header: 'Colour', multiSelect: false, options: [option('Blue (Recommended)'), option('Green')] };
const many = { question: 'Which pages?', header: 'Pages', multiSelect: true, options: [option('Home'), option('Pricing'), option('Blog')] };

test('reads everything the card shows', () => {
  const [colour, pages] = readQuestions({ questions: [one, { ...many, options: [option('Home', { preview: '[ home ]' }), { label: 'Blog' }] }] });
  assert.deepEqual(colour, {
    question: 'Which colour?',
    header: 'Colour',
    multiSelect: false,
    options: [
      { label: 'Blue (Recommended)', description: 'About Blue (Recommended)', preview: '' },
      { label: 'Green', description: 'About Green', preview: '' },
    ],
  });
  assert.equal(pages.multiSelect, true);
  assert.deepEqual(pages.options, [
    { label: 'Home', description: 'About Home', preview: '[ home ]' },
    { label: 'Blog', description: '', preview: '' },
  ]);
});

test('what the card could not show in full stays in Claude Code', () => {
  const cases = {
    'no list': {},
    'an empty list': { questions: [] },
    'not a list': { questions: 'Which colour?' },
    'more than four': { questions: [1, 2, 3, 4, 5].map((n) => ({ ...one, question: `Question ${n}?` })) },
    'no text': { questions: [{ ...one, question: ' ' }] },
    'no options': { questions: [{ ...one, options: [] }] },
    'an option without a label': { questions: [{ ...one, options: [option('Blue'), { description: 'No label' }] }] },
    'an option that is no object': { questions: [{ ...one, options: [null, option('Blue')] }] },
    'a description that is no text': { questions: [{ ...one, options: [option('Blue', { description: { a: 1 } })] }] },
    'an endless question': { questions: [{ ...one, question: 'x'.repeat(5000) }] },
    'the same question twice': { questions: [one, { ...one, header: 'Again' }] },
    'a question that is no object': { questions: [null] },
  };
  for (const [name, input] of Object.entries(cases)) assert.equal(readQuestions(input), null, name);
});

test('answers go back as labels, by question', () => {
  const picks = [{ choices: [1], other: '' }, { choices: [2, 0], other: '' }];
  assert.deepEqual(answersTo([one, many], picks), { 'Which colour?': 'Green', 'Which pages?': 'Home, Blog' });
});

test('your own words are the answer, or join what you ticked', () => {
  const picks = [{ choices: [], other: '  dark red \n' }, { choices: [1], other: 'the footer' }];
  assert.deepEqual(answersTo([one, many], picks), { 'Which colour?': 'dark red', 'Which pages?': 'Pricing, the footer' });
});

test('anything but a full set of valid answers is refused', () => {
  const good = { choices: [0], other: '' };
  const cases = {
    'no picks': undefined,
    'not a list': { 0: good, 1: good },
    'one question skipped': [good],
    'one left empty': [good, { choices: [], other: ' ' }],
    'an option that is not there': [{ choices: [7], other: '' }, good],
    'a label instead of a position': [{ choices: ['Blue'], other: '' }, good],
    'two for a single choice': [{ choices: [0, 1], other: '' }, good],
    'a choice and text for a single choice': [{ choices: [0], other: 'red' }, good],
    'wrong types': [{ choices: 0, other: 5 }, good],
    'nothing in the list': [null, good],
  };
  for (const [name, picks] of Object.entries(cases)) assert.equal(answersTo([one, many], picks), null, name);
});

test('a question can have any text, even one that means something in JavaScript', () => {
  const answers = answersTo([{ ...one, question: '__proto__' }], [{ choices: [0], other: '' }]);
  assert.equal(JSON.stringify(answers), '{"__proto__":"Blue (Recommended)"}');
});
