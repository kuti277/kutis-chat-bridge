import test from 'node:test';
import assert from 'node:assert/strict';
import { proto } from '@whiskeysockets/baileys';
import { openDb } from '../src/db.js';
import { createGoogle } from '../src/google.js';
import { createBridge } from '../src/bridge.js';
import { fakeGoogle, fakeWa } from './fakes.js';

const PN = '972501112222@s.whatsapp.net', ME = '972507777777', GRP = '901@g.us';
const real = (o) => proto.Message.decode(proto.Message.encode(proto.Message.fromObject(o)).finish());
function rig() {
  const db = openDb(':memory:'), g = fakeGoogle(), wa = fakeWa(), settings = { active: true, groups: true, privateChats: true, namesInPrivate: true, history: false, relay: true, relayGroups: false, relayPhone: ME, myName: '', members: [] }; let shift = 0;
  db.set('g_client', { id: 'c', secret: 's' }); db.set('g_token', 'r'); db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'אני בגוגל' }); g.clock = Date.now();
  const r = { db, g, wa, settings, b: createBridge({ db, wa, gc: createGoogle({ db, fetch: g.fetch, gap: 0 }), settings: () => settings, now: () => Date.now() + shift, pause: 0 }), later: (ms) => { shift += ms; } };
  r.settle = async () => { for (let i = 0; i < 3; i++) { shift += 7000; await r.b.tick(); await r.b.idle(); } };
  r.from = (id, message, more = {}) => { const jid = more.jid || PN; return r.b.fromWhatsApp({ ids: [jid], id, fromMe: false, authors: [jid], author: 'יוסי', isGroup: jid.endsWith('@g.us'), chatName: 'יוסי', at: Date.now(), ...more, raw: { key: { id, remoteJid: jid }, message: real(message) } }); };
  r.mine = (id, message, grp = GRP) => r.from(id, message, { jid: grp, authors: [`${ME}@s.whatsapp.net`], author: 'קותי', isGroup: true });
  r.to = (jid) => wa.sent.filter((x) => x.jid === jid); r.texts = () => g.messages.map((m) => m.text);
  return r;
}
test('a chat gets one group with my phone, both sides pass, and nothing goes round in circles', async () => {
  const r = rig(); await r.from('A1', { conversation: 'שלום' }); await r.settle();
  assert.deepEqual(r.wa.opened, [{ name: 'יוסי', phone: ME }]); assert.equal(r.to(GRP)[0].content.text, '*יוסי*\nשלום'); assert.equal(r.to(PN).length, 0);
  await r.mine('B1', { conversation: 'מה נשמע' }); await r.settle();
  assert.deepEqual(r.to(PN).map((x) => x.content), [{ text: 'מה נשמע' }]); assert.equal(r.texts().at(-1), '*קותיס*\nמה נשמע');
  for (const s of [...r.wa.sent]) await r.from(s.id, { conversation: 'echo' }, { jid: s.jid, fromMe: true }); await r.settle(); assert.equal(r.wa.sent.length, 2); assert.equal(r.g.messages.length, 2);
  r.g.say('spaces/S1', { text: 'מהצאט', sender: { name: 'users/1', displayName: 'אני', type: 'HUMAN' } }); await r.settle(); assert.equal(r.to(PN).length, 2); assert.equal(r.to(GRP).at(-1).content.text, '*אני בגוגל*\nמהצאט');
  assert.equal(r.wa.opened.length, 1); assert.equal(r.g.spaces.length, 1); assert.equal(r.b.fromGroup({ id: GRP, name: 'יוסי' }), false);
});
test('media, replies, reactions, edits and deletions pass in both directions', async () => {
  const r = rig(), k = Buffer.alloc(32, 7), img = (caption) => ({ imageMessage: { url: 'https://x/y', mimetype: 'image/jpeg', mediaKey: k, fileLength: 9, caption } }); r.wa.files.set('A1', Buffer.from('x')); r.wa.files.set('B1', Buffer.from('x')); r.wa.files.set('A2', Buffer.from('x'));
  await r.from('A1', img('תראה')); await r.from('A2', { stickerMessage: { url: 'u', mimetype: 'image/webp', mediaKey: k } }); await r.settle();
  assert.equal(r.to(GRP)[0].content.forward.message.imageMessage.caption, '*יוסי*\nתראה'); assert.equal(r.to(GRP)[1].content.text, 'מדבקה מאת *יוסי*'); assert.ok(r.to(GRP)[2].content.forward.message.stickerMessage);
  await r.mine('B1', { imageMessage: { ...img('יפה').imageMessage, contextInfo: { stanzaId: r.to(GRP)[0].id, quotedMessage: { conversation: 'x' } } } }); await r.mine('B2', { reactionMessage: { key: { id: r.to(GRP)[0].id }, text: '👍' } }); await r.settle();
  const [pic, react] = r.to(PN); assert.equal(pic.content.forward.message.imageMessage.caption, 'יפה'); assert.equal(pic.quoted.key.id, 'A1'); assert.deepEqual(react.content.react, { text: '👍', key: { remoteJid: PN, id: 'A1', fromMe: false } });
  await r.from('A3', { reactionMessage: { key: { id: pic.id }, text: '❤️' } }); await r.settle(); assert.deepEqual(r.to(GRP).at(-1).content.react, { text: '❤️', key: { remoteJid: GRP, id: 'B1', fromMe: false, participant: `${ME}@s.whatsapp.net` } });
  await r.mine('B3', { conversation: 'טעות' }); await r.settle(); const sent = r.to(PN).at(-1);
  await r.mine('B4', { protocolMessage: { type: 14, key: { id: 'B3' }, editedMessage: { conversation: 'תיקון' } } }); await r.settle(); assert.equal(r.to(PN).at(-1).content.edit.id, sent.id); assert.match(r.texts().at(-1), /תיקון/);
  await r.mine('B5', { protocolMessage: { type: 0, key: { id: 'B3' } } }); await r.settle(); assert.equal(r.to(PN).at(-1).content.delete.id, sent.id); assert.ok(!r.texts().some((t) => /תיקון/.test(t)));
  await r.from('A9', { protocolMessage: { type: 0, key: { id: 'A1' } } }); await r.settle(); assert.equal(r.to(GRP).at(-1).content.delete.id, r.to(GRP)[0].id);
});
test('groups open slowly, a refused add becomes a link, a removed group opens again', async () => {
  const r = rig(); r.wa.shy = true; const other = '972503334444@s.whatsapp.net'; await r.from('A1', { conversation: 'א' }); await r.from('C1', { conversation: 'ב' }, { jid: other, chatName: 'דנה' }); await r.b.idle();
  assert.equal(r.wa.opened.length, 1); assert.match(r.to(`${ME}@s.whatsapp.net`)[0].content.text, /chat\.whatsapp\.com/); r.later(61_000); await r.settle(); assert.equal(r.wa.opened.length, 2);
  r.wa.sendFail = Object.assign(new Error('forbidden'), { output: { statusCode: 403 } }); await r.b.idle(); r.settings.privateChats = true; await r.from('A2', { conversation: 'ג' }); await r.b.idle(); r.later(400_000); await r.settle(); assert.equal(r.wa.opened.length, 3); assert.match(r.to('903@g.us')[0].content.text, /ג$/);
});
test('switched off, my own number, my own messages and groups open nothing', async () => {
  const r = rig(); await r.from('A1', { conversation: 'א' }, { jid: `${ME}@s.whatsapp.net` }); await r.from('A2', { conversation: 'א' }, { fromMe: true }); await r.from('A3', { conversation: 'א' }, { jid: '777@g.us' }); r.settings.relay = false; await r.from('A4', { conversation: 'א' }); await r.settle(); assert.equal(r.wa.opened, undefined);
  r.settings.relay = r.settings.relayGroups = true; r.wa.inside = true; await r.from('A5', { conversation: 'א' }, { jid: '777@g.us' }); await r.settle(); assert.equal(r.wa.opened, undefined); r.wa.inside = false; await r.from('A6', { conversation: 'א' }, { jid: '777@g.us' }); await r.settle(); assert.equal(r.wa.opened.length, 1);
});
test('edits and deletions reach chat also after waiting in the queue; a chat can move to a new space', async () => {
  const r = rig(); r.settings.relay = false; await r.from('A1', { conversation: 'טעות' }); await r.settle(); await r.from('A2', { protocolMessage: { type: 14, key: { id: 'A1' }, editedMessage: { conversation: 'תיקון' } } }); await r.settle(); assert.match(r.texts()[0], /תיקון/);
  await r.from('A3', { protocolMessage: { type: 0, key: { id: 'A1' } } }); await r.settle(); assert.equal(r.g.messages.length, 0);
  r.wa.files.set('V1', Buffer.from('קול')); await r.from('V1', { audioMessage: { url: 'u', mimetype: 'audio/mpeg', mediaKey: Buffer.alloc(32, 7) } }); await r.settle(); r.g.say('spaces/S1', { text: 'שלי', sender: { name: 'users/1', displayName: 'אני', type: 'HUMAN' } }); await r.settle(); const sent = r.wa.sent.length;
  await r.b.reopen(PN); await r.settle(); assert.equal(r.g.spaces.length, 2); const moved = r.g.messages.filter((m) => m.name.startsWith('spaces/S2/'));
  assert.equal(moved.length, 4); assert.match(moved[1].text, /^\*יוסי · \d+\.\d+\.\d{4}, \d\d:\d\d\*$/); assert.equal(r.g.media.get(moved[1].attachment[0].attachmentDataRef.attachmentUploadToken).buf.toString(), 'קול'); assert.match(moved[2].text, /^\*אני · .+\*\nשלי$/);
  await r.from('A4', { conversation: 'כאן' }); await r.from('A5', { reactionMessage: { key: { id: 'V1' }, text: '👍' } }); await r.settle(); assert.match(r.g.messages.at(-1).name, /^spaces\/S2/); assert.match(r.texts().at(-1), /👍/); assert.equal(r.wa.sent.length, sent); assert.equal(r.g.spaces.length, 2);
  const texts = (s) => r.g.messages.filter((m) => m.name.startsWith(`spaces/${s}/`)).map((m) => m.text); r.g.say('spaces/S2', { text: '✅ סודר', sender: { name: 'users/1', displayName: 'אני', type: 'HUMAN' } }); r.g.say('spaces/S2', { text: 'ארוך'.repeat(1500).slice(0, 2000), sender: { name: 'users/1', displayName: 'אני', type: 'HUMAN' } }); await r.settle();
  const before = texts('S2').filter((t) => !/^[⏪⏩]/.test(t)).length; await r.b.reopen(PN); await r.settle(); const after = texts('S3').filter((t) => !/^[⏪⏩]/.test(t)); assert.ok(after.length >= before); assert.ok(after.some((t) => t.endsWith('✅ סודר'))); assert.equal(after.filter((t) => t.startsWith('*יוסי · ')).length, texts('S2').filter((t) => t.startsWith('*יוסי')).length); assert.equal(texts('S3').filter((t) => /^[⏪⏩]/.test(t)).length, 2);
});
