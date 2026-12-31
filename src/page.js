/* Functions that run inside the Google Chat page. They rely on data attributes and not on button captions, which change with the language. */
export const BOX = '[role=textbox][contenteditable=true]', SEND = 'button[jsname=GBTyxb]', ATTACH = 'button[jsname=NBieKd]', UNATTACH = 'button[jsname=ua35De]';

export function state() {
  const W = window.WIZ_global_data || {}, a = document.querySelector('a[aria-label*="@"]')?.getAttribute('aria-label') || '';
  return { host: location.host, path: location.pathname, id: W.S06Grb || '', email: W.oPEP7c || '', name: /:\s*(.+?)\s*\(/.exec(a.replace(/\s+/g, ' '))?.[1] || '',
    box: [...document.querySelectorAll('[role=textbox][contenteditable=true]')].some((e) => !e.closest('[data-topic-id]') && e.getBoundingClientRect().height > 0),
    count: document.querySelectorAll('[data-id][data-user-id]').length };
}

/** Every space in the side list with the time of its last message. The list does not move for the space that is open, so that one is read from its messages. */
export function rows() {
  const out = {};
  for (const e of document.querySelectorAll('[role=listitem][data-group-id^="space/"]')) { const id = e.dataset.groupId.split('/')[1], at = Number(e.dataset.displayTimestamp) || 0; if (!e.dataset.topicId) out[id] = Math.max(out[id] || 0, at); }
  const open = /^\/app\/chat\/([\w-]+)/.exec(location.pathname)?.[1];
  if (open) for (const e of document.querySelectorAll('[data-id][data-user-id] [data-absolute-timestamp]')) if (!e.closest('[data-is-detailed-thread-view=true]')) out[open] = Math.max(out[open] || 0, Number(e.dataset.absoluteTimestamp) || 0);
  return out;
}

/** The name of every space in the side list. The home page lists the same spaces again, without a name there. */
export function names() {
  const out = {}; const read = (n) => (n.nodeType === 3 ? n.data : n.tagName === 'IMG' ? n.dataset.emoji || n.alt || '' : [...n.childNodes].map(read).join('')); // an emoji in a name is drawn as a picture
  for (const e of document.querySelectorAll('[role=listitem][data-group-id^="space/"]')) if (!e.dataset.topicId) out[e.dataset.groupId.split('/')[1]] ||= e.querySelector('bdi') ? read(e.querySelector('bdi')).trim() : '';
  return out;
}

/** All messages of the open space; with an id and an index, brings that attachment into view and says where to click instead. */
export function messages(wanted, index) {
  // Chat keeps words in the page that only a screen reader says ("start of quote", the tip on a name): they are not part of the message
  const unseen = (n) => { if (n.getAttribute('role') === 'tooltip') return true; const c = getComputedStyle(n); if (c.position !== 'absolute' && c.position !== 'fixed') return false; const r = n.getBoundingClientRect(); return r.width <= 1 || r.height <= 1; };
  let out = () => false;
  const text = (n) => {
    if (n.nodeType === 3) return n.data;
    if (n.nodeType !== 1 || n.style.display === 'none' || out(n) || unseen(n)) return '';
    if (n.tagName === 'BR') return '\n';
    if (n.tagName === 'IMG') return n.dataset.emoji || n.alt || '';
    let t = [...n.childNodes].map(text).join('');
    if (n.tagName === 'A' && /^(https?|mailto|tel):/.test(n.href)) { const u = n.getAttribute('href'), l = t.trim(); return !l || u === l || u === `${l}/` || u === `http://${l}` || u === `https://${l}` || /^(mailto|tel):/.test(u) ? l || u : `${l} (${u})`; }
    const mark = (m) => { t = t.replace(/^(\s*)([\s\S]*?\S)(\s*)$/, (all, a, b, c) => (b.includes('\n') ? all : `${a}${m}${b}${m}${c}`)); };
    if (/^(bold|[6-9]00)$/.test(n.style.fontWeight) || /^(B|STRONG)$/.test(n.tagName)) mark('*');
    if (n.style.fontStyle === 'italic' || /^(I|EM)$/.test(n.tagName)) mark('_');
    if (/line-through/.test(n.style.textDecoration) || /^(S|STRIKE|DEL)$/.test(n.tagName)) mark('~');
    if (n.tagName === 'LI') return `• ${t}\n`;
    return /^(DIV|P|UL|OL|BLOCKQUOTE|PRE)$/.test(n.tagName) && t && !t.endsWith('\n') ? `${t}\n` : t;
  };
  const LINK = 'a[href*="url_type=DOWNLOAD_URL"]', VOICE = '[data-media-type=audio][data-media-url]';
  const nameOf = (e) => e.title || e.querySelector('img[alt]')?.alt || '';
  const attachments = (m) => {
    const cards = [...m.querySelectorAll('[role=button][aria-label]')].filter((e) => { const n = nameOf(e); return n && e.getAttribute('aria-label').includes(n) && !e.closest('[jsname=bgckF],a[href]') && !e.querySelector('img[data-emoji]'); });
    const links = [...new Map([...m.querySelectorAll(LINK)].map((e) => [e.href, e])).values()];
    const types = [...m.querySelectorAll('[data-media-url]')].filter((e) => !e.matches(VOICE) && !e.querySelector(VOICE)).map((e) => new URL(e.dataset.mediaUrl, location.href).searchParams.get('content_type') || '');
    // a sound file shows both a card and a download link: they are one attachment
    const out = cards.map((el) => { for (let p = el; p && p !== m; p = p.parentElement) { const l = links.filter((x) => p.contains(x)); if (l.length > 1 || cards.some((c) => c !== el && p.contains(c))) break; if (l.length) return { name: nameOf(el), type: '', el: links.splice(links.indexOf(l[0]), 1)[0], link: true }; } return { name: nameOf(el), type: '', el }; });
    // a voice message has a player and no download button; the address of its sound is on the player
    const voices = [...m.querySelectorAll(VOICE)].map((el) => ({ name: 'UserRecording.m4a', type: 'audio/mp4', el, url: new URL(el.dataset.mediaUrl, location.href) })).filter((v) => v.url.origin === 'https://chat.google.com');
    return [...out, ...links.map((el, i) => ({ name: '', type: types[i] || 'video/mp4', el, link: true })), ...voices];
  };
  // a picture chosen from Chat's own GIF window: a button without a file name; a link's preview looks similar but holds the link
  const picked = (m) => (m.querySelector('[data-chip-index] a[href]') ? [] : [...m.querySelectorAll('[data-chip-index] [role=button][aria-label] img[src]')].filter((e) => !e.alt && !e.closest('[role=button]').title && /^https:\/\/[\w-]+\.googleusercontent\.com\/proxy/.test(e.src)).map((e) => e.src));
  const all = [...document.querySelectorAll('[data-id][data-user-id]')].filter((m) => !m.closest('[data-is-detailed-thread-view=true]'));
  if (wanted) {
    const a = all.filter((m) => m.dataset.id === wanted).flatMap(attachments)[index]; if (!a) return null;
    if (a.link) { a.el.click(); return { clicked: true }; }
    if (a.url) { const l = document.createElement('a'); l.href = a.url.href; document.body.append(l); l.click(); l.remove(); return { clicked: true }; }
    a.el.scrollIntoView({ block: 'center' }); const r = a.el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }
  return all.map((m) => {
    const who = m.querySelector('[data-member-id]'), at = Number(m.querySelector('[data-absolute-timestamp]')?.dataset.absoluteTimestamp), body = m.querySelector('[jsname=bgckF]'), mail = who?.dataset.hovercardId || '';
    // an answer to an earlier message shows that message in a box of its own, with its writer above it
    const box = body?.querySelector('[data-is-same-group-quote],[data-can-navigate-to-original-message]'); let quote = null;
    if (box) { out = (n) => n.matches('[data-member-id][data-name]'); quote = { name: box.querySelector('[data-member-id][data-name]')?.dataset.name || '', text: text(box).trim() }; out = (n) => n === box; }
    const words = body ? text(body).replace(/^\n+|\n+$/g, '') : ''; out = () => false;
    return { id: m.dataset.id, user: m.dataset.userId, human: (who?.dataset.memberId || '').startsWith('user/human'), name: who?.dataset.name || '', email: mail.includes('@') ? mail : '', at, text: words, ...(quote ? { quote } : {}),
      files: attachments(m).map(({ name, type }) => ({ name, type })), gifs: [...m.querySelectorAll('img[src]')].map((e) => e.src).filter((u) => /^https:\/\/([\w-]+\.)*(tenor|giphy|klipy)\.com\//.test(u)).concat(picked(m)) };
  }).filter((m) => m.at);
}
/** The person with this address in the menu that opens after typing @. */
export function option(email) {
  const e = [...document.querySelectorAll('[role=option][data-email]')].find((x) => x.dataset.email.toLowerCase() === email.toLowerCase() && x.getBoundingClientRect().height > 0); if (!e) return null;
  const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/** How many people are tagged in the message being written. */
export function tags() { return [...document.querySelectorAll('[role=textbox][contenteditable=true]')].filter((e) => !e.closest('[data-topic-id]')).reduce((n, e) => n + e.querySelectorAll('[data-member-id]').length, 0); }
/** The download button of the open preview (there may be older, covered previews in the page). */
export function downloadButton() {
  for (const e of [...document.querySelectorAll('[role=button][aria-label]')].reverse()) {
    if (!/^(הורדה|Download|Télécharger|Скачать|Descargar|تنزيل)$/.test(e.getAttribute('aria-label'))) continue;
    const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2; if (r.width && e.contains(document.elementFromPoint(x, y))) return { x, y };
  }
  return null;
}
export function scrollUp() { const m = document.querySelector('[data-id][data-user-id]'); if (m) m.scrollIntoView({ block: 'end' }); return m?.dataset.id || ''; }

/** Ticks the one checkbox of the new-space window: people from outside the organisation may be added. With `check`, only tells whether it is ticked. */
export function allowOutside(check) {
  const all = [...document.querySelectorAll('[role=dialog] input[type=checkbox]')]; if (all.length !== 1 || all[0].disabled) return false;
  if (!check && !all[0].checked) all[0].click(); return check ? all[0].checked : true;
}

/** Empties the main box, whatever an earlier attempt left in it, and puts the cursor there. */
export function clearBox() {
  for (const e of document.querySelectorAll('button[jsname=ua35De]')) if (!e.closest('[data-topic-id]')) e.click();
  const b = [...document.querySelectorAll('[role=textbox][contenteditable=true]')].find((e) => !e.closest('[data-topic-id]') && e.getBoundingClientRect().height > 0); if (!b) return false;
  b.focus(); const s = getSelection(); s.selectAllChildren(b); if (b.innerText.trim()) document.execCommand('delete'); return true;
}
export function place(selector) { const e = [...document.querySelectorAll(selector)].find((x) => !x.closest('[data-topic-id]') && x.getBoundingClientRect().height > 0); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }
export function composer() {
  const send = [...document.querySelectorAll('button[jsname=GBTyxb]')].find((x) => !x.closest('[data-topic-id]') && x.getBoundingClientRect().height > 0);
  const area = document.querySelector('button[jsname=ua35De]')?.closest('[jsname=ZeIRi],form') || document;
  const inMessage = (e) => !!e.closest('[role=listitem],[data-topic-id],[data-id]'); // the picture of a video in an older message can keep turning for ever: that is not the file in the box
  const bars = [...area.querySelectorAll('[role=progressbar]')].filter((e) => e.getBoundingClientRect().height > 0 && !inMessage(e));
  // `bars` says what each one is, for the log of an upload that did not end: its place, its value, its size. No text of a message is in it.
  return { files: [...document.querySelectorAll('button[jsname=ua35De]')].filter((x) => !x.closest('[data-topic-id]')).length, busy: bars.length > 0, send: !!send && !send.disabled, bars: bars.slice(0, 4).map((e) => `${area === document ? 'page' : 'box'}:${e.getAttribute('aria-valuenow') ?? '-'}:${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`).join(' ') };
}

/** The name above the messages of the open space; pressing it opens the menu of the space. */
export function title() {
  const read = (n) => (n.nodeType === 3 ? n.data : n.tagName === 'IMG' ? n.dataset.emoji || n.alt || '' : [...n.childNodes].map(read).join('')); // an emoji in a name is drawn as a picture
  const e = [...document.querySelectorAll('[jsname=dfY7oc] bdi')].find((x) => !x.closest('[role=listitem]') && x.getBoundingClientRect().height > 0 && x.getBoundingClientRect().y < 150); return e ? read(e).trim() : '';
}
export function titlePlace() { const e = [...document.querySelectorAll('[jsname=dfY7oc] bdi')].find((x) => !x.closest('[role=listitem]') && x.getBoundingClientRect().height > 0 && x.getBoundingClientRect().y < 150); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }
