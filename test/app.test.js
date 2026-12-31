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

test('the owner corrects and takes back his own words from the messages screen: WhatsApp, Chat and the screen follow, and nobody else\'s message can be touched', async () => {
  const r = rig();
  try {
    await r.from({ conversation: 'מי בא היום?' }); await r.settle();
    const l = r.link(), key = r.bridge.write(GROUP, { text: 'אני בה' }); r.app.wrote(l, key, { author: 'קותיס', text: 'אני בה' });
    await assert.rejects(r.bridge.change(GROUP, 'never-sent', 'אני בא'), /עוד בדרך/, 'a message WhatsApp never got cannot be changed');
    await r.settle(); const posted = r.g.messages.length, n = r.wa.sent.length;
    await assert.rejects(r.bridge.change(GROUP, 'W1', 'שלי'), /רק הודעה שלך/); await assert.rejects(r.bridge.change(GROUP, 'W1', null), /רק הודעה שלך/); await assert.rejects(r.bridge.change(GROUP, key, '  '), /אין מה לשמור/);
    await r.bridge.change(GROUP, key, 'אני בא');
    const fix = r.wa.sent.at(-1); assert.equal(r.wa.sent.length, n + 1); assert.deepEqual(fix.content.edit, { remoteJid: GROUP, id: key, fromMe: true }); assert.equal(fix.content.text, '*קותיס*\nאני בא', 'the name the bridge wrote above the words stays');
    assert.deepEqual(r.app.messages(GROUP).filter((m) => m.mine).map((m) => [m.text, m.edited]), [['אני בא', true]], 'the screen shows it at once');
    await r.settle(); assert.equal(r.g.messages.length, posted, 'no second message in Chat'); assert.match(r.g.messages.at(-1).text, /אני בא/); assert.match(r.g.messages.at(-1).text, /נערך/); assert.equal(r.wa.sent.length, n + 1, 'the correction does not come back to WhatsApp');

    const kept = r.app.keep(Buffer.from('%PDF-1.4 small')), k2 = r.bridge.write(GROUP, { text: 'שני קבצים', files: [{ path: kept.path, mime: 'application/pdf', name: 'א.pdf', size: 14 }, { path: kept.path, mime: 'application/pdf', name: 'ב.pdf', size: 14 }] });
    r.app.wrote(l, k2, { author: 'קותיס', text: 'שני קבצים', files: [{ ...kept, mime: 'application/pdf', name: 'א.pdf', size: 14 }, { ...kept, mime: 'application/pdf', name: 'ב.pdf', size: 14 }] }); await r.settle();
    const before = r.wa.sent.length, inChat = r.g.messages.length, parts = r.wa.sent.slice(-2).map((x) => x.id); assert.equal(r.app.messages(GROUP).length, 4);
    await r.bridge.change(GROUP, k2, null);
    assert.deepEqual(r.wa.sent.slice(before).map((x) => x.content.delete), parts.map((id) => ({ remoteJid: GROUP, id, fromMe: true })), 'every WhatsApp message it became is taken back'); assert.equal(parts[0], k2);
    assert.deepEqual(r.app.messages(GROUP).map((m) => m.text), ['מי בא היום?', 'אני בא'], 'gone from the screen at once');
    await r.settle(); assert.equal(r.g.messages.length, inChat - 2, 'and from Chat'); assert.equal(r.wa.sent.length, before + 2);

    // what the owner wrote on the phone itself is his too; there the bridge added no name
    await r.from({ conversation: 'מהטלפון' }, { id: 'MINE', fromMe: true, authors: [], author: '' }); await r.settle();
    await r.bridge.change(GROUP, 'MINE', 'מהטלפון, מתוקן'); assert.equal(r.wa.sent.at(-1).content.text, 'מהטלפון, מתוקן'); assert.equal(r.wa.sent.at(-1).content.edit.id, 'MINE'); await r.settle();
    assert.equal(r.app.messages(GROUP).at(-1).text, 'מהטלפון, מתוקן'); assert.deepEqual(errors(r), []);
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
    for (const [path, type] of [['/m', 'text/html'], ['/m.js', 'text/javascript'], ['/m.css', 'text/css'], ['/sw.js', 'text/javascript'], ['/manifest.json', 'application/manifest+json'], ['/icon-192.png', 'image/png'], ['/icon-512.png', 'image/png'], ['/logo.webp', 'image/webp'], ['/logo-bg.webp', 'image/webp']]) { const res = await fetch(s.url + path); assert.equal(res.status, 200, path); assert.match(res.headers.get('content-type'), new RegExp(type.replace('+', '\\+')), path); await res.arrayBuffer(); }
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
    // correcting and taking back over the server: only the owner's own words, and only while WhatsApp still allows it
    const mine = (await (await fetch(`${s.url}/api/app/messages?wa=${encodeURIComponent(G)}`)).json())[1];
    assert.equal((await post(`${s.url}/api/app/edit`, { wa: G, key: 'LIVE', text: 'x' })).status, 400); assert.equal((await post(`${s.url}/api/app/delete`, { wa: G, key: 'LIVE' })).status, 400); assert.equal((await post(`${s.url}/api/app/delete`, { wa: G, key: 'nothing' })).status, 400);
    const noEdit = await post(`${s.url}/api/app/edit`, { wa: G, key: mine.key, text: 'x' }); assert.equal(noEdit.status, 400); assert.match((await noEdit.json()).error, /רק הודעת טקסט/);
    const plain = await (await post(`${s.url}/api/app/send`, { wa: G, text: 'טעות' })).json(); await s.bridge.idle(); await s.bridge.tick(); await s.bridge.idle();
    assert.equal((await post(`${s.url}/api/app/edit`, { wa: G, key: plain.key, text: 'תיקון' })).status, 200); assert.deepEqual((await (await fetch(`${s.url}/api/app/messages?wa=${encodeURIComponent(G)}`)).json()).at(-1).text, 'תיקון');
    s.db.run('UPDATE msgs SET at=? WHERE wa_id=?', Date.now() - 16 * 60_000, plain.key); const late = await post(`${s.url}/api/app/edit`, { wa: G, key: plain.key, text: 'שוב' }); assert.equal(late.status, 400); assert.match((await late.json()).error, /רבע השעה/);
    assert.equal((await post(`${s.url}/api/app/delete`, { wa: G, key: plain.key })).status, 200); assert.equal((await post(`${s.url}/api/app/delete`, { wa: G, key: mine.key })).status, 200); await s.bridge.idle(); await s.bridge.tick(); await s.bridge.idle();
    assert.deepEqual((await (await fetch(`${s.url}/api/app/messages?wa=${encodeURIComponent(G)}`)).json()).map((m) => m.text), ['שלום']);
    // a new chat and a follower by mail, from the screen
    assert.deepEqual(await (await fetch(`${s.url}/api/app/groups`)).json(), { groups: [] }); const noNum = await post(`${s.url}/api/app/open`, { phone: '12' }); assert.equal(noNum.status, 400); assert.match((await noNum.json()).error, /לא תקין/);
    const none = await post(`${s.url}/api/app/open`, { phone: '050-1234567' }); assert.equal(none.status, 400); assert.match((await none.json()).error, /אין וואטסאפ/);
    assert.deepEqual(await (await fetch(`${s.url}/api/app/followers?wa=${encodeURIComponent(G)}`)).json(), { box: false, list: [] }); const noBox = await post(`${s.url}/api/app/follow`, { wa: G, email: 'a@b.co', name: 'א' }); assert.equal(noBox.status, 400); assert.match((await noBox.json()).error, /תיבת המייל/);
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

test('a new chat by what is typed: a number is looked up in WhatsApp, an address is checked and gets a WhatsApp group and its mail; a new name reaches WhatsApp and Chat', async () => {
  const { fakeMail } = await import('./fakes.js');
  const dir = mkdtempSync(join(tmpdir(), 'kcb-new-')), w = fakeWa(), g = fakeGoogle(), m = await fakeMail(), asked = []; w.numbers = ['972501234567', '972507777777'];
  const mx = async (d) => { asked.push(d); if (d === 'nothing.test') throw Object.assign(new Error('no'), { code: 'ENOTFOUND' }); if (d === 'offline.test') throw Object.assign(new Error('slow'), { code: 'ETIMEOUT' }); return [{ exchange: `mx.${d}`, priority: 1 }]; };
  const s = await startServer({ port: 0, data: dir, waFactory: () => w, googleFetch: g.fetch, mailEvery: 3_600_000, mx }), url = `http://127.0.0.1:${s.port}`;
  const post = (p, b) => fetch(`${url}/api/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }), j = async (p, b) => { const r = await post(p, b); return { status: r.status, ...(await r.json()) }; };
  const chats = async () => (await (await fetch(`${url}/api/app/chats`)).json()).chats;
  try {
    s.db.set('g_client', { id: 'c', secret: 's' }); s.db.set('g_token', 'r'); s.db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'א' });
    assert.match((await j('app/new', { to: 'שלום' })).error, /מספר טלפון או כתובת מייל/); assert.match((await j('app/new', { to: '050-9999999' })).error, /אין וואטסאפ/);
    const p = await j('app/new', { to: '050-1234567' }); assert.deepEqual([p.status, p.kind, p.old, p.wa], [200, 'phone', false, '972501234567@s.whatsapp.net']);
    assert.deepEqual((await chats()).map((c) => [c.name, c.group]), [['+972501234567', false]], 'the chat is called by its number'); assert.deepEqual(g.spaces.map((x) => x.displayName), ['+972501234567'], 'and has its space in Chat');
    assert.equal((await j('app/new', { to: '0501234567' })).old, true); assert.equal(g.spaces.length, 1);

    assert.match((await j('app/new', { to: 'dana@example.test' })).error, /תיבת המייל/, 'without a mailbox of the bridge there is no mail'); 
    const none = await (await fetch(`${url}/api/app/chats`)).json(); assert.deepEqual([none.mail, none.relay], ['', false]);
    assert.match((await j('app/box', { ...m.settings, pass: 'wrong' })).error, /סיסמת אפליקציה/); assert.match((await j('app/box', { ...m.settings, phone: '050-9999999' })).error, /אין וואטסאפ/);
    assert.equal((await (await fetch(`${url}/api/app/chats`)).json()).mail, '', 'a mailbox that was refused, or that came with a wrong number, is not kept');
    assert.deepEqual(await j('app/box', m.settings), { status: 200, mail: m.user, relay: false }, 'the screen itself sets the mailbox of the bridge');
    assert.match((await j('app/new', { to: 'dana@nothing.test' })).error, /אין תיבת מייל/); assert.match((await j('app/new', { to: 'dana@@x' })).error, /לא תקינה/); assert.match((await j('app/new', { to: m.user })).error, /של הגשר עצמו/);
    const only = await j('app/new', { to: 'ron@offline.test' }); assert.deepEqual([only.status, only.kind, only.wa], [200, 'letters', 'mail:ron@offline.test'], 'a name service that does not answer turns no address away; without the second number there is only mail');
    const tried = m.logins; assert.deepEqual(await j('app/box', { user: m.user, pass: '', phone: '050-7777777' }), { status: 200, mail: m.user, relay: true }, 'and the everyday number'); assert.equal(m.logins, tried, 'a mailbox that did not change is not tried again');
    const made = await j('app/new', { to: 'Dana@Example.test' }); assert.deepEqual([made.status, made.kind, made.old], [200, 'mail', undefined]); assert.deepEqual(w.opened, [{ name: 'dana@example.test', phone: '972507777777' }]);
    assert.deepEqual(asked, ['nothing.test', 'offline.test', 'example.test']); assert.deepEqual(m.sent.map((x) => x.to), ['dana@example.test'], 'the first letter went out');
    assert.deepEqual(await (await fetch(`${url}/api/app/followers?wa=${encodeURIComponent(made.wa)}`)).json(), { box: true, list: [{ email: 'dana@example.test', name: 'dana' }] });
    assert.ok(g.spaces.some((x) => x.displayName === 'dana@example.test')); assert.ok((await chats()).some((c) => c.wa === made.wa && c.name === 'dana@example.test' && c.group));
    const twice = await j('app/new', { to: 'dana@example.test' }); assert.deepEqual([twice.wa, twice.old], [made.wa, true]); assert.equal(w.opened.length, 1); assert.equal(m.sent.length, 1);

    assert.equal((await j('app/rename', { wa: made.wa, name: 'דנה כהן' })).status, 200); assert.deepEqual(w.named, [{ jid: made.wa, name: 'דנה כהן' }]); await s.bridge.idle(); await s.bridge.tick(); await s.bridge.idle();
    assert.ok(g.spaces.some((x) => x.displayName === 'דנה כהן')); assert.ok(!g.spaces.some((x) => x.displayName === 'dana@example.test')); assert.ok((await chats()).some((c) => c.wa === made.wa && c.name === 'דנה כהן'));
    assert.equal((await j('app/new', { to: 'dana@example.test' })).wa, made.wa, 'the address still leads to its group after the name changed');
    assert.equal((await j('app/rename', { wa: p.wa, name: 'יוסי' })).status, 200); assert.equal(w.named.length, 1, 'a private chat has no name of its own in WhatsApp'); await s.bridge.idle(); await s.bridge.tick(); await s.bridge.idle(); assert.ok(g.spaces.some((x) => x.displayName === 'יוסי'));
    w.nameFail = true; const no = await j('app/rename', { wa: made.wa, name: 'אחר' }); assert.equal(no.status, 400); assert.match(no.error, /מנהל את הקבוצה/); assert.ok((await chats()).some((c) => c.name === 'דנה כהן'));
    assert.match((await j('app/rename', { wa: made.wa, name: ' ' })).error, /חסר שם/); assert.match((await j('app/rename', { wa: 'none@g.us', name: 'x' })).error, /לא נמצאה/);
    assert.equal((await j('app/rename', { wa: 'mail:ron@offline.test', name: 'רון' })).status, 200); assert.ok((await chats()).some((c) => c.mail === 'ron@offline.test' && c.name === 'רון'));
    assert.deepEqual(s.db.all("SELECT what, detail FROM log WHERE level='error'"), []);
  } finally { await s.close(); await m.close?.(); rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
});

test('a Meet call from a chat: the bridge makes the call, and its link goes to the chat as the owner\'s words; nothing is made for a chat that is not there', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kcb-call-')), w = fakeWa(), g = fakeGoogle(); let made = 0, fail = '';
  const meetFactory = () => ({ api: {}, heard() {}, mailed: () => false, start() {}, async stop() {}, async newCall() { if (fail) throw new Error(fail); made += 1; return 'abc-defg-hij'; } });
  const s = await startServer({ port: 0, data: dir, waFactory: () => w, googleFetch: g.fetch, mailEvery: 3_600_000, meetFactory }), url = `http://127.0.0.1:${s.port}`;
  const j = async (path, body) => { const r = await fetch(`${url}/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...await r.json() }; };
  try {
    s.db.set('g_client', { id: 'c', secret: 's' }); s.db.set('g_token', 'r'); s.db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'אני' });
    await j('settings', { active: true }); await j('wa/connect', {}); w.numbers = ['972501234567'];
    const opened = await j('app/new', { to: '050-1234567' }); assert.equal(opened.status, 200, JSON.stringify(opened));
    assert.match((await j('app/call', { wa: 'nobody@s.whatsapp.net' })).error, /השיחה לא נמצאה/); assert.equal(made, 0, 'no call is made for a chat that is not there');
    fail = 'גוגל לא מחובר כרגע'; const before = w.sent.length; assert.match((await j('app/call', { wa: opened.wa })).error, /גוגל לא מחובר/); assert.equal(w.sent.length, before, 'and nothing is sent when no call was made'); fail = '';
    assert.deepEqual(await j('app/call', { wa: opened.wa }), { status: 200, url: 'https://meet.google.com/abc-defg-hij' }); assert.equal(made, 1);
    for (let i = 0; i < 40 && w.sent.length === before; i++) await new Promise((r) => { setTimeout(r, 50); });
    assert.match(w.sent.at(-1).content.text, /meet\.google\.com\/abc-defg-hij/, 'the link reaches WhatsApp');
    const shown = await (await fetch(`${url}/api/app/messages?wa=${encodeURIComponent(opened.wa)}`)).json(); assert.ok(shown.some((x) => x.mine && /abc-defg-hij/.test(x.text)), 'and it is in the screen, as the owner\'s');
  } finally { await s.close(); rmSync(dir, { recursive: true, force: true }); }
});
test('a sign-in that is in use does not run out, and one that is left alone does', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kcb-stay-')), s = await startServer({ port: 0, data: dir, host: '0.0.0.0', password: 'long-enough-pw', waFactory: () => fakeWa(), googleFetch: fakeGoogle().fetch, mailEvery: 3_600_000 }), url = `http://127.0.0.1:${s.port}`, DAY = 86_400_000, t0 = Date.now();
  try {
    const first = await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'long-enough-pw' }) }), cookie = first.headers.get('set-cookie').split(';')[0], ask = async () => { const r = await fetch(`${url}/api/app/chats`, { headers: { cookie } }); await r.arrayBuffer(); return r; };
    let r = await ask(); assert.equal(r.status, 200); assert.equal(r.headers.get('set-cookie'), null, 'a fresh sign-in is left as it is');
    t.mock.timers.enable({ apis: ['Date'], now: t0 + 2 * DAY });
    r = await ask(); assert.equal(r.status, 200); assert.ok(r.headers.get('set-cookie').startsWith(`${cookie}; `), 'the same sign-in, not a new one'); assert.match(r.headers.get('set-cookie'), /Max-Age=5184000/);
    assert.equal((await ask()).headers.get('set-cookie'), null, 'once a day is enough');
    t.mock.timers.setTime(t0 + 61 * DAY); assert.equal((await ask()).status, 200, 'past its first sixty days it still opens');
    t.mock.timers.setTime(t0 + 130 * DAY); assert.equal((await ask()).status, 401, 'sixty days that nobody used it, and it is over');
  } finally { t.mock.timers.reset(); await s.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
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
