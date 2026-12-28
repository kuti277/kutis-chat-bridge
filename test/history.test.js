import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { proto } from '@whiskeysockets/baileys';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { createWa } from '../src/wa.js';
import { createGoogle } from '../src/google.js';
import { createBridge } from '../src/bridge.js';
import { fakeGoogle, fakeWa } from './fakes.js';

const PN = '972501112222@s.whatsapp.net', OLD = Date.parse('2026-03-12T12:05:00Z');
function rig() {
  const db = openDb(':memory:'), g = fakeGoogle(), wa = fakeWa(), settings = { active: true, groups: true, privateChats: true, namesInPrivate: true, history: true, myName: '', members: [] }; let shift = 0;
  db.set('g_client', { id: 'c', secret: 's' }); db.set('g_token', 'r'); db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'א' });
  const make = () => createBridge({ db, wa, gc: createGoogle({ db, fetch: g.fetch, gap: 0 }), settings: () => settings, now: () => Date.now() + shift, pause: 0 });
  const r = { db, g, wa, settings, b: make(), restart() { r.b = make(); }, later: (ms) => { shift += ms; }, texts: () => g.messages.map((m) => m.text) };
  r.settle = async () => { for (let i = 0; i < 4; i++) { r.later(6000); await r.b.tick(); await r.b.idle(); } };
  r.msg = (id, message, more = {}) => ({ ids: [PN], id, fromMe: false, authors: [PN], author: 'יוסי', isGroup: false, chatName: 'יוסי', at: Date.now(), raw: { key: { id, remoteJid: PN }, message }, ...more });
  return r;
}
const past = (r) => [r.msg('P1', { conversation: 'ישנה' }, { at: OLD, reactions: [{ text: '👍', name: 'דנה' }, { text: '🙏', name: '' }] }), r.msg('P2', { protocolMessage: { type: 0, key: { id: 'zz' } } }, { at: OLD }), r.msg('P3', { conversation: 'שלי' }, { at: OLD + 60_000, fromMe: true, author: '' }), r.msg('N1', { conversation: 'חדשה' })];

test('a chat that opens brings its earlier messages, in order, dated, once, after the new message', async () => {
  const r = rig(); r.wa.past = past(r);
  await r.b.fromWhatsApp(r.msg('N1', { conversation: 'חדשה' })); await r.settle();
  assert.deepEqual(r.texts(), ['*יוסי*\nחדשה', '⏪ 2 הודעות קודמות מוואטסאפ, מהישנה לחדשה', '*יוסי · 12.3.2026, 14:05*\nישנה\n_תגובות: 👍 דנה, 🙏 אני_', '*קותיס · 12.3.2026, 14:06*\nשלי', '⏩ סוף ההודעות הקודמות']);
  assert.equal(r.wa.asked[0].anchor.id, 'N1'); assert.equal(r.wa.asked[0].count, 5000);
  await r.b.fromWhatsApp(r.msg('N2', { conversation: 'עוד' })); r.restart(); await r.settle(); assert.equal(r.wa.asked.length, 1); assert.equal(r.g.messages.length, 6); assert.equal(r.wa.sent.length, 0);
});
test('new messages do not wait for history, and a phone that is off is asked again later', async () => {
  const r = rig(); await r.b.fromWhatsApp(r.msg('N1', { conversation: 'חדשה' })); await r.settle(); await r.b.fromWhatsApp(r.msg('N2', { conversation: 'עוד' })); await r.settle();
  assert.equal(r.g.messages.length, 2); assert.equal(r.wa.asked.length, 1);
  r.wa.past = past(r); r.later(11 * 60_000); await r.settle(); assert.equal(r.g.messages.length, 6);
});
test('chats opened before this version get their history too; switched off, nothing is asked', async () => {
  const r = rig(); r.settings.history = false; await r.b.fromWhatsApp(r.msg('N1', { conversation: 'חדשה' })); await r.settle(); assert.equal(r.wa.asked, undefined);
  r.settings.history = true; r.wa.past = past(r); r.restart(); await r.settle(); assert.equal(r.wa.asked[0].anchor.id, 'N1'); assert.equal(r.g.messages.length, 5);
});
test('a reaction arrives with its writer and the message it answers; taking it back is silent; it never opens a space', async () => {
  const r = rig(); r.settings.history = false; r.wa.names[PN] = 'יוסי'; const react = (id, on, text) => r.b.fromWhatsApp(r.msg(id, { reactionMessage: { key: { id: on }, text } }, { author: 'דנה' }));
  await react('R0', 'N1', '👍'); await r.settle(); assert.equal(r.g.spaces.length, 0);
  await r.b.fromWhatsApp(r.msg('N1', { conversation: 'שלום' })); await r.settle(); await react('R1', 'N1', '❤️'); await react('R2', 'N1', ''); await react('R3', 'unknown', '😂'); await r.settle();
  assert.deepEqual(r.texts().slice(1), ['*דנה*\n> יוסי: שלום\n❤️', '*דנה*\n😂 (תגובה להודעה קודמת)']);
});
test('the phone is asked page by page, under either id of the chat, and silence is an error', async () => {
  const ev = new EventEmitter(), asked = [], T = Math.floor(OLD / 1000), all = Array.from({ length: 70 }, (_, i) => ({ key: { id: `H${i}`, remoteJid: '55@lid', fromMe: i % 2 === 0 }, messageTimestamp: T + i, message: { conversation: `t${i}` } })); let mute = false, silent = false;
  const socket = () => ({ ev, user: { id: '972500000000:3@s.whatsapp.net' }, connect: async () => {}, disconnect: async () => {}, groupFetchAllParticipating: async () => ({}),
    async fetchMessageHistory(n, key, at) { asked.push([key.remoteJid, key.id]); assert.ok(at > 1e12); if (silent && key.remoteJid === PN) setTimeout(() => ev.emit('messaging-history.set', { messages: [], peerDataRequestSessionId: 's1' }), 5); if (!mute && key.remoteJid === '55@lid') { const end = key.id === 'NOW' ? all.length : all.findIndex((m) => m.key.id === key.id); setTimeout(() => ev.emit('messaging-history.set', { messages: all.slice(Math.max(0, end - n), end).reverse(), peerDataRequestSessionId: `s${asked.length}` }), 5); } return `s${asked.length}`; } });
  const wa = createWa({ db: openDb(':memory:'), file: join(mkdtempSync(join(tmpdir(), 'kcb-h-')), 's.db'), socket, askTime: 60, onMessage() {} });
  await wa.connect(); ev.emit('connection.update', { connection: 'open' }); await new Promise((r) => { setTimeout(r, 40); });
  const now = { id: 'NOW', fromMe: false, at: (T + 500) * 1000 }, got = await wa.history([PN, '55@lid'], now, 100);
  assert.equal(got.length, 70); assert.deepEqual([got[0].id, got[69].id, got[0].at, got[0].fromMe], ['H0', 'H69', T * 1000, true]); assert.deepEqual(asked.slice(0, 3), [[PN, 'NOW'], ['55@lid', 'NOW'], ['55@lid', 'H20']]);
  assert.equal((await wa.history(['55@lid'], now, 30)).length, 30);
  silent = true; asked.length = 0; assert.equal((await wa.history([PN, '55@lid'], now, 30)).length, 30); assert.equal(asked[1][0], '55@lid'); // "nothing" under one id is not the last word
  mute = true; await assert.rejects(wa.history(['55@lid'], now, 100), /הטלפון/); await wa.stop();
});

test('what the phone sends after linking opens a space for every chat, in order, with media and reactions, and only once', async () => {
  const r = rig(), at = Math.floor(OLD / 1000), W = (jid, id, message, s, more = {}) => proto.WebMessageInfo.fromObject({ key: { remoteJid: jid, id, fromMe: false, ...more.key }, message, messageTimestamp: at + s, pushName: 'דנה', reactions: more.reactions }); let ev, wa;
  const socket = (c) => { ev = new EventEmitter(); assert.equal(c.browser[1], 'Desktop'); assert.equal(c.syncFullHistory, true); return { ev, user: { id: '972500000000:3@s.whatsapp.net', lid: '5:3@lid' }, connect: async () => {}, disconnect: async () => {}, signalRepository: { lidMapping: { getPNForLID: async (l) => (l === '77@lid' ? '972501112222:0@s.whatsapp.net' : null) } }, groupFetchAllParticipating: async () => ({ '1@g.us': { id: '1@g.us', subject: 'משפחה', participants: [] } }), groupMetadata: async () => { throw new Error('left'); } }; };
  const wait = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
  wa = createWa({ db: r.db, file: join(mkdtempSync(join(tmpdir(), 'kcb-h-')), 's.db'), socket, calm: 30, onMessage() {}, onHistory: (h) => r.b.fromHistory(h) });
  await wa.connect(); ev.emit('connection.update', { connection: 'open' }); await wait(30); r.wa.files.set('M3', Buffer.from('קול'));
  ev.emit('messaging-history.set', { syncType: 0, contacts: [{ id: '77@lid', name: 'יוסי' }], messages: [W('77@lid', 'M3', { audioMessage: { url: 'u', mimetype: 'audio/mpeg', ptt: true, mediaKey: Buffer.alloc(32, 7) } }, 120), W('1@g.us', 'G1', { conversation: 'בקבוצה' }, 5, { key: { participant: '9@lid' } }), W('2@g.us', 'X1', { conversation: 'עזבתי' }, 5), W('status@broadcast', 'S1', { conversation: 'סטטוס' }, 5)] });
  ev.emit('messaging-history.set', { syncType: 3, contacts: [], messages: [W('77@lid', 'M2', { conversation: 'שנייה' }, 60, { reactions: [{ text: '👍', key: { fromMe: true, remoteJid: '77@lid' } }] }), W('77@lid', 'M1', { conversation: 'ראשונה 😀' }, 0)] }); await wait(80);
  assert.equal(r.db.one('SELECT COUNT(*) n FROM past').n, 0); await r.settle(); assert.deepEqual(r.g.spaces.map((s) => s.displayName).sort(), ['יוסי', 'משפחה']);
  const S = r.g.spaces.find((s) => s.displayName === 'יוסי').name, mine = r.g.messages.filter((m) => m.name.startsWith(`${S}/`)); assert.equal(r.db.one('SELECT wa FROM links WHERE space=?', S).wa, PN);
  assert.deepEqual(mine.map((m) => m.text), ['⏪ 3 הודעות קודמות מוואטסאפ, מהישנה לחדשה', '*יוסי · 12.3.2026, 14:05*\nראשונה 😀', '*יוסי · 12.3.2026, 14:06*\nשנייה\n_תגובות: 👍 אני_', '*יוסי · 12.3.2026, 14:07*', '⏩ סוף ההודעות הקודמות']); assert.equal(mine[3].attachment.length, 1);
  const n = r.g.messages.length; ev.emit('messaging-history.set', { syncType: 2, contacts: [], messages: [W('77@lid', 'M1', { conversation: 'ראשונה 😀' }, 0)] }); await wait(80); await r.settle(); assert.equal(r.g.messages.length, n); assert.equal(r.wa.sent.length, 0); await wa.stop();
});

test('messages that a member shared when this number was added to a group reach its space', async () => {
  const r = rig(), at = Math.floor(OLD / 1000); let ev, asked, wa;
  const socket = (c) => { ev = new EventEmitter(); asked = c.autoImportGroupHistory; return { ev, user: { id: '972500000000:3@s.whatsapp.net' }, connect: async () => {}, disconnect: async () => {}, groupFetchAllParticipating: async () => ({ '1@g.us': { id: '1@g.us', subject: 'משפחה', participants: [] } }), groupMetadata: async () => { throw new Error('left'); } }; };
  const wait = (ms) => new Promise((ok) => { setTimeout(ok, ms); }); wa = createWa({ db: r.db, file: join(mkdtempSync(join(tmpdir(), 'kcb-s-')), 's.db'), socket, calm: 30, onMessage() {}, onHistory: (x) => r.b.fromHistory(x) });
  await wa.connect(); ev.emit('connection.update', { connection: 'open' }); await wait(30); assert.equal(asked, true);
  const M = (id, text, s, more) => ({ key: { remoteJid: '1@g.us', id, fromMe: false, participant: '9@lid' }, message: { conversation: text }, messageTimestamp: at + s, pushName: 'דנה', ...more });
  ev.emit('messaging-history.set', { chats: [], contacts: [], messages: [M('Z', 'תשובה לבקשה', 9)] }); await wait(60); await r.settle(); assert.equal(r.g.messages.length, 0);
  const info = { groupHistoryIndividualMessageInfo: { bundleMessageKey: { id: 'B' } } }; ev.emit('messaging-history.set', { chats: [], contacts: [], messages: [M('B2', 'שנייה', 60, info), M('B1', 'ראשונה', 0, info)] }); await wait(80); await r.settle();
  assert.deepEqual(r.texts().slice(1, 3), ['*דנה · 12.3.2026, 14:05*\nראשונה', '*דנה · 12.3.2026, 14:06*\nשנייה']); await wa.stop();
});
