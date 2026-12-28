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

const ME = '972500000000@s.whatsapp.net', nap = () => new Promise((r) => { setTimeout(r, 40); });
const g = (id, more = {}) => ({ id: `${id}@g.us`, subject: `קבוצה ${id}`, participants: [{ id: '5@lid', phoneNumber: ME }], ...more });
test('only groups that are new to me are announced, once, also after being offline', async () => {
  const db = openDb(':memory:'), seen = [], list = [g(1), g(2)]; let ev;
  const socket = () => { ev = new EventEmitter(); return { ev, user: { id: '972500000000:3@s.whatsapp.net', lid: '5:3@lid' }, connect: async () => {}, disconnect: async () => {}, groupFetchAllParticipating: async () => Object.fromEntries(list.map((x) => [x.id, x])), groupMetadata: async (id) => list.find((x) => x.id === id) }; };
  const wa = createWa({ db, file: join(mkdtempSync(join(tmpdir(), 'kcb-w-')), 's.db'), socket, onMessage() {}, onGroup: (x) => seen.push(x.name) });
  const start = async () => { await wa.connect(); ev.emit('connection.update', { connection: 'open' }); await nap(); };
  await start(); assert.deepEqual(seen, []); // the groups I already had stay closed until someone writes
  list.push(g(3)); ev.emit('group-participants.update', { id: '3@g.us', action: 'add', participants: [{ id: '5@lid' }] }); ev.emit('groups.upsert', [g(3)]); await nap(); assert.deepEqual(seen, ['קבוצה 3']);
  ev.emit('group-participants.update', { id: '1@g.us', action: 'add', participants: [{ id: '9@lid' }] }); await nap(); assert.equal(seen.length, 1); // someone else joined a group I know
  await wa.stop(); list.push(g(4), g(5, { isCommunity: true })); await start(); assert.deepEqual(seen, ['קבוצה 3', 'קבוצה 4']);
  await wa.stop();
});
test('a new group opens a space without a message, waits while google is offline, and respects the settings', async () => {
  const db = openDb(':memory:'), G = fakeGoogle(), wa = fakeWa(), settings = { active: true, groups: true, privateChats: true, namesInPrivate: true, myName: '', members: [] }; let shift = 0;
  db.set('g_client', { id: 'c', secret: 's' }); db.set('g_token', 'r'); db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'א' });
  const b = createBridge({ db, wa, gc: createGoogle({ db, fetch: G.fetch, gap: 0 }), settings: () => settings, now: () => Date.now() + shift, pause: 0 });
  G.fail = () => 'net'; assert.equal(b.fromGroup({ id: '3@g.us', name: 'חדשה' }), true); await b.idle(); assert.equal(G.spaces.length, 0);
  G.fail = null; shift = 600_000; await b.tick(); await b.idle(); assert.deepEqual(G.spaces.map((s) => s.displayName), ['חדשה']); assert.equal(G.messages.length, 0);
  assert.equal(b.fromGroup({ id: '3@g.us', name: 'חדשה' }), false);
  await b.fromWhatsApp({ ids: ['3@g.us'], id: 'x', fromMe: false, authors: ['7@lid'], author: 'יוסי', isGroup: true, chatName: 'חדשה', at: Date.now(), raw: { key: { id: 'x', remoteJid: '3@g.us' }, message: { conversation: 'היי' } } }); await b.idle();
  assert.equal(G.spaces.length, 1); assert.equal(G.messages.length, 1);
  settings.groups = false; assert.equal(b.fromGroup({ id: '4@g.us', name: 'כבוי' }), false);
});

test('a group that gets another name in whatsapp renames its space, also after being offline', async () => {
  const db = openDb(':memory:'), G = fakeGoogle(), settings = { active: true, groups: true, privateChats: true, namesInPrivate: true, myName: '', members: [] }, list = [g(1), g(2)]; let ev, b;
  db.set('g_client', { id: 'c', secret: 's' }); db.set('g_token', 'r'); db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'א' });
  const socket = () => { ev = new EventEmitter(); return { ev, user: { id: '972500000000:3@s.whatsapp.net', lid: '5:3@lid' }, connect: async () => {}, disconnect: async () => {}, groupFetchAllParticipating: async () => Object.fromEntries(list.map((x) => [x.id, x])), groupMetadata: async (id) => list.find((x) => x.id === id) }; };
  const wa = createWa({ db, file: join(mkdtempSync(join(tmpdir(), 'kcb-n-')), 's.db'), socket, onMessage() {}, onRename: (x) => b.renamed(x) }); b = createBridge({ db, wa, gc: createGoogle({ db, fetch: G.fetch, gap: 0 }), settings: () => settings, pause: 0 });
  const start = async () => { await wa.connect(); ev.emit('connection.update', { connection: 'open' }); await nap(); await b.idle(); };
  await b.open('1@g.us', 'קבוצה 1', true); await start(); assert.equal(G.spaces[0].displayName, 'קבוצה 1');
  ev.emit('groups.update', [{ id: '1@g.us', subject: 'שם חדש' }]); await nap(); await b.idle(); assert.equal(G.spaces[0].displayName, 'שם חדש'); assert.equal(db.one('SELECT name FROM links').name, 'שם חדש');
  await wa.stop(); list[0] = g(1, { subject: 'שם שלישי' }); await start(); assert.equal(G.spaces[0].displayName, 'שם שלישי');
  ev.emit('groups.update', [{ id: '2@g.us', subject: 'לא מחוברת' }, { id: '1@g.us', announce: true }]); await nap(); await b.idle(); assert.equal(G.spaces.length, 1); await wa.stop();
});
