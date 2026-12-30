import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';
import { MAX_CHAT } from './media.js';

/* The file that WhatsApp makes with "Export chat": a zip with one text file and the media, or the text file alone. */

const inflate = promisify(inflateRaw), MAX_TEXT = 60 * 1024 * 1024, MAX_LIST = 64 * 1024 * 1024, ZONE = 'Asia/Jerusalem';
const KINDS = {
  jpg: ['image', 'image/jpeg', 'תמונה'], jpeg: ['image', 'image/jpeg', 'תמונה'], png: ['image', 'image/png', 'תמונה'], webp: ['sticker', 'image/webp', 'מדבקה'], gif: ['image', 'image/gif', 'GIF'],
  mp4: ['video', 'video/mp4', 'סרטון'], mov: ['video', 'video/quicktime', 'סרטון'], '3gp': ['video', 'video/3gpp', 'סרטון'],
  opus: ['audio', 'audio/ogg', 'הקלטה'], ogg: ['audio', 'audio/ogg', 'הקלטה'], mp3: ['audio', 'audio/mpeg', 'שמע'], m4a: ['audio', 'audio/mp4', 'שמע'], aac: ['audio', 'audio/aac', 'שמע'], pdf: ['document', 'application/pdf', 'קובץ'],
};
const broken = () => new Error('הקובץ פגום או שלא עלה עד הסוף');

async function part(f, at, length) { const b = Buffer.alloc(length); const { bytesRead } = await f.read(b, 0, length, at); if (bytesRead !== length) throw broken(); return b; }
/** The table at the end of a zip: name -> where it is. Nothing is unpacked here. */
async function entries(f, size) {
  const tail = await part(f, Math.max(0, size - 65_557), Math.min(size, 65_557)), end = tail.lastIndexOf(Buffer.from('PK\x05\x06')); if (end < 0) throw broken();
  const count = tail.readUInt16LE(end + 10), length = tail.readUInt32LE(end + 12), start = tail.readUInt32LE(end + 16), out = new Map();
  if (count === 0xffff || start === 0xffffffff) throw new Error('הקובץ גדול מדי. אפשר לייצא שוב בלי מדיה');
  if (length > MAX_LIST || start + length > size) throw broken();
  const list = await part(f, start, length);
  for (let i = 0, p = 0; i < count; i++) {
    if (p + 46 > length || list.readUInt32LE(p) !== 0x02014b50) throw broken();
    const n = list.readUInt16LE(p + 28), name = list.toString('utf8', p + 46, p + 46 + n);
    if (!name.endsWith('/')) out.set(name.split('/').pop(), { method: list.readUInt16LE(p + 10), packed: list.readUInt32LE(p + 20), size: list.readUInt32LE(p + 24), at: list.readUInt32LE(p + 42) });
    p += 46 + n + list.readUInt16LE(p + 30) + list.readUInt16LE(p + 32);
  }
  return out;
}
async function unpack(f, e, max) {
  if (e.size > max || e.packed > max) throw new Error('הקובץ גדול מדי');
  const head = await part(f, e.at, 30); if (head.readUInt32LE(0) !== 0x04034b50) throw broken();
  const data = await part(f, e.at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), e.packed);
  if (e.method === 0) return data; if (e.method !== 8) throw broken();
  return inflate(data, { maxOutputLength: max });
}
/** One media file out of the export. */
export async function readExported(path, name) {
  const f = await open(path); try { const e = (await entries(f, (await f.stat()).size)).get(name); if (!e) throw broken(); return await unpack(f, e, MAX_CHAT); } finally { await f.close(); }
}
/** What a zip holds, by the bare name of each file, and one small file out of it when asked. */
export async function peekZip(path, want) {
  const f = await open(path); try { const all = await entries(f, (await f.stat()).size), e = want && all.get(want); return { names: new Set(all.keys()), data: e ? await unpack(f, e, 65_536) : null }; } finally { await f.close(); }
}
/** Everything that was said in an export, oldest first. */
export async function openExported(path) {
  const f = await open(path);
  try {
    const { size } = await f.stat(); if (size < 20) throw broken();
    if ((await part(f, 0, 4)).readUInt32LE(0) !== 0x04034b50) { if (size > MAX_TEXT) throw broken(); return parseExported((await part(f, 0, size)).toString('utf8')); }
    const files = await entries(f, size), sizes = new Map([...files].map(([n, e]) => [n, e.size])); let best = [];
    for (const [name, e] of files) if (/\.txt$/i.test(name) && e.size <= MAX_TEXT) { const list = parseExported((await unpack(f, e, MAX_TEXT)).toString('utf8'), sizes); if (list.length > best.length) best = Object.defineProperty(list, 'entry', { value: name }); } // a text file can also be something that was sent in the chat
    return best;
  } finally { await f.close(); }
}

const LINE = /^\[?(\d{1,4})[./-](\d{1,2})[./-](\d{1,4}),?\s+(?:ב-?)?(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([ap]\.?\s?m\.?|לפנה["״]צ|אחה["״]צ)?(?:\]\s*|\s+[-–]\s+)/i;
const bare = (t) => t.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
const zone = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
const shown = (ms) => { const p = Object.fromEntries(zone.formatToParts(ms).map((x) => [x.type, Number(x.value)])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second); };
/** The export writes the clock of the phone, without a zone. */
const moment = (y, m, d, h, min, s) => { const t = Date.UTC(y, m - 1, d, h, min, s); const first = t - (shown(t) - t); return t - (shown(first) - first); };

export function parseExported(text, files = new Map()) {
  const found = [];
  for (const line of text.split(/\r?\n/)) {
    // direction marks and narrow spaces sit inside the date; in the message itself they are kept until the end, a leading one marks a line WhatsApp wrote
    const head = LINE.exec(bare(line.slice(0, 60)).replace(/[\u202f\u00a0]/g, ' '));
    if (!head) { const last = found.at(-1); if (last) last.rest += `\n${line}`; continue; }
    let left = head[0].replace(/\s/g, '').length, i = 0; for (; left > 0 && i < line.length; i++) if (bare(line[i]).trim()) left--; // the same place in the line as it was written
    found.push({ n: head.slice(1, 7).map((x) => Number(x || 0)), half: head[7] || '', rest: line.slice(i).replace(/^[\s\u200f]+/, '') });
  }
  const back = (list) => list.reduce((n, x, i) => n + (i && x < list[i - 1] ? 1 : 0), 0), order = (a, b) => back(found.map((x) => x.n[2] * 1e4 + x.n[a] * 100 + x.n[b]));
  const monthFirst = found.some((x) => x.n[1] > 12) || (!found.some((x) => x.n[0] > 12) && order(0, 1) < order(1, 0));
  const out = [], seen = new Map(); let system = null;
  for (const { n, half, rest } of found) {
    let [a, b, y, h] = n, d, m; const [, , , , min, sec] = n; // eslint-disable-line prefer-const
    if (a > 31) [y, m, d] = [a, b, y]; else [d, m] = monthFirst ? [b, a] : [a, b];
    if (y < 100) y += 2000; if (/^p|אחה/i.test(half)) h = (h % 12) + 12; else if (half) h %= 12;
    if (m > 12 || d > 31 || h > 23 || min > 59) continue;
    const cut = /^([^\n]{1,120}?):(?:\s|$)/.exec(rest); if (!cut) continue; // "someone joined" and the like have no writer
    const author = bare(cut[1]).replace(/[\u202f\u00a0]/g, ' ').replace(/^\s*~\s*/, '').trim(), body = rest.slice(cut[0].length); if (!author) continue;
    const { key: known, ...content } = read(body, files), own = /^\s*\u200e/.test(body) && !content.file; // the notice about encryption comes first, in the name of the chat itself
    if (own && system === null) system = author; else system ??= '';
    if ((own && author === system) || !(content.text || content.file)) continue;
    const at = moment(y, m, d, h, min, sec), key = exportId(at, known || content.text || content.file?.label), again = seen.get(key) || 0; seen.set(key, again + 1);
    out.push({ id: again ? `${key}-${again}` : key, at, author, ...content });
  }
  return Object.defineProperty(out, 'chat', { value: system || '' }); // an iPhone writes its first line in the name of the chat; kept beside the list, not as one of its messages
}
/** The chat an export was made of, as WhatsApp writes it in the name of the file: "WhatsApp Chat with X", "WhatsApp Chat - X", and the same in Hebrew. */
export function titleOfExport(name) {
  const base = bare(String(name || '')).split(/[\\/]/).pop().replace(/\.(zip|txt)$/i, '').replace(/\s*\(\d+\)$/, '').replace(/[\u202f\u00a0_]+/g, ' ');
  return (/whats\s?app\s+(?:chat\s+)?(?:with|עם|[-–])\s+(.+)$/iu.exec(base)?.[1] || '').trim();
}
/** Two names of one chat. A file name loses signs and pictures, and a long one is cut. */
export function sameChat(a, b) {
  const plain = (t) => bare(String(t || '')).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''), x = plain(a), y = plain(b);
  if (!x || !y) return String(a || '').trim() === String(b || '').trim();
  return x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x)));
}
/** A message of an export has no id of its own. Its minute and its words are one, so the same file twice adds nothing. */
export const exportId = (at, text) => `zip-${Math.floor(at / 60_000)}-${createHash('sha1').update(bare(String(text || '')).trim()).digest('hex').slice(0, 12)}`;

/** WhatsApp leaves big files, mostly videos, out of an export, and writes this in their place: "<Media omitted>", "<המדיה לא נכללה>". */
const OMITTED = /^[\u200e\u200f]?<[^<>:\n]{0,30}(?:media|omitted|מדיה)[^<>:\n]{0,30}>[ \t]*(?:\n|$)/i;
function read(body, files) {
  let file = null, text = body, missing = '', gone = false, key;
  const take = (name) => { const n = bare(name).trim(), size = files.get(n); if (size === undefined) return false; const [kind, mime, label] = KINDS[n.split('.').pop().toLowerCase()] || ['document', 'application/octet-stream', 'קובץ']; file = { name: n, size, kind, mime, label }; return true; };
  const ios = /\u200e?<[^<>:\n]{2,30}:\s*([^<>\n]+\.\w{1,8})>/.exec(body), android = /^\u200e?([^\n]+?\.\w{1,8}) \([^()\n]{3,40}\)(?:\n|$)/.exec(body);
  if (ios && (take(ios[1]) || /^\d{8}-/.test(bare(ios[1]).trim()))) { text = body.replace(ios[0], ''); if (!file) missing = ios[1]; } else if (android && (take(android[1]) || /^(IMG|VID|PTT|AUD|STK|DOC)-\d{8}-WA/.test(bare(android[1])))) { text = body.slice(android[0].length); if (!file) missing = android[1]; } else if (OMITTED.test(body)) { key = bare(body.replace(/\u200e<[^<>\n]{3,40}>\s*$/, '')).trim(); text = body.replace(OMITTED, ''); gone = true; } // key: the words this message was known by before the mark was understood
  text = bare(text.replace(/\u200e<[^<>\n]{3,40}>\s*$/, '')).trim();
  // said: what was written beside a file that is not here. By it the message is found when it already passed with its file.
  return { text: [missing && `[${bare(missing).trim()}: לא נכלל בקובץ הייצוא]`, gone && '[מדיה שלא נכללה בקובץ הייצוא]', text].filter(Boolean).join('\n'), file, ...(missing || gone ? { said: text } : {}), ...(key ? { key } : {}) };
}
