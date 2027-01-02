'use strict';

// Only open cards count. A quiet hook says nothing about work in another window.
function summarizeLive(requests, finishes) {
  return ['claude', 'codex'].map(agent => {
    const waiting = requests.filter(card => card.agent === agent);
    const times = waiting.map(card => card.receivedAt).filter(Number.isSafeInteger);
    return {
      agent, waiting: waiting.length, finished: finishes.filter(card => card.agent === agent).length,
      oldest: times.length ? Math.min(...times) : null,
    };
  });
}

module.exports = { summarizeLive };
