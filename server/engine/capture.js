'use strict';
/*
 * Capture: turn one spoken burst into separate, labelled memories.
 *
 *   "Abhi Rahul se baat hui, client wants the deck by Friday, maine bola
 *    pricing slide main bana dungi. Also idea: reminders at metro stations."
 *
 * becomes a commitment (pricing slide, due Friday, with Rahul) and an idea.
 * Anything Mira is not sure about is saved and flagged "needs a check" with
 * one question, never guessed silently and never dropped.
 */
const { hk, alt, tokenize, cap, shortWords } = require('./text');
const { keysOf, languageMix, keySet, concept, stem, NOUN_CONCEPTS } = require('./lexicon');
const { resolveWhen, tense, stripTime, daysBetween } = require('./time');
const people = require('./people');

const B = "(?<![a-z0-9'])";
const E = "(?![a-z0-9'])";
const R = (src, flags) => new RegExp(B + src + E, flags);

// ---- cleaning -----------------------------------------------------------

const FILLERS = /(^|[\s,])(?:um+|uh+|hmm+|erm+|you know|matlab|basically|yaar|arre|arey|accha toh|achha toh)(?=[\s,.!?]|$),?/gi;
const DAYISH = '(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|aaj|kal|parso|somvar|mangalvar|budhvar|guruvar|shukravar|shanivar|ravivar)';
const NUMISH = '(?:\\d{1,2}(?::\\d{2})?(?:\\s?(?:am|pm|baje))?)';
const SWITCH = '[,.]?\\s+(?:no wait|no no|no,? wait|actually|i mean|sorry|nahi nahi|arre nahi|nahi)[,]?\\s+';
const SELF_FIX = [new RegExp('\\b' + DAYISH + SWITCH + '(' + DAYISH + ')\\b', 'gi'), new RegExp('\\b' + NUMISH + SWITCH + '(' + NUMISH + ')(?=[\\s,.!?]|$)', 'gi')];

// "Tuesday ko dentist, no wait, Wednesday ko dentist": drop the abandoned start
const RESTART = new RegExp('\\b' + DAYISH + '\\b[^.!?]{0,40}?,?\\s+(?:no wait|no no|no,? wait|nahi nahi|arre nahi),?\\s+(?=' + DAYISH + '\\b)', 'gi');

/** Drop filler words and apply spoken self-corrections ("Tuesday, no wait, Wednesday"). */
function clean(text) {
  let t = ' ' + String(text).replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
  t = t.replace(FILLERS, '$1');
  t = t.replace(RESTART, '');
  for (const re of SELF_FIX) t = t.replace(re, '$1');
  t = t.replace(/^\s*(?:okay so|ok so|so|and|well)[,]?\s+/i, '');
  return t.replace(/\s+/g, ' ').replace(/\s+([,.!?])/g, '$1').replace(/^[\s,]+/, '').trim();
}

// ---- splitting ----------------------------------------------------------

const CONNECT = /\s+(?=(?:and\s+)?also,?\s+(?:(?:a|ek|one|random|ek aur)\s+)*(?:idea|remind|i\s|i'|mujhe|maine|main\s|need\s|have\s|note)|one more thing\b|ek aur baat\b|aur ek baat\b|by the way\b|btw\b|(?:random|ek aur|aur ek|another) idea\b)/i;
const LEAD = /^(?:and\s+)?(?:also|one more thing|ek aur baat|aur ek baat|by the way|btw)[,:]?\s*/i;

function splitSegments(text) {
  const t = text.replace(/\b(Prof|Dr|Mr|Mrs|Ms)\.\s/g, '$1 ').replace(/\s*\.{3,}\s*/g, ' … ');
  const out = [];
  for (const sentence of t.split(/(?<=[.!?])\s+|\n+/)) {
    for (let part of sentence.split(CONNECT)) {
      part = part.replace(LEAD, '').trim();
      if (!part) continue;
      const wordCount = part.split(/\s+/).length;
      if (wordCount < 3 && out.length && !/idea/i.test(part)) out[out.length - 1] += ' ' + part;
      else out.push(part);
    }
  }
  return out.map((s) => cap(s.replace(/[\s,;]+$/, '').replace(/\b(Prof|Dr|Mr|Mrs|Ms) (?=\p{Lu})/gu, '$1. ')));
}

// ---- classification -----------------------------------------------------

const MINE_EN = R(alt(
  "i'll", 'i will', 'i need to', 'i have to', 'i must', 'i should', 'i gotta', 'i got to', 'i am going to', "i'm going to", "i'm gonna",
  'let me', 'remind me to', "don't forget to", 'dont forget to', 'note to self', 'need to', 'have to', 'i promised to', 'i promised',
  "we'll", 'we will', 'we should', 'we need to', 'we have to',
));
// Spoken to-dos often start with the verb: "Call Amma tomorrow"
const MINE_IMPERATIVE = new RegExp('^' + alt('call', 'text', 'email', 'pay', 'buy', 'send', 'book', 'renew', 'order', 'message', 'submit', 'finish', 'cancel', 'schedule', 'ping', 'wish', 'reply to', 'follow up', 'pick up') + E + '(?! (?:' + alt('from', 'was', 'is', 'aaya', 'arrived', 'came', 'received', 'mila', 'hua', 'tha', 'thi').slice(3, -1) + ')' + E + ')');
const NOT_INFINITIVE = keySet('pani kitni itni utni jitni apni kahani purani rani nani kitna itna utna jitna apna purana china phone challenge revenge avenge');
const MINE_HI = new RegExp(
  B + "([a-z]*ung[ai])" + E + '|' +
  B + "([a-z]+n[ai]|dene|lene|karne|bhejne|lautane) (?:hai|he|h|hain|tha|padega|chahiye|hoga)" + E + '|' +
  B + "([a-z]*eng[ei])" + E + '|' +
  B + '(' + alt('yaad dilana', 'yaad dila dena', 'promise kiya', 'vada kiya').slice(3, -1) + ')' + E, 'g');
const THEIRS_PRONOUN = R('(?:he|she|they)(?:\'l| vil| is going to| promised| said (?:he|she|they)(?:\'l| vil|\'d| vould))');
const THEIRS_HI = R('[a-z]{2,}eg[ai]');
const NOT_FUTURE_VERB = keySet('omega vega mega');

const IDEA = R(alt('idea', 'what if', 'socha', 'soch raha', 'soch rahi', 'khayal', 'kyun na', 'kyon na', 'we could build', 'imagine if', "wouldn't it be"));
const IDEA_START = /^(?:(?:a|an|ek|one|random|new|naya|another)\s+)*idea\b/i;
const TALK = R(alt(
  'baat hui', 'baat ki', 'baat kari', 'se baat', 'talked to', 'talked with', 'spoke to', 'spoke with', 'met', 'mila', 'mili', 'called',
  'call aaya', 'discussed', 'told me', 'said', 'bola', 'boli', 'kaha', 'bataya', 'meeting with', 'chatted with', 'mentioned', 'caught up',
  'asked me', 'wants', 'pucha', 'poocha', 'one on one',
));
const FEEL = R(alt('i feel', 'feeling', 'felt', 'lag raha', 'lag rahi', 'lagta hai', 'realised', 'realized', 'i learnt', 'i learned', 'grateful', 'proud', 'mehsoos', 'samajh aaya'));
const LEAD_IN = R(alt('maine bola', 'maine kaha', 'maine bol diya', 'maine bola ki', 'maine kaha ki', 'i told', 'i said', 'bola ki', 'kaha ki', 'promise kiya ki', 'ne bola', 'ne kaha', 'ne bola ki', 'ne kaha ki', 'ne bataya'), 'g');
const CLAUSE_END = keySet('and aur but lekin because kyunki so then');
const TASK_PREFIX = /^(?:(?:main|mai|mujhe|mujhko|ki|that|to|i|hum|humein|him|her|them)\s+)+/i;

// "call ... about the rent": an action with nobody to do it to
const NEEDS_TARGET = keySet('call text message email meet pay tell ask remind ping phone');
const TARGET_GAP = keySet('about regarding for on at by tomorrow today tonight kal aaj before after re');

function lastMatch(re, str) {
  let m, last = null;
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  while ((m = g.exec(str))) { last = m; if (m[0] === '') g.lastIndex++; }
  return last;
}

/** Work out what the promise actually is, in the user's own words. */
function taskFromMarker(seg, endChar) {
  const start = seg.at(Math.max(0, endChar - 1)) + 1;
  let end = seg.toks.length;
  for (let i = start; i < seg.toks.length; i++) {
    const t = seg.toks[i];
    if (t.sep || (i - start >= 3 && CLAUSE_END.has(t.k))) { end = i; break; }
  }
  return seg.words(start, end);
}

function taskFromVerb(seg, matchStart, matchEnd) {
  const verbTok = seg.at(Math.max(0, matchEnd - 1));
  let start = Math.max(0, verbTok - 9);
  for (let i = verbTok - 1; i >= start; i--) if (seg.toks[i].sep) { start = i + 1; break; }
  const lead = lastMatch(LEAD_IN, seg.kstr.slice(0, matchStart));
  if (lead) start = Math.max(start, seg.at(lead.index + lead[0].length - 1) + 1);
  return seg.words(start, verbTok + 1);
}

function tidyTask(task) {
  let t = stripTime(task).replace(TASK_PREFIX, '').replace(/^[\s,]+|[\s,.]+$/g, '');
  if (t.split(/\s+/).length < 2) t = stripTime(task).replace(/^[\s,]+|[\s,.]+$/g, '');
  return shortWords(t, 9);
}

/**
 * Analyse one segment. Pure with respect to memories; may read people.
 * Returns the fields of a memory plus anything that needs checking.
 */
function analyse(store, text, ctx, opts = {}) {
  const seg = tokenize(text);
  const k = seg.kstr;
  const { names, uncertain } = people.findNames(store, seg);
  const personKeys = names.map((n) => people.nameKey(n.name));

  // --- what kind of memory is this?
  const kinds = [];
  let task = null, direction = null;

  const mineEn = MINE_EN.exec(k);
  let mineHi = null;
  MINE_HI.lastIndex = 0;
  for (let m; (m = MINE_HI.exec(k));) {
    const word = (m[1] || m[2] || m[3] || m[4] || '').split(' ')[0];
    if (!NOT_INFINITIVE.has(word)) { mineHi = m; break; }
  }
  let theirs = THEIRS_PRONOUN.exec(k);
  if (!theirs) {
    for (const pk of personKeys) {
      const last = pk.split(' ').pop();
      theirs = R(last + "(?:'l|(?: [a-z]+)? (?:vil|is going to|promised|has to|nids to))").exec(k);
      if (theirs) break;
    }
  }
  if (!theirs) { const m = THEIRS_HI.exec(k); if (m && !NOT_FUTURE_VERB.has(m[0])) theirs = m; }

  const ideaMarked = IDEA_START.test(text);
  const imperative = !mineEn && !mineHi && MINE_IMPERATIVE.test(k);
  if (imperative) {
    direction = 'mine';
    const stop = seg.toks.findIndex((t, i) => i >= 3 && t.sep && t.k === '|');
    task = seg.toks.slice(0, stop < 0 ? seg.toks.length : stop).map((t) => (t.k === '~' ? '…' : t.sep ? '' : t.o)).filter(Boolean).join(' ');
  } else if (mineEn || mineHi) {
    direction = 'mine';
    if (mineHi && (!mineEn || mineHi.index < mineEn.index)) task = taskFromVerb(seg, mineHi.index, mineHi.index + mineHi[0].length);
    else task = taskFromMarker(seg, mineEn.index + mineEn[0].length);
  } else if (theirs) {
    direction = 'theirs';
    const hiVerb = /eg[ai]$/.test(theirs[0]);
    task = hiVerb ? taskFromVerb(seg, theirs.index, theirs.index + theirs[0].length) : taskFromMarker(seg, theirs.index + theirs[0].length);
  }
  if (direction && !ideaMarked) kinds.push('commitment');
  if (ideaMarked || IDEA.test(k)) kinds.push('idea');
  if (TALK.test(k)) kinds.push('conversation');
  if (FEEL.test(k)) kinds.push('reflection');
  const type = ideaMarked ? 'idea' : kinds[0] || 'moment';
  if (!kinds.length) kinds.push('moment');
  if (type !== 'commitment') { task = null; direction = null; }
  else task = tidyTask(task || text);

  // --- when?
  const when = resolveWhen(k, ctx, { kal: opts.kal, preferPast: type !== 'commitment' });
  let due_at = null, due_has_time = false, event_at = null;
  if (when) {
    if (type === 'commitment' && !when.past) { due_at = when.at.toISOString(); due_has_time = when.hasTime; }
    else if (when.past && when.relative) event_at = when.at.toISOString();
  }

  // --- what are we unsure about?
  let check = null;
  let confidence = 0.92;
  const gap = seg.toks.findIndex((t) => t.k === '~');
  // a word with no vowel ("grph") was almost certainly misheard; acronyms in capitals are fine
  const garbled = opts.verified ? null : seg.toks.find((t) => !t.sep && t.o.length >= 4 && /^[a-z]+$/.test(t.o) && !/[aeiouy]/.test(t.o));
  let targetVerb = null;
  if (!names.length && !uncertain) {
    for (let i = 0; i < seg.toks.length; i++) {
      const t = seg.toks[i], next = seg.toks[i + 1];
      if (!NEEDS_TARGET.has(t.k)) continue;
      const prev = seg.toks[i - 1];
      if (prev && ['a', 'the', 'ek', 'video', 'fone', 'my', 'that', 'this'].includes(prev.k)) continue;
      if (!next || next.k === '~' || TARGET_GAP.has(next.k)) { targetVerb = { i, word: t.o.toLowerCase() }; break; }
    }
  }
  if (uncertain) {
    confidence -= 0.2;
    check = { kind: 'name', words: [uncertain.word, ...(garbled ? [garbled.o] : [])], suggestion: uncertain.person.name, personId: uncertain.person.id };
  } else if (targetVerb) {
    confidence -= 0.3;
    const rest = seg.words(targetVerb.i + 1, seg.toks.length);
    check = { kind: 'who', words: gap >= 0 ? ['…'] : [targetVerb.word], verb: targetVerb.word, rest: shortWords(stripTime(rest), 6) };
  } else if (gap >= 0 || garbled) {
    confidence -= 0.3;
    check = { kind: 'gap', words: [garbled ? garbled.o : '…'] };
  } else if (when && when.kalUnclear && !opts.kal) {
    confidence -= 0.15;
    check = { kind: 'kal', words: ['kal'] };
  }

  return {
    type, kinds, task, direction, due_at, due_has_time, event_at,
    names: names.map((n) => n.name), keys: keysOf(seg.toks), lang: languageMix(seg.toks, false),
    confidence: Math.round(confidence * 100) / 100, needs_check: !!check, check,
    status: type === 'commitment' ? 'open' : null,
  };
}

/** Topic tags: content words that are not people or dates. */
function topicsOf(text, names) {
  const skip = new Set(names.flatMap((n) => n.split(/\s+/).map(hk)));
  const seen = new Set(), out = [];
  for (const t of tokenize(stripTime(text)).toks) {
    if (t.sep || t.k.length < 4 || skip.has(t.k) || seen.has(t.k) || !/^[a-z]+$/.test(t.k)) continue;
    if (keysOf([t]).length === 0 || /(?:ing|ed)$/.test(t.k)) continue;
    const c = concept(t.k);
    if (c !== stem(t.k) && !NOUN_CONCEPTS.has(c)) continue;
    seen.add(t.k);
    out.push(t.o.toLowerCase());
  }
  return out.sort((a, b) => b.length - a.length).slice(0, 3);
}

/** Build a memory object for one segment and link its people. */
function buildMemory(store, text, ctx, extra = {}) {
  const a = analyse(store, text, ctx, extra.opts);
  const ids = a.names.map((name) => {
    const p = people.ensurePerson(store, name, ctx);
    p.last_mentioned_at = ctx.now.toISOString();
    return p.id;
  });
  return {
    id: extra.id || store.id('m'),
    created_at: extra.created_at || ctx.now.toISOString(),
    event_at: a.event_at,
    type: a.type, kinds: a.kinds,
    original: extra.original || text,
    text,
    english: extra.english || null,
    lang: a.lang,
    people: ids,
    topics: topicsOf(text, a.names),
    keys: a.keys,
    task: a.task, direction: a.direction, status: extra.status || a.status,
    due_at: a.due_at, due_has_time: a.due_has_time,
    confidence: a.confidence, needs_check: a.needs_check, check: a.check,
    batch: extra.batch || null,
  };
}

/**
 * Sentences that simply continue the same story stay in one memory. A new
 * memory starts only where a promise or an idea starts.
 */
function mergePlain(store, segments, ctx) {
  const out = [];
  let prevPlain = false;
  for (const text of segments) {
    const a = analyse(store, text, ctx);
    const plain = a.type !== 'commitment' && a.type !== 'idea';
    if (plain && prevPlain) out[out.length - 1] += ' ' + text;
    else out.push(text);
    prevPlain = plain;
  }
  return out;
}

const SPLIT_TALK = /^(.+?)[,;]?\s+(?:maine (?:bola|kaha|bol diya)|i (?:told|said|promised))\b/i;

/** Run the full capture pipeline on romanised text. Stores the new memories. */
function capture(store, roman, raw, ctx) {
  const fixed = people.applyAliases(store, clean(roman));
  const segments = mergePlain(store, splitSegments(fixed), ctx);
  const batch = store.id('b');
  const memories = [];
  for (const text of segments) {
    const m = buildMemory(store, text, ctx, { batch, original: segments.length === 1 ? raw : text });
    // "Rahul se baat hui, ..., maine bola X kar dungi": the talk and the promise are two cards
    const lead = m.type === 'commitment' && m.kinds.includes('conversation') ? SPLIT_TALK.exec(text) : null;
    if (lead && lead[1].trim().split(/\s+/).length >= 4) {
      const said = cap(lead[1].replace(/[\s,;]+$/, ''));
      const talk = buildMemory(store, said, ctx, { batch, original: said });
      if (talk.type !== 'commitment' && talk.kinds.includes('conversation')) { talk.type = 'conversation'; talk.event_at = null; memories.push(talk); }
    }
    memories.push(m);
  }
  store.data.memories.push(...memories);
  return memories;
}

/** Re-run analysis on an edited memory, keeping its identity and timestamps. */
function reanalyse(store, memory, ctx, opts) {
  const at = { now: new Date(memory.created_at), tz: ctx.tz };
  const next = buildMemory(store, memory.text, at, {
    id: memory.id, created_at: memory.created_at, batch: memory.batch, original: memory.original,
    status: memory.status === 'done' ? 'done' : undefined, english: memory.english, opts: { ...(opts || {}), verified: !!memory.verified },
  });
  Object.assign(memory, next);
  return memory;
}

module.exports = { clean, splitSegments, analyse, buildMemory, capture, reanalyse, tense, daysBetween };
