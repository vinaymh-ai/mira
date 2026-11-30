'use strict';
/*
 * Spoken replies through Sarvam's Bulbul text-to-speech, which reads Hinglish
 * the way an Indian speaker would. Optional: without SARVAM_API_KEY, or if the
 * call fails, the browser falls back to speechSynthesis (en-IN).
 */
const cache = new Map(); // text -> wav Buffer, so "Hear again" and repeats are instant

function config() {
  return {
    key: (process.env.SARVAM_API_KEY || '').trim(),
    model: (process.env.SARVAM_TTS_MODEL || 'bulbul:v4-flash').trim(),
    speaker: (process.env.SARVAM_TTS_SPEAKER || 'kavya_hi_conversational').trim(),
  };
}

const enabled = () => !!config().key;

/** Returns a WAV Buffer for the text. Throws on any failure. */
async function speak(text, lang) {
  const c = config();
  if (!c.key) throw new Error('SARVAM_API_KEY not set');
  const clean = String(text || '').replace(/["“”…]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!clean) throw new Error('Nothing to say');
  const language_code = lang === 'hinglish' ? 'hi-IN' : 'en-IN';
  const id = language_code + '|' + clean;
  if (cache.has(id)) return cache.get(id);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch('https://api.sarvam.ai/text-to-speech', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', 'api-subscription-key': c.key },
      body: JSON.stringify({ text: clean, language_code, model: c.model, speaker: c.speaker }),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + (await res.text()).slice(0, 200));
    const json = await res.json();
    const parts = Array.isArray(json.audios) ? json.audios : [];
    if (!parts.length) throw new Error('No audio returned');
    const wav = Buffer.from(parts.join(''), 'base64');
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    cache.set(id, wav);
    return wav;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { enabled, speak };
