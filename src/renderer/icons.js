'use strict';

// Hand-drawn 24px stroke icons. Constant markup only: agent text never goes through here.
window.NodIcons = (() => {
  const paths = {
    shell: '<path d="M5 17l5-5-5-5"/><path d="M12.5 18h7"/>',
    edit: '<path d="M13 20h8"/><path d="M16.4 3.6a2.1 2.1 0 0 1 3 3L7.5 18.5 3 20l1.5-4.5Z"/>',
    write:
      '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/><path d="M12 11.5v6"/><path d="M9 14.5h6"/>',
    read: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/>',
    web: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3Z"/>',
    mcp: '<path d="M9 2.5V7"/><path d="M15 2.5V7"/><path d="M6.5 7h11v4a5.5 5.5 0 0 1-11 0Z"/><path d="M12 16.5V21.5"/>',
    agent:
      '<path d="M12 3.5l1.7 4.5 4.5 1.7-4.5 1.7L12 16l-1.7-4.6-4.5-1.7 4.5-1.7Z"/><path d="M18.5 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8Z"/>',
    question:
      '<path d="M12 3.5c5 0 9 3.5 9 8s-4 8-9 8c-1.3 0-2.5-.2-3.6-.7L4 20.5l1.2-3.6A7.6 7.6 0 0 1 3 11.5c0-4.5 4-8 9-8Z"/><path d="M9.8 9.4a2.3 2.3 0 1 1 3.3 2.1c-.7.4-1.1.8-1.1 1.5"/><path d="M12 15.7h.01"/>',
    note: '<path d="M12 3.5c5 0 9 3.5 9 8s-4 8-9 8c-1.3 0-2.5-.2-3.6-.7L4 20.5l1.2-3.6A7.6 7.6 0 0 1 3 11.5c0-4.5 4-8 9-8Z"/><path d="M8.3 10h7.4"/><path d="M8.3 13.4h4.4"/>',
    other: '<path d="M21 7.5l-9-4.5-9 4.5 9 4.5 9-4.5Z"/><path d="M3 7.5v9l9 4.5 9-4.5v-9"/><path d="M12 12v9"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.4.6L11.5 7H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/>',
    alert: '<path d="M10.3 4 2.4 17.6A2 2 0 0 0 4.1 20.6h15.8a2 2 0 0 0 1.7-3L13.7 4a2 2 0 0 0-3.4 0Z"/><path d="M12 9.5v4"/><path d="M12 17h.01"/>',
    check: '<path d="M4.5 12.5l5 5 10-11"/>',
    x: '<path d="M6 6l12 12"/><path d="M18 6 6 18"/>',
    back: '<path d="M9.5 14.5 4.5 9.5l5-5"/><path d="M4.5 9.5H15a5 5 0 0 1 5 5v5"/>',
    shield: '<path d="M12 21.5s7.5-3.6 7.5-9.4V5.6L12 3 4.5 5.6v6.5c0 5.8 7.5 9.4 7.5 9.4Z"/><path d="M9 12l2.2 2.2L15.5 10"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 2"/>',
    stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2.4" fill="currentColor"/>',
    link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
  };

  const template = document.createElement('template');

  function icon(name, size = 16, className = '') {
    template.innerHTML =
      `<svg class="icon ${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" ` +
      `stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
      `${paths[name] || paths.other}</svg>`;
    return template.content.firstChild;
  }

  return { icon };
})();
