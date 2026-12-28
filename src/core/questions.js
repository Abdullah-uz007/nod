'use strict';

// The questions Claude Code asks you with a few options to choose from (its AskUserQuestion
// tool): what the card shows of them, and how your choice goes back.

const { str } = require('./paths');

/** Claude Code asks up to four questions at once. */
const MAX_QUESTIONS = 4;
const MAX_OPTIONS = 8;

const isText = (value, max) => typeof value === 'string' && value.length <= max;
const isOptionalText = (value, max) => value == null || isText(value, max);

function canShow(q) {
  return (
    isText(q?.question, 2000) &&
    q.question.trim() !== '' &&
    isOptionalText(q.header, 80) &&
    Array.isArray(q.options) &&
    q.options.length > 0 &&
    q.options.length <= MAX_OPTIONS &&
    q.options.every(
      (o) => isText(o?.label, 300) && o.label.trim() !== '' && isOptionalText(o.description, 1500) && isOptionalText(o.preview, 10000),
    )
  );
}

/** The questions for the card, or null if it couldn't show all of them in full. */
function readQuestions({ questions }) {
  if (!Array.isArray(questions) || !questions.length || questions.length > MAX_QUESTIONS) return null;
  if (!questions.every(canShow)) return null;
  // Answers go back under the text of their question, so every text can be there only once.
  if (new Set(questions.map((q) => q.question)).size < questions.length) return null;
  return questions.map((q) => ({
    question: q.question,
    header: str(q.header),
    multiSelect: q.multiSelect === true,
    options: q.options.map((o) => ({ label: o.label, description: str(o.description), preview: str(o.preview) })),
  }));
}

/**
 * Your answers the way Claude Code wants them: the labels you chose, by question.
 * `picks` has one { choices: [0, 2], other: 'your own words' } per question. It comes from the
 * card's page, so anything but a full set of valid answers gives null.
 */
function answersTo(questions, picks) {
  if (!Array.isArray(picks) || picks.length !== questions.length) return null;
  const answers = questions.map(({ question, options, multiSelect }, i) => {
    const { choices, other } = picks[i] || {};
    const labels = Array.isArray(choices) ? options.filter((_, at) => choices.includes(at)).map((o) => o.label) : [];
    const all = [...labels, typeof other === 'string' ? other.trim() : ''].filter(Boolean);
    return all.length === 1 || (multiSelect && all.length > 1) ? [question, all.join(', ')] : null;
  });
  return answers.every(Boolean) ? Object.fromEntries(answers) : null;
}

module.exports = { readQuestions, answersTo };
