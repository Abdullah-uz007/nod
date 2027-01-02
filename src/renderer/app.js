'use strict';

// The card UI. It only displays what the main process sends and reports clicks back.
// Every piece of agent text is inserted with textContent, never as HTML.

(() => {
  const api = window.nod;
  const { icon } = window.NodIcons;
  const island = document.getElementById('island');
  const islandMode = document.getElementById('island-mode');
  const lastCard = { claude: document.getElementById('last-claude'), codex: document.getElementById('last-codex') };
  let peekTimer;
  let drag = null;
  let moved = false;
  let sleepTimer;
  let sleeping = false;
  let receiptTimer;
  function wakeIsland() {
    clearTimeout(sleepTimer);
    sleepTimer = null;
    sleeping = false;
  }
  function scheduleHide() {
    if (!settings.islandAutoHide || sleepTimer || drag || island.matches(':hover, :focus-visible')) return;
    sleepTimer = setTimeout(() => {
      sleepTimer = null;
      if (island.hidden || drag || island.matches(':hover, :focus-visible')) return;
      sleeping = true;
      report();
    }, 5000);
  }
  function showReceipt(outcome) {
    const label = { allowed: 'Allowed', always: 'Always allowed', denied: 'Denied', answered: 'Sent' }[outcome];
    if (!label || island.hidden) return;
    const deny = outcome === 'denied';
    island.dataset.result = deny ? 'deny' : 'ok';
    islandMode.replaceChildren(icon(deny ? 'x' : 'check', 15), document.createTextNode(label));
    clearTimeout(receiptTimer);
    receiptTimer = setTimeout(() => {
      delete island.dataset.result;
      report();
    }, 1550);
  }
  island.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    clearTimeout(peekTimer);
    wakeIsland();
    moved = false;
    drag = { id: event.pointerId, x: event.screenX, y: event.screenY };
    island.setPointerCapture(event.pointerId);
    api.dragIsland('start');
  };
  island.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    if (!moved && Math.hypot(event.screenX - drag.x, event.screenY - drag.y) < 5) return;
    moved = true;
    island.classList.add('dragging');
    api.dragIsland('move');
  };
  function endDrag(phase) {
    if (!drag) return;
    drag = null;
    island.classList.remove('dragging');
    api.dragIsland(phase);
    if (!island.hidden) scheduleHide();
  }
  island.onpointerup = () => endDrag('end');
  island.onlostpointercapture = () => endDrag('cancel');
  function peek(open) {
    clearTimeout(peekTimer);
    if (drag || island.hidden || island.classList.contains('peek') === open) return;
    island.classList.toggle('peek', open);
    report();
  }
  island.addEventListener('pointerenter', () => {
    wakeIsland();
    clearTimeout(peekTimer);
    peekTimer = setTimeout(() => peek(true), 220);
  });
  island.addEventListener('pointerleave', () => {
    if (!island.hidden) scheduleHide();
    clearTimeout(peekTimer);
    peekTimer = setTimeout(() => peek(island.matches(':focus-visible')), 140);
  });
  island.onfocus = () => { if (island.matches(':focus-visible')) peek(true); };
  island.onblur = () => { peek(false); scheduleHide(); };
  island.onkeydown = event => { if (event.key === 'Escape') peek(false); };
  island.onclick = event => { if (!moved || event.detail === 0) api.settings(); };
  const stack = document.getElementById('stack');
  const live = document.getElementById('live');
  const toastBox = document.getElementById('toasts');
  const stoppedBox = document.getElementById('stopped');
  const CARD_WIDTH = 380;
  const ROOM = 16; // around everything, for the shadows
  const TOAST_MS = 3600;
  const FINISHED_MS = 30000; // how long a finished card stays while you're there to see it

  const OUTCOMES = {
    allowed: { tone: 'ok', icon: 'check', text: () => 'Allowed', sub: (agent) => `${agent} is continuing` },
    always: { tone: 'ok', icon: 'check', text: () => 'Always allowed', sub: (_agent, card) => card.alwaysHint || "Won't ask again" },
    answered: { tone: 'ok', icon: 'check', text: () => 'Answer sent', sub: (_agent, card) => card.said },
    denied: { tone: 'deny', icon: 'x', text: () => 'Denied', sub: (agent, card) => card.said || `${agent} will try another way` },
    deferred: { tone: 'neutral', icon: 'back', text: (agent) => `Passed to ${agent}`, sub: () => 'Answer it there' },
    elsewhere: { tone: 'neutral', icon: 'check', text: (agent) => `Handled in ${agent}` },
    stopped: { tone: 'deny', icon: 'stop', text: () => 'Stopped', sub: (agent) => `${agent} won't go on` },
    expired: {
      tone: 'neutral',
      icon: 'clock',
      text: () => 'Timed out',
      sub: (agent, _card, held) => (held ? `${agent} didn't run it` : `${agent} will ask you directly`),
    },
  };

  let settings = {
    position: 'bottom-right',
    sound: 'original',
    shortcuts: null,
    armMs: { normal: 600, danger: 1200 },
    capture: false,
  };
  let cards = [];
  let shownId = null;
  let turnedTo = null; // the card you clicked on, or reached with the keyboard
  let asking = null; // the questions on the card, if it has any
  let note = null; // the note you can send with a no, if the card takes one
  let busy = false;
  let pendingState = null;
  let armTimer = 0;
  let lastSize = '';
  const seen = new Set();

  // ---------- small DOM helpers ----------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function lowerFirst(s) {
    return s ? s[0].toLowerCase() + s.slice(1) : s;
  }

  function announce(message) {
    live.textContent = '';
    requestAnimationFrame(() => {
      live.textContent = message;
    });
  }

  // ---------- command highlighting ----------

  const TOKEN = /(\s+)|("(?:[^"\\]|\\.)*"?|'[^']*'?)|(&&|\|\||[|;&<>]+)|(\$\{?[A-Za-z_][\w:]*\}?|%\w+%)|([^\s"'|;&<>]+)/g;

  function highlight(text) {
    const frag = document.createDocumentFragment();
    let expectCommand = true;
    for (const match of text.matchAll(TOKEN)) {
      const [token, space, quoted, operator, variable, word] = match;
      if (space) {
        frag.append(space);
        if (space.includes('\n')) expectCommand = true;
        continue;
      }
      let cls = 'tk-arg';
      if (operator) {
        cls = 'tk-op';
        expectCommand = true;
      } else if (quoted) {
        cls = 'tk-str';
        expectCommand = false;
      } else if (variable) {
        cls = 'tk-var';
      } else if (word) {
        if (/^[A-Za-z_]\w*=/.test(word)) cls = 'tk-var';
        else if (expectCommand) {
          cls = 'tk-cmd';
          expectCommand = false;
        } else if (/^--?[A-Za-z]/.test(word) || /^\/[A-Za-z]$/.test(word)) cls = 'tk-flag';
      }
      frag.append(el('span', cls, token));
    }
    return frag;
  }

  // ---------- details ----------

  // Wrapped code lines continue two columns deeper than the line's own indentation,
  // like soft wrap in an editor, so the structure stays readable in a narrow card.
  function hang(node, text) {
    const lead = /^[ \t]*/.exec(text)[0];
    const cols = Math.min(24, [...lead].reduce((n, ch) => n + (ch === '\t' ? 2 : 1), 0) + 2);
    node.style.setProperty('--hang', `${cols}ch`);
    return node;
  }

  function codeLines(text) {
    const body = el('div', 'lines');
    for (const line of String(text).split('\n')) {
      const row = el('div', 'ln-row');
      row.append(hang(el('span', 'txt', line === '' ? ' ' : line), line));
      body.append(row);
    }
    return body;
  }

  function scrollBox(child) {
    const box = el('div', 'scroll');
    box.append(child);
    return box;
  }

  function fileHead(iconName, display, fullPath, ...extras) {
    const head = el('div', 'detail-head');
    head.append(icon(iconName, 13));
    const path = el('span', 'path');
    const bdi = el('bdi', null, display);
    path.append(bdi);
    path.title = fullPath || display;
    head.append(path);
    for (const extra of extras) if (extra) head.append(extra);
    return head;
  }

  function counts(added, removed) {
    if (!added && !removed) return null;
    const box = el('span', 'counts');
    if (added) box.append(el('span', 'plus', `+${added}`));
    if (removed) box.append(el('span', 'minus', `−${removed}`));
    return box;
  }

  function diffLines(lines) {
    const body = el('div', 'diff');
    for (const line of lines) {
      const kind = { '+': 'add', '-': 'del', '…': 'gap' }[line.t] || 'ctx';
      const row = el('div', `dl ${kind}`);
      const sign = { '+': '+', '-': '−', '…': '⋯' }[line.t] || '';
      const txt = el('span', 'txt', line.s === '' && kind !== 'gap' ? ' ' : line.s);
      row.append(el('span', 'sign', sign), kind === 'gap' ? txt : hang(txt, line.s));
      body.append(row);
    }
    return body;
  }

  function fileTag(status) {
    const label = { add: 'New', delete: 'Deleted', move: 'Moved' }[status];
    return label ? el('span', 'tag', label) : null;
  }

  function diffDetail(d) {
    const wrap = el('div', 'detail');
    const files = d.files || [];
    const name = (f) => (f.movedTo ? `${f.display} → ${f.movedToDisplay}` : f.display);
    if (files.length === 1) {
      const f = files[0];
      wrap.append(fileHead('file', name(f), f.path, fileTag(f.status), counts(f.added, f.removed)));
      if (f.lines.length) wrap.append(scrollBox(diffLines(f.lines)));
      return wrap;
    }
    const inner = el('div');
    files.forEach((f, i) => {
      const head = fileHead('file', name(f), f.path, fileTag(f.status), counts(f.added, f.removed));
      if (i > 0) head.classList.add('file-sep');
      inner.append(head);
      if (f.lines.length) inner.append(diffLines(f.lines));
    });
    wrap.append(scrollBox(inner));
    return wrap;
  }

  function fileDetail(d) {
    const wrap = el('div', 'detail');
    const lines = `${d.lineCount} line${d.lineCount === 1 ? '' : 's'}`;
    wrap.append(fileHead('file', d.display, d.path, el('span', 'meta', lines)));
    const body = el('div', 'preview');
    d.preview.forEach((text, i) => {
      const row = el('div', 'pl');
      row.append(el('span', 'ln', i + 1), hang(el('span', 'txt', text === '' ? ' ' : text), text));
      body.append(row);
    });
    if (d.truncated) body.append(el('div', 'more', `${d.lineCount - d.preview.length} more lines`));
    wrap.append(scrollBox(body));
    return wrap;
  }

  function buildDetail(d) {
    if (!d) return null;
    switch (d.type) {
      case 'command': {
        const wrap = el('div', 'detail');
        const pre = el('pre', 'code cmd');
        const prompt = `${{ powershell: 'PS>', cmd: '>' }[d.shell] || '$'} `;
        // Wrapped lines line up with the command, not the prompt.
        pre.style.setProperty('--indent', `${prompt.length}ch`);
        pre.append(el('span', 'prompt', prompt), highlight(d.text));
        wrap.append(scrollBox(pre));
        const explanation = settings.translate && explainCommand(d.text);
        if (explanation) wrap.append(el('div', 'translation', explanation));
        return wrap;
      }
      case 'diff':
        return diffDetail(d);
      case 'file':
        return fileDetail(d);
      case 'path': {
        const wrap = el('div', 'detail');
        const head = fileHead('file', d.display, d.path);
        head.style.borderBottom = '0';
        wrap.append(head);
        return wrap;
      }
      case 'url': {
        const wrap = el('div', 'detail');
        const row = el('div', 'url');
        const col = el('div');
        col.append(el('div', 'url-host', d.host || 'Web page'), el('div', 'url-full', d.url));
        if (d.note) col.append(el('div', 'url-note', d.note));
        row.append(icon('link', 16), col);
        wrap.append(row);
        return wrap;
      }
      case 'json': {
        const wrap = el('div', 'detail');
        wrap.append(scrollBox(codeLines(d.text)));
        return wrap;
      }
      default: {
        const wrap = el('div', 'detail');
        wrap.append(scrollBox(el('p', 'plain', d.text)));
        return wrap;
      }
    }
  }

  function riskBlock(risk) {
    if (!risk || risk.level === 'none' || !risk.reasons.length) return null;
    const box = el('div', 'risk');
    box.dataset.level = risk.level;
    risk.reasons.slice(0, 3).forEach((reason, i) => {
      const line = el('div', `risk-line${i ? ' minor' : ''}`);
      line.append(icon('alert', 14), el('span', null, reason.text));
      box.append(line);
    });
    return box;
  }

  /** Why the card is here, when an always-ask rule brought it up. */
  function ruleBlock(rule) {
    if (!rule) return null;
    const box = el('div', 'rule-why');
    const text = el('div');
    if (rule.builtIn) {
      text.append(rule.note);
    } else {
      text.append('Your rule: always ask about ', el('code', null, rule.pattern));
      if (rule.note) text.append(el('div', 'rule-note', rule.note));
    }
    box.append(icon('shield', 14), text);
    return box;
  }

  /** Which files changed, on one line. */
  function changedBlock({ count, files }) {
    const wrap = el('div', 'detail');
    const line = el('div', 'changed');
    const names = el('span', count === 1 ? 'path' : 'names');
    names.append(el('bdi', null, files[0].name));
    line.append(icon('file', 13), el('span', 'changed-count', `${count} file${count === 1 ? '' : 's'} changed`), names, el('span', 'changed-more'));
    line.title = files.map((file) => file.path).join('\n');
    wrap.append(line);
    return wrap;
  }

  /** Names as many of the changed files as fit on the line, and counts the others. */
  function fitNames(node, { count, files }) {
    const box = node.querySelector('.names');
    if (!box) return;
    for (let shown = files.length; shown > 0; shown -= 1) {
      box.firstChild.textContent = files.slice(0, shown).map((file) => file.name).join(', ');
      node.querySelector('.changed-more').textContent = count > shown ? `+${count - shown}` : '';
      if (box.scrollWidth <= box.clientWidth) return;
    }
  }

  /** What the agent started and left running, like a dev server. */
  function runningBlock([first, ...others]) {
    const box = el('div', 'still-running');
    box.append(icon('clock', 14), el('span', null, `Still running: ${first}${others.length ? `, and ${others.length} more` : ''}`));
    if (others.length) box.title = [first, ...others].join('\n');
    return box;
  }

  // ---------- the card ----------

  function button(className, label, shortcut, onClick) {
    const node = el('button', className);
    node.type = 'button';
    node.append(el('span', null, label));
    if (shortcut) {
      node.append(el('span', 'kbd', shortcut));
      node.setAttribute('aria-keyshortcuts', shortcut.replace(/\s/g, ''));
    }
    node.addEventListener('click', onClick);
    return node;
  }

  function link(className, iconName, label, onClick) {
    const node = el('button', `link ${className}`);
    node.type = 'button';
    node.append(icon(iconName, 14), el('span', null, label));
    node.addEventListener('click', onClick);
    return node;
  }

  function setCounter(node, total) {
    const head = node.querySelector('.head');
    let counter = head.querySelector('.counter');
    const waiting = settings.island ? cards.filter(card => card.kind !== 'finished').length : 0;
    if (total > 1 || waiting) {
      if (!counter) {
        counter = el('span', 'counter');
        head.append(counter);
      }
      counter.classList.toggle('pending-count', waiting > 0);
      counter.textContent = waiting ? `${waiting} waiting` : `1 of ${total}`;
    } else if (counter) {
      counter.remove();
    }
  }

  /** What the card is about: a symbol, the title and, below it, one more line if there is one. */
  function titleRow(kindIcon, id, title, sub) {
    const row = el('div', 'title-row');
    const kind = el('div', 'kind');
    kind.append(icon(kindIcon, 17));
    const titles = el('div', 'titles');
    const heading = el('h1', 'title');
    heading.append(title);
    heading.id = `t-${id}`;
    titles.append(heading);
    if (sub) {
      const summary = el('p', 'summary', sub);
      summary.id = `d-${id}`;
      titles.append(summary);
    } else {
      row.classList.add('solo');
    }
    row.append(kind, titles);
    return row;
  }

  /** A request: what the agent wants to do, and your yes or no. */
  function buildRequest(card, root) {
    const body = el('div', 'body');
    const sub = card.summary || (card.via ? `via ${card.via}` : null);
    body.append(titleRow(card.kind, card.id, card.title, sub));
    if (sub) root.setAttribute('aria-describedby', `d-${card.id}`);
    const detail = buildDetail(card.detail);
    if (detail) body.append(detail);
    const risk = riskBlock(card.risk);
    if (risk) body.append(risk);
    const rule = ruleBlock(card.rule);
    if (rule) body.append(rule);

    const keys = settings.shortcuts || {};
    const actions = el('div', 'actions');
    const no = el('div', 'split');
    no.append(button('btn btn-deny', 'Deny', keys.deny, () => act('deny')));
    const yes = card.risk.level === 'danger' ? 'Allow anyway' : 'Allow once';
    actions.append(no, button('btn btn-allow', yes, keys.allow, () => act('allow')));
    root.append(body, actions);

    const deny = (text) => {
      root.dataset.said = text;
      act('deny', text);
    };
    note = window.NodNote.build(card, root, { el, button, deny });
    no.prepend(note.opener);
  }

  /** Work that's done: what the agent says about it, and the way to its chat. Nothing to answer. */
  function buildFinished(card, root) {
    root.classList.add('finished');
    root.classList.toggle('failed', card.failed);
    root.setAttribute('role', 'dialog');
    const body = el('div', 'body');
    body.append(titleRow(card.failed ? 'alert' : 'check', card.id, card.title, card.chat));
    if (card.words) {
      const words = el('p', 'words', card.words);
      words.id = `w-${card.id}`;
      words.dir = 'auto';
      root.setAttribute('aria-describedby', words.id);
      body.append(words);
    }
    if (card.changed) body.append(changedBlock(card.changed));
    if (card.running.length) body.append(runningBlock(card.running));

    const actions = el('div', 'actions');
    actions.append(button('btn btn-deny btn-close', 'Close', null, () => leaveCard('close')));
    if (card.app) {
      const open = button('btn btn-allow btn-open', 'Open chat', null, () => leaveCard('openChat'));
      open.title = `Shows this chat in ${card.app}`;
      actions.append(open);
    } else {
      actions.classList.add('single');
    }

    const bar = timeBar(1, FINISHED_MS);
    bar.firstChild.addEventListener('animationend', () => leaveCard('close'));
    // It stays while you point at it. (It may come up under a pointer nobody has touched.)
    root.addEventListener('pointermove', () => root.classList.add('held'));
    root.addEventListener('pointerleave', () => root.classList.remove('held'));
    root.append(body, actions, bar);
  }

  /** A question: what you can answer. It's in questions.js. */
  function buildQuestions(card, root) {
    const send = (picks, said) => {
      root.dataset.said = said;
      act('answer', picks);
    };
    return window.NodQuestions.build(card, root, { el, button, titleRow, announce, send });
  }

  /** The line at the bottom that gets shorter: how much of the time is left, and how long it takes. */
  function timeBar(share, ms) {
    const bar = el('div', 'timebar');
    const fill = el('i');
    fill.style.setProperty('--start', share.toFixed(4));
    fill.style.setProperty('--left', `${ms}ms`);
    bar.append(fill);
    return bar;
  }

  function buildCard(card, total) {
    const root = el('section', 'card');
    root.dataset.id = card.id;
    root.dataset.agent = card.agent;
    root.dataset.risk = card.risk.level;
    root.dataset.agentName = card.agentName;
    root.setAttribute('role', 'alertdialog');
    root.setAttribute('aria-modal', 'false');
    root.setAttribute('aria-labelledby', `t-${card.id}`);

    const head = el('header', 'head');
    const agent = el('span', 'agent');
    agent.append(el('span', 'agent-dot'), el('span', null, card.agentName));
    if (card.model) agent.title = card.model;
    head.append(agent);
    if (card.project) {
      const project = el('span', 'project');
      project.append(icon('folder', 13), el('span', null, card.project));
      project.title = card.cwd || card.project;
      head.append(project);
    }
    head.append(el('span', 'spacer'));
    root.append(head);
    setCounter(root, total);

    note = null;
    asking = card.questions ? buildQuestions(card, root) : null;
    if (card.kind === 'finished') {
      buildFinished(card, root);
      return root;
    }
    if (!asking) buildRequest(card, root);

    const links = el('div', 'links');
    // An action the agent is holding has no prompt of its own to go back to.
    if (card.held) {
      links.classList.add('held-actions');
      links.append(link('link-discuss', 'note', 'Discuss in Codex', () => note.discuss()));
      links.append(el('span', 'link-note', 'This rule needs a decision here. Discuss opens a denial note.'));
    } else {
      links.append(link('link-defer', 'back', `Answer in ${card.agentName}`, () => act('defer')));
    }
    if (asking && settings.shortcuts?.deny) links.firstChild.title = settings.shortcuts.deny;
    if (card.alwaysAllow) {
      const always = link('link-always', 'shield', card.alwaysAllow.label, () => act('always'));
      always.title = card.alwaysAllow.hint;
      always.setAttribute('aria-description', card.alwaysAllow.hint);
      root.dataset.alwaysHint = card.alwaysAllow.hint;
      links.append(always);
    }
    if (asking && settings.shortcuts?.allow) {
      const keys = el('span', 'link-note', 'Keyboard ');
      keys.append(el('span', 'kbd', settings.shortcuts.allow));
      links.append(keys);
    }
    root.append(links);

    const left = Math.max(0, card.timeoutMs - (Date.now() - card.receivedAt));
    root.append(timeBar(left / card.timeoutMs, left));

    const outcome = el('div', 'outcome');
    outcome.setAttribute('aria-hidden', 'true');
    root.append(outcome);
    return root;
  }

  function watchOverflow(node) {
    for (const box of node.querySelectorAll('.scroll, .questions')) {
      const update = () => {
        box.classList.toggle('overflowing', box.scrollHeight > box.clientHeight + 2);
        box.classList.toggle('at-end', box.scrollTop + box.clientHeight >= box.scrollHeight - 2);
      };
      box.addEventListener('scroll', update, { passive: true });
      requestAnimationFrame(update);
    }
  }

  function arm(node, card) {
    clearTimeout(armTimer);
    if (settings.capture) return;
    const ms = card.risk.level === 'danger' ? settings.armMs.danger : settings.armMs.normal;
    node.classList.add('arming');
    node.style.setProperty('--arm-ms', `${ms}ms`);
    armTimer = setTimeout(() => node.classList.remove('arming'), ms);
  }

  // ---------- rendering ----------

  function report() {
    const showing = stack.querySelector('.card') || toastBox.querySelector('.toast');
    if (!settings.islandAutoHide || !settings.island || showing || !stoppedBox.hidden) wakeIsland();
    island.hidden = Boolean(sleeping || !settings.island || settings.capture || showing || !stoppedBox.hidden);
    if (island.hidden) {
      clearTimeout(peekTimer);
      island.classList.remove('peek');
      endDrag('cancel');
      clearTimeout(receiptTimer);
      delete island.dataset.result;
    } else {
      scheduleHide();
      if (!island.dataset.result) islandMode.textContent = settings.focus ? 'Focus mode' : 'Listening';
    }
    const label = island.hidden ? stoppedBox : island;
    const height = showing || !label.hidden ? Math.ceil(document.body.getBoundingClientRect().height) : 0;
    const width = Math.ceil(showing ? CARD_WIDTH : label.getBoundingClientRect().width) + 2 * ROOM;
    const size = `${width}x${height}-${island.hidden}`;
    if (size !== lastSize) {
      lastSize = size;
      api.reportSize({ width, height, idle: !island.hidden });
    }
  }

  function render() {
    const top = cards[0];
    const behind = Math.min(2, Math.max(0, cards.length - 1));
    stack.className = `stack${behind ? ` has-${behind}` : ''}`;
    stack.querySelectorAll('.ghost').forEach((g) => g.remove());
    if (behind >= 1) stack.append(el('div', 'ghost g1'));
    if (behind >= 2) stack.append(el('div', 'ghost g2'));

    const current = stack.querySelector('.card');
    if (!top) {
      if (current) current.remove();
      shownId = null;
      asking = null;
      note = null;
      report();
      return;
    }
    if (current && current.dataset.id === top.id) {
      setCounter(current, cards.length);
      report();
      return;
    }
    if (current) current.remove();
    const node = buildCard(top, cards.length);
    if (!settings.capture) node.classList.add('entering', 'waiting');
    if ((!island.hidden || sleeping) && !behind && settings.island && !settings.capture) {
      node.classList.add('unfold');
      if (!island.hidden) {
        node.style.setProperty('--start-width', island.offsetWidth + 'px');
        node.style.setProperty('--start-height', island.offsetHeight + 'px');
      }
    }
    stack.prepend(node);
    shownId = top.id;
    arm(node, top);
    watchOverflow(node);
    if (top.changed) fitNames(node, top.changed);
    report();
    api.shown(top.id);
  }

  let cancelReminders = () => {};

  function updateReminders() {
    cancelReminders();
    const card = cards[0];
    const node = stack.querySelector('.card');
    if (!node || settings.capture) return;
    cancelReminders = scheduleReminders(card, settings.reminders, (sound) => {
      if (busy || !node.isConnected || shownId !== card.id) return;
      node.classList.add('reminding');
      setTimeout(() => node.classList.remove('reminding'), 3000);
      if (sound) chime('reminder', null, null, card.agent);
    });
  }

  function applyState(state) {
    if (!state) return;
    const wasFocused = settings.focus;
    settings = { ...settings, ...(state.settings || {}) };
    if ((settings.sound === 'off' || settings.focus && !wasFocused) && audio) {
      playing++;
      if (ownSource) { ownSource.stop(); ownSource = null; }
      clearTimeout(pauseTimer);
      audio.suspend().catch(() => {});
    }
    const root = document.documentElement;
    root.classList.toggle('custom', Boolean(settings.accent));
    root.style.setProperty('--accent', settings.accent || 'transparent');
    document.body.classList.toggle('capture', Boolean(settings.capture));
    document.body.classList.toggle('island-enabled', Boolean(settings.island && !settings.capture));
    document.body.classList.toggle('from-top', String(settings.position).startsWith('top'));
    document.body.classList.toggle('centered', String(settings.position).endsWith('center'));
    const anchor = settings.island && settings.islandAnchor;
    for (const [i, name] of ['--anchor-x', '--anchor-y'].entries()) {
      if (anchor) document.body.style.setProperty(name, anchor[i]);
      else document.body.style.removeProperty(name);
    }
    if (settings.room) document.body.style.setProperty('--room', `${settings.room}px`);
    const next = Array.isArray(state.cards) ? state.cards : [];
    const fresh = next.filter((c) => !seen.has(c.id));
    if (settings.island && !settings.capture) {
      for (const card of fresh) {
        if (card.agent !== 'claude' && card.agent !== 'codex') continue;
        const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        lastCard[card.agent].textContent = 'Last card · ' + time;
      }
    } else {
      for (const row of Object.values(lastCard)) row.textContent = 'No cards yet';
    }
    for (const c of fresh) seen.add(c.id);
    for (const id of [...seen]) if (!next.some((c) => c.id === id)) seen.delete(id);
    cards = next;
    render();
    updateReminders();
    if (fresh.length && !settings.capture) {
      const c = fresh[fresh.length - 1];
      const done = c.kind === 'finished';
      const kind = fresh.some(card => card.risk.level === 'danger') ? 'danger' : done ? 'finished' : 'request';
      // Align the chime with the first painted frame, without delaying arming or a decision.
      if (settings.island && shownId === c.id && !settings.soundQuiet) {
        requestAnimationFrame(() => {
          if (!busy && shownId === c.id) chime(kind, null, null, c.agent);
        });
      } else chime(kind, null, null, c.agent);
      announce(`${c.agentName} ${done ? '' : 'wants to '}${lowerFirst(c.title)}${c.project ? ` in ${c.project}` : ''}.`);
    }
  }

  function onState(state) {
    showStopped(state.stopped);
    if (busy) {
      pendingState = state;
      return;
    }
    // A finished card has no outcome to show, so it leaves as soon as it's off the list.
    const node = stack.querySelector('.card.finished');
    if (node && !state.cards.some((c) => c.id === node.dataset.id)) leave(node, state);
    else applyState(state);
  }

  /** Slides a card out, then shows what's next. */
  function leave(node, next) {
    busy = true;
    clearTimeout(armTimer);
    const after = pendingState || next;
    const fold = settings.island && after.settings?.island && !after.cards.length && !after.stopped && !settings.capture &&
      !toastBox.querySelector('.toast');
    node.classList.remove('unfold');
    if (fold) {
      node.style.removeProperty('--start-width');
      node.style.removeProperty('--start-height');
      node.classList.add('fold');
    }
    node.classList.add('leaving');
    setTimeout(() => {
      busy = false;
      node.remove();
      shownId = null;
      const state = pendingState || next;
      pendingState = null;
      applyState(state);
      if (!state.cards.length) showReceipt(node.dataset.result);
    }, 240);
  }

  function onOutcome({ id, outcome, held, hold }) {
    const node = stack.querySelector('.card');
    if (!node || node.dataset.id !== id) return;
    busy = true;
    clearTimeout(armTimer);
    node.dataset.result = outcome;
    const spec = OUTCOMES[outcome] || OUTCOMES.elsewhere;
    const agentName = node.dataset.agentName || 'the agent';
    const box = node.querySelector('.outcome');
    box.dataset.tone = spec.tone;
    box.textContent = '';
    const inner = el('div', 'outcome-inner');
    const badge = el('div', 'outcome-icon');
    badge.append(icon(spec.icon, 22));
    const text = spec.text(agentName);
    const sub = spec.sub ? spec.sub(agentName, node.dataset, held) : '';
    inner.append(badge, el('div', 'outcome-text', text));
    if (sub) inner.append(el('div', 'outcome-sub', sub));
    box.append(inner);
    node.classList.remove('waiting', 'arming');
    node.classList.add('done');
    announce(sub ? `${text}. ${sub}.` : text);
    if (hold) return;

    setTimeout(() => leave(node, { cards: cards.filter((c) => c.id !== id), settings }), 720);
  }

  function act(action, extra) {
    if (busy || !shownId) return;
    const node = stack.querySelector('.card');
    if (!node) return;
    if (action !== 'deny' && action !== 'defer' && node.classList.contains('arming')) return;
    api.decide(shownId, action, extra);
  }

  /** Closes a finished card, or goes to its chat. A click that comes too early wasn't meant for it. */
  function leaveCard(how) {
    const node = stack.querySelector('.card.finished');
    if (busy || !node || node.classList.contains('arming')) return;
    api[how](node.dataset.id);
  }

  // ---------- sound ----------

  // Frequency and start of each note.
  const CHIMES = {
    reminder: [[740, 0]],
    request: [
      [880, 0],
      [1318.5, 0.085],
    ],
    danger: [
      [659.25, 0],
      [493.88, 0.12],
    ],
    finished: [
      [523.25, 0],
      [659.25, 0.1],
      [783.99, 0.2],
    ],
  };
  let audio = null;
  let pauseTimer = null;
  let ownBuffer = null;
  let ownSource = null;
  let ownVersion = 0;
  let playing = 0;

  async function decodeSound(bytes) {
    audio = audio || new AudioContext();
    const copy = new Uint8Array(bytes);
    const buffer = await audio.decodeAudioData(copy.buffer);
    if (!Number.isFinite(buffer.duration) || buffer.duration > 3) throw new Error('long');
    let peak = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const samples = buffer.getChannelData(channel);
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
    }
    if (!Number.isFinite(peak) || peak <= 0.000001) throw new Error('silent');
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const samples = buffer.getChannelData(channel);
      for (let i = 0; i < samples.length; i++) samples[i] *= 0.25 / peak;
    }
    return buffer;
  }

  async function loadOwn(bytes) {
    const version = ++ownVersion;
    document.body.dataset.soundReady = 'no';
    ownBuffer = null;
    try {
      if (bytes) {
        const buffer = await decodeSound(bytes);
        if (version === ownVersion) ownBuffer = buffer;
      }
    } catch { /* requests keep the original sound */ } finally {
      if (version === ownVersion) document.body.dataset.soundReady = 'yes';
    }
  }

  // A running audio engine keeps using a little CPU even when it's silent, so it's woken for
  // each chime and paused again once the notes have finished.
  async function chime(kind, preview = null, buffer = null, agent = null) {
    const selected = preview || requestSound(settings, agent, kind);
    if (selected === 'off') return;
    try {
      if (!preview && settings.soundQuiet) {
        document.body.dataset.soundKind = kind === 'request'
          ? selected === 'own' && !ownBuffer ? 'original' : selected : kind;
        return;
      }
      const version = ++playing;
      audio = audio || new AudioContext();
      clearTimeout(pauseTimer);
      if (ownSource) { ownSource.stop(); ownSource = null; }
      if (audio.state !== 'running') await audio.resume();
      if (version !== playing) return;
      const start = audio.currentTime + 0.01;
      const output = audio.createGain();
      output.gain.value = (settings.volume ?? 100) / 100;
      output.connect(audio.destination);
      const choice = kind === 'request' ? selected : 'original';
      const chosen = choice === 'own' ? buffer || ownBuffer : null;
      let duration = 0.6;
      if (chosen) {
        ownSource = audio.createBufferSource();
        ownSource.buffer = chosen;
        ownSource.connect(output);
        ownSource.start(start);
        duration = chosen.duration;
      } else if (choice === 'mmhm') {
        for (const [at, length, pitches, level] of [
          [0, 0.17, [165, 150], 0.18], [0.2, 0.3, [185, 215, 290], 0.216],
        ]) {
          const osc = audio.createOscillator();
          const filter = audio.createBiquadFilter();
          const gain = audio.createGain();
          osc.type = 'sawtooth';
          filter.type = 'lowpass';
          filter.frequency.value = 520;
          filter.Q.value = 3;
          osc.frequency.setValueAtTime(pitches[0], start + at);
          pitches.slice(1).forEach((pitch, i) => {
            osc.frequency.exponentialRampToValueAtTime(pitch, start + at + length * (i + 1) / (pitches.length - 1));
          });
          gain.gain.setValueAtTime(0.0001, start + at);
          gain.gain.exponentialRampToValueAtTime(level, start + at + 0.04);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + at + length);
          osc.connect(filter).connect(gain).connect(output);
          osc.start(start + at);
          osc.stop(start + at + length);
        }
      } else {
        for (const [freq, at] of CHIMES[kind]) {
          const osc = audio.createOscillator();
          const gain = audio.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0.0001, start + at);
          gain.gain.exponentialRampToValueAtTime(0.07, start + at + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + at + 0.38);
          osc.connect(gain).connect(output);
          osc.start(start + at);
          osc.stop(start + at + 0.4);
        }
      }
      // The last note ends about 0.6 s in.
      pauseTimer = setTimeout(() => audio.suspend().catch(() => {}), (duration + 0.4) * 1000);
    } catch {
      if (kind === 'request' && selected !== 'original') {
        chime('request', 'original');
      }
    }
  }

  // ---------- stop everything ----------

  /** The label that stays on screen while your agents are stopped, with the way out on it. */
  function showStopped(stopped) {
    const said = stopped ? JSON.stringify(stopped) : '';
    if (said === (stoppedBox.dataset.said || '')) return;
    if (stopped && stoppedBox.hidden) announce('All agents are stopped.');
    stoppedBox.dataset.said = said;
    stoppedBox.hidden = !stopped;
    stoppedBox.replaceChildren();
    if (stopped) {
      const sign = el('span', 'stopped-icon');
      sign.append(icon('stop', 15));
      const button = el('button', 'btn btn-resume', 'Let them work');
      button.type = 'button';
      button.addEventListener('click', () => api.resume());
      stoppedBox.append(sign, el('span', 'stopped-title', 'All agents are stopped'), button);
      stoppedBox.append(...stopped.gaps.map((gap) => el('span', 'stopped-gap', gap)));
    }
    report();
  }

  // ---------- short notes ----------

  const NOTES = {
    deny: { tone: 'blocked', icon: 'shield', title: 'Blocked by your rule', rule: 'Never allow' },
    allow: { tone: 'allowed', icon: 'check', title: 'Allowed by your rule', rule: 'Always allow' },
    stop: { tone: 'blocked', icon: 'stop', title: 'Stopped' },
    resume: { tone: 'allowed', icon: 'check', title: 'Agents can work again' },
  };

  /** A short note that something was answered for you, so nothing happens out of sight. */
  function showToast(t) {
    const spec = NOTES[t.action];
    const node = el('div', `toast ${spec.tone}`);
    node.dataset.agent = t.agent;
    const sign = el('div', 'toast-icon');
    sign.append(icon(spec.icon, 15));
    const head = el('div', 'toast-head');
    head.append(el('span', 'toast-title', spec.title), el('span', 'toast-from', [t.agentName, t.project].filter(Boolean).join(' · ')));
    const body = el('div', 'toast-body');
    body.append(head);
    if (t.subject) body.append(el('div', 'toast-text', t.subject));
    const why = [t.pattern && `${spec.rule} ${t.pattern}`, t.note].filter(Boolean).join(' · ');
    if (why) body.append(el('div', 'toast-rule', why));
    node.append(sign, body);
    toastBox.prepend(node);
    while (toastBox.children.length > 3) toastBox.lastElementChild.remove();
    announce(t.agentName ? `${spec.title}: ${t.agentName}, ${lowerFirst(t.title)}` : `${spec.title}. ${why}`);
    report();
    if (settings.capture) return;
    setTimeout(() => {
      node.classList.add('leaving');
      setTimeout(() => {
        node.remove();
        report();
      }, 240);
    }, TOAST_MS);
  }

  // ---------- wiring ----------

  // The options' numbers and the focus ring only show while you use the keyboard.
  const usingKeys = (on) => document.body.classList.toggle('keys', on);
  document.addEventListener('pointerdown', () => usingKeys(false));
  window.addEventListener('blur', () => usingKeys(false));

  // Keys only count for a card you turned to. After an answer the next card may come up while the
  // window still has the keyboard, and what you type then is meant for your own app.
  const turn = () => (turnedTo = shownId);
  document.addEventListener('pointerdown', turn);
  document.addEventListener('focusin', turn);
  window.addEventListener('focus', turn);

  // The shortcuts pause while you write (see main.js).
  const writes = (event) => event.target.tagName === 'TEXTAREA';
  document.addEventListener('focusin', (event) => writes(event) && api.writing(shownId));
  document.addEventListener('focusout', (event) => writes(event) && api.writing(null));

  document.addEventListener('keydown', (event) => {
    // Held down, Enter would go on to press the next question's button.
    if (event.repeat && event.key === 'Enter') event.preventDefault();
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || turnedTo !== shownId) return;
    if (asking) {
      if (busy) return;
      if (event.target.tagName !== 'TEXTAREA') usingKeys(true);
      asking.onKey(event);
      return;
    }
    if (note?.isOpen()) {
      if (!busy) note.onKey(event);
      return;
    }
    const key = event.key.toLowerCase();
    if (stack.querySelector('.card.finished')) {
      if (key === 'escape') leaveCard('close');
      return;
    }
    if (key === 'y') {
      event.preventDefault();
      act('allow');
    } else if (key === 'n') {
      event.preventDefault();
      if (!event.shiftKey) act('deny');
      else if (!busy) note.open();
    }
  });

  if (!api) return;
  api.onOwnSound(loadOwn);
  api.onTrySound(async ({ id, kind, bytes, quiet }) => {
    try {
      const buffer = bytes ? await decodeSound(bytes) : null;
      if (!quiet) await chime('request', kind, buffer);
      api.soundResult(id, 'ok');
    } catch (err) {
      api.soundResult(id, ['long', 'silent'].includes(err.message) ? err.message : 'unreadable');
    }
  });
  new ResizeObserver(report).observe(document.body);
  api.onState(onState);
  api.onOutcome(onOutcome);
  if (api.onToast) api.onToast(showToast);
  api.onKeyboard(() => {
    if (!asking || busy) return;
    usingKeys(true);
    asking.focus();
  });
  api.onVisible((visible) => document.body.classList.toggle('is-hidden', !visible));
  api.onAway((away) => document.body.classList.toggle('away', away));
  api.ready();
})();
