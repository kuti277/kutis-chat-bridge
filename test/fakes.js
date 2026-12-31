import { EventEmitter } from 'node:events';
import { deflateRawSync } from 'node:zlib';

/** A stand-in for Google's token and Chat endpoints that enforces the documented rules the bridge depends on. */
export function fakeGoogle() {
  const g = { spaces: [], messages: [], media: new Map(), calls: [], fail: null, noExternal: false, clock: Date.parse('2030-01-01T00:00:00Z'), n: 0 };
  const time = () => new Date((g.clock += 1000)).toISOString();
  const reply = (status, body, headers = {}) => new Response(Buffer.isBuffer(body) ? body : JSON.stringify(body), { status, headers });
  const error = (status, code, message) => reply(status, { error: { code: status, status: code, message } });
  g.say = (space, m) => { const at = time(), id = `m${++g.n}`; const msg = { name: `${space}/messages/${id}`, createTime: at, thread: { name: `${space}/threads/${id}` }, sender: { name: 'users/77', displayName: 'דנה כהן', type: 'HUMAN' }, ...m }; if (msg.text && !msg.formattedText) msg.formattedText = msg.text; g.messages.push(msg); g.spaces.find((s) => s.name === space).lastActiveTime = at; return msg; };
  g.fetch = async (input, init = {}) => {
    const u = new URL(input), method = init.method || 'GET';
    if (u.host === 'oauth2.googleapis.com') {
      const p = new URLSearchParams(init.body);
      if (p.get('grant_type') === 'refresh_token') return g.revoked ? reply(400, { error: 'invalid_grant' }) : reply(200, { access_token: 'user', expires_in: 3600 });
      if (p.get('grant_type') === 'authorization_code') return reply(200, { access_token: 'user', expires_in: 3600, refresh_token: 'r1', scope: g.scope, id_token: `x.${Buffer.from(JSON.stringify(g.identity)).toString('base64url')}.x` });
      return reply(200, { access_token: 'bot', expires_in: 3600 });
    }
    const bot = init.headers.authorization === 'Bearer bot';
    if (!bot && init.headers.authorization !== 'Bearer user') return error(401, 'UNAUTHENTICATED', 'no');
    g.calls.push(`${method} ${u.pathname}`);
    if (g.fail) { const f = g.fail(method, u.pathname); if (f) { if (f === 'net') throw new TypeError('fetch failed'); return error(f, 'X', 'forced'); } }
    let m;
    if (u.pathname === '/v1/spaces:setup') {
      const b = JSON.parse(init.body);
      if (b.space.externalUserAllowed && g.noExternal) return error(403, 'PERMISSION_DENIED', 'external not allowed');
      if (g.spaces.some((s) => s.displayName === b.space.displayName)) return error(409, 'ALREADY_EXISTS', 'dup');
      const s = { name: `spaces/S${g.spaces.length + 1}`, members: [], createTime: time(), spaceUri: 'https://chat.google.com/room/x', ...b.space }; g.spaces.push(s); return reply(200, s);
    }
    if (u.pathname === '/v1/spaces') return reply(200, { spaces: g.spaces });
    if ((m = /^\/v1\/(spaces\/\w+)\/members$/.exec(u.pathname))) { g.spaces.find((s) => s.name === m[1]).members.push(JSON.parse(init.body).member.name); return reply(200, {}); }
    if ((m = /^\/upload\/v1\/(spaces\/\w+)\/attachments:upload$/.exec(u.pathname))) {
      const cut = /boundary=(.+)$/.exec(init.headers['content-type'])[1], parts = init.body.toString('latin1').split(`--${cut}`);
      const [, meta] = parts[1].split('\r\n\r\n'), [head, ...data] = parts[2].split('\r\n\r\n'), token = `t${++g.n}`;
      g.media.set(token, { space: m[1], filename: JSON.parse(Buffer.from(meta, 'latin1').toString()).filename, mime: /content-type: (.+)/i.exec(head)[1].trim(), buf: Buffer.from(data.join('\r\n\r\n').slice(0, -2), 'latin1') });
      return reply(200, { attachmentDataRef: { attachmentUploadToken: token } });
    }
    if ((m = /^\/v1\/(spaces\/\w+)\/messages$/.exec(u.pathname))) {
      if (!g.spaces.some((s) => s.name === m[1])) return error(404, 'NOT_FOUND', 'no space');
      if (method === 'POST') {
        const b = JSON.parse(init.body), id = u.searchParams.get('messageId');
        if (!/^client-[a-z0-9-]{1,56}$/.test(id)) return error(400, 'INVALID_ARGUMENT', 'bad id');
        if (Buffer.byteLength(b.text) > 4096) return error(400, 'INVALID_ARGUMENT', 'too long');
        if (g.messages.some((x) => x.clientAssignedMessageId === id)) return error(409, 'ALREADY_EXISTS', 'dup');
        for (const a of b.attachment || []) if (g.media.get(a.attachmentDataRef.attachmentUploadToken)?.space !== m[1]) return error(400, 'INVALID_ARGUMENT', 'bad attachment');
        for (const a of b.attachment || []) { const t = a.attachmentDataRef.attachmentUploadToken, f = g.media.get(t); Object.assign(a, { contentName: f.filename, contentType: f.mime }); a.attachmentDataRef.resourceName = t; }
        const r = g.say(m[1], { ...b, sender: { name: bot ? 'users/app' : 'users/1', type: bot ? 'BOT' : 'HUMAN' }, clientAssignedMessageId: id });
        if (g.dropReply) { g.dropReply = false; throw new TypeError('fetch failed'); }
        return reply(200, r);
      }
      const after = /^createTime > "(.+)"$/.exec(u.searchParams.get('filter'))[1];
      // like the real service might, the custom id is not echoed back
      return reply(200, { messages: g.messages.filter((x) => x.name.startsWith(`${m[1]}/`) && x.createTime > after).map(({ clientAssignedMessageId, ...x }) => x) });
    }
    if ((m = /^\/v1\/(spaces\/\w+\/messages\/[\w-]+)$/.exec(u.pathname))) {
      const i = g.messages.findIndex((x) => x.name === m[1] || x.clientAssignedMessageId === m[1].split('/').at(-1)); if (i < 0) return error(404, 'NOT_FOUND', 'x');
      if (method === 'DELETE') { g.messages.splice(i, 1); return reply(200, {}); }
      if (method === 'PATCH') g.messages[i].text = JSON.parse(init.body).text;
      return reply(200, g.messages[i]);
    }
    if ((m = /^\/v1\/media\/(.+)$/.exec(u.pathname))) { const f = g.media.get(m[1]); return f ? reply(200, f.buf) : error(404, 'NOT_FOUND', 'x'); }
    if (method === 'PATCH' && (m = /^\/v1\/(spaces\/\w+)$/.exec(u.pathname))) { if (u.searchParams.get('updateMask') !== 'displayName') return error(400, 'INVALID_ARGUMENT', 'mask'); const s = g.spaces.find((x) => x.name === m[1]); s.displayName = JSON.parse(init.body).displayName; return reply(200, s); }
    if ((m = /^\/v1\/(spaces\/\w+)$/.exec(u.pathname))) return g.spaces.some((s) => s.name === m[1]) ? reply(200, {}) : error(404, 'NOT_FOUND', 'x');
    return error(404, 'NOT_FOUND', u.pathname);
  };
  return g;
}

export function fakeWa() {
  const w = Object.assign(new EventEmitter(), { online: true, sent: [], files: new Map(), names: {} });
  return Object.assign(w, {
    ready: () => w.online, myName: () => 'קותיס', nameOf: (ids) => ids.map((i) => w.names[i]).find(Boolean) || '', isMe: (id) => id === '972500000000@s.whatsapp.net', members: async () => w.people || [],
    async send(jid, content, opt) { if (w.sendFail) { const e = w.sendFail; w.sendFail = null; throw e; } w.sent.push({ jid, content, ...opt }); },
    async download(raw) { const f = w.files.get(raw.key.id); if (!f) throw Object.assign(new Error('gone'), { statusCode: 410 }); return f; },
    status: () => ({ state: 'open', qr: '', me: '972500000000', detail: '' }), connect() {}, async stop() {}, async logout() {}, async groups() { return []; }, async rename(jid, name) { if (w.nameFail) throw new Error('not-authorized'); w.named = [...w.named || [], { jid, name }]; }, async lookup(p) { if (w.lookFail) throw new Error('offline'); return w.numbers?.includes(p) ? `${p}@s.whatsapp.net` : null; }, async inGroup() { return !!w.inside; }, async openGroup(name, phone) { w.opened = [...w.opened || [], { name, phone }]; if (w.groupFail) throw new Error('no'); const id = `90${w.opened.length}@g.us`; return { id, inside: !w.shy, invite: w.shy ? 'https://chat.whatsapp.com/ABC' : '' }; }, async history(jids, anchor, count) { w.asked = [...w.asked || [], { jids, anchor, count }]; if (!w.past) throw new Error('phone is off'); return w.past; },
  });
}

/** A small zip, the way a phone writes an export. */
export function zip(files) {
  const parts = [], table = []; let at = 0;
  for (const [name, data, method = 8] of files) {
    const n = Buffer.from(name), raw = Buffer.from(data), d = method ? deflateRawSync(raw) : raw, h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(method, 8); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(method, 10); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, d); table.push(c, n); at += 30 + n.length + d.length;
  }
  const t = Buffer.concat(table), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(t.length, 12); e.writeUInt32LE(at, 16); return Buffer.concat([...parts, t, e]);
}

/** A mail server in one process: letters that are sent land in `sent`, and `arrive(raw)` puts one in the inbox. Plain connections, so no certificate is needed. */
export async function fakeMail({ user = 'bridge@example.test', pass = 'app-pass-1' } = {}) {
  const { createServer } = await import('node:net');
  const m = { user, pass, sent: [], inbox: [], seen: new Set(), logins: 0, uid: 0, busy: 0 };
  m.arrive = (raw) => { m.inbox.push({ uid: ++m.uid, raw: Buffer.isBuffer(raw) ? raw : Buffer.from(raw.replace(/\r?\n/g, '\r\n')) }); return m.uid; };
  const lines = (sock, on) => { let buf = Buffer.alloc(0), raw = null; sock.on('data', (d) => { buf = Buffer.concat([buf, d]); for (;;) { if (raw) { const end = buf.indexOf('\r\n.\r\n'); if (end < 0) return; const data = buf.toString('latin1', 0, end).replace(/^\.\./gm, '.'); buf = buf.subarray(end + 5); const done = raw; raw = null; done(data); continue; } const i = buf.indexOf('\r\n'); if (i < 0) return; const l = buf.toString('utf8', 0, i); buf = buf.subarray(i + 2); on(l, (cb) => { raw = cb; }); } }); sock.on('error', () => {}); };
  const smtp = createServer((sock) => {
    let ok = false, to = ''; sock.write('220 hello\r\n');
    lines(sock, (l, body) => {
      if (/^EHLO/i.test(l)) sock.write('250-fake\r\n250 AUTH PLAIN\r\n');
      else if (/^AUTH PLAIN /i.test(l)) { const [, u, p] = Buffer.from(l.slice(11), 'base64').toString().split('\0'); ok = u === m.user && p === m.pass; sock.write(ok ? '235 ok\r\n' : '535 5.7.8 Username and Password not accepted\r\n'); }
      else if (!ok) sock.write('530 login first\r\n');
      else if (/^MAIL FROM:/i.test(l)) sock.write(m.busy-- > 0 ? '451 try later\r\n' : '250 ok\r\n');
      else if (/^RCPT TO:<(.+)>$/i.test(l)) { to = /<(.+)>/.exec(l)[1]; sock.write(/@nobody\./.test(to) ? '550 no such user\r\n' : '250 ok\r\n'); }
      else if (/^DATA$/i.test(l)) { sock.write('354 go\r\n'); body((data) => { m.sent.push({ to, raw: Buffer.from(data, 'latin1') }); sock.write('250 queued\r\n'); }); }
      else if (/^QUIT$/i.test(l)) sock.end('221 bye\r\n');
      else sock.write('500 what\r\n');
    });
  });
  const imap = createServer((sock) => {
    let ok = false; sock.write('* OK ready\r\n');
    lines(sock, (l) => {
      const [tag, ...rest] = l.split(' '), c = rest.join(' '); let x;
      if ((x = /^LOGIN "(.*)" "(.*)"$/i.exec(c))) { ok = x[1] === m.user && x[2] === m.pass; m.logins++; sock.write(ok ? `${tag} OK in\r\n` : `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`); }
      else if (/^LOGOUT$/i.test(c)) sock.end(`* BYE\r\n${tag} OK\r\n`);
      else if (!ok) sock.write(`${tag} NO login first\r\n`);
      else if (/^SELECT INBOX$/i.test(c)) sock.write(`* ${m.inbox.length} EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT ${m.uid + 1}] next\r\n${tag} OK [READ-WRITE] done\r\n`);
      else if ((x = /^UID SEARCH UID (\d+):\*$/i.exec(c))) { const from = Number(x[1]), hit = m.inbox.filter((i) => i.uid >= from).map((i) => i.uid), last = m.inbox.at(-1)?.uid; sock.write(`* SEARCH${[...(hit.length || !last ? hit : [last])].map((u) => ` ${u}`).join('')}\r\n${tag} OK\r\n`); } // like a real server, the last letter always matches n:*
      else if ((x = /^UID FETCH (\d+) \(RFC822\.SIZE\)$/i.exec(c))) { const i = m.inbox.find((y) => y.uid === Number(x[1])); sock.write(`${i ? `* 1 FETCH (UID ${i.uid} RFC822.SIZE ${i.raw.length})\r\n` : ''}${tag} OK\r\n`); }
      else if ((x = /^UID FETCH (\d+) \(BODY\.PEEK\[\]\)$/i.exec(c))) { const i = m.inbox.find((y) => y.uid === Number(x[1])); if (i) { sock.write(`* 1 FETCH (UID ${i.uid} BODY[] {${i.raw.length}}\r\n`); for (let o = 0; o < i.raw.length; o += 7000) sock.write(i.raw.subarray(o, o + 7000)); sock.write(')\r\n'); } sock.write(`${tag} OK\r\n`); }
      else if ((x = /^UID STORE (\d+) \+FLAGS \(\\Seen\)$/i.exec(c))) { m.seen.add(Number(x[1])); sock.write(`${tag} OK\r\n`); }
      else sock.write(`${tag} BAD what\r\n`);
    });
  });
  await Promise.all([smtp, imap].map((s) => new Promise((ok) => { s.listen(0, '127.0.0.1', ok); })));
  m.settings = { user, pass, name: 'הגשר', smtpHost: '127.0.0.1', smtpPort: smtp.address().port, imapHost: '127.0.0.1', imapPort: imap.address().port, plain: true };
  m.close = () => Promise.all([smtp, imap].map((s) => new Promise((ok) => { s.close(ok); })));
  return m;
}
