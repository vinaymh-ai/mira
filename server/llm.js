'use strict';
/*
 * LLM client for any OpenAI-compatible API (FreeLLM, OpenAI, ...).
 *
 *   understand()  one call that turns an utterance into Mira's JSON contract
 *   answer()      a grounded answer written only from retrieved memory cards
 *   embed()       1536-dimension embeddings for semantic recall
 *
 * Every call has a timeout and throws on failure. Callers fall back to the
 * built-in rule engine, so Mira keeps working when the model is slow or down.
 */

function config() {
  return {
    key: (process.env.LLM_API_KEY || '').trim(),
    base: (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').trim().replace(/\/+$/, ''),
    model: (process.env.LLM_MODEL || 'auto').trim(),
    fallback: (process.env.LLM_FALLBACK_MODEL || '').trim(),
    embedModel: (process.env.EMBED_MODEL || 'auto').trim(),
  };
}

const EMBED_DIM = 1536;

function status() {
  const c = config();
  if (!c.key) return { enabled: false, label: 'LLM key not set. Running on the built-in engine.' };
  return { enabled: true, label: 'LLM on (' + c.model + ' via ' + c.base.replace(/^https?:\/\//, '') + '), ' + EMBED_DIM + '-dimension embeddings.' };
}

async function post(path, body, ms) {
  const c = config();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(c.base + path, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + c.key },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + (await res.text()).slice(0, 160));
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function parseJSON(text) {
  const s = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(s); } catch (e) { /* fall through to the outermost braces */ }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('Model did not return JSON');
  return JSON.parse(s.slice(a, b + 1));
}

/**
 * One JSON chat call. Free routers vary a lot in speed, so each model gets a
 * short timeout and the next one in LLM_FALLBACK_MODEL (comma separated) takes over.
 */
async function chatJSON(system, user, ms = 5000) {
  const c = config();
  const models = [...new Set([c.model, ...c.fallback.split(',')].map((m) => m.trim()).filter(Boolean))];
  let lastErr = null;
  for (const model of models) {
    try {
      const json = await post('/chat/completions', {
        model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }, ms);
      const out = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
      return parseJSON(out);
    } catch (err) { lastErr = err; }
  }
  throw lastErr || new Error('No model configured');
}

const UNDERSTAND = `You are the language layer of Mira, a voice-first memory assistant for India. The user speaks Hindi, English or Hinglish, often noisy and code-switched. Read ONE utterance and return ONLY a JSON object with exactly these keys:

{
  "intent": "capture" | "recall" | "correction" | "reminder_reply" | "unclear",
  "query_en": string or null,      // for recall: the question rewritten as a short English search query
  "person": string or null,        // for recall: the person asked about, using the dictionary's canonical name; resolve him/her/unhone from the recent turns
  "date_range": {"from": "YYYY-MM-DD", "to": "YYYY-MM-DD"} or null,   // for recall: the period asked about
  "memories": [                    // for capture: one item per distinct memory, else []
    {
      "type": "conversation" | "idea" | "commitment" | "moment",
      "text_original": string,     // the user's own words for this memory
      "text_en": string,           // faithful plain-English version
      "people": [string], "places": [string], "topics": [string],
      "event_date": "YYYY-MM-DD" or null,
      "deadline": "YYYY-MM-DD" or null,
      "owner": string or null,     // who must do it ("me" for the user)
      "recipient": string or null, // who it is for
      "needs_check": boolean,
      "uncertain_words": [string], // garbled words, or names that resemble but do not match the dictionary
      "clarify_question": string or null   // exactly one short yes/no question in the user's language mix
    }
  ],
  "reply": string                  // what Mira says, under 25 words, in the user's language mix
}

Rules:
- A question about the past is "recall". A statement to remember is "capture". "X nahi, Y" fixing a word is "correction". A bare yes/no/time answering Mira's last question is "reminder_reply". If you cannot tell capture from recall, use "unclear".
- Never silently guess. Set needs_check when a word is garbled, a name resembles but does not match the dictionary, or a date cannot be resolved. Keep the memory's type.
- Time words: subah 9 AM, dopahar 1 PM, shaam 6 PM, raat 9 PM. "Kal" is yesterday with past tense and tomorrow with future tense.
- Never invent facts, people or dates that were not said.`;

/** The single LLM call of the capture flow. Returns the JSON contract above. */
async function understand(text, { today, dictionary, turns }) {
  const user = [
    'Today (Asia/Kolkata): ' + today,
    'Personal dictionary: ' + JSON.stringify(dictionary),
    'Recent turns (oldest first): ' + JSON.stringify(turns || []),
    'Utterance: ' + JSON.stringify(text),
  ].join('\n');
  const out = await chatJSON(UNDERSTAND, user);
  if (!out || typeof out.intent !== 'string') throw new Error('Model reply had no intent');
  if (!Array.isArray(out.memories)) out.memories = [];
  return out;
}

const ANSWER = `You answer a question for Mira, a personal memory assistant, using ONLY the memory cards given. Return ONLY JSON: {"found": boolean, "answer": string, "used_ids": [string]}.
- If no card answers the question, return {"found": false, "answer": "", "used_ids": []}. Never use outside knowledge and never invent.
- Otherwise answer in plain English, at most 3 short sentences, speaking to the user as "you". Mention dates like "On 18 Nov" (say "Today" for today's cards). Commitments the user made are things "you committed to".
- used_ids lists only the cards the answer relies on (at most 3).`;

/** A grounded answer from retrieved cards: { found, answer, used_ids }. */
async function answer(question, cards, { today, turns }) {
  const user = [
    'Today: ' + today,
    'Recent turns: ' + JSON.stringify(turns || []),
    'Question: ' + JSON.stringify(question),
    'Memory cards: ' + JSON.stringify(cards),
  ].join('\n');
  const out = await chatJSON(ANSWER, user);
  return { found: !!(out && out.found), answer: String((out && out.answer) || '').trim(), used_ids: Array.isArray(out && out.used_ids) ? out.used_ids.map(String) : [] };
}

/** English versions for a batch of memories: [{ id, text }] -> { id: english }. */
async function translate(items) {
  const out = await chatJSON(
    'Rewrite each note in plain English, one sentence each. Keep every name, number and date exactly as given. Return ONLY JSON: {"items": [{"id": string, "en": string}]}.',
    JSON.stringify({ items }), 15000);
  const map = {};
  for (const it of (out && out.items) || []) if (it && it.id && typeof it.en === 'string') map[it.id] = it.en.trim().slice(0, 600);
  return map;
}

/** Embed a list of strings. Returns one 1536-number array per input. */
async function embed(texts) {
  const c = config();
  const json = await post('/embeddings', { model: c.embedModel, input: texts, dimensions: EMBED_DIM }, 12000);
  const rows = (json && json.data) || [];
  if (rows.length !== texts.length) throw new Error('Embedding count mismatch');
  return rows.sort((a, b) => (a.index || 0) - (b.index || 0)).map((r) => {
    if (!Array.isArray(r.embedding) || r.embedding.length !== EMBED_DIM) throw new Error('Expected ' + EMBED_DIM + ' dimensions, got ' + (r.embedding && r.embedding.length));
    return r.embedding;
  });
}

module.exports = { status, understand, answer, translate, embed, EMBED_DIM };
