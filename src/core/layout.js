'use strict';

// Where the card window goes on screen. Pure math, so it is easy to test.

/** Extra room around the card (in the page's own padding) for its shadow. */
const SHADOW_PAD = 16;
/** Gap between the card's edge and the screen's work area. */
const EDGE_GAP = 6;
const CARD_WIDTH = 380;
const WINDOW_WIDTH = CARD_WIDTH + SHADOW_PAD * 2;

/**
 * @param {object} o
 * @param {'top-right'|'top-center'|'bottom-right'|'bottom-center'} o.position
 * @param {{x:number, y:number, width:number, height:number}} o.workArea
 * @param {number} o.height  Window height the page asked for.
 * @param {number} [o.width]  Less than usual when there's no card, so the window covers no more than it has to.
 * @returns {{x:number, y:number, width:number, height:number}}
 */
function cardBounds({ position, workArea, height, width = WINDOW_WIDTH }) {
  const h = Math.max(1, Math.min(Math.round(height), workArea.height - EDGE_GAP * 2));
  const centered = String(position).endsWith('center');
  const top = String(position).startsWith('top');
  const x = centered
    ? Math.round(workArea.x + (workArea.width - width) / 2)
    : workArea.x + workArea.width - width - EDGE_GAP;
  const y = top ? workArea.y + EDGE_GAP : workArea.y + workArea.height - h - EDGE_GAP;
  return { x, y, width, height: h };
}

module.exports = { cardBounds, WINDOW_WIDTH, CARD_WIDTH, SHADOW_PAD, EDGE_GAP };
