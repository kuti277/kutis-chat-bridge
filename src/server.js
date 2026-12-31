import { createServer } from 'node:http';
import { resolveMx } from 'node:dns/promises';
import { createServer as createSecure } from 'node:https';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createWa } from './wa.js';
import { createGoogle } from './google.js';
import { createGmail } from './gmail.js';
import { createBridge } from './bridge.js';
import { createScreen } from './screen.js';
import { openExported, peekZip, titleOfExport, sameChat } from './exported.js';
import { createMail, validAddress } from './mail.js';
import { createApp, SHOWN } from './app.js';
import { cleanName, phoneOf, snippet } from './text.js';
import { createBrowser } from './browser.js';
import { createMeet, shareBrowser, FLAGS } from './meet/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// outside the program folder: holds the WhatsApp session and the Google sign-in, and must survive an update
const HOME = process.env.KUTIS_HOME || join(homedir(), 'KUTIS-Chat-Bridge');
const VERSION = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
/** What answers at the open door: the messages screen and nothing of the settings. */
const DOOR = new Set(['/health', '/m', '/m.js', '/m.css', '/sw.js', '/manifest.json', '/icon.svg', '/icon-192.png', '/icon-512.png', '/logo.webp', '/logo-bg.webp']);
const NO_BOX = 'תיבת המייל של הגשר לא מוגדרת. מגדירים אותה בהגדרות';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/manifest+json', '.png': 'image/png', '.webp': 'image/webp' };
const DEFAULTS = { active: true, groups: true, privateChats: true, namesInPrivate: true, history: true, relay: false, relayGroups: false, chatGroups: true, relayPhone: '', myName: '', members: [] };
const MAX_EXPORT = 2 * 1024 ** 3, MAX_LINES = 10_000;
class Fail extends Error { constructor(status, message) { super(message); this.status = status; } }

export async function startServer({ port = 4720, host = '127.0.0.1', data = join(HOME, 'data'), password = '', setup = false, tls = null, screen = createScreen(), waFactory = createWa, googleFetch, gmailFactory = createGmail, mailEvery = 20_000, appPort = null, mailFactory = createMail, mx = resolveMx, meetFactory = createMeet } = {}) {
  const local = LOOPBACK.has(host);
  // a server installed without a password asks the first visitor to choose one; until then it does nothing else
  if (!local && !setup && password.length < 10) throw new Error('בהפעלה בשרת חובה להגדיר ADMIN_PASSWORD באורך 10 תווים לפחות');
  mkdirSync(data, { recursive: true });
  const db = openDb(join(data, 'bridge.db'));
  let settings = { ...DEFAULTS, ...db.get('settings', {}) };
  const imports = join(data, 'imports'), offered = new Map(); mkdirSync(imports, { recursive: true });
  // the Android app of the messages screen, when its owner uploaded one: the file itself, and the mark that lets it open the screen without an address bar
  const apk = join(data, 'phone-app.apk'), apkLinks = join(data, 'phone-app.json'), phoneApp = () => { try { const s = statSync(apk); return { size: s.size, at: Math.round(s.mtimeMs) }; } catch { return null; } };
  /** An uploaded export is kept only until its last message has passed. */
  const mailFiles = join(data, 'mailfiles'); mkdirSync(mailFiles, { recursive: true }); // what came attached to an answer by mail, until it has passed on
  const keep = (buf) => { const p = join(mailFiles, randomBytes(12).toString('hex')); writeFileSync(p, buf); return p; };
  const app = createApp({ db, dir: join(data, 'appfiles') }), uploads = new Map(); // files that the messages screen is about to send
  const tidy = () => { db.cleanup(); app.tidy(); for (const f of readdirSync(mailFiles)) if (Date.now() - statSync(join(mailFiles, f)).mtimeMs > 3 * 86_400_000) rmSync(join(mailFiles, f), { force: true }); for (const f of readdirSync(imports)) if (!offered.has(f) && !db.one("SELECT 1 FROM jobs WHERE done=0 AND dir='hist' AND payload LIKE ?", `%${f}%`)) rmSync(join(imports, f), { force: true }); };
  tidy(); const timer = setInterval(tidy, 3_600_000); timer.unref();

  let bridge, meet;
  const wa = waFactory({ db, file: join(data, 'wa-session.db'), onMessage: (m) => { meet.heard(m); return bridge.fromWhatsApp(m); }, onGroup: (g) => bridge.fromGroup(g), onRename: (g) => bridge.renamed(g), onHistory: (h) => bridge.fromHistory(h), onOpen: () => bridge.tick() });
  const official = createGoogle({ db, ...(googleFetch ? { fetch: googleFetch } : {}) }), chrome = shareBrowser(createBrowser({ dir: join(data, 'google-browser'), extra: FLAGS })), gmail = gmailFactory({ db, dir: data, screen: local ? null : screen, browser: chrome }); // one Chrome for Chat and for the browser shown in Meet calls
  const window = () => gmail.status().available && (local || screen.available()); // a server needs a virtual screen for the sign-in
  // two ways into Google Chat: a separate browser signed in to any account, or the official connection of a Workspace account
  const mode = () => db.get('g_mode') || (db.get('g_token') || !window() ? 'official' : 'browser');
  const gc = new Proxy({}, { get: (_, key) => (mode() === 'browser' ? gmail : official)[key] });
  const mail = mailFactory({ db });
  bridge = createBridge({ db, wa, gc, mail, keep, hear: (l, e) => app.hear(l, e), settings: () => (mode() === 'browser' ? { ...settings, members: [] } : settings) });
  meet = meetFactory({ db, browser: chrome, ready: () => mode() === 'browser' && gmail.ready(), me: () => db.get('m_account', null)?.name || '', tell: (m, text) => wa.send(m.raw.key.remoteJid, { text }, {}), mail: (m) => new Promise((ok, no) => { mail.post(m, (e) => { db.log('error', 'מייל', e.message); no(e); }).then(ok); }), mailReady: () => mail.configured() });
  let reading = false; // a letter that answers no WhatsApp chat is a conversation of its own in the messages screen
  const readMailbox = async () => { if (reading || !mail.configured() || !settings.active) return; reading = true; try { await mail.poll((m) => meet.mailed(m) || bridge.fromMail(m) || (m.from !== mail.status()?.user && app.mailIn(m))); } finally { reading = false; } };
  const mailTimer = setInterval(() => { readMailbox().catch((e) => db.log('error', 'מייל', e.message)); }, mailEvery); mailTimer.unref();

  /* ---------- access ---------- */
  // who is signed in is remembered across a restart, or a phone would have to sign in again after every nightly update; only a hash of each ticket is kept
  const digest = (t) => createHash('sha256').update(String(t || '')).digest('hex'), SESSION = 60 * 86_400_000;
  const tokens = new Map(Object.entries(db.get('sessions', {})).filter(([, exp]) => exp > Date.now())), tries = new Map(), knocks = [];
  const same = (a, b) => { const h = (x) => createHash('sha256').update(String(x)).digest(); return timingSafeEqual(h(a), h(b)); };
  const cookie = (req) => /(?:^|;\s*)kbridge=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
  const hash = (p, salt) => scryptSync(String(p), salt, 32).toString('hex');
  const chosen = () => (setup && !password ? db.get('admin', null) : null), unset = () => setup && !password && !chosen();
  const correct = (p) => { const c = chosen(); return c ? same(hash(p, c.salt), c.hash) : !!password && same(p, password); };
  const signedIn = (req) => { if (!password && !setup) return true; const exp = tokens.get(digest(cookie(req))); return !!exp && exp > Date.now(); };
  const isUpload = (req) => req.method === 'POST' && ['/api/chats/export', '/api/app/upload', '/api/phoneapp'].includes(req.url.split('?')[0]);
  function guard(req) {
    const name = (req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    if (local && (!LOOPBACK.has(name) || req.headers['x-forwarded-for'])) throw new Fail(403, 'מסך הניהול נפתח רק מהמחשב הזה');
    if (req.method !== 'GET') {
      const o = req.headers.origin;
      if (o && (o === 'null' || new URL(o).host !== req.headers.host)) throw new Fail(403, 'בקשה מאתר אחר');
      if (!/^application\/json/.test(req.headers['content-type'] || '') && !(isUpload(req) && req.headers['content-type'] === 'application/octet-stream')) throw new Fail(415, 'נדרש JSON');
    }
  }
  async function body(req) {
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > 200_000) throw new Fail(413, 'הבקשה גדולה מדי'); chunks.push(c); }
    if (!n) return {};
    try { return JSON.parse(Buffer.concat(chunks)) || {}; } catch { throw new Fail(400, 'JSON לא תקין'); }
  }
  /** The Android app, as its owner built it. What is not an app is refused; the mark of its key comes from inside the file. */
  async function takeApp(req) {
    const tmp = `${apk}.new`, MAX = 60 * 1024 * 1024; if (Number(req.headers['content-length'] || 0) > MAX) throw new Fail(413, 'הקובץ גדול מדי');
    try {
      let n = 0; await pipeline(req, async function* (from) { for await (const c of from) { n += c.length; if (n > MAX) throw new Fail(413, 'הקובץ גדול מדי'); yield c; } }, createWriteStream(tmp));
      const z = await peekZip(tmp, 'assetlinks.json').catch(() => null); if (!z || !z.names.has('AndroidManifest.xml') || !z.names.has('classes.dex')) throw new Fail(400, 'זה לא קובץ של אפליקציית אנדרואיד (APK)');
      let links = null; try { const j = JSON.parse(z.data); if (Array.isArray(j) && j.every((x) => x?.target?.namespace === 'android_app')) links = j; } catch { /* an app without the mark still installs, only with an address bar */ }
      if (links) writeFileSync(apkLinks, JSON.stringify(links)); else rmSync(apkLinks, { force: true });
      renameSync(tmp, apk); db.log('info', 'אפליקציה לטלפון', `הועלה קובץ של ${Math.round(n / 1024)}KB`); return { ...phoneApp(), links: !!links };
    } catch (e) { rmSync(tmp, { force: true }); throw e; }
  }
  /** The file of "Export chat". It is read and described here, and passes to the space only after the user agrees. */
  async function upload(req, id) {
    const l = db.one('SELECT wa, name FROM links WHERE wa=? AND space IS NOT NULL', id); if (!l) throw new Fail(404, 'לשיחה הזאת עוד אין מרחב');
    const disk = statfsSync(imports), room = Math.min(MAX_EXPORT, disk.bavail * disk.bsize - 1e9); if (Number(req.headers['content-length'] || 0) > room) throw new Fail(413, room < MAX_EXPORT ? 'אין מספיק מקום פנוי לקובץ הזה' : 'הקובץ גדול מ-2GB. אפשר לייצא שוב בלי מדיה');
    const name = `${randomBytes(12).toString('hex')}.export`, path = join(imports, name); offered.set(name, null);
    let title = ''; try { title = decodeURIComponent(String(req.headers['x-export-name'] || '')).slice(0, 300); } catch { /* a name that cannot be read tells nothing */ }
    try {
      let n = 0; await pipeline(req, async function* (from) { for await (const c of from) { n += c.length; if (n > room) throw new Fail(413, 'הקובץ גדול מדי'); yield c; } }, createWriteStream(path));
      return await describe(name, l, title);
    } catch (e) { clearTimeout(offered.get(name)?.drop); offered.delete(name); rmSync(path, { force: true }); throw e; }
  }
  /** What a file would add to one chat, row by row so the screen can count a choice, and whether it looks like the export of another chat. */
  async function describe(name, l, title) {
    const path = join(imports, name), all = await openExported(path).catch((e) => { throw new Fail(400, e.message); }); if (!all.length) throw new Fail(400, 'לא נמצאו הודעות בקובץ. צריך קובץ מתוך "ייצוא צ\'אט" בוואטסאפ');
    const list = bridge.newInExport(l.wa, all), kept = list.slice(-MAX_LINES), known = all.length - list.length;
    clearTimeout(offered.get(name)?.drop); const drop = setTimeout(() => { offered.delete(name); rmSync(path, { force: true }); }, 1_800_000); drop.unref();
    offered.set(name, { wa: l.wa, list: kept, drop, title });
    // nothing of it is in this chat, and the file carries another name: it is asked about before anything passes
    const of = titleOfExport(all.entry) || titleOfExport(title) || all.chat || '', other = !!of && !known && !sameChat(of, l.name), match = other ? db.all('SELECT wa, name FROM links WHERE space IS NOT NULL AND wa<>?', l.wa).find((x) => sameChat(of, x.name)) : null;
    const authors = [...new Set(kept.map((m) => m.author))], place = new Map(authors.map((a, i) => [a, i]));
    return { file: name, wa: l.wa, name: l.name, count: kept.length, known, older: list.length - kept.length, media: kept.filter((m) => m.file).length, from: kept[0]?.at, to: kept.at(-1)?.at, authors, rows: kept.map((m) => [m.at, place.get(m.author), m.file ? 1 : 0]), ...(other ? { other: of, ...(match ? { match: { wa: match.wa, name: match.name } } : {}) } : {}) };
  }
  /** The part of a file the user chose: days, writers, written messages or files. */
  const picked = (list, p) => {
    if (!p || typeof p !== 'object') return list;
    const from = Number(p.from) || 0, to = Number(p.to) || Infinity, who = Array.isArray(p.authors) ? new Set(p.authors.map(String)) : null;
    return list.filter((m) => m.at >= from && m.at <= to && (!who || who.has(m.author)) && (m.file ? p.files !== false : p.text !== false));
  };
  /** A file the messages screen is about to send. It waits here until the message itself comes. */
  async function attach(req, q) {
    const chunks = []; let n = 0; for await (const c of req) { n += c.length; if (n > 64 * 1024 * 1024) throw new Fail(413, 'הקובץ גדול מ-64MB'); chunks.push(c); }
    if (!n) throw new Fail(400, 'הקובץ ריק');
    const type = String(q.get('type') || '').split(';')[0].trim().toLowerCase(), token = randomBytes(12).toString('hex'), kept = app.keep(Buffer.concat(chunks));
    uploads.set(token, { ...kept, mime: /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : 'application/octet-stream', name: String(q.get('name') || 'file').replace(/[\\/\r\n"]+/g, '_').slice(-150), size: n });
    if (uploads.size > 40) uploads.delete(uploads.keys().next().value);
    return { token };
  }
  /** A message's file for the page. A kind the browser may show is shown; anything else is only saved, and nothing in it can run. */
  function hand(req, res, id) {
    const f = app.file(id); if (!f) throw new Fail(404, 'הקובץ כבר לא שמור');
    const shown = SHOWN.test(f.mime), range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || ''); let from = 0, to = f.size - 1;
    if (range && (range[1] || range[2])) { if (range[1]) { from = Number(range[1]); if (range[2]) to = Math.min(to, Number(range[2])); } else from = Math.max(0, f.size - Number(range[2])); }
    const part = !!range && from <= to && from < f.size; if (!part) { from = 0; to = f.size - 1; }
    res.writeHead(part ? 206 : 200, { 'content-type': shown ? f.mime : 'application/octet-stream', 'content-length': to - from + 1, 'accept-ranges': 'bytes', ...(part ? { 'content-range': `bytes ${from}-${to}/${f.size}` } : {}), 'content-disposition': `${shown ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name || 'file')}`, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'" });
    if (f.size) createReadStream(f.path, { start: from, end: to }).on('error', () => res.destroy()).pipe(res); else res.end();
    return undefined;
  }
  /** Keeps one request open and says through it that something changed, so the page does not have to keep asking. */
  function follow(req, res) {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' }); res.write('retry: 3000\n\n');
    const off = app.listen((ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`)), beat = setInterval(() => res.write(': \n\n'), 25_000);
    req.on('close', () => { off(); clearInterval(beat); });
    return undefined;
  }
  const bad = async (fn) => { try { return await fn(); } catch (e) { throw e instanceof Fail ? e : new Fail(400, e.message); } };

  const chatRows = () => db.all('SELECT l.wa, l.name, l.is_group, l.on_, l.uri, l.last_at, l.space IS NOT NULL AS open, (SELECT COUNT(*) FROM jobs j WHERE j.wa=l.wa AND j.done=0) waiting FROM links l ORDER BY l.last_at DESC LIMIT 500').map((c) => ({ ...c, uri: /^https:\/\//.test(c.uri || '') ? c.uri : '' }));
  /** Does this name take mail at all? Only a clear "no" from the name service counts, so a network fault never turns a real address away. */
  const hasBox = async (domain) => { try { return (await mx(domain)).some((r) => r.exchange && r.exchange !== '.'); } catch (e) { return !['ENOTFOUND', 'ENODATA'].includes(e.code); } };
  /** A message of the owner in the messages screen that WhatsApp can still change. */
  const own = (b) => { const m = db.one('SELECT wa, wa_id, at, mine, mime FROM msgs WHERE wa=? AND wa_id=?', String(b.wa), String(b.key)); if (!m || !m.mine || m.wa.startsWith('mail:') || m.wa_id.includes('#')) throw new Error('אפשר לשנות רק הודעה שלך'); if (!wa.ready()) throw new Error('הוואטסאפ של הגשר לא מחובר כרגע'); return m; };
  const api = {
    'GET state': () => ({
      wa: wa.status(), google: { ...gc.status(), mode: mode(), browser: window(), screen: !local }, settings, mail: mail.status(), phones: app.phones(), problem: bridge.problem(), password: !!password || setup, local, version: VERSION, phoneApp: phoneApp(),
      past: db.one("SELECT COUNT(*) n FROM jobs WHERE done=0 AND dir='hist'").n, pastSaved: db.one('SELECT COUNT(*) n FROM past').n,
      waiting: db.one('SELECT COUNT(*) n FROM jobs WHERE done=0').n, chats: db.one('SELECT COUNT(*) n FROM links WHERE space IS NOT NULL').n,
      today: Object.fromEntries(db.all('SELECT dir, COUNT(*) n FROM jobs WHERE done=1 AND error IS NULL AND at>? GROUP BY dir', new Date().setHours(0, 0, 0, 0)).map((r) => [r.dir, r.n])),
    }),
    'POST settings': (b) => bad(async () => {
      const s = { ...settings };
      for (const k of ['active', 'groups', 'privateChats', 'namesInPrivate', 'history', 'relay', 'relayGroups', 'chatGroups']) if (k in b) s[k] = !!b[k];
      if ('relayPhone' in b) {
        s.relayPhone = phoneOf(b.relayPhone); if (b.relayPhone && !s.relayPhone) throw new Error('מספר הטלפון לא תקין');
        if (s.relayPhone && s.relayPhone === wa.status().me) throw new Error('זה המספר שמחובר לגשר. צריך את המספר השני שלך');
        if (s.relayPhone && s.relayPhone !== settings.relayPhone) { if (!wa.ready()) throw new Error('קודם צריך לחבר את הוואטסאפ'); if (!await wa.lookup(s.relayPhone)) throw new Error('למספר הזה אין וואטסאפ'); db.run('DELETE FROM relay'); } // the groups of another number stay with it
      }
      if (s.relay && !s.relayPhone) throw new Error('קודם שומרים את המספר הרגיל שלך');
      if ('myName' in b) s.myName = cleanName(b.myName);
      if ('members' in b) {
        const list = [...new Set(String(b.members).split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))], wrong = list.find((x) => !/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(x));
        if (wrong) throw new Fail(400, `כתובת לא תקינה: ${wrong}`); if (list.length > 45) throw new Fail(400, 'אפשר להוסיף עד 45 כתובות');
        s.members = list;
      }
      if (s.active !== settings.active) (s.active ? bridge.resume : bridge.suspend)();
      settings = s; db.set('settings', s); return s;
    }),
    'POST wa/connect': async () => { wa.connect(); await new Promise((r) => { setTimeout(r, 300); }); return wa.status(); },
    'POST wa/import': async () => { await wa.logout(); wa.connect(); return wa.status(); }, // the phone sends its whole history only to a device that was just linked
    'POST wa/logout': async () => { await wa.logout(); return wa.status(); },
    'POST google/mode': (b) => bad(async () => { if (b.mode !== 'browser' && b.mode !== 'official') throw new Error('אפשרות לא מוכרת'); if (b.mode === 'browser' && !window()) throw new Error('בשרת הזה חסרים הרכיבים לחיבור דרך הדפדפן'); if (b.mode !== mode()) { db.set('g_mode', b.mode); if (b.mode === 'official') await gmail.pause(); } return {}; }),
    'POST google/signin': () => bad(async () => { if (!window()) throw new Error('בשרת הזה חסרים הרכיבים לחיבור דרך הדפדפן'); await gmail.signIn(); return gmail.status(); }),
    'POST google/signin-done': () => { gmail.finishSignIn(); return {}; },
    'POST google/client': (b) => bad(() => { official.saveClient(String(b.text || '')); return official.status(); }),
    'POST google/robot': (b) => bad(() => { official.saveRobot(String(b.text || '')); return official.status(); }),
    'POST google/start': () => bad(() => ({ url: official.authUrl(`http://127.0.0.1:${port}`) })),
    'POST google/finish': (b) => bad(async () => { let u; try { u = new URL(String(b.url || '').trim()); } catch { throw new Error('צריך להדביק את הכתובת המלאה משורת הכתובת'); } return { email: await official.finish(u.searchParams) }; }),
    'POST google/disconnect': async () => { await gc.disconnect(); return gc.status(); },
    'GET app/chats': () => ({ chats: app.chats(), me: settings.myName || wa.myName() || '', push: app.pushKey(), ready: wa.ready() && gc.ready(), mail: mail.status()?.user || '', relay: !!settings.relayPhone, version: VERSION }),
    'POST phoneapp/remove': () => { rmSync(apk, { force: true }); rmSync(apkLinks, { force: true }); return {}; },
    'POST app/mail': (b) => bad(() => {
      const to = String(b.to || '').trim().toLowerCase(); if (!validAddress(to)) throw new Error('כתובת המייל לא תקינה'); if (!mail.configured()) throw new Error(NO_BOX); if (to === mail.status().user) throw new Error('זו הכתובת של הגשר עצמו');
      return { wa: app.mailStart(to, String(b.name || '').replace(/[\r\n<>"]+/g, ' ').trim().slice(0, 80), String(b.subject || '').replace(/\s+/g, ' ').trim().slice(0, 200)) };
    }),
    'GET app/messages': (q) => app.messages(String(q.wa || ''), q.at ? { at: Number(q.at), id: Number(q.id) } : null, q.limit),
    'POST app/seen': (b) => { app.seen(String(b.wa)); return {}; },
    'POST app/send': (b) => bad(async () => {
      if (String(b.wa).startsWith('mail:')) return letter(b);
      const l = db.one('SELECT * FROM links WHERE wa=?', String(b.wa)); if (!l) throw new Error('השיחה לא נמצאה'); if (!wa.ready()) throw new Error('הוואטסאפ של הגשר לא מחובר כרגע');
      const marks = (Array.isArray(b.files) ? b.files : []).slice(0, 10).map(String), files = marks.map((t) => { const f = uploads.get(t); if (!f) throw new Error('הקובץ כבר לא כאן. צריך לצרף אותו שוב'); return f; }), text = String(b.text || '').slice(0, 20_000);
      const key = bridge.write(l.wa, { text, files: files.map(({ path, mime, name, size }) => ({ path, mime, name, size })), quote: b.quote });
      app.wrote(l, key, { author: settings.myName || wa.myName() || 'אני', text: text.trim(), quote: String(b.quote || ''), files }); for (const t of marks) uploads.delete(t);
      return { key };
    }),
    'POST app/react': (b) => bad(async () => { if (String(b.wa).startsWith('mail:')) throw new Error("במייל אין תגובות באימוג'י"); if (!wa.ready()) throw new Error('הוואטסאפ של הגשר לא מחובר כרגע'); await bridge.react(String(b.wa), String(b.key), String(b.text || '').slice(0, 16)); return {}; }),
    'POST app/edit': (b) => bad(async () => { const m = own(b); if (m.mime) throw new Error('אפשר לערוך רק הודעת טקסט'); if (Date.now() - m.at > 15 * 60_000) throw new Error('וואטסאפ מאפשר לערוך רק ברבע השעה הראשונה'); await bridge.change(m.wa, m.wa_id, String(b.text || '').slice(0, 20_000)); return {}; }),
    'POST app/delete': (b) => bad(async () => { const m = own(b); if (Date.now() - m.at > 48 * 3_600_000) throw new Error('וואטסאפ מאפשר למחוק אצל כולם רק ביומיים הראשונים'); await bridge.change(m.wa, m.wa_id, null); return {}; }),
    // what mail needs before it works, from the messages screen: the owner's everyday number, and the bridge's own mailbox. Each is checked before it is kept
    'POST app/box': (b) => bad(async () => {
      if (b.phone) await api['POST settings']({ relayPhone: b.phone });
      // the same address with no new password changes nothing in the mailbox, so it is not tried again; a new password for it keeps the servers it has
      const old = mail.status(), same = !!old && String(b.user || '').trim().toLowerCase() === old.user;
      if (b.pass || (b.user && !same)) await api['POST mail']({ ...(same ? { smtpHost: old.smtpHost, smtpPort: old.smtpPort, imapHost: old.imapHost, imapPort: old.imapPort } : {}), name: old?.name || '', ...b });
      return { mail: mail.status()?.user || '', relay: !!settings.relayPhone };
    }),
    // a Google Meet call from a chat: the bridge makes the call in its own Google account, and the link goes to the chat like any message
    'POST app/call': (b) => bad(async () => {
      const id = String(b.wa); if (!id.startsWith('mail:') && !db.one('SELECT 1 FROM links WHERE wa=?', id)) throw new Error('השיחה לא נמצאה');
      if (!id.startsWith('mail:') && !wa.ready()) throw new Error('הוואטסאפ של הגשר לא מחובר כרגע'); // before a call is made that nobody would hear of
      const url = `https://meet.google.com/${await meet.newCall()}`; await api['POST app/send']({ wa: id, text: `📞 שיחת Google Meet, נכנסים כאן:\n${url}` }); return { url };
    }),
    // a new chat by what was typed. A number: its WhatsApp is looked up, and the chat opens under the number. An address: a WhatsApp group under the address, and the address gets the group by mail
    'POST app/new': (b) => bad(async () => {
      const to = String(b.to || '').trim(); if (!gc.ready() || !wa.ready()) throw new Error('קודם צריך לחבר גם וואטסאפ וגם גוגל');
      if (to.includes('@')) {
        const email = to.toLowerCase(); if (!validAddress(email)) throw new Error('כתובת המייל לא תקינה'); if (!mail.configured()) throw new Error(NO_BOX); if (email === mail.status().user) throw new Error('זו הכתובת של הגשר עצמו');
        const had = db.one('SELECT l.wa FROM links l JOIN mailers m ON m.wa=l.wa WHERE m.email=? AND l.made=1 AND (SELECT COUNT(*) FROM mailers x WHERE x.wa=l.wa)=1 ORDER BY m.at LIMIT 1', email); if (had) return { wa: had.wa, kind: 'mail', old: true };
        if (!await hasBox(email.split('@')[1])) throw new Error('לכתובת הזאת אין תיבת מייל. כדאי לבדוק מה שכתוב אחרי ה-@');
        if (!settings.relayPhone) return { wa: app.mailStart(email, '', ''), kind: 'letters' }; // WhatsApp opens no group without a second member
        const name = cleanName(email), l = db.one('SELECT * FROM links WHERE name=? AND is_group=1 AND made=1', name) || await bridge.createGroup(name);
        if (!db.one('SELECT 1 FROM mailers WHERE wa=? AND email=?', l.wa, email)) await bridge.mailAdd(l.wa, email, cleanName(email.split('@')[0]) || email, false);
        return { wa: l.wa, kind: 'mail' };
      }
      const d = phoneOf(to); if (!d) throw new Error('צריך לכתוב מספר טלפון או כתובת מייל');
      const jid = await wa.lookup(d); if (!jid) throw new Error('למספר הזה אין וואטסאפ');
      const had = db.one('SELECT name, space FROM links WHERE wa=?', jid), l = await bridge.open(jid, had?.name || `+${d}`, false); return { wa: l.wa, kind: 'phone', old: !!had?.space };
    }),
    'POST app/rename': (b) => bad(async () => { const id = String(b.wa), n = cleanName(b.name); if (!n) throw new Error('חסר שם'); if (id.startsWith('mail:')) { db.run('UPDATE mailbox SET name=? WHERE addr=?', n, id.slice(5)); return {}; } if (!wa.ready()) throw new Error('הוואטסאפ של הגשר לא מחובר כרגע'); return bridge.rename(id, n); }),
    // a new chat from the messages screen: a number, or a WhatsApp group that has no space yet
    'GET app/groups': () => bad(async () => { if (!wa.ready()) throw new Error('הוואטסאפ של הגשר לא מחובר כרגע'); const have = new Set(db.all('SELECT wa FROM links WHERE space IS NOT NULL UNION SELECT grp FROM relay').map((r) => r.wa)); return { groups: (await wa.groups()).filter((g) => !have.has(g.id)).map((g) => ({ id: g.id, name: g.name })).slice(0, 300) }; }),
    'POST app/open': (b) => bad(async () => { const l = await api['POST chats/open'](b.newGroup != null ? { newGroup: b.newGroup } : { phone: b.phone, name: b.name, group: b.group }); return { wa: l.wa }; }),
    // who follows a chat by mail, for a person without Chat and without WhatsApp
    'GET app/followers': (q) => ({ box: mail.configured(), list: db.all('SELECT email, name FROM mailers WHERE wa=? ORDER BY at, email', String(q.wa || '')) }),
    'POST app/follow': (b) => bad(() => bridge.mailAdd(String(b.wa), b.email, b.name, !!b.history)),
    'POST app/unfollow': (b) => { bridge.mailRemove(String(b.wa), String(b.email)); return {}; },
    'POST app/push': (b) => bad(() => { app.subscribe(b); return { phones: app.phones() }; }),
    'GET app/alerts': (q) => app.alerts(q.after),
    'POST app/push/remove': (b) => { app.unsubscribe(b.endpoint); return {}; },
    'POST mail': (b) => bad(() => mail.save({ ...b, plain: !!b.plain && LOOPBACK.has(String(b.smtpHost)) && LOOPBACK.has(String(b.imapHost)) })),
    'POST mail/forget': () => { mail.forget(); return {}; },
    'POST chats/mail': (b) => bad(() => bridge.mailAdd(String(b.wa), b.email, b.name, !!b.history)),
    'POST chats/mail/remove': (b) => { bridge.mailRemove(String(b.wa), String(b.email)); return {}; },
    'POST chats/mail/history': (b) => bad(() => { bridge.mailHistory(String(b.wa), String(b.email)); return {}; }),
    'GET chats': () => { const by = Map.groupBy(db.all('SELECT wa, email, name FROM mailers ORDER BY at, email'), (m) => m.wa); return chatRows().map((c) => ({ ...c, mail: (by.get(c.wa) || []).map(({ email, name }) => ({ email, name })) })); },
    'POST chats/toggle': (b) => { const l = db.one('SELECT wa FROM links WHERE wa=?', String(b.wa)); if (!l) throw new Fail(404, 'השיחה לא נמצאה'); bridge.toggle(l.wa, !!b.on); return {}; },
    'POST chats/reopen': (b) => bad(async () => { if (!gc.ready() || !wa.ready()) throw new Error('קודם צריך לחבר גם וואטסאפ וגם גוגל'); return bridge.reopen(String(b.wa)); }),
    'POST chats/import': (b) => bad(async () => {
      const name = String(b.file), o = offered.get(name); if (!o) throw new Error('הקובץ כבר לא כאן. צריך להעלות אותו שוב');
      const path = join(imports, name); clearTimeout(o.drop);
      let count = 0; try { count = b.go ? bridge.fromExport(o.wa, picked(o.list, b.pick), path) : 0; return { count }; } finally { offered.delete(name); if (!count) rmSync(path, { force: true }); }
    }),
    'POST chats/aim': (b) => bad(async () => { // the same file, for another chat
      const name = String(b.file), o = offered.get(name); if (!o) throw new Error('הקובץ כבר לא כאן. צריך להעלות אותו שוב');
      const l = db.one('SELECT wa, name FROM links WHERE wa=? AND space IS NOT NULL', String(b.wa)); if (!l) throw new Error('לשיחה הזאת עוד אין מרחב');
      return describe(name, l, o.title);
    }),
    'GET groups': () => bad(async () => { const have = new Set(db.all('SELECT wa FROM links WHERE space IS NOT NULL UNION SELECT grp FROM relay').map((r) => r.wa)); return (await wa.groups()).filter((g) => !have.has(g.id)).sort((a, b) => a.name.localeCompare(b.name, 'he')); }),
    'POST chats/open': (b) => bad(async () => {
      if (!gc.ready() || !wa.ready()) throw new Error('קודם צריך לחבר גם וואטסאפ וגם גוגל');
      if (b.newGroup != null) return bridge.createGroup(String(b.newGroup));
      if (b.group) { const g = (await wa.groups()).find((x) => x.id === b.group); if (!g) throw new Error('הקבוצה לא נמצאה'); return bridge.open(g.id, g.name, true); }
      const d = phoneOf(b.phone); if (!d) throw new Error('מספר הטלפון לא תקין');
      const jid = await wa.lookup(d); if (!jid) throw new Error('למספר הזה אין וואטסאפ');
      return bridge.open(jid, cleanName(b.name) || wa.nameOf([jid]) || `+${d}`, false);
    }),
    'GET log': () => db.all('SELECT * FROM log ORDER BY id DESC LIMIT 200'),
    ...Object.fromEntries(Object.entries(meet.api).map(([k, fn]) => [k, (b) => bad(() => fn(b))])),
  };

  /** What was written in the messages screen to a conversation by mail leaves as a letter, in the thread of that conversation. */
  async function letter(b) {
    const box = app.mailChat(String(b.wa)); if (!box) throw new Error('השיחה לא נמצאה'); if (!mail.configured()) throw new Error(NO_BOX);
    const marks = (Array.isArray(b.files) ? b.files : []).slice(0, 10).map(String), files = marks.map((t) => { const f = uploads.get(t); if (!f) throw new Error('הקובץ כבר לא כאן. צריך לצרף אותו שוב'); return f; }), text = String(b.text || '').slice(0, 20_000).trim();
    if (!text && !files.length) throw new Error('אין מה לשלוח');
    const q = b.quote ? db.one('SELECT text, fname FROM msgs WHERE wa=? AND wa_id=?', box.wa, String(b.quote)) : null, id = `kma.${randomBytes(12).toString('hex')}`, first = !box.refs.length, me = settings.myName || wa.myName() || '';
    const subject = !box.subject ? 'הודעה' : first || /^(re|השב)\s*:/i.test(box.subject) ? box.subject : `Re: ${box.subject}`;
    await mail.send({ to: box.addr, ...(me ? { fromName: me } : {}), subject, text: [q ? snippet(q.text || q.fname || '', 300).replace(/^/gm, '> ') : '', text].filter(Boolean).join('\n\n'), files: files.map((f) => ({ buf: readFileSync(f.path), mime: f.mime, name: f.name })), id, refs: box.refs });
    app.wrote({ wa: box.wa }, id, { author: me || 'אני', text: first && box.subject ? `*${box.subject.replace(/\*/g, '')}*\n${text}` : text, quote: String(b.quote || ''), files }); app.mailSent(box.addr, id); for (const t of marks) uploads.delete(t);
    return {};
  }

  async function route(req, res, door) {
    const u = new URL(req.url, 'http://x'), path = u.pathname;
    const send = (status, value, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }); res.end(JSON.stringify(value)); };
    if (path === '/health') return send(200, { ok: true, app: !!phoneApp() });
    guard(req);
    // the app and its mark are for anyone to fetch, a phone that is not signed in and the browser that checks the app
    if (req.method === 'GET' && path === '/.well-known/assetlinks.json') { let j; try { j = readFileSync(apkLinks); } catch { throw new Fail(404, 'לא נמצא'); } res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }); return res.end(j); }
    if (req.method === 'GET' && path === '/app.apk') {
      const f = phoneApp(); if (!f) throw new Fail(404, 'לא נמצא');
      res.writeHead(200, { 'content-type': 'application/vnd.android.package-archive', 'content-length': f.size, 'content-disposition': 'attachment; filename="kutis-messages.apk"', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
      return createReadStream(apk).on('error', () => res.destroy()).pipe(res);
    }
    if (door && !(DOOR.has(path) || path === '/api/login' || path.startsWith('/api/app/'))) { if (path === '/') { res.writeHead(302, { location: '/m' }); return res.end(); } throw new Fail(404, 'לא נמצא'); }
    if (path === '/' && u.searchParams.has('state')) { // back from Google's consent screen
      let q = ''; try { await official.finish(u.searchParams); } catch (e) { q = `?error=${encodeURIComponent(e.message)}`; }
      res.writeHead(303, { location: `/${q}` }); return res.end();
    }
    const line = (token) => `kbridge=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION / 1000}${local ? '' : '; Secure'}`;
    const enter = () => { const token = randomBytes(24).toString('base64url'); for (const [k, exp] of tokens) if (exp < Date.now()) tokens.delete(k); tokens.set(digest(token), Date.now() + SESSION); db.set('sessions', Object.fromEntries(tokens)); return send(200, {}, { 'set-cookie': line(token) }); };
    if (path === '/api/setup' && req.method === 'POST') {
      const p = String((await body(req)).password || ''); if (!unset()) throw new Fail(409, 'כבר נקבעה סיסמה'); if (p.length < 10) throw new Fail(400, 'צריך לפחות 10 תווים');
      const salt = randomBytes(16).toString('hex'); db.set('admin', { salt, hash: hash(p, salt) }); return enter();
    }
    if (path === '/api/login' && req.method === 'POST') {
      // at the open door everyone comes from the same local address, so who knocks is told apart by the address the proxy names
      const ip = door ? `door ${String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || '?'}` : req.socket.remoteAddress, t = tries.get(ip) || { n: 0, at: 0 }, at = Date.now();
      if (at - t.at > 60_000) t.n = 0;
      if (t.n >= (door ? 5 : 8)) throw new Fail(429, 'יותר מדי ניסיונות. לנסות שוב בעוד דקה.');
      while (knocks.length && at - knocks[0] > 3_600_000) knocks.shift();
      if (door && knocks.length >= 30 && at - knocks.at(-1) < 900_000) throw new Fail(429, 'יותר מדי ניסיונות כניסה מבחוץ. הכניסה מבחוץ נעולה לרבע שעה.'); // whoever is signed in already is not shut out
      t.n++; t.at = at; tries.set(ip, t); if (tries.size > 5000) tries.delete(tries.keys().next().value);
      if (!correct((await body(req)).password)) { if (door) { knocks.push(at); if (knocks.length === 30) db.log('error', 'כניסה מבחוץ', '30 ניסיונות כניסה שגויים בשעה אחת. הכניסה מבחוץ ננעלה לרבע שעה'); } throw new Fail(401, 'סיסמה שגויה'); }
      tries.delete(ip); return enter();
    }
    if (path.startsWith('/api/')) {
      if (!signedIn(req)) return send(401, { error: 'צריך להיכנס', setup: unset() });
      // a sign-in that is in use does not run out: once a day it gets its whole time again, so a phone that opens the screen is not asked for the password a second time
      const mine = cookie(req), key = digest(mine); if (mine && tokens.get(key) - Date.now() < SESSION - 86_400_000) { tokens.set(key, Date.now() + SESSION); db.set('sessions', Object.fromEntries(tokens)); res.setHeader('set-cookie', line(mine)); }
      if (isUpload(req)) return send(200, path === '/api/app/upload' ? await attach(req, u.searchParams) : path === '/api/phoneapp' ? await takeApp(req) : await upload(req, u.searchParams.get('wa') || ''));
      if (req.method === 'GET' && path === '/api/app/file') return hand(req, res, u.searchParams.get('id'));
      if (req.method === 'GET' && path === '/api/app/events') return follow(req, res);
      const fn = api[`${req.method} ${path.slice(5)}`]; if (!fn) throw new Fail(404, 'לא נמצא');
      return send(200, (await fn(req.method === 'POST' ? await body(req) : Object.fromEntries(u.searchParams))) ?? {});
    }
    const file = { '/': 'index.html', '/app.js': 'app.js', '/meet.js': 'meet.js', '/style.css': 'style.css', '/icon.svg': 'icon.svg', '/m': 'm.html', '/m.js': 'm.js', '/m.css': 'm.css', '/sw.js': 'sw.js', '/manifest.json': 'manifest.json', '/icon-192.png': 'icon-192.png', '/icon-512.png': 'icon-512.png', '/logo.webp': 'logo.webp', '/logo-bg.webp': 'logo-bg.webp', ...(local ? {} : { '/screen.html': 'screen.html', '/screen.js': 'screen.js' }) }[path] || (path.startsWith('/viewer/') && !local && signedIn(req) ? screen.file(path.slice(8)) : '');
    if (!file || req.method !== 'GET') throw new Fail(404, 'לא נמצא');
    res.writeHead(200, { 'content-type': `${TYPES[extname(file)]}; charset=utf-8`, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'none'" });
    res.end(await readFile(resolve(root, 'public', file)));
  }
  const answer = (door) => (req, res) => route(req, res, door).catch((e) => {
    if (!(e instanceof Fail)) db.log('error', 'שרת', e.stack || e.message);
    if (!res.headersSent) res.writeHead(e.status || 500, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: e instanceof Fail ? e.message : 'שגיאה פנימית. הפרטים ביומן.' }));
  });
  const server = (tls ? createSecure.bind(null, tls) : createServer)(answer(false));
  server.requestTimeout = 3_600_000; // an export with media can take a while to come up
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    try { guard(req); if (local || req.url !== '/screen' || !signedIn(req) || new URL(req.headers.origin).host !== req.headers.host) throw new Error('refused'); } catch { return socket.destroy(); }
    return screen.join(req, socket, head);
  });
  await new Promise((ok, no) => { server.once('error', no); server.listen(port, host, ok); });
  // a second door, on this machine alone, for a proxy that opens the messages screen to the world: the settings do not answer there
  let side = null;
  if (appPort != null) {
    side = (tls ? createSecure.bind(null, tls) : createServer)(answer(true)); side.requestTimeout = 600_000;
    await new Promise((ok) => { side.once('error', (e) => { db.log('error', 'הדלת למסך ההודעות', e.message); side = null; ok(); }); side.listen(appPort, '127.0.0.1', ok); });
  }
  if (db.get('wa_linked')) wa.connect();
  bridge.start(); meet.start();
  return {
    port: server.address().port, appPort: side ? side.address().port : null, db, bridge, gc, meet,
    readMailbox,
    app,
    async close() { clearInterval(timer); clearInterval(mailTimer); await mail.idle(); await app.idle(); server.closeAllConnections(); await new Promise((r) => { server.close(r); }); if (side) { side.closeAllConnections(); await new Promise((r) => { side.close(r); }); } await wa.stop(); await meet.stop(); await gmail.stop(); await bridge.stop(); db.close(); },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const port = Number(process.env.PORT || 4720), url = `http://127.0.0.1:${port}`;
  const open = () => { if (process.env.OPEN_BROWSER === '1') spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', windowsHide: true, detached: true }).unref(); };
  process.on('unhandledRejection', (e) => console.error(e));
  try {
    const s = await startServer({ port, host: process.env.HOST || '127.0.0.1', password: process.env.ADMIN_PASSWORD || '', setup: process.env.SETUP === '1', appPort: process.env.APP_PORT ? Number(process.env.APP_PORT) : LOOPBACK.has(process.env.HOST || '127.0.0.1') ? null : port + 1, tls: process.env.TLS_KEY ? { key: readFileSync(process.env.TLS_KEY), cert: readFileSync(process.env.TLS_CERT) } : null, ...(process.env.DATA_DIR ? { data: process.env.DATA_DIR } : {}) });
    console.log(`KUTIS Chat Bridge: ${url}`); open();
    let closing; for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { closing ??= Promise.race([s.close(), new Promise((r) => { setTimeout(r, 8000); })]).then(() => process.exit(0)); });
  } catch (e) {
    if (e.code === 'EADDRINUSE') { console.log(`Already running: ${url}`); open(); process.exit(0); }
    console.error(e.message); process.exit(1);
  }
}
