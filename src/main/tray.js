'use strict';

// The tray icon (menu bar on macOS). Its menu is rebuilt each time it opens, so it always
// shows the current state.

const path = require('node:path');
const { Tray, Menu, nativeImage, nativeTheme } = require('electron');

const ASSETS = path.join(__dirname, '..', '..', 'assets', 'tray');
const IS_MAC = process.platform === 'darwin';
const IS_LINUX = process.platform === 'linux';

const TEMPLATES = { paused: 'trayPausedTemplate.png', stopped: 'trayStoppedTemplate.png' };

/** @param {'normal'|'alert'|'paused'|'stopped'} state */
function trayImage(state) {
  if (IS_MAC) {
    // Template images are tinted by macOS; the waiting count is shown as text next to the icon.
    const image = nativeImage.createFromPath(path.join(ASSETS, TEMPLATES[state] || 'trayTemplate.png'));
    image.setTemplateImage(true);
    return image;
  }
  const darkBar = IS_LINUX || (nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ?? nativeTheme.shouldUseDarkColors);
  const suffix = state === 'normal' ? '' : `-${state}`;
  // Linux panels scale the image themselves, so give them the sharpest one.
  const file = `tray-${darkBar ? 'white' : 'black'}${suffix}${IS_LINUX ? '@2x' : ''}.png`;
  return nativeImage.createFromPath(path.join(ASSETS, file));
}

class NodTray {
  /**
   * @param {object} o
   * @param {() => Electron.MenuItemConstructorOptions[]} o.menu
   * @param {() => {state: 'normal'|'alert'|'paused'|'stopped', tooltip: string, count: number}} o.status
   */
  constructor({ menu, status }) {
    this.menu = menu;
    this.status = status;
    this.tray = new Tray(trayImage('normal'));
    if (IS_LINUX) {
      // Most Linux panels only support a static context menu.
      this.tray.setContextMenu(Menu.buildFromTemplate(this.menu()));
    } else {
      this.tray.on('click', () => this.popUp());
      this.tray.on('right-click', () => this.popUp());
    }
    this.refresh();
  }

  popUp() {
    if (IS_LINUX || this.tray.isDestroyed()) return;
    this.tray.popUpContextMenu(Menu.buildFromTemplate(this.menu()));
  }

  refresh() {
    if (this.tray.isDestroyed()) return;
    const { state, tooltip, count } = this.status();
    this.tray.setImage(trayImage(state));
    this.tray.setToolTip(tooltip);
    if (IS_MAC) this.tray.setTitle(count > 0 ? String(count) : '', { fontType: 'monospacedDigit' });
    if (IS_LINUX) this.tray.setContextMenu(Menu.buildFromTemplate(this.menu()));
  }

  destroy() {
    if (!this.tray.isDestroyed()) this.tray.destroy();
  }
}

module.exports = { NodTray, trayImage };
