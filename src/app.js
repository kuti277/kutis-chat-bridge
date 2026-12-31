// The bridge's own messages screen: what was said in each chat is kept here for a while, so a phone can read it,
// answer, and be told about a new message, without WhatsApp and without Google Chat on that phone.
import { createCipheriv, createECDH, createHash, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { snippet } from './text.js';

const DAY = 86_400_000, KEEP_DAYS = 90, MAX_FILE = 64 * 1024 * 1024, MAX_ALL = 2 * 1024 * 1024 * 1024;
const b64 = (b) => Buffer.from(b).toString('base64url');
/** Types a browser may show inside the page. Anything else is handed over as a download. */
export const SHOWN = /^(image\/(jpeg|png|gif|webp)|video\/(mp4|webm)|audio\/(mpeg|mp4|ogg|webm|aac|wav|x-m4a))$/;

/**
 * One push message, encrypted for one browser (RFC 8291) and signed as coming from this server (RFC 8292).
 * Returns what to send to the address the browser gave: { headers, body }.
 */
export function sealPush(sub, text, keys, now = Date.now()) {
  const client = Buffer.from(sub.p256dh, 'base64url'), auth = Buffer.from(sub.auth, 'base64url'), ecdh = createECDH('prime256v1'), mine = ecdh.generateKeys(), salt = randomBytes(16);
  const ikm = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(client), auth, Buffer.concat([Buffer.from('WebPush: info\0'), client, mine]), 32));
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)), nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = createCipheriv('aes-128-gcm', key, nonce), sealed = Buffer.concat([c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head); head.writeUInt32BE(4096, 16); head[20] = mine.length;
  const claims = `${b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))}.${b64(JSON.stringify({ aud: new URL(sub.endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'mailto:push@kutis-chat-bridge.invalid' }))}`;
  const jwt = `${claims}.${b64(sign('sha256', Buffer.from(claims), { key: createPrivateKey({ key: keys.private, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }))}`;
  return { headers: { 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'high', authorization: `vapid t=${jwt}, k=${keys.public}` }, body: Buffer.concat([head, mine, sealed]) };
}

export function createApp({ db, dir, send = fetch, now = Date.now }) {
  mkdirSync(dir, { recursive: true });
  const ears = new Set(), tell = (ev) => { for (const fn of ears) try { fn(ev); } catch { /* a closed page */ } };
  const row = (wa, id) => db.one('SELECT * FROM msgs WHERE wa=? AND wa_id=?', wa, id);
  const drop = (name) => { if (name && /^[0-9a-f]{24}$/.test(name)) rmSync(join(dir, name), { force: true }); };
  // a conversation by mail sits beside the WhatsApp chats under the name "mail:" and its address
  const MAIL = 'mail:', topic = (s) => String(s || '').replace(/^((re|fw|fwd|השב|הועבר|תשובה)\s*:\s*)+/i, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const mark = (wa) => (wa.startsWith(MAIL) ? db.run('UPDATE mailbox SET seen=(SELECT COALESCE(MAX(id),0) FROM msgs WHERE wa=?) WHERE addr=?', wa, wa.slice(MAIL.length)) : db.run('UPDATE links SET seen=(SELECT COALESCE(MAX(id),0) FROM msgs WHERE wa=?) WHERE wa=?', wa, wa));
  const keys = () => {
    let k = db.get('push_keys', null);
    if (!k) { const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), j = publicKey.export({ format: 'jwk' }); k = { private: privateKey.export({ format: 'jwk' }), public: b64(Buffer.concat([Buffer.from([4]), Buffer.from(j.x, 'base64url'), Buffer.from(j.y, 'base64url')])) }; db.set('push_keys', k); }
    return k;
  };
  /** Tells every phone that asked for it. A phone that is gone (404, 410) is forgotten. */
  async function notify(l, e) {
    const subs = db.all('SELECT * FROM pushsubs'); if (!subs.length) return;
    const text = JSON.stringify({ title: l.name, body: `${l.is_group && e.author ? `${e.author}: ` : ''}${snippet(e.text, 140) || (e.files?.length ? '📎 קובץ' : '')}`, wa: l.wa });
    await Promise.all(subs.map(async (s) => {
      try { const p = sealPush(s, text, keys(), now()), r = await send(s.endpoint, { method: 'POST', headers: p.headers, body: p.body }); if (r.status === 404 || r.status === 410) db.run('DELETE FROM pushsubs WHERE endpoint=?', s.endpoint); else if (r.status >= 400) db.log('error', 'התראה לטלפון', `שירות ההתראות ענה ${r.status}`); } catch (x) { db.log('error', 'התראה לטלפון', x.message); }
    }));
  }
  let pushing = Promise.resolve();

  return {
    /** Called by the bridge for everything that passes: a message, a correction, a deletion, a reaction. */
    hear(l, e) {
      if (e.changed) { tell({ wa: l.wa }); return; }
      if (e.revoke) { for (const r of db.all('SELECT * FROM msgs WHERE wa=? AND (wa_id=? OR wa_id LIKE ?)', l.wa, e.revoke, `${e.revoke}#%`)) { drop(r.file); db.run('DELETE FROM msgs WHERE id=?', r.id); } tell({ wa: l.wa }); return; }
      if (e.edit) { if (db.run('UPDATE msgs SET text=?, edited=1 WHERE wa=? AND wa_id=?', e.text || '', l.wa, e.edit).changes) tell({ wa: l.wa }); return; }
      if (e.react) {
        const r = row(l.wa, e.react); if (!r) return;
        const list = JSON.parse(r.reacts || '[]').filter((x) => x.name !== e.author); if (e.text) list.push({ text: String(e.text).slice(0, 16), name: e.author || '' });
        db.run('UPDATE msgs SET reacts=? WHERE id=?', JSON.stringify(list.slice(-30)), r.id); tell({ wa: l.wa }); return;
      }
      const files = (e.files || []).filter((f) => f?.buf?.length || f?.gone); if (!e.text && !files.length) return; // gone: a file that is only named, not kept
      const at = e.at || now(), quote = e.quote?.text ? JSON.stringify({ author: e.quote.author || '', text: snippet(e.quote.text, 140) }) : null; let added = 0;
      if (e.fill && db.one('SELECT 1 FROM msgs WHERE wa=? AND at=? AND author=?', l.wa, at, e.author || '')) return; // it passed while the earlier ones were being read
      (files.length ? files : [null]).forEach((f, i) => {
        const id = i ? `${e.waId}#${i}` : e.waId; if (row(l.wa, id)) return;
        let name = null; if (f?.buf && f.buf.length <= MAX_FILE) { name = randomBytes(12).toString('hex'); writeFileSync(join(dir, name), f.buf); }
        db.run('INSERT INTO msgs(wa,wa_id,at,mine,author,text,quote,file,mime,fname,size,old) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', l.wa, id, at, e.mine ? 1 : 0, e.author || '', i ? '' : e.text || '', i ? null : quote, name, f ? String(f.mime || 'application/octet-stream').split(';')[0] : null, f ? String(f.name || 'file').slice(-150) : null, f ? f.buf?.length ?? null : null, e.past ? 1 : 0); added++;
      });
      if (!added) return;
      if (!e.fill) tell({ wa: l.wa }); // a chat that is being filled in tells once, at its end
      if (!e.mine && !e.past) pushing = pushing.then(() => notify(l, e)).catch(() => {});
    },
    /** A message the owner wrote in this screen, shown at once. Its files are already in the folder, under `stored`. */
    wrote(l, id, { author, text, quote, files = [] }) {
      const q = quote ? db.one('SELECT author, text, fname FROM msgs WHERE wa=? AND wa_id=?', l.wa, quote) : null;
      (files.length ? files : [null]).forEach((f, i) => db.run('INSERT OR IGNORE INTO msgs(wa,wa_id,at,mine,author,text,quote,file,mime,fname,size) VALUES(?,?,?,1,?,?,?,?,?,?,?)', l.wa, i ? `${id}#${i}` : id, now(), author, i ? '' : text, !i && q ? JSON.stringify({ author: q.author, text: snippet(q.text || q.fname || 'הודעה', 140) }) : null, f?.stored || null, f?.mime || null, f?.name || null, f?.size ?? null));
      mark(l.wa); tell({ wa: l.wa });
    },
    /** A file that is about to be sent from this screen. */
    keep(buf) { const name = randomBytes(12).toString('hex'); writeFileSync(join(dir, name), buf); return { stored: name, path: join(dir, name) }; },
    chats() {
      const own = db.all(`SELECT l.wa, l.name, l.is_group, l.on_, l.space IS NOT NULL AS open, (SELECT COUNT(*) FROM msgs m WHERE m.wa=l.wa AND m.mine=0 AND m.old=0 AND m.id>COALESCE(l.seen,0)) unread,
        (SELECT id FROM msgs m WHERE m.wa=l.wa ORDER BY at DESC, id DESC LIMIT 1) last FROM links l WHERE l.space IS NOT NULL ORDER BY (SELECT MAX(at) FROM msgs m WHERE m.wa=l.wa) DESC, l.last_at DESC LIMIT 500`)
        .map((c) => { const m = c.last && db.one('SELECT at, mine, author, text, fname FROM msgs WHERE id=?', c.last); return { wa: c.wa, name: c.name, group: !!c.is_group, on: !!c.on_, unread: c.unread, at: m?.at || 0, last: m ? `${c.is_group && !m.mine && m.author ? `${m.author}: ` : ''}${snippet(m.text, 80) || (m.fname ? '📎 קובץ' : '')}` : '' }; });
      const mails = db.all(`SELECT b.addr, b.name, b.at made, (SELECT COUNT(*) FROM msgs m WHERE m.wa='mail:'||b.addr AND m.mine=0 AND m.id>COALESCE(b.seen,0)) unread,
        (SELECT id FROM msgs m WHERE m.wa='mail:'||b.addr ORDER BY at DESC, id DESC LIMIT 1) last FROM mailbox b ORDER BY b.at DESC LIMIT 500`)
        .map((c) => { const m = c.last && db.one('SELECT at, text, fname FROM msgs WHERE id=?', c.last); return { wa: MAIL + c.addr, name: c.name || c.addr, mail: c.addr, group: false, on: true, unread: c.unread, at: m?.at || c.made || 0, last: m ? snippet(m.text.replace(/\*/g, ''), 80) || (m.fname ? '📎 קובץ' : '') : '' }; });
      return mails.length ? [...own, ...mails].sort((a, b) => b.at - a.at) : own;
    },
    /** A letter that came to the bridge's mailbox and belongs to no WhatsApp chat: it is one more message in the conversation with its sender. */
    mailIn(m) {
      const addr = String(m.from || '').toLowerCase(); if (!addr) return false;
      const wa = MAIL + addr, id = `in-${createHash('sha256').update(m.id || `${addr}|${m.subject}|${m.text}`).digest('hex').slice(0, 24)}`; if (row(wa, id)) return true;
      const old = db.one('SELECT * FROM mailbox WHERE addr=?', addr), name = String(m.fromName || '').replace(/\s+/g, ' ').trim().slice(0, 80) || old?.name || '', subject = String(m.subject || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      const head = subject && topic(subject) !== topic(old?.subject) ? `*${subject.replace(/\*/g, '')}*` : '', refs = [...new Set([...(m.refs || []), m.id].filter(Boolean))].slice(-12); // the subject is written once, when it changes
      db.run('INSERT INTO mailbox(addr,name,subject,refs,seen,at) VALUES(?,?,?,?,0,?) ON CONFLICT(addr) DO UPDATE SET name=excluded.name, subject=excluded.subject, refs=excluded.refs, at=excluded.at', addr, name, subject || old?.subject || '', JSON.stringify(refs), now());
      const files = (m.files || []).filter((f) => f?.buf?.length).slice(0, 10).map((f) => (f.buf.length <= MAX_FILE ? f : { gone: true, mime: f.mime, name: f.name }));
      this.hear({ wa, name: name || addr, is_group: 0 }, { waId: id, author: name || addr, text: [head, String(m.text || '').slice(0, 20_000)].filter(Boolean).join('\n') || (files.length ? '' : '(מייל בלי תוכן)'), files });
      return true;
    },
    /** The conversation by mail behind a chat name, or nothing. */
    mailChat(wa) { const b = String(wa).startsWith(MAIL) && db.one('SELECT * FROM mailbox WHERE addr=?', String(wa).slice(MAIL.length)); return b ? { ...b, wa: MAIL + b.addr, refs: JSON.parse(b.refs || '[]') } : null; },
    /** A conversation the owner starts. A new subject starts a new thread with that address. */
    mailStart(addr, name, subject) {
      db.run("INSERT INTO mailbox(addr,name,subject,refs,seen,at) VALUES(?,?,?,'[]',0,?) ON CONFLICT(addr) DO UPDATE SET name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE name END, refs=CASE WHEN excluded.subject<>'' THEN '[]' ELSE refs END, subject=CASE WHEN excluded.subject<>'' THEN excluded.subject ELSE subject END, at=excluded.at", addr, name || '', subject || '', now());
      tell({ wa: MAIL + addr }); return MAIL + addr;
    },
    /** A letter left for this address: the next one answers it. */
    mailSent(addr, id) { const b = db.one('SELECT refs FROM mailbox WHERE addr=?', addr); if (b) db.run('UPDATE mailbox SET refs=?, at=? WHERE addr=?', JSON.stringify([...JSON.parse(b.refs || '[]'), id].slice(-12)), now(), addr); },
    /** The newest messages of a chat, oldest first; `before` (a time and an id) pages back. */
    messages(wa, before = null, limit = 60) {
      const n = Math.min(200, Math.max(1, Number(limit) || 60)), rows = before ? db.all('SELECT * FROM msgs WHERE wa=? AND (at<? OR (at=? AND id<?)) ORDER BY at DESC, id DESC LIMIT ?', wa, before.at, before.at, before.id, n) : db.all('SELECT * FROM msgs WHERE wa=? ORDER BY at DESC, id DESC LIMIT ?', wa, n);
      return rows.reverse().map((m) => ({ id: m.id, key: m.wa_id, at: m.at, mine: !!m.mine, author: m.author, text: m.text, edited: !!m.edited, quote: m.quote ? JSON.parse(m.quote) : null, reacts: m.reacts ? JSON.parse(m.reacts) : [], file: m.mime ? { name: m.fname, mime: m.mime, size: m.size, here: !!m.file && existsSync(join(dir, m.file)), shown: SHOWN.test(m.mime) } : null }));
    },
    seen(wa) { mark(String(wa)); tell({ wa }); },
    /** Where a message's file is, for sending it to the page. */
    file(id) { const m = db.one('SELECT file, mime, fname FROM msgs WHERE id=?', Number(id)); if (!m?.file || !/^[0-9a-f]{24}$/.test(m.file) || !existsSync(join(dir, m.file))) return null; return { path: join(dir, m.file), mime: m.mime, name: m.fname, size: statSync(join(dir, m.file)).size }; },
    pushKey: () => keys().public,
    subscribe(s) {
      let u; try { u = new URL(String(s?.endpoint)); } catch { throw new Error('כתובת ההתראות לא תקינה'); }
      // only the push services of the browsers: the server sends a request to this address, so it must not be one inside the network
      if (u.protocol !== 'https:' || !/(^|\.)(googleapis\.com|push\.apple\.com|mozilla\.com|notify\.windows\.com)$/.test(u.hostname)) throw new Error('כתובת ההתראות לא מוכרת');
      const p = String(s.keys?.p256dh || ''), a = String(s.keys?.auth || ''); if (Buffer.from(p, 'base64url').length !== 65 || Buffer.from(a, 'base64url').length !== 16) throw new Error('מפתחות ההתראות לא תקינים');
      db.run('INSERT OR REPLACE INTO pushsubs VALUES(?,?,?,?)', u.href, p, a, now()); if (db.one('SELECT COUNT(*) n FROM pushsubs').n > 20) db.run('DELETE FROM pushsubs WHERE endpoint=(SELECT endpoint FROM pushsubs ORDER BY at LIMIT 1)');
    },
    unsubscribe(endpoint) { db.run('DELETE FROM pushsubs WHERE endpoint=?', String(endpoint)); },
    phones: () => db.one('SELECT COUNT(*) n FROM pushsubs').n,
    /** For the phone app, which shows its notifications itself: the messages that came after the one it knows, without what the owner wrote and what was read meanwhile. */
    alerts(after) {
      const top = db.one('SELECT MAX(id) n FROM msgs').n || 0, from = Number(after);
      if (after === undefined || after === '' || !Number.isInteger(from) || from < 0 || from > top) return { last: top, alerts: [] }; // a phone that starts now, or a bridge that began anew
      const out = [];
      for (const m of db.all('SELECT id, wa, author, text, fname FROM msgs WHERE id>? AND mine=0 AND old=0 ORDER BY id DESC LIMIT 40', from).reverse()) {
        const letter = m.wa.startsWith(MAIL), c = letter ? db.one('SELECT name, addr, seen FROM mailbox WHERE addr=?', m.wa.slice(MAIL.length)) : db.one('SELECT name, is_group, seen FROM links WHERE wa=?', m.wa);
        if (!c || m.id <= (c.seen || 0)) continue;
        out.push({ id: m.id, wa: m.wa, title: c.name || c.addr || 'הודעה חדשה', body: `${c.is_group && m.author ? `${m.author}: ` : ''}${snippet(letter ? m.text.replace(/\*/g, '') : m.text, 140) || (m.fname ? '📎 קובץ' : '')}` });
      }
      return { last: top, alerts: out };
    },
    listen(fn) { ears.add(fn); return () => ears.delete(fn); },
    idle: () => pushing,
    /** Old messages go, and so do files that no message points at; when the folder is too full, the oldest files go first. */
    tidy() {
      for (const m of db.all('SELECT id, file FROM msgs WHERE at<?', now() - KEEP_DAYS * DAY)) { drop(m.file); db.run('DELETE FROM msgs WHERE id=?', m.id); }
      const used = new Set(db.all('SELECT file FROM msgs WHERE file IS NOT NULL').map((r) => r.file)); let total = 0; const list = [];
      for (const f of readdirSync(dir)) { const st = statSync(join(dir, f)); if (!used.has(f) && now() - st.mtimeMs > DAY) rmSync(join(dir, f), { force: true }); else { total += st.size; list.push({ f, at: st.mtimeMs, size: st.size }); } }
      for (const x of list.sort((a, b) => a.at - b.at)) { if (total <= MAX_ALL) break; rmSync(join(dir, x.f), { force: true }); total -= x.size; }
    },
  };
}
