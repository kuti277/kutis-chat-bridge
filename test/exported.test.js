import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zip } from './fakes.js';
import { openExported, parseExported, readExported, exportId } from '../src/exported.js';

const dir = mkdtempSync(join(tmpdir(), 'kcb-x-'));
const iso = (l) => l.map((m) => new Date(m.at).toISOString().slice(0, 16)), J = '\u200e', N = '\u202f';

test('an iphone export: names, seconds, captions, files, and lines whatsapp wrote itself are left out', () => {
  const t = [`[12.3.2026, 14:05:09] משפחה: ${J}ההודעות והשיחות מוצפנות מקצה לקצה.`, `${J}[12.3.2026, 14:05:20] משפחה: ${J}דנה צירפה אותך`, `[12.3.2026, 14:06:01] ~${N}דנה כהן: שלום: מה נשמע`, 'שורה שנייה', `${J}[12.7.2026, 9:07:00] יוסי: ${J}<מצורף: 00000012-PHOTO-2026-07-12-09-07-00.jpg>`, `[12.7.2026, 9:08:00] יוסי: כיתוב ${J}<attached: 00000013-AUDIO-2026-07-12-09-08-00.opus>`, `[12.7.2026, 9:09:00] ${'\u202a'}+972 50-111-2222${'\u202c'}: ${J}<attached: 00000014-VIDEO-2026-07-12-09-09-00.mp4>`, `[31.12.2026, 23:00:00] יוסי: תוקן ${J}<ההודעה הזו נערכה>`].join('\r\n');
  const l = parseExported(t, new Map([['00000012-PHOTO-2026-07-12-09-07-00.jpg', 5], ['00000013-AUDIO-2026-07-12-09-08-00.opus', 6]]));
  assert.deepEqual(l.map((m) => [m.author, m.text, m.file?.kind || '']), [['דנה כהן', 'שלום: מה נשמע\nשורה שנייה', ''], ['יוסי', '', 'image'], ['יוסי', 'כיתוב', 'audio'], ['+972 50-111-2222', '[00000014-VIDEO-2026-07-12-09-09-00.mp4: לא נכלל בקובץ הייצוא]', ''], ['יוסי', 'תוקן', '']]);
  assert.deepEqual(iso(l), ['2026-03-12T12:06', '2026-07-12T06:07', '2026-07-12T06:08', '2026-07-12T06:09', '2026-12-31T21:00']); // winter and summer clock
});
test('an android export: joined lines are skipped, months first and a 12-hour clock are understood', () => {
  const l = parseExported(['28.12.2026, 1:23 - דנה צירף/ה אותך', '28.12.2026, 1:24 - דנה: IMG-20261228-WA0001.jpg (קובץ מצורף)', 'כיתוב לתמונה', '28.12.2026, 1:24 - דנה: כן', '28.12.2026, 1:24 - דנה: כן', '28.12.2026, 1:25 - דנה: PTT-20261228-WA0002.opus (קובץ מצורף)', '28.12.2026, 1:26 - דנה: ראו סעיף ב.1 (חשוב מאוד)'].join('\n'), new Map([['IMG-20261228-WA0001.jpg', 3]]));
  assert.deepEqual(l.map((m) => [m.text, m.file?.name]), [['כיתוב לתמונה', 'IMG-20261228-WA0001.jpg'], ['כן', undefined], ['כן', undefined], ['[PTT-20261228-WA0002.opus: לא נכלל בקובץ הייצוא]', undefined], ['ראו סעיף ב.1 (חשוב מאוד)', undefined]]); assert.equal(new Set(l.map((m) => m.id)).size, 5);
  const us = parseExported(`3/4/26, 11:59${N}PM - A: one\n3/13/26, 12:05${N}AM - A: two`); assert.deepEqual(iso(us), ['2026-03-04T21:59', '2026-03-12T22:05']);
  assert.deepEqual(iso(parseExported('1/2/2026, 10:00 - א: ראשון\n3/1/2026, 10:00 - א: שני')), ['2026-01-02T08:00', '2026-03-01T08:00']); // the order that never goes back in time
  assert.deepEqual(parseExported('סתם קובץ\nבלי הודעות'), []);
});
test('a zip and a bare text file are read, media comes out byte for byte, and a broken or huge one is refused', async () => {
  const a = join(dir, 'a'), text = '28.12.2026, 1:24 - דנה: IMG-1.jpg (קובץ מצורף)\n28.12.2026, 1:25 - דנה: שלום', photo = Buffer.from([1, 2, 3, 250]);
  writeFileSync(a, zip([['notes.txt', 'רשימת קניות'], ['צ\'אט.txt', text], ['IMG-1.jpg', photo, 0]])); const l = await openExported(a); assert.equal(l.length, 2); assert.equal(l[0].file.size, 4); assert.deepEqual(await readExported(a, 'IMG-1.jpg'), photo); await assert.rejects(readExported(a, '../a'), /פגום/);
  const b = join(dir, 'b'); writeFileSync(b, text); assert.equal((await openExported(b)).length, 2);
  const c = join(dir, 'c'); writeFileSync(c, zip([['x.txt', text]]).subarray(0, 60)); await assert.rejects(openExported(c), /פגום/);
  const z = zip([['b.mp4', Buffer.alloc(5000)]]), i = z.indexOf(Buffer.from('PK\x01\x02')); z.writeUInt32LE(10, i + 24); const d = join(dir, 'd'); writeFileSync(d, z); assert.equal((await readExported(d, 'b.mp4')).length, 5000);
});
test('media that whatsapp left out of the export is marked, keeps its caption apart, and keeps the id it had', () => {
  const l = parseExported('24.12.2026, 01:08 - דנה: <המדיה לא נכללה>\nכיתוב לסרטון\n24.12.2026, 01:09 - דנה: <המדיה לא נכללה>\n24.12.2026, 01:10 - Dan: <Media omitted>\n24.12.2026, 01:11 - דנה: <לא סימון>\nשורה');
  assert.deepEqual(l.map((m) => [m.text, m.said]), [['[מדיה שלא נכללה בקובץ הייצוא]\nכיתוב לסרטון', 'כיתוב לסרטון'], ['[מדיה שלא נכללה בקובץ הייצוא]', ''], ['[מדיה שלא נכללה בקובץ הייצוא]', ''], ['<לא סימון>\nשורה', undefined]]);
  assert.equal(l[0].id, exportId(l[0].at, '<המדיה לא נכללה>\nכיתוב לסרטון')); assert.equal(l[1].id, exportId(l[1].at, '<המדיה לא נכללה>')); assert.equal('key' in l[0], false);
});
