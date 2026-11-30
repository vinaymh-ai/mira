'use strict';
/*
 * Text utilities for Mira's on-device language engine.
 *
 * Two problems are solved here:
 * 1. Hindi arrives in two scripts. Wispr Flow and most people type Hinglish in
 *    Roman letters, but a Hindi speech recogniser returns Devanagari. We
 *    transliterate Devanagari to Roman so both land in the same memory.
 * 2. Romanised Hindi has no fixed spelling (shaam / sham, karoonga / karunga,
 *    woh / vo). Every word is reduced to a phonetic key (`hk`) and all matching
 *    happens on keys, never on raw spellings.
 */

const INDEP = { 'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऋ': 'ri', 'ऑ': 'o', 'ऍ': 'e' };
const CONS = { 'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n', 'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n', 'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h' };
const NUKTA = { 'क': 'k', 'ख': 'kh', 'ग': 'g', 'ज': 'z', 'ड': 'd', 'ढ': 'dh', 'फ': 'f' };
const MATRA = { 'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ृ': 'ri', 'ॉ': 'o', 'ॅ': 'e' };
const VIRAMA = '्', NUK = '़', ANUSVARA = 'ं', CHANDRA = 'ँ', VISARGA = 'ः';
const DEVANAGARI = /[ऀ-ॿ]+/g;

/** Transliterate one Devanagari word, with final and medial schwa deletion. */
function translitWord(word) {
  const w = word.normalize('NFD');
  const units = [];
  for (let i = 0; i < w.length; i++) {
    const ch = w[i];
    if (CONS[ch]) {
      let c = CONS[ch];
      if (w[i + 1] === NUK) { c = NUKTA[ch] || c; i++; }
      const next = w[i + 1];
      if (next === VIRAMA) { units.push({ c, v: '', inherent: false }); i++; }
      else if (MATRA[next]) { units.push({ c, v: MATRA[next], inherent: false }); i++; }
      else units.push({ c, v: 'a', inherent: true });
    } else if (INDEP[ch]) {
      units.push({ c: '', v: INDEP[ch], inherent: false });
    } else if ((ch === ANUSVARA || ch === CHANDRA) && units.length) {
      units[units.length - 1].tail = 'n';
    } else if (ch === VISARGA && units.length) {
      units[units.length - 1].tail = 'h';
    } else if (MATRA[ch] && units.length) {
      units[units.length - 1].v = MATRA[ch];
    } else if (/[०-९]/.test(ch)) {
      units.push({ c: String(ch.charCodeAt(0) - 0x0966), v: '', inherent: false });
    }
  }
  const n = units.length;
  if (n > 1 && units[n - 1].inherent && !units[n - 1].tail) units[n - 1].v = '';
  for (let i = 1; i < n - 1; i++) {
    const u = units[i];
    if (u.inherent && u.v && !u.tail && units[i - 1].v && units[i + 1].v) u.v = '';
  }
  return units.map((u) => u.c + u.v + (u.tail || '')).join('');
}

function translit(text) {
  return String(text).replace(/।/g, '.').replace(DEVANAGARI, (w) => translitWord(w));
}

function hasDevanagari(text) {
  return /[ऀ-ॿ]/.test(String(text));
}

/** Phonetic key: lower case, long vowels shortened, doubled letters merged. */
function hk(s) {
  return String(s).toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/ph/g, 'f')
    .replace(/w/g, 'v')
    .replace(/aa+/g, 'a')
    .replace(/ee+|ii+/g, 'i')
    .replace(/oo+|uu+/g, 'u')
    .replace(/([b-df-hj-np-tv-z])\1+/g, '$1');
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Alternation of phrases, each reduced to its key. Longest first. */
function alt(...phrases) {
  const keys = [...new Set(phrases.flat().map((p) => escapeRe(hk(p))))];
  keys.sort((a, b) => b.length - a.length);
  return '(?:' + keys.join('|') + ')';
}

/** Whole-word regex over keyed text for a list of phrases. */
function W(...phrases) {
  return new RegExp('(?<![a-z0-9\'])' + alt(...phrases) + '(?![a-z0-9\'])');
}

const WORD = /[\p{L}\p{M}\p{N}]+(?:['.:][\p{L}\p{N}]+)*|\.{3}|…|[,;()—–]|\s-\s/gu;

/**
 * Split a piece of text into tokens. Each token keeps its original spelling
 * (`o`) and its key (`k`). Commas become '|' and gaps ('...') become '~' so
 * clause boundaries and unclear audio survive into the keyed string.
 */
function tokenize(text) {
  const toks = [];
  const src = String(text).replace(/[’`]/g, "'");
  for (const m of src.matchAll(WORD)) {
    const o = m[0];
    if (o === '...' || o === '…') toks.push({ o, k: '~', sep: true });
    else if (/^[,;()—–]$/.test(o) || /^\s-\s$/.test(o)) toks.push({ o: o.trim(), k: '|', sep: true });
    else toks.push({ o, k: hk(o), sep: false });
  }
  const starts = [];
  let pos = 0;
  for (const t of toks) { starts.push(pos); pos += t.k.length + 1; }
  const kstr = toks.map((t) => t.k).join(' ');
  return {
    toks, kstr, starts,
    /** token index that contains character `idx` of kstr */
    at(idx) {
      let lo = 0;
      for (let i = 0; i < starts.length; i++) { if (starts[i] <= idx) lo = i; else break; }
      return lo;
    },
    /** original words from token i (inclusive) to j (exclusive) */
    words(i, j) {
      return toks.slice(Math.max(0, i), j).filter((t) => !t.sep).map((t) => t.o).join(' ');
    },
  };
}

function cap(s) {
  s = String(s).trim();
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

function shortWords(s, n) {
  const w = String(s).trim().split(/\s+/);
  return w.length <= n ? w.join(' ') : w.slice(0, n).join(' ') + '…';
}

/** Levenshtein distance, used to catch misheard names. */
function lev(a, b) {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let last = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = tmp;
    }
  }
  return prev[b.length];
}

module.exports = { translit, translitWord, hasDevanagari, hk, alt, W, escapeRe, tokenize, cap, shortWords, lev };
