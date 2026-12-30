import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

export const MAX_CHAT = 200 * 1024 * 1024;
const BLOCKED = /\.(ade|adp|apk|bat|cab|chm|cmd|com|cpl|dll|dmg|exe|hta|ins|isp|jar|js|jse|lib|lnk|mde|msc|msi|msp|mst|nsh|pif|scr|sct|shb|sys|vb|vbe|vbs|vxd|wsc|wsf|wsh)$/i;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/quicktime': 'mov', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'application/pdf': 'pdf' };
// the demuxer is always named: letting ffmpeg guess would let a crafted file act as a playlist that reads local files
const DEMUX = { 'image/gif': 'gif', 'video/quicktime': 'mov', 'video/3gpp': 'mov', 'video/mp4': 'mov', 'video/webm': 'matroska', 'video/x-matroska': 'matroska', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'mov', 'audio/x-m4a': 'mov', 'audio/aac': 'aac' };

/** What the bytes really are, whatever the name or the declared type says. Only containers the bridge already names. */
export function sniff(b) {
  if (!b || b.length < 12) return null;
  if (b.toString('latin1', 4, 8) === 'ftyp') return 'mov';
  if (b.readUInt32BE(0) === 0x1a45dfa3) return 'matroska';
  if (b.toString('latin1', 0, 4) === 'OggS') return 'ogg';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE') return 'wav';
  if (b.toString('latin1', 0, 3) === 'ID3') return 'mp3';
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'aac';
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'mp3';
  return null;
}

let has;
const ffmpegReady = () => (has ??= new Promise((ok) => { const p = spawn('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true }); p.on('error', () => ok(false)); p.on('exit', (c) => ok(c === 0)); }));

async function ffmpeg(buf, mime, ext, args, timeout = 300_000) {
  const demux = sniff(buf) || DEMUX[mime]; // a browser recording can be saved under a name that is not its real kind
  if (!demux || !(await ffmpegReady())) return null;
  const dir = await mkdtemp(join(tmpdir(), 'kcb-'));
  try {
    const src = join(dir, 'in'), dst = join(dir, `out.${ext}`);
    await writeFile(src, buf);
    const code = await new Promise((ok) => {
      const p = spawn('ffmpeg', ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file', '-f', demux, '-i', src, ...args, '-y', dst], { stdio: 'ignore', windowsHide: true });
      const t = setTimeout(() => p.kill('SIGKILL'), timeout);
      p.on('error', () => ok(-1)); p.on('exit', (c) => { clearTimeout(t); ok(c); });
    });
    return code === 0 ? await readFile(dst) : null;
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
const MP4 = ['-movflags', '+faststart', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-preset', 'veryfast'];
// Chat shows a sound file as a card without a player, but plays a video inside the message: a recording becomes its sound wave with the sound
const WAVE = ['-filter_complex', 'color=c=0xe8f0fe:s=640x160:r=2[bg];[0:a]aformat=channel_layouts=mono,showwavespic=s=600x130:colors=0x1a73e8[w];[bg][w]overlay=20:15:eof_action=repeat,format=yuv420p[v]', '-map', '[v]', '-map', '0:a:0', '-shortest', '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage', '-g', '4', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart'];
// a recording every phone plays: one channel, opus, starting at zero, nothing but the sound
const VOICE = ['-vn', '-sn', '-dn', '-map_metadata', '-1', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip', '-avoid_negative_ts', 'make_zero'];
const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace(/[:T]/g, '-');

/** WhatsApp file -> { buf, mime, name } that Chat can show, or { note } when Chat will not accept it. */
export async function forChat(buf, m, at = Date.now()) {
  const pack = (b, mime, name) => ({ buf: b, mime, name: name || `${m.kind}-${stamp(at)}.${EXT[mime] || 'bin'}` });
  if (m.kind === 'sticker') {
    if (m.lottie) return { note: '[מדבקה מונפשת]' };
    try {
      const pages = (await sharp(buf).metadata()).pages || 1;
      return pages > 1 ? pack(await sharp(buf, { animated: true }).gif().toBuffer(), 'image/gif') : pack(await sharp(buf).png().toBuffer(), 'image/png');
    } catch { return pack(buf, 'image/webp'); }
  }
  if (m.kind === 'audio') { const mp4 = await ffmpeg(buf, m.mime, 'mp4', WAVE); if (mp4) return pack(mp4, 'video/mp4', `recording-${stamp(at)}.mp4`); }
  if (m.mime === 'audio/ogg') { const mp3 = await ffmpeg(buf, m.mime, 'mp3', ['-vn', '-b:a', '64k']); if (mp3) return pack(mp3, 'audio/mpeg'); }
  const name = m.name ? m.name.replace(/[\\/\r\n"]/g, '_').slice(-150) : '';
  if (BLOCKED.test(name)) return { note: `[הקובץ ${name} לא הועבר: גוגל צ'אט חוסם קבצים מהסוג הזה]` };
  return pack(buf, m.mime || 'application/octet-stream', name);
}

/** Chat file -> the WhatsApp content to send. `solo` marks kinds that cannot carry a caption. */
export async function forWhatsApp(buf, mimeType, name = '') {
  const mime = String(mimeType || '').split(';')[0].toLowerCase(), MB = 1024 * 1024;
  const doc = { content: { document: buf, mimetype: mime || 'application/octet-stream', fileName: name || `file.${EXT[mime] || 'bin'}` } };
  if (mime === 'image/webp') {
    try {
      const animated = ((await sharp(buf).metadata()).pages || 1) > 1;
      const sticker = await sharp(buf, { animated }).resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 80 }).toBuffer();
      if (sticker.length < MB) return { content: { sticker, isAnimated: animated }, solo: 'מדבקה' };
    } catch { /* send as a file */ }
    return doc;
  }
  if (mime === 'image/gif') { const mp4 = await ffmpeg(buf, mime, 'mp4', MP4); return mp4 ? { content: { video: mp4, gifPlayback: true, mimetype: 'video/mp4' } } : doc; }
  if (/^image\/(jpeg|png)$/.test(mime) && buf.length < 16 * MB) return { content: { image: buf, mimetype: mime } };
  if (mime === 'video/mp4' && buf.length < 100 * MB) return { content: { video: buf, mimetype: mime } };
  if (/^video\//.test(mime) && buf.length < 100 * MB) { const mp4 = await ffmpeg(buf, mime, 'mp4', [...MP4, '-c:a', 'aac']); if (mp4 && mp4.length < 100 * MB) return { content: { video: mp4, mimetype: 'video/mp4' } }; }
  if (/^audio\//.test(mime) && /^UserRecording/.test(name)) { // recorded inside Chat: arrives as a recording, not as a music file
    if (!sniff(buf)) throw new Error('ההקלטה לא ירדה מגוגל צ\'אט כמו שצריך'); // sending it would show a broken recording; the next try downloads it again
    const ogg = await ffmpeg(buf, mime, 'ogg', VOICE); if (ogg && sniff(ogg) === 'ogg' && ogg.length < 16 * MB) return { content: { audio: ogg, mimetype: 'audio/ogg; codecs=opus', ptt: true }, solo: 'הקלטה' };
    return { content: { document: buf, mimetype: 'audio/mp4', fileName: name } };
  }
  if (/^audio\//.test(mime) && buf.length < 16 * MB) { // WhatsApp shows "broken" for a sound whose bytes are not what its type says, and for a recording saved in pieces
    const kind = sniff(buf), pieces = kind === 'mov' && buf.subarray(0, 65536).includes('moof');
    if (kind !== { 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/aac': 'aac', 'audio/mp4': 'mov', 'audio/x-m4a': 'mov' }[mime] || pieces) {
      const m4a = kind && await ffmpeg(buf, mime, 'm4a', ['-vn', '-map_metadata', '-1', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart']);
      return m4a && m4a.length < 16 * MB ? { content: { audio: m4a, mimetype: 'audio/mp4' }, solo: 'קובץ שמע' } : doc;
    }
  }
  if (/^audio\/(mpeg|mp4|aac|ogg|x-m4a)$/.test(mime) && buf.length < 16 * MB) return { content: { audio: buf, mimetype: mime === 'audio/ogg' ? 'audio/ogg; codecs=opus' : mime === 'audio/x-m4a' ? 'audio/mp4' : mime }, solo: 'קובץ שמע' };
  return doc;
}
