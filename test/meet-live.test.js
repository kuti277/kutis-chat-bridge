import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowser, findBrowser } from '../src/browser.js';
import { openDb } from '../src/db.js';
import { createGuard } from '../src/meet/guard.js';
import { createMeet, shareBrowser, FLAGS } from '../src/meet/index.js';

/*
 * A real Chrome, as on the server (in the background, no window), against a stand-in for the Meet page that has the
 * same controls the bridge looks for. It proves the whole chain except Google's own page: waiting in a call, letting
 * the right person in, showing the browser tab to the call without any window asking, and carrying out what is
 * written and said. The picture the call receives is checked by its colour.
 */
const MEET = `<!doctype html><title>Meet</title><body style="font:14px Arial">
<div id="lobby"><button id="join"><span>Join now</span></button></div>
<div id="call" hidden>
  <div data-participant-id="p0"><span class="notranslate">Bridge</span></div><div id="people"></div><div id="knock"></div>
  <button aria-label="Leave call">x</button><button aria-label="Chat with everyone" id="chatbtn">c</button><button aria-label="Turn on captions" id="capbtn">cc</button><button aria-label="Share screen" id="share">s</button>
  <div id="panel" hidden><div id="msgs" style="max-height:160px;overflow:auto"></div><textarea aria-label="Send a message"></textarea></div>
  <div role="region" aria-label="Captions" id="caps" hidden></div><video id="v" autoplay muted width="80"></video>
</div>
<script>
const $ = (s) => document.querySelector(s); let n = 0, stream = null; const sent = [];
$('#join').onclick = () => { $('#lobby').remove(); $('#call').hidden = false; };
$('#chatbtn').onclick = () => { $('#panel').hidden = false; };
$('#capbtn').onclick = () => { $('#caps').hidden = false; $('#capbtn').setAttribute('aria-label', 'Turn off captions'); };
$('#share').onclick = async () => {
  if (stream) { for (const t of stream.getTracks()) t.stop(); stream = null; $('#share').setAttribute('aria-label', 'Share screen'); return; }
  stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }); $('#v').srcObject = stream; $('#share').setAttribute('aria-label', 'Stop presenting');
};
const line = (who, text) => { const g = document.createElement('div'); g.dataset.senderName = who; const m = document.createElement('div'); m.dataset.messageId = 'm' + (++n); m.textContent = text; g.append(m); $('#msgs').append(g); };
$('textarea').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); sent.push(e.target.value); line('You', e.target.value); e.target.value = ''; } };
window.fake = {
  sent,
  person(name) { const d = document.createElement('div'); d.dataset.participantId = 'p' + (++n); d.innerHTML = '<span class="notranslate"></span>'; d.firstChild.textContent = name; $('#people').append(d); },
  leave(name) { for (const d of $('#people').children) if (d.textContent === name) d.remove(); },
  knock(name) { const b = document.createElement('button'); b.setAttribute('aria-label', 'Admit ' + name); b.textContent = 'Admit'; b.onclick = () => { b.remove(); window.fake.person(name); }; $('#knock').append(b); },
  chat: line,
  caption(who, text) { let b = [...$('#caps').children].find((x) => x.dataset.who === who); if (!b) { b = document.createElement('div'); b.dataset.who = who; b.innerHTML = '<span class="NWpY1d"></span><div></div>'; b.firstChild.textContent = who; $('#caps').append(b); } b.lastChild.textContent = text; },
  pixel(fx = 0.5, fy = 0.5) { const v = $('#v'); if (!v.videoWidth) return null; const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; const x = c.getContext('2d'); x.drawImage(v, 0, 0); return [...x.getImageData(Math.floor(c.width * fx), Math.floor(c.height * fy), 1, 1).data].slice(0, 3); },
  size() { const v = $('#v'); return [v.videoWidth, v.videoHeight]; },
  sound() { if (!stream || !stream.getAudioTracks().length) return -1; if (!window.ear) { const c = new AudioContext(), n = c.createAnalyser(); c.createMediaStreamSource(stream).connect(n); window.ear = { c, n }; } window.ear.c.resume(); const d = new Uint8Array(window.ear.n.fftSize); window.ear.n.getByteTimeDomainData(d); return Math.max(...[...d].map((x) => Math.abs(x - 128))); },
  state() { return { presenting: !!stream && stream.getVideoTracks()[0].readyState === 'live', asking: $('#knock').children.length }; },
};
</script>`;
const site = (color, body) => `<!doctype html><title>site</title><body style="margin:0;background:${color};height:4000px">${body}`;
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('a person on the list joins a call, sees the browser and drives it by writing and by speaking', { skip: findBrowser() ? false : 'no Chrome on this computer', timeout: 120_000 }, async () => {
  const hits = [];
  const srv = createServer((q, s) => {
    hits.push(q.url); if (q.url === '/file') { s.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="kutis-download-check.txt"' }); return s.end('x'); }
    s.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (q.url === '/shop') return s.end(site('#0ff', '<form action="/found" style="position:fixed;top:70px;left:20px"><input type="search" name="q" aria-label="חיפוש באתר" style="font-size:24px;width:300px"></form><button onclick="location.href=\'/pop\'" style="position:fixed;top:40%;left:30%;width:40%;height:20%">go</button>'));
    if (q.url.startsWith('/found?')) return s.end(site('#ff0', ''));
    if (q.url === '/tone') return s.end(site('#f0f', '<script>const a = new AudioContext(), o = a.createOscillator(); o.frequency.value = 440; o.connect(a.destination); o.start();</script>'));
    s.end(q.url === '/red' ? site('#f00', '<a href="/blue" style="position:fixed;top:40px;left:20px;font-size:30px">blue page</a><input placeholder="city" style="position:fixed;top:120px;left:20px;font-size:24px">') : q.url === '/blue' ? site('#00f', `<a href="/pop" target="_blank" style="position:fixed;top:40px;left:20px;font-size:30px">popup</a><script>try { new WebSocket('ws://127.0.0.1:${innerPort}/x'); } catch (e) {} fetch('http://127.0.0.1:${innerPort}/y', { mode: 'no-cors' }).catch(() => {}); setTimeout(() => { new Image().src = '/probe?${innerPort}'; }, 300);</script>`) : q.url === '/pop' ? site('#0f0', 'pop') : q.url === '/secret' ? 'secret' : MEET);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port, base = `http://127.0.0.1:${port}`;
  const dir = mkdtempSync(join(tmpdir(), 'kcb-meet-')), db = openDb(join(dir, 'bridge.db'));
  const browser = shareBrowser(createBrowser({ dir: join(dir, 'chrome'), extra: FLAGS }));
  // the stand-in site is on this computer, which the real guard refuses: only its three pages are let through here
  const real = createGuard(), guard = { check: (url, top) => (new RegExp(`^${base}/(red|blue|pop|file|shop|tone|found\\?q=[^/]+|probe\\?\\d+)$`).test(url) ? Promise.resolve('') : real.check(url, top)), route: (host, to) => (host === '127.0.0.1' && to === port ? Promise.resolve(host) : real.route(host)) };
  // something else that listens on this computer, the way a router or a database would: a page tries to open a line to it
  let reached = 0; const inner = createServer(() => { reached++; }); inner.on('connection', () => { reached++; }); await new Promise((r) => inner.listen(0, '127.0.0.1', r)); const innerPort = inner.address().port;
  const meet = createMeet({ db, browser, me: () => 'Bridge', urlOf: (code) => `${base}/${code}`, guard, stable: 400, goneAfter: 1500, calm: 0 });
  let page = null;
  const fake = async (expr) => { const r = await browser.send('Runtime.evaluate', { expression: `window.fake.${expr}`, returnByValue: true }, page); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result.value; };
  const until = async (what, fn, ms = 20_000) => { const end = Date.now() + ms; for (;;) { await meet.turn(); const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail(`timed out: ${what}`); await wait(150); } };
  const session = () => meet.sessions.get('abc-defg-hij'), near = (p, c) => !!p && p.every((v, i) => Math.abs(v - c[i]) < 40);
  try {
    await browser.start(['--headless=new', '--window-size=1280,900']);
    meet.api['POST meet/settings']({ on: true, room: `https://meet.google.com/abc-defg-hij`, auto: false }); // here the links are given by hand
    assert.throws(() => meet.api['POST meet/user']({ name: '' }), /השם/); assert.throws(() => meet.api['POST meet/settings']({ room: 'https://example.org/call' }), /Meet/);
    meet.api['POST meet/user']({ name: 'דנה כהן', phone: '050-1234567' }); assert.throws(() => meet.api['POST meet/user']({ name: 'דנה  כהן' }), /כבר יש/);
    await meet.watch(); assert.equal(meet.sessions.size, 1);
    let t; for (let i = 0; i < 50 && !t; i++) { t = (await browser.send('Target.getTargets')).targetInfos.find((x) => x.url.startsWith(`${base}/abc`)); if (!t) await wait(100); } page = (await browser.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId;
    await until('the bridge is inside the call and waits', () => session().state === 'waiting');
    assert.equal(session().pilot, null); assert.deepEqual(await fake('state()'), { presenting: false, asking: 0 });

    // someone who is not on the list asks to come in, and stays outside; the person on the list is let in
    await fake('knock("זר מוחלט")'); for (let i = 0; i < 4; i++) await meet.turn(); assert.equal((await fake('state()')).asking, 1); assert.deepEqual(meet.api['GET meet']().strangers, ['זר מוחלט']);
    await fake('knock("דנה כהן")');
    await until('the browser is shown to the call', async () => (await fake('state()')).presenting && session().pilot);
    await until('the call receives the opening page', async () => near(await fake('pixel(0.5, 0.97)'), [255, 255, 255]), 15_000);
    const [w, h] = await fake('size()'); assert.ok(h > w, `a phone gets an upright picture, got ${w}x${h}`);
    assert.match((await fake('sent')).join('\n'), /שלום דנה כהן/);

    // written in the chat of the call
    await fake(`chat("דנה כהן", "פתח ${base}/red")`); await until('the red page is on the call', async () => near(await fake('pixel()'), [255, 0, 0]));
    await until('the strip with the logo and the address is drawn above the site', async () => near(await fake('pixel(0.01, 0.02)'), [255, 255, 255]) && near(await fake('pixel(0.01, 0.5)'), [255, 0, 0]));
    await fake('chat("זר מוחלט", "חזור")'); for (let i = 0; i < 3; i++) await meet.turn(); assert.equal((await session().pilot.where()).url, `${base}/red`); // a stranger's words do nothing
    // said aloud: the caption grows word by word, and only the finished sentence counts
    await fake('caption("דנה כהן", "גלול")'); await meet.turn(); await fake('caption("דנה כהן", "גלול למטה.")');
    await until('the page moved down', async () => (await session().pilot.where()).y > 300);
    await fake('caption("דנה כהן", "גלול למטה. מה שלומך היום")'); await wait(600); for (let i = 0; i < 3; i++) await meet.turn(); const y = (await session().pilot.where()).y;
    await fake('chat("דנה כהן", "לראש הדף")'); await until('back at the top', async () => (await session().pilot.where()).y === 0); assert.ok(y > 300, 'small talk did not move the page');
    // typing into the box that is on the page, then a link by its number, then a link that wanted a new window
    await fake('chat("דנה כהן", "כתוב ירושלים")'); await until('the text is in the box', async () => (await session().pilot.where()).value === 'ירושלים');
    const marks = await session().pilot.marks(), link = marks.find((m) => m.label === 'blue page'); assert.ok(link, JSON.stringify(marks));
    await fake(`chat("דנה כהן", "לחץ ${link.n}")`); await until('the blue page is on the call', async () => near(await fake('pixel()'), [0, 0, 255]));
    await fake('chat("דנה כהן", "לחץ על popup")'); await until('the new window opened in the same tab', async () => near(await fake('pixel()'), [0, 255, 0]));
    await fake('chat("דנה כהן", "חזור")'); await until('back to blue', async () => near(await fake('pixel()'), [0, 0, 255]));
    // a search goes into the open site's own search box, and "in Google" would leave it
    await fake(`chat("דנה כהן", "פתח ${base}/shop")`); await until('the shop is on the call', async () => near(await fake('pixel(0.9, 0.9)'), [0, 255, 255]));
    await fake('chat("דנה כהן", "חפש נעליים")'); await until('the site itself searched', async () => near(await fake('pixel(0.9, 0.9)'), [255, 255, 0])); assert.ok(hits.includes(`/found?q=${encodeURIComponent('נעליים')}`), hits.join(' '));
    await fake('chat("דנה כהן", "חזור")'); await until('back in the shop', async () => near(await fake('pixel(0.9, 0.9)'), [0, 255, 255]));
    // "search for me" alone waits for what to search, which may then be said aloud; and a name that is just written is searched as it is
    await fake('chat("דנה כהן", "חפש לי")'); await until('it asks what to search', () => !!session().asking); await fake('caption("דנה כהן", "גלול למטה. מה שלומך היום כובע צמר")');
    await until('what was said next was searched in the site', async () => hits.includes(`/found?q=${encodeURIComponent('כובע צמר').replace(/%20/g, '+')}`)); await fake('chat("דנה כהן", "חזור")'); await until('in the shop again', async () => near(await fake('pixel(0.9, 0.9)'), [0, 255, 255]));
    await fake('chat("דנה כהן", "מעיל גשם")'); await until('plain written words were searched in the site', async () => hits.includes(`/found?q=${encodeURIComponent('מעיל גשם').replace(/%20/g, '+')}`)); await fake('chat("דנה כהן", "חזור")'); await until('and back', async () => near(await fake('pixel(0.9, 0.9)'), [0, 255, 255]));
    // the filter of her profile: a blocked word is not searched, in the site or on the internet, and is not typed
    assert.equal(meet.api['GET meet']().profiles[0].adult, false, 'no blocking until the owner switches it on'); meet.api['POST meet/profile']({ id: 0, adult: true }); await wait(2100);
    await fake('chat("דנה כהן", "חפש סרטי פורנו")'); await until('a blocked search is refused', async () => /החיפוש הזה חסום/.test((await fake('sent')).join('\n'))); assert.equal((await session().pilot.where()).url, `${base}/shop`); assert.ok(!hits.some((h) => /found\?q=.*%D7%A4%D7%95%D7%A8%D7%A0%D7%95/.test(h)), 'nothing was asked of the site');
    assert.deepEqual(await session().pilot.act({ do: 'search', q: 'porn', web: true }), { ok: false, say: 'החיפוש הזה חסום' }); assert.deepEqual(await session().pilot.act({ do: 'type', text: 'xxx' }), { ok: false, say: 'החיפוש הזה חסום' });
    meet.api['POST meet/profile']({ id: 0, words: 'מעיל' }); await wait(2100); assert.deepEqual(await session().pilot.act({ do: 'search', q: 'מעיל גשם' }), { ok: false, say: 'החיפוש הזה חסום' }, 'a word the owner added'); meet.api['POST meet/profile']({ id: 0, words: '' }); await wait(2100);
    await fake('caption("דנה כהן", "גלול למטה. מה שלומך היום כובע צמר סתם דיבורים בחדר")'); await meet.turn(); await wait(700); for (let i = 0; i < 3; i++) await meet.turn(); // the first look only notes the words, the later ones find them unchanged and weigh them assert.equal((await session().pilot.where()).url, `${base}/shop`, 'talk in the room is not searched');
    // asked at the start whether she is alone: not alone, and she wants to be asked before each spoken search
    assert.match((await fake('sent')).join('\n'), /לבד בחדר/); const found = (q) => hits.includes(`/found?q=${encodeURIComponent(q).replace(/%20/g, '+')}`), shop = async () => near(await fake('pixel(0.9, 0.9)'), [0, 255, 255]), SAID = 'גלול למטה. מה שלומך היום כובע צמר סתם דיבורים בחדר';
    await fake('chat("דנה כהן", "לא")'); await until('the second question is asked', async () => /לפני כל חיפוש/.test((await fake('sent')).join('\n'))); await fake('chat("דנה כהן", "כן")'); await until('she is asked before each search', () => session().mode === 'check');
    await fake(`caption("דנה כהן", "${SAID} מגפיים")`); await until('the spoken words wait for a yes', () => session().pending?.q === 'מגפיים'); assert.ok(!found('מגפיים'));
    await fake(`caption("דנה כהן", "${SAID} מגפיים לא")`); await until('a no drops it', () => !session().pending); await wait(300); assert.ok(!found('מגפיים'));
    await fake(`caption("דנה כהן", "${SAID} מגפיים לא נעלי בית")`); await until('asked again', () => session().pending?.q === 'נעלי בית'); await fake(`caption("דנה כהן", "${SAID} מגפיים לא נעלי בית כן")`);
    await until('a yes searches it', () => found('נעלי בית')); await fake('chat("דנה כהן", "חזור")'); await until('shop', shop);
    // alone in the room: what is said is searched at once
    await fake('chat("דנה כהן", "אני לבד")'); await until('alone', () => session().mode === 'alone'); await fake(`caption("דנה כהן", "${SAID} מגפיים לא נעלי בית כן סנדלים")`);
    await until('searched without asking', () => found('סנדלים')); await fake('chat("דנה כהן", "חזור")'); await until('shop once more', shop);
    // a pointer that is moved by words, and pressed where it stands
    await fake('chat("דנה כהן", "עכבר")'); await until('the pointer is shown', async () => session().pilot.mouse().on); const m0 = session().pilot.mouse();
    await fake('chat("דנה כהן", "ימינה")'); await until('it moved right', async () => session().pilot.mouse().x > m0.x); const m1 = session().pilot.mouse();
    await fake('chat("דנה כהן", "עוד קצת")'); await until('a little more', async () => session().pilot.mouse().x > m1.x); assert.ok(session().pilot.mouse().x - m1.x < m1.x - m0.x, 'a small step is smaller');
    await fake('chat("דנה כהן", "זוז שמאלה")'); await until('back left', async () => session().pilot.mouse().x < m1.x); await fake('chat("דנה כהן", "זוז שמאלה קצת")'); await until('to the middle', async () => Math.abs(session().pilot.mouse().x - m0.x) < 0.01);
    await fake('chat("דנה כהן", "לחץ כאן")'); await until('the button under the pointer was pressed', async () => near(await fake('pixel(0.9, 0.7)'), [0, 255, 0])); // the pointer itself stands in the middle of the picture
    await fake('chat("דנה כהן", "הסתר את העכבר")'); await fake(`chat("דנה כהן", "פתח ${base}/blue")`); await until('blue again', async () => near(await fake('pixel()'), [0, 0, 255]));
    // what the site plays is heard in the call, not only seen
    assert.equal(await fake('sound()'), 0, 'silence before'); await fake(`chat("דנה כהן", "פתח ${base}/tone")`); await until('the sound of the site reaches the call', async () => (await fake('sound()')) > 8); await fake('chat("דנה כהן", "חזור")'); await until('blue once more', async () => near(await fake('pixel()'), [0, 0, 255]));
    // the bridge's own computer and network stay out of reach
    await fake(`chat("דנה כהן", "פתח ${base}/secret")`); await fake('chat("דנה כהן", "פתח http://localhost:4720/x")'); for (let i = 0; i < 6; i++) { await meet.turn(); await wait(150); }
    assert.equal((await session().pilot.where()).url, `${base}/blue`); assert.ok(!hits.includes('/secret'), 'the inner address was never asked for'); assert.match((await fake('sent')).join('\n'), /כתובת פנימית חסומה/);
    // a file that a site hands over is not saved on the bridge's computer
    await fake(`chat("דנה כהן", "פתח ${base}/file")`); await until('the download was refused', async () => session().pilot.refused() > 0);
    await wait(500); assert.ok(!existsSync(join(homedir(), 'Downloads', 'kutis-download-check.txt')) && !existsSync(join(dir, 'kutis-download-check.txt')), 'nothing was saved'); assert.equal((await session().pilot.where()).url, `${base}/blue`);
    assert.ok(hits.includes(`/probe?${innerPort}`), 'the page did run its attempt'); assert.equal(reached, 0, 'no line was opened to another program on this computer');
    await fake('chat("דנה כהן", "תודה רבה")'); await fake('chat("דנה כהן", "עזרה")'); await until('help was sent', async () => /אפשר לכתוב או לומר/.test((await fake('sent')).join('\n')));

    // she leaves: the browser she used is closed and the bridge goes back to waiting
    await fake('leave("דנה כהן")');
    await until('the browser is closed after she left', async () => !session().pilot && !(await fake('state()')).presenting);
    assert.equal(session().state, 'waiting'); assert.equal(meet.users()[0].used, 1);
    // with activation codes the call answers everyone, and the browser opens only for a good code
    meet.api['POST meet/settings']({ code: true }); const code = meet.users()[0].code, wrong = code === '111111' ? '222222' : '111111'; assert.match(code, /^\d{6}$/);
    await fake('knock("מישהו")'); await until('the caller is let in and asked for the code', async () => (await fake('state()')).asking === 0 && /קוד ההפעלה/.test((await fake('sent')).join('\n'))); // the one who waited outside since before is answered too: the code is what counts now
    await fake(`chat("מישהו", "פתח ${base}/red")`); await fake(`chat("מישהו", "${wrong}")`); await until('a wrong code is refused', async () => /הקוד לא נכון/.test((await fake('sent')).join('\n'))); assert.equal(session().pilot, null);
    await fake(`chat("מישהו", "${code.slice(0, 3)} ${code.slice(3)}")`); await until('the right code opens the browser', async () => (await fake('state()')).presenting && session().pilot); assert.equal(session().user.name, 'דנה כהן');
    await fake('leave("מישהו")'); await until('closed after the caller left', async () => !session().pilot); await wait(1700); await meet.turn();
    await fake('person("מישהו")'); for (let i = 0; i < 5; i++) { await meet.turn(); await wait(150); } assert.equal(session().pilot, null, 'the code is asked again on the next call');
    for (let i = 0; i < 5; i++) await fake(`chat("מישהו", "${wrong}")`); await until('too many wrong codes lock the caller out', async () => /יותר מדי ניסיונות/.test((await fake('sent')).join('\n')));
    await fake(`chat("מישהו", "${code}")`); for (let i = 0; i < 5; i++) { await meet.turn(); await wait(150); } assert.equal(session().pilot, null, 'a locked caller is not let in even with the right code');
    meet.api['POST meet/settings']({ on: false }); await meet.watch(); assert.equal(meet.sessions.size, 0);
  } finally {
    await meet.stop().catch(() => {}); await browser.close().catch(() => {}); db.close(); srv.closeAllConnections(); srv.close(); inner.closeAllConnections(); inner.close();
    await wait(400); try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold a file for a moment */ }
  }
});

test('each person gets a browser of their own: a call per person, one hand on a shared browser, and the code leads to the right call', { skip: findBrowser() ? false : 'no Chrome on this computer', timeout: 150_000 }, async () => {
  let made = 0;
  const srv = createServer((q, s) => {
    if (q.url === '/new') { s.writeHead(302, { location: `/own-call-aa${'ab'[made++]}` }); return s.end(); } // a new call gets its address from Google
    s.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); s.end(q.url === '/red' ? site('#f00', '') : q.url === '/blue' ? site('#00f', '') : MEET);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port, base = `http://127.0.0.1:${port}`;
  const dir = mkdtempSync(join(tmpdir(), 'kcb-meet-')), db = openDb(join(dir, 'bridge.db')), browser = shareBrowser(createBrowser({ dir: join(dir, 'chrome'), extra: FLAGS }));
  const real = createGuard(), guard = { check: (url, top) => (new RegExp(`^${base}/(red|blue)$`).test(url) ? Promise.resolve('') : real.check(url, top)), route: (host, to) => (host === '127.0.0.1' && to === port ? Promise.resolve(host) : real.route(host)) };
  const letters = [], meet = createMeet({ db, browser, me: () => 'Bridge', urlOf: (code) => `${base}/${code}`, newUrl: `${base}/new`, guard, stable: 400, goneAfter: 1500, calm: 0, mail: (m) => { letters.push(m); } });
  const tabs = new Map(), tab = async (code) => { if (!tabs.has(code)) { let t; for (let i = 0; i < 50 && !t; i++) { t = (await browser.send('Target.getTargets')).targetInfos.find((x) => x.url === `${base}/${code}`); if (!t) await wait(100); } tabs.set(code, (await browser.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId); } return tabs.get(code); };
  const fake = async (code, expr) => { const r = await browser.send('Runtime.evaluate', { expression: `window.fake.${expr}`, returnByValue: true }, await tab(code)); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result.value; };
  const until = async (what, fn, ms = 25_000) => { const end = Date.now() + ms; for (;;) { await meet.turn(); const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail(`timed out: ${what}`); await wait(150); } };
  const near = (p, c) => !!p && p.every((v, i) => Math.abs(v - c[i]) < 40), said = async (code) => (await fake(code, 'sent')).join('\n'), SHARED = 'abc-defg-hij';
  try {
    await browser.start(['--headless=new', '--window-size=1280,900']);
    meet.api['POST meet/settings']({ on: true, room: `https://meet.google.com/${SHARED}`, code: true, auto: false });
    for (const name of ['דנה', 'יוסי', 'רחל', 'לאה']) meet.api['POST meet/user']({ name });
    const id = (name) => meet.users().find((u) => u.name === name), codes = meet.users().map((u) => u.code); assert.equal(new Set(codes).size, 4, 'everyone has a code of their own');
    // the bridge makes a call for a person by itself
    await meet.api['POST meet/user/room']({ id: id('דנה').id }); await meet.api['POST meet/user/room']({ id: id('יוסי').id });
    const A = id('דנה').room, B = id('יוסי').room; assert.deepEqual([A, B], ['own-call-aaa', 'own-call-aab']);
    await meet.watch(); assert.deepEqual([...meet.sessions.keys()].sort(), [SHARED, A, B].sort());
    await until('the bridge waits in all three calls', () => [...meet.sessions.values()].every((s) => s.state === 'waiting'));

    // in the shared call her code is not a key to a browser there: it is answered with the way to her own call, where the code is not asked again
    await fake(SHARED, 'person("טלפון של דנה")'); await until('the code is asked for', async () => /קוד ההפעלה/.test(await said(SHARED)));
    await fake(SHARED, `chat("טלפון של דנה", "${id('דנה').code}")`); await until('she is sent to her own call', async () => (await said(SHARED)).includes(`https://meet.google.com/${A}`)); assert.equal(meet.sessions.get(SHARED).pilot, null);
    await fake(SHARED, 'leave("טלפון של דנה")'); await fake(A, 'person("טלפון של דנה")');
    await until('her browser opens in her call', async () => (await fake(A, 'state()')).presenting && meet.sessions.get(A).pilot); assert.doesNotMatch(await said(A), /קוד ההפעלה/);
    // someone who comes straight to a call of their own is asked there, and another person's code does not open it
    await fake(B, 'person("אורח")'); await until('asked in his call', async () => /קוד ההפעלה/.test(await said(B)));
    await fake(B, `chat("אורח", "${id('רחל').code}")`); await until('a code of somebody else is refused there', async () => /הקוד לא נכון/.test(await said(B))); assert.equal(meet.sessions.get(B).pilot, null);
    await fake(B, `chat("אורח", "${id('יוסי').code}")`); await until('his browser opens in his call', async () => (await fake(B, 'state()')).presenting && meet.sessions.get(B).pilot);
    // two browsers at the same time, and each call sees its own
    await fake(A, `chat("טלפון של דנה", "פתח ${base}/red")`); await fake(B, `chat("אורח", "פתח ${base}/blue")`);
    await until('her call shows her page', async () => near(await fake(A, 'pixel()'), [255, 0, 0])); await until('his call shows his page', async () => near(await fake(B, 'pixel()'), [0, 0, 255]));
    assert.ok(near(await fake(A, 'pixel()'), [255, 0, 0]), 'her picture did not change when he browsed'); assert.notEqual(meet.sessions.get(A).pilot, meet.sessions.get(B).pilot);

    // two people without a call of their own meet in the shared one: the browser has one hand on it at a time
    await fake(SHARED, 'person("רחל בטלפון")'); await fake(SHARED, `chat("רחל בטלפון", "${id('רחל').code}")`);
    await until('the shared browser opens for the first', async () => (await fake(SHARED, 'state()')).presenting && meet.sessions.get(SHARED).user?.name === 'רחל');
    await fake(SHARED, 'person("לאה בטלפון")'); await fake(SHARED, `chat("לאה בטלפון", "${id('רחל').code}")`); await until('a code that is in use is not taken twice', async () => /כבר בשימוש/.test(await said(SHARED)));
    await fake(SHARED, `chat("לאה בטלפון", "${id('לאה').code}")`); await fake(SHARED, `chat("רחל בטלפון", "פתח ${base}/red")`); await until('the first one browses', async () => near(await fake(SHARED, 'pixel()'), [255, 0, 0]));
    await fake(SHARED, `chat("לאה בטלפון", "פתח ${base}/blue")`); await until('the second is told it is taken', async () => /הדפדפן תפוס/.test(await said(SHARED))); assert.equal((await meet.sessions.get(SHARED).pilot.where()).url, `${base}/red`);
    await fake(SHARED, 'leave("רחל בטלפון")'); await until('when the first leaves, the second gets a fresh browser', async () => meet.sessions.get(SHARED).user?.name === 'לאה' && (await meet.sessions.get(SHARED).pilot.where()).url !== `${base}/red`, 30_000);

    // a code for a limited time: the clock starts at its first use, and when it runs out the browser closes
    meet.api['POST meet/user']({ name: 'אורח לשעה', span: 60 }); meet.api['POST meet/user']({ name: 'אורח לפעם אחת', once: true }); assert.equal(id('אורח לשעה').until, 0);
    await fake(SHARED, 'leave("לאה בטלפון")'); await until('the shared browser is free again', () => !meet.sessions.get(SHARED).pilot); await wait(1700); await meet.turn();
    await fake(SHARED, 'person("נייד")'); await fake(SHARED, `chat("נייד", "${id('אורח לשעה').code}")`); await until('the guest gets the browser', () => meet.sessions.get(SHARED).user?.name === 'אורח לשעה');
    assert.ok(id('אורח לשעה').until > Date.now() + 3_500_000, 'an hour from now'); await until('told until when', async () => /הקוד בתוקף עד/.test(await said(SHARED)));
    db.run('UPDATE meet_users SET until=? WHERE id=?', Date.now() + 600, id('אורח לשעה').id); await until('when the time is over the browser closes', async () => !meet.sessions.get(SHARED).pilot && /הזמן של הקוד נגמר/.test(await said(SHARED)));
    await fake(SHARED, `chat("נייד", "${id('אורח לשעה').code}")`); await until('a code whose time is over is refused', async () => /תוקף הקוד הזה פג/.test(await said(SHARED))); assert.equal(meet.sessions.get(SHARED).pilot, null);
    // a one-time code opens the browser once, and never again
    await fake(SHARED, `chat("נייד", "${id('אורח לפעם אחת').code}")`); await until('the one-time code opens the browser', () => meet.sessions.get(SHARED).user?.name === 'אורח לפעם אחת'); assert.equal(id('אורח לפעם אחת').spent, 1);
    await fake(SHARED, 'leave("נייד")'); await until('closed when the guest left', () => !meet.sessions.get(SHARED).pilot); await wait(1700); await meet.turn();
    await fake(SHARED, 'person("נייד")'); await fake(SHARED, `chat("נייד", "${id('אורח לפעם אחת').code}")`); await until('the second time it is refused', async () => /כבר נוצל/.test(await said(SHARED))); assert.equal(meet.sessions.get(SHARED).pilot, null);
    meet.api['POST meet/user']({ ...id('אורח לפעם אחת'), on: true, code: 'new' }); assert.equal(id('אורח לפעם אחת').spent, 0, 'a new code starts over');

    // a mail with the word from a listed address is answered, to that address, with the link and a code for one entry
    meet.api['POST meet/user']({ name: 'מרים', email: ' Miriam@Example.org ' }); assert.throws(() => meet.api['POST meet/user']({ name: 'אחרת', email: 'miriam@example.org' }), /כבר שייך/); assert.throws(() => meet.api['POST meet/user']({ name: 'אחרת', email: 'not a mail' }), /לא תקינה/);
    assert.equal(meet.mailed({ from: 'stranger@example.org', subject: 'דפדפן', text: '', id: 'a@x' }), false); assert.equal(meet.mailed({ from: 'miriam@example.org', subject: 'שלום', text: 'מה נשמע', id: 'b@x' }), false); assert.equal(meet.mailed({ from: 'miriam@example.org', subject: 'דפדפן', text: '', id: 'c@x', auto: true }), false); assert.equal(letters.length, 0);
    assert.equal(meet.mailed({ from: 'miriam@example.org', subject: 'Re: דפדפן', text: '', id: 'd@x' }), true); assert.equal(letters.length, 1); assert.equal(letters[0].to, 'miriam@example.org'); assert.deepEqual(letters[0].refs, ['d@x']); assert.ok(letters[0].text.includes(`https://meet.google.com/${SHARED}`));
    assert.equal(meet.mailed({ from: 'miriam@example.org', subject: 'דפדפן', text: '', id: 'e@x' }), true); assert.equal(letters.length, 1, 'a second mail within a minute is not answered again');
    const sentCode = /קוד ההפעלה שלך: (\d{6})/.exec(letters[0].text)?.[1]; assert.ok(sentCode && sentCode !== id('מרים').code, 'the mailed code is not her standing code');
    await fake(SHARED, `chat("נייד", "${sentCode}")`); await until('the mailed code opens the browser for her', () => meet.sessions.get(SHARED).user?.name === 'מרים');
    await fake(SHARED, 'leave("נייד")'); await until('closed when she left', () => !meet.sessions.get(SHARED).pilot); await wait(1700); await meet.turn();
    await fake(SHARED, 'person("נייד")'); await fake(SHARED, `chat("נייד", "${sentCode}")`); const before = (await said(SHARED)).split('הקוד לא נכון').length; await until('the mailed code does not work twice', async () => (await said(SHARED)).split('הקוד לא נכון').length > before); assert.equal(meet.sessions.get(SHARED).pilot, null);

    // the owner's choice: only people whose name is on the list are let in and asked for the code, and only for their own code
    const wrongs = async () => (await said(SHARED)).split('הקוד לא נכון').length; meet.api['POST meet/user']({ name: 'רחל לוי' }); meet.api['POST meet/settings']({ ask: 'list' });
    let w = await wrongs(); await fake(SHARED, `chat("נייד", "${id('רחל לוי').code}")`); await until('a name that is not on the list gets nowhere, even with a real code', async () => await wrongs() > w); assert.equal(meet.sessions.get(SHARED).pilot, null);
    await fake(SHARED, 'knock("זר גמור")'); for (let i = 0; i < 5; i++) { await meet.turn(); await wait(150); } assert.equal((await fake(SHARED, 'state()')).asking, 1, 'a stranger stays outside'); assert.ok(meet.api['GET meet']().strangers.includes('זר גמור'));
    await fake(SHARED, 'knock("רחל לוי")'); await until('a listed name is let in', async () => (await fake(SHARED, 'state()')).asking === 1 && meet.sessions.get(SHARED).people.includes('רחל לוי'));
    w = await wrongs(); await fake(SHARED, `chat("רחל לוי", "${id('מרים').code}")`); await until("someone else's code is refused", async () => await wrongs() > w); assert.equal(meet.sessions.get(SHARED).pilot, null);
    await fake(SHARED, `chat("רחל לוי", "${id('רחל לוי').code}")`); await until('her own code opens the browser', () => meet.sessions.get(SHARED).user?.name === 'רחל לוי'); meet.api['POST meet/settings']({ ask: 'all' });
  } finally {
    await meet.stop().catch(() => {}); await browser.close().catch(() => {}); db.close(); srv.closeAllConnections(); srv.close();
    await wait(400); try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold a file for a moment */ }
  }
});
