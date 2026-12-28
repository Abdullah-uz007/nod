'use strict';

// The card when Claude asks you to choose: the options, a field for your own words, and tabs if
// there is more than one question. One question with one choice is a single click. Everything
// else waits until you press Send. Your picks go out as positions: the main process has the texts.

window.NodQuestions = (() => {
  const { icon } = window.NodIcons;

  const NEXT_MS = 200; // you see your choice before the next question takes its place
  const STRAY_MS = 250; // the second click of a double click isn't meant for the next question
  const LONG = 140; // a question longer than this is set in a lighter type

  // Claude marks the option it would pick in the label itself.
  const RECOMMENDED = /\s*\(recommended\)\s*$/i;
  const nameOf = (option) => option.label.replace(RECOMMENDED, '') || option.label;

  /**
   * Adds the questions to a card.
   * @param {object} card
   * @param {HTMLElement} root
   * @param {object} app  What app.js shares: `el`, `button`, `titleRow`, `announce`, and
   *   `send(picks, said)`, where `said` is a short text about your answer.
   */
  function build(card, root, { el, button, titleRow, announce, send }) {
    const { questions } = card;
    const several = questions.length > 1;
    const quick = !several && !questions[0].multiSelect && !questions[0].options.some((o) => o.preview);
    let at = 0;
    let turnedAt = 0;
    let timer = 0;

    /** Text with its `code` parts set as code, and nothing else interpreted. */
    function words(text) {
      const parts = document.createDocumentFragment();
      text.split(/`([^`\n]+)`/).forEach((part, i) => parts.append(i % 2 ? el('code', null, part) : part));
      return parts;
    }

    // ---------- one question ----------

    function optionNode(option, j, multiSelect) {
      const node = el('button', 'option');
      node.type = 'button';
      if (!quick) {
        node.setAttribute('role', multiSelect ? 'checkbox' : 'radio');
        node.append(el('span', 'mark'));
      }
      const text = el('span', 'option-text');
      const label = el('span', 'option-label');
      label.append(words(nameOf(option)));
      if (nameOf(option) !== option.label) label.append(el('span', 'tag', 'Recommended'));
      text.append(label);
      if (option.description) {
        const about = el('span', 'option-about');
        about.append(words(option.description));
        text.append(about);
      }
      const number = el('span', 'kbd', j + 1);
      number.setAttribute('aria-hidden', 'true');
      node.append(text, number);
      node.addEventListener('click', () => pick(j));
      return node;
    }

    /** Some questions come with a sketch or a piece of code for each option. */
    function previewNode(options) {
      const texts = options.map((o) => o.preview.replace(/^```.*\n|\n?```\s*$/g, ''));
      if (!texts.some(Boolean)) return null;
      const box = el('div', 'detail');
      const head = el('div', 'detail-head');
      const code = el('pre', 'code sketch');
      box.append(head, code);
      // As tall as the tallest, so the card stays where it is while you compare.
      code.style.setProperty('--lines', Math.max(...texts.map((t) => t.split('\n').length)));
      box.show = (j) => {
        head.textContent = nameOf(options[j]);
        // A web page is never drawn here: it could look like anything, also like Nod.
        const drawn = !/^\s*</.test(texts[j]);
        code.classList.toggle('missing', !drawn || !texts[j]);
        code.textContent = drawn ? texts[j] || 'Nothing to show for this one.' : `See this one in ${card.agentName}.`;
      };
      return box;
    }

    function panelFor({ question, header, multiSelect, options }, i) {
      const panel = { choices: new Set(), own: false, multiSelect };
      panel.node = el('div', 'question');
      if (several) panel.node.setAttribute('role', 'tabpanel');
      const hint = [several ? '' : header, multiSelect ? 'Choose all that apply' : ''].filter(Boolean).join(' · ');
      const row = titleRow('question', `${card.id}-${i}`, words(question), hint);
      row.classList.toggle('long', question.length > LONG);

      const list = el('div', 'options');
      list.setAttribute('role', multiSelect || quick ? 'group' : 'radiogroup');
      list.setAttribute('aria-labelledby', `t-${card.id}-${i}`);
      panel.options = options.map((option, j) => optionNode(option, j, multiSelect));

      panel.ownRow = el('label', 'option own');
      if (!quick) panel.ownRow.append(el('span', 'mark'));
      panel.field = el('textarea');
      panel.field.rows = 1;
      panel.field.placeholder = multiSelect ? 'Add something else…' : 'Something else…';
      panel.field.setAttribute('aria-label', 'Your own answer');
      for (const event of ['input', 'focus']) panel.field.addEventListener(event, write);
      panel.ownRow.append(panel.field);
      if (quick) {
        panel.send = button('btn btn-allow btn-small', 'Send', null, next);
        panel.ownRow.append(panel.send);
      }

      list.append(...panel.options, panel.ownRow);
      panel.node.append(row, list);
      panel.preview = previewNode(options);
      if (panel.preview) panel.node.append(panel.preview);
      return panel;
    }

    const panels = questions.map(panelFor);
    const isAnswered = (panel) => panel.choices.size > 0 || panel.own;

    // ---------- answering ----------

    function choose(j) {
      const panel = panels[at];
      if (!panel.multiSelect) {
        panel.choices = new Set([j]);
        panel.own = false;
      } else if (!panel.choices.delete(j)) {
        panel.choices.add(j);
      }
      refresh();
    }

    /** A click on an option, or its number on the keyboard. */
    function pick(j) {
      if (root.classList.contains('arming') || performance.now() - turnedAt < STRAY_MS) return;
      clearTimeout(timer);
      choose(j);
      if (quick) next();
      else if (!panels[at].multiSelect && openOnes().length) timer = setTimeout(next, NEXT_MS);
    }

    /** Your own words replace a choice, or join the ones you ticked. */
    function write() {
      const panel = panels[at];
      clearTimeout(timer);
      panel.own = panel.field.value.trim() !== '';
      if (panel.own && !panel.multiSelect) panel.choices.clear();
      refresh();
    }

    /** The other questions that still need an answer, the ones after this first. */
    function openOnes() {
      const open = panels.map((_, i) => i).filter((i) => i !== at && !isAnswered(panels[i]));
      return [...open.filter((i) => i > at), ...open.filter((i) => i < at)];
    }

    /** On to the next open question, or off with the answers if there is none. */
    function next() {
      if (!isAnswered(panels[at])) return;
      const [open] = openOnes();
      if (open !== undefined) {
        turnTo(open);
        return;
      }
      const picks = panels.map((panel) => ({ choices: [...panel.choices], other: panel.own ? panel.field.value : '' }));
      send(picks, several ? `${panels.length} answers` : said(panels[0]));
    }

    function said({ choices, own, field }) {
      const names = questions[0].options.filter((_, j) => choices.has(j)).map(nameOf);
      return [...names, ...(own ? [field.value.trim()] : [])].join(', ');
    }

    // ---------- moving between questions ----------

    function show(i) {
      at = i;
      panels.forEach((panel, j) => (panel.node.inert = j !== i));
      tabs.forEach((tab, j) => tab.setAttribute('aria-selected', String(j === i)));
      root.setAttribute('aria-labelledby', `t-${card.id}-${i}`);
      refresh();
    }

    function turnTo(i) {
      clearTimeout(timer);
      turnedAt = performance.now();
      show(i);
      body.scrollTop = 0;
      announce(questions[i].question);
      if (document.body.classList.contains('keys')) focus();
    }

    function refresh() {
      const panel = panels[at];
      if (!quick) panel.options.forEach((node, j) => node.setAttribute('aria-checked', String(panel.choices.has(j))));
      panel.ownRow.classList.toggle('chosen', panel.own);
      panel.preview?.show([...panel.choices][0] ?? 0);
      tabs.forEach((tab, j) => tab.classList.toggle('answered', isAnswered(panels[j])));
      if (panel.send) panel.send.hidden = !panel.own;
      if (!go) return;
      go.disabled = !isAnswered(panel);
      go.firstChild.textContent = openOnes().length ? 'Next' : several ? 'Send answers' : 'Send answer';
    }

    function tabFor({ question, header }, i) {
      const tab = el('button', 'tab');
      tab.type = 'button';
      tab.title = question;
      tab.setAttribute('role', 'tab');
      tab.append(icon('check', 11), el('span', null, header || `Question ${i + 1}`));
      tab.addEventListener('click', () => turnTo(i));
      return tab;
    }

    const tabs = several ? questions.map(tabFor) : [];
    if (several) {
      const row = el('div', 'tabs');
      row.setAttribute('role', 'tablist');
      row.append(...tabs);
      root.append(row);
    }
    const body = el('div', 'body questions');
    body.append(...panels.map((panel) => panel.node));
    root.append(body);
    const go = quick ? null : button('btn btn-allow', '', null, next);
    if (go) {
      const actions = el('div', 'actions single');
      actions.append(go);
      root.append(actions);
    }

    // ---------- the keyboard ----------

    function focus() {
      const panel = panels[at];
      if (panel.own) panel.field.focus();
      else panel.options[[...panel.choices][0] ?? 0].focus();
    }

    /** The numbers choose, the arrows move, Enter goes on. In the field, all but Enter is for writing. */
    function onKey(event) {
      const { options, field, multiSelect } = panels[at];
      const { key, target } = event;
      const typing = target === field;
      const on = options.indexOf(target);

      if (key === 'Enter') {
        // An option of a quick question, a tab and a link are buttons, and Enter presses them.
        if (event.isComposing || event.shiftKey || (!typing && target.closest('button') && (quick || on === -1))) return;
        event.preventDefault();
        if (on !== -1 && !isAnswered(panels[at])) choose(on);
        else next();
        return;
      }
      if (typing && field.value) return;
      if (!typing && /^[1-9]$/.test(key) && options[key - 1]) {
        event.preventDefault();
        options[key - 1].focus();
        pick(key - 1);
      } else if (key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault();
        const stops = [...options, field];
        const to = Math.min(stops.length - 1, Math.max(0, stops.indexOf(target) + (key === 'ArrowDown' ? 1 : -1)));
        stops[to].focus();
        // Moving through radio buttons also chooses, as it does everywhere.
        if (!quick && !multiSelect && to < options.length) choose(to);
      } else if (!typing && (key === 'ArrowLeft' || key === 'ArrowRight')) {
        const to = at + (key === 'ArrowRight' ? 1 : -1);
        if (!panels[to]) return;
        event.preventDefault();
        turnTo(to);
      }
    }

    root.classList.add('asks');
    show(0);
    return { onKey, focus };
  }

  return { build };
})();
