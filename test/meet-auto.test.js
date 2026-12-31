import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { createMeet } from '../src/meet/index.js';

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

/*
 * Automatic links: the owner pastes nothing. Whoever is added to the list gets a call of their own, made by the bridge,
 * and the link and the code go to their mail. Google and the mail are stand-ins here, so nothing leaves this computer.
 */
test('the bridge makes each person a call of their own and mails them the link and the code', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kcb-meet-auto-')), db = openDb(join(dir, 'bridge.db')), NEW = 'http://meet.invalid/new';
  let made = 0, down = false, broken = false, box = false; const letters = [], asked = [];
  const makeRoom = ({ url }) => ({ start: async () => { if (url === NEW) { asked.push(Date.now()); if (down) throw new Error('Google does not answer'); } }, state: async () => ({ path: `/aaa-bbbb-cc${'abcdefgh'[made++]}` }), join: async () => {}, stop: async () => {}, open: () => true });
  const browser = { available: () => true, running: () => true, on: () => () => {} };
  const meet = createMeet({ db, browser, me: () => 'Bridge', makeRoom, newUrl: NEW, calm: 0, linkEvery: 1, mail: (m) => { if (broken) throw new Error('the mail server is down'); letters.push(m); }, mailReady: () => box });
  const id = (name) => meet.users().find((u) => u.name === name), round = async () => { await meet.watch(); await wait(40); }, same = (u, more) => ({ id: u.id, name: u.name, phone: u.phone, room: u.room, view: u.view, on: true, ...more });
  try {
    const st = meet.api['POST meet/settings']({ on: true, code: true }); assert.equal(st.auto, true, 'on unless the owner switches it off'); assert.equal(meet.api['GET meet']().mail, false, 'the mailbox of the bridge is not set up yet');
    meet.api['POST meet/user']({ name: 'דנה', email: 'dana@example.org', span: 60 }); meet.api['POST meet/user']({ name: 'יוסי' });
    assert.equal(id('דנה').room, '', 'nobody pasted a link');

    await round(); assert.equal(id('דנה').room, 'aaa-bbbb-cca', 'the bridge made the call by itself'); assert.equal(letters.length, 0, 'the mail waits for the link');
    await round(); assert.equal(letters.length, 0, 'and for a mailbox to send from'); assert.equal(id('דנה').sent, 0); assert.throws(() => meet.api['POST meet/user/send']({ id: id('דנה').id }), /תיבת המייל/); box = true; assert.equal(meet.api['GET meet']().mail, true);
    await round(); assert.equal(letters.length, 1); assert.equal(id('יוסי').room, 'aaa-bbbb-ccb', 'one call at a time, each person their own');
    const first = letters[0]; assert.equal(first.to, 'dana@example.org'); assert.match(first.text, /https:\/\/meet\.google\.com\/aaa-bbbb-cca/); assert.ok(first.text.includes(`קוד ההפעלה שלך: ${id('דנה').code}`));
    assert.match(first.text, /הקוד טוב לשעה/); assert.match(first.text, /קותיס מערכות תקשורת/); assert.ok(id('דנה').sent > 0);
    await round(); await round(); assert.equal(letters.length, 1, 'sent once, and nothing to a person with no address'); assert.equal(asked.length, 2);
    assert.deepEqual([...meet.sessions.keys()].sort(), ['aaa-bbbb-cca', 'aaa-bbbb-ccb'], 'and the bridge waits in both calls');

    // a new code is news: it goes out by itself. Switching a person off and on is not
    meet.api['POST meet/user'](same(id('דנה'), { on: false })); meet.api['POST meet/user'](same(id('דנה'), {})); await round(); assert.equal(letters.length, 1);
    const old = id('דנה').code; meet.api['POST meet/user'](same(id('דנה'), { code: 'new' })); assert.notEqual(id('דנה').code, old); assert.equal(id('דנה').sent, 0);
    await round(); assert.equal(letters.length, 2); assert.ok(letters[1].text.includes(id('דנה').code)); assert.ok(!letters[1].text.includes(old));

    // by hand, from the screen
    assert.throws(() => meet.api['POST meet/user/send']({ id: id('דנה').id }), /דקה/); assert.throws(() => meet.api['POST meet/user/send']({ id: id('יוסי').id }), /כתובת מייל/);
    db.run('UPDATE meet_users SET sent=1 WHERE id=?', id('דנה').id); meet.api['POST meet/user/send']({ id: id('דנה').id }); await wait(20); assert.equal(letters.length, 3);
    await meet.api['POST meet/user/room']({ id: id('יוסי').id }); assert.equal(id('יוסי').room, 'aaa-bbbb-ccc', 'a new link on request');
    assert.equal((await meet.api['POST meet/room/new']({})).room, 'aaa-bbbb-ccd', 'the shared link is made by the bridge too'); assert.equal(meet.settings().room, 'aaa-bbbb-ccd');

    // Google does not answer: it is tried again later, not every few seconds
    down = true; meet.api['POST meet/user']({ name: 'רחל', email: 'rachel@example.org' }); const before = asked.length;
    await round(); await round(); await round(); assert.equal(id('רחל').room, ''); assert.equal(asked.length, before + 1, 'one try, then a pause'); assert.equal(letters.length, 3, 'no link, no mail');
    down = false;

    // the mail server is down: the person is not marked as told, and it is not hammered
    broken = true; meet.api['POST meet/user']({ name: 'מרים', email: 'miriam@example.org', room: 'https://meet.google.com/xyz-abcd-efg' });
    await round(); assert.equal(id('מרים').sent, 0); await round(); assert.equal(id('מרים').sent, 0); broken = false; await round(); assert.equal(letters.length, 3, 'the next try comes later');

    // switched off: links only by hand
    assert.equal(meet.api['POST meet/settings']({ auto: false }).auto, false); meet.api['POST meet/user']({ name: 'לאה', email: 'leah@example.org' }); const calls = asked.length;
    await round(); await round(); assert.equal(id('לאה').room, ''); assert.equal(asked.length, calls); assert.equal(letters.length, 3);
  } finally { await meet.stop(); db.close?.(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may still hold the file for a moment */ } }
});
