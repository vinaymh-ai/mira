'use strict';
/*
 * Storage: one JSON file, written atomically. No database to install, so the
 * container starts with nothing but Node. If the data folder is not writable
 * Mira keeps running in memory instead of crashing.
 */
const fs = require('fs');
const path = require('path');

const blank = () => ({
  version: 1,
  seq: 0,
  people: [],
  memories: [],
  reminders: [],
  session: { pending: null, lastBatch: null, lastRecall: null },
  settings: { replyLang: 'auto' },
  seeded_at: null,
});

class Store {
  /** @param {string|null} file path of the JSON file, or null for memory only */
  constructor(file) {
    this.file = file;
    this.data = blank();
    this.warned = false;
    if (file) this.load();
  }

  id(prefix) {
    this.data.seq += 1;
    return prefix + '_' + this.data.seq.toString(36) + Math.random().toString(36).slice(2, 6);
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (parsed && Array.isArray(parsed.memories)) this.data = { ...blank(), ...parsed, session: { ...blank().session, ...(parsed.session || {}) } };
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn('[mira] could not read data file, starting fresh:', err.message);
    }
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      if (!this.warned) console.warn('[mira] data folder not writable, keeping memories in RAM only:', err.message);
      this.warned = true;
    }
  }

  reset() {
    this.data = blank();
  }
}

module.exports = { Store, blank };
