import test from 'node:test';
import assert from 'node:assert/strict';
import { splitTags } from '../src/text.js';
import { openDb } from '../src/db.js';
import { createGoogle } from '../src/google.js';
import { createBridge } from '../src/bridge.js';
import { fakeGoogle, fakeWa } from './fakes.js';

const people = [{ id: 'a', names: ['דנה כהן', '972501112222', '0501112222'] }, { id: 'b', names: ['דנה לוי'] }, { id: 'c', names: ['Yossi Levi'] }];
const tags = (t) => splitTags(t, people).filter((x) => x.id).map((x) => `${x.id}:${x.text}`);
test('names after @ are matched carefully', () => {
  assert.deepEqual(tags('היי @דנה כהן, ו@yossi'), ['a:@דנה כהן']); // glued to a letter is not a tag
  assert.deepEqual(tags('@yossi levi @0501112222'), ['c:@yossi levi', 'a:@0501112222']);
  assert.deepEqual(tags('@דנה מה קורה'), []); // two people share the first name
  assert.deepEqual(tags('@Yossi בוא'), ['c:@Yossi']);
  assert.deepEqual(tags('mail@yossi.com @דנה כהנים @מישהו'), []);
  assert.equal(splitTags('א @Yossi ב', people).map((x) => x.text).join(''), 'א @Yossi ב');
});
function rig() {
  const db = openDb(':memory:'), g = fakeGoogle(), wa = fakeWa();
  db.set('g_client', { id: 'c', secret: 's' }); db.set('g_token', 'r'); db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'קותי ששון' });
  const bridge = createBridge({ db, wa, gc: createGoogle({ db, fetch: g.fetch, gap: 0 }), pause: 0, settings: () => ({ active: true, groups: true, privateChats: true, namesInPrivate: true, myName: '', members: [] }) });
  wa.people = [{ id: '777@lid', names: ['יוסי לוי', '972501112222'] }]; let n = 0;
  return { g, wa, settle: async () => { await bridge.tick(); await bridge.idle(); }, from: (message) => { const id = `T${++n}`; return bridge.fromWhatsApp({ ids: ['12@g.us'], id, fromMe: false, authors: ['777@lid'], author: 'יוסי לוי', isGroup: true, chatName: 'משפחה', at: Date.now(), raw: { key: { id, remoteJid: '12@g.us' }, message } }); } };
}
test('a chat user tags a whatsapp participant, also in a caption', async () => {
  const r = rig(); await r.from({ conversation: 'x' }); await r.settle();
  r.g.say('spaces/S1', { text: 'תבדוק @יוסי לוי בבקשה' }); await r.settle();
  assert.equal(r.wa.sent[0].content.text, '*דנה כהן*\nתבדוק @777 בבקשה'); assert.deepEqual(r.wa.sent[0].content.mentions, ['777@lid']);
  r.g.say('spaces/S1', { text: 'סתם @אחר' }); await r.settle(); assert.equal(r.wa.sent[1].content.mentions, undefined);
});
test('whatsapp tags reach chat: my own number, and someone who wrote there', async () => {
  const r = rig(); await r.from({ conversation: 'x' }); await r.settle(); r.g.say('spaces/S1', { text: 'היי' }); await r.settle();
  await r.from({ extendedTextMessage: { text: '@972500000000 ראית?', contextInfo: { mentionedJid: ['972500000000@s.whatsapp.net'] } } });
  await r.from({ conversation: 'תודה @דנה כהן' }); await r.from({ conversation: '<users/all> @כולם' }); await r.settle();
  assert.deepEqual(r.g.messages.slice(2).map((m) => m.text.split('\n')[1]), ['<users/1> ראית?', 'תודה <users/77>', '<\u200busers/all> @כולם']);
});
