import { meetView } from './meet.js';

const $ = (s) => document.querySelector(s), main = $('#main');
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) { if (v == null || v === false) continue; if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k in n && k !== 'list') n[k] = v; else n.setAttribute(k, v); }
  n.append(...kids.flat().filter((x) => x != null && x !== false)); return n;
}
let toastTimer;
function toast(text, isBad) { const t = $('#toast'); t.textContent = text; t.className = isBad ? 'bad' : ''; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, isBad ? 9000 : 3500); }
async function api(path, body) {
  let r; try { r = await fetch(`/api/${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}); } catch { throw new Error('הגשר לא פועל. צריך להפעיל אותו שוב במחשב.'); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== 'login') { login(j.setup); throw new Error('צריך להיכנס'); }
  if (!r.ok) throw new Error(j.error || 'שגיאה'); return j;
}
const act = (fn) => async (e) => { const b = e?.currentTarget; if (b?.tagName === 'BUTTON') b.disabled = true; try { await fn(e); } catch (x) { toast(x.message, true); } finally { if (b?.tagName === 'BUTTON') b.disabled = false; } };
const btn = (label, fn, cls = '') => el('button', { className: `btn ${cls}`, type: 'button', onclick: act(fn) }, label);
/** What of an export goes in: which days, which writers, written messages or files. A file that carries the name of another chat is asked about first. */
const choose = (first) => new Promise((done) => {
  const veil = el('div', { className: 'veil', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'pickTitle' }), iso = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const close = (r) => { document.removeEventListener('keydown', esc); veil.remove(); done(r); }, esc = (e) => { if (e.key === 'Escape') close({ go: false, file: veil.dataset.file }); };
  const show = (j) => {
    veil.dataset.file = j.file;
    const from = el('input', { type: 'date', id: 'pickFrom', value: iso(j.from), min: iso(j.from), max: iso(j.to) }), to = el('input', { type: 'date', id: 'pickTo', value: iso(j.to), min: iso(j.from), max: iso(j.to) });
    const text = el('input', { type: 'checkbox', checked: true }), files = el('input', { type: 'checkbox', checked: true }), who = j.authors.map(() => el('input', { type: 'checkbox', checked: true }));
    const per = j.authors.map((_, i) => j.rows.filter((r) => r[1] === i).length), total = el('b', { 'aria-live': 'polite' });
    const pick = () => ({ from: from.value ? new Date(`${from.value}T00:00:00`).getTime() : 0, to: to.value ? new Date(`${to.value}T23:59:59.999`).getTime() : 8e15, authors: j.authors.filter((_, i) => who[i].checked), text: text.checked, files: files.checked });
    const go = btn(j.other ? 'כן, להכניס לכאן' : 'ייבוא', () => close({ go: true, file: j.file, pick: pick(), name: j.name }), 'primary');
    const count = () => { const p = pick(), n = j.rows.filter((r) => r[0] >= p.from && r[0] <= p.to && who[r[1]].checked && (r[2] ? p.files : p.text)).length; total.textContent = n ? `ייכנסו ${n} הודעות` : 'לפי הבחירה הזאת לא תיכנס אף הודעה'; go.disabled = !n; };
    const all = (on) => { for (const w of who) w.checked = on; count(); };
    veil.replaceChildren(el('div', { className: 'card', oninput: count },
      el('h2', { id: 'pickTitle' }, `ייבוא אל "${j.name}"`),
      j.other && el('div', { className: 'note', role: 'alert' }, el('b', {}, 'הקובץ הזה נראה של שיחה אחרת'), el('p', {}, `לפי השם שלו זה ייצוא של "${j.other}", ולא של "${j.name}". האם להכניס אותו לכאן?`),
        j.match && el('div', { className: 'row' }, btn(`לא, להכניס אל "${j.match.name}"`, async () => show(await api('chats/aim', { file: j.file, wa: j.match.wa }))))),
      el('p', { className: 'hint' }, [`בקובץ ${j.count} הודעות חדשות${j.media ? `, מהן ${j.media} עם קובץ` : ''}, מ-${day(j.from)} עד ${day(j.to)}.`, j.known && `${j.known} הודעות כבר נמצאות במרחב ולא ייכנסו שוב.`, j.older && `${j.older} הודעות ישנות יותר לא ייכנסו.`].filter(Boolean).join(' ')),
      el('div', { className: 'row' }, el('label', { className: 'grow', htmlFor: 'pickFrom' }, el('b', {}, 'מתאריך'), from), el('label', { className: 'grow', htmlFor: 'pickTo' }, el('b', {}, 'עד תאריך'), to)),
      el('p', {}, el('b', {}, 'מה להכניס')), el('label', { className: 'tick' }, text, 'הודעות כתובות'), el('label', { className: 'tick' }, files, 'קבצים: תמונות, סרטונים, הקלטות ומסמכים'),
      el('p', {}, el('b', {}, 'של מי'), j.authors.length > 3 && el('span', { className: 'hint' }, el('button', { className: 'btn small', type: 'button', onclick: () => all(true) }, 'כולם'), ' ', el('button', { className: 'btn small', type: 'button', onclick: () => all(false) }, 'אף אחד'))),
      el('div', { className: 'people' }, j.authors.map((a, i) => el('label', { className: 'tick' }, who[i], `${a} (${per[i]})`))),
      el('p', {}, total),
      el('div', { className: 'row' }, go, btn(j.other ? 'לא, לבטל' : 'ביטול', () => close({ go: false, file: j.file })))));
    count(); go.focus();
  };
  document.addEventListener('keydown', esc); document.body.append(veil); show(first);
});
const link = (href, text) => el('a', { href, target: '_blank', rel: 'noopener' }, text);
const when = (ms) => (ms ? new Date(ms).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const day = (ms) => new Date(ms).toLocaleDateString('he-IL');
const flip = (checked, label, fn) => { const i = el('input', { type: 'checkbox', checked, onchange: async () => { try { await fn(i.checked); } catch (e) { i.checked = !i.checked; toast(e.message, true); } } }); i.setAttribute('aria-label', label); return el('label', { className: 'switch' }, i, el('i')); };
async function pickFile(input) { const f = input.files[0]; if (!f) throw new Error('צריך לבחור קובץ'); if (f.size > 100000) throw new Error('הקובץ גדול מדי'); return f.text(); }

let state, view = 'home', drawn = '';
const VIEWS = { home: 'חיבור', chats: 'שיחות', meet: 'דפדפן', settings: 'הגדרות', log: 'יומן' };

function chrome() {
  $('#nav').replaceChildren(...Object.entries(VIEWS).map(([k, t]) => el('button', { className: k === view ? 'on' : '', onclick: () => { view = k; drawn = ''; chrome(); draw(); } }, t)));
  const m = $('#master'); m.hidden = !state?.google.connected; if (m.hidden) return;
  const i = m.querySelector('input'); i.checked = state.settings.active; m.querySelector('span').textContent = state.settings.active ? 'הסנכרון פועל' : 'הסנכרון כבוי';
  i.onchange = act(async () => { state.settings = await api('settings', { active: i.checked }); chrome(); });
}

/* ---------- connections ---------- */
function waCard() {
  const w = state.wa, tag = { open: ['ok', 'מחובר'], qr: ['', 'ממתין לסריקה'], connecting: ['', 'מתחבר…'], off: ['', 'לא מחובר'] }[w.state];
  const out = [el('div', { className: 'cardhead' }, el('h2', {}, 'וואטסאפ'), el('span', { className: `tag ${tag[0]}` }, tag[1]))];
  if (w.detail) out.push(el('p', { className: 'note' }, w.detail));
  if (w.state === 'open' && (state.past || state.pastSaved)) out.push(el('p', { className: 'note' }, state.past ? `מעביר הודעות קודמות לצ'אט. נשארו ${state.past}.` : `הטלפון שולח את ההודעות הקודמות. הגיעו עד עכשיו ${state.pastSaved}.`));
  if (w.state === 'open') out.push(el('p', {}, 'מספר: ', el('bdi', { dir: 'ltr' }, `+${w.me}`)), el('div', { className: 'row' }, btn("ייבוא כל הצ'אטים", async () => { if (confirm("הטלפון שולח את כל הצ'אטים רק מיד אחרי סריקה. עכשיו יופיע כאן קוד, וצריך לסרוק אותו שוב מהטלפון.\nלכל צ'אט ייפתח מרחב, עם ההודעות, התמונות וההקלטות. להמשיך?")) { await api('wa/import', {}); await refresh(true); } }, 'primary'), btn('ניתוק', async () => { if (confirm('לנתק את הוואטסאפ מהגשר? כדי לחזור צריך לסרוק שוב.')) { await api('wa/logout', {}); await refresh(true); } })));
  else if (w.state === 'qr') out.push(el('p', {}, 'בטלפון: הגדרות, מכשירים מקושרים, קישור מכשיר.'), el('img', { className: 'qr', src: w.qr, alt: 'קוד לסריקה' }));
  else if (w.state === 'off') out.push(el('p', {}, 'מחברים את המספר בסריקה, כמו וואטסאפ ווב.'), el('div', { className: 'row' }, btn('הצגת קוד לסריקה', async () => { await api('wa/connect', {}); await refresh(true); }, 'primary')), el('p', { className: 'hint' }, 'זה חיבור לא רשמי של וואטסאפ. בשימוש חריג וואטסאפ יכולה לחסום מספר.'));
  return el('section', { className: 'card' }, out);
}
function googleCard() {
  const g = state.google, ok = g.connected && !g.expired, mine = g.mode === 'browser';
  const out = [el('div', { className: 'cardhead' }, el('h2', {}, "גוגל צ'אט"), el('span', { className: `tag ${ok ? 'ok' : g.expired ? 'bad' : ''}` }, ok ? 'מחובר' : g.expired ? 'צריך להתחבר שוב' : 'לא מחובר'))];
  if (g.detail) out.push(el('p', { className: 'note' }, g.detail));
  const swap = (mode, label) => btn(label, async () => { await api('google/mode', { mode }); await refresh(true); }, 'small');
  if (mine) {
    if (g.signingIn) out.push(el('p', {}, 'נפתח חלון של גוגל. נכנסים בו לחשבון, מחכים שהצ\'אט ייפתח ולוחצים כאן:'), el('div', { className: 'row' }, g.screen && el('a', { className: 'btn primary', href: 'screen.html', target: '_blank' }, 'מעבר לחלון של גוגל'), btn('סיימתי להתחבר', async () => { await api('google/signin-done', {}); toast('בודק את החיבור…'); }, g.screen ? '' : 'primary')), el('p', { className: 'hint' }, 'הסיסמה נכתבת בחלון של גוגל. הגשר לא מחובר אליו בזמן ההתחברות.'));
    else if (g.starting) out.push(el('p', {}, 'בודק את החיבור לגוגל…'));
    else if (ok) out.push(el('p', {}, 'חשבון: ', el('bdi', { dir: 'ltr' }, g.account.email)), el('div', { className: 'row' }, btn('ניתוק', async () => { if (confirm('לנתק את גוגל מהגשר? ההתחברות תימחק מהמחשב.')) { await api('google/disconnect', {}); await refresh(true); } })));
    else out.push(el('p', {}, 'מתחברים עם כל חשבון גוגל, גם ‎@gmail.com. הגשר עובד מול דף הצ\'אט בדפדפן נפרד שרץ ברקע.'), el('div', { className: 'row' }, btn('התחברות לגוגל', async () => { toast('פותח…'); await api('google/signin', {}); await refresh(true); }, 'primary')), el('p', { className: 'hint' }, 'זה חיבור לא רשמי. גוגל עלולה להגביל חשבון שפועל כך, ושינוי בדף שלה עלול לעצור את הגשר עד עדכון. מומלץ חשבון נפרד.'));
    if (!g.signingIn && !g.starting) out.push(el('p', { className: 'swap' }, 'יש חשבון Workspace? ', swap('official', 'מעבר לחיבור הרשמי')));
    return el('section', { className: 'card' }, out);
  }
  const signIn = async () => { const { url } = await api('google/start', {}); if (state.local) location.href = url; else { window.open(url, '_blank', 'noopener'); $('#paste').hidden = false; } };
  const paste = el('div', { id: 'paste', hidden: true }, el('p', {}, 'אחרי האישור בגוגל ייפתח דף שלא נטען. מעתיקים את הכתובת שלו ומדביקים כאן:'), el('div', { className: 'row' }, el('input', { id: 'back', dir: 'ltr', className: 'grow', 'aria-label': 'הכתובת מגוגל', placeholder: 'http://127.0.0.1:4720/?state=…' }), btn('סיום', async () => { await api('google/finish', { url: $('#back').value }); toast('גוגל מחובר'); await refresh(true); }, 'primary')));
  if (ok) out.push(el('p', {}, 'חשבון: ', el('bdi', { dir: 'ltr' }, g.account.email)), el('div', { className: 'row' }, btn('ניתוק', async () => { if (confirm('לנתק את גוגל מהגשר?')) { await api('google/disconnect', {}); await refresh(true); } })));
  else if (g.client) out.push(el('p', {}, 'קובץ החיבור נשמר. נשאר להיכנס עם חשבון ה-Workspace ולסמן את כל ההרשאות.'), el('div', { className: 'row' }, btn('התחברות לגוגל', signIn, 'primary'), btn('החלפת קובץ', () => { $('#steps').hidden = false; })), paste);
  if (!ok) out.push(steps(!!g.client));
  if (g.browser) out.push(el('p', { className: 'swap' }, 'אין Workspace? ', swap('browser', 'מעבר לחיבור עם חשבון רגיל')));
  return el('section', { className: 'card' }, out);
}
function steps(hidden) {
  const file = el('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'קובץ החיבור מגוגל' });
  return el('div', { id: 'steps', hidden },
    el('p', {}, 'פעם אחת בלבד, עם חשבון Workspace:'),
    el('ol', {},
      el('li', {}, link('https://console.cloud.google.com/projectcreate', 'פותחים פרויקט חדש בגוגל')),
      el('li', {}, link('https://console.cloud.google.com/apis/library/chat.googleapis.com', "מפעילים את Google Chat API"), ' בלחיצה על Enable'),
      el('li', {}, link('https://console.cloud.google.com/apis/api/chat.googleapis.com/hangouts-chat', 'ממלאים את Configuration'), ': שם, תיאור וכתובת תמונה, למשל ', el('code', { dir: 'ltr' }, 'https://developers.google.com/static/workspace/chat/images/quickstart-app-avatar.png'), '. מכבים את Interactive features ושומרים.'),
      el('li', {}, link('https://console.cloud.google.com/auth/overview', 'מגדירים את מסך ההרשאה'), ' ובוחרים Internal'),
      el('li', {}, link('https://console.cloud.google.com/auth/clients/create', 'יוצרים לקוח'), ' מסוג Desktop app ולוחצים Download JSON'),
      el('li', {}, 'מעלים כאן את הקובץ:', el('div', { className: 'row' }, file, btn('שמירה', async () => { await api('google/client', { text: await pickFile(file) }); toast('הקובץ נשמר'); await refresh(true); }, 'primary')))));
}
function home() {
  const s = state;
  return [
    el('h1', {}, "וואטסאפ וגוגל צ'אט, הודעה מול הודעה"),
    el('p', { className: 'lead' }, "כל שיחה וקבוצה בוואטסאפ מקבלת מרחב משלה בצ'אט כשמגיעה בה הודעה חדשה. קבוצה שמצרפים אותך אליה נפתחת מיד. מה שכותבים במרחב נשלח לוואטסאפ, עם שם הכותב."),
    s.problem && el('div', { className: 'alert' }, s.problem),
    el('div', { className: 'pair' }, waCard(), googleCard()),
    el('section', { className: 'card counts' }, el('div', {}, el('b', {}, String(s.today.wa2gc || 0)), el('span', {}, "עברו היום לצ'אט")), el('div', {}, el('b', {}, String(s.today.gc2wa || 0)), el('span', {}, 'עברו היום לוואטסאפ')), el('div', {}, el('b', {}, String(s.waiting)), el('span', {}, 'ממתינות')), el('div', {}, el('b', {}, String(s.chats)), el('span', {}, 'מרחבים פתוחים'))),
  ];
}

/* ---------- chats ---------- */
const mailOpen = new Set();
async function chats() {
  let list = await api('chats'); const box = el('section', { className: 'card list' });
  /** The people who follow one chat by mail: who they are, adding one, sending what was written before. */
  const byMail = (c) => {
    const again = async () => { list = await api('chats'); fill(); };
    if (!state.mail) return el('div', { className: 'sub' }, el('p', {}, 'כדי לצרף אנשים במייל, קודם מגדירים את תיבת המייל של הגשר.'), btn('להגדרות', () => { view = 'settings'; drawn = ''; chrome(); draw(); }, 'small'));
    const name = el('input', { placeholder: 'שם', 'aria-label': `שם של מי שמצטרף אל ${c.name}` }), mail = el('input', { type: 'email', dir: 'ltr', placeholder: 'name@example.com', 'aria-label': `כתובת מייל לצירוף אל ${c.name}` }), old = el('input', { type: 'checkbox', id: `old-${c.wa}` });
    return el('div', { className: 'sub' },
      el('p', { className: 'hint' }, 'מי שמצורף מקבל במייל כל הודעה של השיחה, בשרשור אחד. כשהוא משיב למייל, התשובה נכתבת בוואטסאפ ובצ\'אט עם השם שלו.'),
      ...c.mail.map((m) => el('div', { className: 'who' }, el('div', {}, el('b', {}, m.name), el('span', { className: 'hint', dir: 'ltr' }, m.email)),
        c.open && btn('שליחת ההודעות הקודמות', async () => { if (!confirm(`לשלוח אל ${m.name} את כל ההודעות שכבר נמצאות בשיחה "${c.name}", מייל אחרי מייל?\nמה שכבר נשלח כך לא יישלח שוב.`)) return; await api('chats/mail/history', { wa: c.wa, email: m.email }); toast('ההודעות הקודמות נשלחות עכשיו, לפי הסדר'); }, 'small'),
        btn('הסרה', async () => { if (!confirm(`להפסיק לשלוח אל ${m.name} את ההודעות של "${c.name}"?`)) return; await api('chats/mail/remove', { wa: c.wa, email: m.email }); await again(); }, 'small'))),
      el('div', { className: 'row' }, el('div', { className: 'grow' }, name), el('div', { className: 'grow' }, mail), btn('צירוף', async () => { await api('chats/mail', { wa: c.wa, name: name.value, email: mail.value, history: old.checked }); toast(old.checked ? 'צורף. ההודעות הקודמות נשלחות אליו עכשיו' : 'צורף, ונשלח אליו מייל פתיחה'); await again(); }, 'primary')),
      c.open && el('label', { className: 'check', htmlFor: old.id }, old, ' לשלוח לו גם את ההודעות שכבר נכתבו, אחת אחרי השנייה'));
  };
  const phone = el('input', { dir: 'ltr', type: 'tel', placeholder: '050-0000000', 'aria-label': 'מספר טלפון' }), name = el('input', { placeholder: 'שם (לא חובה)', 'aria-label': 'שם' }), groups = el('select', { 'aria-label': 'קבוצה' }, el('option', { value: '' }, 'בחירת קבוצה'));
  const fresh = el('input', { placeholder: 'שם של קבוצה חדשה', 'aria-label': 'שם של קבוצה חדשה', maxLength: 80 });
  const opened = async (b) => { const r = b.reopen ? await api('chats/reopen', { wa: b.reopen }) : await api('chats/open', b); toast(`נפתח מרחב: ${r.name}`); drawn = ''; draw(); };
  const search = el('input', { type: 'search', placeholder: 'חיפוש שיחה', 'aria-label': 'חיפוש שיחה', oninput: () => fill() });
  const target = el('select', { 'aria-label': 'השיחה שאליה מייבאים' }, el('option', { value: '' }, 'בחירת שיחה או קבוצה'), ...list.filter((c) => c.uri).map((c) => el('option', { value: c.wa }, `${c.name} (${c.is_group ? 'קבוצה' : 'שיחה פרטית'})`)));
  const bring = (c, kind = 'small', label = 'ייבוא מקובץ') => { // c: a chat, or a function that gives the chat that is chosen now
    const chat = () => (typeof c === 'function' ? c() : c), file = el('input', { type: 'file', accept: '.zip,.txt', hidden: true, 'aria-label': 'קובץ ייצוא של השיחה' });
    const b = btn(label, () => { if (!chat()) throw new Error('קודם בוחרים שיחה או קבוצה'); file.click(); }, kind);
    file.onchange = async () => {
      const f = file.files[0], c = chat(); if (!f || !c) return; b.disabled = true; b.textContent = 'קורא את הקובץ…';
      try {
        let r; try { r = await fetch(`/api/chats/export?wa=${encodeURIComponent(c.wa)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-export-name': encodeURIComponent(f.name) }, body: f }); } catch { throw new Error('הקובץ לא עלה. צריך לנסות שוב'); }
        const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'הקובץ לא עלה');
        const a = j.count ? await choose(j) : { go: false, file: j.file }, { count } = await api('chats/import', { file: a.file, go: a.go, pick: a.pick });
        toast(a.go ? `${count} הודעות עוברות עכשיו אל "${a.name}"` : j.count ? 'הייבוא בוטל' : 'כל ההודעות מהקובץ כבר במרחב');
      } catch (e) { toast(e.message, true); } finally { b.disabled = false; b.textContent = label; file.value = ''; }
    };
    return [b, file];
  };
  const fill = () => {
    const shown = list.filter((c) => c.name.includes(search.value.trim()));
    box.replaceChildren(...(shown.length ? shown.flatMap((c) => [el('div', { className: `item${mailOpen.has(c.wa) ? ' open' : ''}` },
      el('div', {}, el('b', {}, c.name), el('span', { className: 'hint' }, [c.is_group ? 'קבוצה' : 'שיחה פרטית', when(c.last_at), c.waiting && `${c.waiting} ממתינות`].filter(Boolean).join(' · '))),
      c.uri && el('a', { className: 'btn small', href: c.uri, target: '_blank', rel: 'noopener' }, "פתיחה בצ'אט"),
      c.uri && btn('מרחב חדש', async () => { if (confirm(`לפתוח מרחב חדש לשיחה "${c.name}"?\nההודעות יועתקו אליו. המרחב הנוכחי יישאר בצ'אט, אבל לא יהיה מחובר יותר.`)) await opened({ reopen: c.wa }); }, 'small'),
      ...(c.uri ? bring(c) : []),
      el('button', { className: 'btn small', type: 'button', 'aria-expanded': String(mailOpen.has(c.wa)), onclick: () => { if (!mailOpen.delete(c.wa)) mailOpen.add(c.wa); fill(); } }, c.mail.length ? `מייל (${c.mail.length})` : 'מייל'),
      flip(!!c.on_, `סנכרון ${c.name}`, (on) => api('chats/toggle', { wa: c.wa, on }))), ...(mailOpen.has(c.wa) ? [byMail(c)] : [])]) : [el('p', { className: 'empty' }, list.length ? 'אין שיחה בשם הזה' : 'עוד אין שיחות. הן מופיעות כאן כשמגיעה הודעה חדשה.')]));
  };
  fill();
  if (state.wa.state === 'open') api('groups').then((g) => { if (g.length) return groups.append(...g.map((x) => el('option', { value: x.id }, `${x.name} (${x.size})`))); groups.firstChild.textContent = 'אין עוד קבוצות: כל הקבוצות של המספר כבר פתוחות'; groups.disabled = true; return undefined; }).catch((e) => toast(e.message, true));
  return [el('h1', {}, 'שיחות'), el('p', { className: 'lead' }, 'כיבוי שיחה עוצר אותה בשני הכיוונים. מה שנכתב בזמן שהיא כבויה לא יעבור אחר כך.'),
    el('section', { className: 'card' }, el('h2', {}, 'פתיחת מרחב בלי לחכות להודעה'),
      el('div', { className: 'row' }, el('div', { className: 'grow' }, phone), el('div', { className: 'grow' }, name), btn('פתיחה', () => opened({ phone: phone.value, name: name.value }), 'primary')),
      el('div', { className: 'row' }, el('div', { className: 'grow' }, groups), btn('פתיחה', () => { if (!groups.value) throw new Error('צריך לבחור קבוצה'); return opened({ group: groups.value }); }, 'primary')),
      el('div', { className: 'row' }, el('div', { className: 'grow' }, fresh), btn('פתיחת קבוצה חדשה', () => { if (!fresh.value.trim()) throw new Error('צריך לכתוב שם לקבוצה'); return opened({ newGroup: fresh.value }); }, 'primary')),
      el('p', { className: 'hint' }, 'השורה הראשונה פותחת שיחה עם מספר. השנייה פותחת מרחב לקבוצה שהמספר של הגשר כבר חבר בה. השלישית פותחת קבוצה חדשה בוואטסאפ בשם שכותבים, יחד עם המספר הרגיל שלך (זה ששמור בהגדרות), ומרחב באותו שם בצ\'אט.'),
      el('p', { className: 'hint' }, "למרחב שנפתח מגרסה 1.6.0 אפשר לצרף גם אנשים מחוץ לארגון, כמו כתובות gmail. לשיחה ותיקה לוחצים \"מרחב חדש\"."),
      el('p', { className: 'hint' }, "קבוצה חדשה שמצרפים אליה את המספר בוואטסאפ נפתחת לבד. אפשר גם לפתוח בגוגל צ'אט מרחב חדש ששמו מספר טלפון ולכתוב בו, וההודעה תישלח למספר הזה.")),
    el('section', { className: 'card' }, el('h2', {}, 'ייבוא היסטוריה לשיחה או לקבוצה'), el('p', {}, 'מספר שצורף לקבוצה לא מקבל את מה שנכתב בה קודם. מביאים את זה מטלפון שההודעות נמצאות בו:'),
      el('ol', {}, el('li', {}, 'פותחים בו את השיחה או הקבוצה, ובתפריט בוחרים "ייצוא צ\'אט" ואז "כולל מדיה".'), el('li', {}, 'שומרים את הקובץ (ZIP), או שולחים אותו במייל למחשב.'), el('li', {}, 'בוחרים כאן את השיחה, לוחצים "בחירת קובץ וייבוא" ובוחרים אותו. לפני שמשהו עובר מוצג סיכום, ורק אחרי אישור ההודעות נכנסות למרחב.')),
      el('div', { className: 'row' }, el('div', { className: 'grow' }, target), ...bring(() => list.find((c) => c.wa === target.value), 'primary', 'בחירת קובץ וייבוא')),
      el('p', { className: 'hint' }, 'אותו ייבוא נמצא גם בכפתור "ייבוא מקובץ" ליד כל שיחה ברשימה למטה.')),
    list.length > 8 && el('div', { className: 'field' }, search), box];
}

/* ---------- settings ---------- */
function settings() {
  const s = state.settings, g = state.google, mine = g.mode === 'browser';
  const save = async (b, say) => { state.settings = await api('settings', b); if (say) toast('נשמר'); };
  const line = (key, title, hint) => el('div', { className: 'setting' }, el('div', {}, el('b', {}, title), el('span', { className: 'hint' }, hint)), flip(s[key], title, (v) => save({ [key]: v })));
  const my = el('input', { value: s.myName, id: 'my' }), mem = el('textarea', { value: s.members.join('\n'), rows: 3, dir: 'ltr', id: 'mem' }), robot = el('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'מפתח האפליקציה' });
  const rel = el('input', { value: s.relayPhone ? `0${s.relayPhone}`.replace(/^0972/, '0').replace(/^0(?=[1-9]\d{9,}$)/, '+') : '', id: 'mine', type: 'tel', dir: 'ltr', placeholder: '050-0000000' });
  return [el('h1', {}, 'הגדרות'),
    el('section', { className: 'card' }, line('groups', 'קבוצות', 'להעביר הודעות מקבוצות'), line('privateChats', 'שיחות פרטיות', 'להעביר גם שיחות של אדם מול אדם'), line('namesInPrivate', 'שם הכותב גם בשיחה פרטית', 'כבוי: אנשים שכותבים איתך בפרטי יקבלו את ההודעה בלי השם שלך מעליה'), line('history', 'הודעות קודמות', "כששיחה נפתחת בצ'אט, להביא אליה את ההודעות הקודמות מוואטסאפ, עם התאריך")),
    el('section', { className: 'card' },
      el('label', { className: 'field', htmlFor: 'my' }, el('b', {}, 'השם שלי'), el('span', { className: 'hint' }, 'מופיע מעל הודעות שכתבת. ריק: השם מוואטסאפ או מגוגל.'), my),
      mine ? el('p', { className: 'hint' }, "כדי להוסיף אנשים למרחב, פותחים אותו בגוגל צ'אט ומוסיפים אותם שם. הם יראו את השיחה ויוכלו לענות בשם המספר שלך.") : el('label', { className: 'field', htmlFor: 'mem' }, el('b', {}, 'מי עוד יהיה בכל מרחב'), el('span', { className: 'hint' }, 'כתובת בכל שורה, גם ‎@gmail.com. הם יראו את כל השיחות ויוכלו לענות בשם המספר שלך. חל על מרחבים שייפתחו מעכשיו.'), mem),
      btn('שמירה', () => save({ myName: my.value, ...(mine ? {} : { members: mem.value }) }, true), 'primary')),
    el('section', { className: 'card' }, el('h2', {}, 'לענות מהטלפון הרגיל שלי'), el('p', {}, 'לכל מי שכותב למספר שמחובר לגשר נפתחת קבוצת וואטסאפ, ובה גם המספר הרגיל שלך. מה שכותבים בקבוצה נשלח לאותו אדם מהמספר שמחובר לגשר.'),
      el('label', { className: 'field', htmlFor: 'mine' }, el('b', {}, 'המספר הרגיל שלי'), rel), el('div', { className: 'row' }, btn('שמירת המספר', () => save({ relayPhone: rel.value, ...(rel.value ? {} : { relay: false }) }, true), 'primary')),
      line('relay', 'לפתוח קבוצות', 'קבוצה נפתחת כשמגיעה הודעה חדשה, לכל היותר אחת בדקה ו-30 ביום'), line('relayGroups', 'גם לקבוצות', 'לפתוח כך גם לקבוצות שהמספר של הגשר חבר בהן'),
      line('chatGroups', "קבוצה למרחב שאני פותח בצ'אט", "פותחים מרחב חדש בגוגל צ'אט וכותבים בו, ונפתחת לו קבוצה בוואטסאפ באותו שם. פועל אחרי ששומרים את המספר הרגיל"),
      el('p', { className: 'hint' }, 'לפני שמדליקים, שומרים בטלפון הרגיל את המספר של הגשר באנשי הקשר. אחרת וואטסאפ עלולה לא לצרף אותך, ואז יישלח אליך קישור הצטרפות. פתיחה של הרבה קבוצות מעלה את הסיכוי שהמספר של הגשר ייחסם. כל מי שתצרף לקבוצה כזאת יוכל לענות בשם המספר.')),
    mailbox(), phoneApp(),
    el('section', { className: 'card' }, el('h2', {}, 'תיוג אנשים'), el('p', {}, "כותבים @ ואחריו את השם כפי שהוא מופיע בשיחה, למשל ‎@דנה כהן. אפשר גם שם פרטי, אם יש רק אחד כזה."), el('ul', {}, el('li', {}, "מהצ'אט: מתייג משתתף בקבוצת הוואטסאפ, גם לפי מספר טלפון."), el('li', {}, "מוואטסאפ: מתייג בצ'אט מי שכבר כתב באותו מרחב."), el('li', {}, 'ממייל: תשובה עם @ ושם מתייגת בוואטסאפ ובצ\'אט באותה דרך.'), el('li', {}, 'מי שמצורף במייל ומתייגים אותו בשם שנרשם לו, מקבל את ההודעה עם סימון שתייגו אותו.'))),
    !mine && el('section', { className: 'card' }, el('div', { className: 'cardhead' }, el('h2', {}, 'התראות לחשבון המחובר עצמו'), g.robot && el('span', { className: 'tag ok' }, 'פעיל')),
      el('p', {}, "גוגל לא מתריעה על הודעות שהחשבון שלך שולח, והגשר כותב בשמו. מי שמקבל את ההודעות בחשבון אחר יקבל התראות כרגיל. כדי לקבל התראות גם בחשבון המחובר, מעלים מפתח JSON של Service account מאותו פרויקט, וההודעות יגיעו מהאפליקציה."),
      el('p', { className: 'hint' }, 'חל על מרחבים חדשים שאין בהם משתתפים מחוץ לארגון.'),
      el('div', { className: 'row' }, robot, btn('העלאת מפתח', async () => { await api('google/robot', { text: await pickFile(robot) }); toast('המפתח נשמר'); await refresh(true); }), g.robot && btn('הסרה', async () => { await api('google/robot', { text: '' }); await refresh(true); })))];
}
/** The Android app of the messages screen: its owner builds it for the address of this bridge, and uploads it here so a phone can fetch it. */
function phoneApp() {
  const a = state.phoneApp, file = el('input', { type: 'file', accept: '.apk,application/vnd.android.package-archive', 'aria-label': 'קובץ האפליקציה (APK)' });
  const up = async () => {
    const f = file.files[0]; if (!f) throw new Error('צריך לבחור קובץ');
    let r; try { r = await fetch('/api/phoneapp', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: f }); } catch { throw new Error('הקובץ לא עלה. צריך לנסות שוב'); }
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'הקובץ לא עלה'); toast('האפליקציה נשמרה'); await refresh(true);
  };
  return el('section', { className: 'card' }, el('div', { className: 'cardhead' }, el('h2', {}, 'אפליקציה לטלפון (אנדרואיד)'), a && el('span', { className: 'tag ok' }, 'מוכנה להורדה')),
    el('p', {}, 'קובץ ההתקנה של מסך ההודעות. אחרי שמעלים אותו לכאן, מורידים אותו בטלפון מהקישור שבמסך הכניסה של מסך ההודעות, או מהכתובת של המסך עם ‎/app.apk במקום ‎/m.'),
    a && el('p', { className: 'hint' }, `הקובץ שנמצא כאן: ${Math.max(1, Math.round(a.size / 1024))}KB, מ-${when(a.at)}. `, link('/app.apk', 'הורדה')),
    el('div', { className: 'row' }, file, btn(a ? 'החלפת הקובץ' : 'העלאה', up, 'primary'), a && btn('הסרה', async () => { if (!confirm('להסיר את קובץ האפליקציה מהגשר?\nמי שכבר התקין אותה ימשיך להשתמש בה, אבל היא תיפתח עם שורת כתובת.')) return; await api('phoneapp/remove', {}); await refresh(true); })),
    el('p', { className: 'hint' }, 'הקובץ נבנה לכתובת של הגשר הזה. איך בונים אותו כתוב ב-README, תחת "אפליקציית אנדרואיד".'));
}
/** The mailbox the bridge writes from and reads answers in. The password goes straight from this form to the bridge and is never shown again. */
function mailbox() {
  const m = state.mail, v = (k, d) => (m ? m[k] : d);
  const user = el('input', { type: 'email', dir: 'ltr', id: 'mb-user', value: v('user', ''), autocomplete: 'off', placeholder: 'bridge@example.com' }), pass = el('input', { type: 'password', dir: 'ltr', id: 'mb-pass', autocomplete: 'new-password', placeholder: m ? 'ריק: הסיסמה השמורה נשארת' : '' }), name = el('input', { id: 'mb-name', value: v('name', '') });
  const sh = el('input', { dir: 'ltr', id: 'mb-sh', value: v('smtpHost', 'smtp.gmail.com') }), sp = el('input', { dir: 'ltr', id: 'mb-sp', inputMode: 'numeric', value: v('smtpPort', 465) }), ih = el('input', { dir: 'ltr', id: 'mb-ih', value: v('imapHost', 'imap.gmail.com') }), ip = el('input', { dir: 'ltr', id: 'mb-ip', inputMode: 'numeric', value: v('imapPort', 993) });
  const field = (input, title, hint) => el('label', { className: 'field', htmlFor: input.id }, el('b', {}, title), hint && el('span', { className: 'hint' }, hint), input);
  return el('section', { className: 'card' }, el('div', { className: 'cardhead' }, el('h2', {}, 'מייל: תיבת הדואר של הגשר'), m && el('span', { className: `tag ${m.problem ? 'bad' : 'ok'}` }, m.problem ? 'יש בעיה' : 'מחובר')),
    el('p', {}, 'מהתיבה הזאת הגשר שולח את ההודעות למי שצירפת לשיחה במייל, ואליה מגיעות התשובות שלהם. את האנשים עצמם מצרפים במסך "שיחות", בכפתור "מייל" שליד כל שיחה.'),
    m?.problem && el('p', { className: 'warn' }, m.problem),
    field(user, 'כתובת המייל'), field(pass, 'סיסמת אפליקציה', 'בגוגל זו לא הסיסמה הרגילה: בחשבון גוגל, תחת אבטחה, מדליקים אימות דו־שלבי ואז יוצרים "סיסמה לאפליקציה" (16 אותיות).'), field(name, 'השם שיופיע לשולח', 'ריק: שם השיחה'),
    el('p', { className: 'hint' }, link('https://myaccount.google.com/apppasswords', 'יצירת סיסמה לאפליקציה בגוגל'), ' · בתיבת Gmail צריך גם ש-IMAP יהיה מופעל (הגדרות, העברה ו-POP/IMAP).'),
    el('details', {}, el('summary', {}, 'תיבה שאינה של גוגל'), el('div', { className: 'pair' }, field(sh, 'שרת שליחה (SMTP)'), field(sp, 'פורט'), field(ih, 'שרת קריאה (IMAP)'), field(ip, 'פורט'))),
    el('div', { className: 'row' }, btn('בדיקה ושמירה', async () => { await api('mail', { user: user.value, pass: pass.value, name: name.value, smtpHost: sh.value, smtpPort: sp.value, imapHost: ih.value, imapPort: ip.value }); toast('התיבה מחוברת'); await refresh(true); }, 'primary'),
      m && btn('ניתוק התיבה', async () => { if (!confirm('לנתק את תיבת המייל? מי שמצורף במייל יפסיק לקבל הודעות עד שתחובר תיבה.')) return; await api('mail/forget', {}); await refresh(true); })),
    el('p', { className: 'hint' }, 'גוגל מגבילה את מספר המיילים ביום (כ-500 בחשבון רגיל, כ-2,000 בחשבון ארגוני). בקבוצה פעילה עם הרבה מצורפים אפשר להגיע לזה.'));
}
async function log() {
  const l = await api('log');
  return [el('h1', {}, 'יומן'), el('section', { className: 'card log' }, l.length ? l.map((x) => el('div', { className: x.level }, el('time', {}, when(x.at)), el('b', {}, x.what), el('span', {}, x.detail))) : el('p', { className: 'empty' }, 'אין רישומים'))];
}

function login(setup) {
  state = null; chrome(); $('#nav').replaceChildren(); drawn = 'login';
  const p = el('input', { type: 'password', autocomplete: setup ? 'new-password' : 'current-password', id: 'pw', minLength: setup ? 10 : 0 });
  main.replaceChildren(el('form', { className: 'card login', onsubmit: async (e) => { e.preventDefault(); try { await api(setup ? 'setup' : 'login', { password: p.value }); drawn = ''; await refresh(true); } catch (x) { toast(x.message, true); } } }, el('label', { className: 'field', htmlFor: 'pw' }, el('b', {}, setup ? 'בוחרים סיסמה לגשר' : 'סיסמת הניהול'), p), setup && el('p', { className: 'hint' }, 'לפחות 10 תווים. עם הסיסמה הזו נכנסים למסך הגשר מכאן והלאה, אז כדאי לשמור אותה.'), el('button', { className: 'btn primary' }, setup ? 'שמירה וכניסה' : 'כניסה')));
  p.focus();
}
async function draw() {
  const v = view, kids = await { home, chats, settings, log, meet: () => meetView({ el, api, btn, toast, flip, when, redraw: () => { drawn = ''; draw(); } }) }[v]();
  if (v === view && state) main.replaceChildren(...kids.filter(Boolean));
}
async function refresh(force) {
  const next = await api('state'), sig = JSON.stringify([next.wa, next.google, next.problem, next.waiting, next.today, next.chats, view]);
  const first = !state; state = next; $('footer').textContent = `קותיס מערכות תקשורת · גרסה ${next.version}`; if (first || force) chrome();
  const typing = main.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  if (force || (view === 'home' && sig !== drawn && !typing && $('#paste')?.hidden !== false)) { drawn = sig; await draw(); }
}
const err = new URLSearchParams(location.search).get('error'); if (err) { toast(err, true); history.replaceState(null, '', '/'); }
refresh(true).catch((e) => { if (state !== null) toast(e.message, true); });
setInterval(() => { if (state && !document.hidden) refresh().catch(() => {}); }, 2500);
