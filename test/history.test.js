import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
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
