'use strict';
/*
 * Mira's brain: the LLM and the rule engine working together.
 *
 *   1. Commands, corrections and short answers to Mira's own question go
 *      straight to the rule engine: instant and always the same.
 *   2. Everything else gets ONE LLM call that returns the JSON contract
 *      (intent, query_en, person, date_range, memories[], reply).
 *   3. Capture: the rule engine writes the cards and owns reminders; the LLM
 *      adds text_en, places, topics and uncertain words; every card is embedded.
 *   4. Recall: cosine top 5 on query_en versus text_en, filtered by person and
 *      date, then an answer written only from those cards.
 *
 * If any LLM step fails, the rule engine handles the turn by itself.
 */
const llm = require('./llm');
const engine = require('./engine');
const people = require('./engine/people');
const { parseQuery } = require('./engine/recall');
const { translit, tokenize } = require('./engine/text');
const { keysOf } = require('./engine/lexicon');
const { fmtDate, local } = require('./engine/time');

const TOP_K = 5;
const embedText = (m) => m.english || m.text;
const when = (m) => new Date(m.event_at || m.created_at);
const isoDay = (ctx, d) => local(ctx, d).toISOString().slice(0, 10);

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na * nb) || 1);
}

function dictionary(store) {
  return {
    people: store.data.people.map((p) => ({ name: p.name, aliases: p.aliases.map((a) => a.text) })),
    terms: store.data.terms || [],
  };
}

/** Make sure every memory has an English version and a current embedding. */
async function backfill(store) {
  if (!llm.status().enabled) return 0;
  const mems = store.data.memories;
  const foreign = mems.filter((m) => m.lang !== 'en' && !m.english).slice(0, 40);
  if (foreign.length) {
    try {
      const map = await llm.translate(foreign.map((m) => ({ id: m.id, text: m.text })));
      for (const m of foreign) if (map[m.id]) { m.english = map[m.id]; m.keys = [...new Set([...m.keys, ...keysOf(tokenize(m.english).toks)])]; }
    } catch (err) { console.warn('[mira] translate skipped:', err.message); }
  }
  const stale = mems.filter((m) => !m.embedding || m.emb_src !== embedText(m)).slice(0, 64);
  if (!stale.length) return 0;
  const vecs = await llm.embed(stale.map(embedText));
  stale.forEach((m, i) => { m.embedding = vecs[i]; m.emb_src = embedText(m); });
  store.save();
  return stale.length;
}

/** Attach what the LLM understood to the cards the rule engine just wrote. */
function enrich(store, result, u) {
  const mems = result.cards.map((id) => store.data.memories.find((m) => m.id === id)).filter(Boolean);
  const pool = u.memories.filter((x) => x && typeof x === 'object');
  const words = (s) => new Set(String(s || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
  for (const m of mems) {
    const mine = words(m.task || m.text);
    // pair each card with the LLM memory that shares the most words; two cards may share one
    let best = null, bestScore = 0;
    for (const x of pool) {
      const theirs = words(x.text_original);
      let shared = 0;
      for (const w of mine) if (theirs.has(w)) shared += 1;
      const score = shared < 2 ? 0 : shared + (x.type === m.type ? 2 : 0);
      if (score > bestScore) { best = x; bestScore = score; }
    }
    if (!best) continue;
    if (typeof best.text_en === 'string' && best.text_en.trim()) {
      m.english = best.text_en.trim().slice(0, 600);
      m.keys = [...new Set([...m.keys, ...keysOf(tokenize(m.english).toks)])];
    }
    const list = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim().slice(0, 40)) : []);
    m.places = list(best.places).slice(0, 4);
    m.topics = [...new Set([...(m.topics || []), ...list(best.topics).map((t) => t.toLowerCase())])].slice(0, 5);
    if (m.needs_check && m.check) {
      const heard = list(best.uncertain_words).filter((w) => m.text.toLowerCase().includes(w.toLowerCase()));
      m.check.words = [...new Set([...m.check.words, ...heard])];
      const q = typeof best.clarify_question === 'string' ? best.clarify_question.trim() : '';
      const pending = store.data.session.pending;
      // one question only: use the model's wording when it is a short question about this card
      if (q && /\?$/.test(q) && q.split(/\s+/).length <= 14 && ['name', 'gap'].includes(m.check.kind) && pending && pending.memoryId === m.id) {
        m.check.question = q;
        result.reply = (result.lang === 'hinglish' ? 'Save kiya. ' : 'Saved. ') + q;
      }
    }
  }
}

const NO_MATCH = "I don't have anything on that.";
const out = (reply, sources, extra = {}) => ({ kind: 'recall', reply, lang: 'en', cards: [], sources, question: false, ...extra });

/** Semantic recall. Returns null when it cannot run, so the rule engine can answer instead. */
async function recall(store, raw, u, ctx, turns) {
  const sess = store.data.session;
  const q = parseQuery(store, translit(raw), ctx);
  let personIds = q.personIds;
  if (!personIds.length && typeof u.person === 'string' && u.person.trim()) {
    const p = people.findPerson(store, people.nameKey(u.person));
    if (p) personIds = [p.id];
  }
  let range = q.range ? { from: q.range.from, to: q.range.to } : null;
  if (!range && u.date_range && u.date_range.from && u.date_range.to) {
    const from = new Date(u.date_range.from + 'T00:00:00Z').getTime() - ctx.tz * 60000;
    const to = new Date(u.date_range.to + 'T00:00:00Z').getTime() - ctx.tz * 60000 + 86400000;
    if (Number.isFinite(from) && Number.isFinite(to) && to > from) range = { from: new Date(from), to: new Date(to) };
  }
  sess.lastRecall = { personId: personIds[0] || null };

  const all = store.data.memories.filter((m) => Array.isArray(m.embedding));
  if (!all.length) return null;
  const [qv] = await llm.embed([String(u.query_en || raw).slice(0, 500)]);
  const rank = (list) => list.map((m) => ({ m, score: cosine(qv, m.embedding) })).sort((a, b) => b.score - a.score);

  const byPerson = personIds.length ? all.filter((m) => personIds.some((id) => m.people.includes(id))) : all;
  const inRange = range ? byPerson.filter((m) => when(m) >= range.from && when(m) < range.to) : byPerson;
  const closest = () => { const r = rank(byPerson.length ? byPerson : all)[0]; return out(NO_MATCH + ' Closest memory:', [r.m.id], { miss: true }); };
  if (!inRange.length) return closest();

  const top = rank(inRange).slice(0, TOP_K);
  const today = isoDay(ctx, ctx.now);
  const name = (id) => { const p = people.getPerson(store, id); return p ? p.name : null; };
  const cards = top.map(({ m }) => ({
    id: m.id, date: fmtDate(when(m), ctx) + (isoDay(ctx, when(m)) === today ? ' (today)' : ''), type: m.type,
    text: m.text, text_en: m.english || undefined, people: m.people.map(name).filter(Boolean),
    status: m.type === 'commitment' ? m.status : undefined,
    owner: m.type === 'commitment' ? (m.direction === 'theirs' ? 'them' : 'me') : undefined,
  }));
  const a = await llm.answer(raw, cards, { today, turns });
  const ids = new Set(top.map((t) => t.m.id));
  const used = a.used_ids.filter((id) => ids.has(id)).slice(0, 3);
  if (!a.found || !a.answer || !used.length) return closest();
  return out(a.answer.split(/(?<=[.!?])\s+/).slice(0, 3).join(' '), used);
}

/** Handle one utterance. Same result shape as the rule engine's handle(). */
async function utter(store, raw, ctx) {
  const sess = store.data.session;
  const turns = Array.isArray(sess.turns) ? sess.turns : [];
  let result = null, via = 'rules';

  if (llm.status().enabled && !engine.isFast(store, raw)) {
    let u = null;
    try {
      u = await llm.understand(raw, { today: isoDay(ctx, ctx.now), dictionary: dictionary(store), turns });
    } catch (err) { console.warn('[mira] LLM understand failed, using rules:', err.message); }

    if (u) {
      via = 'llm';
      const roman = translit(raw);
      const asking = u.intent === 'recall' || engine.isQuestion(roman, tokenize(roman).kstr);
      if (asking) {
        sess.pending = null; // a new question drops whatever Mira was waiting on
        try { result = await recall(store, raw, u, ctx, turns); } catch (err) { console.warn('[mira] semantic recall failed, using rules:', err.message); }
      } else if (u.intent === 'unclear' && tokenize(roman).toks.filter((t) => !t.sep).length <= 6) {
        sess.pending = { type: 'save_or_ask', text: roman };
        result = { kind: 'clarify', reply: 'Save this, or are you asking me?', lang: 'en', cards: [], sources: [], question: true };
      }
      if (!result) {
        result = engine.handle(store, raw, ctx);
        if (result.kind === 'capture') {
          try { enrich(store, result, u); } catch (err) { console.warn('[mira] enrich skipped:', err.message); }
          try { await backfill(store); } catch (err) { console.warn('[mira] embedding skipped:', err.message); }
        }
      }
    }
  }
  if (!result) {
    result = engine.handle(store, raw, ctx);
    // corrections and re-captures change text: refresh those embeddings without holding up the reply
    if (llm.status().enabled) backfill(store).catch((err) => console.warn('[mira] embedding skipped:', err.message));
  }

  result.via = via;
  sess.turns = [...turns, { user: String(raw).slice(0, 300), mira: String(result.reply).slice(0, 300) }].slice(-5);
  return result;
}

module.exports = { utter, backfill, dictionary, cosine };
