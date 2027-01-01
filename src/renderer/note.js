'use strict';

// "Deny with a note": a small button next to Deny opens a field on the card, where you tell the
// agent what to do instead. Your words go out with the no. Without any, it's a plain no.

window.NodNote = (() => {
  const { icon } = window.NodIcons;

  const STRAY_MS = 250; // the second click of a double click isn't meant for the button that's there now
  const NEAR_END = 60; // with this many characters left, the field starts to count them

  /**
   * Adds the field to a card.
   * @param {object} card
   * @param {HTMLElement} root
   * @param {object} app  What app.js shares: `el`, `button` and `deny(note)`.
   * @returns {{ opener: HTMLElement, isOpen: () => boolean, open: () => void, discuss: () => void, onKey: (event: KeyboardEvent) => void }}
   */
  function build(card, root, { el, button, deny }) {
    const opener = el('button', 'btn btn-note');
    opener.type = 'button';
    opener.title = 'Deny with a note';
    opener.setAttribute('aria-label', opener.title);
    opener.append(icon('note', 16), el('span', null, 'Note'));
    opener.addEventListener('click', open);

    const field = el('textarea');
    field.rows = 1;
    field.maxLength = card.noteMax;
    field.placeholder = `What should ${card.agentName} do instead?`;
    field.setAttribute('aria-label', `Your note for ${card.agentName}`);
    field.addEventListener('input', refresh);
    const row = el('label', 'option own');
    row.append(field);

    const send = button('btn btn-send', 'Deny', 'Enter', () => deny(field.value.trim()));
    const actions = el('div', 'actions');
    actions.append(button('btn btn-back', 'Back', 'Esc', close), send);
    const box = el('div', 'note');
    box.append(row, actions);
    root.append(box);

    const isOpen = () => root.classList.contains('noting');

    function refresh() {
      const written = field.value.trim() !== '';
      row.classList.toggle('chosen', written);
      const left = field.maxLength - field.value.length;
      if (left < NEAR_END) row.dataset.left = `${left} left`;
      else delete row.dataset.left;
      send.firstChild.textContent = written ? 'Deny with note' : 'Deny';
    }

    function show(on, focused) {
      root.classList.toggle('noting', on);
      root.classList.add('settling');
      setTimeout(() => root.classList.remove('settling'), STRAY_MS);
      focused.focus();
    }

    function discuss() {
      if (!field.value.trim()) {
        field.value = 'Pause this action. Ask me in Codex chat how to proceed and wait for my reply.';
        refresh();
      }
      open();
    }

    function open() {
      show(true, field);
    }

    /** Back to the other answers. What you wrote stays in the field, but only this field sends it. */
    function close() {
      show(false, opener);
    }

    /** Enter sends and Escape goes back. All the rest is for writing. */
    function onKey(event) {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      } else if (event.key === 'Enter' && !event.shiftKey && event.target === field) {
        event.preventDefault();
        send.click();
      }
    }

    return { opener, isOpen, open, discuss, onKey };
  }

  return { build };
})();
