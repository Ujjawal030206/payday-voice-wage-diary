// Ledger maths and state changes. Shared by the browser and the Node server.

export const inr = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;

export function isoDate(d) {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return isoDate(new Date(y, m - 1, d + n));
}

const uid = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function summary(state, contractorId) {
  const entries = state.entries.filter((e) => e.contractorId === contractorId).sort((a, b) => a.date.localeCompare(b.date));
  const payments = state.payments.filter((p) => p.contractorId === contractorId);
  const days = entries.reduce((s, e) => s + (e.dayType === 'half' ? 0.5 : 1), 0);
  const earned = entries.reduce((s, e) => s + (e.dayType === 'half' ? e.rate / 2 : e.rate), 0);
  const advance = entries.reduce((s, e) => s + (e.advance || 0), 0);
  const paid = payments.reduce((s, p) => s + p.amount, 0);
  return { days, earned, advance, paid, balance: earned - advance - paid, entries, payments };
}

// Days with any building work in the last 365 days (BOCW welfare board needs 90).
export function daysLastYear(state, today) {
  const from = addDays(today, -365);
  return new Set(state.entries.filter((e) => e.date > from && e.date <= today).map((e) => e.date)).size;
}

export function lastRate(state, contractorId) {
  const es = state.entries.filter((e) => e.contractorId === contractorId);
  return es.length ? es[es.length - 1].rate : null;
}

export function summaryText(state, contractor, worker) {
  const s = summary(state, contractor.id);
  const lines = [`Payday hisaab: ${worker?.name || 'Worker'} / ${contractor.name} ji`, ''];
  for (const e of s.entries) {
    lines.push(`${e.date}  ${e.dayType === 'half' ? 'Half day' : 'Full day'}  ${inr(e.dayType === 'half' ? e.rate / 2 : e.rate)}`
      + `${e.advance ? `  (advance ${inr(e.advance)})` : ''}${e.site ? `  ${e.site}` : ''}`);
  }
  for (const p of s.payments) lines.push(`${p.date}  Paid ${inr(p.amount)}`);
  lines.push('', `Days: ${s.days}  Earned: ${inr(s.earned)}  Advance: ${inr(s.advance)}  Paid: ${inr(s.paid)}`);
  lines.push(`Balance due: ${inr(s.balance)}`);
  return lines.join('\n');
}

// A store wraps state with the changes the dialog is allowed to make.
export function createStore(state, { onChange = () => {}, today = () => isoDate(new Date()) } = {}) {
  const store = {
    state,
    today,
    addContractor({ name, nameHi, phone = null }) {
      const c = { id: uid(), name, nameHi: nameHi || name, phone, aliases: [] };
      state.contractors.push(c);
      onChange(state);
      return c;
    },
    updateContractor(id, patch) {
      const c = state.contractors.find((x) => x.id === id);
      Object.assign(c, patch);
      onChange(state);
      return c;
    },
    addEntry(e) {
      const entry = { id: uid(), createdAt: new Date().toISOString(), advance: 0, site: null, hasClip: false, ...e };
      state.entries.push(entry);
      onChange(state);
      return entry;
    },
    addPayment(p) {
      const pay = { id: uid(), createdAt: new Date().toISOString(), ...p };
      state.payments.push(pay);
      onChange(state);
      return pay;
    },
    lastEntry() {
      return [...state.entries].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '')).pop() || null;
    },
    deleteEntry(id) {
      state.entries = state.entries.filter((e) => e.id !== id);
      onChange(state);
    },
    setWorker(name) {
      state.worker = { ...(state.worker || {}), name };
      onChange(state);
    },
    contractor: (id) => state.contractors.find((c) => c.id === id),
  };
  return store;
}

// Demo data: worker Ramu, Sharma ji owes 6,500, Yadav ji owes 2,600,
// and an older, fully paid job with Verma ji so the 90-day counter has history.
export function seedState(today = isoDate(new Date())) {
  const workdays = (count, startBack) => {
    const out = [];
    let back = startBack;
    while (out.length < count) {
      const d = addDays(today, -back);
      const [y, m, dd] = d.split('-').map(Number);
      if (new Date(y, m - 1, dd).getDay() !== 0) out.push(d);
      back++;
    }
    return out.reverse();
  };
  const stamp = (i) => new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
  let n = 0;
  const entries = [];
  const sharmaDays = workdays(11, 1);
  sharmaDays.forEach((date, i) => entries.push({ id: `seed-s${i}`, contractorId: 'c-sharma', date, site: 'Sector 62',
    dayType: 'full', rate: 700, advance: i === 2 ? 500 : i === 7 ? 700 : 0, hasClip: false, createdAt: stamp(n++) }));
  workdays(4, 30).forEach((date, i) => entries.push({ id: `seed-y${i}`, contractorId: 'c-yadav', date, site: 'Noida Phase 2',
    dayType: 'full', rate: 650, advance: 0, hasClip: false, createdAt: stamp(n++) }));
  workdays(60, 60).forEach((date, i) => entries.push({ id: `seed-v${i}`, contractorId: 'c-verma', date, site: 'Gurugram',
    dayType: 'full', rate: 600, advance: 0, hasClip: false, createdAt: stamp(n++) }));
  return {
    worker: { name: 'Ramu', state: 'Delhi' },
    contractors: [
      { id: 'c-sharma', name: 'Sharma', nameHi: 'शर्मा', phone: null, aliases: ['Sharmaji'] },
      { id: 'c-yadav', name: 'Yadav', nameHi: 'यादव', phone: null, aliases: [] },
      { id: 'c-verma', name: 'Verma', nameHi: 'वर्मा', phone: null, aliases: [] },
    ],
    entries,
    payments: [{ id: 'seed-p1', contractorId: 'c-verma', amount: 36000, date: addDays(today, -58), createdAt: stamp(n++) }],
  };
}
