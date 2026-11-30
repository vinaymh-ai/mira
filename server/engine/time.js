'use strict';
/*
 * Date and time understanding for English, Hindi and Hinglish.
 *
 * All input is "keyed" text (see text.js). All maths happens in the user's
 * local time: the browser sends its UTC offset with every request, because the
 * server (inside Docker) usually runs in UTC while the user is in IST.
 *
 * The interesting case is "kal", which means both yesterday and tomorrow.
 * We decide from the tense of the clause it sits in, and ask when unsure.
 */
const { hk, alt, W } = require('./text');

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_WORDS = [
  ['sunday', 'ravivar', 'raviwar', 'itvar', 'itwar'],
  ['monday', 'mon', 'somvar', 'somwar'],
  ['tuesday', 'tue', 'tues', 'mangalvar', 'mangalwar'],
  ['wednesday', 'wed', 'budhvar', 'budhwar'],
  ['thursday', 'thu', 'thurs', 'guruvar', 'guruwar', 'brihaspativar', 'veervar'],
  ['friday', 'fri', 'shukravar', 'shukrawar', 'shukrvar'],
  ['saturday', 'shanivar', 'shaniwar'],
];
const DAY_INDEX = new Map();
DAY_WORDS.forEach((words, i) => words.forEach((w) => DAY_INDEX.set(hk(w), i)));
const DAY_ALT = alt(DAY_WORDS.flat());

const MONTH_WORDS = ['jan january', 'feb february', 'mar march', 'apr april', 'may', 'jun june', 'jul july', 'aug august', 'sep sept september', 'oct october', 'nov november', 'dec december'];
const MONTH_INDEX = new Map();
MONTH_WORDS.forEach((words, i) => words.split(' ').forEach((w) => MONTH_INDEX.set(hk(w), i)));
const MONTH_ALT = alt(MONTH_WORDS.flatMap((w) => w.split(' ')));

const NUM_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, ek: 1, do: 2, teen: 3, char: 4, paanch: 5, das: 10 };
const NUM_INDEX = new Map(Object.entries(NUM_WORDS).map(([w, n]) => [hk(w), n]));
const NUM = '(\\d{1,3}|' + alt(Object.keys(NUM_WORDS)).slice(3, -1) + ')';
const toNum = (s) => (/^\d+$/.test(s) ? parseInt(s, 10) : NUM_INDEX.get(s) || 1);

const B = "(?<![a-z0-9'])";
const E = "(?![a-z0-9'])";
const R = (src) => new RegExp(B + src + E);

// ---- local time helpers -------------------------------------------------

/** A Date whose UTC fields read as the user's local wall clock. */
function local(ctx, d) {
  return new Date((d || ctx.now).getTime() + ctx.tz * 60000);
}
/** Real instant for a local wall-clock time. */
function fromLocal(ctx, y, m, d, h = 0, mi = 0) {
  return new Date(Date.UTC(y, m, d, h, mi) - ctx.tz * 60000);
}
/** Local midnight `addDays` away from the day containing `d`. */
function dayStart(ctx, addDays = 0, d) {
  const L = local(ctx, d);
  return fromLocal(ctx, L.getUTCFullYear(), L.getUTCMonth(), L.getUTCDate() + addDays);
}
function atLocal(ctx, addDays, h, mi = 0) {
  const L = local(ctx);
  return fromLocal(ctx, L.getUTCFullYear(), L.getUTCMonth(), L.getUTCDate() + addDays, h, mi);
}
function daysBetween(ctx, d) {
  return Math.round((dayStart(ctx, 0, d) - dayStart(ctx, 0)) / 86400000);
}

// ---- tense --------------------------------------------------------------

const FUTURE = new RegExp(
  "[a-z]*(?:ung[ai]|eng[ei]|eg[ai])" + E + '|' +
  "[a-z]+n[aei] (?:hai|he|h|hain|hoga|hogi|padega|chahiye)" + E + '|' +
  B + alt('will', 'gonna', 'going to', 'have to', 'has to', 'need to', 'should', 'must', 'shall', 'hoga', 'hogi', 'plan to') + E + '|' +
  "[a-z]'l" + E,
);
const PAST = W(
  'tha', 'thi', 'hua', 'hui', 'hue', 'gaya', 'gayi', 'gaye', 'kiya', 'kari', 'mila', 'mili', 'bola', 'boli', 'kaha', 'kahi',
  'aaya', 'aayi', 'dekha', 'dekhi', 'suna', 'bataya', 'diya', 'liya', 'khaya', 'was', 'were', 'did', 'went', 'met', 'said',
  'told', 'had', 'got', 'came', 'saw', 'talked', 'spoke', 'called', 'discussed', 'asked', 'finished', 'happened',
);

function tense(k) {
  const f = FUTURE.test(k), p = PAST.test(k);
  return f && p ? 'both' : f ? 'future' : p ? 'past' : 'none';
}

/** Tense of the clause that contains the word at `idx`. */
function clauseTense(k, idx) {
  const start = Math.max(k.lastIndexOf('|', idx), k.lastIndexOf(' aur ', idx), k.lastIndexOf(' and ', idx)) + 1;
  const ends = [k.indexOf('|', idx), k.indexOf(' aur ', idx), k.indexOf(' and ', idx)].filter((n) => n >= 0);
  const end = ends.length ? Math.min(...ends) : k.length;
  const t = tense(k.slice(start, end));
  return t === 'both' || t === 'none' ? tense(k) : t;
}

// ---- patterns -----------------------------------------------------------

const P = {
  relShort: R('(?:in |' + alt('after') + ' )?' + NUM + ' ' + alt('hour', 'hours', 'hr', 'hrs', 'ghante', 'ghanta', 'minute', 'minutes', 'min', 'mins') + '(?: ' + alt('mein', 'me', 'men', 'baad', 'later') + ')?'),
  halfHour: R(alt('half an hour', 'aadhe ghante', 'adha ghanta')),
  dayAfter: R(alt('day after tomorrow')),
  dayBefore: R(alt('day before yesterday')),
  parso: R(alt('parso', 'parson')),
  tomorrow: R(alt('tomorrow', 'tmrw', 'tmr')),
  yesterday: R(alt('yesterday', 'last night')),
  today: R(alt('today', 'aaj', 'tonight', 'eod', 'end of day')),
  kal: R(alt('kal')),
  inDays: R('(?:in )?' + NUM + ' ' + alt('days', 'day', 'din', 'dino') + '(?: ' + alt('mein', 'me', 'men', 'baad', 'later') + ')?'),
  daysAgo: R(NUM + ' ' + alt('days', 'day', 'din') + ' ' + alt('ago', 'back', 'pehle', 'pahle')),
  inWeeks: R('(?:in )?' + NUM + ' ' + alt('weeks', 'week', 'hafte', 'hafta') + '(?: ' + alt('mein', 'me', 'baad', 'later') + ')?'),
  nextWeek: R(alt('next week', 'agle hafte', 'agla hafta', 'agle week')),
  weekend: R(alt('this weekend', 'weekend')),
  monthEnd: R(alt('month end', 'end of the month', 'end of this month', 'end of month', 'mahine ke end', 'mahine ke ant')),
  day: R('(?:(' + alt('next', 'agle', 'agla', 'coming') + '|' + alt('last', 'pichle', 'pichla', 'past') + '|' + alt('this', 'is') + ') )?(' + DAY_ALT.slice(3, -1) + ')'),
  dateDM: R('(\\d{1,2})(?:st|nd|rd|th)? (?:of )?(' + MONTH_ALT.slice(3, -1) + ')'),
  dateMD: R('(' + MONTH_ALT.slice(3, -1) + ') (\\d{1,2})(?:st|nd|rd|th)?'),
  dateTarikh: R('(\\d{1,2}) ' + alt('tarikh', 'tareekh', 'tarik')),
  dateThe: R('the (\\d{1,2})(?:st|nd|rd|th)'),
  clock: R('(\\d{1,2})(?::(\\d{2}))? ?(am|pm)'),
  baje: R('(\\d{1,2})(?::(\\d{2}))? ' + alt('baje', 'bajey')),
  atHour: R('at (\\d{1,2})(?::(\\d{2}))?'),
  morning: R(alt('morning', 'subah', 'savere')),
  afternoon: R(alt('afternoon', 'dopahar', 'dopeher')),
  evening: R(alt('evening', 'shaam')),
  night: R(alt('night', 'raat', 'tonight')),
  noon: R(alt('noon')),
};

/**
 * Find a date and time in keyed text.
 * Returns null when there is none, otherwise:
 *   { at: Date, hasTime, past, kalUnclear }
 */
function resolveWhen(k, ctx, opts = {}) {
  let m;
  if ((m = P.halfHour.exec(k))) return { at: new Date(ctx.now.getTime() + 30 * 60000), hasTime: true, past: false };
  if ((m = P.relShort.exec(k))) {
    const unit = /^(?:in |after )?\S+ (\S+)/.exec(m[0])[1];
    const mins = toNum(m[1]) * (unit.startsWith('m') ? 1 : 60);
    return { at: new Date(ctx.now.getTime() + mins * 60000), hasTime: true, past: false };
  }

  const L = local(ctx);
  const dow = L.getUTCDay();
  const overall = opts.tense || tense(k);
  const wantPast = !!opts.preferPast && (overall === 'past' || overall === 'both');
  let offset = null, abs = null, kalUnclear = false;

  if ((m = P.dayAfter.exec(k))) offset = 2;
  else if ((m = P.dayBefore.exec(k))) offset = -2;
  else if ((m = P.parso.exec(k))) offset = clauseTense(k, m.index) === 'past' ? -2 : 2;
  else if ((m = P.tomorrow.exec(k))) offset = 1;
  else if ((m = P.yesterday.exec(k))) offset = -1;
  else if ((m = P.daysAgo.exec(k))) offset = -toNum(m[1]);
  else if ((m = P.kal.exec(k))) {
    const t = opts.kal || clauseTense(k, m.index);
    if (t === 'future') offset = 1;
    else if (t === 'past') offset = -1;
    else { offset = opts.preferPast ? -1 : 1; kalUnclear = true; }
  } else if ((m = P.day.exec(k))) {
    const target = DAY_INDEX.get(m[2]);
    const mod = m[1];
    const diff = (target - dow + 7) % 7;
    const isNext = mod && R(alt('next', 'agle', 'agla')).test(mod);
    const isLast = mod && R(alt('last', 'pichle', 'pichla', 'past')).test(mod);
    if (isNext) offset = ((8 - dow) % 7 || 7) + ((target + 6) % 7);
    else if (isLast || wantPast) offset = diff === 0 ? (isLast ? -7 : 0) : diff - 7;
    else offset = diff;
  } else if ((m = P.today.exec(k))) offset = 0;
  else if ((m = P.inWeeks.exec(k))) offset = 7 * toNum(m[1]);
  else if ((m = P.nextWeek.exec(k))) offset = (8 - dow) % 7 || 7;
  else if ((m = P.inDays.exec(k))) offset = toNum(m[1]);
  else if ((m = P.weekend.exec(k))) offset = (6 - dow + 7) % 7;
  else if ((m = P.monthEnd.exec(k))) abs = { y: L.getUTCFullYear(), mo: L.getUTCMonth() + 1, d: 0 };
  else if ((m = P.dateDM.exec(k))) abs = { mo: MONTH_INDEX.get(m[2]), d: +m[1] };
  else if ((m = P.dateMD.exec(k))) abs = { mo: MONTH_INDEX.get(m[1]), d: +m[2] };
  else if ((m = P.dateTarikh.exec(k)) || (m = P.dateThe.exec(k))) abs = { d: +m[1] };

  // time of day
  let hour = null, min = 0;
  const part = P.morning.test(k) ? 'am' : P.afternoon.test(k) || P.evening.test(k) || P.night.test(k) ? 'pm' : null;
  let t;
  if ((t = P.clock.exec(k))) { hour = (+t[1] % 12) + (t[3] === 'pm' ? 12 : 0); min = +(t[2] || 0); }
  else if ((t = P.baje.exec(k)) || (offset !== null || abs ? (t = P.atHour.exec(k)) : null)) {
    hour = +t[1]; min = +(t[2] || 0);
    if (hour < 12 && (part === 'pm' || (!part && hour < 8))) hour += 12;
  } else if (P.noon.test(k)) hour = 12;
  else if (P.morning.test(k)) hour = 9;
  else if (P.afternoon.test(k)) hour = 14;
  else if (P.evening.test(k)) hour = 18;
  else if (P.night.test(k)) hour = 21;
  const exact = !!(t);

  if (offset === null && !abs && hour === null) return null;

  let at;
  const H = hour === null ? 18 : hour;
  if (abs) {
    const y = abs.y !== undefined ? abs.y : L.getUTCFullYear();
    const mo = abs.mo !== undefined ? abs.mo : L.getUTCMonth();
    at = fromLocal(ctx, y, mo, abs.d, H, min);
    if (!wantPast && at < dayStart(ctx)) {
      at = abs.mo !== undefined && abs.y === undefined ? fromLocal(ctx, y + 1, mo, abs.d, H, min) : fromLocal(ctx, y, mo + 1, abs.d, H, min);
    } else if (wantPast && at > ctx.now && abs.mo === undefined) {
      at = fromLocal(ctx, y, mo - 1, abs.d, H, min);
    }
  } else if (offset !== null) {
    at = atLocal(ctx, offset, H, min);
  } else {
    at = atLocal(ctx, 0, H, min);
    if (at < ctx.now && !opts.preferPast) at = atLocal(ctx, 1, H, min);
  }
  return { at, hasTime: hour !== null, exact, past: at < dayStart(ctx), kalUnclear, relative: offset !== null };
}

// ---- ranges for recall --------------------------------------------------

const RANGE = {
  lastWeek: R(alt('last week', 'pichle hafte', 'pichla hafta', 'pichle week', 'past week', 'gaye hafte')),
  thisWeek: R(alt('this week', 'is hafte', 'is week')),
  nextWeek: P.nextWeek,
  lastMonth: R(alt('last month', 'pichle mahine', 'pichle month')),
  thisMonth: R(alt('this month', 'is mahine', 'is month')),
  recent: R(alt('few days ago', 'few days back', 'kuch din pehle', 'kuch din pahle', 'recently', 'lately', 'haal hi mein', 'other day', 'couple of days ago', 'kuch dino pehle')),
};

/** A date range named in a question: { from, to, en, hi, on: 'created' | 'due' } */
function resolveRange(k, ctx) {
  const L = local(ctx);
  const dow = L.getUTCDay();
  const sinceMonday = (dow + 6) % 7;
  const mk = (a, b, en, hi, on = 'created') => ({ from: dayStart(ctx, a), to: dayStart(ctx, b), en, hi, on });
  if (RANGE.lastWeek.test(k)) return mk(-sinceMonday - 7, -sinceMonday, 'last week', 'pichle hafte');
  if (RANGE.thisWeek.test(k)) return mk(-sinceMonday, 7 - sinceMonday, 'this week', 'is hafte');
  if (RANGE.nextWeek.test(k)) return mk(7 - sinceMonday, 14 - sinceMonday, 'next week', 'agle hafte', 'due');
  if (RANGE.lastMonth.test(k)) {
    return { from: fromLocal(ctx, L.getUTCFullYear(), L.getUTCMonth() - 1, 1), to: fromLocal(ctx, L.getUTCFullYear(), L.getUTCMonth(), 1), en: 'last month', hi: 'pichle mahine', on: 'created' };
  }
  if (RANGE.thisMonth.test(k)) {
    return { from: fromLocal(ctx, L.getUTCFullYear(), L.getUTCMonth(), 1), to: fromLocal(ctx, L.getUTCFullYear(), L.getUTCMonth() + 1, 1), en: 'this month', hi: 'is mahine', on: 'created' };
  }
  if (RANGE.recent.test(k)) return mk(-7, 1, 'the last few days', 'pichle kuch dino');
  const w = resolveWhen(k, ctx, { preferPast: true, tense: tense(k) === 'future' ? 'future' : 'past' });
  if (!w) return null;
  const off = daysBetween(ctx, w.at);
  const label = dayLabel(w.at, ctx);
  return mk(off, off + 1, label.en, label.hi, off > 0 ? 'due' : 'created');
}

// ---- labels -------------------------------------------------------------

function fmtDate(d, ctx) {
  const L = local(ctx, d);
  return L.getUTCDate() + ' ' + MONTH_NAMES[L.getUTCMonth()];
}

/** Human name for a day, relative to now: today, tomorrow, Friday, 12 Dec. */
function dayLabel(d, ctx) {
  const off = daysBetween(ctx, d);
  const name = DAY_NAMES[local(ctx, d).getUTCDay()];
  if (off === 0) return { en: 'today', hi: 'aaj' };
  if (off === 1) return { en: 'tomorrow', hi: 'kal' };
  if (off === -1) return { en: 'yesterday', hi: 'kal' };
  if (off > 1 && off < 7) return { en: name, hi: name };
  if (off < -1 && off > -7) return { en: 'on ' + name, hi: name };
  if (off <= -7 && off > -14) return { en: 'last ' + name + ' (' + fmtDate(d, ctx) + ')', hi: 'pichle ' + name + ' (' + fmtDate(d, ctx) + ')' };
  return { en: fmtDate(d, ctx), hi: fmtDate(d, ctx) };
}

function fmtClock(d, ctx) {
  const L = local(ctx, d);
  const h = L.getUTCHours(), m = L.getUTCMinutes();
  const h12 = h % 12 || 12;
  return h12 + (m ? ':' + String(m).padStart(2, '0') : '') + (h < 12 ? ' am' : ' pm');
}

/** "Thursday evening" / "Thursday shaam", or with an exact clock time. */
function momentLabel(d, ctx, exact) {
  const day = dayLabel(d, ctx);
  const L = local(ctx, d);
  const h = L.getUTCHours();
  if (exact || L.getUTCMinutes() !== 0 || ![9, 14, 18, 21].includes(h)) {
    const c = fmtClock(d, ctx);
    return { en: day.en + ' at ' + c, hi: day.hi + ' ' + c };
  }
  const part = h < 12 ? ['morning', 'subah'] : h < 17 ? ['afternoon', 'dopahar'] : h < 21 ? ['evening', 'shaam'] : ['night', 'raat'];
  if (day.en === 'today') return { en: h >= 21 ? 'tonight' : 'this ' + part[0], hi: 'aaj ' + part[1] };
  return { en: day.en + ' ' + part[0], hi: day.hi + ' ' + part[1] };
}

/** When to nudge the user about something due at `due`. */
function suggestReminder(due, hasTime, ctx) {
  const off = daysBetween(ctx, due);
  const soon = new Date(ctx.now.getTime() + 60 * 60000);
  if (hasTime && off === 0) {
    const before = new Date(due.getTime() - 60 * 60000);
    return before > ctx.now ? before : null;
  }
  if (off >= 1) {
    const eveBefore = atLocal(ctx, off - 1, 18);
    if (eveBefore > soon) return eveBefore;
    const morning = atLocal(ctx, off, 9);
    if (morning > soon) return morning;
  }
  if (off === 0) {
    const noonish = atLocal(ctx, 0, 14);
    if (noonish > soon && due > noonish) return noonish;
  }
  return due > soon ? soon : null;
}

/** Remove date words from a task phrase so replies don't repeat them. */
const TIME_STRIP = new RegExp(
  '\\s*,?\\s*\\b(?:(?:by|on|before|till|until|this|next|agle|is)\\s+)?(?:' +
  DAY_WORDS.flat().join('|') + '|tomorrow|today|tonight|kal|aaj|parso|next week|agle hafte|month end|eod)' +
  '(?:\\s+(?:tak|ko|se pehle|morning|evening|night|afternoon|subah|shaam|raat))*\\b', 'gi');

const CLOCK_STRIP = /\s*,?\s*\b(?:(?:in|after)\s+(?:\d+|a|an|one|two|three|half an)\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?)|(?:\d+|ek|do|teen)\s+(?:minute|min|ghante|ghanta|din|hafte)\s+(?:mein|me|baad)|(?:at\s+)?\d{1,2}(?::\d{2})?\s?(?:am|pm|baje)|at\s+\d{1,2}(?::\d{2})?)\b/gi;

function stripTime(s) {
  return String(s).replace(CLOCK_STRIP, '').replace(TIME_STRIP, '').replace(/\s{2,}/g, ' ').replace(/\s+([,.])/g, '$1').trim();
}

module.exports = {
  DAY_NAMES, local, fromLocal, dayStart, atLocal, daysBetween, tense, clauseTense,
  resolveWhen, resolveRange, dayLabel, momentLabel, fmtDate, fmtClock, suggestReminder, stripTime, DAY_ALT,
};
