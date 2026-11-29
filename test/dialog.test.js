import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, findNumbers, tokenize, translit, phoneticKey, findPhone } from '../public/js/parser.js';
import { createStore, seedState, summary } from '../public/js/ledger.js';
import { Dialog } from '../public/js/dialog.js';

const TODAY = '2026-11-20';
const setup = (opts = {}) => {
  const store = createStore(seedState(TODAY), { today: () => TODAY });
  return { store, d: new Dialog(store, { minDailyWage: 700, ...opts }) };
};
const bal = (store, id) => summary(store.state, id).balance;

test('numbers in Hindi words, Devanagari and digits', () => {
  const v = (s) => findNumbers(tokenize(s)).map((n) => n.value);
  assert.deepEqual(v('saat sau'), [700]);
  assert.deepEqual(v('dedh hazaar'), [1500]);
  assert.deepEqual(v('साढ़े सात सौ'), [750]);
  assert.deepEqual(v('700 तय हुआ 200 एडवांस'), [700, 200]);
  assert.deepEqual(v('teen hazaar'), [3000]);
  assert.deepEqual(v('₹7,000'), [7000]);
});

test('transliteration and phonetic keys match spellings', () => {
  assert.equal(translit('शर्मा'), 'sharma');
  assert.equal(translit('यादव'), 'yadav');
  assert.equal(phoneticKey('Sarma'), phoneticKey('शर्मा'));
  assert.equal(phoneticKey('Sharmaji'), phoneticKey('Sharma'));
});

test('phone number spoken as digits or words', () => {
  assert.equal(findPhone('98765 43210'), '9876543210');
  assert.equal(findPhone('nau aath saat chhe paanch chaar teen do ek zero'), '9876543210');
});

test('parses the Round 1 sentence in Devanagari', () => {
  const { store } = setup();
  const p = parse('आज शर्मा ठेकेदार के यहां सेक्टर 62 में पूरा दिन काम किया 700 तय हुआ 200 एडवांस लिया', store.state.contractors);
  assert.equal(p.intent, 'log_work');
  assert.equal(p.matches[0].id, 'c-sharma');
  assert.equal(p.rate, 700);
  assert.equal(p.advance, 200);
  assert.equal(p.site, 'Sector 62');
  assert.equal(p.dateOffset, 0);
});

test('check 1: log work, read back, haan -> balance 7000', async () => {
  const { store, d } = setup();
  const r1 = await d.handle('Aaj Sharma thekedaar ke yahan Sector 62 mein poora din kaam kiya, 700 tay hua, 200 advance liya');
  assert.equal(d.state, 'confirm');
  assert.match(r1.hi, /शर्मा जी, Sector 62, आज, पूरा दिन, 700 रुपये, 200 एडवांस। सही है\?/);
  const r2 = await d.handle('haan');
  assert.ok(r2.saved);
  assert.equal(bal(store, 'c-sharma'), 7000);
  assert.match(r2.hi, /7000 रुपये बाकी/);
});

test('check 2: Yadav balance', async () => {
  const { d } = setup();
  const r = await d.handle('Yadav ji ka kitna baaki?');
  assert.match(r.hi, /यादव जी: 4 दिन, 2600 रुपये। 2600 रुपये बाकी/);
});

test('check 3: misspelt name matches, payment recorded', async () => {
  const { store, d } = setup();
  const r = await d.handle('Sarma ji ne hazaar diye');
  assert.equal(d.state, 'confirm');
  assert.match(r.hi, /शर्मा जी ने आज 1000 रुपये दिए/);
  await d.handle('हाँ');
  assert.equal(bal(store, 'c-sharma'), 5500);
});

test('missing rate is asked, then a correction with "nahi"', async () => {
  const { store, d } = setup();
  const r1 = await d.handle('kal Gupta ji ke yahan kaam kiya');
  assert.equal(d.state, 'new_contractor');
  assert.match(r1.hi, /Gupta जी नए ठेकेदार हैं/);
  const r2 = await d.handle('haan');
  assert.equal(d.field, 'rate');
  assert.match(r2.hi, /कितना तय/);
  await d.handle('saat sau');
  assert.equal(d.state, 'confirm');
  const r4 = await d.handle('nahi, 750 tha');
  assert.match(r4.hi, /750 रुपये/);
  await d.handle('haan');
  const g = store.state.contractors.find((c) => c.name === 'Gupta');
  assert.equal(bal(store, g.id), 750);
});

test('suspicious rate is double-checked', async () => {
  const { d } = setup();
  const r = await d.handle('aaj Sharma ji ke yahan poora din, saat hazaar');
  assert.equal(d.state, 'check_rate');
  assert.match(r.hi, /7000 रुपये\? या 700\?/);
  const r2 = await d.handle('700');
  assert.equal(d.state, 'confirm');
  assert.match(r2.hi, /700 रुपये/);
});

test('below minimum wage warning', async () => {
  const { d } = setup();
  await d.handle('aaj Yadav ji ke yahan poora din kaam kiya 500 rupaye');
  const r = await d.handle('haan');
  assert.match(r.hi, /न्यूनतम मज़दूरी 700/);
});

test('noise: retry, then step mode, then keypad', async () => {
  const { d } = setup();
  assert.match(d.noHear().hi, /आवाज़ साफ़ नहीं आई/);
  assert.match(d.noHear().hi, /एक-एक करके पूछता हूँ। किस ठेकेदार/);
  const r3 = d.noHear();
  assert.deepEqual(r3.buttons, ['Sharma', 'Yadav', 'Verma']); // asking for a name: name buttons, no number pad
  assert.ok(!r3.keypad);
  await d.handle('Sharma');
  assert.equal(d.field, null); // rate came from history, so it goes straight to read-back
});

test('number pad appears when an amount is not understood', async () => {
  const { d } = setup();
  await d.handle('Sharma ji ne paise diye');
  assert.equal(d.field, 'amount');
  await d.handle('pata nahi');
  await d.handle('pata nahi');
  const r = await d.handle('pata nahi');
  assert.equal(r.keypad, true);
});

test('silence twice ends the call', () => {
  const { d } = setup();
  d.greet();
  assert.equal(d.silence().expectAnswer, true);
  assert.equal(d.silence().end, true);
});

test('Bhojpuri mix with half day', async () => {
  const { d } = setup();
  const r = await d.handle('kaal Sharma ji ke site pe half day kailin, saat sau');
  assert.match(r.hi, /शर्मा जी, कल, आधा दिन, 700 रुपये/);
});

test('English input gets English replies', async () => {
  const { d } = setup();
  const r = await d.handle('How much does Yadav owe me?');
  assert.equal(r.lang, 'en');
  assert.match(r.say, /Yadav ji: 4 days, ₹2,600/);
});

test('delete last entry after confirmation', async () => {
  const { store, d } = setup();
  await d.handle('aaj Sharma ji ke yahan poora din 700');
  await d.handle('haan');
  assert.equal(bal(store, 'c-sharma'), 7200);
  const r = await d.handle('pichla hatao');
  assert.match(r.hi, /आख़िरी एंट्री हटाऊँ\? शर्मा जी, 700 रुपये/);
  await d.handle('haan');
  assert.equal(bal(store, 'c-sharma'), 6500);
});

test('send summary asks for phone and builds WhatsApp link', async () => {
  const { d } = setup();
  const r1 = await d.handle('Sharma ji ko hisaab bhejo');
  assert.match(r1.hi, /नंबर बोलिए/);
  const r2 = await d.handle('98765 43210');
  assert.match(r2.hi, /98 76 54 32 10/);
  const r3 = await d.handle('haan');
  assert.equal(r3.action.type, 'whatsapp');
  assert.match(r3.action.url, /^https:\/\/wa\.me\/919876543210\?text=/);
});

test('days for welfare board', async () => {
  const { d } = setup();
  const r = await d.handle('is saal kitne din kaam hua');
  assert.match(r.hi, /75 दिन काम हुआ। वेलफेयर बोर्ड के लिए 90 दिन चाहिए, 15 दिन और/);
});

test('reminder: nahi ends politely, details start a log', async () => {
  const { d } = setup();
  d.reminder();
  assert.equal((await d.handle('nahi')).end, true);
  d.reminder();
  const r = await d.handle('haan, Yadav ji ke yahan poora din');
  assert.match(r.hi, /यादव जी, आज, पूरा दिन, 650 रुपये/);
});

test('ambiguous names ask which one', async () => {
  const { store, d } = setup();
  store.addContractor({ name: 'Ramesh Gupta' });
  store.addContractor({ name: 'Suresh Gupta' });
  const r = await d.handle('Gupta ji ka kitna baaki');
  assert.equal(d.state, 'pick_contractor');
  assert.ok(r.buttons.length === 2);
  const r2 = await d.handle('Ramesh');
  assert.match(r2.en, /Ramesh Gupta ji: 0 days/);
});

test('complaint without helpline says key not set', async () => {
  const { d } = setup();
  const r = await d.handle('shikayat karni hai');
  assert.equal(r.action.type, 'helpline');
  assert.match(r.en, /not set/);
});

test('a new question mid-flow drops the pending one', async () => {
  const { d } = setup();
  await d.handle('kal Gupta ji ke yahan kaam kiya');
  const r = await d.handle('Yadav ji ka kitna baaki?');
  assert.match(r.hi, /यादव जी: 4 दिन/);
  assert.equal(d.state, 'idle');
});

test('off-topic answer', async () => {
  const { d } = setup();
  const r = await d.handle('cricket score batao');
  assert.match(r.hi, /सिर्फ़ काम और पैसे/);
});
