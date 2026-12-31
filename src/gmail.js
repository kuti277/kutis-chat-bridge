import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createBrowser } from './browser.js';
import { ChatError, OWN_ID } from './google.js';
import * as page from './page.js';
import { splitBody, splitTags } from './text.js';

const HOME = 'https://chat.google.com/app/home', LOGIN = 'https://accounts.google.com/ServiceLogin?continue=https://chat.google.com/';
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const CHARS = ['\u2061', '\u2062', '\u2063', '\u2064'], MARK = /[\u2061-\u2064]{20}/;
/** Invisible signature in each message the bridge writes: tells its own messages apart and stops a retry from posting twice. */
export const mark = (id) => { const h = createHash('sha1').update(id).digest(); return Array.from({ length: 20 }, (_, i) => CHARS[(h[i >> 2] >> ((i & 3) * 2)) & 3]).join(''); };
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', '3gp': 'video/3gpp', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', pdf: 'application/pdf', txt: 'text/plain' };

/** Google Chat for any Google account, through the Chat page in a separate window. Same methods as createGoogle, so the bridge does not care which one it uses. */
export function createGmail({ db, dir, screen = null, args = ['--headless=new', '--window-size=1280,900'], browser = createBrowser({ dir: join(dir, 'google-browser') }) }) {
  const files = join(dir, 'google-files');
  let tab = null, here = '', tail = Promise.resolve(), detail = '', starting = false, stopped = false, posted = 0, chooser = null, loadedAt = 0;
  const downloads = new Map(), seen = new Map(), behind = new Map();
  let begun = null, ups = null; // `ups`: the requests that carry a file to Chat while one is being attached
  const account = () => db.get('m_account', null);
  const lane = (fn) => { const p = tail.then(fn, fn); tail = p.catch(() => {}); return p; };
  const temporary = (m) => new ChatError(m, { status: 0 });

  browser.on((e) => {
    if (e.method === 'closed') { tab = null; here = ''; } else if (e.method === 'Page.fileChooserOpened') chooser = e.params.backendNodeId;
    else if (e.method === 'Network.responseReceived' && /\/api\/create_(topic|message)/.test(e.params.response.url) && e.params.response.status === 200) posted++;
    else if (ups && e.method === 'Network.requestWillBeSent' && /^(POST|PUT)$/.test(e.params.request.method)) {
      let u; try { u = new URL(e.params.request.url); } catch { return; }
      const where = `${u.host}${u.pathname}`.slice(0, 80); if (ups.paths.size < 8) ups.paths.add(where);
      if (/upload/i.test(where)) { ups.open.add(e.params.requestId); ups.seen++; ups.at = Date.now(); }
    } else if (ups && e.method === 'Network.responseReceived' && ups.open.has(e.params.requestId)) {
      const h = Object.fromEntries(Object.entries(e.params.response.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
      if (e.params.response.status >= 400) ups.failed++; else if (/final/i.test(h['x-goog-upload-status'] || '')) ups.final = true;
      ups.at = Date.now();
    } else if (ups && (e.method === 'Network.loadingFinished' || e.method === 'Network.loadingFailed') && ups.open.delete(e.params.requestId)) { if (e.method === 'Network.loadingFailed') ups.failed++; ups.at = Date.now(); }
    else if (e.method === 'Browser.downloadWillBegin') { begun = e.params.guid; downloads.set(e.params.guid, { name: e.params.suggestedFilename, state: 'inProgress', total: 0 }); } else if (e.method === 'Browser.downloadProgress') { const d = downloads.get(e.params.guid); if (d) { d.state = e.params.state; d.total = e.params.totalBytes; } }
  });
  async function until(fn, ms, step = 150) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await wait(step); } }
  const state = () => tab.run(page.state).catch(() => ({})); // the page is being replaced right now

  async function ensure() {
    if (stopped) throw temporary('הגשר נסגר');
    if (tab && browser.running()) return;
    await rm(files, { recursive: true, force: true }).catch(() => {}); await mkdir(files, { recursive: true });
    await browser.start(args);
    tab = await browser.tab(); here = '';
    await tab.cmd('Network.enable', { maxTotalBufferSize: 1_000_000, maxResourceBufferSize: 500_000 }); await tab.cmd('Page.setInterceptFileChooserDialog', { enabled: true });
    await browser.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: files, eventsEnabled: true });
  }
  async function go(url, ok) {
    here = ''; loadedAt = Date.now(); await tab.cmd('Page.navigate', { url });
    const s = await until(async () => { const x = await state(); return x.host === 'accounts.google.com' || (x.host && x.host !== 'chat.google.com' && x.host !== 'mail.google.com') || ok(x) ? x : null; }, 30_000);
    if (!s) return null;
    if (s.host !== 'chat.google.com') { db.set('m_expired', true); detail = 'גוגל מבקשת להתחבר שוב.'; throw temporary(detail); }
    return s;
  }
  async function open(space, fresh = false) {
    await ensure(); const id = space.split('/')[1];
    if (here === id && !fresh && (await state()).path?.endsWith(`/${id}`)) return;
    let home = 0;
    const s = await go(`https://chat.google.com/app/chat/${id}`, (x) => { if (x.path === '/app/home') home ||= Date.now(); return (x.path?.endsWith(`/${id}`) && x.box) || (home && Date.now() - home > 6000); });
    if (!s) throw temporary('גוגל צ\'אט לא נטען');
    if (!s.path.endsWith(`/${id}`)) throw new ChatError('המרחב לא נמצא', { status: 404, permanent: true });
    let n = -1; await until(async () => { const c = (await state()).count; const same = c === n; n = c; return same; }, 6000, 600); // the history comes in a moment after the box
    here = id;
  }
  async function click(p) { await tab.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p }); for (const type of ['mousePressed', 'mouseReleased']) await tab.cmd('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 }); }
  const list = () => tab.run(page.messages);
  /** Types a message; "@name" of someone who already wrote in this space is picked from Chat's own menu, by address, so it notifies the right person. */
  async function type(space, text, sign) {
    const put = (t) => tab.cmd('Input.insertText', { text: t }), [head, body] = splitBody(text), [first, ...rest] = head.split('\n'), me = account();
    const people = body.includes('@') ? db.all("SELECT name,email FROM members WHERE space=? AND email<>''", space) : []; if (me?.email && me.name && body.includes('@') && !people.some((p) => p.email === me.email)) people.push(me);
    await put([first + sign, ...rest].join('\n')); let n = 0, tagged = false;
    for (const t of body ? splitTags(body, people.map((p) => ({ id: p.email, names: [p.name] }))) : []) {
      if (!t.id || n++ >= 5) { await put(tagged ? t.text.replace(/^ /, '') : t.text); tagged = false; continue; } // a tag brings its own space
      await put('@'); await wait(400); await put(people.find((p) => p.email === t.id).name);
      const had = await tab.run(page.tags); tagged = false;
      for (let i = 0; i < 4 && !tagged; i++) { // on a page that has just loaded the first click can miss
        const o = await until(() => tab.run(page.option, t.id), i ? 1500 : 4000); if (!o) break;
        await wait(200); await click(await tab.run(page.option, t.id) || o); tagged = !!await until(async () => (await tab.run(page.tags)) > had, 1500);
      }
      if (!tagged) for (const type of ['keyDown', 'keyUp']) await tab.cmd('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    }
  }
  /** Whatever fails in the middle, the next attempt starts from a freshly loaded page. */
  const guarded = (fn) => lane(async () => { try { return await fn(); } catch (e) { here = ''; throw e instanceof ChatError ? e : temporary(`חלון גוגל צ'אט: ${e.message}`); } });

  async function check() {
    if (starting) return; starting = true;
    try {
      await lane(async () => {
        await ensure(); const s = await go(HOME, (x) => x.host === 'chat.google.com' && x.id);
        if (!s) throw temporary('גוגל צ\'אט לא נטען');
        const old = account(); if (old && old.id !== s.id) seen.clear();
        db.set('m_account', { id: s.id, email: s.email, name: s.name }); db.del('m_expired'); detail = '';
      });
    } catch (e) { detail = e.message; } finally { starting = false; }
  }

  return {
    changesOnly: true, // opening a space costs seconds, so only spaces that changed are read
    configured: () => !!account(),
    ready: () => !!account() && !db.get('m_expired') && !browser.signingIn() && !starting && !stopped,
    canPostAsBot: () => false,
    status: () => ({ available: browser.available(), signingIn: !!browser.signingIn(), starting, connected: !!account(), expired: !!db.get('m_expired'), account: account(), detail }),

    /** Opens Google's own sign-in window, unless the separate profile is already signed in. */
    async signIn() {
      if (existsSync(join(dir, 'google-browser')) && !account() && !browser.signingIn()) { await check(); if (account()) return; }
      await lane(async () => { tab = null; here = ''; detail = ''; db.del('m_expired'); if (!screen) return browser.signIn(LOGIN, check); const [w, h] = screen.size.split(','), env = await screen.start(); return browser.signIn(LOGIN, () => { screen.stop(); return check(); }, { env, more: ['--window-position=0,0', `--window-size=${w},${h}`] }); });
    },
    async pause() { await lane(async () => { await browser.close(); tab = null; here = ''; }); },
    /** Closes the sign-in window the way the X does, so Chrome saves the sign-in; the check starts when it is gone. */
    finishSignIn() { const pid = browser.signingIn(); if (pid) { if (process.platform === 'win32') execFile('taskkill', ['/PID', String(pid)], { windowsHide: true }, () => {}); else process.kill(pid, 'SIGTERM'); } },
    async disconnect() { for (const k of ['m_account', 'm_expired']) db.del(k); await lane(async () => { await browser.close(); tab = null; await rm(join(dir, 'google-browser'), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }); detail = ''; },
    async stop() { stopped = true; this.finishSignIn(); await browser.close(); screen?.stop(); },

    createSpace: ({ name }) => guarded(async () => {
      await ensure(); const at = new Date().toISOString();
      if (!await go(HOME, (x) => x.path === '/app/home')) throw temporary('גוגל צ\'אט לא נטען');
      const find = (selector, ms = 12_000) => until(() => tab.run(page.place, selector), ms);
      const need = async (selector, what) => { const p = await find(selector); if (!p) throw temporary(`גוגל צ'אט: לא נמצא ${what}`); return p; };
      await click(await need('button[jsname=TrXBg]', 'הכפתור "צ\'אט חדש"')); await need('[role=option]', 'תפריט יצירת מרחב'); await wait(400);
      await click(await tab.run(page.place, '[role=option]')); const box = 'input[jsname=YPqjbf][maxlength="128"]';
      await need(box, 'חלון יצירת מרחב'); await wait(400);
      // the default lets a whole organisation find and join the space: private chats must never land there
      const access = await find('button[jsname=pr00ne]', 1500);
      if (access) {
        await click(access); await need('[role=menuitemradio]', 'הבחירה "פרטי"'); await wait(300); await click(await tab.run(page.place, '[role=menuitemradio]')); await wait(600);
        const first = await tab.run(() => { const all = [...document.querySelectorAll('[role=menuitemradio]')]; return all.length ? all[0].getAttribute('aria-checked') === 'true' && all.slice(1).every((e) => e.getAttribute('aria-checked') !== 'true') : null; });
        if (first === false) throw temporary('לא הצלחתי להגדיר את המרחב כפרטי, ולכן הוא לא נוצר');
      }
      // only an organisation's account has this choice, and it cannot be changed later: without it nobody from outside can be added
      const open = await tab.run(page.allowOutside); if (open) { await wait(500); if (!await tab.run(page.allowOutside, true)) db.log('error', 'מרחב חדש', 'לא הצלחתי לאפשר צירוף של אנשים מחוץ לארגון'); }
      await tab.run((s) => { const e = document.querySelector(s); e.focus(); e.select(); }, box); await tab.cmd('Input.insertText', { text: name }); await wait(400);
      await click(await need('button[jsname=vAJl2]', 'הכפתור "יצירה"'));
      const s = await until(async () => { const x = await state(); return /^\/app\/chat\/[\w-]{6,}$/.test(x.path || '') && x.box ? x : null; }, 20_000, 300);
      if (!s) throw temporary('המרחב לא נוצר');
      const id = s.path.split('/').at(-1); here = id;
      return { name: `spaces/${id}`, spaceUri: `https://chat.google.com/app/chat/${id}`, createTime: at };
    }),
    /** The settings page of a space opens only from the menu of the space. */
    rename: (space, name) => guarded(async () => {
      const box = 'input[jsname=YPqjbf][maxlength="128"]', value = () => tab.run((s) => [...document.querySelectorAll(s)].find((e) => e.getBoundingClientRect().height > 0)?.value ?? null, box);
      const need = async (fn, what) => { const p = await until(fn, 12_000); if (!p) throw temporary(`גוגל צ'אט: לא נמצא ${what}`); return p; };
      const plain = (t) => String(t).replace(/[\ufe0e\ufe0f\u200d\s]+/g, ''), named = async () => plain(await tab.run(page.title)) === plain(name);
      await open(space, true); if (await named()) return;
      await click(await need(() => tab.run(page.titlePlace), 'שם המרחב')); await need(() => tab.run(page.place, '[role=menuitem][jsname=g9lo7]'), 'תפריט המרחב'); await wait(500);
      await click(await tab.run(page.place, '[role=menuitem][jsname=g9lo7]')); await need(value, 'שדה השם'); await wait(500);
      await tab.run((s) => { const e = [...document.querySelectorAll(s)].find((x) => x.getBoundingClientRect().height > 0); e.focus(); e.select(); }, box); await tab.cmd('Input.insertText', { text: name }); await wait(500);
      await click(await need(() => tab.run(page.place, 'button[jsname=x8hlje]'), 'כפתור השמירה')); await wait(2500);
      await open(space, true); if (!await until(named, 8000)) throw temporary('השם החדש לא נשמר'); here = '';
    }),
    async addMember() { throw new ChatError('בחיבור דרך הדפדפן מוסיפים אנשים בתוך גוגל צ\'אט', { permanent: true }); },
    async addApp() { throw new ChatError('לא זמין בחיבור הזה', { permanent: true }); },
    exists: (space) => guarded(() => open(space, true)).then(() => true, (e) => { if (e.status === 404) return false; throw e; }),
    spaces: () => guarded(async () => {
      await ensure(); if (Date.now() - loadedAt > 6 * 3_600_000) here = ''; // a page left open for days goes stale
      if (!here) { if (!await go(HOME, (x) => x.path?.startsWith('/app/') && x.id)) throw temporary('גוגל צ\'אט לא נטען'); here = 'home'; await wait(1500); }
      const s = await state(); if (s.host !== 'chat.google.com') { here = ''; throw temporary('גוגל צ\'אט נטען מחדש'); }
      const at = await tab.run(page.rows), names = await tab.run(page.names); // the time is given only for spaces that changed since they were read
      return [...new Set([...Object.keys(at), ...Object.keys(names)])].map((id) => ({ name: `spaces/${id}`, displayName: names[id] || '', ...(at[id] && seen.get(id) !== at[id] ? { lastActiveTime: new Date(at[id]).toISOString() } : {}) }));
    }),
    async upload(space, file) {
      await guarded(ensure); // a browser that starts later would clear the folder
      const folder = join(files, randomUUID()); await mkdir(folder, { recursive: true });
      const path = join(folder, file.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'file'); await writeFile(path, file.buf);
      return { path, folder, size: file.buf.length };
    },
    post: (space, { id, text, attachment }) => guarded(async () => {
      const sign = mark(id), found = (l) => l.find((m) => m.text.includes(sign));
      const result = (m) => ({ name: `${space}/messages/${m.id}`, createTime: new Date(m.at).toISOString(), clientAssignedMessageId: id });
      try {
        await open(space); const old = found(await list()); if (old) return result(old); // an earlier try did get through
        if (!await tab.run(page.clearBox)) throw temporary('תיבת הכתיבה לא נמצאה');
        await type(space, text, sign);
        if (attachment) {
          chooser = null; ups = { open: new Set(), paths: new Set(), seen: 0, failed: 0, final: false, at: 0 }; const p = await tab.run(page.place, page.ATTACH); if (!p) throw temporary('כפתור הקובץ לא נמצא'); await click(p);
          if (!await until(() => chooser, 6000)) throw temporary('חלון בחירת הקובץ לא נפתח');
          await tab.cmd('DOM.setFileInputFiles', { files: [attachment.path], backendNodeId: chooser });
          if (!await until(async () => (await tab.run(page.composer)).files, 15_000)) throw new ChatError('גוגל צ\'אט לא קיבל את הקובץ', { status: 400, permanent: true });
          // The file has arrived when the box shows nothing turning any more. A video keeps a turning mark on its picture long after it has arrived,
          // so the requests that carry the file are watched too: all of them answered, the last one said it was the last (or five quiet seconds passed).
          let calm = 0, sure = 0, last = {};
          const arrived = () => ups.seen > 0 && !ups.open.size && !ups.failed && (ups.final ? Date.now() - ups.at > 1500 : Date.now() - ups.at > 5000);
          if (!await until(async () => { const c = last = await tab.run(page.composer); calm = c.files && c.send && !c.busy && !ups.open.size ? calm + 1 : 0; sure = c.files && c.send && arrived() ? sure + 1 : 0; return calm >= 4 || sure >= 4; }, 120_000 + attachment.size / 50, 300)) {
            throw temporary(`העלאת הקובץ לא הסתיימה (${Math.round(attachment.size / 1e5) / 10}MB; קובץ ${last.files ? 'בתיבה' : 'לא בתיבה'}, שליחה ${last.send ? 'פתוחה' : 'סגורה'}, סימנים: ${last.bars || 'אין'}; בקשות: ${ups.seen} נשלחו, ${ups.open.size} פתוחות, ${ups.failed} נכשלו${ups.final ? ', הסתיים' : ''}; ${[...ups.paths].join(' ')})`);
          }
          if (calm < 4) db.log('info', 'צ\'אט', `קובץ נשלח לפי הבקשות ולא לפי המסך (${Math.round(attachment.size / 1e5) / 10}MB, סימנים: ${last.bars || 'אין'})`);
        } else await wait(500); // Chat turns *name* into bold just after it is typed
        const before = posted; const b = await tab.run(page.place, page.SEND); if (!b) throw temporary('כפתור השליחה לא נמצא'); await click(b);
        const m = await until(async () => (posted > before ? found(await list()) : null), 30_000, 200); if (!m) throw temporary('ההודעה לא נשלחה');
        return result(m);
      } finally { ups = null; if (attachment) await rm(attachment.folder, { recursive: true, force: true }).catch(() => {}); }
    }),
    /** The page has no safe way to change an old message, so a correction is written as a new one. */
    async patch(name, text) { await this.post(name.split('/messages')[0], { id: `${OWN_ID}edit-${name}-${text}`, text: `✏️ ${text}` }); },
    async remove(name) { await this.post(name.split('/messages')[0], { id: `${OWN_ID}gone-${name}`, text: '🗑 _הודעה קודמת נמחקה בוואטסאפ_' }); },
    list: (space, after) => guarded(async () => {
      const id = space.split('/')[1], from = Date.parse(after); await open(space); await wait(200);
      const at = (await tab.run(page.rows))[id], all = new Map(); let top = '';
      for (let i = 0; i < 300; i++) { // ends by itself at the start of the space
        const got = await list(); for (const m of got) all.set(m.id, m);
        if (!got.length || got[0].at <= from || got[0].id === top) break;
        top = await tab.run(page.scrollUp); await wait(900);
      }
      // a file can show up a moment after its message
      if ([...all.values()].some((m) => m.at > from && (Date.now() - m.at < 5000 || (!m.text && !m.files.length && !m.gifs.length)) && !MARK.test(m.text))) { await wait(3000); for (const m of await list()) all.set(m.id, m); }
      // the side list can be ahead of the page: read again before settling, the second time from a fresh page
      const newest = Math.max(0, ...[...all.values()].map((m) => m.at)), late = at > newest ? (behind.get(id) || 0) + 1 : 0;
      if (late && late < 3) behind.set(id, late); else { behind.delete(id); if (at) seen.set(id, at); }
      if (top || late === 1) here = '';
      for (const m of all.values()) if (m.human && m.name) db.run('INSERT INTO members VALUES(?,?,?,?) ON CONFLICT(space,id) DO UPDATE SET name=excluded.name, email=excluded.email', space, m.user, m.name, m.email);
      return [...all.values()].filter((m) => m.at > from).sort((a, b) => a.at - b.at).map((m) => ({
        name: `${space}/messages/${m.id}`, createTime: new Date(m.at).toISOString(), sender: { name: `users/${m.user}`, displayName: m.name, type: m.human ? 'HUMAN' : 'BOT' }, text: m.text, ...(m.quote ? { quoted: m.quote } : {}),
        ...(MARK.test(m.text) ? { clientAssignedMessageId: OWN_ID } : {}),
        attachment: m.files.map((f, i) => ({ contentName: f.name, contentType: TYPES[f.name.split('.').at(-1).toLowerCase()] || f.type || '', attachmentDataRef: { resourceName: `${space}/${m.id}/${i}` } })), attachedGifs: m.gifs.map((uri) => ({ uri })),
      }));
    }),
    download: (resource, max) => guarded(async () => {
      const [s, space, id, i] = resource.split('/'); await open(`${s}/${space}`); begun = null;
      let p = await tab.run(page.messages, id, Number(i));
      for (let n = 0, last = ''; !p && n < 300; n++) { const first = await tab.run(page.scrollUp); if (first === last) break; last = first; await wait(900); p = await tab.run(page.messages, id, Number(i)); }
      if (!p) throw new ChatError('הקובץ כבר לא נמצא בצ\'אט', { permanent: true });
      if (!p.clicked) { await wait(300); p = await tab.run(page.messages, id, Number(i)); await click(p); const b = await until(() => tab.run(page.downloadButton), 15_000, 250); if (!b) throw temporary('כפתור ההורדה לא נמצא'); await wait(500); await click(await tab.run(page.downloadButton) || b); }
      here = ''; // the preview covers the chat: start from a clean page next time
      const guid = await until(() => begun, 20_000); if (!guid) throw temporary('ההורדה לא התחילה');
      const d = downloads.get(guid), end = await until(() => d.total > max || d.state !== 'inProgress', 600_000, 200); downloads.delete(guid);
      if (d.total > max) { await browser.send('Browser.cancelDownload', { guid }).catch(() => {}); throw new ChatError('הקובץ גדול מדי', { permanent: true }); }
      if (!end || d.state !== 'completed') throw temporary('ההורדה נקטעה');
      const path = join(files, guid), buf = await readFile(path); await rm(path, { force: true }); return buf;
    }),
  };
}
