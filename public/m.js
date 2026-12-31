// The messages screen: the chats of the bridge, what was said in each, and a place to write.
// Everything a person wrote is put on the page as text, never as markup.
const $ = (s) => document.querySelector(s);
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) { if (v == null || v === false) continue; if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k in n) n[k] = v; else n.setAttribute(k, v); }
  n.append(...kids.flat().filter((x) => x != null && x !== false)); return n;
}
let toastTimer;
function toast(text, bad) { const t = $('#toast'); t.textContent = text; t.className = bad ? 'bad' : ''; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 8000 : 3000); }
async function api(path, body) {
  let r; // a phone that just woke has no line for a moment: a question is asked again, but what was sent is never sent twice
  for (let i = 0; ; i++) { try { r = await fetch(`/api/${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}); break; } catch { if (body || i >= 2) throw new Error('אין חיבור לגשר'); await new Promise((d) => { setTimeout(d, 700 * (i + 1)); }); } }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { login(j.setup); throw new Error('צריך להיכנס'); }
  if (!r.ok) throw new Error(j.error || 'שגיאה'); return j;
}
const act = (fn) => async (e) => { try { await fn(e); } catch (x) { if (x.message !== 'צריך להיכנס') toast(x.message, true); } };
const hour = (ms) => new Date(ms).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
const dayOf = (ms) => { const d = new Date(ms), t = new Date(); if (d.toDateString() === t.toDateString()) return 'היום'; t.setDate(t.getDate() - 1); if (d.toDateString() === t.toDateString()) return 'אתמול'; return d.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }); };
const short = (ms) => (ms ? (new Date(ms).toDateString() === new Date().toDateString() ? hour(ms) : dayOf(ms)) : '');
const sizeOf = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
const EMOJI = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

let chats = [], me = '', now = '', list = [], reply = null, editing = null, heard = '', picked = [], openFor = 0, loaded = false, signedOut = false, pushKey = '', belled = false, pinned = true, box = '', relay = false; // pinned: the reader is at the newest message, so the screen stays there as pictures load

/** Words with links that can be pressed and *bold* shown as bold. */
function rich(text) {
  const out = [];
  for (const part of String(text || '').split(/(https?:\/\/[^\s<>"']+|\*[^*\n]+\*)/g)) {
    if (/^https?:\/\//.test(part)) out.push(el('a', { href: part, target: '_blank', rel: 'noopener noreferrer' }, part));
    else if (/^\*[^*\n]+\*$/.test(part)) out.push(el('b', {}, part.slice(1, -1)));
    else if (part) out.push(part);
  }
  return out;
}
function media(m) {
  const f = m.file; if (!f) return null;
  if (!f.here) return el('div', { className: 'q' }, `📎 ${f.name || 'קובץ'} (כבר לא שמור כאן)`);
  const src = `/api/app/file?id=${m.id}`;
  if (f.shown && f.mime.startsWith('image/')) return el('a', { href: src, target: '_blank', rel: 'noopener' }, el('img', { src, alt: f.name || 'תמונה', onload: toEnd }));
  if (f.shown && f.mime.startsWith('video/')) return el('video', { src, controls: true, preload: 'metadata', playsInline: true, onloadedmetadata: toEnd });
  if (f.shown && f.mime.startsWith('audio/')) return el('audio', { src, controls: true, preload: 'none' });
  return el('a', { className: 'filelink', href: src, download: f.name || 'file' }, `📎 ${f.name || 'קובץ'} · ${sizeOf(f.size || 0)}`);
}
function toEnd() { if (pinned) { const f = $('#feed'); f.scrollTop = f.scrollHeight; } }
function bubble(m, group) {
  const open = openFor === m.id;
  const b = el('button', { type: 'button', className: `msg${m.mine ? ' mine' : ''}`, 'aria-expanded': String(open), onclick: (e) => { if (e.target.closest('a,video,audio')) return; openFor = open ? 0 : m.id; draw(false); }, oncontextmenu: (e) => { if (e.target.closest('a,video,audio')) return; e.preventDefault(); if (!open) { openFor = m.id; draw(false); } } },
    !m.mine && group && m.author && el('div', { className: 'who' }, m.author),
    m.mine && m.author && m.author !== me && el('div', { className: 'who' }, m.author),
    m.quote && el('div', { className: 'q' }, m.quote.author ? `${m.quote.author}: ${m.quote.text}` : m.quote.text),
    media(m), m.text && el('div', { className: 'body', dir: 'auto' }, rich(m.text)),
    el('div', { className: 'meta' }, ...m.reacts.map((r) => el('span', { className: 're', title: r.name }, r.text)), m.edited && 'נערך', el('time', {}, hour(m.at))));
  if (!open) return [b];
  const age = Date.now() - m.at, own = m.mine && !now.startsWith('mail:') && !String(m.key).includes('#'); // WhatsApp lets a message be corrected for a quarter of an hour and taken back for two days
  return [b, el('div', { className: `acts${m.mine ? ' mine' : ''}` },
    el('div', { className: 'row' }, el('button', { type: 'button', className: 'txt', onclick: () => { reply = m; editing = null; openFor = 0; draw(false); showReply(); $('#text').focus(); } }, 'ציטוט'),
    own && !m.file && age < 15 * 60_000 && el('button', { type: 'button', className: 'txt', onclick: () => { editing = m; reply = null; openFor = 0; draw(false); showReply(); $('#text').value = m.text; grow(); $('#text').focus(); } }, 'עריכה'),
    own && age < 48 * 3_600_000 && el('button', { type: 'button', className: 'txt del', onclick: () => { openFor = 0; draw(false); const close = sheet('למחוק את ההודעה אצל כולם?', el('button', { type: 'button', className: 'send del', onclick: act(async () => { close(); await api('app/delete', { wa: now, key: m.key }); await load(); toast('ההודעה נמחקה'); }) }, 'מחיקה')); } }, 'מחיקה'),
    m.text && el('button', { type: 'button', className: 'txt', onclick: act(async () => { await navigator.clipboard.writeText(m.text); openFor = 0; draw(false); toast('הועתק'); }) }, 'העתקה')),
    el('div', { className: 'row' }, ...(now.startsWith('mail:') ? [] : EMOJI).map((x) => el('button', { type: 'button', 'aria-label': `תגובה ${x}`, onclick: act(async () => { openFor = 0; draw(false); await api('app/react', { wa: now, key: m.key, text: x }); }) }, x))))];
}
function showReply() { const r = $('#reply'); r.hidden = !reply && !editing; if (reply) r.firstElementChild.textContent = `בתגובה אל ${reply.mine ? 'עצמך' : reply.author || 'הודעה'}: ${reply.text || reply.file?.name || ''}`; if (editing) r.firstElementChild.textContent = `עריכת ההודעה: ${editing.text}`; $('#go').textContent = editing ? 'שמירה' : 'שליחה'; }
/** What is about to be sent with the words: files, or a recording that can be heard first. */
function showPicked() {
  const p = $('#picked'), voice = picked.length === 1 && picked[0].voice; p.hidden = !picked.length; if (heard) { URL.revokeObjectURL(heard); heard = ''; }
  p.replaceChildren(voice ? el('audio', { controls: true, src: (heard = URL.createObjectURL(picked[0])), 'aria-label': 'ההקלטה שלך' }) : el('span', {}, picked.map((f) => f.name).join(', ')), el('button', { type: 'button', className: 'icon', 'aria-label': voice ? 'מחיקת ההקלטה' : 'הסרת הקבצים', onclick: () => { picked = []; showPicked(); } }, voice ? '🗑' : '×'));
}
/** A small window over the screen. Returns what closes it. */
function sheet(title, ...kids) {
  const close = () => { document.removeEventListener('keydown', esc); veil.remove(); }, esc = (e) => { if (e.key === 'Escape') close(); };
  const veil = el('div', { className: 'veil', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, onclick: (e) => { if (e.target === veil) close(); } }, el('div', { className: 'login' }, el('b', {}, title), ...kids, el('button', { type: 'button', className: 'icon', onclick: () => close() }, 'סגירה')));
  document.addEventListener('keydown', esc); document.body.append(veil); return close;
}
window.kutisBack = () => { const v = [...document.querySelectorAll('.veil')].at(-1); v?.remove(); return !!v; }; // the phone app's Back key closes a small window first
/** A form whose button waits, with other words on it, until the bridge answers. */
const form = (label, waiting, fn, ...kids) => el('form', { className: 'in', onsubmit: act(async (e) => { e.preventDefault(); const b = e.target.querySelector('.send'); if (b.disabled) return; b.disabled = true; b.textContent = waiting; try { await fn(); } finally { b.disabled = false; b.textContent = label; } }) }, ...kids, el('button', { className: 'send' }, label));

function drawChats() {
  const q = $('#find').value.trim(), shown = chats.filter((c) => c.name.includes(q) || (c.mail || '').includes(q.toLowerCase())), unread = chats.reduce((n, c) => n + c.unread, 0);
  document.title = unread ? `(${unread}) סנכרון צאט וואטסאפ` : 'סנכרון צאט וואטסאפ'; navigator.setAppBadge?.(unread).catch(() => {});
  $('#chats').replaceChildren(...(shown.length ? shown.map((c) => el('button', { type: 'button', role: 'listitem', className: `chat${c.wa === now ? ' on' : ''}`, onclick: () => go(c.wa) },
    el('div', {}, el('b', { dir: 'auto' }, c.mail ? `✉️ ${c.name}` : c.name), el('span', { dir: 'auto' }, c.last || (c.mail ? c.mail : c.group ? 'קבוצה' : 'שיחה'))), el('time', {}, short(c.at)), c.unread > 0 && el('span', { className: 'dot', 'aria-label': `${c.unread} שלא נקראו` }, String(c.unread)))) : [el('p', { className: 'empty' }, chats.length ? 'אין שיחה בשם הזה' : loaded ? 'עוד אין שיחות. הן מופיעות כאן כשעוברת בהן הודעה.' : 'טוען…')]));
}
function draw(stick = true) {
  const feed = $('#feed'), c = chats.find((x) => x.wa === now), atEnd = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80, kids = [];
  $('#title').textContent = c ? (c.mail ? `✉️ ${c.name}` : c.name) : ''; $('#mailers').hidden = !c || !!c.mail; $('#rename').hidden = !c; $('#text').placeholder = c?.mail ? 'מייל' : 'הודעה'; $('#text').setAttribute('aria-label', c?.mail ? `מייל אל ${c.mail}` : 'הודעה');
  if (list.length >= 60 && list.length % 60 === 0) kids.push(el('button', { type: 'button', className: 'more', onclick: act(older) }, 'הודעות קודמות'));
  let day = '';
  for (const m of list) { const d = dayOf(m.at); if (d !== day) { day = d; kids.push(el('div', { className: 'day' }, d)); } kids.push(...bubble(m, c?.group)); }
  if (!list.length) kids.push(el('p', { className: 'empty' }, c?.mail ? `כאן יופיעו המיילים מול ${c.mail}. מה שתכתוב כאן יישלח לכתובת הזאת במייל.` : 'כאן יופיעו ההודעות של השיחה, מרגע שהמסך הזה הותקן.'));
  feed.replaceChildren(...kids); if (stick && atEnd) feed.scrollTop = feed.scrollHeight;
}
async function older() { const first = list[0], feed = $('#feed'), h = feed.scrollHeight; const more = await api(`app/messages?wa=${encodeURIComponent(now)}&at=${first.at}&id=${first.id}`); if (!more.length) { toast('אין הודעות קודמות'); return; } list = [...more, ...list]; draw(false); feed.scrollTop = feed.scrollHeight - h; }
async function load(first) {
  if (!now) return; const wa = now, rows = await api(`app/messages?wa=${encodeURIComponent(wa)}&limit=${Math.max(60, Math.ceil(list.length / 60) * 60)}`); if (wa !== now) return;
  const fresh = rows.at(-1)?.id !== list.at(-1)?.id; list = rows; if (first) pinned = true; draw(); if (first) $('#feed').scrollTop = $('#feed').scrollHeight;
  if ((first || fresh) && !document.hidden && chats.find((c) => c.wa === wa)?.unread) api('app/seen', { wa }).catch(() => {});
}
async function refresh() {
  const r = await api('app/chats'); chats = r.chats; me = r.me; pushKey = r.push; box = r.mail || ''; relay = !!r.relay; loaded = true;
  const s = $('#state'); s.hidden = r.ready; s.textContent = r.ready ? '' : 'הגשר לא מחובר כרגע לוואטסאפ או לגוגל. מה שתכתוב יישלח כשיתחבר.';
  drawChats(); if (!belled) { belled = true; bell().catch(() => {}); }
}
function go(wa, push = true) {
  now = wa || ''; list = []; reply = null; if (editing) $('#text').value = ''; editing = null; picked = []; openFor = 0; showReply(); showPicked();
  $('#app').className = now ? 'talk' : 'list'; if (push && decodeURIComponent(location.hash.slice(1)) !== now) history[now ? 'pushState' : 'replaceState'](null, '', now ? `#${encodeURIComponent(now)}` : '/m');
  drawChats(); draw(); if (now) load(true).catch((e) => toast(e.message, true));
}

/** A new chat by what is typed: a phone number or a mail address. The bridge checks it, opens what fits, and says what it opened. */
/** A Google Meet call from the open chat: asked first, because the link goes to everybody in it. */
function call() {
  const id = now; if (!id) return;
  const close = sheet('שיחת Meet', el('p', {}, 'נוצרת שיחת Google Meet חדשה, והקישור שלה נשלח לכל מי שבשיחה הזאת. זה לוקח עד חצי דקה.'), form('להתחיל שיחה', 'יוצר שיחה…', async () => {
    const r = await api('app/call', { wa: id }); close(); await load().catch(() => {});
    sheet('השיחה מוכנה', el('p', {}, 'הקישור נשלח לשיחה.'), el('a', { className: 'getapp', href: r.url, target: '_blank', rel: 'noopener' }, 'כניסה לשיחה'));
    if (window.KutisApp) location.href = r.url; // in the phone app the call opens at once, in Meet
  }));
}
function newChat() {
  const to = el('input', { id: 'nTo', dir: 'ltr', required: true, autocomplete: 'off', autocapitalize: 'none', inputMode: 'email', placeholder: '050-1234567 / name@example.com' });
  const said = (r) => (r.old ? 'השיחה הזאת כבר קיימת' : r.kind === 'phone' ? "למספר יש וואטסאפ. נפתח צ'אט חדש" : r.kind === 'mail' ? 'נפתחה קבוצה בוואטסאפ, ונשלח מייל ראשון לכתובת' : 'נפתחה שיחת מייל. כדי שתיפתח גם קבוצה בוואטסאפ, כותבים בהגדרות את המספר הרגיל שלך');
  const close = sheet("צ'אט חדש", form('פתיחה', 'בודק ופותח…', async () => {
    const v = to.value.trim(); if (v.includes('@') && !box) { close(); mailBox(async () => { const r = await api('app/new', { to: v }); await opened(r, () => {}); toast(said(r)); }); return; }
    const r = await api('app/new', { to: v }); await opened(r, close); toast(said(r));
  }, el('label', { htmlFor: 'nTo' }, 'מספר טלפון או כתובת מייל'), to),
    el('button', { type: 'button', className: 'link', onclick: act(async () => { close(); await newGroup(); }) }, 'חיבור קבוצת וואטסאפ קיימת')); to.focus();
}
async function opened(r, close) { close(); await refresh(); go(r.wa); }
/** Another name for the open chat. The bridge gives it to the WhatsApp group and to the space in Chat too. */
function rename() {
  const c = chats.find((x) => x.wa === now); if (!c) return;
  const name = el('input', { id: 'rName', maxLength: 80, required: true, autocomplete: 'off', value: c.name, dir: 'auto' });
  const close = sheet('שם השיחה', form('שמירה', 'שומר…', async () => { await api('app/rename', { wa: c.wa, name: name.value }); close(); await refresh(); draw(false); toast(c.mail ? 'השם נשמר' : c.group ? "השם עודכן, גם בוואטסאפ וגם בצ'אט" : "השם עודכן, גם בצ'אט"); }, el('label', { htmlFor: 'rName' }, 'שם'), name)); name.focus();
}
/** What is set once: the bridge's mailbox, and inside the phone app the finger at the door and the battery saver. */
function prefs() {
  const app = window.KutisApp, finger = app?.finger ? app.finger() : 0, kids = [];
  kids.push(box ? el('p', {}, 'תיבת המייל של הגשר: ', el('bdi', { dir: 'ltr' }, box)) : el('p', {}, 'תיבת המייל של הגשר עוד לא מוגדרת, ולכן המייל עוד לא עובד.'), box && !relay && el('p', {}, 'המספר הרגיל שלך עוד לא שמור, ולכן למייל חדש לא נפתחת קבוצה בוואטסאפ.'), el('button', { type: 'button', className: 'link', onclick: () => { close(); mailBox(); } }, box ? 'שינוי הגדרות המייל' : 'הגדרת המייל'));
  if (finger) { // 1: the phone has no finger saved yet, 2: off, 3: on
    const b = el('input', { type: 'checkbox', id: 'fg', checked: finger === 3, disabled: finger === 1, onchange: () => { b.disabled = true; app.setFinger(b.checked); } });
    window.kutisFinger = (on, why) => { b.disabled = false; b.checked = !!on; toast(why || (on ? 'מעכשיו האפליקציה נפתחת באצבע' : 'הכניסה באצבע כבויה'), !!why); };
    kids.push(el('label', { className: 'check' }, b, 'כניסה באצבע'), el('p', {}, finger === 1 ? 'בטלפון עוד לא שמורה אצבע. שומרים אצבע בהגדרות של הטלפון, חוזרים לכאן ומסמנים.' : 'בכל פתיחה האפליקציה מבקשת אצבע. מי שאין לו אצבע בהישג יד נכנס בקוד הנעילה של הטלפון, או בסיסמת הגשר.'));
  }
  if (app?.saver) {
    const b = el('input', { type: 'checkbox', id: 'sv', checked: !!app.saver(), onchange: () => { app.setSaver(b.checked); toast(b.checked ? 'חיסכון בסוללה פועל' : 'חיסכון בסוללה כבוי'); } });
    kids.push(el('label', { className: 'check' }, b, 'חיסכון בסוללה'), el('p', {}, 'עם החיסכון האפליקציה בודקת הודעות חדשות רק פעם ב-5 דקות, כך שהתראה יכולה להתעכב כמה דקות. בלי החיסכון היא מחוברת כל הזמן וההתראה מגיעה מיד.'));
  }
  const close = sheet('הגדרות', ...kids);
}
/** The bridge's own mailbox: without it no letter goes out or comes in. Google gives a password for this use alone, and the bridge tries it before it keeps it. */
function mailBox(then) {
  const user = el('input', { type: 'email', id: 'bUser', dir: 'ltr', required: true, autocomplete: 'off', autocapitalize: 'none', placeholder: 'name@gmail.com', value: box });
  const pass = el('input', { id: 'bPass', dir: 'ltr', required: !box, autocomplete: 'off', autocapitalize: 'none', spellcheck: false, placeholder: box ? 'ריק: בלי שינוי' : 'abcd efgh ijkl mnop' });
  const phone = el('input', { id: 'bPhone', dir: 'ltr', inputMode: 'tel', autocomplete: 'off', placeholder: '050-1234567' });
  const close = sheet('המייל של הגשר',
    el('p', {}, 'כדי לשלוח ולקבל מיילים הגשר צריך תיבת Gmail. כותבים כאן את הכתובת שלה, ואת "סיסמת האפליקציה" שגוגל נותן לה: 16 אותיות. זו לא הסיסמה הרגילה של Gmail.'),
    el('a', { href: 'https://myaccount.google.com/apppasswords', target: '_blank', rel: 'noopener', className: 'link' }, 'קבלת סיסמת אפליקציה מגוגל'),
    form('שמירה', 'בודק מול שרת המייל…', async () => {
      try { const r = await api('app/box', { user: user.value, pass: pass.value, phone: phone.value }); box = r.mail; relay = r.relay; } catch (e) { refresh().catch(() => {}); throw e; }
      close(); toast('נשמר. מעכשיו אפשר להתכתב במייל'); if (then) await then();
    }, el('label', { htmlFor: 'bUser' }, 'כתובת ה-Gmail של הגשר'), user, el('label', { htmlFor: 'bPass' }, 'סיסמת אפליקציה'), pass,
    !relay && el('label', { htmlFor: 'bPhone' }, 'המספר הרגיל שלך בוואטסאפ'), !relay && phone, !relay && el('p', {}, 'זה המספר שבטלפון שלך, לא המספר של הגשר. איתו נפתחת לכל מייל חדש גם קבוצה בוואטסאפ, ואתה מצורף אליה. בלי המספר ההתכתבות במייל היא רק במסך הזה.')));
  (box ? pass : user).focus();
}
/** A group the WhatsApp of the bridge is already in and is not connected yet, or a new one by its name. */
async function newGroup() {
  const { groups } = await api('app/groups'), name = el('input', { id: 'gName', maxLength: 100, required: true, autocomplete: 'off' });
  const close = sheet('קבוצת וואטסאפ',
    groups.length ? el('label', {}, 'קבוצות שעוד לא מחוברות') : null,
    groups.length ? el('div', { className: 'pick' }, groups.map((g) => el('button', { type: 'button', dir: 'auto', onclick: act(async (e) => { const b = e.currentTarget; if (b.disabled) return; b.disabled = true; try { await opened(await api('app/open', { group: g.id }), close); } finally { b.disabled = false; } }) }, g.name))) : null,
    form('פתיחת קבוצה חדשה', 'פותח…', async () => opened(await api('app/open', { newGroup: name.value }), close), el('label', { htmlFor: 'gName' }, 'קבוצה חדשה בשם'), name));
}
/** Who gets this chat by mail: a person with no WhatsApp and no Chat reads it there and writes to it by answering. */
async function mailers() {
  const wa = now, r = await api(`app/followers?wa=${encodeURIComponent(wa)}`);
  if (!r.box) { mailBox(() => mailers()); return; } // the mailbox first, and then straight back here
  const name = el('input', { id: 'fName', maxLength: 60, required: true, autocomplete: 'off' }), mail = el('input', { type: 'email', id: 'fMail', dir: 'ltr', required: true, autocomplete: 'off', placeholder: 'name@example.com' }), hist = el('input', { type: 'checkbox', id: 'fHist' });
  const close = sheet('מי מקבל את השיחה במייל',
    r.list.length ? el('div', { className: 'pick' }, r.list.map((f) => el('div', {}, el('span', { dir: 'auto' }, `${f.name} · ${f.email}`), el('button', { type: 'button', 'aria-label': `הסרת ${f.name}`, onclick: act(async () => { await api('app/unfollow', { wa, email: f.email }); close(); toast('הוסר'); await mailers(); }) }, 'הסרה')))) : el('p', {}, 'עוד אף אחד. מי שמצורף מקבל כל הודעה של השיחה למייל, וכדי לכתוב לשיחה הוא משיב למייל.'),
    form('צירוף', 'שולח מייל ראשון…', async () => { await api('app/follow', { wa, name: name.value, email: mail.value, history: hist.checked }); close(); toast('צורף, ונשלח אליו מייל ראשון'); },
      el('label', { htmlFor: 'fName' }, 'שם'), name, el('label', { htmlFor: 'fMail' }, 'כתובת מייל'), mail, el('label', { className: 'check' }, hist, 'לשלוח לו גם את ההודעות הקודמות'))); name.focus();
}
/* The browser offers to put the screen on the home screen as an app; the button shows only then. */
let offer = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); offer = e; $('#install').hidden = false; });
window.addEventListener('appinstalled', () => { offer = null; $('#install').hidden = true; toast('האפליקציה הותקנה'); });

/* ---------- writing ---------- */
async function upload(f) {
  let r; try { r = await fetch(`/api/app/upload?name=${encodeURIComponent(f.name)}&type=${encodeURIComponent(f.type || '')}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: f }); } catch { throw new Error('הקובץ לא עלה. אין חיבור לגשר'); }
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'הקובץ לא עלה'); return j.token;
}
async function send(files = picked, text = $('#text').value) {
  if (!now) return; if (!text.trim() && !files.length) return;
  const b = $('#go'); b.disabled = true;
  try {
    if (editing && files === picked) { if (text.trim() !== editing.text) await api('app/edit', { wa: now, key: editing.key, text }); editing = null; $('#text').value = ''; grow(); showReply(); await load(); return; }
    const marks = []; for (const f of files) { if (f.size > 64 * 1048576) throw new Error(`${f.name}: גדול מ-64MB`); marks.push(await upload(f)); }
    await api('app/send', { wa: now, text, files: marks, quote: reply?.key || '' });
    if (files === picked) { $('#text').value = ''; grow(); picked = []; showPicked(); } reply = null; showReply();
    pinned = true; await load(); $('#feed').scrollTop = $('#feed').scrollHeight; refresh().catch(() => {});
  } finally { b.disabled = false; }
}
const grow = () => { const t = $('#text'); t.style.height = 'auto'; t.style.height = `${Math.min(140, t.scrollHeight + 2)}px`; };
let recorder = null;
async function record() {
  const mic = $('#mic');
  if (recorder) { recorder.stop(); return; }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('הדפדפן הזה לא מאפשר להקליט');
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { throw new Error('צריך לאשר לדף להשתמש במיקרופון'); }
  const parts = [], wa = now; recorder = new MediaRecorder(stream);
  recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  recorder.onstop = act(async () => {
    const type = recorder.mimeType || 'audio/webm'; recorder = null; mic.classList.remove('rec'); mic.textContent = '🎤'; mic.setAttribute('aria-label', 'הקלטה'); stream.getTracks().forEach((t) => t.stop());
    const blob = new Blob(parts, { type }); if (blob.size < 800 || wa !== now) return;
    const f = new File([blob], `UserRecording.${type.includes('mp4') ? 'm4a' : 'webm'}`, { type: type.split(';')[0] }); f.voice = true; picked = [f]; showPicked(); // nothing leaves before it was heard
  });
  recorder.start(); mic.classList.add('rec'); mic.textContent = '⏹'; mic.setAttribute('aria-label', 'סיום ההקלטה');
}

/* ---------- being told about a new message ---------- */
const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
const keyBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
async function bell() {
  const b = $('#bell'); if (/ KutisApp\//.test(navigator.userAgent)) { b.hidden = true; return; } // the phone app shows the notifications itself
  if (!canPush() || !pushKey) { b.hidden = false; b.textContent = 'התראות'; b.onclick = () => toast(window.isSecureContext ? 'הדפדפן הזה לא תומך בהתראות' : 'התראות פועלות רק בכתובת מאובטחת שהדפדפן סומך עליה', true); return; }
  let reg, sub; try { reg = await navigator.serviceWorker.register('/sw.js'); sub = await reg.pushManager.getSubscription(); } catch { b.hidden = false; b.textContent = 'התראות'; b.onclick = () => toast('הדפדפן הזה לא מאפשר התראות לדף הזה', true); return; }
  b.hidden = false; b.textContent = sub ? 'התראות פועלות' : 'הפעלת התראות';
  if (sub) api('app/push', sub.toJSON()).catch(() => {}); // the bridge may have forgotten this phone
  b.onclick = act(async () => {
    if (sub) { if (!confirm('לכבות את ההתראות בטלפון הזה?')) return; await api('app/push/remove', { endpoint: sub.endpoint }); await sub.unsubscribe(); toast('ההתראות כובו'); return bell(); }
    if (!matchMedia('(display-mode: standalone)').matches && /iPhone|iPad/.test(navigator.userAgent)) throw new Error('באייפון מוסיפים קודם את הדף למסך הבית, ומפעילים התראות מתוכו');
    if (await Notification.requestPermission() !== 'granted') throw new Error('ההתראות חסומות לדף הזה. אפשר להתיר אותן בהגדרות הדפדפן');
    const made = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(pushKey) }); await api('app/push', made.toJSON()); toast('מעכשיו תגיע התראה על כל הודעה חדשה'); return bell();
  });
}

function login(setup) {
  if (signedOut) return; signedOut = true;
  if (setup) { location.href = '/'; return; }
  const p = el('input', { type: 'password', autocomplete: 'current-password', id: 'pw', 'aria-label': 'סיסמת הגשר', oninput: () => { no.hidden = true; } }), no = el('p', { className: 'no', role: 'alert', hidden: true });
  document.body.replaceChildren(el('form', { className: 'login', onsubmit: async (e) => { e.preventDefault(); try { const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: p.value }) }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'שגיאה'); location.reload(); } catch (x) { no.textContent = x instanceof TypeError ? 'אין חיבור לגשר' : x.message; no.hidden = false; p.select(); } } },
    el('img', { className: 'logo', src: 'logo.webp', alt: 'KUTIS', width: 720, height: 331 }), el('b', {}, 'סנכרון צאט וואטסאפ'), el('label', { htmlFor: 'pw' }, 'סיסמת הגשר'), p, no, el('button', { className: 'send' }, 'כניסה'), el('small', {}, 'קותיס מערכות תקשורת')));
  document.body.style.display = 'grid'; p.focus();
  // a phone that opened the screen in its browser is offered the app, when the bridge has one
  if (/Android/i.test(navigator.userAgent) && !/ KutisApp\//.test(navigator.userAgent) && !matchMedia('(display-mode: standalone)').matches) fetch('/health').then((r) => r.json()).then((h) => { if (h.app) document.querySelector('form.login small').before(el('a', { href: '/app.apk', className: 'getapp' }, 'הורדת האפליקציה לאנדרואיד')); }).catch(() => {});
}

$('#find').oninput = drawChats;
$('#new').onclick = newChat;
$('#rename').onclick = rename;
$('#call').onclick = call;
$('#prefs').onclick = prefs;
$('#mailers').onclick = act(mailers);
$('#install').onclick = act(async () => { if (!offer) return; const o = offer; offer = null; $('#install').hidden = true; o.prompt(); await o.userChoice; });
$('#feed').onscroll = () => { const f = $('#feed'); pinned = f.scrollHeight - f.scrollTop - f.clientHeight < 80; };
$('#back').onclick = () => go('');
$('#write').onsubmit = act(async (e) => { e.preventDefault(); await send(); });
$('#text').oninput = grow;
$('#text').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(min-width:721px)').matches) { e.preventDefault(); $('#write').requestSubmit(); } };
$('#clip').onclick = () => $('#file').click();
$('#file').onchange = () => { picked = [...$('#file').files].slice(0, 10); $('#file').value = ''; showPicked(); };
$('#mic').onclick = act(record);
$('#reply button').onclick = () => { reply = null; if (editing) { editing = null; $('#text').value = ''; grow(); } showReply(); };
window.onpopstate = () => go(decodeURIComponent(location.hash.slice(1)), false);
navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.wa) go(e.data.wa); });
// a chat that stood open while the screen was away counts as read once the screen is looked at again
document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh().then(() => { if (now && chats.find((c) => c.wa === now)?.unread) api('app/seen', { wa: now }).catch(() => {}); }).catch(() => {}); load().catch(() => {}); } });

let timer;
function follow() {
  const changed = (wa) => { clearTimeout(timer); timer = setTimeout(() => { refresh().catch(() => {}); if (!wa || wa === now) load().catch(() => {}); }, 150); };
  if (!window.EventSource) { setInterval(() => changed(''), 5000); return; }
  const es = new EventSource('/api/app/events'); es.onmessage = (e) => { try { changed(JSON.parse(e.data).wa); } catch { changed(''); } };
  es.onerror = () => { if (es.readyState === EventSource.CLOSED) setTimeout(follow, 5000); };
  setInterval(() => { if (!document.hidden) changed(''); }, 60_000); // in case a line was missed while the connection was down
}
/* The first look at the bridge. Without a line the screen says so, keeps asking, and comes up by itself when the line is back. */
(async () => {
  for (;;) {
    try { await refresh(); break; } catch { if (signedOut) return; const s = $('#state'); s.hidden = false; s.textContent = 'אין כרגע חיבור לגשר. מנסה שוב…'; drawChats(); await new Promise((d) => { setTimeout(d, 3000); }); }
  }
  go(decodeURIComponent(location.hash.slice(1)), false); follow();
})();
window.addEventListener('online', () => { refresh().catch(() => {}); load().catch(() => {}); });
