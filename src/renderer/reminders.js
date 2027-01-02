'use strict';

// Only schedule future nudges. A queued request may already be several minutes old.
function scheduleReminders(card, mode, notify, now = Date.now) {
  const timers = [];
  if (card && card.kind !== 'finished' && ['quiet', 'once', 'twice'].includes(mode)) {
    const start = now();
    const end = card.receivedAt + card.timeoutMs;
    const steps = { quiet: [30], once: [30, 120], twice: [30, 120, 300] };
    for (const seconds of steps[mode]) {
      const due = card.receivedAt + seconds * 1000;
      if (due <= start || due >= end) continue;
      timers.push(setTimeout(() => {
        const time = now();
        if (time < end && time - due < 5000) notify(seconds > 30);
      }, due - start));
    }
  }
  return () => timers.forEach(clearTimeout);
}

if (typeof module !== 'undefined') module.exports = scheduleReminders;
