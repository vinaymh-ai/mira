'use strict';
// Run with: npm test   (uses Node's built-in test runner, no dependencies)
const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../server/store');
const { seed } = require('../server/seed');
const { handle } = require('../server/engine');
const { translit, hk } = require('../server/engine/text');
const { resolveWhen, local } = require('../server/engine/time');

// Monday 30 Nov 2026, 7 pm IST
const NOW = new Date('2026-11-30T13:30:00Z');
const ctx = { now: NOW, tz: 330 };
const fresh = () => { const s = new Store(null); seed(s, NOW, 330); return s; };
const mem = (s, id) => s.data.memories.find((m) => m.id === id);
const person = (s, name) => s.data.people.find((p) => p.name === name);
const localDay = (iso) => local(ctx, new Date(iso)).toISOString().slice(0, 10);

test('seed data is clean: nothing flagged, four people', () => {
  const s = fresh();
  assert.equal(s.data.memories.filter((m) => m.needs_check).length, 0);
  assert.deepEqual(s.data.people.map((p) => p.name).sort(), ['Amma', 'Prof. Iyer', 'Rahul', 'Sneha']);
});

test('1. Hinglish capture becomes three cards and a voice-confirmed reminder', () => {
  const s = fresh();
  const r = handle(s, 'Abhi Rahul se baat hui, client wants the deck by Friday, maine bola pricing slide main bana dungi. Also idea: reminders that trigger at metro stations.', ctx);
  assert.equal(r.kind, 'capture');
  assert.equal(r.cards.length, 3);
  const [talk, promise, idea] = r.cards.map((id) => mem(s, id));
  assert.equal(talk.type, 'conversation');
  assert.ok(talk.people.includes(person(s, 'Rahul').id));
  assert.equal(promise.type, 'commitment');
  assert.equal(promise.task, 'pricing slide main bana dungi');
  assert.equal(localDay(promise.due_at), '2026-12-04'); // Friday
  assert.ok(promise.people.includes(person(s, 'Rahul').id));
  assert.equal(idea.type, 'idea');
  assert.equal(r.lang, 'hinglish');
  assert.match(r.reply, /Friday tak yaad dila doon\?$/);
  assert.equal(s.data.reminders.length, 0, 'no reminder before a yes');
  assert.ok(r.reply.split(/\s+/).length <= 25, 'reply stays under 25 words');

  const yes = handle(s, 'Thursday shaam', ctx);
  assert.equal(s.data.reminders.length, 1);
  assert.equal(s.data.reminders[0].remind_at, '2026-12-03T12:30:00.000Z'); // Thursday 6 PM IST
  assert.equal(yes.reply, 'Done. Reminder set for Thursday, 6 PM.');

  // "haan" alone means 9 AM on the deadline day; "nahi" skips
  const s2 = fresh();
  handle(s2, 'Rahul ko pricing slide bhejni hai Friday tak', ctx);
  assert.equal(handle(s2, 'haan', ctx).reply, 'Done. Reminder set for Friday, 9 AM.');
  const s3 = fresh();
  handle(s3, 'Rahul ko pricing slide bhejni hai Friday tak', ctx);
  handle(s3, 'nahi', ctx);
  assert.equal(s3.data.reminders.length, 0);
});

test('the same capture works with no punctuation or capitals (raw speech)', () => {
  const s = fresh();
  const r = handle(s, 'abhi rahul se baat hui client wants the deck by friday maine bola pricing slide main bana dungi also idea reminders that trigger at metro stations', ctx);
  assert.deepEqual(r.cards.map((id) => mem(s, id).type), ['conversation', 'commitment', 'idea']);
  assert.ok(mem(s, r.cards[1]).people.includes(person(s, 'Rahul').id));
});

test('2. recall by person and week, with sources, then a follow-up with "him"', () => {
  const s = fresh();
  const r = handle(s, 'What did I discuss with Rahul last week?', ctx);
  assert.equal(r.kind, 'recall');
  assert.ok(r.sources.length >= 1);
  assert.match(r.reply, /client budget/);
  for (const id of r.sources) assert.ok(mem(s, id).people.includes(person(s, 'Rahul').id));
  const f = handle(s, 'And what did I promise him?', ctx);
  assert.match(f.reply, /revenue numbers/);
  assert.match(f.reply, /promises? with Rahul/);
});

test('3. a misheard name is flagged, corrected by voice, and the alias sticks', () => {
  const s = fresh();
  const r = handle(s, 'Raul ko budget sheet bhejni hai kal tak', ctx);
  const m = mem(s, r.cards[0]);
  assert.equal(m.needs_check, true);
  assert.equal(m.check.kind, 'name');
  assert.equal(m.check.suggestion, 'Rahul');
  assert.equal(s.data.people.length, 4, 'no wrong person is created');

  const fix = handle(s, 'Raul nahi, Rahul', ctx);
  assert.equal(fix.kind, 'correction');
  assert.match(fix.reply, /^Fixed\. Raul saved as Rahul\./);
  assert.equal(m.needs_check, false);
  assert.match(m.text, /^Rahul ko/);
  assert.ok(m.people.includes(person(s, 'Rahul').id));
  assert.deepEqual(person(s, 'Rahul').aliases.map((a) => a.text), ['Raul']);

  const again = handle(s, 'Raul se movie tickets lene hai Saturday ko', ctx);
  const m2 = mem(s, again.cards[0]);
  assert.equal(m2.needs_check, false);
  assert.match(m2.text, /^Rahul se/);
});

test('ordinary speech with "nahi" is never treated as a correction', () => {
  const s = fresh();
  const r = handle(s, 'Rahul nahi aaya aaj office', ctx);
  assert.equal(r.kind, 'capture');
  assert.equal(person(s, 'Rahul').aliases.length, 0);
});

test('4. unclear input is saved as "needs a check" with one question, then fixed', () => {
  const s = fresh();
  const r = handle(s, 'Call ... about the rent tomorrow', ctx);
  const m = mem(s, r.cards[0]);
  assert.equal(m.needs_check, true);
  assert.equal(m.check.kind, 'who');
  assert.match(r.reply, /Who should you call about the rent\?$/);
  const a = handle(s, 'Amma', ctx);
  assert.equal(m.needs_check, false);
  assert.equal(m.text, 'Call Amma about the rent tomorrow');
  assert.ok(m.people.includes(person(s, 'Amma').id));
  assert.match(a.reply, /Remind you/);
});

test('5. a Hindi question finds an English memory, and the reverse', () => {
  const s = fresh();
  const hi = handle(s, 'Prof Iyer ne capstone ke baare mein kya bola tha?', ctx);
  assert.equal(hi.lang, 'hinglish');
  assert.ok(hi.sources.some((id) => /capstone review is on the 12th/.test(mem(s, id).text)));
  const spec = handle(s, 'Iyer sir ne assignment ke baare mein kya bola tha?', ctx);
  assert.match(mem(s, spec.sources[0]).text, /ML assignment is due on the 5th/);
  const en = handle(s, 'What was my idea about the metro?', ctx);
  assert.match(mem(s, en.sources[0]).text, /Metro mein idea aaya/);
});

test('6. "forget that" removes the last capture and its reminder', () => {
  const s = fresh();
  const before = s.data.memories.length;
  handle(s, 'I need to call Amma in 20 minutes', ctx);
  assert.equal(s.data.memories.length, before + 1);
  assert.equal(s.data.reminders.length, 1, 'something due within the hour gets a reminder without asking');
  const r = handle(s, 'forget that', ctx);
  assert.equal(r.kind, 'command');
  assert.equal(s.data.memories.length, before);
  assert.equal(s.data.reminders.length, 0);
});

test('"kal" is resolved from tense, and asked about when unclear', () => {
  const day = (q) => local(ctx, resolveWhen(hk(q), ctx).at).toISOString().slice(0, 10);
  assert.equal(day('kal milenge'), '2026-12-01');
  assert.equal(day('kal mila tha'), '2026-11-29');
  assert.equal(resolveWhen(hk('kal'), ctx).kalUnclear, true);
  const s = fresh();
  const r = handle(s, 'kal Sneha se movie ka plan', ctx);
  assert.match(r.reply, /Kal matlab yesterday ya tomorrow\?$/);
});

test('nothing matching: Mira says so and offers the nearest memory, never invents', () => {
  const s = fresh();
  const r = handle(s, 'What did Rahul say about pizza?', ctx);
  assert.equal(r.reply, "I don't have anything on that. Closest memory:");
  assert.equal(r.sources.length, 1, 'exactly one closest card');
});

test('noisy input keeps its type, flags the uncertain words, and a yes clears the badge', () => {
  const s = fresh();
  const r = handle(s, 'Kal Snea ko woh grph bhejna hai.', ctx);
  const m = mem(s, r.cards[0]);
  assert.equal(m.type, 'commitment');
  assert.equal(m.needs_check, true);
  assert.deepEqual(m.check.words, ['Snea', 'grph']);
  handle(s, 'haan', ctx);
  assert.equal(m.needs_check, false);
  assert.ok(m.people.includes(person(s, 'Sneha').id));
});

test('Devanagari speech lands in the same memory as Roman Hinglish', () => {
  assert.equal(hk(translit('कल राहुल से मिलना है')), 'kal rahul se milna hai');
  const s = fresh();
  const r = handle(s, 'कल राहुल से मिलना है', ctx);
  const m = mem(s, r.cards[0]);
  assert.equal(m.type, 'commitment');
  assert.ok(m.people.includes(person(s, 'Rahul').id));
  assert.equal(localDay(m.due_at), '2026-12-01');
});

test('fillers and spoken self-corrections are cleaned', () => {
  const s = fresh();
  const r = handle(s, 'um I need to submit the form on Tuesday, no wait, Wednesday', ctx);
  const m = mem(s, r.cards[0]);
  assert.equal(localDay(m.due_at), '2026-12-02');
  assert.doesNotMatch(m.text, /um|Tuesday/);
});
