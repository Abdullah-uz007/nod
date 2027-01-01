'use strict';

(() => {
  const api = window.preferences;
  let months = [];
  let enabled = false;
  let generation = 0;

  for (const id of ['creator', 'repository']) {
    $(id).onclick = () => api.request(id).catch(() => { $('status').textContent = 'Couldn’t open GitHub.'; });
  }

  function monthLabel(key) {
    const [year, month] = key.split('-').map(Number);
    return new Date(year, month - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }

  function duration(ms) {
    if (ms > 0 && ms < 1000) return '<1s';
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) return seconds + 's';
    if (seconds < 3600) return Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's';
    return Math.floor(seconds / 3600) + 'h ' + Math.floor(seconds / 60) % 60 + 'm';
  }

  // Draw the same 4:5 image that will be saved. Everything here is a fixed label or an aggregate.
  function draw(summary) {
    const canvas = $('poster');
    const ctx = canvas.getContext('2d');
    const ink = '#faf8ff';
    const lilac = '#c2bdff';
    const mint = '#8cebd2';
    const background = ctx.createLinearGradient(0, 0, 1080, 1350);
    background.addColorStop(0, '#302853');
    background.addColorStop(0.52, '#17162f');
    background.addColorStop(1, '#101221');
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, 1080, 1350);

    function text(value, x, y, size, color = ink, weight = 600) {
      ctx.fillStyle = color;
      ctx.font = weight + ' ' + size + 'px "Segoe UI", system-ui, sans-serif';
      ctx.fillText(value, x, y, 915);
    }

    // Concentric check marks echo the Nod icon.
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 24;
    for (let i = 0; i < 7; i++) {
      const y = 140 + i * 48;
      ctx.strokeStyle = i === 6 ? mint : 'rgba(175,150,255,' + (0.12 + 0.1 * i) + ')';
      ctx.beginPath();
      ctx.moveTo(666, y);
      ctx.lineTo(789, y + 123);
      ctx.lineTo(1070, y - 158);
      ctx.stroke();
    }
    const month = monthLabel(summary.month);
    text('Nod Wrapped', 76, 116, 54);
    text(month, 78, 183, 38, lilac);
    text(String(summary.total), 65, 475, 192, ink, 750);
    text('requests recorded', 80, 555, 46, lilac);
    const max = Math.max(...summary.daily, 1);
    const step = 920 / summary.daily.length;
    summary.daily.forEach((count, i) => {
      const height = Math.max(6, count / max * 165);
      ctx.fillStyle = count === max ? mint : count ? lilac : '#44415e';
      ctx.beginPath();
      ctx.roundRect(80 + i * step, 817 - height, step - 7, height, 5);
      ctx.fill();
    });
    text('Answered by me', 80, 935, 37, lilac);
    text('Blocked by rules', 560, 935, 37, lilac);
    text(String(summary.answered), 76, 1044, 94);
    text(String(summary.ruleBlocked), 556, 1044, 94);
    text('Claude Code  ' + summary.claude + '     /     Codex  ' + summary.codex, 80, 1160, 38, mint);
    text('Nod  ·  Your agents ask. You decide.', 80, 1270, 36, ink);
    canvas.setAttribute('aria-label', month + ', ' + summary.total + ' requests, ' + summary.answered +
      ' answered by me, ' + summary.ruleBlocked + ' blocked by rules. Claude Code ' + summary.claude +
      ', Codex ' + summary.codex);
  }

  function display() {
    const summary = months.find(item => item.month === $('month').value);
    if (!summary) return;
    $('stats').hidden = !summary.total || !$('recap').hidden;
    $('empty').hidden = Boolean(summary.total);
    $('saveStatus').textContent = '';
    $('privacy').textContent = enabled ? 'Based on saved history on this device.' :
      'History is off. Only previously saved activity appears here.';
    if (!summary.total) {
      $('recap').hidden = true;
      $('empty-detail').textContent = enabled ? 'Answer a real request to see your activity. Demo cards are excluded.' :
        'You can turn on recording in History & rules.';
      return;
    }
    $('requests').textContent = summary.total;
    $('answered').textContent = summary.answered;
    $('denied').textContent = summary.denied;
    $('blocked').textContent = summary.ruleBlocked;
    $('allowed').textContent = summary.ruleAllowed;
    $('agents').textContent = 'Claude Code ' + summary.claude + '  ·  Codex ' + summary.codex;
    $('wait').textContent = 'Combined wait time was ' + duration(summary.waitedMs) +
      '. Requests waiting at the same time count separately.';
    const max = Math.max(...summary.daily);
    const active = summary.daily.filter(Boolean).length;
    $('peak').textContent = active + (active === 1 ? ' active day' : ' active days') + '  ·  Daily high of ' + max;
    $('days').replaceChildren();
    summary.daily.forEach((count, i) => {
      const bar = document.createElement('span');
      bar.style.height = Math.max(3, count / max * 57) + 'px';
      bar.title = 'Day ' + (i + 1) + ' · ' + count;
      if (!count) bar.className = 'zero';
      $('days').append(bar);
    });
    if (!$('recap').hidden) draw(summary);
  }

  async function refresh() {
    if ($('insights').hidden) return;
    const revision = ++generation;
    const previous = $('month').value;
    try {
      const data = await api.request('insights');
      if (revision !== generation) return;
      months = data.months;
      enabled = data.enabled;
      $('month').replaceChildren(...months.map(item => new Option(monthLabel(item.month), item.month)));
      if (months.some(item => item.month === previous)) $('month').value = previous;
      display();
    } catch {
      $('privacy').textContent = 'Couldn’t read history. Reopen Insights to try again.';
      $('stats').hidden = $('recap').hidden = true;
    }
  }

  document.querySelector('[data-page="insights"]').addEventListener('click', () => {
    $('recap').hidden = true;
    refresh();
  });
  window.addEventListener('focus', refresh);
  $('month').onchange = display;
  $('wrap').onclick = () => {
    $('recap').hidden = false;
    display();
    $('saveRecap').focus();
  };
  $('backStats').onclick = () => {
    $('recap').hidden = true;
    display();
    $('wrap').focus();
  };
  $('saveRecap').onclick = async () => {
    $('saveRecap').disabled = true;
    try {
      const blob = await new Promise(resolve => $('poster').toBlob(resolve, 'image/png'));
      const saved = await api.request('save-recap', new Uint8Array(await blob.arrayBuffer()));
      $('saveStatus').textContent = saved ? 'Image saved on this device.' : '';
    } catch {
      $('saveStatus').textContent = 'Couldn’t save the PNG. Try another location.';
    } finally {
      $('saveRecap').disabled = false;
    }
  };
})();
