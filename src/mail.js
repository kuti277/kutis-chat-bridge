// Mail as one more way into a chat: a person gets every message as an email in one thread, and answers by replying to it.
// Sending is SMTP and reading is IMAP, both written here, so nothing new has to be installed.
import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { randomBytes } from 'node:crypto';

const CRLF = '\r\n', MAX_MAIL = 30 * 1024 * 1024, MAX_FILES = 20 * 1024 * 1024;
export const validAddress = (a) => typeof a === 'string' && a.length <= 254 && /^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(a);
const marks = (s) => String(s || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');

/* ---------- writing a letter ---------- */
/** A header value with letters outside ASCII, cut so that no line is too long and no letter is split. */
const word = (s) => {
  s = String(s || '').replace(/[\r\n]+/g, ' ').trim(); if (/^[\x20-\x7e]*$/.test(s)) return s;
  const out = []; let cur = '';
  for (const ch of s) { if (Buffer.byteLength(cur + ch) > 42) { out.push(cur); cur = ''; } cur += ch; }
  if (cur) out.push(cur);
  return out.map((x) => `=?UTF-8?B?${Buffer.from(x).toString('base64')}?=`).join(`${CRLF} `);
};
const person = (name, address) => { const n = String(name || '').replace(/[\r\n]+/g, ' ').trim(); return `${/^[\x20-\x7e]*$/.test(n) ? `"${n.replace(/["\\]/g, '')}"` : word(n)} <${address}>`; };
const lines76 = (buf) => buf.toString('base64').replace(/.{76}/g, `$&${CRLF}`).replace(/\r\n$/, '');
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** The same *bold* _italic_ ~strike~ that WhatsApp and Chat use, as a small page. */
const page = (text, foot) => `<div dir="auto" style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;white-space:pre-wrap">${esc(text).replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s.,!?:;)])/gm, '$1<b>$2</b>').replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s.,!?:;)])/gm, '$1<i>$2</i>').replace(/(^|[\s(])~([^~\n]+)~(?=$|[\s.,!?:;)])/gm, '$1<s>$2</s>').replace(/^&gt; (.*)$/gm, '<span style="color:#5f6368;border-inline-start:3px solid #dadce0;padding-inline-start:8px">$1</span>')}</div>${foot ? `<div dir="auto" style="font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#80868b;margin-top:14px">${esc(foot)}</div>` : ''}`;

/** { from, fromName, to, subject, text, files, id, refs } -> the letter as it goes on the wire. Ids come without < >. */
export function buildMail({ from, fromName, to, subject, text = '', foot = '', files = [], id, refs = [], date = new Date() }) {
  if (!validAddress(from) || !validAddress(to)) throw Object.assign(new Error('כתובת מייל לא תקינה'), { permanent: true });
  const mark = (n) => `kcb_${n}_${randomBytes(9).toString('hex')}`, alt = mark('a'), mix = mark('m');
  const head = [`From: ${person(fromName, from)}`, `To: <${to}>`, `Subject: ${word(subject)}`, `Date: ${date.toUTCString().replace('GMT', '+0000')}`, `Message-ID: <${id}>`,
    ...(refs.length ? [`In-Reply-To: <${refs.at(-1)}>`, `References: ${refs.map((r) => `<${r}>`).join(`${CRLF} `)}`] : []), 'MIME-Version: 1.0', 'X-Kcb: 1'];
  const leaf = (type, buf, extra = []) => [`Content-Type: ${type}`, 'Content-Transfer-Encoding: base64', ...extra, '', lines76(buf)].join(CRLF);
  const body = [`Content-Type: multipart/alternative; boundary="${alt}"`, '', `--${alt}`, leaf('text/plain; charset=utf-8', Buffer.from([text, foot].filter(Boolean).join('\n\n'))), `--${alt}`, leaf('text/html; charset=utf-8', Buffer.from(page(text, foot))), `--${alt}--`].join(CRLF);
  let size = 0; const kept = files.filter((f) => f?.buf?.length && (size += f.buf.length) <= MAX_FILES);
  if (!kept.length) return [...head, body].join(CRLF);
  const safe = (n) => String(n || 'file').replace(/[\r\n"\\/]+/g, '_').slice(-120);
  const parts = kept.map((f) => leaf(`${/^[\w.+-]+\/[\w.+-]+$/.test(f.mime || '') ? f.mime : 'application/octet-stream'}; name="${word(safe(f.name))}"`, f.buf, [`Content-Disposition: attachment; filename="${safe(f.name).replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(safe(f.name))}`]));
  return [...head, `Content-Type: multipart/mixed; boundary="${mix}"`, '', `--${mix}`, body, ...parts.flatMap((p) => [`--${mix}`, p]), `--${mix}--`].join(CRLF);
}

/* ---------- reading a letter ---------- */
const decoder = (cs) => { try { return new TextDecoder(String(cs || 'utf-8').trim()); } catch { return new TextDecoder(); } };
const qp = (s) => Buffer.from(s.replace(/=\r?\n/g, '').replace(/=([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
const words = (s) => String(s || '').replace(/(=\?[^?\s]+\?[bq]\?[^?\s]*\?=)\s+(?==\?)/gi, '$1').replace(/=\?([^?\s]+)\?([bq])\?([^?\s]*)\?=/gi, (_, cs, k, d) => decoder(cs.split('*')[0]).decode(k.toLowerCase() === 'b' ? Buffer.from(d, 'base64') : qp(d.replace(/_/g, ' '))));
function cut(buf) {
  let at = buf.indexOf('\r\n\r\n'), gap = 4; const lf = buf.indexOf('\n\n'); if (lf >= 0 && (at < 0 || lf < at)) { at = lf; gap = 2; }
  if (at < 0) { at = buf.length; gap = 0; }
  let text = buf.toString('utf8', 0, at); if (text.includes('\ufffd')) text = buf.toString('latin1', 0, at);
  const h = new Map();
  for (const l of text.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) { const i = l.indexOf(':'); if (i > 0) { const k = l.slice(0, i).trim().toLowerCase(); if (!h.has(k)) h.set(k, l.slice(i + 1).trim()); } }
  return { h, body: buf.subarray(at + gap) };
}
/** "type/sub; name=value; name*=utf-8''value" -> { type, name: value }. */
function params(v) {
  const out = { type: String(v || '').split(';')[0].trim().toLowerCase() }, long = new Map();
  for (const m of String(v || '').matchAll(/;\s*([\w.-]+?)(\*\d+)?(\*)?\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]*))/g)) {
    const k = m[1].toLowerCase(), val = m[4] !== undefined ? m[4].replace(/\\(.)/g, '$1') : m[5];
    if (!m[2] && !m[3]) { out[k] ??= val; continue; }
    const p = long.get(k) || { coded: false, list: [] }; if (m[3]) p.coded = true; p.list[m[2] ? Number(m[2].slice(1)) : 0] = val; long.set(k, p);
  }
  for (const [k, p] of long) { let s = p.list.join(''); if (p.coded) { const m = /^([^']*)'[^']*'(.*)$/.exec(s); try { s = m ? decoder(m[1]).decode(Buffer.from(unescape(m[2]), 'latin1')) : decodeURIComponent(s); } catch { /* as it is */ } } out[k] = s; }
  return out;
}
function pieces(body, boundary) {
  const d = Buffer.from(`--${boundary}`), out = [], atLine = (i) => i === 0 || body[i - 1] === 0x0a;
  const find = (from) => { for (let i = body.indexOf(d, from); i >= 0; i = body.indexOf(d, i + 1)) if (atLine(i)) return i; return -1; };
  for (let at = find(0); at >= 0;) {
    const after = at + d.length; if (body[after] === 0x2d && body[after + 1] === 0x2d) break;
    const start = body.indexOf('\n', after) + 1; if (!start) break;
    const next = find(start), end = next < 0 ? body.length : next - (body[next - 2] === 0x0d ? 2 : 1);
    out.push(body.subarray(start, Math.max(start, end))); at = next;
  }
  return out;
}
function walk(buf, out, depth = 0) {
  const { h, body } = cut(buf), ct = params(h.get('content-type') || 'text/plain'), cd = params(h.get('content-disposition') || '');
  if (ct.type.startsWith('multipart/')) { if (ct.boundary && depth < 8) for (const p of pieces(body, ct.boundary)) walk(p, out, depth + 1); return; }
  if (ct.type === 'message/rfc822') return; // a forwarded letter is not what the person wrote
  const coding = (h.get('content-transfer-encoding') || '').trim().toLowerCase();
  const data = coding === 'base64' ? Buffer.from(body.toString('latin1'), 'base64') : coding === 'quoted-printable' ? qp(body.toString('latin1')) : body;
  const name = words(cd.filename || ct.name || '');
  if (cd.type !== 'attachment' && !name && ct.type === 'text/plain') out.plain ??= decoder(ct.charset).decode(data);
  else if (cd.type !== 'attachment' && !name && ct.type === 'text/html') out.html ??= decoder(ct.charset).decode(data);
  else if (!(h.has('content-id') && cd.type !== 'attachment' && data.length < 15_000)) out.files.push({ name: name.replace(/[\\/\r\n]+/g, '_').slice(-150), mime: ct.type, buf: data }); // small pictures inside the text are logos of a signature
}
const fromHtml = (h) => h.replace(/<(style|script|head|title)\b[\s\S]*?<\/\1>/gi, '').replace(/<div[^>]*class="[^"]*gmail_quote[\s\S]*$/i, '').replace(/<blockquote[\s\S]*$/i, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
/** What the person wrote now, without the earlier letters that the mail program copies below it. */
export function ownWords(text, bridge = '') {
  const l = String(text || '').replace(/\r\n?/g, '\n').split('\n'), own = bridge.toLowerCase();
  const starts = (i) => {
    const a = marks(l[i]).trim(), two = `${a} ${marks(l[i + 1] || '').trim()}`;
    if (/^>/.test(a) || /^-- ?$/.test(l[i]) || /^_{10,}$/.test(a)) return true;
    if (/^-{2,}\s*(original message|forwarded message|הודעה מקורית|הודעה שהועברה)/i.test(a)) return true;
    if (/^(from|sent|מאת|נשלח):\s.+/i.test(a) && /^(from|sent|to|date|subject|מאת|נשלח|אל|תאריך|נושא):\s/i.test(marks(l[i + 1] || '').trim())) return true;
    for (const x of [a, two]) if (/[:：]$/.test(x) && (/^on\b.+\bwrote[:：]$/i.test(x) || /^(בתאריך|ב-)\S*.+(כתב|כתבה|מאת).*[:：]$/.test(x) || (own && x.toLowerCase().includes(own)))) return true;
    return false;
  };
  let end = l.length; for (let i = 0; i < l.length; i++) if (starts(i)) { end = i; break; }
  return l.slice(0, end).filter((x) => !/^(sent from my |נשלח מה-?(iphone|ipad|אייפון|טלפון|גלקסי)|get outlook for )/i.test(marks(x).trim())).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
/** A whole letter as it was received -> who wrote it, which letters it answers, the words and the files. */
export function readMail(buf, bridge = '') {
  const { h } = cut(buf), out = { plain: undefined, html: undefined, files: [] }; walk(buf, out);
  const fromLine = words(h.get('from') || ''), from = (/<([^<>\s]+@[^<>\s]+)>/.exec(fromLine)?.[1] || /[^\s<>"]+@[^\s<>"]+/.exec(fromLine)?.[0] || '').toLowerCase();
  const ids = (v) => [...String(v || '').matchAll(/<([^<>\s]+)>/g)].map((m) => m[1]);
  const auto = h.has('x-kcb') || h.has('x-autoreply') || h.has('x-autorespond') || /auto-(replied|generated)/i.test(h.get('auto-submitted') || '') || /bulk|junk|auto_reply/i.test(h.get('precedence') || '') || /^(mailer-daemon|postmaster|no-?reply)@/i.test(from);
  return { from: validAddress(from) ? from : '', fromName: fromLine.replace(/<[^>]*>/, '').replace(/^["\s]+|["\s]+$/g, ''), subject: words(h.get('subject') || ''), id: ids(h.get('message-id'))[0] || '', refs: [...ids(h.get('references')), ...ids(h.get('in-reply-to'))], auto, text: ownWords(out.plain ?? fromHtml(out.html || ''), bridge), files: out.files };
}

/* ---------- the two connections ---------- */
/** Lines and counted blocks out of a connection. Parts are joined only when something is read, so a large letter is not copied again for every piece that arrives. */
function reader(sock) {
  let buf = Buffer.alloc(0), more = [], size = 0, wake = null, err = null;
  sock.on('data', (d) => { more.push(d); size += d.length; wake?.(); });
  sock.on('error', (e) => { err ||= e; wake?.(); }); sock.on('close', () => { err ||= new Error('החיבור לשרת המייל נסגר'); wake?.(); });
  const flat = () => { if (more.length) { buf = Buffer.concat([buf, ...more]); more = []; size = 0; } };
  const wait = () => new Promise((ok, no) => { if (err) return no(err); wake = () => { wake = null; ok(); }; }); // always for the next piece: what already came was counted by the caller
  return {
    async line() { for (;;) { flat(); const i = buf.indexOf(CRLF); if (i >= 0) { const l = buf.toString('latin1', 0, i); buf = buf.subarray(i + 2); return l; } await wait(); } },
    async bytes(n) { while (buf.length + size < n) await wait(); flat(); const b = buf.subarray(0, n); buf = buf.subarray(n); return b; },
  };
}
const dialOut = (host, port, secure) => new Promise((ok, no) => {
  const s = secure ? tlsConnect({ host, port, servername: host }, () => ok(s)) : netConnect({ host, port }, () => ok(s));
  s.once('error', no); s.setTimeout(60_000, () => s.destroy(new Error('שרת המייל לא עונה')));
});
const secureOver = (sock, host) => new Promise((ok, no) => { const s = tlsConnect({ socket: sock, servername: host }, () => ok(s)); s.once('error', no); });
const refused = (l) => /^535|AUTHENTICATIONFAILED|invalid credentials|authentication failed|username and password not accepted/i.test(l);
const WRONG = 'שרת המייל לא קיבל את הכתובת או את הסיסמה. בגוגל צריך "סיסמת אפליקציה", לא את הסיסמה הרגילה';

/**
 * The mailbox of the bridge. `dial(host, port, secure)` opens a connection, so tests can bring their own.
 * Settings (kept in the database, the password never leaves the server): { user, pass, name, smtpHost, smtpPort, imapHost, imapPort }.
 */
export function createMail({ db, dial = dialOut, upgrade = secureOver, pause = [5000, 30_000] }) {
  const cfg = () => db.get('mail', null), domain = () => cfg()?.user.split('@')[1] || 'localhost', full = (id) => (id.includes('@') ? id : `${id}@${domain()}`);
  let problem = '', tail = Promise.resolve(), waiting = 0;
  /** Where the inbox ends now: letters after this are new. */
  const place = (lines) => { const box = lines.map((x) => x.line).join(' '); return { v: Number(/UIDVALIDITY (\d+)/i.exec(box)?.[1] || 0), uid: Number(/UIDNEXT (\d+)/i.exec(box)?.[1] || 1) - 1 }; };

  async function smtp(c, to, raw) {
    const direct = Number(c.smtpPort) === 465 || c.plain; let sock = await dial(c.smtpHost, Number(c.smtpPort), !c.plain && direct), r = reader(sock);
    const reply = async (want) => { let l; do { l = await r.line(); } while (l[3] === '-'); if (!l.startsWith(String(want))) throw Object.assign(new Error(refused(l) ? WRONG : `שרת המייל ענה: ${l.slice(0, 200)}`), { permanent: /^5/.test(l) && !refused(l), refused: refused(l) }); return l; };
    const cmd = (text, want) => { sock.write(text + CRLF); return reply(want); };
    try {
      await reply(220); await cmd('EHLO kutis-chat-bridge', 250);
      if (!direct) { await cmd('STARTTLS', 220); sock = await upgrade(sock, c.smtpHost); r = reader(sock); await cmd('EHLO kutis-chat-bridge', 250); }
      await cmd(`AUTH PLAIN ${Buffer.from(`\0${c.user}\0${c.pass}`).toString('base64')}`, 235);
      if (!to) return; // only checking that the door opens
      await cmd(`MAIL FROM:<${c.user}>`, 250); await cmd(`RCPT TO:<${to}>`, 250); await cmd('DATA', 354);
      sock.write(raw.replace(/\r?\n/g, CRLF).replace(/^\./gm, '..')); await cmd(`${CRLF}.`, 250); sock.write(`QUIT${CRLF}`);
    } finally { sock.destroy(); }
  }
  async function imap(c, fn) {
    const sock = await dial(c.imapHost, Number(c.imapPort), !c.plain), r = reader(sock); let n = 0;
    const cmd = async (text) => {
      const tag = `k${++n}`, out = []; sock.write(`${tag} ${text}${CRLF}`);
      for (;;) {
        const l = await r.line(), lit = /\{(\d+)\}$/.exec(l);
        if (lit) { if (Number(lit[1]) > MAX_MAIL * 2) throw new Error('מכתב גדול מדי'); out.push({ line: l, data: await r.bytes(Number(lit[1])) }); continue; }
        if (l.startsWith(`${tag} `)) { if (!/^\S+ OK/i.test(l)) throw Object.assign(new Error(refused(l) ? WRONG : `שרת המייל ענה: ${l.slice(0, 200)}`), { refused: refused(l) }); return out; }
        out.push({ line: l });
      }
    };
    try {
      if (!/^\* OK/i.test(await r.line())) throw new Error('שרת המייל לא קיבל את החיבור');
      const q = (s) => `"${String(s).replace(/[\\"]/g, '\\$&')}"`; await cmd(`LOGIN ${q(c.user)} ${q(c.pass)}`);
      return await fn(cmd);
    } finally { try { sock.write(`k${++n} LOGOUT${CRLF}`); } catch { /* already closed */ } sock.destroy(); }
  }
  const letter = (m) => { const c = cfg(); return buildMail({ ...m, from: c.user, fromName: m.fromName || c.name || 'גשר', id: full(m.id || `kcb.x${randomBytes(12).toString('hex')}.0`), refs: (m.refs || []).map(full) }); };

  return {
    configured: () => !!cfg(),
    status: () => { const c = cfg(); return c ? { user: c.user, name: c.name || '', smtpHost: c.smtpHost, smtpPort: c.smtpPort, imapHost: c.imapHost, imapPort: c.imapPort, problem, waiting } : null; },
    /** Saves the mailbox only after both doors opened with it. An empty password keeps the one that is saved. */
    async save(b) {
      const old = cfg(), user = String(b.user || '').trim().toLowerCase(), pass = String(b.pass || '').replace(/\s+/g, '') || (old?.user === user ? old.pass : '');
      if (!validAddress(user)) throw new Error('כתובת המייל לא תקינה'); if (!pass) throw new Error('חסרה סיסמה');
      const host = (v, d) => { const h = String(v || d).trim().toLowerCase(); if (!/^[a-z0-9.-]{3,253}$/.test(h)) throw new Error('שם השרת לא תקין'); return h; }, port = (v, d) => { const p = Number(v || d); if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('מספר הפורט לא תקין'); return p; };
      const c = { user, pass, name: String(b.name || '').replace(/[\r\n<>"]+/g, ' ').trim().slice(0, 60), smtpHost: host(b.smtpHost, 'smtp.gmail.com'), smtpPort: port(b.smtpPort, 465), imapHost: host(b.imapHost, 'imap.gmail.com'), imapPort: port(b.imapPort, 993), ...(b.plain ? { plain: true } : {}) };
      await smtp(c, null); const at = place(await imap(c, (cmd) => cmd('SELECT INBOX')));
      if (old?.user !== user || db.get('mail_seen', null)?.v !== at.v) db.set('mail_seen', at); // from here on: an answer that comes a moment after the box was set up is not missed
      db.set('mail', c); problem = ''; return this.status();
    },
    forget() { db.set('mail', null); db.set('mail_seen', null); problem = ''; },
    /** Sends now and waits for the answer of the server. */
    async send(m) { const c = cfg(); if (!c) throw new Error('תיבת המייל של הגשר לא מוגדרת'); await smtp(c, m.to, letter(m)); },
    /** Sends in the background, in the order asked, and tries again when the server is busy. */
    post(m, onError = () => {}) {
      waiting++;
      tail = tail.then(async () => {
        for (let i = 0; ; i++) {
          try { await this.send(m); problem = ''; return; } catch (e) { if (e.refused) problem = e.message; if (e.permanent || e.refused || i >= pause.length) { onError(e); return; } await new Promise((r) => { setTimeout(r, pause[i]); }); }
        }
      }).finally(() => { waiting--; });
      return tail;
    },
    idle: () => tail,
    /** Hands each new letter to `take`. A letter counts as read only after `take` is done with it, so nothing is lost on the way. */
    async poll(take) {
      const c = cfg(); if (!c) return 0;
      try {
        const n = await imap(c, async (cmd) => {
          const at = place(await cmd('SELECT INBOX')), { v } = at, seen = db.get('mail_seen', null);
          if (!seen || seen.v !== v) { db.set('mail_seen', at); return 0; } // what was in the box before the bridge came is not its business
          const list = (await cmd(`UID SEARCH UID ${seen.uid + 1}:*`)).flatMap((x) => /^\* SEARCH(.*)$/i.exec(x.line)?.[1].trim().split(/\s+/).map(Number) || []).filter((u) => u > seen.uid).sort((a, b) => a - b).slice(0, 25);
          let taken = 0;
          for (const uid of list) {
            const size = Number(/RFC822\.SIZE (\d+)/i.exec((await cmd(`UID FETCH ${uid} (RFC822.SIZE)`)).map((x) => x.line).join(' '))?.[1] || 0);
            if (size <= MAX_MAIL) {
              const raw = (await cmd(`UID FETCH ${uid} (BODY.PEEK[])`)).find((x) => x.data)?.data;
              if (raw && await take(readMail(raw, c.user))) { taken++; await cmd(`UID STORE ${uid} +FLAGS (\\Seen)`).catch(() => {}); }
            }
            db.set('mail_seen', { v, uid });
          }
          return taken;
        });
        if (problem.startsWith('קריאת')) problem = ''; return n;
      } catch (e) { problem = e.refused ? e.message : `קריאת מיילים: ${e.message}`; return 0; }
    },
  };
}
