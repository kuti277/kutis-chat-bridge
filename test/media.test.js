import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { forChat, forWhatsApp, sniff } from '../src/media.js';

const has = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
const make = (args) => spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=300:d=2', ...args, '-'], { windowsHide: true }).stdout;
test('a recording becomes a small video that plays inside the message', { skip: !has && 'no ffmpeg' }, async () => {
  const ogg = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=300:d=2', '-c:a', 'libopus', '-f', 'ogg', '-'], { windowsHide: true }).stdout; assert.ok(ogg.length > 500);
  const x = await forChat(ogg, { kind: 'audio', mime: 'audio/ogg', label: 'הקלטה' }); assert.equal(x.mime, 'video/mp4'); assert.match(x.name, /^recording-.+\.mp4$/); assert.equal(x.buf.toString('latin1', 4, 8), 'ftyp');
  for (const codec of ['avc1', 'mp4a']) assert.ok(x.buf.includes(codec), codec);
});
test('a sound that cannot be read is still sent, as a file', async () => {
  const x = await forChat(Buffer.from('x'), { kind: 'audio', mime: 'audio/mpeg', label: 'שמע' }); assert.equal(x.mime, 'audio/mpeg'); assert.equal(x.buf.toString(), 'x');
});
test('a voice message from Chat arrives in WhatsApp as a recording, a music file stays a file', { skip: !has && 'no ffmpeg' }, async () => {
  const mp4 = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=300:d=2', '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', '-'], { windowsHide: true }).stdout; assert.ok(mp4.length > 500);
  const v = await forWhatsApp(mp4, 'audio/mp4', 'UserRecording.m4a'); assert.equal(v.content.ptt, true); assert.equal(v.content.mimetype, 'audio/ogg; codecs=opus'); assert.equal(v.content.audio.toString('latin1', 0, 4), 'OggS');
  const s = await forWhatsApp(mp4, 'audio/mp4', 'song.m4a'); assert.equal(s.content.ptt, undefined); assert.equal(s.content.mimetype, 'audio/mp4'); assert.equal(s.content.audio.toString('latin1', 4, 8), 'ftyp');
  assert.ok(!s.content.audio.subarray(0, 65536).includes('moof'), 'a sound saved in pieces is put together: WhatsApp calls the pieces broken');
  const mp3 = make(['-c:a', 'libmp3lame', '-f', 'mp3']), same = await forWhatsApp(mp3, 'audio/mpeg', 'song.mp3'); assert.equal(same.content.audio, mp3); assert.equal(same.content.mimetype, 'audio/mpeg');
});
test('a recording is read by what it really is, and broken bytes are never sent as a recording', { skip: !has && 'no ffmpeg' }, async () => {
  const webm = make(['-c:a', 'libopus', '-f', 'webm']); assert.equal(sniff(webm), 'matroska');
  const v = await forWhatsApp(webm, 'audio/mp4', 'UserRecording.m4a'); assert.equal(v.content.ptt, true); assert.equal(sniff(v.content.audio), 'ogg'); // saved under a name that is not its kind
  await assert.rejects(forWhatsApp(Buffer.from('<!doctype html><html><body>sign in</body></html>'), 'audio/mp4', 'UserRecording.m4a'), /לא ירדה/);
  const cut = make(['-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4']).subarray(0, 40), d = await forWhatsApp(cut, 'audio/mp4', 'UserRecording.m4a'); assert.ok(d.content.document, 'what cannot be converted goes as a file, not as a player that fails');
  const wrong = await forWhatsApp(webm, 'audio/mpeg', 'song.mp3'); assert.equal(wrong.content.mimetype, 'audio/mp4'); assert.equal(sniff(wrong.content.audio), 'mov');
  const junk = await forWhatsApp(Buffer.from('not a sound at all, just text'), 'audio/mpeg', 'song.mp3'); assert.ok(junk.content.document);
});
