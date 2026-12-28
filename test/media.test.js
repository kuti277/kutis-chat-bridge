import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { forChat } from '../src/media.js';

const has = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
test('a recording becomes a small video that plays inside the message', { skip: !has && 'no ffmpeg' }, async () => {
  const ogg = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=300:d=2', '-c:a', 'libopus', '-f', 'ogg', '-'], { windowsHide: true }).stdout; assert.ok(ogg.length > 500);
  const x = await forChat(ogg, { kind: 'audio', mime: 'audio/ogg', label: 'הקלטה' }); assert.equal(x.mime, 'video/mp4'); assert.match(x.name, /^recording-.+\.mp4$/); assert.equal(x.buf.toString('latin1', 4, 8), 'ftyp');
  for (const codec of ['avc1', 'mp4a']) assert.ok(x.buf.includes(codec), codec);
});
test('a sound that cannot be read is still sent, as a file', async () => {
  const x = await forChat(Buffer.from('x'), { kind: 'audio', mime: 'audio/mpeg', label: 'שמע' }); assert.equal(x.mime, 'audio/mpeg'); assert.equal(x.buf.toString(), 'x');
});
