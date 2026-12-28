'use strict';

// The finished cards: one for every chat whose agent stopped after a longer piece of work.
// Nobody has to answer them, so they come after the requests and leave by themselves.
// No Electron in here, so all of it is covered by plain Node tests.

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { Tail } = require('./lines');
const { transcriptOf } = require('./transcript');
const { readFinish, goesOn } = require('./finish');
const { ARM_MS } = require('./controller');

const BACK = 256 * 1024; // bytes: enough of the transcript to see what came right after the finish
const CHATS = 500; // how many chats to remember

const chatOf = (agent, { session_id: id }) => `${agent}:${id}`;

class Finished extends EventEmitter {
  /**
   * @param {object} o
   * @param {import('./server').NodServer} o.server
   * @param {() => number|null} o.after  Seconds an agent has to work for a card. Null: no cards.
   * @param {typeof readFinish} [o.read]
   * @param {number} [o.writeMs]  The transcript's last lines may be written a moment after the hook runs.
   * @param {number} [o.quietMs]  How long to wait when something still runs that the agent waits for.
   *   Usually it goes on when that ends. If nothing happens, you get the card with a note.
   * @param {number} [o.everyMs]  How often to look whether a chat goes on.
   * @param {number} [o.armMs]    How long a new card ignores clicks, so a stray one can't close it.
   * @param {() => number} [o.now]
   */
  constructor({
    server,
    after,
    read = readFinish,
    writeMs = 400,
    quietMs = 5 * 60 * 1000,
    everyMs = 1000,
    armMs = ARM_MS.normal,
    now = () => Date.now(),
  }) {
    super();
    Object.assign(this, { server, after, read, writeMs, quietMs, everyMs, armMs, now });
    this.entries = new Map(); // by chat, the oldest card first; those without one still wait for it
    this.settled = new Map(); // by chat, the last finish you were told about
    this.onFinish = (finish) => this.add(finish);
    // A request means that its chat goes on. (A helper in the background can ask at any time.)
    this.onRequest = ({ agent, payload }) => payload.agent_id || this.drop(chatOf(agent, payload));
    server.on('finish', this.onFinish);
    server.on('request', this.onRequest);
  }

  dispose() {
    this.server.off('finish', this.onFinish);
    this.server.off('request', this.onRequest);
    this.clear();
  }

  /** The cards as the window shows them, oldest first. */
  cards() {
    return [...this.entries.values()].flatMap((entry) => entry.card || []);
  }

  get size() {
    return this.cards().length;
  }

  /** An agent stopped. If it had worked long enough, that's worth a card. */
  async add({ agent, payload, receivedAt }) {
    const chat = chatOf(agent, payload);
    const after = this.after();
    this.drop(chat);
    if (after === null) return;
    const entry = { id: crypto.randomUUID(), chat, finishedAt: receivedAt, waitsFor: null, card: null, link: null, shownAt: null, timer: null };
    this.entries.set(chat, entry);
    const current = () => this.entries.get(chat) === entry;

    await sleep(this.writeMs, null, { ref: false });
    if (!current()) return;
    const finish = await this.read({ agent, payload, finishedAt: receivedAt, since: this.settled.get(chat) }).catch(() => null);
    if (!current()) return;
    entry.waitsFor = finish?.waitsFor;
    if (finish && finish.tookMs < after * 1000) this.settle(entry);
    if (!finish || finish.tookMs < after * 1000 || finish.waitsFor === 'helpers') {
      this.drop(chat);
      return;
    }

    const showAt = finish.waitsFor ? receivedAt + this.quietMs : 0;
    const tail = new Tail(transcriptOf(payload), { back: BACK });
    const look = () => {
      if (tail.read().some((line) => goesOn(agent, line, receivedAt))) {
        this.drop(chat);
      } else if (!entry.card && this.now() >= showAt) {
        entry.link = finish.link;
        entry.card = { ...finish.card, id: entry.id };
        // To the end of the line, so it never takes the place of the card you're looking at.
        this.entries.delete(chat);
        this.entries.set(chat, entry);
        this.emit('change');
      }
    };
    entry.timer = setInterval(look, this.everyMs);
    entry.timer.unref?.();
    look();
  }

  /**
   * You know about this finish now. If something other than you wakes the agent later, what it does
   * then counts as new work. As long as it waits for something, though, the work isn't over.
   */
  settle({ chat, finishedAt, waitsFor }) {
    if (waitsFor) return;
    this.settled.delete(chat);
    this.settled.set(chat, finishedAt);
    if (this.settled.size > CHATS) this.settled.delete(this.settled.keys().next().value);
  }

  /** Takes a chat's card away, or stops one from coming: the chat goes on, or there's a newer finish. */
  drop(chat) {
    const entry = this.entries.get(chat);
    if (!entry) return;
    clearInterval(entry.timer);
    this.entries.delete(chat);
    if (entry.card) this.emit('change');
  }

  /** No cards for now: you paused Nod, or switched them off. */
  clear() {
    for (const chat of [...this.entries.keys()]) this.drop(chat);
  }

  /** The window reports each time a card comes up. Clicks count a moment later. */
  markShown(id) {
    const entry = this.find(id);
    if (entry) entry.shownAt = this.now();
  }

  find(id) {
    return [...this.entries.values()].find((entry) => entry.card && entry.id === id);
  }

  /**
   * You closed a card or went to its chat, or its time is up.
   * @returns {{link: string|null} | null} Null when it's too early for a click, or the card has gone.
   */
  close(id) {
    const entry = this.find(id);
    if (!entry?.shownAt || this.now() - entry.shownAt < this.armMs) return null;
    this.settle(entry);
    this.drop(entry.chat);
    return { link: entry.link };
  }
}

module.exports = { Finished };
