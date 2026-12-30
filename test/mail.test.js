import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { buildMail, createMail, ownWords, readMail, validAddress } from '../src/mail.js';
import { fakeMail } from './fakes.js';

const crlf = (s) => Buffer.from(s.replace(/\r?\n/g, '\r\n'));
test('a letter that was written is read back the same: names, words, thread and files', () => {
  const pic = Buffer.from(Array.from({ length: 3000 }, (_, i) => i % 251));
  const raw = buildMail({ from: 'bridge@example.test', fromName: 'דנה כהן · קבוצת המשפחה הגדולה והמורחבת של כולנו', to: 'guest@example.test', subject: 'קבוצת המשפחה הגדולה והמורחבת של כולנו ביחד', text: 'שלום *לכולם*\n.שורה שמתחילה בנקודה\n> ציטוט', foot: 'קותיס מערכות תקשורת', files: [{ name: 'תמונה מהטיול.jpg', mime: 'image/jpeg', buf: pic }], id: 'kcb.aaaaaaaaaaaaaaaaaaaaaaaa.3@example.test', refs: ['kcb.aaaaaaaaaaaaaaaaaaaaaaaa.0@example.test'] });
  assert.ok(raw.split('\r\n').every((l) => l.length <= 200), 'no line is too long for a mail server'); assert.ok(!/[^\x00-\x7f]/.test(raw), 'only plain letters go on the wire');
  const m = readMail(Buffer.from(raw));
  assert.equal(m.from, 'bridge@example.test'); assert.equal(m.fromName, 'דנה כהן · קבוצת המשפחה הגדולה והמורחבת של כולנו'); assert.equal(m.subject, 'קבוצת המשפחה הגדולה והמורחבת של כולנו ביחד');
  assert.equal(m.id, 'kcb.aaaaaaaaaaaaaaaaaaaaaaaa.3@example.test'); assert.deepEqual(m.refs, ['kcb.aaaaaaaaaaaaaaaaaaaaaaaa.0@example.test', 'kcb.aaaaaaaaaaaaaaaaaaaaaaaa.0@example.test']);
  assert.equal(m.auto, true, 'the bridge knows its own letters and never answers them');
  assert.match(m.text, /^שלום \*לכולם\*\n\.שורה שמתחילה בנקודה/); assert.equal(m.files.length, 1); assert.equal(m.files[0].name, 'תמונה מהטיול.jpg'); assert.equal(m.files[0].mime, 'image/jpeg'); assert.ok(m.files[0].buf.equals(pic));
  assert.match(raw, /<b>לכולם<\/b>/.test(Buffer.from(/Content-Type: text\/html[^]*?\r\n\r\n([^-]+)/.exec(raw)[1], 'base64').toString()) ? /./ : /never/);
  assert.throws(() => buildMail({ from: 'bridge@example.test', to: 'a@b.test>\r\nBcc: x@y.test', subject: 'x', id: 'i@x' }), /לא תקינה/);
  assert.ok(validAddress('a.b+c@mail.example.co.il')); for (const bad of ['a@b', 'a b@c.test', 'a@b.test\n', '<a@b.test>', '']) assert.ok(!validAddress(bad), bad);
});

test('an answer from a mail program: only the new words are taken, whatever the program copied below', () => {
  const gmail = readMail(crlf(`From: =?UTF-8?B?${Buffer.from('משה לוי').toString('base64')}?= <Guest@Example.test>
To: bridge@example.test
Subject: Re: =?UTF-8?Q?=D7=A9=D7=9C=D7=95=D7=9D?=
Message-ID: <CAF123@mail.example.test>
In-Reply-To: <kcb.aaaaaaaaaaaaaaaaaaaaaaaa.4@example.test>
References: <kcb.aaaaaaaaaaaaaaaaaaaaaaaa.0@example.test>
 <kcb.aaaaaaaaaaaaaaaaaaaaaaaa.4@example.test>
Content-Type: multipart/mixed; boundary="000mix"

--000mix
Content-Type: multipart/alternative; boundary="000alt"

--000alt
Content-Type: text/plain; charset="UTF-8"
Content-Transfer-Encoding: base64

${Buffer.from('מגיע מחר @דנה כהן\nבשעה 8\n\n\u202bבתאריך יום ג׳, 29 בדצמ׳ 2026 ב-19:46 מאת \u202aדנה כהן · המשפחה\u202c\u200f <\u202abridge@example.test\u202c\u200f>:\u202c\n\n> מי מגיע?\n> תענו').toString('base64')}
--000alt
Content-Type: text/html; charset="UTF-8"

<div dir="rtl">not this one</div>
--000alt--
--000mix
Content-Type: image/png; name="logo.png"
Content-Disposition: inline; filename="logo.png"
Content-ID: <sig1>
Content-Transfer-Encoding: base64

${Buffer.alloc(300, 1).toString('base64')}
--000mix
Content-Type: application/pdf; name*=UTF-8''%D7%A7%D7%91%D7%9C%D7%94.pdf
Content-Disposition: attachment; filename*0*=UTF-8''%D7%A7%D7%91; filename*1*=%D7%9C%D7%94.pdf
Content-Transfer-Encoding: base64

${Buffer.from('%PDF-1.4 data').toString('base64')}
--000mix--
`), 'bridge@example.test');
  assert.equal(gmail.from, 'guest@example.test'); assert.equal(gmail.fromName, 'משה לוי'); assert.equal(gmail.subject, 'Re: שלום'); assert.equal(gmail.auto, false);
  assert.equal(gmail.text, 'מגיע מחר @דנה כהן\nבשעה 8'); assert.ok(gmail.refs.includes('kcb.aaaaaaaaaaaaaaaaaaaaaaaa.0@example.test'));
  assert.deepEqual(gmail.files.map((f) => [f.name, f.mime, f.buf.toString()]), [['קבלה.pdf', 'application/pdf', '%PDF-1.4 data']], 'the logo of a signature is not a file that was sent');

  assert.equal(ownWords('ok, coming\n\nOn Tue, Dec 29, 2026 at 7:46 PM Dana Cohen <bridge@example.test>\nwrote:\n> who comes?', 'bridge@example.test'), 'ok, coming');
  assert.equal(ownWords('כן\n\nSent from my iPhone\n\n-----Original Message-----\nFrom: x', ''), 'כן');
  assert.equal(ownWords('בסדר גמור\n________________________________\nמאת: דנה\nנשלח: יום שלישי\nאל: משה', ''), 'בסדר גמור');
  assert.equal(ownWords('תודה\n\nמאת: דנה כהן <bridge@example.test>\nנשלח: יום שלישי 29 דצמבר 2026 19:46\nאל: משה\nנושא: שלום\n\nמי מגיע?', ''), 'תודה');
  assert.equal(ownWords('שורה: עם נקודתיים\nועוד אחת', 'bridge@example.test'), 'שורה: עם נקודתיים\nועוד אחת', 'a colon alone does not cut the message');
  assert.equal(ownWords('first\n-- \nMoshe Levi\nCEO', ''), 'first');

  const old = readMail(Buffer.concat([crlf('From: guest@example.test\nSubject: x\nContent-Type: text/plain; charset=windows-1255\nContent-Transfer-Encoding: quoted-printable\n\n'), Buffer.from('=F9=EC=E5=ED =\r\n=F2=E5=EC=ED', 'latin1')]));
  assert.equal(old.text, 'שלום עולם', 'older Hebrew mail programs use their own letters table');
  const web = readMail(crlf('From: guest@example.test\nContent-Type: text/html; charset=utf-8\n\n<html><head><style>p{}</style></head><body><p>אחת &amp; שתיים</p><div>שורה&nbsp;שנייה</div><div class="gmail_quote">ישן</div></body></html>'));
  assert.equal(web.text, 'אחת & שתיים\nשורה שנייה');
  for (const h of ['Auto-Submitted: auto-replied', 'Precedence: bulk', 'X-Autoreply: yes']) assert.equal(readMail(crlf(`From: guest@example.test\n${h}\n\nI am away`)).auto, true, h);
  assert.equal(readMail(crlf('From: MAILER-DAEMON@example.test\n\nfailed')).auto, true);
});

test('the mailbox: a wrong password is refused, letters go out in order, and only new answers are taken, once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kcb-mail-')), db = openDb(join(dir, 'b.db')), srv = await fakeMail(), errors = [];
  const mail = createMail({ db, pause: [20, 20] });
  try {
    assert.equal(mail.configured(), false); assert.equal(await mail.poll(() => true), 0); srv.arrive('From: guest@example.test\nSubject: old\n\nwas here before the bridge');
    await assert.rejects(mail.save({ ...srv.settings, pass: 'wrong' }), /סיסמת אפליקציה/); assert.equal(mail.configured(), false);
    await assert.rejects(mail.save({ ...srv.settings, user: 'not an address' }), /לא תקינה/);
    const st = await mail.save({ ...srv.settings, pass: ' app-pass-1 ' }); assert.equal(st.user, 'bridge@example.test'); assert.equal(st.pass, undefined, 'the password is never shown again');
    await mail.save({ ...srv.settings, pass: '', name: 'גשר המשפחה' }); assert.equal(mail.status().name, 'גשר המשפחה', 'an empty password keeps the saved one');

    const got = []; assert.equal(await mail.poll((m) => { got.push(m); return true; }), 0); assert.equal(got.length, 0, 'what was in the box before is left alone');

    await mail.send({ to: 'guest@example.test', fromName: 'דנה', subject: 'המשפחה', text: 'ראשונה', id: 'kcb.bbbbbbbbbbbbbbbbbbbbbbbb.0' });
    srv.busy = 1; mail.post({ to: 'guest@example.test', fromName: 'דנה', subject: 'המשפחה', text: 'שנייה', id: 'kcb.bbbbbbbbbbbbbbbbbbbbbbbb.1', refs: ['kcb.bbbbbbbbbbbbbbbbbbbbbbbb.0'] }, (e) => errors.push(e.message));
    mail.post({ to: 'guest@nobody.test', subject: 'x', text: 'x' }, (e) => errors.push(e.message));
    mail.post({ to: 'guest@example.test', fromName: 'דנה', subject: 'המשפחה', text: 'שלישית', files: [{ name: 'a.bin', mime: 'application/octet-stream', buf: Buffer.alloc(200_000, 7) }] }, (e) => errors.push(e.message));
    await mail.idle();
    const read = srv.sent.map((s) => readMail(s.raw)); assert.deepEqual(read.map((m) => m.text), ['ראשונה', 'שנייה', 'שלישית'], 'a busy server gets the letter again, and the order is kept');
    assert.equal(read[1].id, 'kcb.bbbbbbbbbbbbbbbbbbbbbbbb.1@example.test'); assert.deepEqual(read[1].refs.slice(0, 1), ['kcb.bbbbbbbbbbbbbbbbbbbbbbbb.0@example.test']); assert.equal(read[2].files[0].buf.length, 200_000);
    assert.equal(errors.length, 1); assert.match(errors[0], /550/);

    const big = `From: guest@example.test\nIn-Reply-To: <kcb.bbbbbbbbbbbbbbbbbbbbbbbb.1@example.test>\nContent-Type: multipart/mixed; boundary=b1\n\n--b1\nContent-Type: text/plain; charset=utf-8\n\nתשובה עם קובץ\n--b1\nContent-Type: application/zip; name="big.zip"\nContent-Disposition: attachment; filename="big.zip"\nContent-Transfer-Encoding: base64\n\n${Buffer.alloc(900_000, 3).toString('base64').replace(/.{76}/g, '$&\n')}\n--b1--\n`;
    srv.arrive(big); srv.arrive('From: other@example.test\n\nnot for the bridge'); srv.arrive('From: guest@example.test\n\nשלישי');
    assert.equal(await mail.poll((m) => { got.push(m); return m.from === 'guest@example.test'; }), 2);
    assert.deepEqual(got.map((m) => m.text), ['תשובה עם קובץ', 'not for the bridge', 'שלישי']); assert.equal(got[0].files[0].buf.length, 900_000); assert.deepEqual([...srv.seen], [2, 4], 'only a letter that was taken is marked as read');
    assert.equal(await mail.poll((m) => { got.push(m); return true; }), 0); assert.equal(got.length, 3, 'nothing is taken twice');
    let n = 0; srv.arrive('From: guest@example.test\n\nA'); srv.arrive('From: guest@example.test\n\nB');
    await mail.poll(() => { if (++n === 2) throw new Error('stopped in the middle'); return true; }); assert.match(mail.status().problem, /stopped/);
    const again = []; await mail.poll((m) => { again.push(m.text); return true; }); assert.deepEqual(again, ['B'], 'a letter that was not finished is read again, the one before it is not'); assert.equal(mail.status().problem, '');
    mail.forget(); assert.equal(mail.configured(), false);
  } finally { await srv.close(); db.close(); rmSync(dir, { recursive: true, force: true }); }
});
