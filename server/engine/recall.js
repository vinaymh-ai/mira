'use strict';
/*
 * Recall: answer a spoken question from stored memories only.
 *
 * A question is parsed into hard filters (person, date range, kind) and topic
 * keys. Topic keys are language-neutral concepts, so "Rahul ne deck ke baare
 * mein kya bola" finds a memory captured in English. Every answer lists the
 * memory ids it was built from. When nothing matches, Mira says so and offers
 * the nearest memory. It never fills the gap with a guess.
 */
const { alt, tokenize, cap, shortWords } = require('./text');
const { keysOf, concept, WEAK_CONCEPTS, keySet } = require('./lexicon');
const { resolveRange, dayLabel, dayStart, fmtDate, daysBetween, DAY_ALT } = require('./time');
const people = require('./people');

const B = "(?<![a-z0-9'])";
const E = "(?![a-z0-9'])";
const R = (src) => new RegExp(B + src + E);

const Q_START = new RegExp('^(?:(?:and|aur|so|ok|okay|accha|achha|mira|hey mira) )*' + alt(
  'what', 'when', 'who', 'whom', 'where', 'which', 'how', 'did i', 'do i', 'have i', 'am i', 'is there', 'are there', 'show', 'list',
  'tell me', 'find', 'search', 'kya', 'kab', 'kaun', 'kon', 'kisne', 'kisko', 'kahan', 'kitna', 'kitne', 'kitni', 'mujhe batao', 'batao',
  'bata', 'yaad hai', "what's", 'whats', 'any', 'woh kya',
) + E);
const Q_INSIDE = R(alt(
  'kya tha', 'kya thi', 'kya bola', 'kya kaha', 'kya hua', 'kab hai', 'kab tha', 'kya karna hai', 'kya karna tha', 'kya kya', 'kaun sa',
  'kon sa', 'batao', 'bata do', 'kya hai', 'kya promise', 'kya socha', 'kya baat hui', 'kisko dena', 'kya dena', 'kya bataya',
));
const Q_WORD = R(alt('what', 'when', 'who', 'where', 'which', 'how', 'kya', 'kab', 'kaun', 'kahan', 'kitna', 'did', 'do'));

function isQuestion(roman, k) {
  const flat = k.replace(/ ?\| ?/g, ' ').trim();
  if (Q_START.test(flat) || Q_INSIDE.test(flat)) return true;
  return /\?\s*$/.test(roman) && (Q_WORD.test(flat) || flat.split(' ').length <= 8);
}

const PRONOUN = R(alt('him', 'her', 'them', 'he', 'she', 'they', 'usne', 'usko', 'unhe', 'unko', 'unse', 'usse', 'uska', 'uski', 'unka', 'unki', 'unhone'));
const WANT_IDEA = R(alt('idea', 'ideas', 'socha', 'soch'));
const WANT_COMMIT = R(alt(
  'promise', 'promised', 'promises', 'commit', 'committed', 'commitment', 'commitments', 'owe', 'owes', 'owed', 'vada', 'wada', 'to do',
  'todo', 'pending', 'due', 'task', 'tasks', 'karna hai', 'karna tha', 'dena hai', 'have to do', 'need to do', 'supposed to', 'baaki',
));
const WANT_THEIRS = R(alt('owes me', 'owe me', 'owed to me', 'promised me', 'mujhe dena', 'mujhe dene', 'mujhse promise', 'who owes'));
const WANT_MINE = R(alt('have to do', 'need to do', 'karna hai', 'karna tha', 'did i promise', 'i promised', 'maine kya promise', 'maine promise', 'my tasks', 'my to do', 'my todo', 'do i owe'));
const WANT_OPEN = R(alt('pending', 'open', 'still', 'baaki', 'abhi tak', 'left', 'remaining', 'have to do', 'need to do', 'karna hai'));
const WANT_TALK = R(alt('discuss', 'discussed', 'talk', 'talked', 'said', 'say', 'told', 'baat', 'bola', 'kaha', 'bataya', 'conversation'));

const NOISE = keySet(
  'last week this next month hafte hafta pichle pichla agle agla mahine ago back days day din dino pehle pahle recently lately few couple',
  'time baar thing said say tell told show list find search discussed discuss talked talk about had made have open pending still due',
  'task tasks todo yesterday today tomorrow tonight kal aaj parso morning evening night subah shaam raat left remaining promise promised',
  'idea ideas know remember everything anything latest recent new old first',
);
const DAY_RE = new RegExp('^' + DAY_ALT + '$');

function parseQuery(store, roman, ctx) {
  const seg = tokenize(roman.replace(/\?/g, ' '));
  const k = seg.kstr;
  const sess = store.data.session;
  const found = people.findNames(store, seg);
  const personIds = found.names.map((n) => people.findPerson(store, people.nameKey(n.name))).filter(Boolean).map((p) => p.id);
  if (!personIds.length && found.uncertain) personIds.push(found.uncertain.person.id);
  if (!personIds.length && PRONOUN.test(k) && sess.lastRecall && sess.lastRecall.personId) personIds.push(sess.lastRecall.personId);

  const nameKeys = new Set(store.data.people.filter((p) => personIds.includes(p.id)).flatMap((p) => people.allKeys(p).flatMap((x) => x.split(' '))));
  const strong = [], weak = [], words = [];
  for (const t of seg.toks) {
    if (t.sep || nameKeys.has(t.k) || NOISE.has(t.k) || DAY_RE.test(t.k) || /^\d+$/.test(t.k)) continue;
    for (const key of keysOf([t])) {
      if (WEAK_CONCEPTS.has(key)) weak.push(key);
      else if (!strong.includes(key)) { strong.push(key); words.push(t.o); }
    }
  }
  return {
    personIds, range: resolveRange(k, ctx), strong, weak, words,
    wantIdea: WANT_IDEA.test(k), wantCommit: WANT_COMMIT.test(k), wantTheirs: WANT_THEIRS.test(k),
    wantOpen: WANT_OPEN.test(k), wantTalk: WANT_TALK.test(k), wantMine: WANT_MINE.test(k),
  };
}

const when = (m) => new Date(m.event_at || m.created_at);

function idf(store) {
  const df = new Map();
  for (const m of store.data.memories) for (const key of new Set(m.keys)) df.set(key, (df.get(key) || 0) + 1);
  const n = Math.max(1, store.data.memories.length);
  return (key) => Math.log(1 + n / (df.get(key) || 0.5));
}

function search(store, q, ctx, useRange = true) {
  const weight = idf(store);
  const todayStart = dayStart(ctx);
  const dueRange = useRange && q.range && (q.wantCommit || q.range.on === 'due') && q.range.to > todayStart;
  let pool = store.data.memories.filter((m) => {
    if (q.personIds.length && !q.personIds.some((id) => m.people.includes(id))) return false;
    if (q.wantIdea && !q.wantCommit && !m.kinds.includes('idea')) return false;
    if (q.wantCommit && !m.kinds.includes('commitment')) return false;
    if (q.wantTheirs && m.direction !== 'theirs') return false;
    if (q.wantMine && !q.wantTheirs && m.kinds.includes('commitment') && m.direction !== 'mine') return false;
    if (q.wantCommit && q.wantOpen && m.status !== 'open') return false;
    if (useRange && q.range) {
      if (dueRange) {
        if (!m.due_at || m.status === 'done') return false;
        const due = new Date(m.due_at);
        const overdueToday = q.range.from <= ctx.now && due < q.range.from;
        if (!overdueToday && !(due >= q.range.from && due < q.range.to)) return false;
      } else {
        const d = when(m);
        if (!(d >= q.range.from && d < q.range.to)) return false;
      }
    }
    return true;
  });
  const scored = pool.map((m) => {
    const keys = new Set(m.keys);
    let hit = 0, score = 0;
    for (const key of q.strong) if (keys.has(key)) { hit++; score += weight(key); }
    for (const key of q.weak) if (keys.has(key)) score += 0.2;
    if (q.wantTalk && m.kinds.includes('conversation')) score += 0.3;
    return { m, hit, score };
  });
  let results = scored;
  let topicMiss = false;
  if (q.strong.length) {
    results = scored.filter((s) => s.hit > 0);
    if (!results.length && scored.length) topicMiss = true;
  }
  const byDue = (a, b) => (a.m.due_at ? new Date(a.m.due_at) : Infinity) - (b.m.due_at ? new Date(b.m.due_at) : Infinity);
  results.sort((a, b) => (b.score - a.score) || (q.wantCommit ? byDue(a, b) : 0) || (when(b.m) - when(a.m)));
  return { results: results.map((s) => s.m), pool: pool.sort((a, b) => when(b) - when(a)), topicMiss };
}

// ---- wording ------------------------------------------------------------

const name = (store, id) => { const p = people.getPerson(store, id); return p ? p.name : null; };
const firstName = (store, m) => (m.people.length ? name(store, m.people[0]) : null);
const plain = (s, n) => shortWords(String(s).replace(/[.!?]+$/, ''), n);
const stop = (s) => (/…$/.test(s) ? s : s + '.');

function dueText(m, ctx, hi) {
  if (!m.due_at) return '';
  const due = new Date(m.due_at);
  const label = dayLabel(due, ctx);
  const en = label.en.replace(/^on /, '');
  if (m.status === 'open' && due < ctx.now && daysBetween(ctx, due) < 0) return hi ? ', ' + label.hi + ' tak tha' : ', was due ' + en;
  if (hi) return ', ' + label.hi + (label.hi === 'aaj' ? '' : ' tak');
  return en === 'today' ? ', today' : ', by ' + en;
}

function commitSentence(store, m, ctx, hi) {
  const who = firstName(store, m);
  const status = m.status === 'done' ? (hi ? 'Ho chuka hai.' : 'Done.') : (hi ? 'Abhi open hai.' : 'Still open.');
  if (m.direction === 'theirs') {
    return hi ? `${who || 'Unhone'} ne promise kiya: ${m.task}${dueText(m, ctx, true)}. ${status}` : `${who || 'They'} promised: ${m.task}${dueText(m, ctx, false)}. ${status}`;
  }
  return hi ? `Aapne promise kiya: ${m.task}${dueText(m, ctx, true)}. ${status}` : `You promised: ${m.task}${dueText(m, ctx, false)}. ${status}`;
}

function daySentence(store, m, ctx, hi, withPerson) {
  const label = dayLabel(when(m), ctx);
  const who = withPerson && firstName(store, m);
  if (hi) return stop(`${cap(label.hi)}${who ? ', ' + who + ' ke saath' : ''}: ${plain(m.text, 20)}`);
  return stop(`${cap(label.en.replace(/^on /, 'On '))}${who ? ', with ' + who : ''}: ${plain(m.text, 20)}`);
}

/** Build the spoken answer (at most three sentences) and the source list. */
function compose(store, q, list, ctx, hi) {
  const top = list.slice(0, 3);
  const more = list.length - top.length;
  const who = q.personIds.length ? name(store, q.personIds[0]) : null;

  if (q.wantCommit) {
    const items = top.map((m) => {
      const owner = m.direction === 'theirs' ? (firstName(store, m) || (hi ? 'Unka' : 'Theirs')) + ': ' : '';
      const done = m.status === 'done' ? (hi ? ' (ho gaya)' : ' (done)') : '';
      return owner + m.task + dueText(m, ctx, hi) + done;
    });
    const n = list.length;
    const head = hi
      ? `${n} ${q.wantOpen ? 'open ' : ''}promise${who ? ', ' + who + ' ke saath' : ''}: `
      : `${n} ${q.wantOpen ? 'open ' : ''}promise${n === 1 ? '' : 's'}${who ? ' with ' + who : ''}: `;
    const tail = more > 0 ? (hi ? ` Aur ${more} hain.` : ` And ${more} more.`) : '';
    return { text: head + items.join('; ') + '.' + tail, sources: top.map((m) => m.id) };
  }
  if (q.wantIdea) {
    const items = top.map((m) => `${plain(m.text.replace(/^(?:(?:a|an|ek|random)\s+)*idea\s*(?:for|hai ki|is)?[:,]?\s*/i, ''), 16)} (${fmtDate(when(m), ctx)})`);
    const n = list.length;
    const head = hi ? (n === 1 ? 'Yeh raha idea: ' : `${n} ideas mile: `) : (n === 1 ? 'Here is the idea: ' : `You had ${n} ideas: `);
    const tail = more > 0 ? (hi ? ` Aur ${more} hain.` : ` And ${more} more.`) : '';
    return { text: head + items.map(cap).join('; ') + '.' + tail, sources: top.map((m) => m.id) };
  }
  // general: up to two memories in order of time, plus one promise line
  const talk = top.filter((m) => m.type !== 'commitment').slice(0, 2);
  const promises = top.filter((m) => m.type === 'commitment');
  const sentences = talk.sort((a, b) => when(a) - when(b)).map((m) => daySentence(store, m, ctx, hi, true));
  for (const m of promises) { if (sentences.length < 3) sentences.push(sentences.length ? commitSentence(store, m, ctx, hi) : daySentence(store, m, ctx, hi, true)); }
  const used = [...talk, ...promises].slice(0, 3);
  return { text: sentences.join(' '), sources: used.map((m) => m.id) };
}

/** Answer a question. Returns { text, sources, offer } and updates recall context. */
function recall(store, roman, ctx, hi) {
  const q = parseQuery(store, roman, ctx);
  const sess = store.data.session;
  const who = q.personIds.length ? name(store, q.personIds[0]) : null;
  const hasFilter = q.personIds.length || q.range || q.wantIdea || q.wantCommit;

  if (!hasFilter && !q.strong.length) {
    return { text: hi ? 'Kisi insaan, din ya topic ke baare mein poochiye. Jaise: Rahul se maine kya promise kiya?' : 'Ask me about a person, a day or a topic. For example: what did I promise Rahul?', sources: [] };
  }

  const first = search(store, q, ctx, true);
  sess.lastRecall = { personId: q.personIds[0] || (sess.lastRecall && PRONOUN.test(tokenize(roman).kstr) ? sess.lastRecall.personId : null) };

  if (first.results.length) {
    return compose(store, q, first.results, ctx, hi);
  }

  // Nothing matched. Say so, then offer the nearest thing we do have.
  const topic = q.words.length ? '"' + q.words.slice(0, 2).join(' ') + '"' : null;
  let nearest = null;
  if (first.topicMiss) nearest = first.pool[0];
  else if (q.range) {
    const relaxed = search(store, q, ctx, false);
    nearest = relaxed.results[0] || null;
  }
  const rangeEn = q.range ? ' from ' + q.range.en.replace(/^on /, '') : '';
  const rangeHi = q.range ? q.range.hi + ' mein ' : '';
  const kind = q.wantCommit ? ['promises', 'promise'] : q.wantIdea ? ['ideas', 'idea'] : null;
  let text;
  if (hi) {
    text = `${cap(rangeHi)}${who ? who + ' ke saath ' : ''}${topic ? topic + ' par ' : ''}${kind ? 'koi ' + kind[1] + ' nahi mila.' : 'kuch nahi mila.'}`;
  } else {
    text = `${kind ? 'No ' + kind[0] : 'Nothing'}${topic ? ' about ' + topic : ''}${who ? ' with ' + who : ''}${rangeEn}.`;
  }
  // Never invent: say so plainly and show the single nearest card.
  if (!nearest) nearest = first.pool[0] || [...store.data.memories].sort((a, b) => when(b) - when(a))[0] || null;
  if (!nearest) return { text: "I don't have anything on that.", sources: [], miss: true };
  return { text: "I don't have anything on that. Closest memory:", sources: [nearest.id], miss: true };
}

/** Answer straight from given memories (used when the user accepts an offer). */
function answerFrom(store, ids, ctx, hi) {
  const list = ids.map((id) => store.data.memories.find((m) => m.id === id)).filter(Boolean);
  if (!list.length) return { text: hi ? 'Woh yaad ab nahi hai.' : 'That memory is gone.', sources: [] };
  const q = { personIds: [], wantCommit: false, wantIdea: false };
  return compose(store, q, list, ctx, hi);
}

module.exports = { isQuestion, parseQuery, search, recall, answerFrom, concept };
