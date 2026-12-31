import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.js';
import { fakeGoogle, fakeWa } from './fakes.js';

const post = (u, b) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });

test('the browser-in-a-call list and settings are kept by the bridge and managed from its own screen', async () => {
  const data = mkdtempSync(join(tmpdir(), 'kcb-test-')), boot = () => startServer({ port: 0, data, waFactory: () => fakeWa(), googleFetch: fakeGoogle().fetch });
  let s = await boot(), url = `http://127.0.0.1:${s.port}`;
  try {
    assert.equal((await fetch(`${url}/meet.js`)).status, 200);
    let m = await (await fetch(`${url}/api/meet`)).json(); assert.equal(m.settings.on, false); assert.deepEqual(m.users, []); assert.deepEqual(m.calls, []);
    const bad = await post(`${url}/api/meet/settings`, { room: 'https://example.org/abc' }); assert.equal(bad.status, 400); assert.match((await bad.json()).error, /Meet/);
    assert.equal((await post(`${url}/api/meet/user`, { name: ' ' })).status, 400); assert.equal((await post(`${url}/api/meet/user`, { name: 'דנה', phone: '12' })).status, 400);
    assert.equal((await post(`${url}/api/meet/settings`, { on: true, room: 'meet.google.com/abc-defg-hij', allow: 'https://www.Example.org/x\nkikar.co.il', sites: 'הבנק = bank.example' })).status, 200);
    assert.equal((await post(`${url}/api/meet/user`, { name: 'דנה כהן', phone: '050-1234567' })).status, 200); assert.equal((await post(`${url}/api/meet/user`, { name: 'יוסי', room: 'https://meet.google.com/xyz-abcd-efg', view: 'wide' })).status, 200);
    await s.close(); s = await boot(); url = `http://127.0.0.1:${s.port}`; // everything survives a restart
    m = await (await fetch(`${url}/api/meet`)).json();
    assert.deepEqual(m.settings.allow, ['example.org', 'kikar.co.il']); assert.deepEqual(m.settings.sites, { 'הבנק': 'https://bank.example' }); assert.equal(m.settings.room, 'abc-defg-hij');
    assert.deepEqual(m.users.map((u) => [u.name, u.phone, u.room, u.view]), [['דנה כהן', '972501234567', '', ''], ['יוסי', '', 'xyz-abcd-efg', 'wide']]);
    assert.deepEqual(m.calls.map((c) => [c.code, c.state]), [['abc-defg-hij', 'off'], ['xyz-abcd-efg', 'off']]); // no Google sign-in here, so the bridge is in no call
    // the word "דפדפן" in a private WhatsApp message from a listed phone is answered with that person's link
    const meet = s.meet, seen = (ids, text, more = {}) => meet.heard({ ids, isGroup: false, fromMe: false, raw: { key: { remoteJid: ids[0] }, message: { conversation: text } }, ...more });
    assert.equal(seen(['972501234567@s.whatsapp.net'], 'מה נשמע'), false); assert.equal(seen(['972509999999@s.whatsapp.net'], 'דפדפן'), false); assert.equal(seen(['972501234567@s.whatsapp.net'], 'דפדפן', { isGroup: true }), false);
    assert.equal(seen(['972501234567@s.whatsapp.net'], ' דפדפן '), true);
    // filtering: a general profile, more profiles, block lists that are filled from a file, and a profile per person
    assert.deepEqual(m.profiles.map((x) => [x.id, x.name, x.adult]), [[0, 'כללי', false]], 'no blocking until the owner switches it on'); assert.equal(m.settings.ask, 'all'); assert.equal(m.settings.auto, true, 'links are made by the bridge itself unless the owner says otherwise'); assert.equal((await (await post(`${url}/api/meet/settings`, { auto: false })).json()).auto, false); assert.equal((await (await post(`${url}/api/meet/settings`, { auto: true })).json()).auto, true); assert.equal((await (await post(`${url}/api/meet/settings`, { ask: 'list' })).json()).ask, 'list'); assert.deepEqual(m.profiles[0].only, ['example.org', 'kikar.co.il']); assert.deepEqual(m.lists, []);
    const list = await (await post(`${url}/api/meet/list`, { name: 'הימורים', text: '0.0.0.0 casino.example\n||bets.example^\n# note\npoker.example' })).json(); assert.equal(list.count, 3);
    assert.equal((await (await post(`${url}/api/meet/list`, { id: list.id, text: 'poker.example\nlotto.example' })).json()).count, 4, 'a second piece is added to the same list');
    assert.equal((await post(`${url}/api/meet/list`, { name: 'הימורים' })).status, 400);
    const kids = await (await post(`${url}/api/meet/profile`, { name: 'ילדים', adult: true, lists: [list.id, 999], words: 'קזינו, הימורים', only: 'kids.example' })).json(); assert.deepEqual([kids.id, kids.lists, kids.words, kids.only], [1, [list.id], ['קזינו', 'הימורים'], ['kids.example']]);
    assert.equal((await post(`${url}/api/meet/profile`, { id: 0, adult: true, words: 'x' })).status, 200); assert.equal((await post(`${url}/api/meet/profile`, { name: 'ילדים' })).status, 400); assert.equal((await post(`${url}/api/meet/profile/remove`, { id: 0 })).status, 400);
    assert.equal((await post(`${url}/api/meet/user`, { ...m.users[1], on: true, profile: 1 })).status, 200); assert.equal((await post(`${url}/api/meet/user`, { ...m.users[1], on: true, profile: 5 })).status, 400);
    await s.close(); s = await boot(); url = `http://127.0.0.1:${s.port}`; let f = await (await fetch(`${url}/api/meet`)).json();
    assert.deepEqual(f.profiles.map((x) => [x.id, x.name, x.adult]), [[0, 'כללי', true], [1, 'ילדים', true]]); assert.equal(f.settings.ask, 'list'); assert.deepEqual(f.lists.map((l) => [l.name, l.n]), [['הימורים', 4]]); assert.equal(f.users.find((u) => u.name === 'יוסי').profile, 1); assert.deepEqual(f.settings.words, ['x']);
    assert.equal((await post(`${url}/api/meet/list/remove`, { id: list.id })).status, 200); assert.equal((await post(`${url}/api/meet/profile/remove`, { id: 1 })).status, 200); f = await (await fetch(`${url}/api/meet`)).json();
    assert.deepEqual(f.lists, []); assert.equal(f.profiles.length, 1); assert.equal(f.users.find((u) => u.name === 'יוסי').profile, 0, 'whoever had the removed profile is back on the general one');
    const id = m.users[0].id; assert.equal((await post(`${url}/api/meet/user/remove`, { id })).status, 200); assert.equal((await (await fetch(`${url}/api/meet`)).json()).users.length, 1);
  } finally { await s.close(); }
});
