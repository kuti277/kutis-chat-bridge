import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createGoogle } from '../src/google.js';
import { createBridge } from '../src/bridge.js';
import { phoneName } from '../src/text.js';
import { fakeGoogle, fakeWa } from './fakes.js';

const PN = '972501112222@s.whatsapp.net';
function rig() {
  const db = openDb(':memory:'), g = fakeGoogle(), wa = fakeWa(), settings = { active: true, groups: true, privateChats: true, namesInPrivate: true, history: false, myName: '', members: [] }; let shift = 0; g.clock = Date.now(); wa.numbers = ['972501112222'];
  db.set('g_client', { id: 'c', secret: 's' }); db.set('g_token', 'r'); db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'אני בגוגל' });
  const r = { db, g, wa, settings, b: createBridge({ db, wa, gc: createGoogle({ db, fetch: g.fetch, gap: 0 }), settings: () => settings, now: () => Date.now() + shift, pause: 0 }) };
  r.turn = async () => { for (let i = 0; i < 2; i++) { shift += 7000; await r.b.tick(); await r.b.idle(); } };
  r.later = (ms) => { shift += ms; g.clock += ms; };
  r.space = (displayName) => { const s = { name: `spaces/U${g.spaces.length + 1}`, displayName, members: [], createTime: new Date().toISOString() }; g.spaces.push(s); return s; };
  r.write = (s, text, who = 'users/1') => g.say(s.name, { text, sender: { name: who, displayName: who === 'users/1' ? 'אני' : 'זר', type: 'HUMAN' } });
  r.texts = (s) => g.messages.filter((m) => m.name.startsWith(`${s.name}/`)).map((m) => m.text);
  return r;
}
test('only a name that is a phone number counts', () => {
  for (const n of ['050-111 2222', '0501112222', '+972 50 111 2222', '972501112222', '\u200e(050) 1112222']) assert.equal(phoneName(n), /^\u200e?\(/.test(n) ? '' : '972501112222', n);
  assert.equal(phoneName('+1 (212) 555-0100'), '12125550100'); for (const n of ['דני 0501112222', '28.12.2026 1200', '2026-2027', '12345', '', 'פרויקט 7']) assert.equal(phoneName(n), '', n);
});
test('a new space named after a number starts the chat, keeps it after a rename, and the answer lands there', async () => {
  const r = rig(); await r.turn(); r.later(130_000); const s = r.space('050-111 2222'); r.write(s, 'שלום'); await r.turn();
  assert.deepEqual(r.wa.sent.map((x) => [x.jid, x.content.text]), [[PN, '*אני בגוגל*\nשלום']]); assert.match(r.texts(s)[1], /^✅/); assert.equal(r.texts(s).length, 2);
  s.displayName = 'יוסי כהן'; r.write(s, 'עוד'); await r.turn(); assert.equal(r.wa.sent.length, 2); assert.equal(r.db.one('SELECT name FROM links').name, 'יוסי כהן');
  await r.b.fromWhatsApp({ ids: [PN, '55@lid'], id: 'A', fromMe: false, authors: [PN], author: 'יוסי', isGroup: false, chatName: 'יוסי', at: Date.now(), raw: { key: { id: 'A', remoteJid: PN }, message: { conversation: 'היי' } } }); await r.turn();
  assert.equal(r.g.spaces.length, 1); assert.equal(r.texts(s).at(-1), '*יוסי*\nהיי'); assert.equal(r.wa.sent.length, 2);
});
test('spaces from before, spaces where only others wrote, and ordinary names send nothing', async () => {
  const r = rig(), old = r.space('0501112222'); r.write(old, 'ישן'); await r.turn(); r.write(old, 'חדש'); await r.turn(); assert.equal(r.wa.sent.length, 0); r.later(130_000);
  const s = r.space('0501112222'); r.write(s, 'ניצול', 'users/66'); r.write(r.space('פרויקט'), 'טקסט'); await r.turn(); await r.turn(); assert.equal(r.wa.sent.length, 0); assert.equal(r.texts(s).length, 1);
  r.write(s, 'עכשיו אני'); await r.turn(); assert.equal(r.wa.sent.at(-1).content.text, '*אני בגוגל*\nעכשיו אני');
});
test('a wrong number is explained once and can be corrected in the name; a number that is already open is pointed to', async () => {
  const r = rig(); await r.turn(); r.later(130_000); const s = r.space('0509999999'); r.write(s, 'שלום'); await r.turn(); await r.turn();
  assert.equal(r.wa.sent.length, 0); assert.equal(r.texts(s).length, 2); assert.match(r.texts(s)[1], /אין וואטסאפ/);
  s.displayName = '0501112222'; await r.turn(); assert.equal(r.wa.sent.length, 1); assert.match(r.wa.sent[0].content.text, /שלום$/);
  const two = r.space('+972501112222'); r.write(two, 'שוב'); await r.turn(); await r.turn(); assert.equal(r.wa.sent.length, 1); assert.equal(r.texts(two).length, 2); assert.match(r.texts(two)[1], /כבר יש שיחה/);
});
test('while whatsapp is away the new chat waits, also through a restart of the lookup', async () => {
  const r = rig(); await r.turn(); r.later(130_000); r.wa.online = false; const s = r.space('0501112222'); r.write(s, 'שלום'); await r.turn(); assert.equal(r.wa.sent.length, 0);
  r.wa.online = true; r.wa.lookFail = true; await r.turn(); assert.equal(r.wa.sent.length, 0); r.wa.lookFail = false; r.later(70_000); await r.turn(); assert.equal(r.wa.sent.length, 1);
  r.settings.privateChats = false; const t = r.space('0501112222 '); r.write(t, 'כבוי'); await r.turn(); assert.equal(r.texts(t).length, 1);
});
test('any other new space I write in gets one whatsapp group with my phone, and both sides pass', async () => {
  const r = rig(); r.settings.chatGroups = true; const old = r.space('ישן'); await r.turn(); r.later(130_000); const s = r.space('דנה'); r.write(s, 'לפני המספר'); r.write(old, 'א'); await r.turn(); assert.equal(r.wa.opened, undefined);
  r.settings.relayPhone = '972507777777'; await r.turn(); assert.deepEqual(r.wa.opened, [{ name: 'דנה', phone: '972507777777' }]); assert.deepEqual(r.wa.sent.map((x) => [x.jid, x.content.text]), [['901@g.us', '*אני בגוגל*\nלפני המספר']]);
  await r.b.fromWhatsApp({ ids: ['901@g.us'], id: 'A', fromMe: false, authors: ['972507777777@s.whatsapp.net'], author: 'קותי', isGroup: true, chatName: 'דנה', at: Date.now(), raw: { key: { id: 'A', remoteJid: '901@g.us' }, message: { conversation: 'מהטלפון' } } }); await r.turn(); assert.equal(r.texts(s).at(-1), '*קותי*\nמהטלפון'); assert.equal(r.wa.sent.length, 1); assert.equal(r.g.spaces.length, 2);
  const t = r.space('זר'); r.write(t, 'היי', 'users/66'); r.later(70_000); await r.turn(); assert.equal(r.wa.opened.length, 1);
  r.wa.groupFail = true; r.write(t, 'אני'); await r.turn(); await r.turn(); assert.equal(r.wa.opened.length, 2); r.wa.groupFail = false; r.later(300_000); await r.turn(); assert.equal(r.wa.opened.length, 3); assert.match(r.wa.sent.at(-1).content.text, /אני$/);
});
test('a space that held messages before it was joined to WhatsApp sends them there first, oldest first, each with its writer and date', async () => {
  const r = rig(); r.settings.history = true; r.wa.past = [];
  const s = r.space('תכנון'); r.write(s, 'ראשונה שלי'); r.write(s, 'של אחר', 'users/66'); await r.turn(); assert.equal(r.wa.sent.length, 0); r.later(130_000); await r.turn();
  s.displayName = '050-111 2222'; r.write(s, 'עכשיו מחברים'); await r.turn(); await r.turn();
  const got = r.wa.sent.map((x) => x.content.text); assert.ok(r.wa.sent.every((x) => x.jid === PN)); assert.equal(got.length, 3, got.join(' | '));
  assert.match(got[0], /^\*אני בגוגל · \d+\.\d+\.\d{4}, \d\d:\d\d\*\nראשונה שלי$/); assert.match(got[1], /^\*זר · \d+\.\d+\.\d{4}, \d\d:\d\d\*\nשל אחר$/); assert.equal(got[2], '*אני בגוגל*\nעכשיו מחברים');
  r.later(130_000); await r.turn(); await r.turn(); assert.equal(r.wa.sent.length, 3, 'never twice'); assert.deepEqual(r.db.all("SELECT detail FROM log WHERE level='error'"), []);

  const q = rig(), t = q.space('תכנון'); q.write(t, 'ישנה'); await q.turn(); q.later(130_000); await q.turn(); t.displayName = '050-111 2222'; q.write(t, 'חדשה'); await q.turn(); await q.turn();
  assert.deepEqual(q.wa.sent.map((x) => x.content.text), ['*אני בגוגל*\nחדשה'], 'with earlier messages switched off, only what is new passes');
});
test('a new group is opened by its name from the admin screen: a whatsapp group with my phone, a space of the same name, and both sides pass', async () => {
  const r = rig(); await assert.rejects(r.b.createGroup('  '), /חסר שם/); await assert.rejects(r.b.createGroup('צוות'), /המספר הרגיל/); assert.equal(r.wa.opened, undefined);
  r.settings.relayPhone = '972507777777'; const l = await r.b.createGroup(' צוות '); assert.deepEqual(r.wa.opened, [{ name: 'צוות', phone: '972507777777' }]); assert.equal(l.wa, '901@g.us'); assert.equal(r.g.spaces.length, 1); assert.equal(r.g.spaces[0].displayName, 'צוות'); assert.equal(l.space, r.g.spaces[0].name);
  await assert.rejects(r.b.createGroup('צוות'), /כבר יש/); await assert.rejects(r.b.createGroup('אחרת'), /אחת בדקה/); assert.equal(r.wa.opened.length, 1);
  r.write(r.g.spaces[0], 'מהצ\'אט'); await r.turn(); assert.deepEqual(r.wa.sent.map((x) => [x.jid, x.content.text]), [['901@g.us', '*אני בגוגל*\nמהצ\'אט']]);
  await r.b.fromWhatsApp({ ids: ['901@g.us'], id: 'A', fromMe: false, authors: ['972507777777@s.whatsapp.net'], author: 'קותי', isGroup: true, chatName: 'צוות', at: Date.now(), raw: { key: { id: 'A', remoteJid: '901@g.us' }, message: { conversation: 'מהטלפון' } } }); await r.turn();
  assert.equal(r.texts(r.g.spaces[0]).at(-1), '*קותי*\nמהטלפון'); r.later(130_000); await r.turn(); assert.equal(r.wa.opened.length, 1, 'the space that was opened for it starts no second group'); assert.equal(r.g.spaces.length, 1);
});
