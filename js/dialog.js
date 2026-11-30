// Payday conversation engine.
// One call to handle(text) = one spoken turn. It returns what Payday says back
// ({ hi, en }) plus hints for the screen (keypad, card to open, action to run).
// The engine never saves anything until the worker says "haan".

import { parse, findPhone, looseName, matchContractors, displayName, tokenize } from './parser.js';
import { summary, daysLastYear, lastRate, addDays, inr, summaryText } from './ledger.js';

const MONTHS_HI = ['जनवरी', 'फरवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'];
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const BOCW_DAYS = 90;

export class Dialog {
  constructor(store, { aiParse = null, minDailyWage = 0, helpline = '' } = {}) {
    this.store = store;
    this.aiParse = aiParse;
    this.minDailyWage = minDailyWage;
    this.helpline = helpline;
    this.lang = 'hi';
    this.fails = 0;
    this.silences = 0;
    this.lastReply = null;
    this.reset();
  }

  reset() {
    this.state = 'idle';
    this.pending = null;
    this.field = null;
  }

  // ---------- reply helpers ----------
  reply(hi, en, extra = {}) {
    const r = { hi, en, say: this.lang === 'en' ? en : hi, lang: this.lang, state: this.state, ...extra };
    this.lastReply = r;
    return r;
  }

  hiName(c) { return `${c.nameHi || c.name} जी`; }
  enName(c) { return `${c.name} ji`; }

  dateWords(iso) {
    const today = this.store.today();
    if (iso === today) return ['आज', 'today'];
    if (iso === addDays(today, -1)) return ['कल', 'yesterday'];
    if (iso === addDays(today, -2)) return ['परसों', 'day before yesterday'];
    const [, m, d] = iso.split('-').map(Number);
    return [`${d} ${MONTHS_HI[m - 1]}`, `${d} ${MONTHS_EN[m - 1]}`];
  }

  // ---------- entry points ----------
  greet() {
    const w = this.store.state.worker;
    if (!w?.name) {
      this.reset();
      this.state = 'ask_name';
      return this.reply('नमस्ते, मैं पेडे हूँ। आपका नाम क्या है?', "Hello, I'm Payday. What is your name?");
    }
    this.reset();
    return this.reply(`${w.name} जी, बोलिए। काम लिखना है या बाकी पूछना है?`,
      `${w.name} ji, go ahead. Log today's work or ask what you're owed?`);
  }

  reminder() {
    this.reset();
    this.state = 'reminder';
    const w = this.store.state.worker?.name || '';
    return this.reply(`${w} जी, आज काम मिला?`, `${w} ji, did you get work today?`, { expectAnswer: true });
  }

  repeat() {
    return this.lastReply || this.greet();
  }

  noHear() {
    this.fails++;
    if (this.fails === 1) {
      return this.reply('आवाज़ साफ़ नहीं आई। फ़ोन मुँह के पास रखकर दोबारा बोलिए।',
        "I couldn't hear clearly. Hold the phone close and say it again.", { expectAnswer: true });
    }
    if (this.fails === 2) {
      // Step mode: one short question at a time.
      if (!this.pending) {
        this.pending = this.newWork({});
        this.state = 'collect';
        this.field = 'contractor';
      }
      const q = this.question(this.field || 'contractor');
      return this.reply(`एक-एक करके पूछता हूँ। ${q.hi}`, `Let me ask one thing at a time. ${q.en}`, { expectAnswer: true });
    }
    const q = this.question(this.field || 'contractor');
    return this.reply(`बटन दबाकर बताइए। ${q.hi}`, `Use the buttons instead. ${q.en}`, this.buttonsFor(this.field || 'contractor'));
  }

  // Number pad for amounts and phone numbers; name or day buttons otherwise.
  buttonsFor(field) {
    if (field === 'contractor') return { buttons: this.store.state.contractors.map((c) => c.name) };
    if (field === 'date') return { buttons: ['आज', 'कल', 'परसों'] };
    return { keypad: true, buttons: [] };
  }

  silence() {
    this.silences++;
    if (this.silences >= 2) {
      this.silences = 0;
      this.reset();
      return this.reply('कोई बात नहीं, बाद में बोलिए।', 'No problem, talk to me later.', { end: true });
    }
    const last = this.lastReply || this.greet();
    return { ...last, expectAnswer: true };
  }

  async handle(text) {
    const tokens = tokenize(text);
    if (!tokens.length) return this.noHear();
    if (this.state === 'idle') this.fails = 0; // keep counting misses while answering a question
    this.silences = 0;
    const p = parse(text, this.store.state.contractors);
    if (p.english) this.lang = 'en';
    else if (/[ऀ-ॿ]/.test(text) || ['hai', 'ka', 'ki', 'kiya', 'baaki'].some((w) => tokens.includes(w))) this.lang = 'hi';

    if (p.intent === 'repeat') return this.repeat();
    if (p.intent === 'cancel') {
      this.reset();
      return this.reply('ठीक है, छोड़ दिया। फिर से बोलिए।', 'Okay, cancelled. Start again whenever you like.');
    }

    // A clear new request in the middle of a question drops the old one.
    const switchTo = ['balance', 'days_count', 'send_summary', 'complaint', 'delete_last'];
    if (!['idle', 'ask_name', 'pick_contractor'].includes(this.state) && switchTo.includes(p.intent) && !p.yes && !p.no) {
      this.reset();
    }

    switch (this.state) {
      case 'ask_name': return this.onName(text);
      case 'reminder': return this.onReminder(p);
      case 'collect': return this.onCollect(p, text);
      case 'new_contractor': return this.onNewContractor(p);
      case 'pick_contractor': return this.onPick(p);
      case 'check_rate': return this.onCheckRate(p);
      case 'confirm': return this.onConfirm(p);
      case 'fix_which': return this.onFixWhich(p, text);
      case 'confirm_phone': return this.onConfirmPhone(p);
      case 'confirm_delete': return this.onConfirmDelete(p);
      default: return this.onIntent(p, text);
    }
  }

  // ---------- intents from idle ----------
  async onIntent(p, text) {
    if (p.intent === 'unknown' && this.aiParse) {
      const ai = await this.aiParse(text).catch(() => null);
      if (ai && ai.intent && ai.intent !== 'unknown') Object.assign(p, this.fromAi(ai));
    }
    switch (p.intent) {
      case 'log_work': return this.startWork(p);
      case 'payment': return this.startPayment(p);
      case 'balance': return this.balance(p);
      case 'days_count': return this.daysCount();
      case 'send_summary': return this.startSend(p);
      case 'complaint': return this.complaint();
      case 'delete_last': return this.startDelete();
      case 'yes': return this.reply('बोलिए, किस ठेकेदार के यहाँ काम किया?', 'Go ahead, which contractor did you work for?',
        { expectAnswer: true });
      case 'no': return this.reply('ठीक है।', 'Okay.');
      default:
        return this.reply('मैं सिर्फ़ काम और पैसे का हिसाब रखता हूँ। जैसे बोलिए: आज शर्मा जी के यहाँ पूरा दिन, 700 रुपये।',
          'I only keep track of work and pay. Try: "Full day at Sharma ji\'s site today, 700 rupees."');
    }
  }

  fromAi(ai) {
    const out = { intent: ai.intent };
    for (const k of ['rate', 'advance', 'amount', 'site', 'phone']) if (ai[k] != null) out[k] = ai[k];
    if (ai.day_type) out.dayType = ai.day_type;
    if (ai.date_offset != null) out.dateOffset = ai.date_offset;
    if (ai.contractor) {
      const m = matchContractors(ai.contractor, this.store.state.contractors);
      out.contractorText = ai.contractor;
      out.matches = m;
      if (!m.length) out.newName = displayName(ai.contractor);
    }
    return out;
  }

  onName(text) {
    const name = looseName(text);
    if (!name) return this.reply('माफ़ कीजिए, अपना नाम फिर से बोलिए।', 'Sorry, please say your name again.', { expectAnswer: true });
    const { name: roman } = displayName(name);
    this.store.setWorker(roman);
    this.reset();
    return this.reply(`${roman} जी, स्वागत है। काम का हिसाब रखने के लिए बस बोलिए।`,
      `Welcome, ${roman} ji. Just speak to keep track of your work.`);
  }

  onReminder(p) {
    if (p.intent === 'log_work') { this.state = 'idle'; return this.startWork(p); }
    if (p.no || p.intent === 'no') {
      this.reset();
      return this.reply('कोई बात नहीं। कल फिर पूछूँगा।', "No problem. I'll ask again tomorrow.", { end: true });
    }
    if (p.yes) {
      this.state = 'idle';
      return this.startWork({});
    }
    this.state = 'idle';
    return this.onIntent(p, p.text);
  }

  // ---------- contractor resolution (shared) ----------
  resolveContractor(p) {
    const pend = this.pending;
    if (p.matches?.length === 1) { pend.contractor = p.matches[0]; return null; }
    if (p.matches?.length > 1) {
      pend.choices = p.matches;
      this.state = 'pick_contractor';
      const names = p.matches.map((c) => c.nameHi || c.name);
      return this.reply(`${names.join(' या ')}?`, `${p.matches.map((c) => c.name).join(' or ')}?`, {
        expectAnswer: true, buttons: p.matches.map((c) => c.name),
      });
    }
    if (p.newName) { pend.contractor = { ...p.newName, isNew: true }; return null; }
    return null;
  }

  onPick(p) {
    const choices = this.pending.choices || [];
    const pick = choices.find((c) => p.tokens.some((t) => matchContractors(t, [c]).length))
      || choices.find((c) => p.matches?.includes(c));
    if (!pick) {
      return this.reply(`${choices.map((c) => c.nameHi || c.name).join(' या ')}? नाम बोलिए।`,
        `${choices.map((c) => c.name).join(' or ')}? Say the name.`, { expectAnswer: true, buttons: choices.map((c) => c.name) });
    }
    this.pending.contractor = pick;
    delete this.pending.choices;
    return this.next();
  }

  onNewContractor(p) {
    if (p.yes) {
      this.pending.contractorConfirmed = true;
      return this.next();
    }
    if (p.no) {
      this.pending.contractor = null;
      this.field = 'contractor';
      this.state = 'collect';
      return this.reply('ठीक है। ठेकेदार का नाम फिर से बोलिए।', "Okay. Say the contractor's name again.", { expectAnswer: true });
    }
    const c = this.pending.contractor;
    return this.reply(`${this.hiName(c)} नए हैं। नाम सेव करूँ? हाँ या नहीं बोलिए।`,
      `${this.enName(c)} is new. Save the name? Say yes or no.`, { expectAnswer: true });
  }

  // ---------- log work ----------
  newWork(p) {
    const today = this.store.today();
    return {
      kind: 'work',
      contractor: null,
      date: addDays(today, p.dateOffset ?? 0),
      site: p.site || null,
      dayType: p.dayType || 'full',
      rate: p.rate ?? null,
      advance: p.advance ?? 0,
    };
  }

  startWork(p) {
    this.pending = this.newWork(p);
    const ask = this.resolveContractor(p);
    if (ask) return { ...ask, captureClip: true };
    return { ...this.next(), captureClip: true };
  }

  question(field) {
    const c = this.pending?.contractor;
    const Q = {
      contractor: ['किस ठेकेदार के यहाँ काम किया?', 'Which contractor did you work for?'],
      rate: ['दिन का कितना तय हुआ?', 'How much per day was agreed?'],
      advance: ['कितना एडवांस लिया?', 'How much advance did you take?'],
      amount: [c ? `${this.hiName(c)} ने कितने रुपये दिए?` : 'कितने रुपये मिले?', c ? `How much did ${this.enName(c)} pay?` : 'How much were you paid?'],
      date: ['किस दिन का काम? आज, कल या परसों?', 'Which day? Today, yesterday or the day before?'],
      site: ['कौन सी साइट?', 'Which site?'],
      phone: [c ? `${this.hiName(c)} का नंबर बोलिए।` : 'नंबर बोलिए।', c ? `Say ${this.enName(c)}'s phone number.` : 'Say the phone number.'],
    };
    const [hi, en] = Q[field] || Q.contractor;
    return { hi, en };
  }

  ask(field) {
    this.state = 'collect';
    this.field = field;
    const q = this.question(field);
    return this.reply(q.hi, q.en, { expectAnswer: true, keypadHint: ['rate', 'advance', 'amount', 'phone'].includes(field) });
  }

  // Decide what to ask next, or read back for confirmation.
  next() {
    const pend = this.pending;
    if (!pend.contractor) return this.ask('contractor');
    if (pend.kind === 'balance') {
      const c = pend.contractor;
      this.reset();
      return this.balance({ matches: [c] });
    }
    if (pend.kind === 'send') return this.finishSend();
    if (pend.contractor.isNew && !pend.contractorConfirmed) {
      this.state = 'new_contractor';
      const c = pend.contractor;
      return this.reply(`${this.hiName(c)} नए ठेकेदार हैं। नाम सेव करूँ?`, `${this.enName(c)} is a new contractor. Save the name?`,
        { expectAnswer: true });
    }
    if (pend.kind === 'work') {
      if (pend.rate == null && !pend.contractor.isNew) {
        const r = lastRate(this.store.state, pend.contractor.id);
        if (r) { pend.rate = r; pend.rateFromHistory = true; }
      }
      if (pend.rate == null) return this.ask('rate');
      if (pend.date > this.store.today()) {
        pend.date = this.store.today();
        this.state = 'collect';
        this.field = 'date';
        return this.reply('आगे की तारीख़ नहीं लिख सकते। किस दिन का काम? आज, कल या परसों?',
          "I can't log a future date. Which day: today, yesterday or the day before?", { expectAnswer: true });
      }
      if ((pend.rate < 200 || pend.rate > 2000) && !pend.rateChecked) {
        this.state = 'check_rate';
        const alt = pend.rate > 2000 && pend.rate % 10 === 0 ? pend.rate / 10 : null;
        return this.reply(`एक दिन के ${pend.rate} रुपये?${alt ? ` या ${alt}?` : ' सही है?'}`,
          `${inr(pend.rate)} for one day?${alt ? ` Or ${inr(alt)}?` : ' Is that right?'}`, { expectAnswer: true });
      }
    }
    if (pend.kind === 'payment' && pend.amount == null) return this.ask('amount');
    if (pend.kind === 'send') return this.finishSend();
    return this.readBack();
  }

  readBack() {
    const pend = this.pending;
    const c = pend.contractor;
    this.state = 'confirm';
    if (pend.kind === 'payment') {
      const [dh, de] = this.dateWords(pend.date);
      return this.reply(`${this.hiName(c)} ने ${dh} ${pend.amount} रुपये दिए। सही है?`,
        `${this.enName(c)} paid you ${inr(pend.amount)} ${de}. Is that right?`, { expectAnswer: true });
    }
    const [dh, de] = this.dateWords(pend.date);
    const partsHi = [this.hiName(c), pend.site, dh, pend.dayType === 'half' ? 'आधा दिन' : 'पूरा दिन', `${pend.rate} रुपये`];
    const partsEn = [this.enName(c), pend.site, de, pend.dayType === 'half' ? 'half day' : 'full day', `${inr(pend.rate)} a day`];
    if (pend.advance) { partsHi.push(`${pend.advance} एडवांस`); partsEn.push(`${inr(pend.advance)} advance`); }
    return this.reply(`${partsHi.filter(Boolean).join(', ')}। सही है?`, `${partsEn.filter(Boolean).join(', ')}. Is that right?`,
      { expectAnswer: true, pending: { ...pend } });
  }

  onCollect(p, text) {
    const pend = this.pending;
    const f = this.field;
    // Accept any extra fields the worker volunteers while answering.
    if (pend.kind === 'work') {
      if (p.rate != null && f !== 'advance' && pend.rate == null) pend.rate = p.rate;
      if (p.advance != null) pend.advance = p.advance;
      if (p.dayType) pend.dayType = p.dayType;
      if (p.site) pend.site = p.site;
      if (p.dateOffset != null) pend.date = addDays(this.store.today(), p.dateOffset);
    }
    if (f === 'contractor') {
      if (p.matches?.length || p.newName) {
        const ask = this.resolveContractor(p);
        if (ask) return ask;
      } else {
        const n = looseName(text);
        if (n) {
          const m = matchContractors(n, this.store.state.contractors);
          if (m.length === 1) pend.contractor = m[0];
          else if (m.length > 1) return this.resolveContractor({ matches: m });
          else pend.contractor = { ...displayName(n), isNew: true };
        }
      }
      if (!pend.contractor) return this.retry(f);
    } else if (f === 'rate') {
      const v = p.numbers.length ? p.numbers[0].value : null;
      if (v == null) return this.retry(f);
      pend.rate = v;
      pend.rateChecked = false;
    } else if (f === 'advance') {
      const v = p.numbers.length ? p.numbers[0].value : (p.no ? 0 : null);
      if (v == null) return this.retry(f);
      pend.advance = v;
    } else if (f === 'amount') {
      const v = p.numbers.length ? p.numbers[0].value : null;
      if (v == null) return this.retry(f);
      pend.amount = v;
    } else if (f === 'date') {
      if (p.dateOffset == null) return this.retry(f);
      pend.date = addDays(this.store.today(), p.dateOffset);
    } else if (f === 'site') {
      pend.site = p.site || looseName(text) || null;
    } else if (f === 'phone') {
      const phone = findPhone(text);
      if (!phone) {
        return this.reply('10 अंकों का नंबर नहीं मिला। धीरे-धीरे दोबारा बोलिए।', "That wasn't a 10-digit number. Say it again slowly.",
          { expectAnswer: true, keypad: this.fails >= 1, keypadHint: true });
      }
      pend.phone = phone;
      this.state = 'confirm_phone';
      const pairs = phone.match(/.{1,2}/g).join(' ');
      return this.reply(`${pairs}। सही है?`, `${pairs}. Is that right?`, { expectAnswer: true });
    }
    this.field = null;
    this.fails = 0;
    return { ...this.next(), captureClip: true };
  }

  retry(field) {
    this.fails++;
    const q = this.question(field);
    if (this.fails >= 3) {
      return this.reply(`बटन दबाकर बताइए। ${q.hi}`, `Use the buttons. ${q.en}`, { expectAnswer: true, ...this.buttonsFor(field) });
    }
    return this.reply(`समझ नहीं आया। ${q.hi}`, `I didn't catch that. ${q.en}`, { expectAnswer: true });
  }

  onCheckRate(p) {
    const pend = this.pending;
    if (p.numbers.length) {
      pend.rate = p.numbers[0].value;
      pend.rateChecked = pend.rate >= 200 && pend.rate <= 2000;
      return this.next();
    }
    if (p.yes) { pend.rateChecked = true; return this.next(); }
    if (p.no) { pend.rate = null; return this.ask('rate'); }
    return this.reply(`एक दिन के ${pend.rate} रुपये? हाँ या नहीं बोलिए।`, `${inr(pend.rate)} for one day? Say yes or no.`, { expectAnswer: true });
  }

  onConfirm(p) {
    const pend = this.pending;
    if (p.yes && !p.no) return this.commit();
    if (p.no || p.intent === 'no') {
      // "nahi, 750 tha" -> fix directly
      if (p.numbers.length) {
        if (pend.kind === 'payment') pend.amount = p.numbers[0].value;
        else if (p.field === 'advance' || p.advance != null) pend.advance = p.advance ?? p.numbers[0].value;
        else { pend.rate = p.numbers[0].value; pend.rateChecked = false; }
        return this.next();
      }
      if (p.matches?.length || p.newName) {
        pend.contractor = null;
        const ask = this.resolveContractor(p);
        return ask || this.next();
      }
      this.state = 'fix_which';
      if (pend.kind === 'payment') {
        return this.reply('क्या ग़लत है? ठेकेदार या रुपये?', 'What is wrong: the contractor or the amount?', { expectAnswer: true });
      }
      return this.reply('क्या ग़लत है? ठेकेदार, रुपये या एडवांस?', 'What is wrong: the contractor, the rate or the advance?',
        { expectAnswer: true });
    }
    return this.reply('सही है तो "हाँ" बोलिए, ग़लत है तो "नहीं"।', 'Say "yes" if it is right, "no" if it is wrong.', { expectAnswer: true });
  }

  onFixWhich(p, text) {
    const pend = this.pending;
    let field = p.field;
    if (!field && p.numbers.length) field = pend.kind === 'payment' ? 'amount' : 'rate';
    if (!field && (p.matches?.length || p.newName)) field = 'contractor';
    if (pend.kind === 'payment' && field === 'rate') field = 'amount';
    if (!field) {
      return this.reply('ठेकेदार, रुपये, एडवांस या तारीख़? एक बोलिए।', 'Contractor, rate, advance or date? Say one.', { expectAnswer: true });
    }
    if (field === 'contractor') pend.contractor = null;
    if (field === 'rate') { pend.rate = null; pend.rateChecked = false; }
    if (field === 'amount') pend.amount = null;
    // If they already said the new value, use it straight away.
    if (p.numbers.length && field !== 'contractor' && field !== 'date') {
      this.state = 'collect';
      this.field = field;
      return this.onCollect(p, text);
    }
    if (field === 'contractor' && (p.matches?.length || p.newName)) {
      const ask = this.resolveContractor(p);
      return ask || this.next();
    }
    return this.ask(field);
  }

  commit() {
    const pend = this.pending;
    let c = pend.contractor;
    if (c.isNew) c = this.store.addContractor({ name: c.name, nameHi: c.nameHi });
    const st = this.store.state;
    if (pend.kind === 'payment') {
      this.store.addPayment({ contractorId: c.id, amount: pend.amount, date: pend.date });
      const s = summary(st, c.id);
      this.reset();
      return this.reply(`लिख लिया। अब ${this.hiName(c)} का ${s.balance} रुपये बाकी है।`,
        `Saved. ${this.enName(c)} now owes you ${inr(s.balance)}.`, { saved: true, showCard: c.id });
    }
    const entry = this.store.addEntry({ contractorId: c.id, date: pend.date, site: pend.site, dayType: pend.dayType,
      rate: pend.rate, advance: pend.advance || 0 });
    const s = summary(st, c.id);
    let hi = `लिख लिया। ${this.hiName(c)} का अब तक ${s.balance} रुपये बाकी है।`;
    let en = `Saved. ${this.enName(c)} owes you ${inr(s.balance)} so far.`;
    if (this.minDailyWage && pend.dayType === 'full' && pend.rate < this.minDailyWage) {
      hi += ` ध्यान दें: ऐप में सेट न्यूनतम मज़दूरी ${this.minDailyWage} रुपये रोज़ है।`;
      en += ` Note: the minimum wage set in the app is ${inr(this.minDailyWage)} a day.`;
    }
    this.reset();
    return this.reply(hi, en, { saved: true, savedEntryId: entry.id, showCard: c.id, belowMinimum: pend.rate < this.minDailyWage });
  }

  // ---------- payment ----------
  startPayment(p) {
    this.pending = { kind: 'payment', contractor: null, amount: p.amount ?? null, date: addDays(this.store.today(), Math.min(p.dateOffset ?? 0, 0)) };
    const ask = this.resolveContractor(p);
    return ask || this.next();
  }

  // ---------- balance / days ----------
  balance(p) {
    const st = this.store.state;
    if (p.matches?.length === 1) {
      const c = p.matches[0];
      const s = summary(st, c.id);
      const cutHi = [s.advance && `${s.advance} एडवांस`, s.paid && `${s.paid} भुगतान`].filter(Boolean).join(' और ');
      const cutEn = [s.advance && `${inr(s.advance)} advance`, s.paid && `${inr(s.paid)} paid`].filter(Boolean).join(' and ');
      return this.reply(
        `${this.hiName(c)}: ${s.days} दिन, ${s.earned} रुपये।${cutHi ? ` ${cutHi} कटा।` : ''} ${s.balance} रुपये बाकी।`,
        `${this.enName(c)}: ${s.days} days, ${inr(s.earned)}.${cutEn ? ` Minus ${cutEn}.` : ''} ${inr(s.balance)} due.`,
        { showCard: c.id });
    }
    if (p.matches?.length > 1) {
      this.pending = { kind: 'balance' };
      return this.resolveContractor(p);
    }
    const owing = st.contractors.map((c) => ({ c, b: summary(st, c.id).balance })).filter((x) => x.b > 0);
    if (!owing.length) return this.reply('किसी का कुछ बाकी नहीं है।', 'Nobody owes you anything right now.', { showLedger: true });
    const total = owing.reduce((s, x) => s + x.b, 0);
    return this.reply(
      `${owing.map((x) => `${this.hiName(x.c)} ${x.b}`).join(', ')}। कुल ${total} रुपये बाकी।`,
      `${owing.map((x) => `${this.enName(x.c)} ${inr(x.b)}`).join(', ')}. ${inr(total)} due in total.`,
      { showLedger: true });
  }

  daysCount() {
    const d = daysLastYear(this.store.state, this.store.today());
    const left = Math.max(0, BOCW_DAYS - d);
    const hi = left
      ? `पिछले 12 महीनों में ${d} दिन काम हुआ। वेलफेयर बोर्ड के लिए 90 दिन चाहिए, ${left} दिन और।`
      : `पिछले 12 महीनों में ${d} दिन काम हुआ। वेलफेयर बोर्ड की 90 दिन की शर्त पूरी हुई।`;
    const en = left
      ? `You worked ${d} days in the last 12 months. The welfare board needs 90, so ${left} more.`
      : `You worked ${d} days in the last 12 months. That meets the welfare board's 90-day condition.`;
    return this.reply(hi, en, { showLedger: true });
  }

  // ---------- send summary ----------
  startSend(p) {
    this.pending = { kind: 'send', contractor: null };
    const ask = this.resolveContractor(p);
    if (p.phone) this.pending.phone = p.phone;
    return ask || this.next();
  }

  finishSend() {
    const c = this.pending.contractor;
    if (c.isNew) {
      this.reset();
      return this.reply(`${this.hiName(c)} का कोई हिसाब नहीं है।`, `There is no record for ${this.enName(c)}.`);
    }
    const phone = this.pending.phone || c.phone;
    if (!phone) return this.ask('phone');
    const text = summaryText(this.store.state, c, this.store.state.worker);
    const url = `https://wa.me/91${phone}?text=${encodeURIComponent(text)}`;
    this.reset();
    return this.reply(`${this.hiName(c)} को हिसाब भेजने के लिए व्हाट्सऐप खुल रहा है।`,
      `Opening WhatsApp to send the record to ${this.enName(c)}.`, { action: { type: 'whatsapp', url, text }, showCard: c.id });
  }

  onConfirmPhone(p) {
    const pend = this.pending;
    if (p.yes) {
      this.store.updateContractor(pend.contractor.id, { phone: pend.phone });
      return this.finishSend();
    }
    const phone = findPhone(p.text);
    if (phone) { pend.phone = phone; return this.onCollect({ ...p }, p.text); }
    this.state = 'collect';
    this.field = 'phone';
    return this.reply('नंबर फिर से बोलिए।', 'Say the number again.', { expectAnswer: true, keypad: true, keypadHint: true });
  }

  // ---------- complaint ----------
  complaint() {
    this.reset();
    if (!this.helpline) {
      return this.reply('हेल्पलाइन नंबर सेट नहीं है। आपका पूरा हिसाब डाउनलोड के लिए तैयार है।',
        'The helpline number is not set (HELPLINE_NUMBER). Your full record is ready to download.',
        { action: { type: 'helpline', number: null } });
    }
    return this.reply('यह मदद लाइन का नंबर है। आपका हिसाब डाउनलोड के लिए तैयार है।',
      "Here is the helpline number. Your record is ready to download.", { action: { type: 'helpline', number: this.helpline } });
  }

  // ---------- delete last ----------
  startDelete() {
    const e = this.store.lastEntry();
    if (!e) return this.reply('हटाने के लिए कोई एंट्री नहीं है।', 'There is no entry to remove.');
    const c = this.store.contractor(e.contractorId);
    this.pending = { kind: 'delete', entryId: e.id };
    this.state = 'confirm_delete';
    return this.reply(`आख़िरी एंट्री हटाऊँ? ${this.hiName(c)}, ${e.rate} रुपये?`,
      `Remove the last entry? ${this.enName(c)}, ${inr(e.rate)}?`, { expectAnswer: true });
  }

  onConfirmDelete(p) {
    if (p.yes) {
      this.store.deleteEntry(this.pending.entryId);
      this.reset();
      return this.reply('हटा दिया।', 'Removed.', { showLedger: true });
    }
    this.reset();
    return this.reply('ठीक है, नहीं हटाया।', 'Okay, kept it.');
  }
}
