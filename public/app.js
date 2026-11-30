/* Mira web app. Plain JavaScript, no build step, no external requests. */
(() => {
  'use strict';

  // ---- tiny helpers ----------------------------------------------------
  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TZ = -new Date().getTimezoneOffset();
  const pref = {
    get(key, fallback) { try { const v = localStorage.getItem('mira.' + key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; } },
    set(key, value) { try { localStorage.setItem('mira.' + key, JSON.stringify(value)); } catch (e) { /* private mode: keep in memory only */ } },
  };

  let S = { memories: [], people: [], terms: [], reminders: [], settings: { replyLang: 'auto' }, engine: { name: '', llm: { label: '' } }, pending: null };
  const ui = {
    tab: 'home', filter: 'all', query: '', person: null,
    last: null, busy: false, fresh: new Set(), stepsDone: new Set(),
    speak: pref.get('speak', true), autosend: pref.get('autosend', true), micLang: pref.get('micLang', 'en-IN'),
  };

  const DEMO = [
    ['Capture, in Hinglish', 'Abhi Rahul se baat hui, client wants the deck by Friday, maine bola pricing slide main bana dungi. Also idea: reminders that trigger at metro stations.'],
    ['Set the reminder by voice', 'Thursday shaam'],
    ['Ask about last week', 'What did I discuss with Rahul last week?'],
    ['Follow up', "And what did I tell him I'd do?"],
    ['A misheard name', 'Raul ko budget sheet bhejni hai kal tak'],
    ['Fix it by voice', 'Raul nahi, Rahul'],
    ['Noisy, misheard input', 'Kal Snea ko woh grph bhejna hai.'],
    ['Confirm it', 'haan'],
    ['Hindi question, English memory', 'Iyer sir ne assignment ke baare mein kya bola tha?'],
    ['Recall an idea', 'Woh metro wala idea kya tha?'],
    ['Change your mind', 'forget that'],
  ];
  const TYPE_LABEL = { commitment: 'Commitment', idea: 'Idea', conversation: 'Conversation', reflection: 'Reflection', moment: 'Moment' };
  const FILTERS = [['all', 'All'], ['people', 'People'], ['commitment', 'Commitments'], ['idea', 'Ideas'], ['conversation', 'Conversations'], ['moment', 'Moments'], ['check', 'Needs a check']];

  // ---- dates -----------------------------------------------------------
  const dayKey = (d) => { const x = new Date(d); return x.getFullYear() + '-' + x.getMonth() + '-' + x.getDate(); };
  const dayDiff = (d) => Math.round((new Date(new Date(d).toDateString()) - new Date(new Date().toDateString())) / 86400000);
  const clock = (d) => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function dayName(d) {
    const diff = dayDiff(d);
    if (diff === 0) return 'Today';
    if (diff === -1) return 'Yesterday';
    if (diff === 1) return 'Tomorrow';
    return new Date(d).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  }
  const stamp = (d) => dayName(d) + ', ' + clock(d);

  // ---- server ----------------------------------------------------------
  async function api(method, path, body) {
    const res = await fetch('/api/' + path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Request failed');
    return json;
  }
  async function act(method, path, body) {
    try { S = await api(method, path, body); render(); } catch (err) { toast(err.message, 'bad'); }
  }
  async function refresh() {
    try { S = await api('GET', 'state'); render(); checkReminders(); } catch (err) { /* offline for a moment: keep what we have */ }
  }

  // ---- speaking --------------------------------------------------------
  let audio = null, speakSeq = 0;
  function stopSpeaking() {
    if (audio) { audio.pause(); audio = null; }
    if ('speechSynthesis' in window) speechSynthesis.cancel();
  }
  /** Sarvam's Indian voice when the server has it; the browser's en-IN voice otherwise. */
  async function speak(text, lang) {
    if (!ui.speak) return;
    const seq = ++speakSeq;
    stopSpeaking();
    if (S.engine && S.engine.tts) {
      try {
        const res = await fetch('/api/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, lang }) });
        if (!res.ok) throw new Error('tts');
        const url = URL.createObjectURL(await res.blob());
        if (seq !== speakSeq || !ui.speak) return;
        audio = new Audio(url);
        audio.onended = () => URL.revokeObjectURL(url);
        await audio.play();
        return;
      } catch (e) { if (seq !== speakSeq) return; }
    }
    browserSpeak(text);
  }
  function browserSpeak(text) {
    if (!ui.speak || !('speechSynthesis' in window)) return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(String(text).replace(/["“”…]/g, ' '));
      const voices = speechSynthesis.getVoices();
      const v = voices.find((x) => x.lang === 'en-IN') || voices.find((x) => /^en/i.test(x.lang));
      if (v) u.voice = v;
      u.lang = 'en-IN';
      u.rate = 1.02;
      speechSynthesis.speak(u);
    } catch (e) { /* speech is a bonus, never a blocker */ }
  }

  function toast(text, kind) {
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = text;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), kind === 'remind' ? 12000 : 4500);
  }

  /** Every save can be taken back for 10 seconds. */
  function undoToast() {
    const el = document.createElement('div');
    el.className = 'toast undo';
    el.innerHTML = '<span>Saved.</span><button type="button" data-say="forget that">Undo</button>';
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), 10000);
  }

  // ---- talking to Mira -------------------------------------------------
  async function say(text) {
    text = String(text || '').trim();
    if (!text || ui.busy) return;
    cancelAuto();
    document.querySelectorAll('.toast.undo').forEach((el) => el.remove());
    ui.busy = true;
    ui.last = { said: text, reply: 'Understanding…', thinking: true, cards: [], sources: [] };
    ta.value = ''; prevLen = 0;
    renderTalk();
    try {
      const before = S.reminders.length;
      const { result, state } = await api('POST', 'utter', { text, tz: TZ });
      S = state;
      ui.last = { said: text, ...result };
      ui.fresh = new Set(result.cards);
      speak(result.reply, result.lang);
      if (S.reminders.length > before) askNotify();
      if (result.kind === 'capture' && result.cards.length) undoToast();
    } catch (err) {
      ui.last = { said: text, reply: 'I could not reach the server. Your words are back in the box, please try again.', cards: [], sources: [], error: true };
      ta.value = text; prevLen = text.length;
    }
    ui.busy = false;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (matchMedia('(pointer: fine)').matches) ta.focus();
  }

  // ---- composer: Wispr Flow first --------------------------------------
  const ta = $('#say');
  const autobar = $('#autobar');
  let prevLen = 0, autoTimer = null, recent = [];

  function armAuto() {
    cancelAuto();
    autobar.hidden = false;
    autoTimer = setTimeout(() => { autoTimer = null; autobar.hidden = true; say(ta.value); }, 1500);
  }
  function cancelAuto() {
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = null;
    autobar.hidden = true;
  }
  // Dictation tools insert a whole phrase at once (or far faster than fingers).
  // That burst is the signal to send after 1.5 s of quiet. Slow typing never auto-sends.
  ta.addEventListener('input', (e) => {
    const now = performance.now();
    const delta = ta.value.length - prevLen;
    prevLen = ta.value.length;
    recent = recent.filter((r) => now - r.t < 400);
    if (delta > 0) recent.push({ t: now, n: delta });
    const burst = e.inputType === 'insertFromPaste' || e.inputType === 'insertFromDrop' || delta >= 12 || recent.reduce((a, r) => a + r.n, 0) >= 12;
    if (!ui.autosend || listening) return;
    if (burst && ta.value.trim().split(/\s+/).length >= 1) armAuto();
    else if (autoTimer) cancelAuto();
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); say(ta.value); }
  });
  autobar.addEventListener('click', () => { cancelAuto(); ta.focus(); });
  $('#composer').addEventListener('submit', (e) => { e.preventDefault(); say(ta.value); });

  // ---- mic fallback (for people without Wispr Flow) ---------------------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const micBtn = $('#mic');
  const hint = $('#hint');
  const HINT = SR ? 'Hold your Wispr Flow key and speak.' : 'Use Wispr Flow or type.';
  const levelBar = $('#level');
  const stopBtn = $('#stop');
  let listening = false, rec = null, meter = null;

  function setHint(text, warn) { hint.textContent = text || HINT; hint.classList.toggle('warn', !!warn); }

  async function startMeter() {
    if (/Android/i.test(navigator.userAgent) || !navigator.mediaDevices) return null; // Android shares one mic: don't fight the recogniser
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { noiseSuppression: true, echoCancellation: true, autoGainControl: true } });
      const AC = window.AudioContext || window.webkitAudioContext;
      const ac = new AC();
      const an = ac.createAnalyser();
      an.fftSize = 512;
      ac.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize);
      let raf = 0, heard = false;
      const started = performance.now();
      const tick = () => {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        const level = Math.min(1, Math.sqrt(sum / buf.length) * 6);
        micBtn.style.setProperty('--level', level.toFixed(2));
        levelBar.firstElementChild.style.width = Math.round(level * 100) + '%';
        if (level > 0.12) heard = true;
        if (!heard && performance.now() - started > 3000) setHint("I can't hear you. Try again.", true);
        raf = requestAnimationFrame(tick);
      };
      tick();
      return () => { cancelAnimationFrame(raf); stream.getTracks().forEach((t) => t.stop()); ac.close().catch(() => {}); micBtn.style.setProperty('--level', 0); };
    } catch (e) { return null; }
  }

  function stopMic() {
    listening = false;
    micBtn.setAttribute('aria-pressed', 'false');
    levelBar.hidden = true; stopBtn.hidden = true;
    if (meter) { meter(); meter = null; }
    if (rec) { try { rec.stop(); } catch (e) { /* already stopped */ } }
  }

  async function startMic() {
    if (!SR) { setHint('This browser has no built-in speech recognition. Use Wispr Flow, or type.', true); return; }
    cancelAuto();
    stopSpeaking();
    let finalText = '';
    rec = new SR();
    rec.lang = ui.micLang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (e) => {
      let text = '';
      for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
      ta.value = text; prevLen = text.length;
      if (e.results[e.results.length - 1].isFinal) finalText = text;
      setHint('Listening…');
    };
    rec.onerror = (e) => {
      const msg = { 'not-allowed': 'Microphone permission is blocked for this page.', 'service-not-allowed': 'Microphone permission is blocked for this page.', 'no-speech': "I can't hear you. Try again.", network: 'Browser speech recognition needs internet. Use Wispr Flow, or type.', 'audio-capture': 'No microphone found.' }[e.error];
      if (msg) setHint(msg, true);
    };
    rec.onend = () => {
      const text = (finalText || ta.value).trim();
      const wasListening = listening;
      stopMic();
      if (wasListening && text) { setHint(); say(text); }
    };
    try { rec.start(); } catch (e) { setHint('Could not start the microphone.', true); return; }
    listening = true;
    micBtn.setAttribute('aria-pressed', 'true');
    levelBar.hidden = false; stopBtn.hidden = false;
    setHint('Listening…');
    meter = await startMeter();
    if (!listening && meter) { meter(); meter = null; }
  }
  micBtn.addEventListener('click', () => (listening ? stopMic() : startMic()));
  stopBtn.addEventListener('click', () => stopMic());

  // ---- cards -----------------------------------------------------------
  const personName = (id) => { const p = S.people.find((x) => x.id === id); return p ? p.name : null; };

  function highlight(text, words) {
    let html = esc(text);
    for (const w of words || []) {
      const variants = w === '…' || w === '...' ? ['…', '...'] : [w];
      for (const v of variants) {
        const safe = esc(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        html = html.replace(new RegExp('(^|[^\\w>])(' + safe + ')(?![\\w<])', 'i'), '$1<mark>$2</mark>');
      }
    }
    return html;
  }

  function checkLine(m) {
    const c = m.check || {};
    if (c.question) return esc(c.question);
    if (c.kind === 'name') return 'Heard “' + esc(c.words[0]) + '”. Did you mean ' + esc(c.suggestion) + '?';
    if (c.kind === 'who') return 'Who is this about?';
    if (c.kind === 'kal') return '“Kal”: yesterday or tomorrow?';
    return 'Part of this was unclear.';
  }

  function card(m) {
    const done = m.status === 'done';
    const label = m.type === 'commitment' && m.direction === 'theirs' ? 'Owed to you' : TYPE_LABEL[m.type] || 'Moment';
    const pills = [];
    for (const id of m.people) { const n = personName(id); if (n) pills.push(`<button class="pill" type="button" data-person="${esc(id)}">${esc(n)}</button>`); }
    if (m.due_at) {
      const over = !done && new Date(m.due_at) < new Date();
      pills.push(`<span class="pill ${over ? 'over' : 'due'}">${over ? 'Was due ' : 'Due '}${esc(dayName(m.due_at))}${m.due_has_time ? ', ' + esc(clock(m.due_at)) : ''}</span>`);
    }
    for (const r of S.reminders) if (r.memory_id === m.id && !r.delivered) pills.push(`<span class="pill bell">Reminder ${esc(stamp(r.remind_at))}</span>`);
    const heard = m.original && /[ऀ-ॿ]/.test(m.original) ? `<p class="heard">Heard: ${esc(m.original)}</p>` : '';
    const body = m.type === 'commitment'
      ? `<label class="task"><input type="checkbox" data-done="${esc(m.id)}" ${done ? 'checked' : ''} aria-label="Mark as done"><span>${esc(m.task || m.text)}</span></label><p class="text" style="font-size:14px;color:var(--muted)">${highlight(m.text, m.check && m.check.words)}</p>`
      : `<p class="text">${highlight(m.text, m.check && m.check.words)}</p>`;
    const flag = m.needs_check ? `<div class="flagrow"><b>Needs a check</b><span>${checkLine(m)}</span><button type="button" data-ok="${esc(m.id)}">Looks right</button></div>` : '';
    return `<article class="card t-${esc(m.type)}${done ? ' done' : ''}${ui.fresh.has(m.id) ? ' new' : ''}">
      <div class="card-top"><span class="type">${esc(label)}</span><span>${esc(stamp(m.created_at))} · <code class="mid">${esc(m.id)}</code></span><button class="x" type="button" data-del="${esc(m.id)}" aria-label="Delete this memory">×</button></div>
      ${body}${heard}${m.english && m.lang !== 'en' ? `<p class="heard">English: ${esc(m.english)}</p>` : ''}${pills.length ? `<div class="meta">${pills.join('')}</div>` : ''}${flag}
    </article>`;
  }
  const cards = (list, empty) => (list.length ? `<div class="cards">${list.map(card).join('')}</div>` : `<p class="empty">${esc(empty)}</p>`);

  // ---- views -----------------------------------------------------------
  function quickReplies() {
    const p = S.pending;
    if (!p || !ui.last || ui.last.thinking) return '';
    const hi = ui.last.lang === 'hinglish';
    const b = (label, text, ghost) => `<button type="button" data-say="${esc(text)}"${ghost ? ' class="ghost"' : ''}>${esc(label)}</button>`;
    if (p.type === 'reminder') return `<div class="quick">${b(hi ? 'Haan' : 'Yes', hi ? 'haan' : 'yes')}${b(hi ? 'Nahi' : 'No', hi ? 'nahi' : 'no', true)}</div>`;
    if (p.type === 'offer') return `<div class="quick">${b(hi ? 'Haan, dikhao' : 'Yes, show it', 'yes')}${b(hi ? 'Nahi' : 'No', 'no', true)}</div>`;
    if (p.type === 'save_or_ask') return `<div class="quick">${b('Save it', 'save it')}${b("I'm asking", "I'm asking", true)}</div>`;
    if (p.type === 'clarify' && p.kind === 'kal') return `<div class="quick">${b('Yesterday', 'yesterday')}${b('Tomorrow', 'tomorrow')}</div>`;
    if (p.type === 'clarify' && p.kind === 'name') return `<div class="quick">${b(hi ? 'Haan' : 'Yes', 'yes')}${b(hi ? 'Nahi, naya naam' : 'No, new person', 'no', true)}</div>`;
    return '';
  }

  function renderTalk() {
    const L = ui.last;
    if (!L) {
      $('#talk').innerHTML = `<div class="bubble"><div class="who">Mira</div><p>Tell me something to remember, or ask me about something you said before.</p></div>`;
      return;
    }
    const byId = (id) => S.memories.find((m) => m.id === id);
    const shown = (L.sources && L.sources.length ? L.sources : L.cards || []).map(byId).filter(Boolean);
    const title = L.sources && L.sources.length ? 'From your memories' : L.kind === 'capture' ? 'Just saved' : shown.length ? 'Updated' : '';
    $('#talk').innerHTML = `
      <p class="you"><b>You:</b> ${esc(L.said)}</p>
      <div class="bubble${L.thinking ? ' thinking' : ''}${L.question ? ' asks' : ''}">
        <div class="who">Mira<button type="button" id="again">${ui.speak ? 'Hear again' : 'Sound is off'}</button></div>
        <p>${esc(L.reply)}</p>${quickReplies()}
      </div>
      ${shown.length ? `<div class="from">${esc(title)}</div><div class="cards">${shown.map(card).join('')}</div>` : ''}`;
  }

  function renderHome() {
    renderTalk();
    $('#demoList').innerHTML = DEMO.map(([label, text], i) => `<li class="${ui.stepsDone.has(i) ? 'done' : ''}"><button type="button" data-step="${i}"><b>${i + 1}. ${esc(label)}</b><span>${esc(text)}</span></button></li>`).join('');
    const due = S.reminders.filter((r) => !r.delivered).sort((a, b) => new Date(a.remind_at) - new Date(b.remind_at));
    $('#reminders').innerHTML = due.length ? due.map((r) => {
      const m = S.memories.find((x) => x.id === r.memory_id);
      return `<article class="card"><div class="card-top"><span class="type">Reminder</span><span>${esc(stamp(r.remind_at))}</span><button class="x" type="button" data-delrem="${esc(r.id)}" aria-label="Cancel this reminder">×</button></div><p class="text">${esc(m ? (m.task || m.text) : 'Something you asked me to remember')}</p></article>`;
    }).join('') : '<p class="empty">No pending reminders. Mira sets one only after you say yes.</p>';
    const shownNow = new Set(ui.last ? [...(ui.last.cards || []), ...(ui.last.sources || [])] : []);
    const today = S.memories.filter((m) => dayDiff(m.created_at) === 0 && !shownNow.has(m.id));
    $('#today').innerHTML = today.length ? today.map(card).join('') : `<p class="empty">${shownNow.size ? 'Nothing else yet today.' : 'Nothing yet today. Say the first thing on your mind.'}</p>`;
  }

  function matches(m) {
    if (ui.filter === 'check' && !m.needs_check) return false;
    if (ui.filter === 'people' && !m.people.length) return false;
    if (ui.filter !== 'all' && ui.filter !== 'check' && ui.filter !== 'people' && !(m.kinds || [m.type]).includes(ui.filter) && m.type !== ui.filter) return false;
    const q = ui.query.trim().toLowerCase();
    if (!q) return true;
    const hay = [m.text, m.original, m.task, m.english, ...(m.topics || []), ...m.people.map(personName)].filter(Boolean).join(' ').toLowerCase();
    return q.split(/\s+/).every((w) => hay.includes(w));
  }

  function grouped(list) {
    let html = '', last = null;
    for (const m of list) {
      const k = dayKey(m.created_at);
      if (k !== last) { if (last !== null) html += '</div>'; html += `<div class="day">${esc(dayName(m.created_at))}</div><div class="cards">`; last = k; }
      html += card(m);
    }
    return html ? html + '</div>' : '';
  }

  function renderMemories() {
    $('#filters').innerHTML = FILTERS.map(([k, label]) => {
      const n = k === 'check' ? S.memories.filter((m) => m.needs_check).length : null;
      return `<button class="chip${ui.filter === k ? ' active' : ''}" type="button" data-filter="${k}">${label}${n ? ' (' + n + ')' : ''}</button>`;
    }).join('');
    const list = S.memories.filter(matches);
    $('#timeline').innerHTML = grouped(list) || `<p class="empty">No memories match. Try fewer words, or ask Mira on the Home tab.</p>`;
  }

  function renderPeople() {
    const el = $('#people');
    const p = ui.person && S.people.find((x) => x.id === ui.person);
    if (!p) {
      el.innerHTML = `<h1 class="title">People</h1>` + (S.people.length ? S.people.map((x) => `
        <button class="person" type="button" data-person="${esc(x.id)}">
          <span class="avatar">${esc(x.name.replace(/^(Prof|Dr|Mr|Mrs|Ms)\.?\s+/, '')[0] || '?')}</span>
          <span><strong>${esc(x.name)}</strong><small>${x.count} ${x.count === 1 ? 'memory' : 'memories'}${x.aliases.length ? ' · also heard as ' + esc(x.aliases.map((a) => a.text).join(', ')) : ''}</small></span>
        </button>`).join('') : `<p class="empty">People you mention will appear here.</p>`);
      return;
    }
    const mine = S.memories.filter((m) => m.people.includes(p.id));
    const open = mine.filter((m) => m.type === 'commitment' && m.status === 'open');
    const rest = mine.filter((m) => !open.includes(m));
    el.innerHTML = `<button class="back" type="button" data-person="">‹ All people</button>
      <h1 class="title">${esc(p.name)}</h1>
      ${p.aliases.length ? `<p class="empty" style="padding-top:0">Also heard as ${esc(p.aliases.map((a) => a.text).join(', '))}</p>` : ''}
      <h2 class="h" style="margin-top:8px">Open commitments</h2>${cards(open, 'Nothing open with ' + p.name + '.')}
      <h2 class="h">All other memories</h2>${grouped(rest) || `<p class="empty">Nothing else yet.</p>`}`;
  }

  function renderPromises() {
    const all = S.memories.filter((m) => m.type === 'commitment');
    const byDue = (a, b) => (a.due_at ? new Date(a.due_at) : 8.64e15) - (b.due_at ? new Date(b.due_at) : 8.64e15);
    const mine = all.filter((m) => m.status === 'open' && m.direction !== 'theirs').sort(byDue);
    const theirs = all.filter((m) => m.status === 'open' && m.direction === 'theirs').sort(byDue);
    const done = all.filter((m) => m.status === 'done');
    $('#promises').innerHTML = `
      <h2 class="h" style="margin-top:6px">You committed (${mine.length})</h2>${cards(mine, 'No open commitments. Nice.')}
      <h2 class="h">Owed to you (${theirs.length})</h2>${cards(theirs, 'Nobody owes you anything right now.')}
      <h2 class="h">Done (${done.length})</h2>${cards(done, 'Tick a commitment and it lands here.')}`;
    const badge = $('#openCount');
    badge.hidden = !mine.length;
    badge.textContent = mine.length;
  }

  function renderSettings() {
    const sel = (value, options) => options.map(([v, l]) => `<option value="${v}"${v === value ? ' selected' : ''}>${l}</option>`).join('');
    $('#settings').innerHTML = `
      <div class="set"><h3>People and aliases</h3><p>Misheard spellings are linked to the right person. <b>Add these names to Wispr Flow's dictionary too.</b></p>
        ${S.people.map((p) => `<div class="dict"><strong>${esc(p.name)}</strong>
          <div class="meta">${p.aliases.map((a) => `<button class="pill" type="button" data-unalias="${esc(p.id)}" data-alias="${esc(a.text)}" title="Remove">${esc(a.text)} ×</button>`).join('') || '<span class="pill tag">no aliases yet</span>'}</div>
          <form data-alias-for="${esc(p.id)}"><input type="text" placeholder="Add an alias, like Rahul bhai" aria-label="Alias for ${esc(p.name)}" maxlength="40"><button class="btn" type="submit">Add</button></form></div>`).join('') || '<p>No people yet.</p>'}
      </div>
      <div class="set"><h3>Terms</h3><p>Project names, course codes and other words Mira should recognise as spoken.</p>
        <div class="meta">${(S.terms || []).map((t) => `<button class="pill" type="button" data-unterm="${esc(t)}" title="Remove">${esc(t)} ×</button>`).join('') || '<span class="pill tag">no terms yet</span>'}</div>
        <form data-term-form><input type="text" placeholder="Add a term, like capstone" aria-label="New term" maxlength="40"><button class="btn" type="submit">Add</button></form>
      </div>
      <div class="set"><h3>Voice</h3><p>Mira is built for Wispr Flow: click the box on Home, hold your Flow key and speak. The mic button is a fallback that uses the browser's own speech recognition.</p>
        <label class="row"><span>Speak replies aloud</span><input type="checkbox" data-pref="speak"${ui.speak ? ' checked' : ''}></label>
        <label class="row"><span>Send dictation after 1.5 s of quiet</span><input type="checkbox" data-pref="autosend"${ui.autosend ? ' checked' : ''}></label>
        <label class="row"><span>Mic fallback listens for</span><select data-pref="micLang">${sel(ui.micLang, [['en-IN', 'English and Hinglish'], ['hi-IN', 'Hindi (Devanagari)']])}</select></label>
        <label class="row"><span>Mira replies in</span><select data-setting="replyLang">${sel(S.settings.replyLang, [['auto', 'The mix you used'], ['en', 'English'], ['hinglish', 'Hinglish']])}</select></label>
      </div>
      <div class="set"><h3>Engine</h3><p>${esc(S.engine.name)}.</p><div class="keyline">${S.engine.tts ? 'Voice: Sarvam Bulbul. ' : 'Voice: browser speech. '}${esc(S.engine.llm.label)} ${S.engine.embedded || 0} of ${S.memories.length} memories embedded.</div></div>
      <div class="set"><h3>Privacy</h3><p>Mira saves only what you choose to say into it. It never listens in the background and never records other people. “Rahul told me…” is stored as your own account. Say “forget that” to delete the last thing you said.</p></div>
      <div class="set"><h3>Your data</h3><p>${S.memories.length} memories, ${S.people.length} people, stored on this server only.</p>
        <div class="btns"><a class="btn" href="/api/export" download>Export JSON</a><button class="btn" type="button" data-reset="demo">Reset demo data</button><button class="btn danger" type="button" data-reset="empty">Delete everything</button></div>
      </div>`;
  }

  function render() {
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + ui.tab));
    document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === ui.tab));
    $('#engineBadge').textContent = S.engine.llm && S.engine.llm.enabled ? 'LLM on' : 'Built-in engine';
    $('#mute').textContent = ui.speak ? 'Sound on' : 'Muted';
    $('#mute').setAttribute('aria-pressed', String(!ui.speak));
    renderHome();
    renderPromises();
    if (ui.tab === 'memories') renderMemories();
    if (ui.tab === 'people') renderPeople();
    if (ui.tab === 'settings' && !$('#settings').contains(document.activeElement)) renderSettings();
    else if (ui.tab === 'settings' && !$('#settings').innerHTML) renderSettings();
  }

  function go(tab, extra) {
    Object.assign(ui, { tab }, extra || {});
    if (tab === 'settings') $('#settings').innerHTML = '';
    render();
    window.scrollTo(0, 0);
  }

  // ---- reminders -------------------------------------------------------
  function askNotify() {
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  }
  function checkReminders() {
    const now = Date.now();
    for (const r of S.reminders) {
      if (r.delivered || new Date(r.remind_at).getTime() > now || r.firing) continue;
      r.firing = true;
      const m = S.memories.find((x) => x.id === r.memory_id);
      const what = m ? (m.task || m.text) : 'something you asked me to remember';
      toast('Reminder: ' + what, 'remind');
      speak('Reminder. ' + what);
      try { if ('Notification' in window && Notification.permission === 'granted') new Notification('Mira reminder', { body: what }); } catch (e) { /* in-app toast is enough */ }
      api('POST', 'reminders/' + r.id + '/ack').then((s) => { S = s; render(); }).catch(() => {});
    }
  }

  // ---- events ----------------------------------------------------------
  document.addEventListener('click', (e) => {
    const t = e.target.closest('button, a');
    if (!t) return;
    const d = t.dataset;
    if (d.tab) return go(d.tab, d.tab === 'people' ? { person: null } : null);
    if (d.step !== undefined) { ui.stepsDone.add(+d.step); return say(DEMO[+d.step][1]); }
    if (d.say) return say(d.say);
    if (d.filter) { ui.filter = d.filter; return renderMemories(); }
    if (d.person !== undefined) return go('people', { person: d.person || null });
    if (d.del) { if (ui.last) { ui.last.cards = (ui.last.cards || []).filter((id) => id !== d.del); ui.last.sources = (ui.last.sources || []).filter((id) => id !== d.del); } return act('DELETE', 'memories/' + d.del); }
    if (d.delrem) return act('DELETE', 'reminders/' + d.delrem);
    if (d.unterm) return act('DELETE', 'terms', { term: d.unterm }).then(renderSettings);
    if (t.id === 'mute') { ui.speak = !ui.speak; pref.set('speak', ui.speak); if (!ui.speak) stopSpeaking(); return render(); }
    if (d.ok) return act('POST', 'memories/' + d.ok, { needs_check: false });
    if (d.unalias) return act('DELETE', 'people/' + d.unalias + '/alias', { alias: d.alias }).then(renderSettings);
    if (d.reset) {
      const sure = d.reset === 'empty' ? 'Delete every memory, person and reminder? This cannot be undone.' : 'Replace everything with fresh demo data?';
      if (!confirm(sure)) return;
      ui.last = null; ui.stepsDone.clear();
      return act('POST', 'reset', { mode: d.reset, tz: TZ }).then(renderSettings);
    }
    if (t.id === 'again' && ui.last) return speak(ui.last.reply, ui.last.lang);
    if (t.id === 'engineBadge') return go('settings');
  });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.done) return act('POST', 'memories/' + t.dataset.done, { status: t.checked ? 'done' : 'open' });
    if (t.dataset.pref) {
      const v = t.type === 'checkbox' ? t.checked : t.value;
      ui[t.dataset.pref] = v; pref.set(t.dataset.pref, v);
      if (t.dataset.pref === 'speak' && !v) stopSpeaking();
      return renderTalk();
    }
    if (t.dataset.setting) return act('POST', 'settings', { [t.dataset.setting]: t.value });
  });
  document.addEventListener('submit', (e) => {
    const tf = e.target.closest('form[data-term-form]');
    if (tf) {
      e.preventDefault();
      const v = $('input', tf).value.trim();
      if (v) act('POST', 'terms', { term: v }).then(renderSettings);
      return;
    }
    const f = e.target.closest('form[data-alias-for]');
    if (!f) return;
    e.preventDefault();
    const input = $('input', f);
    if (input.value.trim()) act('POST', 'people/' + f.dataset.aliasFor + '/alias', { alias: input.value.trim() }).then(renderSettings);
  });
  $('#search').addEventListener('input', (e) => { ui.query = e.target.value; renderMemories(); });

  // ---- start -----------------------------------------------------------
  if ('speechSynthesis' in window) speechSynthesis.getVoices();
  if (!SR) micBtn.hidden = true; // no browser speech recognition: Wispr Flow or typing only
  setHint();
  refresh();
  setInterval(checkReminders, 15000);
  setInterval(refresh, 60000);
  if (matchMedia('(pointer: fine)').matches) ta.focus();
})();
