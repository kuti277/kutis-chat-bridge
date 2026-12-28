import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { forChat, forWhatsApp } from '../src/media.js';

const has = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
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
  const s = await forWhatsApp(mp4, 'audio/mp4', 'song.m4a'); assert.equal(s.content.ptt, undefined); assert.equal(s.content.audio, mp4);
});
