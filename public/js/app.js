// Payday browser app: microphone, speech, screens. The conversation logic lives in dialog.js.
import { Dialog } from './dialog.js';
import { createStore, summary, daysLastYear, inr, summaryText } from './ledger.js';

const $ = (s) => document.querySelector(s);
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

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
      .catch(() => showBanner('Could not save to the server. Your last change may be lost.'));
  }, 150);
  renderLedger();
}

async function aiParse(text) {
  const r = await fetch('/api/parse', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  return r.ok ? r.json() : null;
}

// ---------- speaking ----------
let voices = [];
const loadVoices = () => { voices = speechSynthesis?.getVoices?.() || []; };
if ('speechSynthesis' in window) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }

function speak(reply, after) {
  if (!('speechSynthesis' in window)) { after?.(); return; }
  speechSynthesis.cancel();
  const lang = reply.lang === 'en' ? 'en-IN' : 'hi-IN';
  const u = new SpeechSynthesisUtterance(reply.say);
  u.lang = lang;
  u.rate = 0.95;
  u.voice = voices.find((v) => v.lang === lang) || voices.find((v) => v.lang.startsWith(lang.slice(0, 2))) || null;
  setMic('speaking');
  u.onend = () => { setMic('idle'); after?.(); };
  u.onerror = () => { setMic('idle'); };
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
  g.strokeStyle = listening ? '#b3402a' : '#d9cfbb';
  g.beginPath();
  if (flat || !analyser) {
    g.moveTo(0, c.height / 2); g.lineTo(c.width, c.height / 2); g.stroke();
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
    showBanner('This browser has no speech recognition. Use Chrome or Edge, or type below.');
    $('#typed').focus();
    return;
  }
  speechSynthesis?.cancel();
  listening = true;
  setMic('listening');
  $('#heard').textContent = '';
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
    $('#heard').textContent = finalText || interim;
  };
  rec.onerror = (e) => {
    if (e.error === 'no-speech') { handled = true; finish(() => respond(dialog.silence())); }
    else if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      handled = true; finish(); showBanner('Microphone permission is blocked. Allow it in the address bar, or type below.');
    } else if (e.error === 'network') {
      handled = true; finish(); showBanner('Speech service is unreachable (needs internet in Chrome). You can type below.');
    } else if (e.error === 'audio-capture') {
      handled = true; finish(); showBanner('No microphone found. You can type below.');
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
  setMic('idle');
  stopAudio();
  // wait a tick so MediaRecorder.onstop has produced the clip
  setTimeout(() => next?.(), 120);
}

function setMic(mode) {
  const m = $('#mic');
  m.classList.toggle('listening', mode === 'listening');
  m.classList.toggle('speaking', mode === 'speaking');
  $('#mic-hint').textContent = mode === 'listening' ? 'सुन रहा हूँ… · Listening…'
    : mode === 'speaking' ? 'बोल रहा हूँ… दबाकर रोकें · Tap to interrupt' : 'दबाइए और बोलिए · Tap and speak';
}

// ---------- one turn ----------
async function run(text, fromMic = false) {
  $('#heard').textContent = text;
  const reply = await dialog.handle(text);
  if (reply.captureClip && fromMic && lastClip) heldClip = lastClip;
  if (reply.captureClip && !fromMic) heldClip = null;
  respond(reply);
}

function respond(reply) {
  $('#say-hi').textContent = reply.hi;
  $('#say-en').textContent = reply.en;
  hideKeypad();
  if (reply.keypad || (reply.buttons && reply.buttons.length)) showKeypad(reply.buttons || [], reply.keypad);
  $('#action').hidden = true;
  if (reply.action) showAction(reply.action);
  if (reply.savedEntryId && heldClip) uploadClip(reply.savedEntryId, heldClip);
  if (reply.saved) heldClip = null;
  if (reply.showCard) flashCard(reply.showCard);
  const autoListen = reply.expectAnswer && !reply.keypad && SR;
  speak(reply, autoListen ? () => listen() : null);
}

async function uploadClip(entryId, blob) {
  try {
    await fetch(`/api/clips/${entryId}`, { method: 'POST', body: blob });
    const e = store.state.entries.find((x) => x.id === entryId);
    if (e) { e.hasClip = true; renderLedger(); }
  } catch { /* clip is optional */ }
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
  if (a.type === 'whatsapp') {
    box.innerHTML = `<h3>व्हाट्सऐप पर हिसाब · Send on WhatsApp</h3><pre></pre><a target="_blank" rel="noopener">WhatsApp खोलें</a>`;
    box.querySelector('pre').textContent = a.text;
    box.querySelector('a').href = a.url;
    window.open(a.url, '_blank', 'noopener');
  } else if (a.type === 'helpline') {
    box.innerHTML = `<h3>मदद · Help</h3><p></p><button type="button">⬇ रिकॉर्ड डाउनलोड करें</button>`;
    const p = box.querySelector('p');
    if (a.number) {
      p.textContent = 'Labour helpline: ';
      const link = document.createElement('a');
      link.href = `tel:${a.number}`;
      link.textContent = `📞 ${a.number}`;
      p.append(link);
    } else p.textContent = 'Helpline number not set. Add HELPLINE_NUMBER to .env.';
    box.querySelector('button').onclick = downloadRecord;
  }
}

function downloadRecord() {
  const st = store.state;
  const text = st.contractors.map((c) => summaryText(st, c, st.worker)).join('\n\n------------------------------\n\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = `payday-record-${store.today()}.txt`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- ledger screen ----------
const openCards = new Set();
function renderLedger() {
  if (!store) return;
  const st = store.state;
  const d = daysLastYear(st, store.today());
  $('#bocw').innerHTML = `<small>पिछले 12 महीने · Last 12 months</small><br><b>${d} / 90</b> दिन काम
    <div class="bar"><span style="width:${Math.min(100, (d / 90) * 100)}%"></span></div>
    <small>${d >= 90 ? 'Eligible to register with the construction welfare board (BOCW).'
      : `${90 - d} more days to qualify for the construction welfare board (BOCW).`}</small>`;
  const cards = $('#cards');
  cards.innerHTML = '';
  const sorted = [...st.contractors].sort((a, b) => summary(st, b.id).balance - summary(st, a.id).balance);
  for (const c of sorted) {
    const s = summary(st, c.id);
    const card = document.createElement('article');
    card.className = 'card';
    card.id = `card-${c.id}`;
    card.innerHTML = `<button class="card-head"><h3></h3><span class="due ${s.balance <= 0 ? 'zero' : ''}">${inr(s.balance)}</span></button>
      <div class="stats"><span>दिन<b>${s.days}</b></span><span>कमाई<b>${inr(s.earned)}</b></span>
      <span>एडवांस<b>${inr(s.advance)}</b></span><span>मिला<b>${inr(s.paid)}</b></span></div>`;
    card.querySelector('h3').textContent = `${c.nameHi || c.name} जी · ${c.name}`;
    const list = document.createElement('div');
    list.className = 'entries';
    list.hidden = !openCards.has(c.id);
    const rows = [...s.entries.map((e) => ({ ...e, t: 'e' })), ...s.payments.map((p) => ({ ...p, t: 'p' }))]
      .sort((a, b) => b.date.localeCompare(a.date));
    for (const r of rows) {
      const row = document.createElement('div');
      row.className = 'entry';
      const label = document.createElement('span');
      if (r.t === 'p') { label.className = 'paid'; label.textContent = `${r.date} · मिला ${inr(r.amount)}`; }
      else {
        label.textContent = `${r.date} · ${r.dayType === 'half' ? 'आधा दिन' : 'पूरा दिन'} ${inr(r.rate)}`
          + `${r.advance ? ` · एडवांस ${inr(r.advance)}` : ''}${r.site ? ` · ${r.site}` : ''}`;
      }
      row.append(label);
      if (r.t === 'e' && r.hasClip) {
        const play = document.createElement('button');
        play.className = 'play';
        play.textContent = '▶ आवाज़';
        play.title = 'Play the original voice note';
        play.onclick = () => new Audio(`/api/clips/${r.id}`).play();
        row.append(play);
      }
      list.append(row);
    }
    card.append(list);
    card.querySelector('.card-head').onclick = () => {
      list.hidden = !list.hidden;
      list.hidden ? openCards.delete(c.id) : openCards.add(c.id);
    };
    cards.append(card);
  }
}

function flashCard(id) {
  openCards.add(id);
  renderLedger();
  const el = document.getElementById(`card-${id}`);
  if (el) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
}

// ---------- tabs, banner, demo ----------
function showTab(name) {
  document.querySelectorAll('.tab').forEach((t) => {
    const on = t.dataset.tab === name;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  });
  $('#call').hidden = name !== 'call';
  $('#ledger').hidden = name !== 'ledger';
  if (name === 'ledger') renderLedger();
}

function showBanner(msg) {
  $('#banner').textContent = msg;
  $('#banner').hidden = false;
}

function setupDemo() {
  for (const p of PHRASES) {
    const b = document.createElement('button');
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
        store.state.worker = st.worker; store.state.contractors = st.contractors;
        store.state.entries = st.entries; store.state.payments = st.payments;
        renderLedger();
        respond(dialog.greet());
      }
    };
  });
  $('#ai-status').textContent = config.aiEnabled
    ? 'AI fallback parser: on. Sentences the built-in parser cannot read are sent to Claude.'
    : 'AI fallback parser: key not set. The built-in Hindi/Hinglish parser handles everything.';
}

async function init() {
  await loadState();
  document.querySelectorAll('.tab').forEach((t) => { t.onclick = () => showTab(t.dataset.tab); });
  $('#mic').onclick = () => {
    if (speechSynthesis?.speaking) { speechSynthesis.cancel(); setMic('idle'); }
    listen();
  };
  $('#replay').onclick = () => dialog.lastReply && speak(dialog.lastReply);
  $('#typebox').onsubmit = (e) => {
    e.preventDefault();
    const v = $('#typed').value.trim();
    if (v) { $('#typed').value = ''; run(v); }
  };
  $('#download').onclick = downloadRecord;
  if (!SR) showBanner('Speech recognition needs Chrome or Edge. You can still type or use the demo panel.');
  setupDemo();
  renderLedger();
  drawWave(true);
  const r = dialog.greet();
  $('#say-hi').textContent = r.hi;
  $('#say-en').textContent = r.en;
}

init().catch((err) => {
  console.error(err);
  showBanner('Could not reach the Payday server.');
});
