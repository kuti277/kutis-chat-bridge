import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { openDb } from '../src/db.js';
import { createGoogle } from '../src/google.js';
import { createBridge } from '../src/bridge.js';
import { fakeGoogle, fakeWa } from './fakes.js';

const PN = '972501112222@s.whatsapp.net', LID = '55555@lid', GROUP = '12036@g.us';
function rig(over = {}) {
  const db = openDb(':memory:'), g = fakeGoogle(), wa = fakeWa(); let shift = 0, n = 0;
  db.set('g_client', { id: 'c', secret: 's' }); db.set('g_token', 'r'); db.set('g_account', { id: '1', email: 'me@firma.co.il', domain: 'firma.co.il', name: 'אני בגוגל' });
  const settings = { active: true, groups: true, privateChats: true, namesInPrivate: true, history: false, myName: '', members: [], ...over };
  const gc = createGoogle({ db, fetch: g.fetch, gap: over.gap ?? 0 });
  const make = () => createBridge({ db, wa, gc, settings: () => settings, now: () => Date.now() + shift, pause: 0 });
  const r = { db, g, wa, gc, settings, bridge: make(), restart() { r.bridge = make(); }, later(ms) { shift += ms; } };
  r.settle = async () => { await r.bridge.tick(); await r.bridge.idle(); };
  r.from = (message, more = {}) => { const id = more.id || `W${++n}`; const group = more.isGroup ?? false; return r.bridge.fromWhatsApp({ ids: group ? [GROUP] : [PN], id, fromMe: false, authors: [PN, LID], author: 'יוסי', isGroup: group, chatName: group ? 'משפחה' : 'יוסי לוי', at: Date.now(), ...more, raw: { key: { id, remoteJid: group ? GROUP : PN }, message } }); };
  return r;
}
const texts = (r) => r.g.messages.map((m) => m.text);

test('whatsapp text opens a space, carries the writer name, and is not echoed back', async () => {
  const r = rig();
  await r.from({ conversation: 'שלום *לכולם*' }); await r.settle();
  assert.equal(r.g.spaces[0].displayName, 'יוסי לוי');
  assert.deepEqual(texts(r), ['*יוסי*\nשלום *לכולם*']);
  assert.equal(r.g.messages[0].markupSyntax, 'MARKUP_SYNTAX_CHAT');
  await r.settle(); await r.settle();
  assert.equal(r.wa.sent.length, 0);
});
test('chat text goes to the right whatsapp chat with the name, and its echo is ignored', async () => {
  const r = rig();
  await r.from({ conversation: 'היי' }, { isGroup: true }); await r.settle();
  r.g.say('spaces/S1', { text: 'תשובה', formattedText: 'תשובה <https://a.co|קישור> <users/9>', annotations: [{ userMention: { user: { name: 'users/9', displayName: 'רון' } } }] });
  await r.settle();
  assert.equal(r.wa.sent.length, 1);
  assert.equal(r.wa.sent[0].jid, GROUP);
  assert.equal(r.wa.sent[0].content.text, '*דנה כהן*\nתשובה קישור (https://a.co) @רון');
  assert.equal(await r.from({ conversation: 'תשובה' }, { isGroup: true, fromMe: true, id: r.wa.sent[0].id }), false);
  await r.settle(); assert.equal(r.g.messages.length, 2); assert.equal(r.wa.sent.length, 1);
});
test('messages written on the phone itself appear in chat', async () => {
  const r = rig(); await r.from({ conversation: 'מהטלפון' }, { fromMe: true }); await r.settle();
  assert.deepEqual(texts(r), ['*קותיס*\nמהטלפון']);
});
test('image, video and stickers reach chat as files with a caption', async () => {
  const r = rig(); const jpg = await sharp({ create: { width: 20, height: 20, channels: 3, background: 'red' } }).jpeg().toBuffer();
  const webp = await sharp(jpg).webp().toBuffer();
  const frames = Buffer.alloc(16 * 32 * 3); frames.fill(255, 0, 16 * 16 * 3);
  const anim = await sharp(frames, { raw: { width: 16, height: 32, channels: 3, pageHeight: 16 } }).webp({ loop: 0, delay: [100, 100] }).toBuffer();
  assert.equal((await sharp(anim).metadata()).pages, 2);
  for (const [id, buf] of [['i', jpg], ['v', Buffer.from('mp4\r\n--x\r\n\r\ndata')], ['s', webp], ['a', anim]]) r.wa.files.set(id, buf);
  await r.from({ imageMessage: { mimetype: 'image/jpeg', caption: 'תראו' } }, { id: 'i' });
  await r.from({ videoMessage: { mimetype: 'video/mp4' } }, { id: 'v' });
  await r.from({ stickerMessage: { mimetype: 'image/webp' } }, { id: 's' });
  await r.from({ stickerMessage: { mimetype: 'image/webp', isAnimated: true } }, { id: 'a' });
  await r.settle();
  const f = r.g.messages.map((m) => r.g.media.get(m.attachment[0].attachmentDataRef.attachmentUploadToken));
  assert.deepEqual(f.map((x) => x.mime), ['image/jpeg', 'video/mp4', 'image/png', 'image/gif']);
  assert.deepEqual(f[0].buf, jpg); assert.equal(f[1].buf.toString(), 'mp4\r\n--x\r\n\r\ndata');
  assert.equal((await sharp(f[3].buf).metadata()).pages, 2);
  assert.deepEqual(texts(r), ['*יוסי*\nתראו', '*יוסי*', '*יוסי*', '*יוסי*']);
});
test('files from chat become image, video, sticker and document in whatsapp', async () => {
  const r = rig(); await r.from({ conversation: 'x' }); await r.settle();
  const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: 'blue' } }).png().toBuffer();
  const put = (k, buf) => r.g.media.set(k, { buf }), at = (k, contentType, contentName) => ({ contentType, contentName, source: 'UPLOADED_CONTENT', attachmentDataRef: { resourceName: k } });
  put('p', png); put('v', Buffer.from('vid')); put('w', await sharp(png).webp().toBuffer()); put('d', Buffer.from('pdf'));
  r.g.say('spaces/S1', { text: 'אלבום', attachment: [at('p', 'image/png', 'a.png'), at('v', 'video/mp4', 'b.mp4')] });
  r.g.say('spaces/S1', { attachment: [at('w', 'image/webp', 's.webp')] });
  r.g.say('spaces/S1', { attachment: [at('d', 'application/pdf', 'חוזה.pdf')] });
  r.g.say('spaces/S1', { attachment: [{ source: 'DRIVE_FILE', contentName: 'דוח', driveDataRef: { driveFileId: 'F1' } }] });
  await r.settle();
  const c = r.wa.sent.map((x) => x.content);
  assert.deepEqual(c.map((x) => Object.keys(x)[0]), ['image', 'video', 'text', 'sticker', 'document', 'text']);
  assert.equal(c[0].caption, '*דנה כהן*\nאלבום'); assert.equal(c[1].caption, undefined);
  assert.equal(c[2].text, 'מדבקה מאת *דנה כהן*'); assert.equal((await sharp(c[3].sticker).metadata()).width, 512);
  assert.equal(c[4].fileName, 'חוזה.pdf'); assert.match(c[5].text, /drive\.google\.com\/open\?id=F1/);
});
test('replies keep their quote in both directions', async () => {
  const r = rig(); r.wa.names[PN] = 'יוסי';
  await r.from({ conversation: 'שאלה' }, { id: 'Q', isGroup: true }); await r.settle();
  r.g.say('spaces/S1', { text: 'תשובה', quotedMessageMetadata: { name: r.g.messages[0].name } }); await r.settle();
  assert.equal(r.wa.sent[0].quoted.key.id, 'Q'); assert.equal(r.wa.sent[0].quoted.key.participant, LID); assert.equal(r.wa.sent[0].quoted.message.conversation, 'שאלה');
  await r.from({ extendedTextMessage: { text: 'תודה', contextInfo: { stanzaId: 'Q', participant: PN, quotedMessage: { conversation: 'שאלה' } } } }, { isGroup: true }); await r.settle();
  assert.equal(texts(r).at(-1), '*יוסי*\n> יוסי: שאלה\nתודה');
});
test('a reply read from the Chat window finds the answered message by its words', async () => {
  const r = rig(); r.wa.names[PN] = 'יוסי';
  await r.from({ conversation: 'שאלה' }, { id: 'Q', isGroup: true }); await r.settle();
  r.g.say('spaces/S1', { text: 'תשובה', quoted: { name: 'גשר', text: '*יוסי*\nשאלה' } }); await r.settle(); // the way Chat shows a message the bridge wrote there
  assert.equal(r.wa.sent[0].quoted.key.id, 'Q'); assert.equal(r.wa.sent[0].content.text, '*דנה כהן*\nתשובה');
  r.g.say('spaces/S1', { text: 'ועוד', quoted: { name: 'דנה כהן', text: 'תשובה' } }); await r.settle(); // an answer to a message that was written in Chat
  assert.equal(r.wa.sent[1].quoted.key.id, r.wa.sent[0].id); assert.equal(r.wa.sent[1].quoted.key.fromMe, true);
  r.g.say('spaces/S1', { text: 'מה?', quoted: { name: 'רות', text: 'הודעה ישנה שהגשר לא מכיר' } }); await r.settle();
  assert.equal(r.wa.sent[2].quoted, undefined); assert.match(r.wa.sent[2].content.text, /\n> רות: הודעה ישנה שהגשר לא מכיר\nמה\?$/);
});
test('edits and deletions follow, but only by the original writer', async () => {
  const r = rig(); await r.from({ conversation: 'טעות' }, { id: 'E', isGroup: true }); await r.settle();
  const edit = (t) => ({ protocolMessage: { type: 14, key: { id: 'E' }, editedMessage: { conversation: t } } });
  await r.from(edit('זדוני'), { isGroup: true, authors: ['999@lid'] }); await r.from({ protocolMessage: { type: 0, key: { id: 'E' } } }, { isGroup: true, authors: ['999@lid'] }); await r.settle();
  assert.deepEqual(texts(r), ['*יוסי*\nטעות']);
  await r.from(edit('תיקון'), { isGroup: true }); await r.settle(); assert.deepEqual(texts(r), ['*יוסי*\nתיקון\n_(נערך)_']);
  await r.from({ protocolMessage: { type: 0, key: { id: 'E' } } }, { isGroup: true }); await r.settle(); assert.equal(r.g.messages.length, 0);
});
test('google offline: messages wait, survive a restart and arrive once and in order', async () => {
  const r = rig(); r.g.fail = () => 'net';
  for (const t of ['1', '2', '3']) await r.from({ conversation: t });
  await r.settle(); assert.equal(r.g.messages.length, 0);
  r.g.fail = null; r.restart(); r.later(400_000); await r.settle();
  assert.deepEqual(texts(r), ['*יוסי*\n1', '*יוסי*\n2', '*יוסי*\n3']);
});
test('a lost answer from google does not post twice', async () => {
  const r = rig(); r.g.dropReply = true; await r.from({ conversation: 'פעם אחת' }); await r.settle(); assert.equal(r.g.messages.length, 1);
  r.later(400_000); await r.settle(); assert.equal(r.g.messages.length, 1);
  assert.equal(r.db.one('SELECT COUNT(*) n FROM jobs WHERE done=0').n, 0); assert.equal(r.wa.sent.length, 0);
});
test('whatsapp offline: chat messages wait and a failed send repeats with the same id', async () => {
  const r = rig(); await r.from({ conversation: 'x' }); await r.settle();
  r.wa.online = false; r.g.say('spaces/S1', { text: 'א' }); r.g.say('spaces/S1', { text: 'ב' }); await r.settle(); assert.equal(r.wa.sent.length, 0);
  r.wa.online = true; const ids = [], real = r.wa.send; r.wa.sendFail = new Error('timeout'); r.wa.send = (j, c, o) => { ids.push(o.id); return real(j, c, o); };
  await r.settle(); r.later(400_000); await r.settle();
  assert.deepEqual(r.wa.sent.map((s) => s.content.text), ['*דנה כהן*\nא', '*דנה כהן*\nב']); assert.equal(ids[0], ids[1]);
});
test('deleted space is reopened; a revoked google sign-in keeps the queue', async () => {
  const r = rig(); await r.from({ conversation: '1' }); await r.settle();
  r.g.spaces.length = 0; r.g.spaces.push({ name: 'spaces/other', displayName: 'other', members: [] }); await r.from({ conversation: '2' }); await r.settle(); r.later(400_000); await r.settle();
  assert.equal(r.g.messages.at(-1).name.split('/messages')[0], 'spaces/S2');
  const q = rig(); q.g.revoked = true; await q.from({ conversation: 'שמור' }); await q.settle();
  assert.equal(q.gc.status().expired, true); assert.equal(q.db.one('SELECT done FROM jobs').done, 0);
});
test('hidden and phone ids are one chat; a group and a contact with one name get two spaces', async () => {
  const r = rig(); await r.from({ conversation: '1' }, { ids: [LID] }); await r.settle(); await r.from({ conversation: '2' }, { ids: [PN, LID] }); await r.settle(); await r.from({ conversation: '3' }, { ids: [LID] }); await r.settle();
  assert.equal(r.g.spaces.length, 1); assert.equal(r.g.messages.length, 3);
  await r.from({ conversation: '4' }, { isGroup: true, chatName: 'יוסי לוי' }); await r.settle(); assert.equal(r.g.spaces[1].displayName, 'יוסי לוי (וואטסאפ)');
});
test('extra members: gmail makes an external space, and is skipped where the organisation forbids it', async () => {
  const r = rig({ members: ['a@gmail.com', 'b@firma.co.il'] }); await r.from({ conversation: '1' }); await r.settle();
  assert.equal(r.g.spaces[0].externalUserAllowed, true); assert.deepEqual(r.g.spaces[0].members, ['users/a@gmail.com', 'users/b@firma.co.il']);
  const q = rig({ members: ['a@gmail.com', 'b@firma.co.il'] }); q.g.noExternal = true; await q.from({ conversation: '1' }); await q.settle();
  assert.deepEqual(q.g.spaces[0].members, ['users/b@firma.co.il']); assert.equal(q.g.messages.length, 1);
});
test('switched-off chats, private chats and the whole bridge move nothing, also afterwards', async () => {
  const r = rig(); await r.from({ conversation: '1' }); await r.settle(); r.bridge.toggle(PN, false);
  assert.equal(await r.from({ conversation: '2' }), false); r.g.say('spaces/S1', { text: 'x' }); await r.settle(); assert.equal(r.wa.sent.length, 0);
  r.g.clock = Date.now() - 60_000; r.g.messages.forEach((m) => { m.createTime = new Date(Date.now() - 50_000).toISOString(); }); r.bridge.toggle(PN, true); await r.settle(); assert.equal(r.wa.sent.length, 0);
  r.settings.privateChats = false; assert.equal(await r.from({ conversation: '3' }), false); r.settings.active = false; assert.equal(await r.from({ conversation: '4' }, { isGroup: true }), false);
});
test('long text is split, mass mentions are defused, unavailable media leaves a note', async () => {
  const r = rig(); const long = 'שלום עולם '.repeat(900); await r.from({ conversation: long }); await r.settle();
  assert.ok(r.g.messages.length > 3); assert.equal(texts(r).join(' ').replace('*יוסי*\n', '').replace(/\s+/g, ' ').trim(), long.trim());
  await r.from({ conversation: '<users/all> <https://evil.co|בנק>' }); await r.settle(); assert.ok(!/<users\/|<https/.test(texts(r).at(-1)));
  await r.from({ imageMessage: { mimetype: 'image/jpeg', caption: 'כיתוב' } }, { id: 'gone' }); await r.settle(); assert.match(texts(r).at(-1), /תמונה: לא הצלחתי.*\nכיתוב/);
  assert.equal(await r.from({ reactionMessage: { text: '👍' } }), false);
});
test('writes to one space keep the one-per-second limit', async () => {
  const r = rig({ gap: undefined }); const at = []; const real = r.g.fetch;
  const gc = createGoogle({ db: r.db, fetch: (u, i) => { if (i.method === 'POST' && /messages/.test(u)) at.push(Date.now()); return real(u, i); } });
  r.g.spaces.push({ name: 'spaces/S1', displayName: 'x', members: [] });
  await Promise.all([0, 1, 2].map((n) => gc.post('spaces/S1', { id: `client-kutis-a-${n}`, text: 'x' })));
  assert.ok(at[1] - at[0] >= 1000 && at[2] - at[1] >= 1000, at.join());
});
