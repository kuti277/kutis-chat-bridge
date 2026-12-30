/* What a person wrote or said in the call, turned into one action for the browser. No network and no state: the same words always give the same action. */

/** Names people say instead of an address. The admin screen can add more. */
export const SITES = {
  'גוגל': 'https://www.google.com', 'google': 'https://www.google.com', 'יוטיוב': 'https://www.youtube.com', 'youtube': 'https://www.youtube.com',
  'ויקיפדיה': 'https://he.wikipedia.org', 'וואלה': 'https://www.walla.co.il', 'ynet': 'https://www.ynet.co.il', 'וויינט': 'https://www.ynet.co.il', 'ווינט': 'https://www.ynet.co.il',
  'מאקו': 'https://www.mako.co.il', 'כיכר השבת': 'https://www.kikar.co.il', 'בחדרי חרדים': 'https://www.bhol.co.il', 'כאן': 'https://www.kan.org.il',
  'דואר ישראל': 'https://israelpost.co.il', 'ביטוח לאומי': 'https://www.btl.gov.il', 'רכבת ישראל': 'https://www.rail.co.il', 'אגד': 'https://www.egged.co.il',
  'יד2': 'https://www.yad2.co.il', 'יד שתיים': 'https://www.yad2.co.il', 'זאפ': 'https://www.zap.co.il', 'כל זכות': 'https://www.kolzchut.org.il', 'מזג אוויר': 'https://ims.gov.il',
};

const UNITS = { 'אפס': 0, 'אחד': 1, 'אחת': 1, 'שתיים': 2, 'שניים': 2, 'שתים': 2, 'שנים': 2, 'שתי': 2, 'שני': 2, 'שלוש': 3, 'שלושה': 3, 'ארבע': 4, 'ארבעה': 4, 'חמש': 5, 'חמישה': 5, 'שש': 6, 'שישה': 6, 'שבע': 7, 'שבעה': 7, 'שמונה': 8, 'תשע': 9, 'תשעה': 9, 'עשר': 10, 'עשרה': 10 };
const TENS = { 'עשרים': 20, 'שלושים': 30, 'ארבעים': 40, 'חמישים': 50, 'שישים': 60, 'שבעים': 70, 'שמונים': 80, 'תשעים': 90 };
/** A number as digits or as Hebrew words ("עשרים ושלוש", "אחת עשרה", "מאה וחמש"); null when the words are not a number. */
export function numberOf(text) {
  const t = String(text).trim().replace(/^מספר\s+/, '');
  if (/^\d{1,4}$/.test(t)) return Number(t);
  const words = t.split(/\s+/).map((w) => w.replace(/^ו(?=.)/, '')); if (!words[0] || words.length > 4) return null;
  let n = 0, seen = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === 'מאה') n += 100; else if (w === 'מאתיים') n += 200; else if (w in TENS) n += TENS[w];
    else if (w in UNITS) { const teen = UNITS[w] < 10 && /^עשרה?$/.test(words[i + 1] || ''); n += UNITS[w] + (teen ? 10 : 0); if (teen) i++; } else return null;
    seen = true;
  }
  return seen ? n : null;
}

const strip = (s) => s.replace(/[\u0591-\u05C7]/g, '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
/** An address as it was typed or dictated ("וואלה נקודה קו נקודה איל" is not one; "walla נקודה co נקודה il" is). */
export function addressOf(text) {
  const t = strip(text).replace(/\s*(נקודה|דוט)\s*/g, '.').replace(/\s*(סלאש|סלש|לוכסן)\s*/g, '/').replace(/^(?:ה?אתר|ה?כתובת)\s+/, '');
  if (/\s/.test(t)) return '';
  if (/^https?:\/\/[^\s/]+/i.test(t)) return t;
  return /^(?:[a-z0-9\u0590-\u05ff-]+\.)+[a-z\u0590-\u05ff]{2,}(?::\d+)?(?:\/\S*)?$/i.test(t) ? `https://${t}` : '';
}
/** The address behind a spoken name, from the admin's own list first. */
export function siteOf(text, extra = {}) {
  const t = strip(text).toLowerCase().replace(/^(?:ה?אתר(?: של)?|אל|את)\s+/, '').replace(/^ה(?=\S{3})/, (h, at, all) => (all in SITES || Object.keys(extra).some((k) => k.toLowerCase() === all) ? h : ''));
  for (const [k, v] of Object.entries(extra)) if (k.toLowerCase() === t) return v;
  return SITES[t] || '';
}

const POLITE = /^(?:(?:בבקשה|אפשר|אולי|אני רוצה|אני רוצה ש|תוכל|תוכלי|היי|הי|שלום|דפדפן|עכשיו|אז|ו(?=ת))[\s,]+)+/;
const TAIL = /[\s,]+(?:בבקשה|תודה|תודה רבה|עכשיו)$/;
const OPEN = '(?:פתח|פתחי|תפתח|תפתחי|לפתוח|פתיחת|גלוש|תגלוש|לגלוש|עבור|תעבור|לעבור|לך|תלך|ללכת)', ENTER = '(?:כנס|היכנס|תיכנס|תכנס|להיכנס|כנסי|תיכנסי)';
const SEARCH = '(?:חפש|חפשי|תחפש|תחפשי|לחפש|חיפוש|תמצא|מצא|למצוא)', CLICK = '(?:לחץ|לחצי|תלחץ|תלחצי|ללחוץ|לחיצה|הקלק|תקליק|הקש|תקיש|בחר|בחרי|תבחר|תבחרי|לבחור)';
const MOVE = '(?:זוז|תזוז|זוזי|הזז|תזיז|לזוז|להזיז|עכבר|סמן)', step = (w) => (w ? { size: /קצת/.test(w) ? 'small' : 'big' } : {});
const TYPE = '(?:כתוב|כתבי|תכתוב|תכתבי|לכתוב|הקלד|הקלידי|תקליד|תקלידי|להקליד|רשום|תרשום)';
const RULES = [
  [/^(?:עזרה|\?|מה אפשר(?: לעשות| לומר| להגיד)?|מה אתה יודע(?: לעשות)?|(?:(?:הצג|תציג|הראה|תראה|תן|תביא)(?: לי(?= |$))? ?)?(?:את )?(?:ה?רשימה|ה?פקודות|ה?אפשרויות|רשימ[הת](?: של)? ה?(?:אפשרויות|פקודות)))$/, () => ({ do: 'help' })],
  // a pointer on the screen that is moved by words, for places that have no number
  [/^(?:עוד|שוב|עוד פעם)( קצת| הרבה)?$/, (m) => ({ do: 'again', ...step(m[1]) })],
  [/^(?:(?:הצג|תציג|הראה|תראה)(?: לי(?= |$))?(?: את)? )?ה?(?:עכבר|סמן)$/, () => ({ do: 'mouse', on: true })],
  [/^(?:הסתר|תסתיר|בלי|הורד|תוריד)(?: את)? ה?(?:עכבר|סמן)$/, () => ({ do: 'mouse', on: false })],
  [new RegExp(`^(?:${MOVE}(?: את ה?(?:עכבר|סמן))? )?(קצת |הרבה )?(ימינה|שמאלה|לימין|לשמאל|ימין|שמאל)( קצת| הרבה)?$`), (m) => ({ do: 'move', to: /ימי/.test(m[2]) ? 'right' : 'left', ...step(m[1] || m[3]) })],
  [new RegExp(`^${MOVE}(?: את ה?(?:עכבר|סמן))? (קצת |הרבה )?(ל?מעלה|ל?מטה)( קצת| הרבה)?$`), (m) => ({ do: 'move', to: /מעלה/.test(m[2]) ? 'up' : 'down', ...step(m[1] || m[3]) })],
  [/^(?:לחץ|לחצי|תלחץ|תלחצי|קליק|הקלק|תקליק)(?: כאן| פה| עכשיו| עם ה?עכבר| על זה)?$/, () => ({ do: 'click', here: true })],
  [/^(?:סגור|תסגור|סיים|תסיים|סיום|ביי|להתראות|נתק|תנתק|סגירה)(?: את)?(?: ה?דפדפן| ה?שיחה)?$/, () => ({ do: 'close' })],
  [/^(?:חזור|תחזור|חזרה|אחורה|לחזור|הקודם|הדף הקודם)(?: אחורה| לדף הקודם)?$/, () => ({ do: 'back' })],
  [/^(?:קדימה|הבא|הדף הבא|תתקדם)$/, () => ({ do: 'forward' })],
  [/^(?:רענן|תרענן|רענון|טען מחדש|תטען מחדש|לרענן)(?: את)?(?: ה?דף)?$/, () => ({ do: 'reload' })],
  [/^(?:ל?דף ה?בית|הביתה|בית|התחלה מחדש)$/, () => ({ do: 'home' })],
  [/^(?:גלול|תגלול|גללי|לגלול|רד|תרד|לרדת|עוד|המשך|תמשיך)?\s*(?:ל?מטה|הלאה|עוד|קצת למטה)?$/, (m) => (m[0] ? { do: 'scroll', to: 'down' } : null)],
  [/^(?:גלול|תגלול|גללי|לגלול|עלה|תעלה|לעלות)?\s*(?:ל?מעלה|חזרה למעלה|קצת למעלה)$/, () => ({ do: 'scroll', to: 'up' })],
  [/^(?:עלה|תעלה|לעלות)$/, () => ({ do: 'scroll', to: 'up' })],
  [/^(?:(?:גלול|תגלול|עלה|תעלה|לך|חזור) )?(?:לראש|לתחילת|להתחלת|לתחילה|להתחלה)(?: ה?(?:דף|עמוד))?$/, () => ({ do: 'scroll', to: 'top' })],
  [/^(?:(?:גלול|תגלול|רד|תרד|לך) )?(?:לסוף|לתחתית)(?: ה?(?:דף|עמוד))?$/, () => ({ do: 'scroll', to: 'bottom' })],
  [/^(?:הגדל|תגדיל|להגדיל|הגדלה|זום|גדול יותר)(?: את)?(?: ה?(?:כתב|אותיות|טקסט|דף|תצוגה))?$/, () => ({ do: 'zoom', by: 1 })],
  [/^(?:הקטן|תקטין|להקטין|הקטנה|קטן יותר)(?: את)?(?: ה?(?:כתב|אותיות|טקסט|דף|תצוגה))?$/, () => ({ do: 'zoom', by: -1 })],
  [/^(?:גודל רגיל|אפס זום|בטל זום)$/, () => ({ do: 'zoom', by: 0 })],
  [/^(?:הסתר|תסתיר|בלי|הורד|תוריד)(?: את)? ה?מספרים$/, () => ({ do: 'hints', on: false })],
  [/^(?:הצג|תציג|הראה|תראה|עם)?(?: לי(?= |$))?(?: את)?\s*(?:ה)?מספרים$/, () => ({ do: 'hints', on: true })],
  [/^(?:הפסק|תפסיק|עצור|תעצור|די|שקט)(?: להקריא| לקרוא| את ההקראה)?$/, () => ({ do: 'quiet' })],
  [/^(?:הקרא|הקריאי|תקריא|תקריאי|להקריא|קרא|תקרא|לקרוא|מה כתוב)(?: לי(?= |$))?(?: את)?(?: ה?(?:דף|עמוד|כתבה|מאמר|טקסט)| מה שכתוב| כאן| פה)?$/, () => ({ do: 'read' })],
  [/^(?:אנטר|אינטר|enter|אישור|אשר|שלח|תשלח|שליחה)$/i, () => ({ do: 'key', key: 'Enter' })],
  [/^(?:מחק|תמחק|נקה|תנקה|למחוק)(?: את)?(?: ה?(?:שדה|תיבה|טקסט|הכל))?$/, () => ({ do: 'clear' })],
  [/^(?:בטל|ביטול|אסקייפ|escape|סגור חלון|סגור את החלון)$/i, () => ({ do: 'key', key: 'Escape' })],
  [new RegExp(`^${TYPE}(?: לי(?= |$))?(?: את)? (.+?)$`), (m) => {
    let text = m[1], enter = false, n = null;
    const e = /\s+(?:ו(?:שלח|תשלח|אנטר|אישור|חפש|תחפש)|ואז אנטר)$/.exec(text); if (e) { enter = true; text = text.slice(0, e.index); }
    const at = /\s+(?:בשדה |בתיבה |בתוך |ב)(?:מספר )?(\S+(?: \S+)?)$/.exec(text), k = at && numberOf(at[1]); if (k != null && k !== false && at && (/\d/.test(at[1]) || /שדה|תיבה|מספר/.test(at[0]))) { n = k; text = text.slice(0, at.index); }
    return { do: 'type', text: text.replace(/^["'״׳]|["'״׳]$/g, ''), enter, ...(n != null ? { n } : {}) };
  }],
  // the word alone: what to look for comes in the next thing that is said or written
  [new RegExp(`^${SEARCH}(?: לי(?= |$))?(?: משהו)?( בגוגל| באינטרנט| ברשת| כאן| פה| באתר(?: הזה)?)?$`), (m) => ({ do: 'ask', ...(/גוגל|אינטרנט|רשת/.test(m[1] || '') ? { web: true } : m[1] ? { here: true } : {}) })],
  // where to search is the caller's to say: "in Google" is the whole internet, "here" is the open site, and with neither the open site is tried first
  [new RegExp(`^${SEARCH}(?: לי(?= |$))?( בגוגל| באינטרנט| ברשת| כאן| פה| באתר(?: הזה)?| בדף(?: הזה)?)?(?: את| על)? (.+?)( בגוגל| באינטרנט| ברשת| כאן| באתר(?: הזה)?)?$`), (m) => { const w = `${m[1] || ''}${m[3] || ''}`; return { do: 'search', q: m[2], ...(/גוגל|אינטרנט|רשת/.test(w) ? { web: true } : w ? { here: true } : {}) }; }],
  [new RegExp(`^(?:${CLICK}|${ENTER})(?: לי(?= |$))?(?: על| ב| את| ל| אל)?(?: ה?(?:כפתור|קישור|לינק|מספר))? ?(.+)$`), (m, ctx) => {
    const n = numberOf(m[1]); if (n != null) return { do: 'click', n };
    if (new RegExp(`^${ENTER}`).test(m[0])) { const u = addressOf(m[1]) || siteOf(m[1].replace(/^[לב](?=\S)/, ''), ctx.sites) || siteOf(m[1], ctx.sites); if (u) return { do: 'open', url: u }; }
    return { do: 'click', text: m[1].replace(/^(?:ל|ב|על )(?=\S{2})/, (p) => (new RegExp(`^${ENTER}`).test(m[0]) ? '' : p)).replace(/^["'״׳]|["'״׳]$/g, '') };
  }],
  [new RegExp(`^${OPEN}(?: לי(?= |$))?(?: את| אל| ל)?(?: ה?(?:אתר|דף|עמוד|כתובת))?(?: של)? ?(.+)$`), (m, ctx) => {
    const what = m[1].replace(/^(?:את|אל) /, ''), u = addressOf(what) || siteOf(what, ctx.sites) || siteOf(what.replace(/^[לב](?=\S)/, ''), ctx.sites); if (u) return { do: 'open', url: u };
    const n = numberOf(what); return n != null ? { do: 'click', n } : { do: 'search', q: what, first: true }; // "open" with a name that is not an address: the site itself is wanted, not a list of results
  }],
];

/**
 * The action for a line, or null when it is not a command.
 * `sites` are the admin's own names. With `loose`, a bare address or site name opens it (a typed line is deliberate; a spoken one may be chatter).
 */
export function parse(line, { sites = {}, loose = true } = {}) {
  let t = strip(String(line || '')).replace(/^[\s"'.,!?:;״׳-]+|[\s"'.,!:;״׳-]+$/g, '').replace(/\s*[,،]\s*/g, ' ').replace(/\s+בבקשה(?=\s|$)/g, '').slice(0, 500);
  for (let old = ''; old !== t;) { old = t; t = t.replace(POLITE, '').replace(TAIL, ''); }
  if (!t) return null;
  const n = numberOf(t); if (n != null) return { do: 'click', n };
  for (const [re, make] of RULES) { const m = re.exec(t); if (m) { const a = make(m, { sites }); if (a) return a; } }
  if (!loose) return null;
  const u = addressOf(t) || siteOf(t, sites); return u ? { do: 'open', url: u } : null;
}

/** Words that are an answer to a person, not something to look for. */
export const SMALL = /^(?:תודה(?: רבה)?|אוקיי?|בסדר|טוב|יופי|מעולה|מצוין|כן|לא|שלום|היי|הי|ביי|רגע|אה+|נו)[\s.!?]*$/;
export const HELP = ['פתח ynet.co.il / פתח יוטיוב', 'חפש לי (ואז אומרים מה)', 'חפש שירים (באתר הפתוח)', 'חפש בגוגל מזג אוויר בירושלים', 'לחץ 7 (המספר שליד הקישור)', 'לחץ על כניסה', 'כתוב שלום ושלח', 'למטה / למעלה / לראש הדף', 'חזור / קדימה / רענן', 'הגדל / הקטן', 'עכבר / ימינה / שמאלה / זוז למעלה / עוד קצת / לחץ כאן', 'הסתר מספרים / הצג מספרים', 'הקרא', 'רשימה (הפקודות האלה)', 'סגור'];
