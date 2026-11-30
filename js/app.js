// Payday browser app: microphone, speech, screens. The conversation logic lives in dialog.js.
import { Dialog } from './dialog.js';
import { createStore, summary, daysLastYear, inr, summaryText } from './ledger.js';

const $ = (s) => document.querySelector(s);
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
// /?demo=1 is for recorded demos: no real microphone or voice, sentences are played in by script.
const DEMO = new URLSearchParams(location.search).has('demo');

// Shown under the mic so a first-time user (or judge) knows what to say.
const TRY = [
  'आज शर्मा जी के यहाँ पूरा दिन, 700 रुपये',
  'शर्मा जी का कितना बाकी है?',
  'Sarma ji ne hazaar diye',
  'इस साल कितने दिन काम हुआ?',
];

const PHRASES = [
  'आज शर्मा ठेकेदार के यहां सेक्टर 62 में पूरा दिन काम किया 700 तय हुआ 200 एडवांस लिया',
  'haan',
  'nahi',
  'Sharma ji ka kitna baaki hai?',
  'Sarma ji ne hazaar diye',
  'Yadav ji ka kitna baaki?',
  'kaal Sharma ji ke site pe half day kailin, saat sau',
  'aaj Gupta ji ke yahan poora din, saat hazaar',
  'Is saal kitne din kaam hua?',
  'Sharma ji ko hisaab bhejo',
  '98765 43210',
  'Pichla hatao',
  'Shikayat karni hai',
  'How much does Yadav owe me?',
  'cricket score batao',
];

let config = { helpline: '', minDailyWage: 0, aiEnabled: false };
let store, dialog;
let saveTimer = null;

// ---------- state sync ----------
async function loadState() {
  const [cfg, st] = await Promise.all([fetch('/api/config').then((r) => r.json()), fetch('/api/state').then((r) => r.json())]);
  config = cfg;
  store = createStore(st, { onChange: queueSave });
  dialog = new Dialog(store, {
    minDailyWage: cfg.minDailyWage,
    helpline: cfg.helpline,
    aiParse: cfg.aiEnabled ? aiParse : null,
  });
}

function queueSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fetch('/api/state', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(store.state) })
      .catch(() => showBanner('Could not save to the server. Check that Payday is still running, then try again.'));
  }, 150);
  renderKhata();
}

async function aiParse(text) {
  const r = await fetch('/api/parse', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  return r.ok ? r.json() : null;
}

// ---------- conversation history ----------
const turns = [];
function addTurn(t) {
  turns.push(t);
  if (turns.length > 14) turns.shift();
  renderConvo();
}

function renderConvo() {
  const ol = $('#convo');
  ol.innerHTML = '';
  const lastPayday = turns.map((t) => t.who).lastIndexOf('payday');
  turns.forEach((t, i) => {
    const li = document.createElement('li');
    li.className = `turn ${t.who}${i === lastPayday ? ' latest' : ''}`;
    if (t.who === 'payday') {
      const hi = document.createElement('p'); hi.className = 't-hi'; hi.textContent = t.hi;
      const en = document.createElement('p'); en.className = 't-en'; en.textContent = t.en;
      li.append(hi, en);
    } else {
      li.textContent = t.text;
    }
    ol.append(li);
  });
  ol.scrollTop = ol.scrollHeight;
}

// ---------- speaking ----------
let voices = [];
const loadVoices = () => { voices = window.speechSynthesis?.getVoices?.() || []; };
if ('speechSynthesis' in window) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }

function speak(reply, after) {
  if (DEMO) return;
  if (!('speechSynthesis' in window)) { after?.(); return; }
  speechSynthesis.cancel();
  const lang = reply.lang === 'en' ? 'en-IN' : 'hi-IN';
  const u = new SpeechSynthesisUtterance(reply.say);
  u.lang = lang;
  u.rate = 0.95;
  u.voice = voices.find((v) => v.lang === lang) || voices.find((v) => v.lang.startsWith(lang.slice(0, 2))) || null;
  setMode('speaking');
  u.onend = () => { setMode('idle'); after?.(); };
  u.onerror = () => setMode('idle');
  speechSynthesis.speak(u);
}

// ---------- listening ----------
let rec = null, media = null, recorder = null, chunks = [], lastClip = null, heldClip = null;
let audioCtx = null, analyser = null, raf = null;
let listening = false;

async function startAudio() {
  try {
    media = await navigator.mediaDevices.getUserMedia({ audio: { noiseSuppression: true, echoCancellation: true } });
  } catch {
    media = null;
    return;
  }
  chunks = [];
  if (window.MediaRecorder) {
    recorder = new MediaRecorder(media);
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = () => { lastClip = chunks.length ? new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }) : null; };
    recorder.start();
  }
  audioCtx = audioCtx || new AudioContext();
  const src = audioCtx.createMediaStreamSource(media);
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 512;
  src.connect(analyser);
  drawWave();
}

function stopAudio() {
  if (recorder && recorder.state !== 'inactive') recorder.stop();
  media?.getTracks().forEach((t) => t.stop());
  media = null;
  cancelAnimationFrame(raf);
  analyser = null;
  drawWave(true);
}

function drawWave(flat = false) {
  const c = $('#wave'), g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  g.lineWidth = 3;
  g.lineCap = 'round';
  g.strokeStyle = listening ? '#e2553a' : '#3b4147';
  g.beginPath();
  if (flat || !analyser) {
    g.moveTo(8, c.height / 2); g.lineTo(c.width - 8, c.height / 2); g.stroke();
    return;
  }
  const data = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(data);
  for (let i = 0; i < data.length; i++) {
    const x = (i / (data.length - 1)) * c.width, y = (data[i] / 255) * c.height;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.stroke();
  raf = requestAnimationFrame(() => drawWave());
}

async function listen() {
  if (listening) { rec?.stop(); return; }
  if (!SR) {
    showBanner('This browser can\'t recognise speech. Open Payday in Chrome or Edge, or type in the box below the mic.');
    $('#typed').focus();
    return;
  }
  window.speechSynthesis?.cancel();
  listening = true;
  setMode('listening');
  showHeard('');
  await startAudio();
  let finalText = '', conf = 0, handled = false;
  rec = new SR();
  rec.lang = dialog.lang === 'en' ? 'en-IN' : 'hi-IN';
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  rec.continuous = false;
  rec.onresult = (e) => {
    let interim = '';
    for (const r of e.results) {
      if (r.isFinal) { finalText += r[0].transcript; conf = r[0].confidence; } else interim += r[0].transcript;
    }
    showHeard(finalText || interim);
  };
  rec.onerror = (e) => {
    if (e.error === 'no-speech') { handled = true; finish(() => respond(dialog.silence())); }
    else if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      handled = true; finish(); showBanner('The microphone is blocked. Allow it from the lock icon in the address bar, or type below the mic.');
    } else if (e.error === 'network') {
      handled = true; finish(); showBanner('Chrome needs internet to recognise speech. Connect and try again, or type below the mic.');
    } else if (e.error === 'audio-capture') {
      handled = true; finish(); showBanner('No microphone found. Plug one in, or type below the mic.');
    }
  };
  rec.onend = () => {
    if (handled) return;
    finish(() => {
      const lowConf = conf > 0 && conf < 0.35;
      if (!finalText.trim() || lowConf) respond(dialog.noHear());
      else run(finalText, true);
    });
  };
  rec.start();
}

function finish(next) {
  listening = false;
  setMode('idle');
  stopAudio();
  showHeard('');
  // wait a tick so MediaRecorder.onstop has produced the clip
  setTimeout(() => next?.(), 120);
}

function showHeard(text) {
  $('#heard').hidden = !text;
  $('#heard').textContent = text;
}

const STATUS = {
  idle: ['Payday लाइन तैयार है', 'दबाइए और बोलिए'],
  listening: ['सुन रहा हूँ…', 'बोलना खत्म हो तो रुक जाइए'],
  speaking: ['Payday बोल रहा है', 'बीच में बोलना हो तो दबाइए'],
};
function setMode(mode) {
  const m = $('#mic');
  m.classList.toggle('listening', mode === 'listening');
  m.classList.toggle('speaking', mode === 'speaking');
  $('#call').dataset.mode = mode;
  $('#status').textContent = STATUS[mode][0];
  $('#mic-hint').textContent = STATUS[mode][1];
}

// ---------- one turn ----------
async function run(text, fromMic = false) {
  addTurn({ who: 'you', text });
  const reply = await dialog.handle(text);
  if (reply.captureClip && fromMic && lastClip) heldClip = lastClip;
  if (reply.captureClip && !fromMic) heldClip = null;
  respond(reply);
}

function respond(reply) {
  addTurn({ who: 'payday', hi: reply.hi, en: reply.en });
  hideKeypad();
  if (reply.keypad || (reply.buttons && reply.buttons.length)) showKeypad(reply.buttons || [], reply.keypad);
  $('#action').hidden = true;
  if (reply.action) showAction(reply.action);
  if (reply.savedEntryId && heldClip) uploadClip(reply.savedEntryId, heldClip);
  if (reply.saved) heldClip = null;
  if (reply.showCard) markRow(reply.showCard, reply.savedEntryId);
  const autoListen = reply.expectAnswer && !reply.keypad && SR;
  speak(reply, autoListen ? () => listen() : null);
}

async function uploadClip(entryId, blob) {
  try {
    await fetch(`/api/clips/${entryId}`, { method: 'POST', body: blob });
    const e = store.state.entries.find((x) => x.id === entryId);
    if (e) { e.hasClip = true; renderKhata(); }
  } catch { /* the clip is optional */ }
}

// ---------- keypad ----------
let kpValue = '';
function showKeypad(names, digits) {
  $('#keypad').hidden = false;
  $('.kp-grid').hidden = !digits;
  $('#kp-value').hidden = !digits;
  kpValue = '';
  $('#kp-value').textContent = '';
  $('#kp-names').innerHTML = '';
  for (const n of names) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = n;
    b.onclick = () => run(n);
    $('#kp-names').append(b);
  }
}
function hideKeypad() { $('#keypad').hidden = true; }
$('.kp-grid').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.k === 'del') kpValue = kpValue.slice(0, -1);
  else if (b.dataset.k === 'ok') { if (kpValue) run(kpValue); return; }
  else kpValue += b.textContent;
  $('#kp-value').textContent = kpValue;
});

// ---------- actions ----------
function showAction(a) {
  const box = $('#action');
  box.hidden = false;
  box.innerHTML = '';
  const h = document.createElement('h3');
  if (a.type === 'whatsapp') {
    h.textContent = 'व्हाट्सऐप पर हिसाब भेजें';
    const pre = document.createElement('pre'); pre.textContent = a.text;
    const link = document.createElement('a'); link.href = a.url; link.target = '_blank'; link.rel = 'noopener';
    link.textContent = 'WhatsApp खोलें';
    box.append(h, pre, link);
    if (!DEMO) window.open(a.url, '_blank', 'noopener');
  } else if (a.type === 'helpline') {
    h.textContent = 'मदद लाइन';
    const p = document.createElement('p');
    if (a.number) {
      const link = document.createElement('a'); link.href = `tel:${a.number}`; link.textContent = `कॉल करें ${a.number}`;
      p.append(link);
    } else p.textContent = 'No helpline number is set. Add HELPLINE_NUMBER to the .env file.';
    const dl = document.createElement('button'); dl.type = 'button'; dl.textContent = 'पूरा हिसाब डाउनलोड करें';
    dl.onclick = downloadRecord;
    box.append(h, p, dl);
  }
}

function downloadRecord() {
  const st = store.state;
  const text = st.contractors.map((c) => summaryText(st, c, st.worker)).join('\n\n------------------------------\n\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = `payday-hisaab-${store.today()}.txt`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- the khata ----------
const openRows = new Set();
let freshEntry = null;
const shortDate = (iso) => {
  const [, m, d] = iso.split('-').map(Number);
  return `${d} ${['जन', 'फ़र', 'मार्च', 'अप्रै', 'मई', 'जून', 'जुला', 'अग', 'सित', 'अक्टू', 'नवं', 'दिसं'][m - 1]}`;
};

function tallySvg(done, target = 90) {
  const groups = Math.ceil(target / 5), gw = 34, h = 44;
  let s = `<svg class="tally-marks" viewBox="0 0 ${groups * gw} ${h}" role="img" aria-label="${done} of ${target} days">`;
  for (let g = 0; g < groups; g++) {
    for (let k = 0; k < 5; k++) {
      const n = g * 5 + k;
      const cls = n < done ? 't-on' : 't-off';
      const j = (((n * 37) % 7) - 3) * 0.45; // small, repeatable wobble so it looks hand drawn
      if (k < 4) {
        const x = g * gw + 5 + k * 6;
        s += `<line class="${cls}" x1="${(x + j * 0.4).toFixed(1)}" y1="${(7 + Math.abs(j)).toFixed(1)}" x2="${(x - j * 0.4).toFixed(1)}" y2="${h - 5}"/>`;
      } else {
        s += `<line class="${cls}" x1="${g * gw + 1}" y1="${h - 11 + j}" x2="${g * gw + 28}" y2="${12 - j}"/>`;
      }
    }
  }
  return `${s}</svg>`;
}

function renderKhata() {
  if (!store) return;
  const st = store.state;
  const today = store.today();
  const w = st.worker || {};
  $('#worker-name').textContent = w.name ? `${w.name} जी` : '';
  $('#worker-place').textContent = w.state || '';
  $('#khata-title').textContent = w.name ? `${w.name} का खाता` : 'मेरा खाता';
  const [y, m, d] = today.split('-').map(Number);
  $('#khata-date').textContent = new Date(y, m - 1, d).toLocaleDateString('hi-IN', { day: 'numeric', month: 'long', year: 'numeric' });

  const rows = st.contractors.map((c) => ({ c, s: summary(st, c.id) }))
    .sort((a, b) => b.s.balance - a.s.balance || b.s.days - a.s.days);
  $('#total-due').textContent = inr(rows.reduce((t, r) => t + Math.max(0, r.s.balance), 0));

  const ledger = $('#cards');
  ledger.innerHTML = '';
  if (!rows.length) {
    ledger.innerHTML = '<p class="hand">अभी कोई हिसाब नहीं है। बोलिए: "आज शर्मा जी के यहाँ पूरा दिन, 700 रुपये"</p>';
  }
  for (const { c, s } of rows) {
    const row = document.createElement('div');
    row.className = 'row';
    row.id = `row-${c.id}`;
    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'row-main';
    main.setAttribute('aria-expanded', String(openRows.has(c.id)));
    const name = document.createElement('span'); name.className = 'row-name';
    name.textContent = `${c.nameHi || c.name} जी`;
    if (c.nameHi && c.nameHi !== c.name) { const sm = document.createElement('small'); sm.textContent = c.name; name.append(sm); }
    const days = document.createElement('span'); days.textContent = String(s.days);
    const due = document.createElement('span'); due.className = `row-due${s.balance <= 0 ? ' settled' : ''}`;
    due.textContent = s.balance <= 0 ? 'चुकता' : inr(s.balance);
    main.append(name, days, due);
    row.append(main);

    const detail = document.createElement('div');
    detail.className = 'row-detail';
    detail.hidden = !openRows.has(c.id);
    const sum = document.createElement('p');
    sum.className = 'row-sum';
    sum.innerHTML = `<span>कमाई <b>${inr(s.earned)}</b></span><span>एडवांस <b>${inr(s.advance)}</b></span><span>मिला <b>${inr(s.paid)}</b></span>`;
    detail.append(sum);
    const items = [...s.entries.map((e) => ({ ...e, t: 'e' })), ...s.payments.map((p) => ({ ...p, t: 'p' }))]
      .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));
    for (const it of items.slice(0, 6)) {
      const line = document.createElement('div');
      line.className = `entry${it.t === 'p' ? ' paid' : ''}${it.id === freshEntry ? ' just-written' : ''}`;
      const dt = document.createElement('span'); dt.className = 'e-date'; dt.textContent = shortDate(it.date);
      const what = document.createElement('span'); what.className = 'e-what';
      what.textContent = it.t === 'p' ? `मिला ${inr(it.amount)}`
        : `${it.dayType === 'half' ? 'आधा दिन' : 'पूरा दिन'} ${inr(it.rate)}${it.advance ? `, एडवांस ${inr(it.advance)}` : ''}${it.site ? `, ${it.site}` : ''}`;
      line.append(dt, what);
      if (it.t === 'e' && it.hasClip) {
        const play = document.createElement('button');
        play.type = 'button';
        play.className = 'play';
        play.textContent = '▶ आवाज़';
        play.title = 'Play the voice note recorded with this entry';
        play.onclick = () => new Audio(window.__clipUrl(it.id)).play();
        line.append(play);
      }
      detail.append(line);
    }
    if (items.length > 6) {
      const more = document.createElement('div');
      more.className = 'entry';
      more.innerHTML = `<span class="e-date"></span><span class="e-what">…और ${items.length - 6} पुरानी एंट्री (डाउनलोड में)</span>`;
      detail.append(more);
    }
    row.append(detail);
    main.onclick = () => {
      detail.hidden = !detail.hidden;
      detail.hidden ? openRows.delete(c.id) : openRows.add(c.id);
      main.setAttribute('aria-expanded', String(!detail.hidden));
    };
    ledger.append(row);
  }

  const done = daysLastYear(st, today);
  const left = Math.max(0, 90 - done);
  $('#bocw').innerHTML = `<p class="tally-title">वेलफेयर बोर्ड के लिए काम के दिन</p><div class="tally-body">${tallySvg(done)}
    <p class="tally-note"><b>${done} / 90 दिन</b> पिछले 12 महीनों में। ${left
      ? `मज़दूर कल्याण बोर्ड (BOCW) की 90 दिन की शर्त के लिए ${left} दिन और।`
      : 'मज़दूर कल्याण बोर्ड (BOCW) की 90 दिन की शर्त पूरी हुई।'}<br>
    ${left ? `${left} more days to meet the 90-day condition. This is your own count, not official proof.`
      : 'The 90-day condition is met. This is your own count, not official proof.'}</p></div>`;
  snapToLines($('.tally-body'));
  freshEntry = null;
}

// Round a block's height up to whole notebook lines so whatever follows stays on the rules.
function snapToLines(el) {
  if (!el || !el.offsetParent) return;
  el.style.minHeight = '';
  const line = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--line-h')) || 38;
  el.style.minHeight = `${Math.ceil(el.offsetHeight / line) * line}px`;
}
window.addEventListener('resize', () => snapToLines($('.tally-body')));

function markRow(id, entryId) {
  openRows.add(id);
  freshEntry = entryId || null;
  renderKhata();
  const el = document.getElementById(`row-${id}`);
  if (el) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
}

// ---------- tabs, banner, demo ----------
function showTab(name) {
  document.body.dataset.tab = name;
  document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
  if (name === 'khata') snapToLines($('.tally-body'));
}

function showBanner(msg) {
  $('#banner').textContent = msg;
  $('#banner').hidden = false;
}

function setupChips() {
  for (const p of TRY) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = p;
    b.onclick = () => run(p);
    $('#try-chips').append(b);
  }
  for (const p of PHRASES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = p;
    b.onclick = () => run(p);
    $('#phrases').append(b);
  }
  document.querySelectorAll('[data-demo]').forEach((b) => {
    b.onclick = async () => {
      const k = b.dataset.demo;
      if (k === 'reminder') respond(dialog.reminder());
      if (k === 'noise') respond(dialog.noHear());
      if (k === 'silence') respond(dialog.silence());
      if (k === 'reset') {
        const st = await fetch('/api/reset', { method: 'POST' }).then((r) => r.json());
        Object.assign(store.state, st);
        turns.length = 0;
        renderKhata();
        respond(dialog.greet());
      }
    };
  });
  $('#ai-status').textContent = config.aiEnabled
    ? 'AI fallback: on. Sentences the built-in parser can\'t read are sent to Claude.'
    : 'AI fallback: key not set. The built-in Hindi/Hinglish parser handles every sentence.';
}

async function init() {
  await loadState();
  document.querySelectorAll('.tab').forEach((t) => { t.onclick = () => showTab(t.dataset.tab); });
  $('#mic').onclick = () => {
    if (window.speechSynthesis?.speaking) { speechSynthesis.cancel(); setMode('idle'); }
    listen();
  };
  $('#replay').onclick = () => dialog.lastReply && speak(dialog.lastReply);
  $('#typebox').onsubmit = (e) => {
    e.preventDefault();
    const v = $('#typed').value.trim();
    if (v) { $('#typed').value = ''; run(v); }
  };
  $('#download').onclick = downloadRecord;
  if (!SR && !DEMO) showBanner('Speech recognition needs Chrome or Edge. You can still type, or tap a sentence under the mic.');
  setupChips();
  renderKhata();
  drawWave(true);
  setMode('idle');
  addTurn({ who: 'payday', ...dialog.greet() });
  if (DEMO) window.__payday = { say: simulateSpeech, noise: () => respond(dialog.noHear()), reset: () => { dialog.reset(); hideKeypad(); $('#action').hidden = true; } };
}

// ---------- demo playback: shows a sentence arriving as speech ----------
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
function fakeWave(ms) {
  const c = $('#wave'), g = c.getContext('2d'), end = performance.now() + ms;
  const step = () => {
    const t = performance.now();
    if (t > end) { drawWave(true); return; }
    g.clearRect(0, 0, c.width, c.height);
    g.lineWidth = 3; g.lineCap = 'round'; g.strokeStyle = '#e2553a'; g.beginPath();
    for (let x = 0; x <= c.width; x += 6) {
      const amp = (c.height / 2 - 6) * (0.25 + 0.75 * Math.abs(Math.sin(t * 0.004 + x * 0.013)));
      const y = c.height / 2 + Math.sin(x * 0.06 + t * 0.02) * amp;
      x ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.stroke();
    requestAnimationFrame(step);
  };
  step();
}
async function simulateSpeech(text, ms = 2500) {
  listening = true;
  setMode('listening');
  fakeWave(ms);
  const words = text.split(' ');
  for (let i = 1; i <= words.length; i++) { showHeard(words.slice(0, i).join(' ')); await pause((ms * 0.85) / words.length); }
  await pause(ms * 0.15);
  listening = false;
  setMode('idle');
  showHeard('');
  await run(text);
}

init().catch((err) => {
  console.error(err);
  showBanner('Payday can\'t reach its server. Start it with "docker compose up" or "npm start", then reload.');
});
