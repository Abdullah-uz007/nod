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

  function drawActivity({ month, daily }) {
    const today = new Date();
    const [year, number] = month.split('-').map(Number);
    const current = today.getFullYear() === year && today.getMonth() + 1 === number;
    const length = current ? today.getDate() : daily.length;
    const max = Math.max(...daily);
    const ceiling = Math.ceil(max / 2) * 2;
    const label = monthLabel(month).slice(0, 3);
    const cursor = $('cursor');
    const days = $('days');
    const dates = $('dates');
    days.replaceChildren();
    dates.replaceChildren();
    $('scale').replaceChildren();
    for (const level of [ceiling, ceiling / 2, 0]) {
      const tick = document.createElement('span');
      tick.textContent = level;
      $('scale').append(tick);
    }
    daily.forEach((count, index) => {
      const bar = document.createElement('span');
      bar.style.height = count ? (100 * count / ceiling) + '%' : '2px';
      if (!count) bar.className = 'zero';
      if (index >= length) bar.className = 'future';
      days.append(bar);
      const tick = document.createElement('span');
      if ((index % 7 === 0 && daily.length - index > 4) || index === daily.length - 1) {
        tick.textContent = index + 1;
      }
      dates.append(tick);
    });

    const peak = daily.indexOf(max);
    let selected = peak;
    function highlight(index) {
      days.children[selected].classList.remove('selected');
      selected = index;
      days.children[index].classList.add('selected');
      cursor.value = index + 1;
      const value = label + ' ' + (index + 1) + ' · ' + daily[index] + (daily[index] === 1 ? ' request' : ' requests');
      $('peak').textContent = (daily[index] === max ? 'Peak · ' : '') + value;
      cursor.setAttribute('aria-valuetext', value);
    }
    cursor.max = length;
    cursor.style.width = (100 * length / daily.length) + '%';
    cursor.oninput = () => highlight(cursor.valueAsNumber - 1);
    cursor.onpointermove = (event) => {
      const index = Math.floor(event.offsetX / cursor.clientWidth * length);
      highlight(Math.max(0, Math.min(length - 1, index)));
    };
    cursor.onclick = event => {
      if (event.detail) cursor.onpointermove(event);
    };
    cursor.onpointerleave = () => {
      if (document.activeElement !== cursor) highlight(peak);
    };
    cursor.onblur = () => highlight(peak);
    highlight(peak);
  }

  function display() {
    const summary = months.find(item => item.month === $('month').value);
    if (!summary) return;
    $('stats').hidden = !summary.total || !$('recap').hidden;
    $('empty').hidden = Boolean(summary.total);
    $('saveStatus').textContent = '';
    $('privacy').textContent = enabled ? 'Local history · Overlapping waits count separately.' :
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
    $('claudeCount').textContent = summary.claude;
    $('codexCount').textContent = summary.codex;
    $('share').style.width = (100 * summary.claude / summary.total) + '%';
    $('wait').textContent = duration(summary.waitedMs);
    $('active').textContent = summary.daily.filter(Boolean).length;
    drawActivity(summary);
    if (!$('recap').hidden) draw(summary);
  }

  function showWeek({ daily, allowed, denied, other }) {
    const total = allowed + denied + other;
    $('weekly').hidden = !total;
    $('weekCounts').textContent = [total + ' total', allowed + ' allowed', denied + ' denied',
      other + ' other'].join(' · ');
    const today = new Date();
    const start = new Date(today);
    start.setDate(start.getDate() - 6);
    const format = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
    $('weekRange').textContent = format.formatRange(start, today);
    const peak = Math.max(1, ...daily);
    const labels = [];
    $('weekBars').replaceChildren(...daily.map((count, i) => {
      const bar = document.createElement('i');
      const date = new Date(start);
      date.setDate(start.getDate() + i);
      bar.title = date.toLocaleDateString(undefined, { weekday: 'short' }) + ' · ' + count;
      labels.push(bar.title);
      bar.style.height = Math.max(3, 36 * count / peak) + 'px';
      if (!count) bar.style.opacity = '0.25';
      return bar;
    }));
    $('weekBars').setAttribute('aria-label', labels.join(', '));
  }

  async function refresh() {
    if ($('insights').hidden) return;
    const revision = ++generation;
    const previous = $('month').value;
    try {
      const data = await api.request('insights');
      if (revision !== generation) return;
      showWeek(data.week);
      months = data.months;
      enabled = data.enabled;
      $('month').replaceChildren(...months.map(item => new Option(monthLabel(item.month), item.month)));
      if (months.some(item => item.month === previous)) $('month').value = previous;
      display();
    } catch {
      $('weekly').hidden = true;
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
