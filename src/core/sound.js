'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { nodHome } = require('./config');
const MAX_BYTES = 2 * 1024 * 1024;

function ownPath(home = nodHome()) {
  return path.join(home, 'sound', 'own');
}

function readPicked(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || !stat.size) throw new Error('unreadable');
    if (stat.size > MAX_BYTES) throw new Error('big');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw new Error('unreadable');
      offset += count;
    }
    return bytes;
  } finally { fs.closeSync(fd); }
}

function readOwn(home) {
  try { return readPicked(ownPath(home)); } catch { return null; }
}

function saveOwn(bytes, home) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES) throw new Error('unreadable');
  const file = ownPath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    try { fs.unlinkSync(temp); } catch { /* renamed, or could not be written */ }
  }
}

module.exports = { MAX_BYTES, readPicked, readOwn, saveOwn, ownPath };
