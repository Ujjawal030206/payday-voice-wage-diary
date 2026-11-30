// Records the Payday demo video: drives the app in headless Chrome to the script in cues.json,
// captures the screen, then mixes the frames with the voice clips (made by tts.py) into a WebM.
// Usage: node tools/video/record.mjs   (the Payday server must be running on port 3000)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../..');
const OUT = path.join(here, 'out');
const FRAMES = path.join(OUT, 'frames');
const APP = process.env.APP_URL || 'http://localhost:3000';
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FINAL = path.join(ROOT, 'demo', 'Payday-demo.webm');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now() / 1000;

const cues = JSON.parse(fs.readFileSync(path.join(here, 'cues.json'), 'utf8'));
const lengths = JSON.parse(fs.readFileSync(path.join(OUT, 'audio', 'lengths.json'), 'utf8').replace(/^\uFEFF/, ''));

// ---------- a small CDP client ----------
class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0; this.wait = new Map(); this.handlers = [];
    this.ready = new Promise((r) => this.ws.addEventListener('open', r));
    this.ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.wait.has(m.id)) { const { res, rej } = this.wait.get(m.id); this.wait.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
      else if (m.method) for (const h of this.handlers) h(m);
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((res, rej) => this.wait.set(id, { res, rej }));
  }
  on(fn) { this.handlers.push(fn); }
}

async function openPage(cdp, url) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => cdp.send(m, p, sessionId);
  await s('Page.enable'); await s('Runtime.enable');
  await s('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  const loaded = new Promise((r) => cdp.on((m) => m.sessionId === sessionId && m.method === 'Page.loadEventFired' && r()));
  await s('Page.navigate', { url });
  await loaded;
  const ev = async (expression) => {
    const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  return { s, ev, sessionId };
}

async function main() {
  const health = await fetch(`${APP}/api/health`).then((r) => r.ok).catch(() => false);
  if (!health) throw new Error(`Payday is not running at ${APP}. Start it with "npm start" first.`);
  fs.rmSync(FRAMES, { recursive: true, force: true });
  fs.mkdirSync(FRAMES, { recursive: true });
  const studioPath = path.join(ROOT, 'public', '_studio.html');
  fs.copyFileSync(path.join(here, 'studio.html'), studioPath);

  // static server for the compose step
  let onDone;
  const done = new Promise((r) => { onDone = r; });
  const server = http.createServer((req, res) => {
    const body = [];
    req.on('data', (c) => body.push(c));
    req.on('end', () => {
      if (req.method === 'POST') {
        if (req.url === '/save') fs.writeFileSync(path.join(OUT, 'demo.webm'), Buffer.concat(body));
        if (req.url === '/log') console.log('  compose:', Buffer.concat(body).toString());
        if (req.url === '/done') onDone(Buffer.concat(body).toString());
        res.end('ok');
        return;
      }
      const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
      const file = rel === 'compose.html' ? path.join(here, 'compose.html') : path.join(OUT, rel);
      if (!file.startsWith(here) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
      const type = file.endsWith('.html') ? 'text/html' : file.endsWith('.json') ? 'application/json' : file.endsWith('.wav') ? 'audio/wav' : 'image/jpeg';
      res.writeHead(200, { 'Content-Type': type });
      res.end(fs.readFileSync(file));
    });
  });
  await new Promise((r) => server.listen(9444, '127.0.0.1', r));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'payday-video-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=9333', `--user-data-dir=${profile}`, '--window-size=1280,720',
    '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check'], { stdio: 'ignore' });
  let ws;
  for (let i = 0; i < 50 && !ws; i++) {
    ws = await fetch('http://127.0.0.1:9333/json/version').then((r) => r.json()).then((j) => j.webSocketDebuggerUrl).catch(() => null);
    if (!ws) await sleep(200);
  }
  const cdp = new CDP(ws);
  await cdp.ready;

  try {
    // ---------- 1. record ----------
    console.log('recording the demo…');
    const p = await openPage(cdp, `${APP}/_studio.html`);
    const frames = [];
    let n = 0;
    cdp.on((m) => {
      if (m.sessionId !== p.sessionId || m.method !== 'Page.screencastFrame') return;
      const file = `f${String(n++).padStart(5, '0')}.jpg`;
      fs.writeFileSync(path.join(FRAMES, file), Buffer.from(m.params.data, 'base64'));
      frames.push({ t: m.params.metadata.timestamp, file });
      p.s('Page.screencastFrameAck', { sessionId: m.params.sessionId }).catch(() => {});
    });
    await p.ev(`fetch('/api/reset', { method: 'POST' })`);
    await p.ev(`studio.go('/about/')`);
    await p.s('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: 1280, maxHeight: 720, everyNthFrame: 1 });
    await sleep(300);
    const start = now();
    await p.ev(`studio.card('<img src="/icon.svg" alt=""><h1>Payday</h1><p>A voice wage diary for daily-wage construction workers</p><small>Wispr Flow × Scaler hackathon demo</small>')`);
    await sleep(3200);
    await p.ev('studio.hideCard()');
    await sleep(600);

    const placed = [];
    for (const c of cues) {
      if (c.do === 'about') { /* already on the website */ }
      if (c.do?.startsWith('scroll:')) p.ev(`studio.scrollTo(${JSON.stringify(c.do.slice(7))})`);
      if (c.do === 'app') { await p.ev(`fetch('/api/reset', { method: 'POST' })`); await p.ev(`studio.go('/?demo=1')`); }
      if (c.do === 'reset') await p.ev('studio.win().__payday.reset()');
      if (c.do === 'close') await p.ev(`studio.go('/about/')`);
      if ('note' in c) await p.ev(`studio.note(${JSON.stringify(c.note)})`);
      await p.ev(`studio.caption(${JSON.stringify(c.voice)}, ${JSON.stringify(c.caption)})`);
      const len = lengths[c.id];
      placed.push({ id: c.id, t: now() });
      if (c.app) p.ev(`studio.win().__payday.say(${JSON.stringify(c.app)}, ${Math.round(len * 1000)})`);
      if (c.do === 'noise') p.ev(`(() => { const w = studio.win(); w.__payday.noise(); setTimeout(() => w.__payday.noise(), 1900); setTimeout(() => w.__payday.noise(), 3800); })()`);
      await sleep(len * 1000 + (c.do === 'noise' ? 1800 : c.voice === 'worker' ? 550 : 600));
      if (c.id === 'p02') await p.ev('studio.note("")').catch(() => {});
      if (c.do === 'noise') await p.ev('studio.win().__payday.reset()');
    }
    await p.ev('studio.clear()');
    await p.ev(`studio.card('<img src="/icon.svg" alt=""><h1>Payday</h1><p>github.com/Ujjawal030206/payday-voice-wage-diary</p><small>docker compose up, then open localhost:3000 in Chrome</small>')`);
    await sleep(3800);
    const end = now();
    await p.s('Page.stopScreencast');
    await sleep(400);
    fs.writeFileSync(path.join(OUT, 'timeline.json'), JSON.stringify({ start, end, frames: frames.filter((f) => f.t >= start - 0.5), cues: placed }, null, 1));
    console.log(`recorded ${(end - start).toFixed(1)} s, ${frames.length} frames`);

    // ---------- 2. compose ----------
    console.log('mixing frames and voice into WebM (runs in real time)…');
    await openPage(cdp, 'http://127.0.0.1:9444/compose.html');
    const type = await Promise.race([done, sleep(10 * 60 * 1000).then(() => { throw new Error('compose timed out'); })]);
    fs.mkdirSync(path.dirname(FINAL), { recursive: true });
    fs.copyFileSync(path.join(OUT, 'demo.webm'), FINAL);
    console.log(`saved ${FINAL} (${(fs.statSync(FINAL).size / 1e6).toFixed(1)} MB, ${type})`);
  } finally {
    cdp.ws.close();
    chrome.kill();
    server.close();
    fs.rmSync(studioPath, { force: true });
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
