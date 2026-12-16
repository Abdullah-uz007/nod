'use strict';

// Global shortcut helpers: which accelerators we accept and how to show them on each OS.

const DEFAULT_KEYS = Object.freeze({ allow: 'CommandOrControl+Alt+Y', deny: 'CommandOrControl+Alt+N' });

const MODIFIERS = ['CommandOrControl', 'CmdOrCtrl', 'Command', 'Cmd', 'Control', 'Ctrl', 'Alt', 'Option', 'Shift', 'Super', 'Meta'];
const KEY =
  '(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Enter|Return|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|Tab)';
const ACCELERATOR = new RegExp(`^(?:(?:${MODIFIERS.join('|')})\\+){1,3}${KEY}$`, 'i');

/** A global shortcut must use Ctrl, Cmd, Alt or Super, so it can never swallow normal typing. */
function isValidAccelerator(value) {
  if (typeof value !== 'string' || !ACCELERATOR.test(value)) return false;
  const mods = value.split('+').slice(0, -1).map((m) => m.toLowerCase());
  return mods.some((m) => m !== 'shift');
}

const MAC_SYMBOL = {
  commandorcontrol: '⌘',
  cmdorctrl: '⌘',
  command: '⌘',
  cmd: '⌘',
  super: '⌘',
  meta: '⌘',
  control: '⌃',
  ctrl: '⌃',
  alt: '⌥',
  option: '⌥',
  shift: '⇧',
};
const MAC_ORDER = ['⌃', '⌥', '⇧', '⌘'];

const KEY_NAMES = { return: 'Enter', escape: 'Esc', pageup: 'PgUp', pagedown: 'PgDn' };

function keyName(key) {
  const k = key.toLowerCase();
  if (KEY_NAMES[k]) return KEY_NAMES[k];
  return key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1);
}

/** "CommandOrControl+Alt+Y" -> "⌥⌘Y" on macOS, "Ctrl+Alt+Y" elsewhere. */
function keyLabel(accelerator, platform = process.platform) {
  if (!isValidAccelerator(accelerator)) return '';
  const parts = accelerator.split('+');
  const key = keyName(parts.pop());
  const mods = parts.map((m) => m.toLowerCase());
  if (platform === 'darwin') {
    const symbols = [...new Set(mods.map((m) => MAC_SYMBOL[m]))].sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
    return symbols.join('') + key;
  }
  const names = mods.map((m) => {
    if (m === 'commandorcontrol' || m === 'cmdorctrl' || m === 'control' || m === 'ctrl') return 'Ctrl';
    if (m === 'alt' || m === 'option') return 'Alt';
    if (m === 'shift') return 'Shift';
    return platform === 'win32' ? 'Win' : 'Super';
  });
  const order = ['Ctrl', 'Win', 'Super', 'Alt', 'Shift'];
  return [...new Set(names)].sort((a, b) => order.indexOf(a) - order.indexOf(b)).concat(key).join('+');
}

module.exports = { DEFAULT_KEYS, isValidAccelerator, keyLabel };
