import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { createGoogle } from '../src/google.js';
import { createBridge } from '../src/bridge.js';
import { createMail, readMail } from '../src/mail.js';
import { fakeGoogle, fakeMail, fakeWa } from './fakes.js';

const GROUP = '12036@g.us', GUEST = 'guest@example.test', OTHER = 'other@example.test';
async function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'kcb-fol-')), db = openDb(':memory:'), g = fakeGoogle(), wa = fakeWa(), srv = await fakeMail(), mail = createMail({ db, pause: [10, 10] }); let n = 0, k = 0;
  db.set('g_client', { id: 'c', secret: 's' }); db.set('g_token', 'r'); db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'אני בגוגל' });
  const settings = { active: true, groups: true, privateChats: true, namesInPrivate: true, history: false, myName: '', members: [] };
  const bridge = createBridge({ db, wa, gc: createGoogle({ db, fetch: g.fetch, gap: 0 }), settings: () => settings, pause: 0, mail, keep: (buf) => { const p = join(dir, `f${++k}`); writeFileSync(p, buf); return p; } });
  wa.people = [{ id: '777@lid', names: ['יוסי לוי', '972501112222'] }];
  const r = { db, g, wa, srv, mail, bridge, dir, settings };
  r.settle = async () => { for (let i = 0; i < 3; i++) { await bridge.tick(); await bridge.idle(); await mail.idle(); } };
  r.from = (message, more = {}) => { const id = more.id || `W${++n}`; return bridge.fromWhatsApp({ ids: [GROUP], id, fromMe: false, authors: ['777@lid'], author: 'יוסי לוי', isGroup: true, chatName: 'משפחה', at: Date.now(), ...more, raw: { key: { id, remoteJid: GROUP }, message } }); };
  r.letters = (to = GUEST) => srv.sent.filter((s) => s.to === to).map((s) => readMail(s.raw));
  r.answer = (letter, text, { from = GUEST, extra = '', file } = {}) => srv.arrive(`From: Guest <${from}>\nTo: ${srv.user}\nSubject: Re: x\nMessage-ID: <a${srv.uid + 1}@mail.example.test>\n${letter ? `In-Reply-To: <${letter.id}>\nReferences: <${letter.id}>\n` : ''}${extra}Content-Type: multipart/mixed; boundary=bb\n\n--bb\nContent-Type: text/plain; charset=utf-8\n\n${text}\n\nOn Tue, Dec 29, 2026 at 7:46 PM someone <${srv.user}> wrote:\n> earlier words\n${file ? `--bb\nContent-Type: application/pdf; name="${file}"\nContent-Disposition: attachment; filename="${file}"\nContent-Transfer-Encoding: base64\n\n${Buffer.from('%PDF-1.4 a small file').toString('base64')}\n` : ''}--bb--\n`);
  r.read = async () => { await mail.poll((m) => bridge.fromMail(m)); await r.settle(); };
  r.end = async () => { await mail.idle(); await srv.close(); db.close(); rmSync(dir, { recursive: true, force: true }); };
  return r;
}
const errors = (r) => r.db.all("SELECT what, detail FROM log WHERE level='error'").map((x) => `${x.what}: ${x.detail}`);

test('a person joined to a chat by mail gets every message in one thread, with files, and is told when tagged', async () => {
  const r = await rig();
  try {
    await r.from({ conversation: 'ראשונה' }); await r.settle();
    await assert.rejects(r.bridge.mailAdd(GROUP, GUEST, 'משה לוי'), /קודם מגדירים/); await r.mail.save(r.srv.settings);
    await assert.rejects(r.bridge.mailAdd(GROUP, 'not-an-address', 'x'), /לא תקינה/); await assert.rejects(r.bridge.mailAdd(GROUP, GUEST, ''), /חסר שם/);
    await assert.rejects(r.bridge.mailAdd('none@g.us', GUEST, 'x'), /לא נמצאה/); await assert.rejects(r.bridge.mailAdd(GROUP, r.srv.user, 'x'), /הגשר עצמו/);
    await r.bridge.mailAdd(GROUP, ' Guest@Example.test ', 'משה לוי'); await assert.rejects(r.bridge.mailAdd(GROUP, GUEST, 'שוב'), /כבר מצורפת/);
    const [hello] = r.letters(); assert.equal(hello.subject, 'משפחה'); assert.match(hello.text, /שלום משה לוי,\nצירפו אותך לשיחה "משפחה"/); assert.match(hello.text, /קותיס מערכות תקשורת$/); assert.match(hello.id, /^kcb\.[0-9a-f]{24}\.0@example\.test$/);

    await r.from({ conversation: 'מה נשמע?' }); await r.from({ conversation: 'תענה לי @משה לוי בבקשה' });
    r.wa.files.set('PIC', Buffer.from('jpeg-bytes')); await r.from({ imageMessage: { mimetype: 'image/jpeg', fileLength: 10, caption: 'תראו' } }, { id: 'PIC' }); await r.settle();
    r.g.say('spaces/S1', { text: 'אני בדרך' }); await r.settle();
    const got = r.letters().slice(1);
    assert.deepEqual(got.map((m) => [m.fromName, m.text]), [['יוסי לוי · משפחה', 'מה נשמע?'], ['יוסי לוי · משפחה', '🔔 תייגו אותך בהודעה הזאת\nתענה לי @משה לוי בבקשה'], ['יוסי לוי · משפחה', 'תראו'], ['דנה כהן · משפחה', 'אני בדרך']]);
    assert.ok(got.every((m) => m.subject === 'משפחה' && m.refs[0] === hello.id), 'one thread: the same subject, and every letter points at the first');
    assert.deepEqual(got.map((m) => Number(m.id.split('.')[2].split('@')[0])), [1, 2, 3, 4]); assert.equal(got[2].files[0].buf.toString(), 'jpeg-bytes'); assert.equal(got[2].files[0].mime, 'image/jpeg');

    const key = { remoteJid: GROUP, id: 'W2' }; await r.from({ protocolMessage: { type: 14, key, editedMessage: { conversation: 'מה נשמע היום?' } } }); await r.from({ reactionMessage: { key, text: '👍' } }); await r.settle();
    assert.deepEqual(r.letters().slice(5).map((m) => m.text), ['✏️ מה נשמע היום?'], 'a correction arrives, a thumbs-up is not worth a letter');
    assert.equal(r.bridge.mailRemove(GROUP, GUEST), 1); await r.from({ conversation: 'אחרי ההסרה' }); await r.settle(); assert.equal(r.letters().length, 6);
    assert.deepEqual(errors(r), []);
  } finally { await r.end(); }
});

test('an answer by mail is written in WhatsApp and in Chat under the name, tags someone, and reaches the other followers only', async () => {
  const r = await rig();
  try {
    await r.mail.save(r.srv.settings); await r.from({ conversation: 'ראשונה' }); await r.settle();
    await r.bridge.mailAdd(GROUP, GUEST, 'משה לוי'); await r.bridge.mailAdd(GROUP, OTHER, 'רות');
    await r.from({ conversation: 'מי מגיע?' }); await r.settle(); const last = r.letters().at(-1), before = r.wa.sent.length;

    r.answer(last, 'אני מגיע @יוסי לוי\nעם הקבלה', { file: 'קבלה.pdf' }); await r.read();
    const sent = r.wa.sent.slice(before); assert.equal(sent.length, 1); assert.ok(sent.every((s) => s.jid === GROUP));
    assert.equal(sent[0].content.caption, '*משה לוי · מייל*\nאני מגיע @777\nעם הקבלה'); assert.deepEqual(sent[0].content.mentions, ['777@lid']);
    assert.equal(sent[0].content.fileName, 'קבלה.pdf'); assert.equal(sent[0].content.document.toString(), '%PDF-1.4 a small file');
    const chat = r.g.messages.at(-1); assert.equal(chat.text, '*משה לוי · מייל*\nאני מגיע @יוסי לוי\nעם הקבלה'); assert.equal(chat.attachment[0].contentName, 'קבלה.pdf');
    assert.equal(r.letters(GUEST).length, 2, 'the writer does not get their own words back'); const copy = r.letters(OTHER).at(-1); assert.equal(copy.fromName, 'משה לוי · מייל · משפחה'); assert.equal(copy.text, 'אני מגיע @יוסי לוי\nעם הקבלה'); assert.equal(copy.files[0].name, 'קבלה.pdf');
    await r.settle(); await r.settle(); assert.equal(r.wa.sent.length, before + 1, 'what the bridge wrote in Chat does not come back to WhatsApp'); assert.deepEqual([...r.srv.seen], [1]);

    r.g.say('spaces/S1', { text: 'תודה @רות', quotedMessageMetadata: { name: chat.name } }); await r.settle();
    const reply = r.wa.sent.at(-1); assert.equal(reply.quoted.key.id, sent[0].id, 'an answer in Chat points at the same message in WhatsApp'); assert.match(r.letters(OTHER).at(-1).text, /^🔔 תייגו אותך/); assert.doesNotMatch(r.letters(GUEST).at(-1).text, /🔔/);

    const n = r.wa.sent.length;
    r.answer(last, 'מתחזה', { from: 'stranger@example.test' }); r.answer(null, 'בלי שרשור'); r.answer(last, 'אני בחופשה', { extra: 'Auto-Submitted: auto-replied\n' }); r.answer(last, ''); await r.read();
    assert.equal(r.wa.sent.length, n, 'another address, a letter outside the thread, an automatic answer and an empty one are not passed');
    assert.deepEqual(errors(r), ['מייל לא הועבר: תשובה בשרשור של משה לוי הגיעה מכתובת אחרת', 'מייל לא הועבר: משה לוי כתב/ה מחוץ לשרשור. כדי לכתוב לשיחה משיבים למייל שהגיע ממנה']);
    r.settings.active = false; r.answer(last, 'כשהגשר כבוי'); await r.read(); r.settings.active = true; await r.read(); assert.equal(r.wa.sent.length, n);
    assert.equal(readdirSync(r.dir).length, 1);
  } finally { await r.end(); }
});

test('the earlier messages of a chat are sent as letters, oldest first, each with its writer and date, and never twice', async () => {
  const r = await rig();
  try {
    await r.mail.save(r.srv.settings); await r.from({ conversation: 'ישנה אחת' }); await r.settle(); r.g.say('spaces/S1', { text: 'ישנה שתיים' }); await r.settle(); r.wa.files.set('P', Buffer.from('old-picture')); await r.from({ imageMessage: { mimetype: 'image/jpeg', fileLength: 11 } }, { id: 'P' }); await r.settle();
    await r.bridge.mailAdd(GROUP, GUEST, 'משה לוי', true); await r.settle();
    const old = r.letters().slice(1); assert.deepEqual(old.map((m) => m.fromName), ['יוסי לוי · משפחה', 'דנה כהן · משפחה', 'יוסי לוי · משפחה']);
    assert.match(old[0].text, /^🕓 \d+\.\d+\.\d{4}, \d\d:\d\d\nישנה אחת$/); assert.match(old[1].text, /\nישנה שתיים$/); assert.equal(old[2].files[0].buf.toString(), 'old-picture'); assert.ok(old.every((m) => m.refs[0] === r.letters()[0].id));
    await r.from({ conversation: 'חדשה' }); await r.settle(); r.bridge.mailHistory(GROUP, GUEST); await r.settle();
    assert.deepEqual(r.letters().slice(4).map((m) => m.text.split('\n').at(-1)), ['חדשה', 'חדשה'], 'asked again, only what was not sent this way yet goes out');
    assert.throws(() => r.bridge.mailHistory(GROUP, OTHER), /לא מצורפת/); assert.deepEqual(errors(r), []);
  } finally { await r.end(); }
});
