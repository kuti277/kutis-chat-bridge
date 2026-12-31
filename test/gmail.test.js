import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowser, findBrowser } from '../src/browser.js';
import { createGmail, mark } from '../src/gmail.js';
import { openDb } from '../src/db.js';
import * as page from '../src/page.js';

const msg = (id, inner, o = {}) => `<div data-topic-id="${id}"><div data-id="${id}" data-user-id="${o.user || 7}"><span data-member-id="user/${o.kind || 'human'}/${o.user || 7}" data-name="דנה כהן" data-hovercard-id="dana@x.co">דנה</span><i data-absolute-timestamp="${o.at || 1798409348502}"></i>${inner}</div></div>`;
const body = (h) => `<div jsname="bgckF">${h}</div>`;
const DL = 'https://chat.google.com/api/get_attachment_url?url_type=DOWNLOAD_URL&amp;attachment_token=';
const html = `<title>x</title><div style="height:20px"><span jsname="dfY7oc"><span><bdi>צוות <img data-emoji="🤖" alt="🤖" src="data:,"></bdi></span></span></div><div role="listitem" data-group-id="space/AAA" data-display-timestamp="5"><span><bdi>050-111 2222 <img alt="🤖" src="data:,"></bdi></span><bdi>טקסט</bdi></div><div role="listitem" data-group-id="space/AAA" data-display-timestamp="4">שורה בדף הבית</div><div role="listitem" data-group-id="dm/BBB" data-display-timestamp="6">b</div>
${msg('m1', body('<span style="font-weight: bold;">דנה</span><br>שלום <img data-emoji="😀" alt="😀" src="data:,"> <a href="https://a.co/x">קישור</a> <a href="https://b.co">https://b.co</a>'))}
${msg('m2', `<div role="button" aria-label="תמונה, a.png."><img alt="a.png" src="data:,"></div>`)}
${msg('m3', `<div data-media-type="video" data-media-url="https://chat.google.com/v?content_type=video%2Fwebm"></div><a href="${DL}1">x</a><a href="${DL}1">y</a>`)}
${msg('m4', `<div><div role="button" aria-label="אודיו, s.mp3." title="s.mp3"></div><a href="${DL}2">x</a></div><div role="button" aria-label="Text, b.txt." title="b.txt"></div>`)}
${msg('m5', body('בוט'), { kind: 'bot', user: 9 })}
${msg('m7', '<div data-chip-index="0"><div role="button" aria-label="תמונה, ."><img src="https://lh4.googleusercontent.com/proxy/abc"></div></div>')}
${msg('m8', '<div data-chip-index="0"><a href="https://a.co">a</a><div role="button" aria-label="תמונה, ."><img src="https://lh4.googleusercontent.com/proxy/def"></div></div>')}
${msg('m9', '<div data-media-url="https://chat.google.com/api/get_attachment_url?t=1" data-duration-ms="2"><div data-media-type="audio" data-media-url="https://chat.google.com/api/get_attachment_url?t=1"><button aria-label="הפעלה"></button></div></div><div role="button" aria-label=" הצגה או הסתרה של התמליל"></div>')}
${msg('m10', body(`<div aria-hidden="true" data-message-part="1"><span style="position:absolute;width:1px;height:1px;overflow:hidden">התחלת הציטוט</span><div><div data-is-same-group-quote="true" data-can-navigate-to-original-message="true"><span style="position:absolute;width:1px;height:1px;overflow:hidden">התחלת הציטוט</span><div><div data-member-id="user/human/8" data-name="רות" aria-hidden="true"><img alt="" src="data:,"></div><span style="position:absolute;width:1px;height:1px;overflow:hidden">ממי נשלחה ההודעה?</span><span role="presentation" data-member-id="user/human/8" data-name="רות"><span>רות</span><span style="position:absolute;width:1px;height:1px;overflow:hidden">,</span><span><span role="presentation" aria-label="x"></span><div role="tooltip" aria-hidden="true">משתמש חיצוני שלא מנוהל על ידי אדמין</div></span></span></div><div><div>שורה ראשונה<br>שורה שנייה</div></div><span style="position:absolute;width:1px;height:1px;overflow:hidden">סוף הציטוט אפשר להקיש על L</span></div></div><span style="position:absolute;width:1px;height:1px;overflow:hidden">סוף הציטוט</span></div>מה זה?`))}
<div data-is-detailed-thread-view="true">${msg('m6', body('בשרשור'))}</div><div role="textbox" contenteditable="true">טיוטה ישנה</div>`;

test('the chat page is read correctly', { skip: !findBrowser() && 'no browser' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kcb-b-')), b = createBrowser({ dir, extra: ['--headless=new'] });
  try {
    await b.start(); const t = await b.tab(); const { frameTree } = await t.cmd('Page.getFrameTree'); await t.cmd('Page.setDocumentContent', { frameId: frameTree.frame.id, html });
    const l = await t.run(page.messages);
    assert.deepEqual(l.map((m) => m.id), ['m1', 'm2', 'm3', 'm4', 'm5', 'm7', 'm8', 'm9', 'm10']); assert.deepEqual(l.map((m) => m.gifs.length), [0, 0, 0, 0, 0, 1, 0, 0, 0]);
    assert.equal(l[8].text, 'מה זה?'); assert.deepEqual(l[8].quote, { name: 'רות', text: 'שורה ראשונה\nשורה שנייה' }); assert.equal(l[0].quote, undefined); // the words for a screen reader stay out assert.deepEqual(l[7].files, [{ name: 'UserRecording.m4a', type: 'audio/mp4' }]);
    assert.equal(l[0].text, '*דנה*\nשלום 😀 קישור (https://a.co/x) https://b.co'); assert.equal(l[0].email, 'dana@x.co');
    assert.deepEqual(l.slice(1, 4).map((m) => m.files), [[{ name: 'a.png', type: '' }], [{ name: '', type: 'video/webm' }], [{ name: 's.mp3', type: '' }, { name: 'b.txt', type: '' }]]);
    assert.equal(l[4].human, false); assert.deepEqual(await t.run(page.rows), { AAA: 5 }); assert.deepEqual(await t.run(page.names), { AAA: '050-111 2222 🤖' }); assert.equal(await t.run(page.title), 'צוות 🤖'); assert.ok((await t.run(page.titlePlace)).x > 0);
    assert.ok((await t.run(page.messages, 'm2', 0)).x > 0); assert.equal(await t.run(page.messages, 'm2', 4), null);
    await t.run(() => { document.addEventListener('click', (e) => { e.preventDefault(); window.hit = e.target.href; }, { once: true }); }); assert.deepEqual(await t.run(page.messages, 'm9', 0), { clicked: true }); assert.equal(await t.run(() => window.hit), 'https://chat.google.com/api/get_attachment_url?t=1');
    assert.equal(await t.run(page.allowOutside), false); await t.run(() => { document.body.insertAdjacentHTML('beforeend', '<div role="dialog"><input type="checkbox"></div>'); }); assert.equal(await t.run(page.allowOutside, true), false); assert.equal(await t.run(page.allowOutside), true); assert.equal(await t.run(page.allowOutside, true), true); assert.equal(await t.run(page.allowOutside), true); assert.equal(await t.run(page.allowOutside, true), true);
    assert.equal(await t.run(page.clearBox), true); assert.equal(await t.run(() => document.querySelector('[role=textbox]').innerText.trim()), '');
  } finally { await b.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});
test('own messages carry a signature that is invisible, stable and unique', () => {
  assert.match(mark('a'), /^[\u2061-\u2064]{20}$/); assert.equal(mark('a'), mark('a')); assert.equal(new Set(Array.from({ length: 2000 }, (_, i) => mark(`m${i}`))).size, 2000);
});
test('a signed-out page holds the messages instead of losing them', async () => {
  const db = openDb(':memory:'); db.set('m_account', { id: '1', email: 'a@gmail.com', name: 'א' });
  const tab = { run: async () => ({ host: 'accounts.google.com' }), cmd: async () => ({}) };
  const g = createGmail({ db, dir: mkdtempSync(join(tmpdir(), 'kcb-g-')), browser: { on() {}, running: () => true, signingIn: () => 0, available: () => true, start: async () => {}, tab: async () => tab, send: async () => ({}), close: async () => {} } });
  assert.equal(g.ready(), true); await assert.rejects(g.post('spaces/A', { id: 'x', text: 'y' }), (e) => !e.permanent); assert.equal(g.ready(), false); assert.equal(g.status().expired, true);
});
