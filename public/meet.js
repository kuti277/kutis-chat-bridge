/* The "browser in a call" screen of the admin page. It gets the page's own helpers from app.js, so both look and behave the same. */
const STATES = { off: ['', 'לא פעיל'], joining: ['', 'נכנס לשיחה…'], asking: ['bad', 'מחכה שיכניסו אותו לשיחה'], waiting: ['ok', 'מחכה בשיחה'], active: ['ok', 'הדפדפן מוצג עכשיו'] };
const linkOf = (code) => (code ? `https://meet.google.com/${code}` : '');

export async function meetView({ el, api, btn, toast, flip, when, redraw }) {
  const m = await api('meet'), s = m.settings, auto = s.auto !== false;
  const save = async (b, say = 'נשמר') => { await api('meet/settings', b); if (say) toast(say); redraw(); };
  const copy = (code) => btn('העתקת הקישור', async () => { await navigator.clipboard.writeText(linkOf(code)); toast('הקישור הועתק'); }, 'small');
  const viewPick = (value, id, withDefault) => el('select', { id, 'aria-label': 'תצוגה' }, withDefault && el('option', { value: '', selected: !value }, 'לפי ברירת המחדל'), el('option', { value: 'phone', selected: value === 'phone' }, 'טלפון (מסך לאורך, אותיות גדולות)'), el('option', { value: 'wide', selected: value === 'wide' }, 'מחשב (מסך רחב)'));

  const status = el('section', { className: 'card' }, el('div', { className: 'cardhead' }, el('h2', {}, 'מצב'), el('span', { className: `tag ${s.on && m.ready ? 'ok' : ''}` }, s.on ? (m.ready ? 'פועל' : 'מחכה לחיבור גוגל') : 'כבוי')),
    el('div', { className: 'setting' }, el('div', {}, el('b', {}, 'דפדפן בשיחות Meet'), el('span', { className: 'hint' }, 'הגשר מחכה בתוך השיחה. כשנכנס מישהו מהרשימה, נפתח לו דפדפן ומוצג על המסך.')), flip(s.on, 'דפדפן בשיחות Meet', (on) => save({ on }, on ? 'הופעל' : 'כובה'))),
    el('div', { className: 'setting' }, el('div', {}, el('b', {}, 'כניסה עם קוד הפעלה'), el('span', { className: 'hint' }, 'הגשר מכניס לשיחה את כל מי שמבקש, ושואל אותו בצ\'אט של השיחה מה קוד ההפעלה. רק מי שכתב קוד נכון מקבל דפדפן. לכל משתמש קוד משלו, ברשימה למטה.')), flip(!!s.code, 'כניסה עם קוד הפעלה', (code) => save({ code }, code ? 'מעכשיו נכנסים עם קוד' : 'מעכשיו מזהים לפי השם'))),
    s.code && el('div', { className: 'setting' }, el('div', {}, el('b', {}, 'את מי שואלים לקוד'), el('span', { className: 'hint' }, s.ask === 'list' ? 'רק מי שהשם שלו ב-Google Meet נמצא ברשימה נכנס לשיחה ומתבקש לכתוב את הקוד שלו. כל השאר נשארים בחוץ, והשם שלהם מופיע למטה.' : 'כל מי שמתקשר נכנס לשיחה ומתבקש לכתוב קוד.')),
      el('select', { id: 'mt-ask', 'aria-label': 'את מי שואלים לקוד', onchange: (e) => save({ ask: e.target.value }).catch((x) => toast(x.message, true)) }, el('option', { value: 'all', selected: s.ask !== 'list' }, 'כל מי שמתקשר'), el('option', { value: 'list', selected: s.ask === 'list' }, 'רק מי שמורשה (ברשימה)'))),
    el('div', { className: 'setting' }, el('div', {}, el('b', {}, 'קישורים אוטומטיים'), el('span', { className: 'hint' }, `לא מדביקים שום קישור. המערכת יוצרת לבד קישור משלו לכל מי שנוסף לרשימה, ושולחת לו במייל את הקישור${s.code ? ' ואת קוד ההפעלה שלו' : ''}.`)), flip(auto, 'קישורים אוטומטיים', (on) => save({ auto: on }, on ? 'מעכשיו המערכת יוצרת קישורים לבד' : 'מעכשיו קישורים רק ביד'))),
    auto && !m.mail && el('p', { className: 'note' }, 'תיבת המייל של הגשר לא מוגדרת, ולכן הקישור והקוד לא נשלחים לבד. מגדירים אותה במסך "חיבור". עד אז הם מופיעים ברשימה למטה, ואפשר להעתיק אותם משם.'),
    !m.available && el('p', { className: 'warn' }, 'לא נמצא Chrome במחשב הזה.'),
    m.available && s.on && !m.ready && el('p', { className: 'note' }, 'זה פועל רק כשגוגל מחובר לגשר בדרך של "חשבון רגיל" (דרך הדפדפן), במסך "חיבור".'),
    m.problem && el('p', { className: 'warn' }, m.problem),
    ...m.calls.map((c) => { const st = STATES[c.state] || STATES.off, who = m.users.find((u) => u.id === c.owner); return el('div', { className: 'who' }, el('div', {}, el('b', {}, who ? `השיחה של ${who.name}` : 'השיחה המשותפת'), el('span', { className: 'hint', dir: 'ltr' }, linkOf(c.code)), c.people.length ? el('span', { className: 'hint' }, `בשיחה עכשיו: ${c.people.join(', ')}`) : null), el('span', { className: `tag ${st[0]}` }, st[1]), copy(c.code)); }),
    s.on && !m.calls.length && el('p', { className: 'note' }, auto ? 'עוד אין שיחה לחכות בה: מוסיפים משתמש ברשימה למטה, והמערכת יוצרת לו קישור לבד.' : 'עוד אין שיחה לחכות בה: צריך קישור משותף, ולפחות משתמש אחד ברשימה.'));

  const room = el('input', { id: 'mt-room', dir: 'ltr', value: linkOf(s.room), placeholder: 'https://meet.google.com/abc-defg-hij' });
  const shared = el('section', { className: 'card' }, el('h2', {}, 'הקישור המשותף'),
    el('p', {}, auto ? 'לא חובה. זה קישור אחד קבוע, שאפשר לתת לכולם. מי שנכנס אליו וכותב את קוד ההפעלה שלו מקבל שם את הקישור האישי שלו.' : 'קישור אחד של Google Meet שכל המשתמשים נכנסים אליו. מי שנכנס ונמצא ברשימה מקבל את הדפדפן. מי שלא ברשימה נשאר בחוץ.'),
    !auto && el('ol', {}, el('li', {}, 'בחשבון הגוגל שמחובר לגשר פותחים את Google Meet, לוחצים "פגישה חדשה" ואז "יצירת פגישה למועד מאוחר יותר".'), el('li', {}, 'מדביקים כאן את הקישור שהתקבל ושומרים.'), el('li', {}, 'שולחים את הקישור למשתמשים. הם שומרים אותו, ונכנסים אליו בכל פעם שרוצים דפדפן.')),
    el('label', { className: 'field', htmlFor: 'mt-room' }, el('b', {}, 'קישור השיחה'), room), el('div', { className: 'row' }, btn('שמירה', () => save({ room: room.value }), 'primary'), btn(s.room ? 'קישור חדש' : 'יצירת קישור', async () => { if (s.room && !confirm('ליצור קישור משותף חדש? בקישור הישן כבר לא יהיה דפדפן.')) return; toast('יוצר שיחה חדשה, זה לוקח כחצי דקה…'); await api('meet/room/new', {}); toast('נוצר קישור משותף'); redraw(); }), s.room && copy(s.room)),
    el('p', { className: 'hint' }, auto ? 'הגשר נמצא בעד 3 שיחות בו בזמן. מי שהשיחה שלו לא פעילה באותו רגע נכנס דרך הקישור המשותף, או שולח לגשר את המילה "דפדפן" במייל או בוואטסאפ, והגשר נכנס לשיחה שלו.' : 'בקישור המשותף יש דפדפן אחד: מי שקיבל אותו שולט בו, ומי שנכנס אחריו מקבל הודעה שהוא תפוס. כדי שלכל אחד יהיה דפדפן משלו, לוחצים ברשימה למטה על "קישור אישי". עם קוד הפעלה, מי שכותב את הקוד שלו בקישור המשותף מקבל שם את הקישור האישי שלו. הגשר נמצא בעד 3 שיחות בו בזמן.'));

  const profs = m.profiles || [], lists = m.lists || [];
  const name = el('input', { id: 'mt-name', placeholder: s.code && s.ask !== 'list' ? 'שם המשתמש' : 'השם כפי שהוא מופיע ב-Meet', maxLength: 80 }), phone = el('input', { id: 'mt-phone', type: 'tel', placeholder: 'טלפון (לא חובה)' }), email = el('input', { id: 'mt-email', type: 'email', dir: 'ltr', placeholder: auto ? 'מייל (לשם נשלחים הקישור והקוד)' : 'מייל (לא חובה)' }), own = el('input', { id: 'mt-own', placeholder: auto ? 'קישור משלו (לא חובה, המערכת יוצרת לבד)' : 'קישור משלו ב-Meet (לא חובה)' }), view = viewPick('', 'mt-view', true);
  const SPANS = [[0, 'בלי הגבלת זמן'], [30, 'חצי שעה'], [60, 'שעה'], [180, '3 שעות'], [1440, 'יום'], [10080, 'שבוע'], [43200, 'חודש']], spanName = (m) => (SPANS.find((x) => x[0] === m) || [0, `${m} דקות`])[1];
  const span = el('select', { id: 'mt-span', 'aria-label': 'תוקף הקוד' }, ...SPANS.map(([v, t]) => el('option', { value: String(v) }, v ? `קוד ל${t}` : t))), once = el('input', { id: 'mt-once', type: 'checkbox' });
  const terms = (u) => [u.span ? (u.until ? (u.until > Date.now() ? `בתוקף עד ${when(u.until)}` : 'פג תוקף') : `קוד ל${spanName(u.span)} מהשימוש הראשון`) : '', u.once ? (u.spent ? 'חד פעמי, נוצל' : 'חד פעמי') : ''];
  const add = async (b) => { await api('meet/user', b); toast('נשמר'); redraw(); };
  if (auto && s.on && m.users.some((u) => u.on_ && (!u.room || (u.email && m.mail && !u.sent)))) setTimeout(() => { if (name.isConnected && !document.hidden && ![name, phone, email, own].some((x) => x.value) && !/^(?:INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) redraw(); }, 8000);
  const people = el('section', { className: 'card list' }, el('h2', {}, 'מי מקבל דפדפן'),
    el('p', { className: 'hint' }, s.code && s.ask === 'list' ? 'רק מי שהשם שלו ב-Google Meet כתוב כאן בדיוק נכנס לשיחה, ואז הוא כותב בצ\'אט את קוד ההפעלה שלו. חמישה קודים שגויים ברצף חוסמים את הכניסה לעשר דקות.' : s.code ? `לכל משתמש קוד הפעלה משלו. ${auto ? 'הקוד נשלח לו במייל יחד עם הקישור' : 'נותנים לו את הקוד'}, והוא כותב אותו בצ'אט של השיחה כשהגשר מבקש. חמישה קודים שגויים ברצף חוסמים את הכניסה לעשר דקות.` : 'הגשר מזהה אדם לפי השם שמופיע לו ב-Google Meet, לכן כותבים אותו בדיוק כך. מי שנכנס עם חשבון גוגל מופיע בשם של החשבון.'),
    ...m.users.map((u) => el('div', { className: 'item' }, el('div', {}, el('b', {}, u.name), el('span', { className: 'hint' }, [u.room ? 'קישור משלו' : auto && u.on_ ? (m.ready ? 'הקישור בהכנה…' : 'הקישור ייווצר כשגוגל יתחבר') : 'בקישור המשותף', u.sent ? `הקישור נשלח במייל ${when(u.sent)}` : auto && !u.email ? 'בלי מייל: מעתיקים לו את הקישור ביד' : '', u.view === 'wide' ? 'מסך רחב' : u.view === 'phone' ? 'מסך טלפון' : '', u.phone && `טלפון +${u.phone}`, u.email && `מייל ${u.email}`, ...(s.code ? terms(u) : []), u.last_at ? `שימוש אחרון ${when(u.last_at)}` : 'עוד לא השתמש'].filter(Boolean).join(' · '))),
      s.code && el('span', { className: 'tag ok', title: 'קוד ההפעלה' }, 'קוד הפעלה: ', el('b', { dir: 'ltr' }, u.code || '—')), s.code && btn('קוד חדש', async () => { if (!confirm(`להחליף את קוד ההפעלה של ${u.name}? הקוד הישן יפסיק לפעול.`)) return; await api('meet/user', { id: u.id, name: u.name, phone: u.phone, room: u.room, view: u.view, on: !!u.on_, code: 'new' }); toast('הקוד הוחלף'); redraw(); }, 'small'),
      btn('מייל', async () => { const v = prompt(`כתובת המייל של ${u.name} (להשאיר ריק כדי לבטל):`, u.email || ''); if (v === null) return; await api('meet/user', { id: u.id, name: u.name, phone: u.phone, room: u.room, view: u.view, on: !!u.on_, email: v }); toast('נשמר'); redraw(); }, 'small'),
      profs.length > 1 && el('select', { 'aria-label': `פרופיל הסינון של ${u.name}`, onchange: async (e) => { try { await api('meet/user', { id: u.id, name: u.name, phone: u.phone, room: u.room, view: u.view, on: !!u.on_, profile: Number(e.target.value) }); toast('נשמר'); } catch (x) { toast(x.message, true); } redraw(); } }, ...profs.map((p) => el('option', { value: String(p.id), selected: (u.profile || 0) === p.id }, p.id ? `סינון: ${p.name}` : 'סינון: כללי'))),
      u.email && m.mail && (u.room || s.room) && btn(u.sent ? 'שליחה שוב' : 'שליחה במייל', async () => { if (!confirm(`לשלוח ל${u.name} במייל את הקישור${s.code ? ' ואת קוד ההפעלה' : ''}?`)) return; await api('meet/user/send', { id: u.id }); toast('נשלח'); redraw(); }, 'small'),
      btn(u.room ? 'קישור חדש' : 'קישור אישי', async () => { if (u.room && !confirm(`ליצור ל${u.name} קישור חדש? בקישור הישן כבר לא יהיה דפדפן.`)) return; toast('יוצר שיחה חדשה, זה לוקח כחצי דקה…'); await api('meet/user/room', { id: u.id }); toast('נוצר קישור אישי'); redraw(); }, 'small'),
      u.room && copy(u.room), btn('הסרה', async () => { if (!confirm(`להסיר את ${u.name} מהרשימה? הוא לא יקבל יותר דפדפן.`)) return; await api('meet/user/remove', { id: u.id }); redraw(); }, 'small'),
      flip(!!u.on_, `דפדפן עבור ${u.name}`, async (on) => { await api('meet/user', { id: u.id, name: u.name, phone: u.phone, room: u.room, view: u.view, on }); }))),
    !m.users.length && el('p', { className: 'empty' }, 'עוד אין משתמשים.'),
    (!s.code || s.ask === 'list') && m.strangers.length ? el('div', { className: 'sub' }, el('p', {}, 'נכנסו או ביקשו להיכנס לשיחה, ואינם ברשימה:'), ...m.strangers.map((n) => el('div', { className: 'who' }, el('b', {}, n), btn('הוספה לרשימה', () => add({ name: n }), 'small')))) : null,
    el('div', { className: 'row' }, el('div', { className: 'grow' }, name), el('div', { className: 'grow' }, phone)), el('div', { className: 'row' }, el('div', { className: 'grow' }, own), el('div', { className: 'grow' }, view), btn('הוספה', () => add({ name: name.value, phone: phone.value, email: email.value, room: own.value, view: view.value, ...(s.code ? { span: Number(span.value), once: once.checked } : {}) }), 'primary')),
    el('div', { className: 'row' }, el('div', { className: 'grow' }, email)),
    s.code && el('div', { className: 'row' }, el('div', { className: 'grow' }, span), el('label', { className: 'grow', htmlFor: 'mt-once' }, once, ' קוד חד פעמי (לכניסה אחת)')),
    s.code && el('p', { className: 'hint' }, 'קוד לזמן מוגבל: הזמן מתחיל כשכותבים את הקוד בפעם הראשונה, וכשהוא נגמר הדפדפן נסגר. קוד חד פעמי פותח דפדפן פעם אחת בלבד. "קוד חדש" מתחיל הכול מחדש.'),
    el('p', { className: 'hint' }, 'טלפון: מי ששולח מהמספר הזה לוואטסאפ של הגשר את המילה "דפדפן" מקבל בחזרה את הקישור שלו.'),
    el('p', { className: 'hint' }, 'מייל: מי ששולח מהכתובת הזו לתיבת המייל של הגשר מייל שהנושא שלו הוא המילה "דפדפן" מקבל בחזרה, לאותה כתובת, את הקישור וקוד הפעלה לכניסה אחת שטוב לרבע שעה. זה פועל כשתיבת המייל של הגשר מוגדרת.'));

  // what may be seen and searched: a general profile, more profiles for certain people, and block lists
  const bring = async (id, title, text) => { // a big file goes up a piece at a time
    const lines = String(text).split(/\r?\n/); let part = [], size = 0, out = null, done = 0;
    const flush = async () => { out = await api('meet/list', { ...(id ? { id } : { name: title }), text: part.join('\n') }); id = out.id; done += part.length; part = []; size = 0; if (lines.length > 20_000) toast(`מייבא… ${Math.round(done / lines.length * 100)}%`); };
    for (const l of lines) { if (size + l.length + 1 > 120_000) await flush(); part.push(l); size += l.length + 1; }
    if (part.length || !out) await flush(); toast(`ברשימה עכשיו ${out.count.toLocaleString('he-IL')} אתרים`); redraw();
  };
  const profileCard = (p) => {
    const adult = el('input', { type: 'checkbox', checked: !!p.adult, id: `mt-adult-${p.id}` }), boxes = lists.map((l) => [l, el('input', { type: 'checkbox', checked: (p.lists || []).includes(l.id), id: `mt-pl-${p.id}-${l.id}` })]);
    const words = el('textarea', { id: `mt-words-${p.id}`, rows: 2, value: (p.words || []).join(', '), placeholder: 'מילה, מילה נוספת' }), only = el('textarea', { id: `mt-only-${p.id}`, dir: 'ltr', rows: 3, value: (p.only || []).join('\n'), placeholder: 'example.co.il' }), count = m.users.filter((u) => (u.profile || 0) === p.id).length;
    return el('div', { className: 'sub' }, el('div', { className: 'cardhead' }, el('h3', {}, p.id ? `פרופיל: ${p.name}` : 'הפרופיל הכללי'), el('span', { className: 'tag' }, p.id ? `${count} משתמשים` : 'לכל מי שלא נבחר לו פרופיל אחר')),
      el('p', {}, el('label', { htmlFor: adult.id }, adult, ' לחסום אתרים למבוגרים ואתרים מזיקים, לחסום חיפוש של מילים כאלה, ולהפעיל "חיפוש בטוח" באתרי החיפוש')),
      lists.length ? el('p', {}, el('b', {}, 'רשימות חסימה שחלות כאן: '), ...boxes.map(([l, box]) => el('label', { htmlFor: box.id }, box, ` ${l.name}  `))) : null,
      el('label', { className: 'field', htmlFor: words.id }, el('b', {}, 'מילים שלא מחפשים'), el('span', { className: 'hint' }, 'מופרדות בפסיק. חיפוש שיש בו אחת מהן לא מתבצע.'), words),
      el('label', { className: 'field', htmlFor: only.id }, el('b', {}, 'רק האתרים האלה'), el('span', { className: 'hint' }, 'אתר בכל שורה. כשהרשימה ריקה, נפתח כל אתר שלא נחסם. כשיש בה אתרים, נפתחים רק הם.'), only),
      el('div', { className: 'row' }, btn('שמירה', async () => { await api('meet/profile', { id: p.id, adult: adult.checked, lists: boxes.filter(([, b]) => b.checked).map(([l]) => l.id), words: words.value, only: only.value }); toast('נשמר'); redraw(); }, 'primary'),
        p.id ? btn('הסרת הפרופיל', async () => { if (!confirm(`להסיר את הפרופיל "${p.name}"? מי שהיה בו יעבור לפרופיל הכללי.`)) return; await api('meet/profile/remove', { id: p.id }); redraw(); }, 'small') : null));
  };
  const pname = el('input', { id: 'mt-pname', placeholder: 'שם לפרופיל חדש, למשל: ילדים', maxLength: 40 }), lname = el('input', { id: 'mt-lname', placeholder: 'שם לרשימה חדשה', maxLength: 60 }), ltext = el('textarea', { id: 'mt-ltext', dir: 'ltr', rows: 3, placeholder: 'אפשר להדביק כאן: אתר בכל שורה' }), lfile = el('input', { id: 'mt-lfile', type: 'file', accept: '.txt,.csv,.hosts,.list,text/plain' });
  const guarded = profs.some((p) => p.adult);
  const filter = el('section', { className: 'card list' }, el('div', { className: 'cardhead' }, el('h2', {}, 'סינון תוכן'), guarded && el('span', { className: `tag ${m.filter === false ? 'bad' : m.filter ? 'ok' : ''}` }, m.filter === false ? 'שירות הסינון לא עונה' : m.filter ? 'שירות הסינון עונה' : 'בודק את שירות הסינון…')),
    el('p', {}, 'כאן קובעים מה מותר לראות ולחפש בדפדפן. הפרופיל הכללי חל על כולם. למשתמש מסוים אפשר לבחור פרופיל אחר, ברשימת המשתמשים למעלה.'),
    guarded && m.filter === false && el('p', { className: 'warn' }, 'שירות הסינון לא עונה מהמחשב הזה. כל עוד זה כך, בפרופיל עם חסימה למבוגרים לא נפתח שום אתר, כדי ששום דבר לא יעבור בלי בדיקה.'),
    ...profs.map(profileCard),
    el('div', { className: 'row' }, el('div', { className: 'grow' }, pname), btn('פרופיל חדש', async () => { await api('meet/profile', { name: pname.value }); toast('הפרופיל נוסף'); redraw(); })),
    el('h3', {}, 'רשימות חסימה'),
    el('p', { className: 'hint' }, 'רשימה של אתרים שלא נפתחים. מייבאים אותה מקובץ טקסט או מדביקים, ואחר כך מסמנים בכל פרופיל אילו רשימות חלות עליו. הקובץ יכול להיות אתר בכל שורה, קובץ hosts, או רשימה של חוסם פרסומות.'),
    ...lists.map((l) => { const more = el('input', { type: 'file', accept: '.txt,.csv,.hosts,.list,text/plain', 'aria-label': `הוספה לרשימה ${l.name} מקובץ`, onchange: async () => { const f = more.files[0]; if (!f) return; try { await bring(l.id, l.name, await f.text()); } catch (x) { toast(x.message, true); } } });
      return el('div', { className: 'item' }, el('div', {}, el('b', {}, l.name), el('span', { className: 'hint' }, `${l.n.toLocaleString('he-IL')} אתרים · להוספה מקובץ:`)), more, btn('הסרה', async () => { if (!confirm(`למחוק את הרשימה "${l.name}" על כל ${l.n.toLocaleString('he-IL')} האתרים שבה? אי אפשר לבטל את זה.`)) return; await api('meet/list/remove', { id: l.id }); redraw(); }, 'small')); }),
    !lists.length && el('p', { className: 'empty' }, 'עוד אין רשימות.'),
    el('div', { className: 'row' }, el('div', { className: 'grow' }, lname), el('div', { className: 'grow' }, lfile)), ltext,
    el('div', { className: 'row' }, btn('יצירת רשימה', async () => { const f = lfile.files[0]; await bring(0, lname.value, [ltext.value, f ? await f.text() : ''].join('\n')); }, 'primary')),
    el('p', { className: 'hint' }, 'איך החסימה למבוגרים פועלת: לפני שאתר נפתח, הגשר שואל שירות סינון משפחתי של Cloudflare אם האתר מותר. השירות מתעדכן בעצמו, ואין צורך להוריד רשימות. סינון כזה חוסם את רוב האתרים הפסולים, אבל אף סינון אינו מושלם.'));

  const sites = el('textarea', { id: 'mt-sites', rows: 3, value: Object.entries(s.sites).map(([k, v]) => `${k} = ${v}`).join('\n'), placeholder: 'הבנק = https://www.example-bank.co.il' }), search = el('input', { id: 'mt-search', dir: 'ltr', value: s.search }), def = viewPick(s.view, 'mt-def');
  const rules = el('section', { className: 'card' }, el('h2', {}, 'הגדרות'),
    el('label', { className: 'field', htmlFor: 'mt-sites' }, el('b', {}, 'שמות קצרים'), el('span', { className: 'hint' }, 'שם שאומרים או כותבים במקום כתובת. בכל שורה: שם = כתובת.'), sites),
    el('label', { className: 'field', htmlFor: 'mt-search' }, el('b', {}, 'אתר החיפוש'), el('span', { className: 'hint' }, 'הכתובת שאליה מתווספות מילות החיפוש. גוגל חוסמת לעיתים חיפוש מדפדפן כזה, לכן ברירת המחדל היא DuckDuckGo.'), search),
    el('label', { className: 'field', htmlFor: 'mt-def' }, el('b', {}, 'תצוגה'), el('span', { className: 'hint' }, 'למי שלא נבחרה לו תצוגה משלו.'), def),
    el('div', { className: 'row' }, btn('שמירה', () => save({ sites: sites.value, search: search.value, view: def.value }), 'primary')),
    el('p', { className: 'hint' }, 'הדפדפן הזה נפרד מחשבון הגוגל של הגשר, ואין לו גישה למחשבים ולכתובות שברשת הפנימית. כשמשתמש יוצא מהשיחה, הדפדפן שלו נסגר וכל מה שנשאר בו נמחק.'));

  return [el('h1', {}, 'דפדפן בשיחת Meet'), el('p', { className: 'lead' }, 'מי שנמצא ברשימה נכנס לשיחת Google Meet, רואה דפדפן על המסך, ואומר לו מה לעשות: בהודעה בצ\'אט של השיחה או בקול. למשל: "פתח ynet.co.il", "חפש מזג אוויר", "לחץ 7", "למטה".'), status, shared, people, filter, rules];
}
