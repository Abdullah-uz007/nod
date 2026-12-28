'use strict';

// Reads the agents' transcripts: files with one JSON entry per line. They grow while the agent
// works and can reach hundreds of megabytes, so Nod never loads a whole one. It follows the end,
// or goes backwards from there until it has what it needs.

const fs = require('node:fs');

const MB = 1024 * 1024;
const NEWLINE = 10;

/** What a line holds, or null. Lines can be cut in half, or not be JSON at all. */
function entryOf(line) {
  try {
    const entry = JSON.parse(line);
    return entry && typeof entry === 'object' ? entry : null;
  } catch {
    return null;
  }
}

/** Follows the end of a file. The file doesn't have to be there yet. */
class Tail {
  /**
   * @param {string} file
   * @param {object} [o]
   * @param {number} [o.back]    How many bytes before the end to start. The first line can be cut.
   * @param {number} [o.atOnce]  How many bytes to read in one go.
   */
  constructor(file, { back = 0, atOnce = 4 * MB } = {}) {
    this.file = file;
    this.back = back;
    this.atOnce = atOnce;
    this.position = null;
    this.rest = Buffer.alloc(0);
  }

  /** The lines that were completed since the last call. */
  read() {
    let fd = null;
    try {
      const { size } = fs.statSync(this.file);
      this.position ??= Math.max(0, size - this.back);
      if (size <= this.position) return [];
      fd = fs.openSync(this.file, 'r');
      const chunk = Buffer.alloc(Math.min(size - this.position, this.atOnce));
      const length = fs.readSync(fd, chunk, 0, chunk.length, this.position);
      this.position += length;
      this.rest = Buffer.concat([this.rest, chunk.subarray(0, length)]);
      const end = this.rest.lastIndexOf(NEWLINE) + 1;
      const lines = this.rest.toString('utf8', 0, end).split('\n');
      this.rest = this.rest.subarray(end);
      return lines;
    } catch {
      return []; // not written yet, or gone
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  }
}

/**
 * The lines of a file from the last to the first, as Buffers: most of them are looked at only
 * briefly, and turning them all into text would take longer than reading them.
 * @param {string} file
 * @param {object} [o]
 * @param {number} [o.most]    Give up after this many bytes.
 * @param {number} [o.atOnce]  How many bytes to read in one go.
 */
async function* linesBack(file, { most = 128 * MB, atOnce = MB } = {}) {
  const handle = await fs.promises.open(file, 'r');
  try {
    let { size: end } = await handle.stat();
    const stop = Math.max(0, end - most);
    let later = []; // the end of a line that starts further ahead in the file
    while (end > stop) {
      const start = Math.max(stop, end - atOnce);
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(end - start), 0, end - start, start);
      let right = bytesRead;
      while (right > 0) {
        const newline = buffer.lastIndexOf(NEWLINE, right - 1);
        if (newline === -1) break;
        const line = buffer.subarray(newline + 1, right);
        yield later.length ? Buffer.concat([line, ...later]) : line;
        later = [];
        right = newline;
      }
      later.unshift(buffer.subarray(0, right));
      end = start;
    }
    if (stop === 0) yield Buffer.concat(later);
  } finally {
    await handle.close();
  }
}

/** The first line of a file, or null if it's longer than `most` bytes. */
async function firstLine(file, { most = 4 * MB } = {}) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(Math.min(size, most)), 0, Math.min(size, most), 0);
    const end = buffer.subarray(0, bytesRead).indexOf(NEWLINE);
    return end === -1 ? null : buffer.toString('utf8', 0, end);
  } finally {
    await handle.close();
  }
}

module.exports = { Tail, linesBack, firstLine, entryOf };
