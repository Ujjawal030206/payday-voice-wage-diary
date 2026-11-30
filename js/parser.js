// Payday speech parser.
// Turns one spoken sentence (Hindi in Devanagari or Roman, English, or a mix
// with Bhojpuri words) into an intent plus the fields we need for the ledger.
// It is rule based so the app works with no API key and no network.

const DEV = /[ऀ-ॿ]/;

export function normalize(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/़/g, '') // nukta: ज़ -> ज, ड़ -> ड
    .replace(/[̀-ͯ]/g, '') // Latin accents
    .toLowerCase()
    .replace(/ँ/g, 'ं') // chandrabindu -> anusvara
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966))
    .replace(/(\d),(?=\d)/g, '$1')
    .replace(/(\d)(?=[a-zऀ-ॿ])/g, '$1 ')
    .replace(/([a-zऀ-ॿ])(?=\d)/g, '$1 ')
    .replace(/[^\p{L}\p{M}\d\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const tokenize = (text) => normalize(text).split(' ').filter(Boolean);

const S = (...words) => new Set(words.map(normalize));

export const K = {
  yes: S('haan', 'han', 'ha', 'haa', 'haanji', 'hanji', 'sahi', 'theek', 'thik', 'yes', 'yeah', 'yep', 'ok', 'okay',
    'bilkul', 'correct', 'right', 'हां', 'हा', 'हाँ', 'सही', 'ठीक', 'बिलकुल', 'बिल्कुल', 'ओके', 'यस'),
  no: S('nahi', 'nahin', 'nai', 'nahii', 'na', 'naa', 'no', 'nope', 'galat', 'wrong', 'नहीं', 'नही', 'ना', 'गलत', 'नो'),
  cancel: S('ruko', 'rukiye', 'cancel', 'chhodo', 'chodo', 'stop', 'रुको', 'रुकिए', 'छोड़ो', 'कैंसल'),
  repeat: S('repeat', 'dohrao', 'दोहराओ'),
  del: S('hatao', 'hata', 'hatado', 'mitao', 'delete', 'remove', 'हटाओ', 'हटा', 'हटादो', 'मिटाओ', 'डिलीट'),
  complaint: S('shikayat', 'shikaayat', 'complaint', 'helpline', 'madad', 'शिकायत', 'मदद', 'कंप्लेंट'),
  send: S('bhejo', 'bhej', 'bhejdo', 'bhejiye', 'send', 'share', 'भेजो', 'भेज', 'भेजिए', 'भेजदो'),
  balance: S('baaki', 'baki', 'bakaya', 'bacha', 'bache', 'balance', 'owe', 'owes', 'due', 'बाकी', 'बाक़ी', 'बचा', 'बचे', 'बकाया', 'बैलेंस'),
  howMuch: S('kitna', 'kitne', 'kitni', 'how', 'कितना', 'कितने', 'कितनी'),
  days: S('board', 'welfare', 'saal', 'year', 'total', 'kul', 'बोर्ड', 'वेलफेयर', 'साल', 'कुल'),
  pay: S('diye', 'diya', 'dediye', 'dediya', 'de', 'mile', 'mila', 'paid', 'payment', 'bhugtan', 'दिए', 'दिया', 'दिये',
    'मिले', 'मिला', 'पेमेंट', 'भुगतान'),
  work: S('kaam', 'kam', 'kiya', 'kia', 'kailin', 'kaile', 'kail', 'karlin', 'din', 'dihadi', 'diyadi', 'majdoori',
    'mazdoori', 'worked', 'work', 'shift', 'काम', 'किया', 'कइलीं', 'कइले', 'दिन', 'दिहाड़ी', 'मजदूरी', 'मज़दूरी'),
  advance: S('advance', 'advans', 'adwans', 'edvance', 'udhar', 'udhaar', 'peshgi', 'एडवांस', 'एडवान्स', 'अडवांस',
    'एडवेंस', 'उधार', 'पेशगी'),
  rateHint: S('tay', 'tai', 'rate', 'roz', 'dihadi', 'mazdoori', 'majdoori', 'rupaye', 'rupay', 'rupiya', 'rupees', 'rs',
    'तय', 'रेट', 'रोज', 'रुपये', 'रुपए', 'रूपये', 'रुपया', 'दिहाड़ी', 'मजदूरी'),
  half: S('aadha', 'adha', 'aadhe', 'adhe', 'aadhi', 'half', 'आधा', 'आधे', 'आधी'),
  full: S('poora', 'pura', 'pure', 'poore', 'full', 'sara', 'पूरा', 'पूरे', 'पूरी', 'सारा'),
  today: S('aaj', 'aj', 'today', 'आज'),
  yesterday: S('kal', 'kaal', 'yesterday', 'कल', 'काल'),
  dayBefore: S('parson', 'parso', 'परसों', 'परसो'),
  tomorrow: S('tomorrow'),
  siteWord: S('sector', 'sec', 'phase', 'block', 'plot', 'सेक्टर', 'फेज', 'ब्लॉक', 'प्लॉट'),
  phone: S('number', 'phone', 'mobile', 'नंबर', 'फोन', 'मोबाइल'),
  fieldContractor: S('thekedar', 'thekedaar', 'naam', 'name', 'contractor', 'ठेकेदार', 'नाम'),
  fieldDate: S('date', 'tarikh', 'tareekh', 'तारीख'),
  fieldSite: S('site', 'jagah', 'साइट', 'जगह'),
};

const POST_MARK = S('thekedar', 'thekedaar', 'theekedar', 'thikedar', 'contractor', 'ठेकेदार', 'ठीकेदार', 'ji', 'jee',
  'जी', 'sahab', 'saab', 'sahib', 'साहब', 'seth', 'सेठ', 'babu', 'बाबू', 'paid', 'owes');
const KE = S('ke', 'के', 'ki', 'की');
const KE_NEXT = S('yahan', 'yaha', 'yahaan', 'yahin', 'site', 'pass', 'paas', 'saath', 'sath', 'idhar', 'यहां', 'यहा',
  'यहीं', 'पास', 'साथ', 'साइट');
const NE = S('ne', 'ने');
const KA = S('ka', 'ki', 'ko', 'का', 'की', 'को');
const PRE_MARK = S('for', 'at', 'with');

const EXTRA_STOP = S('main', 'mai', 'maine', 'mera', 'meri', 'mere', 'hum', 'humne', 'ham', 'mujhe', 'humko', 'ka', 'ke',
  'ki', 'ko', 'ne', 'se', 'me', 'mein', 'par', 'pe', 'pr', 'hai', 'he', 'tha', 'thi', 'the', 'hua', 'hui', 'hue',
  'kar', 'karna', 'karni', 'karo', 'liya', 'liye', 'lia', 'li', 'bolo', 'batao', 'sunao', 'hisaab', 'hisab', 'aur',
  'or', 'and', 'a', 'an', 'is', 'it', 'i', 'my', 'did', 'do', 'does', 'much', 'many', 'wala', 'wale', 'bhi', 'to',
  'toh', 'sirf', 'abhi', 'ab', 'aaj', 'kal', 'site', 'aap', 'aapka', 'ji', 'yahan', 'pass', 'paas', 'saath', 'hamar',
  'hamra', 'okay', 'please', 'mujhko', 'karni', 'chahiye', 'kya', 'kab', 'kaise', 'kaun', 'sab', 'sabka', 'last',
  'pichla', 'pichhla', 'aakhri', 'akhri', 'entry', 'rupees', 'contractor', 'pay', 'got', 'gave', 'today', 'worked',
  'मैं', 'मैंने', 'मेरा', 'मेरी', 'मेरे', 'हम', 'हमने', 'मुझे', 'का', 'के', 'की', 'को', 'ने', 'से', 'में', 'पर', 'पे', 'है',
  'था', 'थी', 'थे', 'हुआ', 'हुई', 'हुए', 'कर', 'करना', 'करनी', 'करो', 'लिया', 'लिए', 'ली', 'बोलो', 'बताओ', 'सुनाओ',
  'हिसाब', 'और', 'भी', 'तो', 'अब', 'अभी', 'आप', 'आपका', 'यहां', 'वाला', 'वाले', 'क्या', 'कब', 'कौन', 'सब', 'पिछला',
  'आखिरी', 'एंट्री', 'हमार', 'चाहिए', 'है');

// ---------- numbers ----------
const NUM = new Map();
const addNum = (v, ...words) => words.forEach((w) => NUM.set(normalize(w), v));
addNum(1, 'ek', 'one', 'एक'); addNum(2, 'do', 'two', 'दो'); addNum(3, 'teen', 'tin', 'three', 'तीन');
addNum(4, 'char', 'chaar', 'four', 'चार'); addNum(5, 'panch', 'paanch', 'five', 'पांच', 'पाँच', 'पाच');
addNum(6, 'chhe', 'chhah', 'che', 'cheh', 'six', 'छह', 'छः', 'छे'); addNum(7, 'saat', 'sat', 'seven', 'सात');
addNum(8, 'aath', 'ath', 'eight', 'आठ'); addNum(9, 'nau', 'nine', 'नौ'); addNum(10, 'das', 'ten', 'दस');
addNum(11, 'gyarah', 'gyara', 'eleven', 'ग्यारह'); addNum(12, 'barah', 'bara', 'twelve', 'बारह');
addNum(13, 'terah', 'thirteen', 'तेरह'); addNum(14, 'chaudah', 'fourteen', 'चौदह');
addNum(15, 'pandrah', 'fifteen', 'पंद्रह', 'पन्द्रह'); addNum(16, 'solah', 'sixteen', 'सोलह');
addNum(17, 'satrah', 'seventeen', 'सत्रह'); addNum(18, 'atharah', 'eighteen', 'अठारह');
addNum(19, 'unnis', 'nineteen', 'उन्नीस'); addNum(20, 'bees', 'bis', 'twenty', 'बीस');
addNum(25, 'pachees', 'pachchis', 'पच्चीस'); addNum(30, 'tees', 'tis', 'thirty', 'तीस');
addNum(40, 'chalis', 'chaalis', 'forty', 'चालीस'); addNum(50, 'pachas', 'pachaas', 'fifty', 'पचास');
addNum(60, 'sixty', 'साठ'); addNum(70, 'sattar', 'seventy', 'सत्तर'); addNum(80, 'assi', 'eighty', 'अस्सी');
addNum(90, 'nabbe', 'ninety', 'नब्बे');
const HALF_NUM = new Map([[normalize('dedh'), 1.5], [normalize('डेढ़'), 1.5], [normalize('dhai'), 2.5], [normalize('ढाई'), 2.5]]);
const PREFIX = new Map([[normalize('sawa'), 0.25], [normalize('सवा'), 0.25], [normalize('saadhe'), 0.5],
  [normalize('sadhe'), 0.5], [normalize('साढ़े'), 0.5], [normalize('paune'), -0.25], [normalize('पौने'), -0.25]]);
const MULT = new Map([[normalize('sau'), 100], [normalize('so'), 100], [normalize('सौ'), 100], [normalize('hundred'), 100],
  [normalize('hazaar'), 1000], [normalize('hazar'), 1000], [normalize('hajar'), 1000], [normalize('हजार'), 1000],
  [normalize('thousand'), 1000], [normalize('lakh'), 100000], [normalize('लाख'), 100000]]);

const isNumTok = (t) => /^\d+$/.test(t) || NUM.has(t) || HALF_NUM.has(t) || PREFIX.has(t) || MULT.has(t);

// Finds every number phrase: "700", "saat sau", "dedh hazaar", "साढ़े सात सौ".
export function findNumbers(tokens) {
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    if (!isNumTok(tokens[i]) || (MULT.has(tokens[i]) && tokens[i] === 'so')) { i++; continue; }
    const start = i;
    let total = 0, cur = 0, prefix = 0, seen = false;
    while (i < tokens.length && isNumTok(tokens[i])) {
      const t = tokens[i];
      if (/^\d+$/.test(t)) {
        if (t.length >= 6 && !seen) { cur = Number(t); seen = true; i++; break; } // phone-like, keep whole
        cur += Number(t);
      } else if (NUM.has(t)) cur += NUM.get(t);
      else if (HALF_NUM.has(t)) cur += HALF_NUM.get(t);
      else if (PREFIX.has(t)) prefix = PREFIX.get(t);
      else if (MULT.has(t)) {
        if (t === 'so' && !seen) break;
        const base = (cur || 1) + prefix;
        prefix = 0;
        if (MULT.get(t) === 100) cur = base * 100;
        else { total += base * MULT.get(t); cur = 0; }
      }
      seen = true;
      i++;
    }
    const value = Math.round(total + cur);
    if (seen && value > 0) out.push({ value, start, end: i - 1, raw: tokens.slice(start, i).join(' ') });
    if (i === start) i++;
  }
  return out;
}

// Phone numbers spoken digit by digit ("nau aath ...") or as digits.
export function findPhone(text) {
  const toks = tokenize(text);
  let digits = '';
  for (const t of toks) {
    if (/^\d+$/.test(t)) digits += t;
    else if (NUM.has(t) && NUM.get(t) < 10) digits += String(NUM.get(t));
    else if (t === normalize('zero') || t === normalize('shunya') || t === normalize('शून्य')) digits += '0';
  }
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  return digits.length === 10 ? digits : null;
}

// ---------- names ----------
const VOW = { 'अ': 'a', 'आ': 'a', 'इ': 'i', 'ई': 'i', 'उ': 'u', 'ऊ': 'u', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऋ': 'ri' };
const MAT = { 'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ृ': 'ri', 'ॉ': 'o', 'ॅ': 'e' };
const CON = { 'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n', 'प': 'p',
  'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h' };

export function translit(text) {
  const s = String(text).normalize('NFD').replace(/़/g, '');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i], nx = s[i + 1];
    if (CON[ch]) {
      out += CON[ch];
      if (nx === '्') { i++; continue; }
      if (nx !== undefined && MAT[nx] !== undefined) continue;
      if (nx === undefined || /\s/.test(nx)) continue; // drop final schwa
      out += 'a';
    } else if (MAT[ch] !== undefined) out += MAT[ch];
    else if (VOW[ch]) out += VOW[ch];
    else if (ch === 'ं' || ch === 'ँ') out += 'n';
    else if (ch === 'ः') out += 'h';
    else out += ch;
  }
  return out;
}

export function phoneticKey(s) {
  let r = DEV.test(s) ? translit(s) : normalize(s);
  r = r.toLowerCase().replace(/[^a-z ]/g, '').trim();
  return r.split(' ').map((w) => (w.length > 4 ? w.replace(/(ji|jee)$/, '') : w)).join(' ')
    .replace(/aa/g, 'a').replace(/ee|ii/g, 'i').replace(/oo|uu/g, 'u').replace(/w/g, 'v').replace(/z/g, 'j')
    .replace(/q/g, 'k').replace(/ph/g, 'f').replace(/h/g, '').replace(/(.)\1+/g, '$1');
}

function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
}

// Distance if the two keys are close enough to be the same name, else Infinity.
const dist = (a, b) => {
  if (!a || !b) return Infinity;
  const tol = Math.min(a.length, b.length) >= 7 ? 2 : Math.min(a.length, b.length) >= 4 ? 1 : 0;
  const d = lev(a, b);
  return d <= tol ? d : Infinity;
};

const best = (scored) => {
  const ok = scored.filter((x) => x.d < Infinity);
  if (!ok.length) return [];
  const min = Math.min(...ok.map((x) => x.d));
  return ok.filter((x) => x.d === min).map((x) => x.c);
};

// Returns the saved contractors that sound most like the spoken name.
// "Sarma" -> Sharma (not Verma); "Sharma" with two Sharmas -> both, so we ask.
export function matchContractors(spoken, contractors) {
  const key = phoneticKey(spoken);
  if (!key) return [];
  const full = [], part = [];
  for (const c of contractors) {
    const keys = [c.name, c.nameHi, ...(c.aliases || [])].filter(Boolean).map(phoneticKey);
    full.push({ c, d: Math.min(...keys.map((k) => dist(k, key))) });
    const words = keys.flatMap((k) => k.split(' '));
    part.push({ c, d: key.includes(' ') ? Infinity : Math.min(...words.map((w) => dist(w, key))) });
  }
  const exact = best(full);
  return exact.length ? exact : best(part);
}

export function displayName(spoken) {
  const words = String(spoken).trim().split(/\s+/);
  const roman = words.map((w) => (DEV.test(w) ? translit(w) : w)).map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  return { name: roman.join(' '), nameHi: DEV.test(spoken) ? words.join(' ') : roman.join(' ') };
}

// ---------- the main parse ----------
const has = (tokens, set) => tokens.some((t) => set.has(t));
const SITE_EN = { [normalize('सेक्टर')]: 'sector', [normalize('फेज')]: 'phase', [normalize('ब्लॉक')]: 'block',
  [normalize('प्लॉट')]: 'plot', sec: 'sector' };

export function isYes(tokens) {
  if (!tokens.length) return false;
  if (tokens.length === 1 && (tokens[0] === 'ji' || tokens[0] === normalize('जी'))) return true;
  return K.yes.has(tokens[0]) || (tokens.length <= 3 && has(tokens, K.yes) && !has(tokens, K.no));
}

export function isNo(tokens) {
  if (!tokens.length) return false;
  return K.no.has(tokens[0]) || tokens.includes('galat') || tokens.includes(normalize('गलत'))
    || (tokens.length <= 4 && has(tokens, K.no));
}

export function detectEnglish(text) {
  if (DEV.test(text)) return false;
  const t = tokenize(text);
  const en = new Set(['today', 'yesterday', 'worked', 'work', 'how', 'much', 'paid', 'rupees', 'full', 'half', 'day',
    'owe', 'owes', 'send', 'the', 'at', 'for', 'is', 'was', 'complaint', 'advance', 'took', 'gave', 'site', 'did', 'i']);
  const hi = new Set(['ka', 'ki', 'ke', 'hai', 'kiya', 'ne', 'ko', 'mein', 'kitna', 'baaki', 'baki', 'diye', 'aaj', 'kal']);
  const enCount = t.filter((w) => en.has(w)).length;
  return enCount >= 2 && !t.some((w) => hi.has(w));
}

function nameCandidates(tokens, numIdx) {
  const stop = (t) => !t || STOP.has(t) || numIdx.has(t) || /^\d+$/.test(t) || t.length < 2;
  const cands = [];
  const push = (i) => {
    if (stop(tokens[i])) return;
    const prev = tokens[i - 1];
    const two = prev && !stop(prev) && !KE.has(prev) ? `${prev} ${tokens[i]}` : tokens[i];
    cands.push(two);
  };
  tokens.forEach((t, i) => {
    const next = tokens[i + 1], next2 = tokens[i + 2];
    if (/^[a-z]{3,}(ji|jee)$/.test(t) && !STOP.has(t)) cands.push(t.replace(/(ji|jee)$/, ''));
    if (next && POST_MARK.has(next)) push(i);
    if (next && KE.has(next) && next2 && KE_NEXT.has(next2)) push(i);
    if (next && NE.has(next)) push(i);
    if (next && KA.has(next) && next2 && (K.howMuch.has(next2) || K.balance.has(next2) || K.phone.has(next2)
      || next2 === 'hisaab' || next2 === 'hisab' || next2 === normalize('हिसाब'))) push(i);
    if (PRE_MARK.has(t) && next && !stop(next)) cands.push(next);
  });
  return cands;
}

let STOP = new Set();
for (const set of Object.values(K)) for (const w of set) STOP.add(w);
for (const w of [...EXTRA_STOP, ...NUM.keys(), ...MULT.keys(), ...PREFIX.keys(), ...HALF_NUM.keys(), ...POST_MARK, ...KE_NEXT]) STOP.add(w);

export function parse(text, contractors = []) {
  const tokens = tokenize(text);
  const numbers = findNumbers(tokens);
  const numIdx = new Set(numbers.flatMap((n) => tokens.slice(n.start, n.end + 1)));
  const r = { tokens, text, numbers, intent: 'unknown', english: detectEnglish(text) };

  // date
  if (has(tokens, K.tomorrow)) r.dateOffset = 1;
  else if (has(tokens, K.dayBefore)) r.dateOffset = -2;
  else if (has(tokens, K.yesterday)) r.dateOffset = -1;
  else if (has(tokens, K.today)) r.dateOffset = 0;

  if (has(tokens, K.half)) r.dayType = 'half';
  else if (has(tokens, K.full)) r.dayType = 'full';

  // site: "sector 62", "सेक्टर 62", "phase 2"
  tokens.forEach((t, i) => {
    if (K.siteWord.has(t) && tokens[i + 1]) {
      const label = SITE_EN[t] || t;
      r.site = `${label.charAt(0).toUpperCase()}${label.slice(1)} ${tokens[i + 1].toUpperCase()}`;
      r.siteNumIdx = i + 1;
    }
  });

  // give each number a role
  const advIdx = tokens.map((t, i) => (K.advance.has(t) ? i : -1)).filter((i) => i >= 0);
  const plain = [];
  for (const n of numbers) {
    if (r.siteNumIdx !== undefined && n.start === r.siteNumIdx) continue;
    if (String(n.value).length >= 10) { r.phone = String(n.value).slice(-10); continue; }
    const nearAdv = advIdx.some((a) => (a > n.end && a - n.end <= 2) || (a < n.start && n.start - a <= 2));
    if (nearAdv && r.advance === undefined) r.advance = n.value;
    else plain.push(n.value);
  }
  if (plain.length) r.rate = plain[0];
  if (advIdx.length && r.advance === undefined && plain.length > 1) r.advance = plain[1];
  r.amount = plain[0] ?? r.advance;

  // contractor
  const cands = nameCandidates(tokens, numIdx);
  for (const c of cands) {
    const m = matchContractors(c, contractors);
    if (m.length) { r.contractorText = c; r.matches = m; break; }
  }
  if (!r.matches) {
    for (let i = 0; i < tokens.length && !r.matches; i++) {
      if (STOP.has(tokens[i]) || numIdx.has(tokens[i])) continue;
      const bi = tokens[i + 1] && !STOP.has(tokens[i + 1]) ? `${tokens[i]} ${tokens[i + 1]}` : null;
      const m = (bi && matchContractors(bi, contractors)) || [];
      const m1 = m.length ? m : matchContractors(tokens[i], contractors);
      if (m1.length) { r.contractorText = bi && m.length ? bi : tokens[i]; r.matches = m1; }
    }
  }
  if (!r.matches && cands.length) { r.contractorText = cands[0]; r.matches = []; r.newName = displayName(cands[0]); }

  // intent
  const short = tokens.length <= 3;
  const hasNum = plain.length > 0 || r.advance !== undefined;
  const phrase = (a, b) => tokens.some((t, i) => t === a && tokens[i + 1] === b);
  if (short && (has(tokens, K.cancel))) r.intent = 'cancel';
  else if ((short && has(tokens, K.repeat)) || phrase('phir', 'se') || phrase(normalize('फिर'), normalize('से'))
    || phrase('dobara', 'bolo') || phrase('dobara', 'boliye')) r.intent = 'repeat';
  else if (has(tokens, K.complaint)) r.intent = 'complaint';
  else if (has(tokens, K.del)) r.intent = 'delete_last';
  else if (has(tokens, K.send)) r.intent = 'send_summary';
  else if (has(tokens, K.howMuch) && (tokens.includes('din') || tokens.includes(normalize('दिन')) || tokens.includes('days'))
    && (has(tokens, K.days) || !r.matches?.length) && !hasNum) r.intent = 'days_count';
  else if (tokens.includes('board') || tokens.includes('welfare') || tokens.includes(normalize('बोर्ड'))) r.intent = 'days_count';
  else if (has(tokens, K.balance) || (has(tokens, K.howMuch) && !hasNum)) r.intent = 'balance';
  else if (has(tokens, K.pay) && (hasNum || has(tokens, NE)) && !advIdx.length && !has(tokens, K.work)) r.intent = 'payment';
  else if (has(tokens, K.work) || advIdx.length || r.dayType || (hasNum && (r.matches || has(tokens, K.rateHint))))
    r.intent = 'log_work';
  else if (isYes(tokens)) r.intent = 'yes';
  else if (isNo(tokens)) r.intent = 'no';

  r.yes = isYes(tokens);
  r.no = isNo(tokens);
  if (has(tokens, K.advance)) r.field = 'advance';
  else if (has(tokens, K.fieldContractor)) r.field = 'contractor';
  else if (has(tokens, K.rateHint) || tokens.includes(normalize('रुपये'))) r.field = 'rate';
  else if (has(tokens, K.fieldDate) || has(tokens, K.today) || has(tokens, K.yesterday)) r.field = 'date';
  else if (has(tokens, K.fieldSite) || has(tokens, K.siteWord)) r.field = 'site';
  return r;
}

// Turns a bare answer ("Sharma", "शर्मा जी") into a name when we asked for one.
export function looseName(text) {
  const toks = tokenize(text).filter((t) => !STOP.has(t) && !/^\d+$/.test(t));
  return toks.length ? toks.slice(0, 2).join(' ') : null;
}
