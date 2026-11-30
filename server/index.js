'use strict';
/*
 * Mira server. Plain Node http, zero dependencies: `docker compose up` has
 * nothing to download beyond the Node image, and the app starts with no keys
 * and no .env file.
 */
require('./env').load();
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Store } = require('./store');
const { seed } = require('./seed');
const { handle } = require('./engine');
const people = require('./engine/people');
const llm = require('./llm');
const brain = require('./brain');
const tts = require('./tts');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DEFAULT_TZ = Number.isFinite(Number(process.env.TZ_OFFSET_MINUTES)) && process.env.TZ_OFFSET_MINUTES !== '' && process.env.TZ_OFFSET_MINUTES !== undefined
  ? Number(process.env.TZ_OFFSET_MINUTES) : 330; // IST
const PUBLIC = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

const store = new Store(path.join(DATA_DIR, 'mira.json'));
if (!store.data.seeded_at && !store.data.memories.length && process.env.SEED_DEMO !== 'false') {
  const n = seed(store, new Date(), DEFAULT_TZ);
  store.save();
  console.log(`[mira] seeded ${n} demo memories`);
}

const tzOf = (v) => { const n = Number(v); return Number.isFinite(n) && n >= -720 && n <= 840 ? n : DEFAULT_TZ; };

function state() {
  const d = store.data;
  const counts = new Map();
  for (const m of d.memories) for (const id of m.people) counts.set(id, (counts.get(id) || 0) + 1);
  return {
    memories: [...d.memories].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).map(lean),
    terms: d.terms || [],
    people: d.people.map((p) => ({ ...p, count: counts.get(p.id) || 0 })).sort((a, b) => b.count - a.count),
    reminders: d.reminders,
    settings: d.settings,
    pending: d.session.pending ? { type: d.session.pending.type, kind: d.session.pending.kind || null } : null,
    engine: { name: llm.status().enabled ? 'LLM understanding and semantic recall, with the built-in rule engine as guardrail' : 'Built-in rule engine (no API key needed)', llm: llm.status(), tts: tts.enabled(), embedded: d.memories.filter((m) => Array.isArray(m.embedding)).length },
    now: new Date().toISOString(),
  };
}

/** A memory without its 1536 numbers: the browser never needs the vector. */
function lean(m) { const { embedding, emb_src, ...rest } = m; return { ...rest, embedded: Array.isArray(embedding) }; }

function send(res, code, body, headers = {}) {
  const json = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(json);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 200 * 1024) { reject(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) || {}); } catch (e) { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'Forbidden' });
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(buf);
  });
}

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // after "api"
  const method = req.method;
  const d = store.data;
  const ok = () => { store.save(); send(res, 200, state()); };

  if (method === 'GET' && parts[0] === 'state') return send(res, 200, state());

  if (method === 'GET' && parts[0] === 'export') {
    return send(res, 200, JSON.stringify({ exported_at: new Date().toISOString(), people: d.people, terms: d.terms || [], memories: d.memories.map(lean), reminders: d.reminders }, null, 2), { 'content-disposition': 'attachment; filename="mira-export.json"' });
  }

  // No login in this demo, so refuse state changes sent by another site's page (CSRF).
  if (method !== 'GET') {
    const origin = req.headers.origin;
    let sameSite = !origin;
    try { if (origin) sameSite = new URL(origin).host === req.headers.host; } catch (e) { sameSite = false; }
    if (!sameSite) return send(res, 403, { error: 'Forbidden' });
  }

  const body = method === 'GET' ? {} : await readBody(req);

  if (method === 'POST' && parts[0] === 'utter') {
    const text = typeof body.text === 'string' ? body.text : '';
    const result = await brain.utter(store, text, { now: new Date(), tz: tzOf(body.tz) });
    store.save();
    return send(res, 200, { result, state: state() });
  }

  if (method === 'POST' && parts[0] === 'tts') {
    try {
      const wav = await tts.speak(body.text, body.lang);
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length, 'cache-control': 'no-store' });
      return res.end(wav);
    } catch (err) {
      console.warn('[mira] Sarvam TTS failed, browser voice takes over:', err.message);
      return send(res, 502, { error: 'Voice service unavailable' });
    }
  }

  if (parts[0] === 'memories' && parts[1]) {
    const m = d.memories.find((x) => x.id === parts[1]);
    if (!m) return send(res, 404, { error: 'Memory not found' });
    if (method === 'DELETE') {
      d.memories = d.memories.filter((x) => x.id !== m.id);
      d.reminders = d.reminders.filter((r) => r.memory_id !== m.id);
      if (d.session.pending && d.session.pending.memoryId === m.id) d.session.pending = null;
      return ok();
    }
    if (method === 'POST') {
      if (body.status === 'done' || body.status === 'open') { if (m.type === 'commitment') m.status = body.status; }
      if (body.needs_check === false) { m.needs_check = false; m.check = null; if (d.session.pending && d.session.pending.memoryId === m.id) d.session.pending = null; }
      return ok();
    }
  }

  if (parts[0] === 'reminders' && parts[1]) {
    const r = d.reminders.find((x) => x.id === parts[1]);
    if (!r) return send(res, 404, { error: 'Reminder not found' });
    if (method === 'DELETE') d.reminders = d.reminders.filter((x) => x.id !== r.id);
    else if (method === 'POST' && parts[2] === 'ack') r.delivered = true;
    return ok();
  }

  if (parts[0] === 'people' && parts[1] && parts[2] === 'alias') {
    const p = d.people.find((x) => x.id === parts[1]);
    const alias = typeof body.alias === 'string' ? body.alias.trim().slice(0, 40) : '';
    if (!p || !alias) return send(res, 400, { error: 'Person and alias are required' });
    if (method === 'POST') people.addAlias(p, alias);
    else if (method === 'DELETE') p.aliases = p.aliases.filter((a) => a.text.toLowerCase() !== alias.toLowerCase());
    return ok();
  }

  if (parts[0] === 'terms') {
    const term = typeof body.term === 'string' ? body.term.trim().slice(0, 40) : '';
    if (!term) return send(res, 400, { error: 'A term is required' });
    d.terms = (d.terms || []).filter((t) => t.toLowerCase() !== term.toLowerCase());
    if (method === 'POST') d.terms.push(term);
    return ok();
  }

  if (method === 'POST' && parts[0] === 'settings') {
    if (['auto', 'en', 'hinglish'].includes(body.replyLang)) d.settings.replyLang = body.replyLang;
    return ok();
  }

  if (method === 'POST' && parts[0] === 'reset') {
    const settings = d.settings;
    store.reset();
    store.data.settings = settings;
    if (body.mode !== 'empty') seed(store, new Date(), tzOf(body.tz));
    else store.data.seeded_at = new Date().toISOString();
    await brain.backfill(store).catch((err) => console.warn('[mira] embedding skipped:', err.message));
    return ok();
  }

  return send(res, 404, { error: 'Unknown route' });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/healthz') return send(res, 200, { ok: true });
  if (url.pathname.startsWith('/api/')) {
    return api(req, res, url).catch((err) => {
      if (!err.status) console.error('[mira] request failed:', err);
      if (!res.headersSent) send(res, err.status || 500, { error: err.status ? err.message : 'Something went wrong on the server.' });
    });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
  return serveStatic(req, res, url.pathname);
});

process.on('uncaughtException', (err) => console.error('[mira] uncaught:', err));
process.on('unhandledRejection', (err) => console.error('[mira] unhandled:', err));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { store.save(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1500).unref(); });

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[mira] listening on http://localhost:${PORT}`);
  console.log('[mira] ' + llm.status().label);
  console.log('[mira] ' + (tts.enabled() ? 'Spoken replies: Sarvam Bulbul, browser voice as fallback.' : 'Spoken replies: browser voice (SARVAM_API_KEY not set).'));
  brain.backfill(store).then((n) => { if (n) console.log(`[mira] embedded ${n} memories`); }).catch((err) => console.warn('[mira] embedding skipped:', err.message));
});

module.exports = { server, store };
