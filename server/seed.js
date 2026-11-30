'use strict';
/*
 * Demo memories. They are spoken through the same capture pipeline as real
 * input, at timestamps relative to today, so "last week" always means last
 * week whenever the app is started.
 */
const { capture } = require('./engine/capture');
const { dayStart } = require('./engine/time');

// week: -1 = last week (Mon to Sun), dow: 1 = Monday ... 7 = Sunday. Or ago: days before today.
const SEEDS = [
  { ago: 13, h: 20, m: 15, text: 'Idea: a weekly voice recap of every promise I made, like a personal standup.' },
  { ago: 12, h: 17, m: 40, text: 'Met Sneha at the cafe. She is moving to Pune in January for the new job.' },
  { ago: 11, h: 13, m: 5, text: 'Rahul bhai ko 500 rupaye dene hai, lunch ke liye.' },
  { week: -1, dow: 2, h: 11, m: 0, text: 'Talked to Rahul and reviewed the client budget. The client wants fewer slides in the deck and a clear competitor comparison.' },
  { week: -1, dow: 2, h: 11, m: 6, text: "I told Rahul I'll send him the revenue numbers by Thursday.", done: true },
  { week: -1, dow: 3, h: 19, m: 30, text: 'Metro mein idea aaya: ek app jo station aane se pehle reminder de, location ke hisaab se.' },
  { week: -1, dow: 4, h: 21, m: 10, text: 'Amma ne bola Diwali ke liye ghar aana hai, tickets jaldi book karna hai.' },
  { week: -1, dow: 5, h: 16, m: 0, text: 'Prof. Iyer said the capstone review is on the 12th and he wants a one page summary before that.' },
  { week: -1, dow: 6, h: 10, m: 20, text: 'Sneha will send me the Goa trip budget by Monday.' },
  { ago: 6, h: 15, m: 30, text: 'Prof. Iyer said the ML assignment is due on the 5th.' },
  { ago: 4, h: 18, m: 45, text: 'Sneha told me about a Kannada class near Indiranagar on weekends.' },
  { ago: 3, h: 9, m: 30, text: 'Idea for the capstone: compare voice notes against typed notes for recall accuracy.' },
  { ago: 2, h: 8, m: 50, text: 'I need to renew my metro card before month end.' },
  { ago: 1, h: 18, m: 5, text: 'Amma se baat hui, Saturday ko unka birthday dinner hai, mujhe cake order karna hai.' },
  { ago: 1, h: 21, m: 30, text: 'Prof. Iyer ko capstone summary bhejni hai Wednesday tak.' },
];

function seed(store, now, tz) {
  const today = { now, tz };
  const sinceMonday = (new Date(now.getTime() + tz * 60000).getUTCDay() + 6) % 7;
  const stamped = SEEDS.map((s) => {
    const offset = s.week !== undefined ? -sinceMonday + 7 * s.week + (s.dow - 1) : -s.ago;
    const at = new Date(dayStart(today, offset).getTime() + (s.h * 60 + s.m) * 60000);
    return { ...s, at };
  }).filter((s) => s.at < now).sort((a, b) => a.at - b.at);

  for (const s of stamped) {
    const made = capture(store, s.text, s.text, { now: s.at, tz });
    for (const mem of made) {
      mem.batch = 'seed';
      if (s.done && mem.type === 'commitment') mem.status = 'done';
    }
  }
  store.data.session = { pending: null, lastBatch: null, lastRecall: null };
  store.data.seeded_at = now.toISOString();
  return stamped.length;
}

module.exports = { seed, SEEDS };
