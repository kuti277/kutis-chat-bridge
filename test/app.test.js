import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { createGoogle } from '../src/google.js';
import { createBridge } from '../src/bridge.js';
import { createApp } from '../src/app.js';
import { startServer } from '../src/server.js';
import { fakeGoogle, fakeWa } from './fakes.js';

const GROUP = '12036@g.us';
/** A browser that asked for notifications: its address and keys, and a way to open what was sent to it. */
function phone(host = 'fcm.googleapis.com') {
  const ecdh = createECDH('prime256v1'), pub = ecdh.generateKeys(), auth = randomBytes(16);
  return {
    sub: { endpoint: `https://${host}/fcm/send/abc`, keys: { p256dh: pub.toString('base64url'), auth: auth.toString('base64url') } },
    open(body) {
      const salt = body.subarray(0, 16), n = body[20], theirs = body.subarray(21, 21 + n), sealed = body.subarray(21 + n);
      const ikm = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(theirs), auth, Buffer.concat([Buffer.from('WebPush: info\0'), pub, theirs]), 32));
      const key = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)), nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
      const d = createDecipheriv('aes-128-gcm', key, nonce); d.setAuthTag(sealed.subarray(-16)); const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
      return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
    },
  };
}
function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'kcb-app-')), db = openDb(':memory:'), g = fakeGoogle(), wa = fakeWa(), pushed = []; let n = 0, k = 0, answer = 201;
  db.set('g_client', { id: 'c', secret: 's' }); db.set('g_token', 'r'); db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'אני בגוגל' });
  const settings = { active: true, groups: true, privateChats: true, namesInPrivate: true, history: false, myName: '', members: [] };
  const app = createApp({ db, dir: join(dir, 'app'), send: async (url, init) => { pushed.push({ url, ...init }); return { status: answer }; } });
  const bridge = createBridge({ db, wa, gc: createGoogle({ db, fetch: g.fetch, gap: 0 }), settings: () => settings, pause: 0, hear: (l, e) => app.hear(l, e), keep: (buf) => { const p = join(dir, `f${++k}`); writeFileSync(p, buf); return p; } });
  wa.people = [{ id: '777@lid', names: ['יוסי לוי'] }];
  const r = { db, g, wa, app, bridge, dir, pushed, settings, refuse: (s) => { answer = s; } };
  r.settle = async () => { for (let i = 0; i < 3; i++) { await bridge.tick(); await bridge.idle(); await app.idle(); } };
  r.from = (message, more = {}) => { const id = more.id || `W${++n}`; return bridge.fromWhatsApp({ ids: [GROUP], id, fromMe: false, authors: ['777@lid'], author: 'יוסי לוי', isGroup: true, chatName: 'משפחה', at: Date.now(), ...more, raw: { key: { id, remoteJid: GROUP }, message } }); };
  r.link = () => db.one('SELECT * FROM links WHERE wa=?', GROUP);
  r.end = () => { db.close(); rmSync(dir, { recursive: true, force: true }); };
  return r;
}
const errors = (r) => r.db.all("SELECT what, detail FROM log WHERE level='error'").map((x) => `${x.what}: ${x.detail}`);

test('what passes in a chat is kept for the messages screen: both sides, files, corrections, reactions and deletions', async () => {
  const r = rig();
  try {
    await r.from({ conversation: 'ראשונה' }); r.wa.files.set('PIC', Buffer.from('jpeg-bytes')); await r.from({ imageMessage: { mimetype: 'image/jpeg', fileLength: 10, caption: 'תראו' } }, { id: 'PIC' }); await r.settle();
    r.g.say('spaces/S1', { text: 'אני בדרך' }); await r.settle();
    let list = r.app.messages(GROUP);
    assert.deepEqual(list.map((m) => [m.mine, m.author, m.text]), [[false, 'יוסי לוי', 'ראשונה'], [false, 'יוסי לוי', 'תראו'], [false, 'דנה כהן', 'אני בדרך']]);
    assert.deepEqual(list[1].file, { name: list[1].file.name, mime: 'image/jpeg', size: 10, here: true, shown: true }); assert.equal(r.app.file(list[1].id).size, 10); assert.equal(r.app.file(999), null);
    const [c] = r.app.chats(); assert.deepEqual([c.name, c.group, c.unread, c.last], ['משפחה', true, 3, 'דנה כהן: אני בדרך']);
    r.app.seen(GROUP); assert.equal(r.app.chats()[0].unread, 0);

    const key = { remoteJid: GROUP, id: 'W1' }; await r.from({ protocolMessage: { type: 14, key, editedMessage: { conversation: 'ראשונה, מתוקנת' } } }); await r.from({ reactionMessage: { key, text: '👍' } }); await r.settle();
    list = r.app.messages(GROUP); assert.equal(list[0].text, 'ראשונה, מתוקנת'); assert.equal(list[0].edited, true); assert.deepEqual(list[0].reacts, [{ text: '👍', name: 'יוסי לוי' }]); assert.equal(list.length, 3, 'a correction and a reaction are not messages of their own');
    await r.from({ reactionMessage: { key, text: '' } }); await r.settle(); assert.deepEqual(r.app.messages(GROUP)[0].reacts, []);
    await r.from({ protocolMessage: { type: 0, key: { remoteJid: GROUP, id: 'PIC' } } }); await r.settle();
    assert.deepEqual(r.app.messages(GROUP).map((m) => m.text), ['ראשונה, מתוקנת', 'אני בדרך']); assert.deepEqual(readdirSync(join(r.dir, 'app')), [], 'the file of a deleted message goes too');
    assert.equal(r.app.messages(GROUP, { at: list[2].at, id: list[2].id }).length, 1, 'paging back gives what is before');
    assert.deepEqual(errors(r), []);
  } finally { r.end(); }
});

test('a new message reaches every phone that asked, sealed for it alone; the owner\'s own words and old messages do not ring', async () => {
  const r = rig(), p = phone();
  try {
    assert.throws(() => r.app.subscribe({ endpoint: 'https://10.0.0.5/x', keys: p.sub.keys }), /לא מוכרת/); assert.throws(() => r.app.subscribe({ endpoint: 'http://fcm.googleapis.com/x', keys: p.sub.keys }), /לא מוכרת/);
    assert.throws(() => r.app.subscribe({ endpoint: p.sub.endpoint, keys: { p256dh: 'AAAA', auth: 'AAAA' } }), /מפתחות/); assert.throws(() => r.app.subscribe({ endpoint: 'nonsense' }), /לא תקינה/);
    r.app.subscribe(p.sub); r.app.subscribe(p.sub); assert.equal(r.app.phones(), 1);
    await r.from({ conversation: 'מי בא היום?' }); await r.settle();
    assert.equal(r.pushed.length, 1); const [sent] = r.pushed; assert.equal(sent.url, p.sub.endpoint); assert.equal(sent.headers['content-encoding'], 'aes128gcm');
    assert.deepEqual(p.open(sent.body), { title: 'משפחה', body: 'יוסי לוי: מי בא היום?', wa: GROUP }); assert.ok(!sent.body.includes('משפחה'), 'nothing readable on the way');
    const [, t, k] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(sent.headers.authorization), [h, c, s] = t.split('.'), claims = JSON.parse(Buffer.from(c, 'base64url')), raw = Buffer.from(k, 'base64url');
    assert.equal(k, r.app.pushKey()); assert.equal(claims.aud, 'https://fcm.googleapis.com'); assert.ok(claims.exp * 1000 > Date.now() && claims.exp * 1000 < Date.now() + 24 * 3600_000);
    assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), { key: createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), 'signed with the key the page was given');

    await r.from({ conversation: 'מהטלפון שלי' }, { fromMe: true, authors: [], author: '' }); await r.settle(); assert.equal(r.pushed.length, 1, 'what the owner wrote does not ring');
    r.refuse(410); await r.from({ conversation: 'עוד אחת' }); await r.settle(); assert.equal(r.pushed.length, 2); assert.equal(r.app.phones(), 0, 'a phone that is gone is forgotten');
    assert.deepEqual(errors(r), []);
  } finally { r.end(); }
});

test('words written in the messages screen go out to WhatsApp and to Chat as the owner\'s, once, with a quote, a file and a reaction', async () => {
  const r = rig();
  try {
    await r.from({ conversation: 'מי בא היום?' }); await r.settle(); const before = r.wa.sent.length, posted = r.g.messages.length;
    assert.throws(() => r.bridge.write('none@g.us', { text: 'x' }), /לא נמצאה/); assert.throws(() => r.bridge.write(GROUP, { text: '  ' }), /אין מה לשלוח/);
    const l = r.link(), key = r.bridge.write(GROUP, { text: 'אני בא @יוסי לוי', quote: 'W1' }); r.app.wrote(l, key, { author: 'קותיס', text: 'אני בא @יוסי לוי', quote: 'W1' });
    assert.deepEqual(r.app.messages(GROUP).at(-1).quote, { author: 'יוסי לוי', text: 'מי בא היום?' }, 'shown at once, before it left');
    await r.settle();
    const out = r.wa.sent.slice(before); assert.equal(out.length, 1); assert.equal(out[0].jid, GROUP); assert.equal(out[0].content.text, '*קותיס*\nאני בא @777'); assert.deepEqual(out[0].content.mentions, ['777@lid']);
    assert.equal(out[0].quoted.key.id, 'W1'); assert.equal(out[0].quoted.key.participant, '777@lid'); assert.equal(out[0].id, key, 'the id the screen was told is the id in WhatsApp');
    const chat = r.g.messages.slice(posted); assert.equal(chat.length, 1); assert.match(chat[0].text, /קותיס/); assert.match(chat[0].text, /אני בא/);
    const mine = r.app.messages(GROUP).filter((m) => m.mine); assert.equal(mine.length, 1, 'the echo from Chat does not make a second message'); assert.equal(mine[0].key, key); assert.equal(r.app.chats()[0].unread, 0);

    const kept = r.app.keep(Buffer.from('%PDF-1.4 small')), k2 = r.bridge.write(GROUP, { files: [{ path: kept.path, mime: 'application/pdf', name: 'קבלה.pdf', size: 14 }] }); r.app.wrote(l, k2, { author: 'קותיס', text: '', files: [{ ...kept, mime: 'application/pdf', name: 'קבלה.pdf', size: 14 }] }); await r.settle();
    const doc = r.wa.sent.at(-1); assert.equal(doc.content.fileName, 'קבלה.pdf'); assert.equal(doc.content.document.toString(), '%PDF-1.4 small');
    const shown = r.app.messages(GROUP).at(-1); assert.deepEqual([shown.mine, shown.file.name, shown.file.here, shown.file.shown], [true, 'קבלה.pdf', true, false]); assert.equal(r.app.messages(GROUP).length, 3);

    await r.bridge.react(GROUP, 'W1', '🙏'); const re = r.wa.sent.at(-1).content.react; assert.equal(re.text, '🙏'); assert.equal(re.key.id, 'W1'); assert.equal(re.key.participant, '777@lid');
    assert.deepEqual(r.app.messages(GROUP)[0].reacts, [{ text: '🙏', name: 'קותיס' }]); await assert.rejects(r.bridge.react(GROUP, 'nothing', '👍'), /אי אפשר להגיב/);
    assert.deepEqual(errors(r), []);
  } finally { r.end(); }
});

test('the phone app asks what came since the message it knows: not the owner\'s words, not old messages, not what was read', async () => {
  const r = rig();
  try {
    assert.deepEqual(r.app.alerts(), { last: 0, alerts: [] });
    await r.from({ conversation: 'ראשונה' }); await r.settle();
    const a = r.app.alerts(0); assert.deepEqual(a.alerts.map((x) => [x.wa, x.title, x.body]), [[GROUP, 'משפחה', 'יוסי לוי: ראשונה']]); assert.equal(a.last, a.alerts[0].id);
    assert.deepEqual(r.app.alerts(), { last: a.last, alerts: [] }, 'a phone that starts now gets nothing old'); assert.deepEqual(r.app.alerts(a.last).alerts, []); assert.deepEqual(r.app.alerts(a.last + 50), { last: a.last, alerts: [] }, 'a bridge that began anew'); assert.deepEqual(r.app.alerts('x').alerts, []);
    await r.from({ conversation: 'שלי' }, { fromMe: true }); r.app.hear(r.link(), { waId: 'OLD', author: 'יוסי לוי', text: 'ישנה', past: true }); await r.from({ conversation: 'שנייה' }); await r.settle();
    assert.deepEqual(r.app.alerts(a.last).alerts.map((x) => x.body), ['יוסי לוי: שנייה']);
    r.app.seen(GROUP); assert.deepEqual(r.app.alerts(a.last).alerts, [], 'read on another screen');
  } finally { r.end(); }
});
test('the messages screen over the server: pages, chats, sending with a file, the file back in pieces, and a sign-in that survives a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kcb-test-')), boot = async (o = {}) => { const g = fakeGoogle(), s = await startServer({ port: 0, data: dir, waFactory: () => fakeWa(), googleFetch: g.fetch, mailEvery: 3_600_000, ...o }); return { ...s, g, url: `http://127.0.0.1:${s.port}` }; };
  const post = (u, b, h = {}) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) }), G = '1@g.us';
  let s = await boot();
  try {
    for (const [path, type] of [['/m', 'text/html'], ['/m.js', 'text/javascript'], ['/m.css', 'text/css'], ['/sw.js', 'text/javascript'], ['/manifest.json', 'application/manifest+json'], ['/icon-192.png', 'image/png'], ['/icon-512.png', 'image/png']]) { const res = await fetch(s.url + path); assert.equal(res.status, 200, path); assert.match(res.headers.get('content-type'), new RegExp(type.replace('+', '\\+')), path); await res.arrayBuffer(); }
    assert.match(await (await fetch(`${s.url}/m`)).text(), /קותיס מערכות תקשורת/);
    s.db.set('g_client', { id: 'c', secret: 's' }); s.db.set('g_token', 'r'); s.db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'א' });
    await s.bridge.fromWhatsApp({ ids: [G], id: 'LIVE', fromMe: false, authors: ['9@lid'], author: 'דנה', isGroup: true, chatName: 'משפחה', at: Date.now(), raw: { key: { id: 'LIVE', remoteJid: G }, message: { conversation: 'שלום' } } }); await s.bridge.idle();
    const first = await (await fetch(`${s.url}/api/app/chats`)).json(); assert.deepEqual(first.chats.map((c) => [c.wa, c.name, c.unread, c.last]), [[G, 'משפחה', 1, 'דנה: שלום']]); assert.match(first.push, /^[\w-]{87}$/);
    assert.deepEqual((await (await fetch(`${s.url}/api/app/alerts?after=0`)).json()).alerts.map((x) => [x.wa, x.title, x.body]), [[G, 'משפחה', 'דנה: שלום']]);
    assert.equal((await post(`${s.url}/api/app/seen`, { wa: G })).status, 200); assert.equal((await (await fetch(`${s.url}/api/app/chats`)).json()).chats[0].unread, 0);

    const up = await fetch(`${s.url}/api/app/upload?name=${encodeURIComponent('דף.html')}&type=text/html`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: '<script>alert(1)</script>' }); assert.equal(up.status, 200); const { token } = await up.json();
    assert.equal((await post(`${s.url}/api/app/send`, { wa: G, text: 'x', files: ['nope'] })).status, 400); assert.equal((await post(`${s.url}/api/app/send`, { wa: 'none@g.us', text: 'x' })).status, 400);
    const sent = await post(`${s.url}/api/app/send`, { wa: G, text: 'הנה הדף', files: [token], quote: 'LIVE' }); assert.equal(sent.status, 200); await s.bridge.idle(); await s.bridge.tick(); await s.bridge.idle();
    assert.equal((await post(`${s.url}/api/app/send`, { wa: G, text: 'x', files: [token] })).status, 400, 'a file is sent once');
    const list = await (await fetch(`${s.url}/api/app/messages?wa=${encodeURIComponent(G)}`)).json(); assert.deepEqual(list.map((m) => [m.mine, m.text]), [[false, 'שלום'], [true, 'הנה הדף']]); assert.equal(list[1].quote.text, 'שלום'); assert.equal(list[1].file.shown, false);
    const f = await fetch(`${s.url}/api/app/file?id=${list[1].id}`); assert.equal(f.status, 200); assert.equal(f.headers.get('content-type'), 'application/octet-stream', 'a page someone sent is saved, never opened'); assert.match(f.headers.get('content-disposition'), /^attachment/); assert.equal(f.headers.get('x-content-type-options'), 'nosniff'); assert.match(f.headers.get('content-security-policy'), /sandbox/); assert.equal(await f.text(), '<script>alert(1)</script>');
    const part = await fetch(`${s.url}/api/app/file?id=${list[1].id}`, { headers: { range: 'bytes=1-6' } }); assert.equal(part.status, 206); assert.equal(part.headers.get('content-range'), 'bytes 1-6/25'); assert.equal(await part.text(), 'script');
    assert.equal((await fetch(`${s.url}/api/app/file?id=99999`)).status, 404);
    assert.equal((await post(`${s.url}/api/app/push`, { endpoint: 'https://192.168.1.1/x', keys: {} })).status, 400);
    assert.equal((await post(`${s.url}/api/app/react`, { wa: G, key: 'LIVE', text: '👍' })).status, 200); assert.deepEqual((await (await fetch(`${s.url}/api/app/messages?wa=${encodeURIComponent(G)}`)).json())[0].reacts.map((x) => x.text), ['👍']);
    const ev = await fetch(`${s.url}/api/app/events`), reader = ev.body.getReader(); assert.match(ev.headers.get('content-type'), /text\/event-stream/); await reader.read();
    await post(`${s.url}/api/app/seen`, { wa: G }); assert.match(new TextDecoder().decode((await reader.read()).value), /"wa":"1@g\.us"/); await reader.cancel();
    await s.close();

    s = await boot({ host: '0.0.0.0', password: 'long-enough-pw' });
    assert.equal((await fetch(`${s.url}/api/app/chats`)).status, 401); assert.equal((await fetch(`${s.url}/api/app/file?id=1`)).status, 401); assert.equal((await fetch(`${s.url}/api/app/events`)).status, 401); assert.equal((await fetch(`${s.url}/m`)).status, 200);
    const cookie = (await post(`${s.url}/api/login`, { password: 'long-enough-pw' })).headers.get('set-cookie').split(';')[0]; assert.equal((await fetch(`${s.url}/api/app/chats`, { headers: { cookie } })).status, 200);
    assert.ok(!JSON.stringify(s.db.get('sessions', {})).includes(cookie.split('=')[1]), 'the ticket itself is not kept, only a hash of it');
    await s.close(); s = await boot({ host: '0.0.0.0', password: 'long-enough-pw' });
    assert.equal((await fetch(`${s.url}/api/app/chats`, { headers: { cookie } })).status, 200, 'the phone stays signed in after the nightly update'); assert.equal((await fetch(`${s.url}/api/app/chats`, { headers: { cookie: 'kbridge=other' } })).status, 401);
  } finally { await s.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
});

test('the messages screen starts with what the space already holds: both sides, at their real times, earlier ones never counted as unread', async () => {
  const r = rig(), two = Date.now() - 2 * 86_400_000;
  try {
    await r.from({ conversation: 'חיה ראשונה' }); await r.settle(); r.g.say('spaces/S1', { text: 'מהצ\'אט' }); await r.settle();
    r.settings.history = true; r.wa.past = [];
    r.wa.files.set('OLDPIC', Buffer.from('old-jpeg'));
    r.bridge.fromHistory({ ids: [GROUP], isGroup: true, chatName: 'משפחה', list: [
      { id: 'OLD1', fromMe: false, authors: ['777@lid'], author: 'יוסי לוי', at: two, raw: { key: { id: 'OLD1', remoteJid: GROUP }, message: { conversation: 'מלפני יומיים' } } },
      { id: 'OLDPIC', fromMe: true, authors: [], author: '', at: two + 60_000, raw: { key: { id: 'OLDPIC', remoteJid: GROUP, fromMe: true }, message: { imageMessage: { mimetype: 'image/jpeg', fileLength: 8, caption: 'שלי, ישנה' } } } }] });
    await r.settle(); await r.settle();
    const live = r.app.messages(GROUP); assert.deepEqual(live.map((m) => m.text), ['מלפני יומיים', 'שלי, ישנה', 'חיה ראשונה', 'מהצ\'אט'], 'earlier messages stand where their time puts them');
    assert.equal(r.app.chats()[0].unread, 2, 'only what came now is unread'); assert.equal(r.pushed.length, 0);

    // a bridge that gets the screen only now: nothing was kept, and everything is read back from the space
    r.db.run('DELETE FROM msgs'); r.db.run('UPDATE links SET filled=0, seen=0'); rmSync(join(r.dir, 'app'), { recursive: true, force: true }); mkdirSync(join(r.dir, 'app'));
    await r.settle(); await r.settle();
    const back = r.app.messages(GROUP);
    assert.deepEqual(back.map((m) => [m.mine, m.author, m.text]), [[false, 'יוסי לוי', 'מלפני יומיים'], [true, 'קותיס', 'שלי, ישנה'], [false, 'יוסי לוי', 'חיה ראשונה'], [false, 'דנה כהן', 'מהצ\'אט']]);
    assert.ok(Math.abs(back[0].at - two) < 61_000 && Math.abs(back[1].at - two - 60_000) < 61_000, 'the time is the one written next to the name, not the time it was copied');
    assert.deepEqual([back[1].file.mime, back[1].file.here, back[1].file.size], ['image/jpeg', true, 8]); assert.deepEqual(back.map((m) => m.key).slice(0, 3), ['OLD1', 'OLDPIC', 'W1'], 'known by the same ids, so answering and reacting work');
    assert.equal(r.app.chats()[0].unread, 0); assert.equal(r.app.chats()[0].last, 'דנה כהן: מהצ\'אט'); assert.equal(r.pushed.length, 0);
    await r.settle(); assert.equal(r.app.messages(GROUP).length, 4, 'and only once');
    await r.from({ conversation: 'חדשה' }); await r.settle(); assert.equal(r.app.chats()[0].unread, 1); assert.ok(r.app.messages(GROUP).some((m) => m.text === 'חדשה'));
    assert.deepEqual(errors(r), []);
  } finally { r.end(); }
});
test('a letter becomes a conversation by mail: its subject is written once, it counts as unread, and it sits among the chats by time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kcb-app-')), db = openDb(join(dir, 'b.db')), pushed = []; let t = 1_000_000;
  const app = createApp({ db, dir: join(dir, 'app'), now: () => t, send: async (url, init) => { pushed.push({ url, ...init }); return { status: 201 }; } });
  try {
    assert.equal(app.mailIn({ from: '', text: 'x' }), false);
    assert.equal(app.mailIn({ from: 'Dana@Example.com', fromName: 'דנה כהן', subject: 'הצעת מחיר', id: 'a1@example.com', refs: [], text: 'שלום', files: [{ buf: Buffer.from('pdf'), mime: 'application/pdf', name: 'a.pdf' }] }), true);
    t += 1000; assert.equal(app.mailIn({ from: 'dana@example.com', fromName: 'דנה כהן', subject: 'Re: הצעת מחיר', id: 'a2@example.com', refs: ['a1@example.com'], text: 'ועוד משהו', files: [] }), true);
    assert.equal(app.mailIn({ from: 'dana@example.com', subject: 'Re: הצעת מחיר', id: 'a2@example.com', refs: [], text: 'ועוד משהו', files: [] }), true, 'the same letter twice adds nothing');
    const [c] = app.chats(); assert.deepEqual([c.wa, c.name, c.mail, c.unread, c.last, c.group], ['mail:dana@example.com', 'דנה כהן', 'dana@example.com', 2, 'ועוד משהו', false]);
    assert.deepEqual(app.messages(c.wa).map((m) => [m.text, m.mine, m.file?.name || '']), [['*הצעת מחיר*\nשלום', false, 'a.pdf'], ['ועוד משהו', false, '']]);
    assert.deepEqual(app.mailChat(c.wa).refs, ['a1@example.com', 'a2@example.com']); assert.equal(app.mailChat('1@g.us'), null);
    app.wrote({ wa: c.wa }, 'kma.1', { author: 'אני', text: 'תשובה', quote: '', files: [] }); app.mailSent('dana@example.com', 'kma.1'); assert.equal(app.chats()[0].unread, 0); assert.equal(app.mailChat(c.wa).refs.at(-1), 'kma.1');
    t += 1000; app.mailIn({ from: 'dana@example.com', subject: 'נושא אחר', id: 'a3@example.com', refs: [], text: 'חדש', files: [] }); assert.equal(app.chats()[0].unread, 1); assert.equal(app.messages(c.wa).at(-1).text, '*נושא אחר*\nחדש'); app.seen(c.wa); assert.equal(app.chats()[0].unread, 0);
    t += 1000; assert.equal(app.mailStart('yossi@example.com', '', 'פגישה'), 'mail:yossi@example.com'); assert.deepEqual(app.chats().map((x) => x.name), ['yossi@example.com', 'דנה כהן']); assert.deepEqual(app.mailChat('mail:yossi@example.com').refs, []);
  } finally { await app.idle(); db.close(); }
});
