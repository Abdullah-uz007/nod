'use strict';

// The "History & rules" window. Display and forms only: every change goes through the
// main process, which validates it. Text from agents is always set as text, never as HTML.

(() => {
  const api = window.nodPanel;
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  const OUTCOME = {
    allowed: { label: 'Allowed', tone: 'ok' },
    always: { label: 'Always allowed', tone: 'ok' },
    denied: { label: 'Denied', tone: 'no' },
    answered: { label: 'Answered', tone: 'ok' },
    'rule-allowed': { label: 'Allowed by rule', tone: 'ok' },
    'rule-denied': { label: 'Blocked by rule', tone: 'no' },
    deferred: { label: 'Passed to agent', tone: 'muted' },
    elsewhere: { label: 'Answered in agent', tone: 'muted' },
    expired: { label: 'Timed out', tone: 'muted' },
    stopped: { label: 'Stopped', tone: 'no' },
    resumed: { label: 'Working again', tone: 'ok' },
  };
  const BY = { you: 'by you', rule: 'by a rule', agent: 'in the agent', timeout: 'no answer', pause: 'while paused', stop: 'while stopped' };
  const KINDS = { shell: 'Commands', edit: 'File changes', read: 'File reads', web: 'Websites', mcp: 'MCP tools', any: 'Anything' };
  const AGENTS = { any: 'Any agent', claude: 'Claude Code', codex: 'Codex' };
  // In the order Nod checks them.
  const ACTIONS = {
    deny: { label: 'Never allow', tone: 'no', note: 'Why. The agent sees this when the rule blocks it.' },
    ask: { label: 'Always ask', tone: 'careful', note: 'Why. You see this on the card.' },
    allow: { label: 'Always allow', tone: 'ok', note: 'Why you allow this' },
  };
  const COVERAGE = {
    on: 'your rules are checked before every action, in every mode.',
    waiting: "connected, but the rule check hasn't run yet.",
    outdated: 'reconnect it from the tray menu. Until then, rules only apply when it asks for permission.',
    off: "not connected, so your rules don't apply to it. Connect it from the tray menu.",
  };
  const NEXT_STEP = {
    claude: 'Restart sessions that were already open.',
    codex: "Codex runs it once you trust Nod's hooks: Settings → Hooks in the app, /hooks in the terminal.",
  };
  const HELP = {
    shell: '* matches anything: "git push*" covers git push and its options. Never-allow and always-ask rules also look inside chained commands.',
    edit: 'A path in the project. * stays in one folder and ** crosses folders, as in "src/**". Without a folder, ".env*" matches that name anywhere.',
    read: 'A path in the project or a full path, such as ~/.ssh/**. Without a folder, a pattern matches the file name anywhere.',
    web: 'A host name: "*.stripe.com" covers docs.stripe.com and dashboard.stripe.com.',
    mcp: 'server/tool, as in "github/create_pull_request". "github/*" covers every tool of that server.',
    any: 'Checked against commands, file paths, hosts and MCP tools, where * matches anything. Not for always-allow rules.',
  };

  let state = { history: [], rules: [], problems: [], rulesError: null, historyEnabled: true, coverage: [] };
  let filter = 'all';
  let query = '';
  let action = 'deny';
  let noticeTimer = null;

  // ---------- helpers ----------

  function notice(text) {
    const box = $('#notice');
    box.textContent = text;
    box.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      box.hidden = true;
    }, 4200);
  }

  function when(t) {
    const d = new Date(t);
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    let day = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    if (d.toDateString() === now.toDateString()) day = 'Today';
    else if (d.toDateString() === yesterday.toDateString()) day = 'Yesterday';
    return { time: d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }), day };
  }

  function smallButton(label, onClick) {
    const b = el('button', 'mini', label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  // ---------- tabs ----------

  function selectTab(name) {
    for (const tab of $$('[role="tab"]')) {
      const on = tab.getAttribute('aria-controls') === name;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
    }
    $('#history').hidden = name !== 'history';
    $('#rules').hidden = name !== 'rules';
  }

  for (const tab of $$('[role="tab"]')) {
    tab.addEventListener('click', () => selectTab(tab.getAttribute('aria-controls')));
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      const tabs = $$('[role="tab"]');
      const next = tabs[(tabs.indexOf(tab) + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      next.focus();
      selectTab(next.getAttribute('aria-controls'));
    });
  }

  // ---------- history ----------

  function shown(e) {
    if (filter === 'allowed' && !['allowed', 'always', 'rule-allowed'].includes(e.outcome)) return false;
    if (filter === 'denied' && !['denied', 'rule-denied'].includes(e.outcome)) return false;
    if (filter === 'rules' && e.by !== 'rule') return false;
    if (!query) return true;
    return `${e.subject} ${e.note || ''} ${e.project || ''} ${e.title} ${e.agentName || ''}`.toLowerCase().includes(query);
  }

  function historyRow(e) {
    const outcome = OUTCOME[e.outcome] || { label: e.outcome, tone: 'muted' };
    const row = el('li', `row tone-${outcome.tone}`);
    row.dataset.agent = e.agent;

    const time = when(e.t);
    const whenBox = el('div', 'when');
    whenBox.append(el('span', 'time', time.time), el('span', 'day', time.day));

    const what = el('div', 'what');
    const meta = el('div', 'meta');
    meta.append(el('span', 'dot'), el('span', 'agent', e.agentName || e.agent));
    if (e.project) meta.append(el('span', 'sep', '·'), el('span', 'project', e.project));
    meta.append(el('span', 'sep', '·'), el('span', 'kind', e.title));
    if (e.risk && e.risk !== 'none') meta.append(el('span', `risk ${e.risk}`, e.risk === 'danger' ? 'Risky' : 'Careful'));
    // Rules are about what agents do, so there are none for questions and for what you did yourself.
    const words = ['question', 'switch'].includes(e.kind);
    const subject = words ? el('div', 'subject words', e.subject) : el('code', 'subject', e.subject);
    subject.title = e.subject;
    what.append(meta, subject);
    if (e.risk && e.risk !== 'none' && e.reasons && e.reasons.length) what.append(el('div', 'reasons', e.reasons.join(' · ')));
    if (e.rule && e.rule.action === 'ask') {
      what.append(el('div', 'reasons', e.rule.note || `Your rule: always ask about ${e.rule.pattern}`));
    }
    if (e.note) {
      const note = el('div', 'said', `You said: ${e.note}`);
      note.title = e.note;
      what.append(note);
    }

    const result = el('div', 'result');
    result.append(el('span', `chip ${outcome.tone}`, outcome.label));
    const seconds = e.by === 'you' && e.waitedMs ? `${(e.waitedMs / 1000).toFixed(1)} s` : '';
    const by = e.by === 'rule' && e.rule ? `rule ${e.rule.pattern}` : [BY[e.by], seconds].filter(Boolean).join(' · ');
    result.append(el('span', 'by', by));

    row.append(whenBox, what, result);
    if (words) return row;
    const actions = el('div', 'actions');
    actions.append(...Object.keys(ACTIONS).map((a) => smallButton(`${ACTIONS[a].label}…`, () => ruleFrom(e, a))));
    row.append(actions);
    return row;
  }

  function renderHistory() {
    const list = $('#history-list');
    const rows = state.history.filter(shown);
    list.replaceChildren(...rows.slice(0, 500).map(historyRow));
    const all = state.history.filter((e) => e.kind !== 'switch');
    const count = (test) => all.filter(test).length;
    const answered = count((e) => e.outcome === 'answered');
    const counts = [
      `${count((e) => ['allowed', 'always', 'rule-allowed'].includes(e.outcome))} allowed`,
      `${count((e) => ['denied', 'rule-denied'].includes(e.outcome))} denied`,
      ...(answered ? [`${answered} answered`] : []),
      `${count((e) => e.by === 'rule')} decided by rules`,
    ];
    const stats = $('#stats');
    stats.replaceChildren();
    if (all.length) {
      const total = all.length + (all.length === 1 ? ' request' : ' requests');
      for (const label of [total, ...counts]) stats.append(el('span', 'stat', label));
    }
    const filtering = filter !== 'all' || Boolean(query);
    $('#matches').hidden = !filtering && rows.length <= 500;
    $('#reset-search').hidden = !filtering;
    $('#match-count').textContent = rows.length > 500 ? 'Showing the latest 500 of ' + rows.length :
      rows.length + (rows.length === 1 ? ' result' : ' results');
    const empty = $('#history-empty');
    empty.hidden = rows.length > 0;
    if (!state.history.length) {
      empty.textContent = state.historyEnabled
        ? 'Nothing yet. When an agent asks for permission, the request and its answer appear here.'
        : 'History is off. Turn on "Keep history" to record requests and answers on this computer.';
    } else {
      empty.textContent = 'No matches. Try another search or reset your filters.';
    }
    $('#keep').checked = state.historyEnabled;

    const chain = $('#chain');
    const c = state.chain || { ok: true, checked: 0 };
    chain.hidden = !c.checked;
    chain.classList.toggle('broken', !c.ok);
    chain.textContent = c.ok
      ? `Tamper check passed · ${c.checked} ${c.checked === 1 ? 'entry' : 'entries'} checked`
      : `The history was changed outside Nod: entry ${c.brokenAt} from the newest, or one next to it, was edited or removed.`;
  }

  async function ruleFrom(entry, kindOfRule) {
    const rule = await api.suggest(entry.id, kindOfRule);
    if (!rule) {
      notice(
        kindOfRule === 'allow'
          ? "Nod won't suggest an allow rule for this request: it's flagged as risky, chained, or touches several files."
          : "Nod can't suggest a rule for this request. You can still write one on the Rules tab.",
      );
      return;
    }
    fillForm(rule);
    selectTab('rules');
    $('#pattern').focus();
    $('#pattern').select();
  }

  for (const button of $$('[data-filter]')) {
    button.addEventListener('click', () => {
      filter = button.dataset.filter;
      for (const b of $$('[data-filter]')) b.setAttribute('aria-pressed', String(b === button));
      renderHistory();
    });
  }

  $('#reset-search').onclick = () => {
    $('#search').value = '';
    query = '';
    $('[data-filter="all"]').click();
    $('#search').focus();
  };

  $('#search').addEventListener('input', (event) => {
    query = event.target.value.trim().toLowerCase();
    renderHistory();
  });

  $('#keep').addEventListener('change', async (event) => {
    await api.setHistoryEnabled(event.target.checked);
    notice(event.target.checked ? 'History is on.' : 'History is off. Nothing new will be recorded.');
    load();
  });

  $('#export').addEventListener('click', async () => {
    const result = await api.exportHistory();
    if (result && result.ok) notice(`Exported ${result.count} entr${result.count === 1 ? 'y' : 'ies'} to ${result.file}.`);
  });

  $('#clear').addEventListener('click', async () => {
    const result = await api.clearHistory();
    if (result && result.ok) notice('History cleared.');
  });

  // ---------- rules ----------

  function setAction(next) {
    action = next;
    for (const b of $$('[data-action]')) b.setAttribute('aria-pressed', String(b.dataset.action === next));
    const any = $('#kind option[value="any"]');
    any.disabled = next === 'allow';
    if (next === 'allow' && $('#kind').value === 'any') $('#kind').value = 'shell';
    $('#rule-form').dataset.action = next;
    $('#note').placeholder = ACTIONS[next].note;
    updateHelp();
  }

  function updateHelp() {
    $('#pattern-help').textContent = HELP[$('#kind').value] || '';
  }

  function fillForm(rule) {
    setAction(rule.action);
    $('#kind').value = rule.kind;
    $('#pattern').value = rule.pattern;
    $('#agent').value = rule.agent || 'any';
    $('#project').value = rule.project || '';
    $('#note').value = rule.note || '';
    $('#form-error').hidden = true;
    updateHelp();
  }

  function ruleRow(rule) {
    const row = el('li', `rule ${rule.action}`);
    row.append(el('span', `chip ${ACTIONS[rule.action].tone}`, ACTIONS[rule.action].label));
    const body = el('div', 'rule-body');
    body.append(el('code', 'pattern', rule.pattern));
    const meta = [KINDS[rule.kind] || rule.kind, AGENTS[rule.agent] || rule.agent];
    const project = rule.project ? rule.project.split('/').filter(Boolean).pop() : 'every project';
    const metaLine = el('div', 'rule-meta', `${meta.join(' · ')} · ${project}`);
    if (rule.project) metaLine.title = rule.project;
    body.append(metaLine);
    if (rule.note) body.append(el('div', 'rule-note', rule.note));
    const remove = smallButton('Remove', async () => {
      await api.removeRule(rule.id);
      notice(`Removed "${rule.pattern}".`);
      load();
    });
    remove.setAttribute('aria-label', `Remove the rule ${rule.pattern}`);
    row.append(body, remove);
    return row;
  }

  function coverageRow({ agent, state: now, checkedAt }) {
    const row = el('li', now === 'on' ? 'on' : 'off');
    const text = now === 'waiting' ? `${COVERAGE.waiting} ${NEXT_STEP[agent]}` : COVERAGE[now];
    row.append(el('span', 'dot'), el('strong', null, `${AGENTS[agent]}:`), ` ${text}`);
    if (now === 'on' && checkedAt) {
      const { time, day } = when(checkedAt);
      row.title = `Last check: ${day}, ${time}`;
    }
    return row;
  }

  function renderRules() {
    $('#coverage').replaceChildren(...state.coverage.map(coverageRow));
    const sorted = Object.keys(ACTIONS).flatMap((a) => state.rules.filter((r) => r.action === a));
    $('#rule-list').replaceChildren(...sorted.map(ruleRow));
    $('#rule-count').textContent = state.rules.length ? String(state.rules.length) : '';
    const empty = $('#rules-empty');
    empty.hidden = state.rules.length > 0;
    empty.textContent = 'No rules yet. Start with a never-allow rule for something you never want an agent to do.';

    const problems = $('#problems');
    if (state.rulesError) {
      problems.hidden = false;
      problems.textContent = `${state.rulesError}. Until it's fixed, Nod can't tell what you never allow, so it asks you about everything.`;
    } else if (state.problems.length) {
      problems.hidden = false;
      problems.textContent = `rules.json has ${state.problems.length} rule${state.problems.length === 1 ? '' : 's'} Nod can't use: ${state.problems
        .map((p) => `rule ${p.index + 1}, ${p.error.toLowerCase()}`)
        .join('; ')}.`;
    } else {
      problems.hidden = true;
    }

    const projects = [...new Map(state.history.filter((e) => e.cwd).map((e) => [e.cwd, e.project])).entries()].slice(0, 30);
    $('#projects').replaceChildren(
      ...projects.map(([cwd, name]) => {
        const option = el('option');
        option.value = cwd;
        option.label = name || cwd;
        return option;
      }),
    );
  }

  for (const b of $$('[data-action]')) b.addEventListener('click', () => setAction(b.dataset.action));
  $('#kind').addEventListener('change', updateHelp);

  $('#rule-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const rule = {
      action,
      kind: $('#kind').value,
      pattern: $('#pattern').value,
      agent: $('#agent').value,
      project: $('#project').value.trim() || null,
      note: $('#note').value,
    };
    const result = await api.addRule(rule);
    const error = $('#form-error');
    if (!result || !result.ok) {
      error.textContent = (result && result.error) || 'That rule could not be added.';
      error.hidden = false;
      return;
    }
    error.hidden = true;
    $('#pattern').value = '';
    $('#note').value = '';
    notice(`Added: ${ACTIONS[result.rule.action].label.toLowerCase()} "${result.rule.pattern}".`);
    load();
  });

  $('#reveal-rules').addEventListener('click', () => api.reveal('rules'));

  // ---------- start ----------

  function render() {
    renderHistory();
    renderRules();
  }

  async function load() {
    state = await api.load();
    render();
  }

  const mark = $('#mark');
  if (window.NodIcons) mark.append(window.NodIcons.icon('check', 16));
  setAction('deny');
  if (api) {
    api.onChange(() => load());
    load();
  }
})();
