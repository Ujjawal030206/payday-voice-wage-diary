# Payday: bolkar hisaab

Payday is a voice-first wage diary for daily-wage construction workers in India. A mason, helper or loader says one sentence in the evening, in Hindi, Hinglish or with Bhojpuri words mixed in, and Payday keeps a dated record of days worked, rates, advances and payments for each contractor. Nothing is saved until the worker hears it read back and says "haan".

Theme: **Livelihoods and small business**.

**Live demo:** https://ujjawal030206.github.io/payday-voice-wage-diary/ ([website](https://ujjawal030206.github.io/payday-voice-wage-diary/about/)). It is a static copy from the `gh-pages` branch: it runs without the Node server, and each visitor gets their own demo ledger, kept in their browser. Voice clips last until the page is reloaded.

## Run it

```powershell
docker compose up --build
```

Open http://localhost:3000. No API keys and no `.env` file are needed.

Without Docker (Node 20+):

```powershell
npm start
```

Use **Chrome or Edge** for speech recognition. Browsers allow the microphone on `localhost`. In other browsers, use the type box or the demo panel.

## Try it

Tap the yellow mic and say:

| Say | Payday does |
|---|---|
| "Aaj Sharma thekedaar ke yahan Sector 62 mein poora din kaam kiya, 700 tay hua, 200 advance liya" | Reads it back, saves on "haan", tells you the new balance |
| "Sharma ji ka kitna baaki hai?" | Days, earnings, advances, payments, balance due |
| "Sarma ji ne hazaar diye" | Matches Sharma despite the spelling, records ₹1,000 paid |
| "Is saal kitne din kaam hua?" | Days worked in the last 12 months, against the 90 days needed for the construction welfare board |
| "Sharma ji ko hisaab bhejo" | Asks for the number, reads it back, opens WhatsApp with a day-by-day summary |
| "Shikayat karni hai" | Shows the helpline number if one is set, and a download of the full record |
| "Pichla hatao" | Removes the last entry after confirming |

The **Demo panel** under the mic sends the same sentences without a microphone. It also simulates the 9 pm reminder call, noisy audio and silence, and resets the demo data. The demo worker Ramu starts with Sharma ji owing ₹6,500 and Yadav ji owing ₹2,600.

## When things go wrong

- **Noise or nothing understood:** first a retry prompt, then one short question at a time, then a big number pad and contractor buttons.
- **Numbers:** every number is read back. Spoken forms like "saat sau", "dedh hazaar" and "साढ़े सात सौ" are understood. A daily rate outside ₹200 to ₹2,000 is double-checked ("7000 rupaye? Ya 700?").
- **Accents and spellings:** contractor names are matched by sound, so Sharma, Sarma, Sharmaji and शर्मा are the same person. If two names are close, Payday asks which one.
- **Mixed languages:** Devanagari, Roman Hindi, English and Bhojpuri words ("kailin") in one sentence. Speaking mostly English switches replies to English.
- **Corrections:** "nahi, 750 tha" fixes the rate directly. "ruko" cancels. A new question in the middle of a flow drops the old one.
- **Silence:** the question is repeated once, then Payday ends politely.
- **Minimum wage:** a rate below `MIN_DAILY_WAGE` triggers a spoken warning. The default 700 is a demo value; set it from your state's latest notification.

## Known limits

- Single-user prototype with no login: when run with Docker or Node, anyone who can open the app can see and change the ledger. Use demo data only.
- Tested with typed and scripted sentences. Live microphone accuracy has not been measured, and it has not been tested with workers on a site.
- The 90-day count is the worker's own record. Each welfare board decides what proof it accepts.

## Third-party code

`public/about/assets` holds the parts the website uses from the open-source [taste-skill](https://github.com/Leonxlnx/taste-skill) (MIT). It is not used by the app. The app, server, parser, conversation engine and tests are written for this project.

## How it is built

- `public/js/parser.js`: rule-based parser for Hindi/Hinglish/English. It handles number words, a Devanagari-to-Roman transliterator and sound-alike name matching. It works offline with no key.
- `public/js/dialog.js`: the conversation state machine (ask, read back, confirm, correct, retry, keypad fallback).
- `public/js/ledger.js`: balances, the 90-day welfare board counter, and WhatsApp summaries.
- `public/js/app.js`: microphone (Web Speech API, `hi-IN`), spoken replies (speechSynthesis), waveform, voice-clip recording, and the screens.
- `server.js`: zero-dependency Node server. It stores the ledger in `data/db.json`, saves each entry's voice clip, and runs the optional AI fallback.

**Optional AI fallback.** Set `ANTHROPIC_API_KEY` (see `.env.example`) and sentences that the built-in parser can't read are sent to Claude, which returns the same JSON fields. Without a key, the demo panel shows "key not set" and everything else works.

## Tests

```powershell
npm test
```

There are 23 tests covering numbers, name matching, the full log/confirm/correct flow, noise, silence, the Bhojpuri mix, English, WhatsApp, deletion and the welfare-board count.
