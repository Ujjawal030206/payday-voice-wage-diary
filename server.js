// Payday server: serves the app, stores the ledger in a JSON file,
// keeps voice clips, and (only if a key is set) runs an AI fallback parser.
// No npm packages are needed to start it.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedState } from './public/js/ledger.js';

const here = path.dirname(fileURLToPath(import.meta.url));
loadDotEnv(path.join(here, '.env'));

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(here, process.env.DATA_DIR || 'data');
const DB = path.join(DATA_DIR, 'db.json');
const CLIPS = path.join(DATA_DIR, 'clips');
const PUBLIC = path.join(here, 'public');
const AI_KEY = process.env.ANTHROPIC_API_KEY || '';
const AI_MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';

const config = {
  helpline: process.env.HELPLINE_NUMBER || '',
  // Demo value. Set MIN_DAILY_WAGE from your state's latest minimum wage notification; 0 turns the check off.
  minDailyWage: Number(process.env.MIN_DAILY_WAGE ?? 700),
  aiEnabled: Boolean(AI_KEY),
};

fs.mkdirSync(CLIPS, { recursive: true });
if (!fs.existsSync(DB)) writeState(seedState());

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

function readState() {
  try { return JSON.parse(fs.readFileSync(DB, 'utf8')); } catch { return seedState(); }
}

function writeState(state) {
  const tmp = `${DB}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, DB);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.mjs': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif',
  '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.webm': 'video/webm', '.txt': 'text/plain; charset=utf-8', '.glsl': 'text/plain; charset=utf-8' };

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req, limit = 3_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const validState = (s) => s && Array.isArray(s.contractors) && Array.isArray(s.entries) && Array.isArray(s.payments);
const safeId = (id) => /^[A-Za-z0-9-]{1,80}$/.test(id);

// ---------- optional AI fallback ----------
let anthropic = null;
async function aiParse(text, contractors) {
  if (!AI_KEY) return { status: 503, body: { error: 'key not set', detail: 'Set ANTHROPIC_API_KEY to turn on the AI fallback parser.' } };
  if (!anthropic) {
    try {
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      anthropic = new Anthropic({ apiKey: AI_KEY, timeout: 20_000, maxRetries: 1 });
    } catch {
      return { status: 503, body: { error: 'AI SDK not installed', detail: 'Run npm install to enable the AI fallback.' } };
    }
  }
  const system = `You read one sentence spoken by an Indian daily-wage construction worker to a wage diary app.
It may be Hindi (Devanagari or Roman), English, Bhojpuri, or a mix. Reply with only one JSON object, no other text:
{"intent": "log_work"|"payment"|"balance"|"days_count"|"send_summary"|"complaint"|"delete_last"|"unknown",
 "contractor": string|null, "rate": number|null, "advance": number|null, "amount": number|null,
 "day_type": "full"|"half"|null, "date_offset": 0|-1|-2|null, "site": string|null}
rate = agreed pay for the day in rupees. advance = money taken in advance that day. amount = money the contractor paid.
Convert number words to digits ("saat sau" = 700, "dedh hazaar" = 1500). Use null for anything not said.
Known contractors: ${contractors.map((c) => c.name).join(', ') || 'none'}.`;
  try {
    const msg = await anthropic.beta.messages.create({
      model: AI_MODEL,
      max_tokens: 4000,
      output_config: { effort: 'low' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system,
      messages: [{ role: 'user', content: text }],
    });
    if (msg.stop_reason === 'refusal') return { status: 200, body: { intent: 'unknown' } };
    const out = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const json = out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1);
    return { status: 200, body: JSON.parse(json) };
  } catch (err) {
    console.error('AI parse failed:', err?.status || '', err?.message);
    return { status: 502, body: { error: 'ai unavailable' } };
  }
}

// ---------- routes ----------
async function api(req, res, url) {
  const p = url.pathname;
  if (p === '/api/health') return send(res, 200, { ok: true });
  if (p === '/api/config' && req.method === 'GET') return send(res, 200, config);
  if (p === '/api/state' && req.method === 'GET') return send(res, 200, readState());
  if (p === '/api/state' && req.method === 'PUT') {
    const s = JSON.parse((await readBody(req)).toString('utf8'));
    if (!validState(s)) return send(res, 400, { error: 'bad state' });
    writeState(s);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/reset' && req.method === 'POST') {
    for (const f of fs.readdirSync(CLIPS)) fs.rmSync(path.join(CLIPS, f));
    const s = seedState();
    writeState(s);
    return send(res, 200, s);
  }
  const clip = p.match(/^\/api\/clips\/([^/]+)$/);
  if (clip && safeId(clip[1])) {
    const file = path.join(CLIPS, `${clip[1]}.webm`);
    if (req.method === 'POST') {
      fs.writeFileSync(file, await readBody(req));
      const s = readState();
      const e = s.entries.find((x) => x.id === clip[1]);
      if (e) { e.hasClip = true; writeState(s); }
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET') {
      if (!fs.existsSync(file)) return send(res, 404, { error: 'no clip' });
      return send(res, 200, fs.readFileSync(file), 'audio/webm');
    }
  }
  if (p === '/api/parse' && req.method === 'POST') {
    const { text } = JSON.parse((await readBody(req, 20_000)).toString('utf8'));
    const r = await aiParse(String(text || '').slice(0, 500), readState().contractors);
    return send(res, r.status, r.body);
  }
  return send(res, 404, { error: 'not found' });
}

function staticFile(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  let file = path.resolve(PUBLIC, rel);
  // A folder with its own index.html (the /about website) is served as a page.
  if (file.startsWith(PUBLIC) && fs.existsSync(path.join(file, 'index.html')) && fs.statSync(file).isDirectory()) {
    if (!pathname.endsWith('/')) {
      res.writeHead(301, { Location: `${pathname}/` });
      return res.end();
    }
    file = path.join(file, 'index.html');
  }
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    return send(res, 200, fs.readFileSync(path.join(PUBLIC, 'index.html')), MIME['.html']);
  }
  return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    return staticFile(res, url.pathname);
  } catch (err) {
    console.error(err);
    return send(res, 500, { error: 'server error' });
  }
});

server.listen(PORT, () => {
  console.log(`Payday running on http://localhost:${PORT}`);
  console.log(`AI fallback parser: ${AI_KEY ? `on (${AI_MODEL})` : 'off (key not set)'}`);
});
