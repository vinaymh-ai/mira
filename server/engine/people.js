'use strict';
/*
 * People: finding names in speech, linking spoken variants to one person,
 * and catching misheard names ("Raul" for "Rahul") before they become a
 * wrong memory.
 */
const { hk, lev, cap } = require('./text');
const { NOT_NAME, STOP, KINSHIP, HONORIFIC, HINDI_MARKERS, keySet } = require('./lexicon');
const { DAY_ALT } = require('./time');

const TITLES = keySet('prof professor dr doctor mr mrs ms');
const DAY_RE = new RegExp('^' + DAY_ALT + '$');

// Hindi postposition patterns: "<name> se baat", "<name> ne bola", "<name> ko bhejna"
const AFTER_SE = keySet('baat mila mili milna milne milunga milungi milenge pucha puchna poocha poochna bola kaha suna');
const AFTER_NE = keySet('bola boli kaha kahi bataya batayi pucha poocha bheja bheji diya di promise');
const AFTER_KO = keySet('call bolna batana bhejna bhejni bhejne dena deni dene message text mail email yaad paise paisa rupaye phone bata bol bhej de milna');
// English patterns: "with <Name>", "<Name> said"
const BEFORE_NAME = keySet('with told call called meet met text texted email emailed ask asked remind pay paid message messaged pinged ping from owe owes');
const AFTER_NAME = keySet("told said asked wants wanted called mentioned texted will promised says thinks ne sent gave");

function nameKey(name) {
  return String(name).split(/\s+/).map(hk).filter((k) => k && !TITLES.has(k.replace(/\./g, ''))).join(' ') || hk(name);
}

function allKeys(person) {
  return [person.key, ...person.aliases.map((a) => a.key)];
}

function findPerson(store, key) {
  return store.data.people.find((p) => allKeys(p).includes(key)) || null;
}

function getPerson(store, id) {
  return store.data.people.find((p) => p.id === id) || null;
}

function ensurePerson(store, name, ctx) {
  const key = nameKey(name);
  let p = findPerson(store, key);
  if (!p) {
    p = { id: store.id('p'), name: cap(name), key, aliases: [], created_at: ctx.now.toISOString(), last_mentioned_at: ctx.now.toISOString() };
    store.data.people.push(p);
  }
  return p;
}

/** A known person whose name is one or two letters away from `key`. */
function nearMiss(store, key) {
  if (key.length < 4) return null;
  const max = key.length >= 6 ? 2 : 1;
  let best = null;
  for (const p of store.data.people) {
    const pk = p.key.split(' ').pop();
    if (Math.abs(pk.length - key.length) > max) continue;
    const d = lev(pk, key);
    if (d > 0 && d <= max && (!best || d < best.d)) best = { person: p, d };
  }
  return best ? best.person : null;
}

function addAlias(person, text) {
  const key = hk(text);
  if (key === person.key || person.aliases.some((a) => a.key === key)) return false;
  person.aliases.push({ text: cap(text), key });
  return true;
}

/** Replace known misheard spellings with the right name before anything else runs. */
function applyAliases(store, text) {
  const map = new Map();
  for (const p of store.data.people) {
    // the right spelling and capital letter for names speech gives us in lower case
    if (!p.key.includes(' ') && !/\s/.test(p.name)) map.set(p.key, p.name);
    for (const a of p.aliases) if (!a.key.includes(' ')) map.set(a.key, p.name);
  }
  if (!map.size) return text;
  return text.replace(/[\p{L}\p{M}]+/gu, (w) => map.get(hk(w)) || w);
}

const isCap = (o) => /^\p{Lu}\p{Ll}/u.test(o);

function badCandidate(k) {
  return k.length < 3 || NOT_NAME.has(k) || STOP.has(k) || HINDI_MARKERS.has(k) || HONORIFIC.has(k) || DAY_RE.test(k) || /\d/.test(k);
}

/**
 * Find people in a tokenised segment.
 * Returns { names: [{ name, index }], uncertain: { word, person } | null }.
 * Nothing is written to the store here.
 */
function findNames(store, seg) {
  const toks = seg.toks;
  const found = new Map(); // key -> { name, index, known }
  let uncertain = null;
  const add = (name, index, known) => { const k = nameKey(name); if (!found.has(k)) found.set(k, { name, index, known }); };

  // 1. people we already know, in any spelling or case
  for (const p of store.data.people) {
    for (const key of allKeys(p)) {
      const parts = key.split(' ');
      for (let i = 0; i + parts.length <= toks.length; i++) {
        if (parts.every((part, j) => toks[i + j].k === part)) add(p.name, i, true);
      }
    }
  }
  const claimed = new Set([...found.values()].map((f) => f.index));

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.sep || claimed.has(i)) continue;
    const next = toks[i + 1], next2 = toks[i + 2], prev = toks[i - 1];
    let name = null;

    // 2. titles: "Prof. Iyer", "Dr Mehta"
    if (TITLES.has(t.k.replace(/\./g, '')) && next && !next.sep && isCap(next.o) && !badCandidate(next.k)) {
      const title = cap(t.o.replace(/\./g, ''));
      add((title.length <= 4 ? title + '.' : title) + ' ' + next.o, i, false);
      claimed.add(i + 1);
      continue;
    }
    // 3. family words used as names
    if (KINSHIP.has(t.k)) { add(cap(t.o), i, false); continue; }

    if (badCandidate(t.k)) continue;
    // 4. Hindi postpositions work without capital letters (speech often has none)
    if (next && !next.sep) {
      const after = [next2, toks[i + 3], toks[i + 4], toks[i + 5]].filter((x) => x && !x.sep).map((x) => x.k);
      if (next.k === 'se' && after.slice(0, 2).some((k) => AFTER_SE.has(k))) name = t.o;
      else if (next.k === 'ne' && after.slice(0, 2).some((k) => AFTER_NE.has(k))) name = t.o;
      else if (next.k === 'ko' && after.some((k) => AFTER_KO.has(k) || /n[aei]$/.test(k))) name = t.o;
      else if (HONORIFIC.has(next.k) && (isCap(t.o) || (next2 && ['se', 'ne', 'ko', 'ka', 'ki', 'ke'].includes(next2.k)))) name = t.o;
    }
    // 5. English patterns need a capital letter, to avoid "with pricing"
    if (!name && isCap(t.o)) {
      if (prev && !prev.sep && BEFORE_NAME.has(prev.k)) name = t.o;
      else if (i > 0 && next && !next.sep && AFTER_NAME.has(next.k)) name = t.o;
      else if (i === 0 && next && !next.sep && AFTER_NAME.has(next.k) && !HINDI_MARKERS.has(t.k)) name = t.o;
    }
    if (!name) continue;

    const miss = nearMiss(store, t.k);
    if (miss && !findPerson(store, t.k)) { if (!uncertain) uncertain = { word: t.o, person: miss, index: i }; continue; }
    add(cap(name), i, false);
  }
  return { names: [...found.values()].sort((a, b) => a.index - b.index), uncertain };
}

module.exports = { nameKey, findPerson, getPerson, ensurePerson, nearMiss, addAlias, applyAliases, findNames, allKeys };
