// Live-demo stand-in for server.js: answers /api/* in the browser, so each visitor
// has a private ledger in localStorage. Voice clips last until the page is reloaded.
import { seedState } from './ledger.js';

const KEY = 'payday-state';
const clips = new Map();
let memory = null;
const copy = (x) => JSON.parse(JSON.stringify(x));
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function write(s) {
  memory = copy(s);
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private window: kept in memory only */ }
}
function read() {
  if (memory) return copy(memory);
  let s = null;
  try { s = JSON.parse(localStorage.getItem(KEY)); } catch { /* start fresh */ }
  if (!s || !Array.isArray(s.contractors) || !Array.isArray(s.entries) || !Array.isArray(s.payments)) s = copy(seedState());
  for (const e of s.entries) delete e.hasClip;
  write(s);
  return copy(s);
}

const realFetch = window.fetch.bind(window);
window.fetch = async (url, opts = {}) => {
  const p = String(url);
  if (!p.startsWith('/api/')) return realFetch(url, opts);
  const method = opts.method || 'GET';
  if (p === '/api/health') return reply({ ok: true });
  if (p === '/api/config') return reply({ helpline: '', minDailyWage: 700, aiEnabled: false });
  if (p === '/api/state' && method === 'GET') return reply(read());
  if (p === '/api/state' && method === 'PUT') { write(JSON.parse(opts.body)); return reply({ ok: true }); }
  if (p === '/api/reset') { clips.clear(); write(seedState()); return reply(read()); }
  if (p.startsWith('/api/clips/') && method === 'POST') { clips.set(p.split('/').pop(), URL.createObjectURL(opts.body)); return reply({ ok: true }); }
  return reply({ error: 'key not set' }, 503);
};
window.__clipUrl = (id) => clips.get(id) || '';
