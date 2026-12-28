import { createHash, createSign, randomBytes, randomUUID } from 'node:crypto';
import { splitBody, splitTags } from './text.js';

const API = 'https://chat.googleapis.com';
const TOKEN = 'https://oauth2.googleapis.com/token';
const SCOPES = ['openid', 'email', 'profile', ...['chat.spaces', 'chat.messages', 'chat.memberships', 'chat.memberships.app'].map((s) => `https://www.googleapis.com/auth/${s}`)];
export const OWN_ID = 'client-kutis-';
const b64 = (b) => Buffer.from(b).toString('base64url');
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

export class ChatError extends Error {
  constructor(message, { status = 0, code = '', permanent = false } = {}) { super(message); this.status = status; this.code = code; this.permanent = permanent; }
}

/** The official Google Chat API, signed in as a Workspace user; an optional service account posts as the Chat app. */
export function createGoogle({ db, fetch: http = fetch, gap = 1100 }) {
  const pending = new Map(), slots = new Map();
  let access = null, botAccess = null, detail = '';
  const client = () => db.get('g_client'), token = () => db.get('g_token'), robot = () => db.get('g_robot');

  async function call(url, init, what) {
    let r; try { r = await http(url, { signal: AbortSignal.timeout(300_000), ...init }); } catch (e) { throw new ChatError(`${what}: אין תקשורת עם גוגל (${e.cause?.code || e.message})`); }
    if (r.ok) return r;
    const j = await r.json().catch(() => ({})), msg = j.error?.message || j.error_description || j.error || r.statusText;
    const temporary = r.status === 401 || r.status === 408 || r.status === 429 || r.status >= 500;
    const err = new ChatError(`${what}: ${msg}`, { status: r.status, code: j.error?.status || (typeof j.error === 'string' ? j.error : ''), permanent: !temporary });
    throw err;
  }
  const form = (o) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o) });

  async function userToken() {
    if (access && access.until > Date.now()) return access.value;
    const c = client(), t = token(); if (!c || !t) throw new ChatError('חשבון גוגל לא מחובר');
    try {
      const j = await (await call(TOKEN, form({ client_id: c.id, client_secret: c.secret, grant_type: 'refresh_token', refresh_token: t }), 'חידוש החיבור')).json();
      access = { value: j.access_token, until: Date.now() + (j.expires_in - 120) * 1000 }; detail = '';
      return access.value;
    } catch (e) {
      if (['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(e.code)) { detail = 'גוגל ביטל את החיבור. צריך להתחבר שוב.'; db.set('g_expired', true); e.permanent = false; }
      throw e;
    }
  }
  async function botToken() {
    if (botAccess && botAccess.until > Date.now()) return botAccess.value;
    const k = robot(); if (!k) throw new ChatError('אין מפתח של אפליקציה');
    const iat = Math.floor(Date.now() / 1000);
    const head = `${b64('{"alg":"RS256","typ":"JWT"}')}.${b64(JSON.stringify({ iss: k.email, scope: 'https://www.googleapis.com/auth/chat.bot', aud: TOKEN, iat, exp: iat + 3600 }))}`;
    const jwt = `${head}.${createSign('RSA-SHA256').update(head).sign(k.key).toString('base64url')}`;
    const j = await (await call(TOKEN, form({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }), 'כניסת האפליקציה')).json();
    botAccess = { value: j.access_token, until: Date.now() + (j.expires_in - 120) * 1000 };
    return botAccess.value;
  }
  async function request(method, path, { query, body, headers, raw, what = 'גוגל צ\'אט', asBot = false } = {}) {
    const url = new URL(path, API); for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== '') url.searchParams.set(k, v);
    for (let again = 0; ; again++) {
      const t = await (asBot ? botToken() : userToken());
      try {
        const r = await call(url, { method, headers: { authorization: `Bearer ${t}`, ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw ? body : body && JSON.stringify(body), ...(raw ? { duplex: 'half' } : {}) }, what);
        return r;
      } catch (e) { if (e.status === 401 && !again) { if (asBot) botAccess = null; else access = null; continue; } throw e; }
    }
  }
  const json = async (...a) => (await request(...a)).json();
  /** Chat allows one write per second in each space. */
  async function slot(space) {
    const at = Math.max(Date.now(), (slots.get(space) || 0) + gap); slots.set(space, at);
    if (slots.size > 500) for (const [k, v] of slots) if (v < Date.now() - 60_000) slots.delete(k);
    await sleep(at - Date.now());
  }

  /** "@name" of someone known from Chat becomes a real mention. */
  function tag(text) {
    if (!text?.includes('@')) return text;
    const [head, body] = splitBody(text), acc = db.get('g_account', null);
    const people = db.all("SELECT id,name FROM people WHERE id LIKE 'users/%'").map((p) => ({ id: p.id, names: [p.name] })); if (acc?.name) people.push({ id: `users/${acc.id}`, names: [acc.name] });
    let n = 0; return head + splitTags(body, people).map((t) => (t.id && n++ < 5 ? `<${t.id}>` : t.text)).join('');
  }

  return {
    configured: () => !!(client() && token()),
    ready: () => !!(client() && token()) && !db.get('g_expired'),
    canPostAsBot: () => !!robot(),
    status: () => ({ client: !!client(), connected: !!token(), expired: !!db.get('g_expired'), account: db.get('g_account', null), robot: robot()?.email || '', detail }),

    saveClient(text) {
      let j; try { j = JSON.parse(text); } catch { throw new Error('הקובץ הוא לא JSON תקין'); }
      const c = j.installed || j.web;
      if (!c?.client_id || !c.client_secret) throw new Error('זה לא קובץ של OAuth Client. בגוגל בוחרים Create OAuth client, סוג Desktop app, ואז Download JSON.');
      if (!j.installed) throw new Error('הלקוח נוצר בסוג Web application. צריך ליצור לקוח חדש בסוג Desktop app.');
      db.set('g_client', { id: c.client_id, secret: c.client_secret }); access = null;
    },
    saveRobot(text) {
      if (!text) { db.del('g_robot'); botAccess = null; return; }
      let j; try { j = JSON.parse(text); } catch { throw new Error('הקובץ הוא לא JSON תקין'); }
      if (j.type !== 'service_account' || !j.private_key || !j.client_email) throw new Error('זה לא קובץ מפתח של Service account');
      db.set('g_robot', { email: j.client_email, key: j.private_key }); botAccess = null;
    },
    authUrl(redirect) {
      const c = client(); if (!c) throw new Error('קודם מעלים את קובץ החיבור מגוגל');
      const state = randomBytes(18).toString('base64url'), verifier = randomBytes(48).toString('base64url');
      for (const [k, v] of pending) if (v.at < Date.now() - 900_000) pending.delete(k);
      pending.set(state, { verifier, redirect, at: Date.now() });
      return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: c.id, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })}`;
    },
    async finish(params) {
      const p = pending.get(params.get('state')); pending.delete(params.get('state'));
      if (!p || p.at < Date.now() - 900_000) throw new Error('בקשת ההתחברות פגה. צריך ללחוץ שוב על התחברות.');
      if (params.get('error')) throw new Error(params.get('error') === 'access_denied' ? 'ההרשאה לא אושרה בגוגל' : `גוגל החזיר: ${params.get('error')}`);
      const c = client();
      const j = await (await call(TOKEN, form({ client_id: c.id, client_secret: c.secret, code: params.get('code') || '', code_verifier: p.verifier, grant_type: 'authorization_code', redirect_uri: p.redirect }), 'התחברות לגוגל')).json();
      const missing = SCOPES.filter((s) => s.includes('chat.') && !String(j.scope).split(' ').includes(s));
      if (missing.length) throw new Error('חלק מההרשאות לא סומנו במסך של גוגל. צריך להתחבר שוב ולסמן את כולן.');
      const me = JSON.parse(Buffer.from(j.id_token.split('.')[1], 'base64url').toString());
      if (!me.hd) throw new Error(`‎${me.email} הוא חשבון רגיל. גוגל פותחת את החיבור הרשמי רק לחשבון Workspace.`);
      db.set('g_token', j.refresh_token); db.set('g_account', { id: me.sub, email: me.email, name: me.name || '', domain: me.hd }); db.del('g_expired');
      access = { value: j.access_token, until: Date.now() + (j.expires_in - 120) * 1000 }; detail = '';
      return me.email;
    },
    async disconnect() {
      const t = token(); if (t) await http(`https://oauth2.googleapis.com/revoke`, form({ token: t })).catch(() => {});
      for (const k of ['g_token', 'g_account', 'g_expired']) db.del(k); access = null;
    },

    async createSpace({ name, requestId, external }) {
      return json('POST', '/v1/spaces:setup', { what: 'יצירת מרחב', body: { requestId, space: { spaceType: 'SPACE', displayName: name, ...(external ? { externalUserAllowed: true } : {}) } } });
    },
    rename: (space, name) => json('PATCH', `/v1/${space}`, { what: 'שינוי שם המרחב', query: { updateMask: 'displayName' }, body: { displayName: name } }),
    addMember: (space, email) => json('POST', `/v1/${space}/members`, { what: `הוספת ${email}`, body: { member: { name: `users/${email}`, type: 'HUMAN' } } }),
    addApp: (space) => json('POST', `/v1/${space}/members`, { what: 'הוספת האפליקציה למרחב', body: { member: { name: 'users/app', type: 'BOT' } } }),
    exists: (space) => request('GET', `/v1/${space}`).then(() => true, (e) => { if (e.status === 404 || e.status === 403) return false; throw e; }),
    async spaces() {
      const out = []; let pageToken;
      do { const j = await json('GET', '/v1/spaces', { query: { pageSize: 1000, pageToken, filter: 'spaceType = "SPACE"' } }); out.push(...(j.spaces || [])); pageToken = j.nextPageToken; } while (pageToken);
      return out;
    },
    async upload(space, file, asBot) {
      const cut = `kcb${randomUUID()}`;
      const body = Buffer.concat([
        Buffer.from(`--${cut}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ filename: file.name })}\r\n--${cut}\r\ncontent-type: ${file.mime}\r\n\r\n`), file.buf, Buffer.from(`\r\n--${cut}--`),
      ]);
      await slot(space);
      return json('POST', `/upload/v1/${space}/attachments:upload`, { query: { uploadType: 'multipart' }, body, raw: true, headers: { 'content-type': `multipart/related; boundary=${cut}` }, what: 'העלאת קובץ', asBot });
    },
    async post(space, { id, text, attachment, asBot }) {
      await slot(space);
      try {
        return await json('POST', `/v1/${space}/messages`, { query: { messageId: id }, body: { text: tag(text), markupSyntax: 'MARKUP_SYNTAX_CHAT', ...(attachment ? { attachment: [attachment] } : {}) }, what: 'שליחה לצ\'אט', asBot });
      } catch (e) {
        if (e.status !== 409) throw e; // an earlier try did get through
        return json('GET', `/v1/${space}/messages/${id}`, { asBot });
      }
    },
    async patch(name, text, asBot) { await slot(name.split('/messages')[0]); return json('PATCH', `/v1/${name}`, { query: { updateMask: 'text' }, body: { text, markupSyntax: 'MARKUP_SYNTAX_CHAT' }, what: 'עדכון הודעה', asBot }); },
    async remove(name, asBot) { await slot(name.split('/messages')[0]); await request('DELETE', `/v1/${name}`, { what: 'מחיקת הודעה', asBot }); },
    async list(space, after) {
      const out = []; let pageToken;
      do {
        const j = await json('GET', `/v1/${space}/messages`, { query: { pageSize: 200, pageToken, filter: `createTime > "${after}"`, orderBy: 'createTime ASC', markupSyntax: 'MARKUP_SYNTAX_CHAT' }, what: 'קריאת הודעות' });
        out.push(...(j.messages || [])); pageToken = j.nextPageToken;
      } while (pageToken && out.length < 2000);
      return out;
    },
    async download(resource, max) {
      const r = await request('GET', `/v1/media/${resource}`, { query: { alt: 'media' }, what: 'הורדת קובץ' });
      if (Number(r.headers.get('content-length')) > max) { await r.body?.cancel(); throw new ChatError('הקובץ גדול מדי', { permanent: true }); }
      return Buffer.from(await r.arrayBuffer());
    },
  };
}
