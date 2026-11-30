# Mira

**Speak, and it is remembered.** Mira is a voice-first memory assistant for India. You speak ideas, conversations, commitments and moments in Hindi, English or both. Mira saves them as searchable memories, turns commitments into reminders, and answers questions using only what you saved.

Built for *India Runs on Voice*, the Scaler x Wispr Flow hackathon.

**Demo video:** [demo/mira-demo.mp4](demo/mira-demo.mp4) (2 min 45 s, with spoken replies).

## Run it

```bash
cp .env.example .env      # set LLM_API_KEY (any OpenAI-compatible API, e.g. FreeLLM)
docker compose up --build
```

Open **http://localhost:3000**.

Without Docker: `node server/index.js` (Node 18 or newer, no packages to install). Tests: `npm test`.

Without a key Mira still runs, on the built-in rule engine alone.

## The five demo scenarios

The Home screen has a **Try the demo** list. Tap the steps in order, or say them.

| # | Say this | What Mira does |
|---|----------|----------------|
| 1 | *Abhi Rahul se baat hui, client wants the deck by Friday, maine bola pricing slide main bana dungi. Also idea: reminders that trigger at metro stations.* | Three cards: Conversation (Rahul), Commitment (pricing slide, due Friday), Idea. Asks "Friday tak yaad dila doon?" |
| 2 | *Thursday shaam* | "Done. Reminder set for Thursday, 6 PM." (*haan* sets 9 AM on the deadline day, *nahi* skips.) |
| 3 | *What did I discuss with Rahul last week?* | A grounded answer of at most three sentences, with source cards showing date and memory ID. |
| 4 | *And what did I tell him I'd do?* | "him" resolves to Rahul from the last five turns. |
| 5 | *Raul ko budget sheet bhejni hai kal tak* | Saved with a **Needs a check** badge; no wrong person is created. |
| 6 | *Raul nahi, Rahul* | "Fixed. Raul saved as Rahul." The alias is kept in the Dictionary. |
| 7 | *Kal Snea ko woh grph bhejna hai.* | Saved as a Commitment with "Snea" and "grph" highlighted, and one question. |
| 8 | *haan* | Clears the badge. |
| 9 | *Iyer sir ne assignment ke baare mein kya bola tha?* | A Hindi question retrieves the English memory "Prof. Iyer said the ML assignment is due on the 5th." |
| 10 | *Woh metro wala idea kya tha?* | Recalls the metro-station idea. |
| 11 | *forget that* | Deletes the latest capture. |

## How a turn works

```
utterance
  ├─ command, correction, or short answer to Mira's question ──► rule engine (instant)
  └─ everything else ──► ONE LLM call returning JSON:
       {intent, query_en, person, date_range, memories[...], reply}
       (today's date in Asia/Kolkata and the personal dictionary are sent with every call)
         ├─ capture ► cards written, text_en / places / topics / uncertain words attached,
         │            each card embedded (1536 dimensions)
         └─ recall  ► cosine top 5 on query_en versus text_en, filtered by person and date,
                      then an answer written only from those cards
```

If the LLM is slow, rate limited or down, the rule engine handles the turn by itself, so the demo never stalls on a model. The server log says which path each turn took.

**Never invents.** A recall answer is built only from retrieved cards and lists the IDs it used. With no match Mira says "I don't have anything on that. Closest memory:" and shows one card.

**Never silently guesses.** A garbled word, a name one or two letters from a known one, or an unclear "kal" keeps the memory's type, adds the amber **Needs a check** badge, highlights the uncertain words, and asks exactly one question.

## Voice

* **Wispr Flow first.** The capture box is a plain text field: "Hold your Wispr Flow key and speak." A pasted burst is processed 1.5 seconds after it stops changing. Text typed key by key waits for Enter.
* **Mic fallback.** Browser SpeechRecognition (en-IN) with a pulsing mic, a live audio-level bar and a Stop button. After 3 silent seconds: "I can't hear you. Try again." If the browser has no speech recognition the mic is hidden and the hint reads "Use Wispr Flow or type."
* **Spoken replies.** With `SARVAM_API_KEY` set, replies are spoken by Sarvam's Bulbul voice, which reads Hinglish naturally. Without it, or if the call fails, the browser's speechSynthesis en-IN voice is used. There is a mute toggle in the header.
* Mira never records in the background and never captures other people.

## Screens

* **Home**: capture field, hint, mic, the latest reply with its cards, pending reminders, today's memories, mute toggle. Every save shows a 10-second Undo.
* **Memories**: searchable timeline filtered by People, Commitments, Ideas, Conversations, Moments, Needs a check.
* **People / Person page**: open commitments first, then all other memories.
* **Commitments**: yours, owed to you, done.
* **Dictionary**: people, aliases and terms, with the tip to add the same names to Wispr Flow's dictionary.

## Code map

```
public/            the web app (plain HTML, CSS, JavaScript, no build step)
server/index.js    HTTP server and API (Node built-ins only)
server/brain.js    LLM + rule engine orchestration, embeddings, semantic recall
server/llm.js      OpenAI-compatible client: understand(), answer(), embed()
server/tts.js      Sarvam Bulbul text-to-speech for spoken replies
server/engine/     rule engine: transliteration, time words, people, capture, recall
server/seed.js     15 demo memories over two weeks (Rahul, Amma, Sneha, Prof. Iyer)
server/store.js    one JSON file, written atomically
supabase/schema.sql  pgvector schema and match_memories() for the same recall query
test/              14 tests covering the demo scenarios (npm test)
```

## Settings

| Variable | Purpose |
|----------|---------|
| `LLM_API_KEY` | Key for an OpenAI-compatible API. Empty means rule engine only. |
| `LLM_BASE_URL` / `LLM_DOCKER_BASE_URL` | API base URL for `node` and for Docker. |
| `LLM_MODEL`, `LLM_FALLBACK_MODEL` | Preferred model, then comma-separated fallbacks. Each gets 5 seconds. |
| `EMBED_MODEL` | Embedding model. Must return 1536-dimension vectors. |
| `SARVAM_API_KEY` | Optional. Sarvam Bulbul voice for spoken replies. |
| `TZ_OFFSET_MINUTES` | Time zone for the demo data (330 = IST). |
| `SEED_DEMO` | `false` starts empty. |

## Honest limits of this prototype

* **Frontend is plain JavaScript, not React.** Same screens and behaviour, no component framework.
* **Storage is a JSON file, not Supabase.** The 1536-dimension vectors and the cosine top-5 search run in Node. `supabase/schema.sql` holds the equivalent pgvector schema and query, but it is not wired in and has not been run.
* **The LLM is paired with rules, not in sole charge.** The rule engine writes the cards and owns reminders so the demo is repeatable; the LLM supplies understanding, English text, clarifying questions and recall answers. On free model tiers, a slow or rate-limited call falls back to rules after about 5 seconds.
* Two people with the same name are not yet disambiguated ("Office wale Rahul ya cousin Rahul?").
* Reminders fire while the page is open (toast, voice, browser notification). There is no push service.
* One demo user, no login.
