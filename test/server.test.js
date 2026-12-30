import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { startServer } from '../src/server.js';
import { fakeGoogle, fakeWa, zip } from './fakes.js';

const data = () => mkdtempSync(join(tmpdir(), 'kcb-test-'));
const boot = async (o = {}) => { const g = fakeGoogle(), s = await startServer({ port: 0, data: data(), waFactory: () => fakeWa(), googleFetch: g.fetch, ...o }); return { ...s, g, url: `http://127.0.0.1:${s.port}` }; };
const post = (u, b, h = {}) => fetch(u, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) });
const raw = (port, headers, path = '/api/state') => new Promise((ok, no) => { request({ port, host: '127.0.0.1', path, headers }, (r) => { r.resume(); ok(r.statusCode); }).on('error', no).end(); });

test('screen is reachable only from this computer and not from other sites', async () => {
  const s = await boot(); try {
    assert.equal((await fetch(s.url)).status, 200); assert.equal(await raw(s.port, { host: 'evil.example' }), 403);
    assert.equal((await post(`${s.url}/api/settings`, {}, { origin: 'https://evil.example' })).status, 403); assert.equal((await post(`${s.url}/api/settings`, {}, { origin: 'null' })).status, 403);
    assert.equal((await fetch(`${s.url}/api/settings`, { method: 'POST', body: '{}' })).status, 415);
  } finally { await s.close(); }
});
test('server mode insists on a password', async () => {
  await assert.rejects(startServer({ port: 0, host: '0.0.0.0', data: data(), password: 'short' }), /ADMIN_PASSWORD/);
  const s = await boot({ host: '0.0.0.0', password: 'long-enough-pw' }); try {
    assert.equal((await fetch(`${s.url}/api/state`)).status, 401); assert.equal((await post(`${s.url}/api/login`, { password: 'x' })).status, 401);
    const cookie = (await post(`${s.url}/api/login`, { password: 'long-enough-pw' })).headers.get('set-cookie'); assert.match(cookie, /HttpOnly.*Secure/);
    assert.equal((await fetch(`${s.url}/api/state`, { headers: { cookie: cookie.split(';')[0] } })).status, 200);
    for (let i = 0; i < 8; i++) await post(`${s.url}/api/login`, { password: 'x' }); assert.equal((await post(`${s.url}/api/login`, { password: 'long-enough-pw' })).status, 429);
  } finally { await s.close(); }
});
test('google sign-in: file, consent, return; plain gmail and partial consent are refused; secrets never reach the screen', async () => {
  const s = await boot(); try {
    assert.equal((await post(`${s.url}/api/google/client`, { text: '{"web":{"client_id":"a","client_secret":"b"}}' })).status, 400);
    await post(`${s.url}/api/google/client`, { text: '{"installed":{"client_id":"a","client_secret":"TOPSECRET"}}' });
    const start = async () => new URL((await (await post(`${s.url}/api/google/start`, {})).json()).url);
    const back = (u) => fetch(`${s.url}/?state=${u.searchParams.get('state')}&code=c`, { redirect: 'manual' }).then((r) => decodeURIComponent(r.headers.get('location')));
    let u = await start(); assert.equal(u.searchParams.get('code_challenge_method'), 'S256'); s.g.scope = u.searchParams.get('scope');
    s.g.identity = { sub: '1', email: 'x@gmail.com' }; assert.match(await back(u), /Workspace/); assert.match(await back(u), /פגה/);
    s.g.identity = { sub: '1', email: 'x@firma.co.il', hd: 'firma.co.il', name: 'א' }; const full = s.g.scope; s.g.scope = 'openid'; assert.match(await back(await start()), /הרשאות/);
    s.g.scope = full; assert.equal(await back(await start()), '/');
    const st = await (await fetch(`${s.url}/api/state`)).text(); assert.match(st, /x@firma/); assert.doesNotMatch(st, /TOPSECRET|"r1"/);
  } finally { await s.close(); }
});
test('settings are checked', async () => {
  const s = await boot(); try {
    assert.equal((await post(`${s.url}/api/settings`, { members: 'לא כתובת' })).status, 400);
    assert.deepEqual((await (await post(`${s.url}/api/settings`, { members: 'A@gmail.com\nb@x.co, a@gmail.com', namesInPrivate: false })).json()).members, ['a@gmail.com', 'b@x.co']);
  } finally { await s.close(); }
});
test('either google connection can be chosen, and the browser one never in server mode', async () => {
  let paused = 0; const gmailFactory = () => ({ changesOnly: true, configured: () => false, ready: () => false, status: () => ({ available: true, connected: false }), async pause() { paused++; }, async stop() {}, async signIn() {}, finishSignIn() {} });
  const mode = async (s, h = {}) => (await (await fetch(`${s.url}/api/state`, { headers: h })).json()).google.mode;
  const s = await boot({ gmailFactory }); try {
    assert.equal(await mode(s), 'browser'); await post(`${s.url}/api/google/mode`, { mode: 'official' }); assert.equal(await mode(s), 'official'); assert.equal(paused, 1);
    assert.equal((await post(`${s.url}/api/google/mode`, { mode: 'x' })).status, 400);
  } finally { await s.close(); }
  const r = await boot({ gmailFactory, host: '0.0.0.0', password: 'long-enough-pw' }); try {
    const cookie = (await post(`${r.url}/api/login`, { password: 'long-enough-pw' })).headers.get('set-cookie').split(';')[0];
    assert.equal(await mode(r, { cookie }), 'official'); assert.equal((await post(`${r.url}/api/google/signin`, {}, { cookie })).status, 400);
  } finally { await r.close(); }
});
const window = (o = {}) => { const calls = []; return { calls, changesOnly: true, configured: () => false, ready: () => false, status: () => ({ available: true, connected: false }), async pause() {}, async stop() {}, async signIn() { calls.push('in'); }, finishSignIn() { calls.push('done'); }, ...o }; };
const fakeScreen = () => ({ joined: 0, available: () => true, file: (p) => (p === 'core/rfb.js' ? join(import.meta.dirname, 'fakes.js') : ''), join(_, socket) { this.joined++; socket.end('HTTP/1.1 101 Joined\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'); } });
const upgrade = (port, headers, path = '/screen') => new Promise((ok) => { const r = request({ port, host: '127.0.0.1', path, headers: { connection: 'Upgrade', upgrade: 'websocket', ...headers } }); r.on('upgrade', (x) => { x.destroy(); ok(true); }); r.on('response', () => ok(false)); r.on('error', () => ok(false)); r.end(); });
test('a server with a virtual screen offers the browser connection, and only a signed-in visitor sees the screen', async () => {
  const g = window(), screen = fakeScreen(), s = await boot({ gmailFactory: () => g, screen, host: '0.0.0.0', password: 'long-enough-pw' }); try {
    const cookie = (await post(`${s.url}/api/login`, { password: 'long-enough-pw' })).headers.get('set-cookie').split(';')[0], origin = s.url;
    const st = (await (await fetch(`${s.url}/api/state`, { headers: { cookie } })).json()).google; assert.equal(st.mode, 'browser'); assert.equal(st.screen, true);
    assert.equal((await post(`${s.url}/api/google/signin`, {}, { cookie })).status, 200); assert.deepEqual(g.calls, ['in']);
    assert.equal(await upgrade(s.port, { origin }), false); assert.equal(await upgrade(s.port, { cookie }), false); assert.equal(await upgrade(s.port, { cookie, origin: 'https://evil.example' }), false); assert.equal(await upgrade(s.port, { cookie, origin }, '/other'), false);
    assert.equal(screen.joined, 0); assert.equal(await upgrade(s.port, { cookie, origin }), true); assert.equal(screen.joined, 1);
    assert.equal((await fetch(`${s.url}/viewer/core/rfb.js`)).status, 404); assert.equal((await fetch(`${s.url}/viewer/core/rfb.js`, { headers: { cookie } })).status, 200); assert.equal((await fetch(`${s.url}/viewer/..%2f..%2fetc/passwd`, { headers: { cookie } })).status, 404);
  } finally { await s.close(); }
});
test('the first visitor of a new server chooses the password, once, and it survives a restart', async () => {
  const dir = data(), o = { host: '0.0.0.0', setup: true, data: dir, gmailFactory: () => window(), screen: fakeScreen() };
  let s = await boot(o); try {
    const r = await fetch(`${s.url}/api/state`); assert.equal(r.status, 401); assert.equal((await r.json()).setup, true);
    assert.equal((await post(`${s.url}/api/login`, { password: '' })).status, 401); assert.equal((await post(`${s.url}/api/setup`, { password: 'short' })).status, 400);
    const cookie = (await post(`${s.url}/api/setup`, { password: 'my-own-password' })).headers.get('set-cookie').split(';')[0]; assert.equal((await fetch(`${s.url}/api/state`, { headers: { cookie } })).status, 200);
    assert.equal((await post(`${s.url}/api/setup`, { password: 'someone-else-pw' })).status, 409); assert.doesNotMatch(JSON.stringify(s.db.get('admin')), /my-own/);
  } finally { await s.close(); }
  s = await boot(o); try {
    assert.equal((await (await fetch(`${s.url}/api/state`)).json()).setup, false); assert.equal((await post(`${s.url}/api/login`, { password: 'wrong-password' })).status, 401); assert.equal((await post(`${s.url}/api/login`, { password: 'my-own-password' })).status, 200);
  } finally { await s.close(); }
});
test('the program starts also through a shortcut to its folder, as it is installed on a server', async () => {
  const dir = data(), link = join(dir, 'current'); symlinkSync(join(import.meta.dirname, '..'), link, 'junction');
  const p = spawn(process.execPath, ['--no-warnings', join(link, 'src/server.js')], { stdio: 'ignore', env: { ...process.env, PORT: '4797', DATA_DIR: join(dir, 'd'), OPEN_BROWSER: '' } }), end = once(p, 'exit');
  try { let ok = false; for (let i = 0; i < 40 && !ok; i++) { await new Promise((r) => { setTimeout(r, 150); }); ok = await fetch('http://127.0.0.1:4797/health').then((r) => r.ok, () => false); } assert.equal(ok, true); } finally { p.kill(); await end; }
});

test('an export is described first, passes only after a yes, skips what is already there, and is then deleted', async () => {
  const dir = data(), s = await boot({ data: dir }), G = '1@g.us', now = Date.now(), up = (b, wa = G, h = {}) => fetch(`${s.url}/api/chats/export?wa=${encodeURIComponent(wa)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...h }, body: b }), left = () => readdirSync(join(dir, 'imports')).length;
  try {
    s.db.set('g_client', { id: 'c', secret: 's' }); s.db.set('g_token', 'r'); s.db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'א' });
    await s.bridge.fromWhatsApp({ ids: [G], id: 'LIVE', fromMe: false, authors: ['9@lid'], author: 'דנה', isGroup: true, chatName: 'משפחה', at: now, raw: { key: { id: 'LIVE', remoteJid: G }, message: { conversation: 'כבר עבר' } } }); await s.bridge.idle(); assert.equal(s.g.messages.length, 1);
    const when = new Date(now).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    const file = zip([['_chat.txt', `12.3.2026, 14:05 - דנה: כבר עבר\n12.3.2026, 14:06 - יוסי: IMG-20260312-WA0001.jpg (קובץ מצורף)\nכיתוב\n${when} - דנה: כבר עבר`], ['IMG-20260312-WA0001.jpg', 'pic']]);
    assert.equal((await up(file, G, { origin: 'https://evil.example' })).status, 403); assert.equal((await up(file, '7@g.us')).status, 404); assert.equal((await up('סתם טקסט ארוך בלי הודעות')).status, 400); assert.equal(left(), 0);
    let j = await (await up(file)).json(); assert.deepEqual([j.name, j.count, j.known, j.media, j.authors], ['משפחה', 2, 1, 1, ['דנה', 'יוסי']]); assert.equal(left(), 1); await post(`${s.url}/api/chats/import`, { file: j.file, go: false }); assert.equal(left(), 0); assert.equal(s.g.messages.length, 1);
    j = await (await up(file)).json(); assert.deepEqual(await (await post(`${s.url}/api/chats/import`, { file: j.file, go: true })).json(), { count: 2 }); assert.equal((await post(`${s.url}/api/chats/import`, { file: j.file, go: true })).status, 400); await s.bridge.idle();
    assert.deepEqual(s.g.messages.slice(1).map((m) => m.text), ['⏪ 2 הודעות קודמות מוואטסאפ, מהישנה לחדשה', '*דנה · 12.3.2026, 14:05*\nכבר עבר', '*יוסי · 12.3.2026, 14:06*\nכיתוב', '⏩ סוף ההודעות הקודמות']); assert.equal([...s.g.media.values()][0].buf.toString(), 'pic');
    j = await (await up(file)).json(); assert.equal(j.count, 0); await post(`${s.url}/api/chats/import`, { file: j.file, go: false });
  } finally { await s.close(); }
  const again = await boot({ data: dir }); try { assert.equal(left(), 0); } finally { await again.close(); }
});
test('mail from the screen: the box is checked before it is saved, its password never comes back, and people are joined to a chat', async () => {
  const { fakeMail } = await import('./fakes.js'); const { readMail } = await import('../src/mail.js');
  const dir = data(), s = await boot({ data: dir, mailEvery: 3_600_000 }), m = await fakeMail(), G = '1@g.us', json = async (r) => ({ status: r.status, ...(await r.json()) });
  try {
    s.db.set('g_client', { id: 'c', secret: 's' }); s.db.set('g_token', 'r'); s.db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'א' });
    await s.bridge.fromWhatsApp({ ids: [G], id: 'LIVE', fromMe: false, authors: ['9@lid'], author: 'דנה', isGroup: true, chatName: 'משפחה', at: Date.now(), raw: { key: { id: 'LIVE', remoteJid: G }, message: { conversation: 'שלום' } } }); await s.bridge.idle();
    assert.equal((await json(await fetch(`${s.url}/api/state`))).mail, null);
    assert.match((await json(await post(`${s.url}/api/chats/mail`, { wa: G, email: 'guest@example.test', name: 'משה' }))).error, /קודם מגדירים/);
    const wrong = await json(await post(`${s.url}/api/mail`, { ...m.settings, pass: 'nope' })); assert.equal(wrong.status, 400); assert.match(wrong.error, /סיסמת אפליקציה/);
    assert.equal((await json(await post(`${s.url}/api/mail`, { ...m.settings, smtpHost: 'mail.example.test', imapHost: 'mail.example.test;rm' }))).status, 400, 'an open connection is only for a server on this computer, and a server name is only a name');
    const saved = await json(await post(`${s.url}/api/mail`, m.settings)); assert.equal(saved.status, 200); assert.equal(saved.user, m.user);
    const state = await (await fetch(`${s.url}/api/state`)).text(); assert.doesNotMatch(state, /app-pass-1/); assert.equal(JSON.parse(state).mail.user, m.user);
    assert.equal((await json(await post(`${s.url}/api/chats/mail`, { wa: G, email: 'bad address', name: 'משה' }))).status, 400);
    assert.equal((await post(`${s.url}/api/chats/mail`, { wa: G, email: 'guest@example.test', name: 'משה', history: true })).status, 200); await s.bridge.idle();
    assert.deepEqual((await (await fetch(`${s.url}/api/chats`)).json())[0].mail, [{ email: 'guest@example.test', name: 'משה' }]);
    const letters = m.sent.map((x) => readMail(x.raw)); assert.equal(letters.length, 2); assert.match(letters[1].text, /\nשלום$/);
    m.arrive(`From: guest@example.test\nIn-Reply-To: <${letters[0].id}>\nContent-Type: multipart/mixed; boundary=b\n\n--b\nContent-Type: text/plain; charset=utf-8\n\nתשובה מהמייל\n--b\nContent-Type: image/png; name="p.png"\nContent-Disposition: attachment; filename="p.png"\nContent-Transfer-Encoding: base64\n\n${Buffer.from('png-bytes').toString('base64')}\n--b--\n`);
    await s.readMailbox(); await s.bridge.idle(); assert.equal(s.g.messages.at(-1).text, '*משה · מייל*\nתשובה מהמייל'); assert.equal(readdirSync(join(dir, 'mailfiles')).length, 1);
    assert.equal((await post(`${s.url}/api/chats/mail/history`, { wa: G, email: 'nobody@example.test' })).status, 400);
    assert.equal((await post(`${s.url}/api/chats/mail/remove`, { wa: G, email: 'guest@example.test' })).status, 200); assert.deepEqual((await (await fetch(`${s.url}/api/chats`)).json())[0].mail, []);
    assert.equal((await post(`${s.url}/api/mail/forget`, {})).status, 200); assert.equal((await json(await fetch(`${s.url}/api/state`))).mail, null);
  } finally { await s.close(); await m.close(); }
});
test('a new group by its name from the screen needs a name and the regular phone, and then opens with its space', async () => {
  const wa = fakeWa(); wa.numbers = ['972507777777'];
  const s = await boot({ waFactory: () => wa }), j = async (b) => { const r = await post(`${s.url}/api/chats/open`, b); return { status: r.status, ...(await r.json()) }; };
  try {
    s.db.set('g_client', { id: 'c', secret: 's' }); s.db.set('g_token', 'r'); s.db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'א' });
    const none = await j({ newGroup: ' ' }); assert.equal(none.status, 400); assert.match(none.error, /חסר שם/); assert.match((await j({ newGroup: 'צוות' })).error, /המספר הרגיל/); assert.equal(wa.opened, undefined);
    assert.equal((await post(`${s.url}/api/settings`, { relayPhone: '050-7777777' })).status, 200);
    const made = await j({ newGroup: 'צוות' }); assert.equal(made.status, 200); assert.equal(made.name, 'צוות'); assert.deepEqual(wa.opened, [{ name: 'צוות', phone: '972507777777' }]);
    const chats = await (await fetch(`${s.url}/api/chats`)).json(); assert.equal(chats.length, 1); assert.equal(chats[0].name, 'צוות'); assert.ok(chats[0].uri);
  } finally { await s.close(); }
});
test('of an export only the chosen days, writers and kinds go in, and a file that carries the name of another chat is asked about and can be turned to that chat', async () => {
  const s = await boot(), A = '1@g.us', B = '2@g.us', up = (b, wa, name) => fetch(`${s.url}/api/chats/export?wa=${encodeURIComponent(wa)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...(name ? { 'x-export-name': encodeURIComponent(name) } : {}) }, body: b }).then((r) => r.json());
  const live = (wa, chatName, id) => s.bridge.fromWhatsApp({ ids: [wa], id, fromMe: false, authors: ['9@lid'], author: 'דנה', isGroup: true, chatName, at: Date.now(), raw: { key: { id, remoteJid: wa }, message: { conversation: 'שלום' } } });
  try {
    s.db.set('g_client', { id: 'c', secret: 's' }); s.db.set('g_token', 'r'); s.db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'א' });
    await live(A, 'משפחה', 'L1'); await live(B, 'צוות עבודה 🤖', 'L2'); await s.bridge.idle();
    const text = '10.3.2026, 09:00 - דנה: ראשונה\n11.3.2026, 09:00 - יוסי: שנייה\n11.3.2026, 09:05 - יוסי: IMG-20260311-WA0001.jpg (קובץ מצורף)\n12.3.2026, 09:00 - רות: שלישית', file = zip([["צ'אט WhatsApp עם צוות עבודה.txt", text], ['IMG-20260311-WA0001.jpg', 'pic']]);
    let j = await up(file, A); assert.equal(j.other, 'צוות עבודה'); assert.deepEqual(j.match, { wa: B, name: 'צוות עבודה 🤖' }); assert.deepEqual(j.authors, ['דנה', 'יוסי', 'רות']); assert.deepEqual(j.rows.map((r) => r.slice(1)), [[0, 0], [1, 0], [1, 1], [2, 0]]);
    j = await (await post(`${s.url}/api/chats/aim`, { file: j.file, wa: B })).json(); assert.equal(j.name, 'צוות עבודה 🤖'); assert.equal(j.other, undefined); assert.equal(j.count, 4);
    const day = (d) => new Date(2026, 2, d).getTime(), before = s.g.messages.length;
    assert.deepEqual(await (await post(`${s.url}/api/chats/import`, { file: j.file, go: true, pick: { from: day(11), to: day(13), authors: ['יוסי', 'רות'], text: true, files: false } })).json(), { count: 2 }); await s.bridge.idle();
    const into = s.db.one('SELECT space FROM links WHERE wa=?', B).space; assert.deepEqual(s.g.messages.slice(before).map((m) => [String(m.name).startsWith(`${into}/messages/`), m.text.split('\n').pop()]), [[true, '⏪ 2 הודעות קודמות מוואטסאפ, מהישנה לחדשה'], [true, 'שנייה'], [true, 'שלישית'], [true, '⏩ סוף ההודעות הקודמות']]);
    j = await up(file, B, 'WhatsApp Chat with Someone Else.zip'); assert.equal(j.other, undefined, 'part of it is already here, so it is this chat'); assert.equal(j.count, 2); assert.equal(j.known, 2);
    assert.deepEqual(await (await post(`${s.url}/api/chats/import`, { file: j.file, go: true, pick: { authors: [] } })).json(), { count: 0 });
    const plain = Buffer.from(text); j = await up(plain, A, 'WhatsApp Chat - משפחה (2).txt'); assert.equal(j.other, undefined); await post(`${s.url}/api/chats/import`, { file: j.file, go: false });
    j = await up(plain, A, 'WhatsApp Chat - Sales.zip'); assert.equal(j.other, 'Sales'); assert.equal(j.match, undefined); await post(`${s.url}/api/chats/import`, { file: j.file, go: false });
    j = await up(plain, A, 'export.txt'); assert.equal(j.other, undefined, 'a file that says nothing about its chat is not asked about'); await post(`${s.url}/api/chats/import`, { file: j.file, go: false });
  } finally { await s.close(); }
});
test('a message whose file the export left out is not passed again when it already passed with its file', async () => {
  const s = await boot(), G = '1@g.us', at = new Date(2026, 11, 24, 1, 8).getTime(), up = (b) => fetch(`${s.url}/api/chats/export?wa=${encodeURIComponent(G)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: b }).then((r) => r.json());
  try {
    s.db.set('g_client', { id: 'c', secret: 's' }); s.db.set('g_token', 'r'); s.db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'א' });
    await s.bridge.fromWhatsApp({ ids: [G], id: 'L1', fromMe: false, authors: ['9@lid'], author: 'דנה', isGroup: true, chatName: 'משפחה', at, raw: { key: { id: 'L1', remoteJid: G }, message: { conversation: 'כיתוב לסרטון' } } }); await s.bridge.idle();
    const space = s.db.one('SELECT space FROM links WHERE wa=?', G).space; s.db.run('UPDATE map SET at=? WHERE wa=?', at, G); s.db.run('INSERT INTO map VALUES(?,?,?,?,?,?,?,?,?)', `${space}/messages/v`, G, 'V1', 0, '[]', 'סרטון', '', 0, at + 60_000);
    const j = await up(Buffer.from('24.12.2026, 01:08 - דנה: <המדיה לא נכללה>\nכיתוב לסרטון\n24.12.2026, 01:09 - דנה: <המדיה לא נכללה>\n24.12.2026, 01:10 - דנה: <המדיה לא נכללה>\n24.12.2026, 01:11 - דנה: חדשה'));
    assert.equal(j.count, 2, 'the caption and one file are known; a second file of that time and the new message are not'); assert.equal(j.known, 2); await post(`${s.url}/api/chats/import`, { file: j.file, go: false });
  } finally { await s.close(); }
});
test('the open door serves the messages screen alone, and limits wrong passwords for each visitor and for all of them', async () => {
  const s = await boot({ host: '0.0.0.0', password: 'long-enough-pw', appPort: 0 }), door = `http://127.0.0.1:${s.appPort}`, from = (ip) => ({ 'x-forwarded-for': ip });
  try {
    assert.ok(s.appPort && s.appPort !== s.port);
    const home = await fetch(`${door}/`, { redirect: 'manual' }); assert.equal(home.status, 302); assert.equal(home.headers.get('location'), '/m');
    for (const p of ['/m', '/m.js', '/m.css', '/sw.js', '/manifest.json', '/icon-192.png', '/health']) assert.equal((await fetch(door + p)).status, 200, p);
    for (const p of ['/app.js', '/style.css', '/screen.html', '/api/state', '/api/settings', '/api/log', '/api/chats']) assert.equal((await fetch(door + p)).status, 404, p);
    assert.equal((await post(`${door}/api/settings`, { active: false })).status, 404); assert.equal((await post(`${door}/api/setup`, { password: 'another-long-one' })).status, 404); assert.equal((await fetch(`${door}/api/app/chats`)).status, 401);
    for (let i = 0; i < 5; i++) assert.equal((await post(`${door}/api/login`, { password: 'x' }, from('203.0.113.5'))).status, 401);
    assert.equal((await post(`${door}/api/login`, { password: 'long-enough-pw' }, from('203.0.113.5'))).status, 429, 'this visitor waits a minute');
    const ok = await post(`${door}/api/login`, { password: 'long-enough-pw' }, from('203.0.113.6')); assert.equal(ok.status, 200); const cookie = ok.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(`${door}/api/app/chats`, { headers: { cookie } })).status, 200); assert.equal((await fetch(`${door}/api/settings`, { headers: { cookie } })).status, 404, 'also not for who is signed in');
    for (let i = 0; i < 25; i++) assert.equal((await post(`${door}/api/login`, { password: 'x' }, from(`198.51.100.${i}`))).status, 401);
    assert.equal((await post(`${door}/api/login`, { password: 'long-enough-pw' }, from('198.51.100.200'))).status, 429, 'after thirty wrong ones the door is locked for all');
    assert.equal((await fetch(`${door}/api/app/chats`, { headers: { cookie } })).status, 200, 'who is inside stays inside'); assert.equal((await post(`${s.url}/api/login`, { password: 'long-enough-pw' })).status, 200, 'the door at home is not locked');
  } finally { await s.close(); }
});
test('a conversation by mail in the messages screen: a letter comes in, an answer leaves in its thread, and a new one starts with its subject', async () => {
  const sent = [], inbox = [], box = { user: 'bridge@example.com' };
  const mailFactory = () => ({ configured: () => true, status: () => box, idle: async () => {}, send: async (m) => { if (m.to.startsWith('bad@')) throw new Error('שרת המייל סירב'); sent.push(m); }, poll: async (take) => { let n = 0; while (inbox.length) if (await take(inbox.shift())) n++; return n; } });
  const s = await boot({ mailFactory }), get = async (p) => (await fetch(`${s.url}/api/${p}`)).json(), send = async (b) => { const r = await post(`${s.url}/api/app/send`, b); return { status: r.status, ...(await r.json()) }; };
  try {
    inbox.push({ from: 'bridge@example.com', subject: 'לעצמי', id: 'self@example.com', refs: [], text: 'לא נכנס', files: [] }, { from: 'dana@example.com', fromName: 'דנה', subject: 'הצעת מחיר', id: 'a1@example.com', refs: [], text: 'שלום', files: [] }); await s.readMailbox();
    let r = await get('app/chats'); assert.equal(r.mail, 'bridge@example.com'); assert.deepEqual(r.chats.map((c) => [c.wa, c.name, c.unread]), [['mail:dana@example.com', 'דנה', 1]]);
    assert.equal((await send({ wa: 'mail:dana@example.com', text: ' ' })).error, 'אין מה לשלוח'); assert.equal((await send({ wa: 'mail:nobody@example.com', text: 'x' })).error, 'השיחה לא נמצאה');
    const first = (await get('app/messages?wa=mail%3Adana%40example.com'))[0]; assert.equal((await send({ wa: 'mail:dana@example.com', text: 'תשובה שלי', quote: first.key })).status, 200);
    assert.deepEqual([sent[0].to, sent[0].subject, sent[0].refs, sent[0].text], ['dana@example.com', 'Re: הצעת מחיר', ['a1@example.com'], '> *הצעת מחיר* שלום\n\nתשובה שלי']); assert.match(sent[0].id, /^kma\.[0-9a-f]{24}$/);
    assert.deepEqual((await get('app/messages?wa=mail%3Adana%40example.com')).map((m) => [m.text, m.mine]), [['*הצעת מחיר*\nשלום', false], ['תשובה שלי', true]]); assert.equal((await get('app/chats')).chats[0].unread, 0);
    assert.equal((await post(`${s.url}/api/app/react`, { wa: 'mail:dana@example.com', key: first.key, text: '👍' })).status, 400);
    assert.equal((await post(`${s.url}/api/app/mail`, { to: 'not an address' })).status, 400); assert.equal((await post(`${s.url}/api/app/mail`, { to: 'bridge@example.com' })).status, 400);
    r = await (await post(`${s.url}/api/app/mail`, { to: ' Yossi@Example.com ', subject: 'פגישה' })).json(); assert.equal(r.wa, 'mail:yossi@example.com'); await send({ wa: r.wa, text: 'מתי נוח?' });
    assert.deepEqual([sent[1].to, sent[1].subject, sent[1].refs], ['yossi@example.com', 'פגישה', []]); assert.equal((await get('app/messages?wa=mail%3Ayossi%40example.com'))[0].text, '*פגישה*\nמתי נוח?');
    await send({ wa: r.wa, text: 'ועוד שאלה' }); assert.deepEqual([sent[2].subject, sent[2].refs], ['Re: פגישה', [sent[1].id]]);
    await post(`${s.url}/api/app/mail`, { to: 'bad@example.com', subject: 'x' }); const no = await send({ wa: 'mail:bad@example.com', text: 'לא יוצא' }); assert.equal(no.status, 400); assert.equal(no.error, 'שרת המייל סירב'); assert.equal((await get('app/messages?wa=mail%3Abad%40example.com')).length, 0, 'what did not leave is not shown as sent');
  } finally { await s.close(); }
});
test('the Android app: its owner uploads it, anyone fetches it and its mark at both doors, and what is not an app is refused', async () => {
  const s = await boot({ host: '0.0.0.0', password: 'long-enough-pw', appPort: 0 }), door = `http://127.0.0.1:${s.appPort}`;
  const links = [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'il.kutis.chatbridge', sha256_cert_fingerprints: ['AA:BB'] } }];
  const apk = zip([['AndroidManifest.xml', 'x'], ['classes.dex', 'dex'], ['assets/assetlinks.json', JSON.stringify(links)]]);
  const up = (body, cookie, at = s.url) => fetch(`${at}/api/phoneapp`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...(cookie ? { cookie } : {}) }, body });
  try {
    for (const u of [s.url, door]) { assert.equal((await fetch(`${u}/app.apk`)).status, 404); assert.equal((await fetch(`${u}/.well-known/assetlinks.json`)).status, 404); assert.equal((await (await fetch(`${u}/health`)).json()).app, false); }
    assert.equal((await up(apk)).status, 401);
    const cookie = (await post(`${s.url}/api/login`, { password: 'long-enough-pw' })).headers.get('set-cookie').split(';')[0];
    assert.equal((await up(apk, cookie, door)).status, 404, 'not through the open door');
    const bad = await up(zip([['notes.txt', 'x']]), cookie); assert.equal(bad.status, 400); assert.match((await bad.json()).error, /APK/); assert.equal((await up(Buffer.from('not a zip at all, only some text'), cookie)).status, 400);
    assert.equal((await fetch(`${s.url}/app.apk`)).status, 404, 'a refused file leaves nothing behind');
    const ok = await up(apk, cookie); assert.equal(ok.status, 200); const told = await ok.json(); assert.deepEqual([told.size, told.links], [apk.length, true]);
    for (const u of [s.url, door]) {
      const f = await fetch(`${u}/app.apk`); assert.equal(f.status, 200); assert.equal(f.headers.get('content-type'), 'application/vnd.android.package-archive'); assert.deepEqual(Buffer.from(await f.arrayBuffer()), apk);
      assert.deepEqual(await (await fetch(`${u}/.well-known/assetlinks.json`)).json(), links); assert.equal((await (await fetch(`${u}/health`)).json()).app, true);
    }
    assert.equal((await (await fetch(`${s.url}/api/state`, { headers: { cookie } })).json()).phoneApp.size, apk.length);
    const bare = zip([['AndroidManifest.xml', 'x'], ['classes.dex', 'dex']]); assert.equal((await (await up(bare, cookie)).json()).links, false); // an app without the mark takes the old mark away
    assert.equal((await fetch(`${door}/.well-known/assetlinks.json`)).status, 404); assert.equal((await fetch(`${door}/app.apk`)).status, 200);
    assert.equal((await post(`${s.url}/api/phoneapp/remove`, {}, { cookie })).status, 200); assert.equal((await fetch(`${door}/app.apk`)).status, 404);
  } finally { await s.close(); }
});
