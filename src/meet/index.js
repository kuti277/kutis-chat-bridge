import { randomInt } from 'node:crypto';
import { createGuard, hostOf } from './guard.js';
import { createTunnel } from './tunnel.js';
import { createProfileGuard, createFamily, parseList } from './filter.js';
import { createPilot, TITLE } from './pilot.js';
import { createRoom } from './room.js';
import { parse, addressOf, HELP, SMALL } from './commands.js';

/** Chrome is started with this, so that showing the browser tab to a call never opens a window that asks which tab. */
export const FLAGS = [`--auto-select-tab-capture-source-by-title=${TITLE}`, '--autoplay-policy=no-user-gesture-required']; // the second one lets a site's video start with its sound, with nobody there to press on it
const DEFAULTS = { on: false, room: '', allow: [], sites: {}, search: 'https://duckduckgo.com/?q=', view: 'phone', code: false, ask: 'all', auto: true, adult: false, words: [], lists: [], profiles: [] }; // adult, allow, lists and words are the general profile; `profiles` holds the others
const MAX_ROOMS = 3, WANT = 300_000, MAX_GUESTS = 8, WRONG = 5, LOCKED = 600_000, GONE_AFTER = 30_000, WORD = /^(?:דפדפן|browser)$/i;
export const codeOf = (text) => /(?:^|meet\.google\.com\/|\s)([a-z]{3}-[a-z]{4}-[a-z]{3})(?:$|[?\s/])/i.exec(String(text || '').trim())?.[1].toLowerCase() || '';
const YES = /^(?:כן(?: כן)?|נכון|בטח|אישור|אשר|יאללה|אוקיי?|בסדר|חפש|תחפש)$/, NO = /^(?:לא(?: לא)?|לא נכון|בטל|ביטול|עזוב|טעות)$/, ALONE = /^(?:אני )?לבד(?: בחדר)?$/, NOT_ALONE = /^(?:אני )?לא לבד(?: בחדר)?$/;
const ASK_ALONE = 'האם אתה לבד בחדר? עונים: כן או לא', ASK_CHECK = 'לשאול לפני כל חיפוש שנאמר בקול אם לחפש אותו? עונים: כן או לא';
const norm = (s) => String(s || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const digits = (s) => String(s || '').replace(/\D/g, '').replace(/^0(?=5\d{8}$)/, '972');

/** Chrome reports to one listener only. This lets the Chat side and the Meet side both hear it, each with a way to stop. */
export function shareBrowser(browser) {
  const fns = new Set(); browser.on((e) => { for (const f of [...fns]) { try { f(e); } catch { /* one listener must not silence the others */ } } });
  return Object.assign(Object.create(browser), { on(fn) { fns.add(fn); return () => fns.delete(fn); } });
}

/**
 * The browser people use through a Google Meet call. The bridge waits inside each call it was given; when someone who
 * is on the list comes in, a browser tab is opened for them and shown to the call, and what they write or say drives it.
 */
export function createMeet({ db, browser, ready = () => true, me = () => '', tell = null, mail = null, mailReady = () => !!mail, passFor = 900_000, urlOf = (code) => `https://meet.google.com/${code}?hl=en`, makeRoom = createRoom, makePilot = createPilot, newUrl = 'https://meet.google.com/new?hl=en', guard = null, family = createFamily(), every = 900, stable = 1300, watchEvery = 5000, goneAfter = GONE_AFTER, calm = 8000, linkEvery = 700 }) {
  db.run('CREATE TABLE IF NOT EXISTS meet_users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT, room TEXT, view TEXT, on_ INTEGER DEFAULT 1, at INTEGER, last_at INTEGER DEFAULT 0, used INTEGER DEFAULT 0)');
  // span: for how many minutes a code is good, counted from its first use. until: when that ends. once: good for one entry. spent: that entry was made
  db.run('CREATE TABLE IF NOT EXISTS meet_lists(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, at INTEGER)'); db.run('CREATE TABLE IF NOT EXISTS meet_block(list INTEGER, host TEXT, PRIMARY KEY(list, host)) WITHOUT ROWID');
  for (const col of ['profile INTEGER DEFAULT 0', 'email TEXT', 'code TEXT', 'span INTEGER DEFAULT 0', 'until INTEGER DEFAULT 0', 'once INTEGER DEFAULT 0', 'spent INTEGER DEFAULT 0', 'sent INTEGER DEFAULT 0']) { try { db.run(`ALTER TABLE meet_users ADD COLUMN ${col}`); } catch { /* the column is already there */ } }
  let settings = { ...DEFAULTS, ...db.get('meet', {}) }, timer = null, watcher = null, busy = false, problem = '', stopped = false, up = 0, making = false;
  const sessions = new Map(), strangers = new Map(), wanted = new Map(), passed = new Map(), passes = new Map(), mailedAt = new Map(), tryAt = new Map(), fails = new Map(); // passes: a code sent by mail, good for one entry and for a short while. mailedAt: when each address was last answered // wanted: whose own call to be in, and until when. passed: who has just proved who they are on the way to their own call
  const gate = guard || createGuard(); // nothing from the owner's own network. What each person may see on the internet is their profile's business
  const general = () => ({ id: 0, name: 'כללי', adult: !!settings.adult, only: settings.allow || [], lists: settings.lists || [], words: settings.words || [] }), profiles = () => [general(), ...(settings.profiles || [])];
  const profileOf = (uid) => { const u = users().find((x) => x.id === uid); return profiles().find((x) => x.id === (u?.profile || 0)) || general(); };
  const lists = () => db.all('SELECT l.id, l.name, (SELECT COUNT(*) FROM meet_block b WHERE b.list=l.id) AS n FROM meet_lists l ORDER BY l.name');
  const inLists = (host, ids) => { const set = ids.map(Number).filter(Number.isInteger).join(','); if (!set) return false; for (let h = String(host).replace(/^www\./, ''); h.includes('.'); h = h.slice(h.indexOf('.') + 1)) if (db.one(`SELECT 1 AS x FROM meet_block WHERE host=? AND list IN (${set}) LIMIT 1`, h)) return true; return false; };
  let filterOk = null, filterAt = 0; const probe = () => { if (Date.now() - filterAt < 60_000 || !family?.works) return; filterAt = Date.now(); family.works().then((ok) => { filterOk = ok; }, () => { filterOk = false; }); };
  const log = (level, detail) => db.log(level, 'דפדפן בשיחה', detail);
  const users = () => db.all('SELECT id, name, phone, room, view, on_, last_at, used, code, span, until, once, spent, email, profile, sent FROM meet_users ORDER BY name');
  /** A code nobody else has. Six digits: short enough to say on the phone, and five wrong tries lock the person out for a while. */
  const newCode = () => { for (;;) { const c = String(randomInt(100000, 1000000)); if (!users().some((u) => u.code === c) && !passes.has(c)) return c; } };
  /** Which calls to wait in: the shared one, and the own call of every person who has one. */
  function rooms() {
    const out = new Map(), list = users().filter((u) => u.on_);
    if (settings.room && (settings.code || !list.length || list.some((u) => !u.room))) out.set(settings.room, null); // with nobody on the list yet it still waits there, so the first person can be added from the screen
    // a call of one's own is where nobody else sees or touches one's browser. There is room for a few at a time, so the calls somebody is in, or was just sent to, come first
    const own = list.filter((u) => u.room), live = own.filter((u) => (wanted.get(u.id) || 0) > Date.now() || sessions.get(u.room)?.people.length);
    for (const u of [...live, ...own]) if (out.size < MAX_ROOMS && !out.has(u.room)) out.set(u.room, u.id);
    return out;
  }
  /** The person on the list behind a name in the call. In someone's own call only they count. */
  const over = (u) => !!u.until && Date.now() >= u.until, fits = (u, s) => u.on_ && !over(u) && (s.owner ? u.id === s.owner : !u.room), clock = (t) => new Date(t).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  /** A good code was just given: its time starts to run, and a one-time code is used up. */
  const spend = (u) => { if (u.span && !u.until) db.run('UPDATE meet_users SET until=? WHERE id=?', Date.now() + u.span * 60_000, u.id); if (u.once) db.run('UPDATE meet_users SET spent=1 WHERE id=?', u.id); };
  /** With activation codes on, a person is whoever gave a good code in this call; the name on the screen proves nothing. */
  const userFor = (name, s) => (settings.code ? users().find((u) => fits(u, s) && u.id === s.granted.get(norm(name))) : users().find((u) => fits(u, s) && norm(u.name) === norm(name))) || null;
  /** With codes on, the owner chooses who is asked for one: everyone who calls, or only people whose name is on the list (then the code must be that person's own). */
  const strict = () => !!settings.code && settings.ask === 'list', named = (name, s) => users().find((u) => u.on_ && (!s.owner || u.id === s.owner) && norm(u.name) === norm(name)) || null;
  /** What an unknown person wrote or said, tried as an activation code. */
  async function tryCode(s, who, text, via) {
    const k = norm(who), d = String(text || '').replace(/[\s.,\-]/g, ''), t = s.tries.get(k) || { n: 0, until: 0 }; if (!k) return;
    if (!/^\d{4,8}$/.test(d)) { if (via === 'chat' && Date.now() - (t.nag || 0) > 20_000) { t.nag = Date.now(); s.tries.set(k, t); await s.room.say('כדי להשתמש בדפדפן צריך קודם לכתוב כאן את קוד ההפעלה.'); } return; }
    s.tries.set(k, t); if (Date.now() < t.until) return;
    for (const [c, v] of passes) if (Date.now() >= v.until) passes.delete(c);
    const pass = passes.get(d), u = users().find((x) => x.on_ && (pass ? x.id === pass.id : x.code && x.code === d) && (!s.owner || x.id === s.owner) && (!strict() || norm(x.name) === k)); if (pass && u && !over(u)) { passes.delete(d); u.once = 0; } // a code from the mail is itself for one entry, whatever the person's own code is
    if (u && (over(u) || (u.once && u.spent))) { if (via === 'chat') await s.room.say(over(u) ? 'תוקף הקוד הזה פג.' : 'הקוד הזה כבר נוצל. הוא היה לשימוש אחד.'); return; }
    if (u && !s.owner && u.room) { // the shared call is only the way in for someone who has a call of their own
      wanted.set(u.id, Date.now() + WANT); passed.set(u.id, Date.now() + WANT); s.tries.delete(k); spend(u); log('info', `קוד הפעלה התקבל, ${u.name} נשלח לשיחה שלו`);
      await s.room.say(`שלום ${u.name}. הדפדפן שלך מחכה בשיחה משלך, לוחצים כאן: https://meet.google.com/${u.room}`); return;
    }
    if (u && ([...s.granted.values()].includes(u.id) || [...sessions.values()].some((x) => x.pilot && x.user?.id === u.id))) { if (via === 'chat') await s.room.say('הקוד הזה כבר בשימוש עכשיו.'); return; }
    if (u) { s.granted.set(k, u.id); s.tries.delete(k); spend(u); log('info', `קוד הפעלה התקבל: ${u.name}`); return; }
    if (++t.n >= WRONG) { t.n = 0; t.until = Date.now() + LOCKED; log('error', 'קוד הפעלה שגוי כמה פעמים ברצף. הכניסה נחסמה לעשר דקות'); }
    if (via === 'chat' || t.until > Date.now()) await s.room.say(t.until > Date.now() ? 'יותר מדי ניסיונות. אפשר לנסות שוב בעוד עשר דקות.' : 'הקוד לא נכון. אפשר לנסות שוב.');
  }
  const stranger = (name) => { if (!name) return; strangers.delete(name); strangers.set(name, Date.now()); if (strangers.size > 20) strangers.delete(strangers.keys().next().value); };

  /** Shows the person's tab to the call. Chrome picks the tab by its title, so the title is worn only for this moment: with two calls at once, each must get its own tab. */
  async function show(s) { await s.pilot.badge?.(true); try { return await s.room.present(); } finally { await s.pilot?.badge?.(false); } }
  async function begin(s, user) {
    let memo = null, memoAt = 0; const mine = () => { if (!memo || Date.now() - memoAt > 2000) { memo = profileOf(user.id); memoAt = Date.now(); } return memo; }; // asked for every request of the page
    const own = createProfileGuard({ base: gate, profile: mine, inLists, family }); s.tunnel = gate.route ? createTunnel({ route: (host, port) => own.route(host, port), log: (...a) => log(...a) }) : null; // a door of the person's own: what their profile refuses does not leave through it
    const pilot = makePilot({ browser, guard: own, proxy: s.tunnel ? await s.tunnel.url() : '', view: user.view || settings.view, name: user.name, search: settings.search, log });
    await pilot.start(); s.pilot = pilot; s.user = user; s.rest = false;
    if (!await show(s)) { log('error', 'המסך לא הוצג בשיחה'); await s.room.say('לא הצלחתי להציג את המסך. מנסה שוב.'); }
    db.run('UPDATE meet_users SET last_at=?, used=used+1 WHERE id=?', Date.now(), user.id); log('info', `נפתח דפדפן עבור ${user.name}`);
    await s.room.say(`שלום ${user.name}, הדפדפן מוכן. כותבים כאן או אומרים בקול מה לעשות. לרשימת הפקודות: עזרה`);
    const till = users().find((u) => u.id === user.id)?.until; if (till) await s.room.say(`הקוד בתוקף עד ${clock(till)}. אחר כך הדפדפן נסגר.`);
    // what is said aloud is searched as it is only when it is safe to: so the person is asked who else the microphone hears
    s.mode = 'ask-alone'; s.pending = null; s.asking = null; await s.room.say(ASK_ALONE); await pilot.say(ASK_ALONE, false, 20_000);
  }
  async function end(s) { const p = s.pilot, t = s.tunnel; s.pilot = null; s.user = null; s.tunnel = null; s.cap.clear(); if (!p) { await t?.close().catch(() => {}); return; } await s.room.unpresent().catch(() => {}); await p.stop().catch(() => {}); await t?.close().catch(() => {}); }
  async function drop(code) { const s = sessions.get(code); if (!s) return; sessions.delete(code); await end(s).catch(() => {}); await s.room.stop().catch(() => {}); }

  async function handle(s, user, text, via) {
    if (s.rest && via === 'chat') { await begin(s, user); }
    if (!s.pilot) return;
    if (s.user && user.id !== s.user.id) { if (via === 'chat' && Date.now() - (s.toldBusy || 0) > 30_000) { s.toldBusy = Date.now(); await s.room.say(`הדפדפן תפוס עכשיו. הוא יתפנה כש${s.user.name} יצא מהשיחה.`); } return; } // one browser, one person: nobody else moves it
    let a = parse(text, { sites: settings.sites, loose: via === 'chat' });
    const words = String(text).replace(/^[\s"'.,!?:;״׳-]+|[\s"'.,!?:;״׳-]+$/g, '').slice(0, 120);
    if (s.asking && Date.now() < s.asking.until) { // "search for me" was said, so this is what to search for, whatever it sounds like
      const how = s.asking; s.asking = null; if (a?.do === 'key' && a.key === 'Escape') { await s.pilot.say('החיפוש בוטל'); return; }
      if (words && (!a || a.do !== 'close')) a = a?.do === 'search' ? a : { do: 'search', q: words, ...(how.web ? { web: true } : how.here ? { here: true } : {}) };
    } else s.asking = null;
    const tell = async (t, ms) => { await s.pilot.say(t, false, ms); if (via === 'chat') await s.room.say(t); };
    // the two questions of the start of the call, which can also be answered later with "I am alone" / "I am not alone"
    if (ALONE.test(words) || (s.mode === 'ask-alone' && YES.test(words))) { s.mode = 'alone'; s.pending = null; await tell('מצוין. מה שתאמר בקול יחופש מיד.'); return; }
    if (NOT_ALONE.test(words) || (s.mode === 'ask-alone' && NO.test(words))) { s.mode = 'ask-check'; s.pending = null; await s.room.say(ASK_CHECK); await s.pilot.say(ASK_CHECK, false, 20_000); return; }
    if (s.mode === 'ask-check' && (YES.test(words) || NO.test(words))) { s.mode = YES.test(words) ? 'check' : 'free'; await tell(s.mode === 'check' ? 'בסדר. לפני כל חיפוש בקול אשאל אם לחפש.' : 'בסדר. מה שנאמר בקול יחופש בלי לשאול.'); return; }
    // a spoken search that waits for a yes
    if (s.pending && Date.now() < s.pending.until && (YES.test(words) || NO.test(words))) { const q = s.pending.q; s.pending = null; if (NO.test(words)) { await s.pilot.say('בוטל'); return; } a = { do: 'search', q }; } else if (a || via === 'chat') s.pending = null;
    if (a?.do === 'ask') { s.asking = { until: Date.now() + 30_000, web: a.web, here: a.here }; await s.pilot.say('מה לחפש? אומרים או כותבים עכשיו', false, 30_000); return; }
    // written words that are no command are what one types into a browser's top line: something to look for, in the open site first. Spoken ones are not: a microphone hears the whole room
    if (!a && via === 'chat' && words && !SMALL.test(words)) a = { do: 'search', q: words };
    if (!a && via === 'voice' && words && !SMALL.test(words) && words.split(/\s+/).length <= 8) { // free words said aloud
      if (s.mode === 'alone' || s.mode === 'free') a = { do: 'search', q: words };
      else if (s.mode === 'check') { s.pending = { q: words, until: Date.now() + 20_000 }; await s.pilot.say(`לחפש: ${words}?\nכן / לא`, false, 20_000); return; }
    }
    if (!a) return;
    if (a.do === 'close') { await s.room.say('הדפדפן נסגר. כדי לפתוח שוב כותבים כאן הודעה.'); await end(s); s.rest = true; return; }
    if (a.do === 'quiet') return;
    if (a.do === 'read') { const t = await s.pilot.text(1500); await s.room.say(t || 'אין טקסט בדף הזה'); await s.pilot.say(t ? 'הטקסט של הדף נשלח לצ\'אט של השיחה' : 'אין טקסט בדף הזה', !t); return; }
    const r = await s.pilot.act(a);
    if (a.do === 'help') await s.room.say(`אפשר לכתוב או לומר: ${HELP.join(' | ')}`.slice(0, 480)); else if (via === 'chat' && !r.ok) await s.room.say(r.say);
  }

  async function step(s) {
    if (!s.room.open()) return drop(s.code);
    const r = await s.room.read(), now = Date.now();
    if (r.host === 'accounts.google.com') { problem = 'גוגל מבקשת להתחבר שוב'; return undefined; }
    if (!r.joined) {
      s.state = r.waiting ? 'asking' : 'joining'; s.primed = false; if (s.pilot) await end(s);
      if (r.lobby && now >= s.next) { s.next = now + 8000; await s.room.join(); } else if ((r.out || (!r.lobby && !r.waiting)) && now >= s.next) { s.fails++; s.next = now + Math.min(300_000, 15_000 * s.fails); if (s.fails > 1) await s.room.reload(); if (s.fails === 4) log('error', `לא מצליח להיכנס לשיחה ${s.code}`); }
      return undefined;
    }
    s.fails = 0; problem = '';
    if (!s.primed && r.panel !== false) { for (const m of r.chat) s.seen.add(m.id); s.primed = true; } // what was written before the bridge came in is not a command
    const byCode = !!settings.code;
    for (const k of r.knocks) { if (byCode ? r.people.length < MAX_GUESTS && (!strict() || named(k.name, s)) : userFor(k.name, s)) { await s.room.admit(k.name); log('info', `הוכנס לשיחה: ${k.name}`); } else stranger(k.name); } // with codes on, the call answers everyone and the code is asked inside
    await s.room.prepare(); if (!s.primed) return undefined;
    if (s.pilot && s.user && over(users().find((u) => u.id === s.user.id) || {})) { const gone = s.user.id; await s.room.say('הזמן של הקוד נגמר, והדפדפן נסגר.'); await end(s); for (const [k, v] of s.granted) if (v === gone) s.granted.delete(k); log('info', 'הדפדפן נסגר: הזמן של הקוד נגמר'); }
    const others = r.people.filter((p) => !p.self);
    if (s.owner && others.length) wanted.set(s.owner, now + WANT); // while someone is in a call of their own, the bridge stays in it
    if (byCode && s.owner && others.length === 1 && !s.granted.size && (passed.get(s.owner) || 0) > now) { s.granted.set(norm(others[0].name), s.owner); passed.delete(s.owner); } // sent here a moment ago after giving the code: it is not asked twice
    const known = others.map((p) => userFor(p.name, s)).filter(Boolean), mine = s.user ? known.some((u) => u.id === s.user.id) : known.length > 0;
    if (byCode) { // everyone who is here is asked once; who left has to give the code again next time
      for (const p of others) { const k = norm(p.name); s.here.set(k, now); if (strict() && !named(p.name, s)) { stranger(p.name); continue; } if (!s.granted.has(k) && !s.asked.has(k)) { s.asked.add(k); await s.room.say('שלום. כדי להשתמש בדפדפן כותבים כאן את קוד ההפעלה.'); } }
      for (const [k, at] of s.here) if (now - at > goneAfter) { s.here.delete(k); s.asked.delete(k); s.granted.delete(k); }
    } else for (const p of others) if (!userFor(p.name, s)) stranger(p.name);
    s.people = others.map((p) => p.name); s.state = s.pilot ? 'active' : 'waiting';
    if (mine) { s.lastKnown = now; if (!s.pilot && !s.rest) await begin(s, known[0]); else if (s.pilot && !r.presenting && now >= s.next) { s.next = now + 6000; await show(s); } } else { if (!known.length) s.rest = false; if (s.pilot && now - s.lastKnown > goneAfter) { await end(s); s.state = 'waiting'; log('info', 'הדפדפן נסגר: המשתמש יצא מהשיחה'); } }
    for (const m of r.chat) { if (s.seen.has(m.id)) continue; s.seen.add(m.id); if (m.self) continue; const u = userFor(m.who, s); if (u) await handle(s, u, m.text, 'chat'); else if (byCode) await tryCode(s, m.who, m.text, 'chat'); }
    if (s.seen.size > 500) s.seen = new Set([...s.seen].slice(-200));
    const last = new Map(); for (const c of r.captions) if (!c.self) last.set(c.who, c.text);
    for (const [who, text] of last) { // a caption grows while the person speaks: it is a command only once it has stopped changing
      const t = s.cap.get(who) || { text: '', at: 0, done: '' }; s.cap.set(who, t);
      if (text !== t.text) { t.text = text; t.at = now; continue; }
      if (now - t.at < stable || text === t.done) continue;
      let fresh = text; // the line of one speaker keeps growing, and now and then its start is cut or its last words are rewritten
      if (t.done) { const tail = t.done.slice(-24), at = text.lastIndexOf(tail); fresh = text.startsWith(t.done) ? text.slice(t.done.length) : at >= 0 ? text.slice(at + tail.length) : ''; }
      fresh = fresh.trim(); t.done = text;
      const u = userFor(who, s); if (u && fresh && s.pilot) await handle(s, u, fresh, 'voice'); else if (!u && byCode && fresh) await tryCode(s, who, fresh, 'voice');
    }
    return undefined;
  }

  /** A new call, made in the bridge's own Google account. One at a time: each is a tab that goes through Meet's "new meeting" page. */
  async function newCall() {
    if (making) throw new Error('קישור אחר נוצר ממש עכשיו. אפשר לנסות שוב בעוד רגע');
    if (!ready() || !browser.running()) throw new Error('גוגל לא מחובר כרגע, ולכן אי אפשר ליצור שיחה. אפשר ליצור אותה ב-Google Meet ולהדביק כאן את הקישור');
    making = true; let code = '';
    try {
      const room = makeRoom({ browser, url: newUrl, me: me(), log });
      try { await room.start(); for (let i = 0; i < 60 && !code; i++) { await new Promise((r) => { setTimeout(r, linkEvery); }); const st = await room.state(); code = codeOf(`meet.google.com${st.path || ''}`); if (!code && st.lobby && i % 6 === 2) await room.join(); } } finally { await room.stop().catch(() => {}); }
    } finally { making = false; }
    if (!code) throw new Error('לא הצלחתי ליצור שיחה חדשה. אפשר ליצור אותה ב-Google Meet ולהדביק כאן את הקישור');
    return code;
  }
  const forHow = (min) => (min < 60 ? `${min} דקות` : min < 120 ? 'שעה' : min < 1440 ? `${Math.round(min / 60)} שעות` : min < 2880 ? 'יום' : `${Math.round(min / 1440)} ימים`);
  /** The mail that tells a person they were let in: the link of their call, and their code. It goes to the address on the list and nowhere else. */
  function send(u) {
    const room = u.room || settings.room;
    if (!mail || !mailReady()) throw new Error('תיבת המייל של הגשר לא מוגדרת, ולכן אי אפשר לשלוח'); if (!u.email) throw new Error('אין למשתמש הזה כתובת מייל'); if (!room) throw new Error('עוד אין קישור לשלוח'); if (over(u)) throw new Error('תוקף הקוד של המשתמש הזה פג. "קוד חדש" מתחיל אותו מחדש');
    let text = `שלום ${u.name},\n\nאושר לך דפדפן דרך Google Meet.\nהקישור שלך:\nhttps://meet.google.com/${room}\n`;
    if (settings.code) text += `\nקוד ההפעלה שלך: ${u.code}\n${u.span && !u.until ? `הקוד טוב ל${forHow(u.span)}, מהרגע שכותבים אותו בפעם הראשונה.\n` : ''}${u.until ? `הקוד בתוקף עד ${clock(u.until)}.\n` : ''}${u.once ? 'הקוד טוב לכניסה אחת.\n' : ''}נכנסים לקישור, וכותבים את הקוד בצ'אט של השיחה.\n`;
    else text += '\nנכנסים לקישור, והדפדפן מוצג על המסך.\n';
    text += '\nאם הדפדפן לא מופיע אחרי חצי דקה, עונים למייל הזה במילה אחת: דפדפן\n';
    db.run('UPDATE meet_users SET sent=? WHERE id=?', Date.now(), u.id); if (u.room) wanted.set(u.id, Date.now() + WANT);
    Promise.resolve().then(() => mail({ to: u.email, subject: 'הדפדפן שלך', text: `${text}\nקותיס מערכות תקשורת`, refs: [] })).catch((e) => { db.run('UPDATE meet_users SET sent=0 WHERE id=?', u.id); tryAt.set(`s${u.id}`, Date.now() + 600_000); log('error', `המייל עם הקישור לא נשלח: ${e.message}`); });
    log('info', `נשלחו במייל קישור וקוד: ${u.name}`);
  }
  /** With automatic links on, nobody pastes anything: each person who is let in gets a call of their own, and the link and the code go to their mail. */
  function auto() {
    const now = Date.now(), list = users().filter((u) => u.on_ && !over(u));
    if (mail && mailReady()) for (const u of list) if (u.email && u.room && !u.sent && now >= (tryAt.get(`s${u.id}`) || 0)) { try { send(u); } catch (e) { tryAt.set(`s${u.id}`, now + 600_000); log('error', e.message); } }
    const u = !making && ready() && browser.running() && list.find((x) => !x.room && now >= (tryAt.get(x.id) || 0)); if (!u) return;
    newCall().then((code) => { tryAt.delete(u.id); fails.delete(u.id); if (!users().some((x) => x.id === u.id && !x.room)) return; db.run('UPDATE meet_users SET room=?, sent=0 WHERE id=?', code, u.id); log('info', `נוצר קישור אישי עבור ${u.name}`); },
      (e) => { const n = (fails.get(u.id) || 0) + 1; fails.set(u.id, n); tryAt.set(u.id, Date.now() + Math.min(1_800_000, 60_000 * 2 ** (n - 1))); if (n === 1) log('error', `לא נוצר קישור עבור ${u.name}: ${e.message}`); });
  }

  async function watch() {
    if (!browser.running()) up = 0; else up ||= Date.now(); // the Chat side takes the first tab of a Chrome that has just started; the calls open only after it has
    const want = settings.on && !stopped && ready() && up && Date.now() - up >= calm ? rooms() : new Map();
    for (const code of [...sessions.keys()]) if (!want.has(code)) await drop(code);
    for (const [code, owner] of want) {
      if (sessions.has(code)) { sessions.get(code).owner = owner; continue; }
      const room = makeRoom({ browser, url: urlOf(code), me: me(), log });
      const s = { code, owner, room, pilot: null, user: null, rest: false, primed: false, seen: new Set(), cap: new Map(), granted: new Map(), asked: new Set(), here: new Map(), tries: new Map(), people: [], state: 'joining', next: 0, fails: 0, lastKnown: 0 };
      try { await room.start(); sessions.set(code, s); } catch (e) { log('error', `השיחה ${code} לא נפתחה: ${e.message}`); }
    }
    if (settings.on && settings.auto && !stopped && up && Date.now() - up >= calm) auto();
  }
  async function turn() {
    if (busy) return; busy = true;
    try { for (const s of [...sessions.values()]) await step(s).catch((e) => { if (!/סגור|נסגר/.test(e.message)) log('error', e.message); }); } finally { busy = false; }
  }

  const clean = (s) => ({ ...s, key: undefined });
  const hosts = (v) => { const lines = (Array.isArray(v) ? v : String(v || '').split(/[\n,;]+/)).map((x) => String(x).trim()).filter(Boolean), bad = lines.find((x) => !hostOf(x)); if (bad) throw new Error(`כתובת לא תקינה: ${bad}`); return [...new Set(lines.map(hostOf))].slice(0, 300); };
  const wordsOf = (v) => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\n,;]+/)).map((x) => String(x).replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 500);
  const api = {
    'GET meet': () => (probe(), { settings: clean(settings), profiles: profiles(), lists: lists(), filter: filterOk, mail: !!mail && !!mailReady(), making, users: users(), available: browser.available(), ready: ready() && browser.running(), problem, strangers: [...strangers].filter(([, at]) => Date.now() - at < 600_000).map(([name]) => name).reverse(),
      calls: [...rooms()].map(([code, owner]) => { const s = sessions.get(code); return { code, owner, state: s?.state || 'off', people: s?.people || [], user: s?.user?.name || '' }; }) }),
    'POST meet/settings': (b) => {
      const s = { ...settings };
      if ('on' in b) s.on = !!b.on;
      if ('room' in b) { s.room = codeOf(b.room); if (String(b.room).trim() && !s.room) throw new Error('זה לא קישור של Google Meet. הוא נראה כך: meet.google.com/abc-defg-hij'); }
      if ('view' in b) s.view = b.view === 'wide' ? 'wide' : 'phone';
      if ('ask' in b) s.ask = b.ask === 'list' ? 'list' : 'all';
      if ('auto' in b) s.auto = !!b.auto;
      if ('code' in b) { s.code = !!b.code; if (s.code) for (const u of users()) if (!u.code) db.run('UPDATE meet_users SET code=? WHERE id=?', newCode(), u.id); if (s.code && !settings.code) db.run('UPDATE meet_users SET sent=0'); } // codes have just come into use: everyone is told theirs
      if ('allow' in b) s.allow = hosts(b.allow);
      if ('sites' in b) { const out = {}; for (const line of String(b.sites).split('\n').map((x) => x.trim()).filter(Boolean)) { const [name, ...rest] = line.split('='), url = addressOf(rest.join('=').trim()); if (!name.trim() || !url) throw new Error(`שורה לא תקינה: ${line}. כותבים כך: שם = כתובת`); out[name.trim()] = url; } s.sites = out; }
      if ('search' in b) { const u = String(b.search || '').trim(); if (u && !/^https:\/\/[^\s]+[=/]$/.test(u)) throw new Error('כתובת החיפוש צריכה להתחיל ב-https ולהסתיים ב-='); s.search = u || DEFAULTS.search; }
      settings = s; db.set('meet', s); return clean(s);
    },
    'POST meet/user': (b) => {
      const name = String(b.name || '').replace(/\s+/g, ' ').trim().slice(0, 80), phone = digits(b.phone), room = codeOf(b.room), view = b.view === 'wide' ? 'wide' : b.view === 'phone' ? 'phone' : '';
      if (!name) throw new Error('צריך לכתוב את השם, כפי שהוא מופיע ב-Google Meet'); if (String(b.phone || '').trim() && !/^\d{9,15}$/.test(phone)) throw new Error('מספר הטלפון לא תקין'); if (String(b.room || '').trim() && !room) throw new Error('זה לא קישור של Google Meet');
      const twin = users().find((u) => norm(u.name) === norm(name) && u.id !== Number(b.id)); if (twin) throw new Error('כבר יש משתמש בשם הזה');
      const old = users().find((u) => u.id === Number(b.id)), given = String(b.code ?? '').replace(/\D/g, ''), email = 'email' in b ? String(b.email || '').trim().toLowerCase() : old?.email || '', profile = 'profile' in b ? Number(b.profile) || 0 : old?.profile || 0;
      if (!profiles().some((x) => x.id === profile)) throw new Error('הפרופיל לא נמצא');
      if (email && !/^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) throw new Error('כתובת המייל לא תקינה'); if (email && users().some((u) => u.email === email && u.id !== Number(b.id))) throw new Error('המייל הזה כבר שייך למשתמש אחר');
      if (b.code && b.code !== 'new' && !/^\d{4,8}$/.test(given)) throw new Error('קוד הפעלה הוא 4 עד 8 ספרות'); if (given && users().some((u) => u.code === given && u.id !== Number(b.id))) throw new Error('הקוד הזה כבר שייך למשתמש אחר');
      const code = b.code === 'new' ? newCode() : given || old?.code || newCode();
      const span = 'span' in b ? Math.min(525_600, Math.max(0, Math.round(Number(b.span) || 0))) : old?.span || 0, once = 'once' in b ? (b.once ? 1 : 0) : old?.once || 0, fresh = !old || code !== old.code || span !== old.span || once !== old.once; // a new code or new terms start from the beginning
      if (b.id) db.run('UPDATE meet_users SET name=?, phone=?, room=?, view=?, on_=?, code=?, span=?, once=?, until=?, spent=?, email=?, profile=?, sent=? WHERE id=?', name, phone, room, view, b.on === false ? 0 : 1, code, span, once, fresh ? 0 : old.until, fresh ? 0 : old.spent, email, profile, old && room === (old.room || '') && email === (old.email || '') && !(settings.code && code !== old.code) ? old.sent || 0 : 0, Number(b.id)); // a new link, a new address or a new code is news for the person: it is sent again
      else db.run('INSERT INTO meet_users(name, phone, room, view, on_, at, code, span, once, email, profile) VALUES(?,?,?,?,1,?,?,?,?,?,?)', name, phone, room, view, Date.now(), code, span, once, email, profile);
      strangers.delete(name); return { users: users() };
    },
    /** A call of the person's own, made in the bridge's Google account, so that their browser is theirs alone. */
    'POST meet/user/room': async (b) => {
      const u = users().find((x) => x.id === Number(b.id)); if (!u) throw new Error('המשתמש לא נמצא');
      const code = await newCall(); db.run('UPDATE meet_users SET room=?, sent=0 WHERE id=?', code, u.id); log('info', `נוצרה שיחה אישית עבור ${u.name}`); return { users: users() };
    },
    /** The shared call, made by the bridge itself instead of being pasted. */
    'POST meet/room/new': async () => { const code = await newCall(); settings = { ...settings, room: code }; db.set('meet', settings); log('info', 'נוצר קישור משותף חדש'); return clean(settings); },
    /** The link and the code, to the person's mail, now. */
    'POST meet/user/send': (b) => { const u = users().find((x) => x.id === Number(b.id)); if (!u) throw new Error('המשתמש לא נמצא'); if (Date.now() - (u.sent || 0) < 60_000) throw new Error('נשלח ממש עכשיו. אפשר לשלוח שוב בעוד דקה'); send(u); return { users: users() }; },
    /** A profile says what a person may see: adult content off, only certain sites, block lists, words that are not searched. Number 0 is the general one. */
    'POST meet/profile': (b) => {
      const fresh = !('id' in b), id = Number(b.id) || 0, st = { ...settings, profiles: [...(settings.profiles || [])] };
      const cur = fresh ? { id: Math.max(0, ...st.profiles.map((x) => x.id)) + 1, name: '', adult: true, only: [], lists: [], words: [] } : id ? st.profiles.find((x) => x.id === id) : general();
      if (!cur) throw new Error('הפרופיל לא נמצא'); const pr = { ...cur };
      if (pr.id && (fresh || 'name' in b)) { pr.name = String(b.name || '').replace(/\s+/g, ' ').trim().slice(0, 40); if (!pr.name) throw new Error('צריך לתת שם לפרופיל'); if (profiles().some((x) => x.id !== pr.id && x.name === pr.name)) throw new Error('כבר יש פרופיל בשם הזה'); }
      if ('adult' in b) pr.adult = !!b.adult; if ('only' in b) pr.only = hosts(b.only); if ('words' in b) pr.words = wordsOf(b.words);
      if ('lists' in b) { const known = new Set(lists().map((l) => l.id)); pr.lists = [...new Set((Array.isArray(b.lists) ? b.lists : []).map(Number))].filter((x) => known.has(x)); }
      if (!pr.id) { st.adult = pr.adult; st.allow = pr.only; st.lists = pr.lists; st.words = pr.words; } else if (fresh) { if (st.profiles.length >= 30) throw new Error('יש כבר 30 פרופילים'); st.profiles.push(pr); } else st.profiles = st.profiles.map((x) => (x.id === pr.id ? pr : x));
      settings = st; db.set('meet', st); return pr;
    },
    'POST meet/profile/remove': (b) => { const id = Number(b.id); if (!id) throw new Error('את הפרופיל הכללי אי אפשר להסיר'); settings = { ...settings, profiles: (settings.profiles || []).filter((x) => x.id !== id) }; db.set('meet', settings); db.run('UPDATE meet_users SET profile=0 WHERE profile=?', id); return {}; },
    /** A block list: made with a name, and filled with sites, a piece at a time (a big file comes in several requests). */
    'POST meet/list': (b) => {
      let id = Number(b.id) || 0; const name = String(b.name || '').replace(/\s+/g, ' ').trim().slice(0, 60), all = lists();
      if (!id) { if (!name) throw new Error('צריך לתת שם לרשימה'); if (all.some((l) => l.name === name)) throw new Error('כבר יש רשימה בשם הזה'); if (all.length >= 50) throw new Error('יש כבר 50 רשימות'); id = Number(db.run('INSERT INTO meet_lists(name, at) VALUES(?,?)', name, Date.now()).lastInsertRowid); }
      else { if (!all.some((l) => l.id === id)) throw new Error('הרשימה לא נמצאה'); if (name) db.run('UPDATE meet_lists SET name=? WHERE id=?', name, id); }
      const found = parseList(b.text), had = db.one('SELECT COUNT(*) AS n FROM meet_block WHERE list=?', id).n; if (had + found.length > 2_000_000) throw new Error('הרשימה גדולה מדי');
      if (found.length) { db.run('BEGIN'); try { for (const h of found) db.run('INSERT OR IGNORE INTO meet_block(list, host) VALUES(?,?)', id, h); db.run('COMMIT'); } catch (e) { db.run('ROLLBACK'); throw e; } }
      return { id, read: found.length, count: db.one('SELECT COUNT(*) AS n FROM meet_block WHERE list=?', id).n };
    },
    'POST meet/list/remove': (b) => {
      const id = Number(b.id), without = (x) => (x || []).filter((n) => n !== id); db.run('DELETE FROM meet_block WHERE list=?', id); db.run('DELETE FROM meet_lists WHERE id=?', id);
      settings = { ...settings, lists: without(settings.lists), profiles: (settings.profiles || []).map((x) => ({ ...x, lists: without(x.lists) })) }; db.set('meet', settings); return {};
    },
    'POST meet/user/remove': (b) => { db.run('DELETE FROM meet_users WHERE id=?', Number(b.id)); return { users: users() }; },
  };

  return {
    api, users, sessions, watch, turn, browser, newCall,
    settings: () => settings,
    /**
     * A mail from the address of someone on the list, whose subject or first line is the word "דפדפן": the answer, to that
     * same address, is the link of their call and a code for one entry. Answering only the listed address is what makes
     * it safe: whoever forges the sender gets nothing back.
     */
    mailed(m) {
      try {
        if (!mail || !settings.on || !m?.from || m.auto) return false; const first = String(m.text || '').split('\n').map((x) => x.trim()).find(Boolean) || '';
        if (!WORD.test(String(m.subject || '').replace(/^(?:re|fwd?|תשובה|השב)\s*:\s*/i, '').trim()) && !WORD.test(first)) return false;
        const u = users().find((x) => x.on_ && x.email && x.email === m.from); if (!u) return false;
        const room = u.room || settings.room, last = mailedAt.get(m.from) || 0; if (!room || Date.now() - last < 60_000) return true; mailedAt.set(m.from, Date.now()); // one answer a minute: two machines that answer each other must not go on for ever
        let text = `שלום ${u.name},\n\nהדפדפן מחכה לך בשיחה:\nhttps://meet.google.com/${room}\n`;
        if (over(u)) text = `שלום ${u.name},\n\nתוקף ההרשאה שלך לדפדפן פג.\n`;
        else if (settings.code) { const c = newCode(); passes.set(c, { id: u.id, until: Date.now() + passFor }); text += `\nקוד ההפעלה שלך: ${c}\nהקוד טוב לכניסה אחת, ב-${Math.round(passFor / 60_000)} הדקות הקרובות. כותבים אותו בצ'אט של השיחה.\n`; }
        if (u.room && !over(u)) wanted.set(u.id, Date.now() + WANT);
        Promise.resolve(mail({ to: m.from, subject: 'הדפדפן שלך', text: `${text}\nקותיס מערכות תקשורת`, refs: m.id ? [m.id] : [] })).catch((e) => log('error', `המייל עם הקוד לא נשלח: ${e.message}`)); log('info', `נשלח במייל קישור לדפדפן: ${u.name}`); return true;
      } catch { return false; }
    },
    /** A private WhatsApp message that is just the word "דפדפן", from the phone of someone on the list: the answer is the link of their call. */
    heard(m) {
      try {
        const text = m?.raw?.message?.conversation || m?.raw?.message?.extendedTextMessage?.text || ''; if (!tell || !settings.on || m.isGroup || m.fromMe || !WORD.test(text.trim())) return false;
        const phones = (m.ids || []).filter((x) => /@s\.whatsapp\.net$/.test(x)).map((x) => x.split('@')[0].split(':')[0]), u = users().find((x) => x.on_ && x.phone && phones.includes(x.phone)), code = u && (u.room || settings.room); if (!code) return false;
        if (u.room) { wanted.set(u.id, Date.now() + WANT); passed.set(u.id, Date.now() + WANT); }
        Promise.resolve(tell(m, `הדפדפן מחכה לך בשיחה:\nhttps://meet.google.com/${code}\nנכנסים, והמסך מוצג. כותבים או אומרים מה לעשות.`)).catch((e) => log('error', e.message)); return true;
      } catch { return false; }
    },
    start() { if (timer) return; timer = setInterval(() => { turn(); }, every); timer.unref(); watcher = setInterval(() => { watch().catch((e) => log('error', e.message)); }, watchEvery); watcher.unref(); },
    async stop() { stopped = true; clearInterval(timer); clearInterval(watcher); timer = null; for (let i = 0; busy && i < 50; i++) await new Promise((r) => { setTimeout(r, 100); }); for (const code of [...sessions.keys()]) await drop(code); },
  };
}
