/*
 * Functions that run inside the Google Meet page. The page is opened in English (?hl=en), because Meet has no stable
 * names for its buttons other than their captions. Everything Meet-specific is in this one file: when Google changes
 * the page, this is the file to fix.
 */

/** Where the page is: before the call, in it, waiting to be let in, or out. */
export function state() {
  const seen = (e) => !!e && e.getBoundingClientRect().height > 0, label = (e) => e.getAttribute('aria-label') || '';
  const buttons = [...document.querySelectorAll('button,[role=button]')].filter(seen);
  const leave = buttons.find((b) => /^Leave call/i.test(label(b))), join = buttons.find((b) => /^(Join now|Ask to join|Join anyway|Switch here|Join here too)$/i.test((b.innerText || '').trim()));
  const text = leave ? '' : (document.body?.innerText || '').slice(0, 4000);
  return {
    host: location.host, path: location.pathname, joined: !!leave, lobby: !leave && !!join, ask: !!join && /^Ask to join$/i.test(join.innerText.trim()),
    waiting: !leave && /Asking to (be let in|join)|You'll join the call when someone lets you in/i.test(text),
    out: !leave && !join && /You left the (meeting|call)|You've been removed|Return(ing)? to home screen|You can't join this (video )?call|Check your meeting code|Your meeting code has expired|The (meeting|call) has ended/i.test(text),
    presenting: buttons.some((b) => /^(Stop (presenting|sharing)|You are presenting)/i.test(label(b)) || /(^|\n)Stop (presenting|sharing)/i.test((b.innerText || '').trim())),
    captions: buttons.some((b) => /^Turn off (live )?captions/i.test(label(b)) || (/^Captions and translation/i.test(label(b)) && b.getAttribute('aria-pressed') === 'true')) || seen(document.querySelector('[role=region][aria-label="Captions" i]')),
    speech: (document.querySelector('[role=combobox][aria-label="Meeting language" i]')?.innerText || '').replace(/^language\s*/i, '').replace(/\s+/g, ' ').trim(),
    chat: [...document.querySelectorAll('textarea')].some(seen),
  };
}

/** The middle of a control, by what it does. Null when it is not on the page now. */
export function place(what) {
  const seen = (e) => !!e && e.getBoundingClientRect().height > 0, label = (e) => e.getAttribute('aria-label') || '', text = (e) => (e.innerText || '').trim();
  const all = [...document.querySelectorAll('button,[role=button],[role=menuitem],li[role=option]')].filter(seen);
  const by = { join: (b) => /^(Join now|Ask to join|Join anyway|Switch here|Join here too)$/i.test(text(b)), leave: (b) => /^Leave call/i.test(label(b)),
    chat: (b) => /^Chat with everyone/i.test(label(b)) || b.dataset.panelId === '2', captions: (b) => /^Turn on (live )?captions/i.test(label(b)) || (/^Captions and translation/i.test(label(b)) && b.getAttribute('aria-pressed') !== 'true'),
    present: (b) => /^(Share screen|Present now)/i.test(label(b)), tab: (b) => /^(A tab|A Chrome tab)$/i.test(text(b).split('\n')[0]),
    unpresent: (b) => /^Stop (presenting|sharing)/i.test(label(b)) || /(^|\n)Stop (presenting|sharing)/i.test(text(b)), mic: (b) => /^Turn off microphone/i.test(label(b)), cam: (b) => /^Turn off camera/i.test(label(b)),
    stay: (b) => /^(Stay in( the)? call|Keep waiting|Stay)$/i.test(text(b)), dismiss: (b) => /^(Continue without microphone and camera|Continue without microphone|Got it|Dismiss|Not now|No thanks|OK)$/i.test(text(b)),
    waiting: (b) => /\b(guests? waiting|(wants?|waiting|asking) to join|people waiting)\b/i.test(text(b)) || /^Admit \d+ (guests?|people)/i.test(label(b)),
    speech: () => false, box: () => false }[what];
  const e = what === 'box' ? [...document.querySelectorAll('textarea')].find(seen) : what === 'speech' ? [...document.querySelectorAll('[role=combobox][aria-label="Meeting language" i]')].find(seen) : all.find(by);
  if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/** The line of one language in the open list of spoken languages, brought into view. */
export function tongue(code) {
  const o = document.querySelector('[role=option][data-value="' + code + '"]'); if (!o) return null;
  o.scrollIntoView({ block: 'center' }); const r = o.getBoundingClientRect(); return r.height > 0 ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
}

/** People asking to be let in, each with the place of its own "Admit" button. */
export function knocks() {
  const seen = (e) => e.getBoundingClientRect().height > 0, out = [];
  for (const b of [...document.querySelectorAll('button,[role=button]')].filter(seen)) {
    const l = b.getAttribute('aria-label') || '', t = (b.innerText || '').trim(); if (!/^Admit(?! all)/i.test(l) && !/^Admit$/i.test(t)) continue;
    let name = l.replace(/^Admit\s*/i, '').trim();
    for (let p = b.parentElement, i = 0; !name && p && i < 5; p = p.parentElement, i++) { const m = /^(.+?)\s+(?:wants to join|is asking to join)/im.exec(p.innerText || '') || /wants to join this call\s*\n+\s*(.+)/i.exec(p.innerText || ''); if (m) name = m[1].trim(); else { const s = [...p.querySelectorAll('span,div')].map((x) => (x.children.length ? '' : (x.textContent || '').trim())).find((x) => x && !/^(Admit|Deny|View|Deny entry)$/i.test(x) && !/wants to join|asking to join/i.test(x)); if (s && i >= 1) name = s; } }
    const r = b.getBoundingClientRect(); out.push({ name, x: r.x + r.width / 2, y: r.y + r.height / 2 });
  }
  return out;
}

/** Who is in the call, what was written in its chat and what the captions show now. */
export function read(me) {
  const clean = (s) => (s || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim(), names = new Map();
  for (const t of document.querySelectorAll('[data-participant-id]')) {
    const n = clean(t.querySelector('[data-self-name]')?.textContent || [...t.querySelectorAll('span.notranslate')].map((x) => clean(x.textContent)).find(Boolean) || t.getAttribute('aria-label')); if (!n || /presentation|presenting/i.test(n) || t.querySelector('button[aria-label*="presentation" i]')) continue; // what is being shown has a picture of its own, under the name of whoever shows it
    const self = /^You$|\(You\)/i.test(n) || (!!me && n === me) || !!t.querySelector('button[aria-label^="Backgrounds and effects" i],button[aria-label="Reframe" i]'); // only one's own picture has these
    if (!names.has(t.dataset.participantId)) names.set(t.dataset.participantId, { name: n.replace(/\s*\(You\)$/i, ''), self });
  }
  const chat = [...document.querySelectorAll('[data-message-id]:not(button)')].map((m) => { // the pin button of a message carries the same id
    let who = clean(m.closest('[data-sender-name]')?.dataset.senderName || m.closest('[data-sender-id]')?.querySelector('[data-sender-name]')?.dataset.senderName), mine = false;
    if (!who) { // a run of messages has one heading: the name and the hour, and one's own run has the hour alone
      const time = m.closest('[jsname=Ypafjf]')?.querySelector('[jsname=biJjHb]'), head = time?.parentElement;
      if (head) { who = clean([...head.children].filter((x) => x !== time).map((x) => x.textContent).join(' ')); mine = !who; }
    }
    return { id: m.dataset.messageId, who, self: mine || /^You$/i.test(who), text: clean(m.querySelector('[jsname=dTKtvb]')?.innerText || m.innerText) };
  }).filter((m) => m.id && m.text);
  const region = document.querySelector('[role=region][aria-label*="aption" i]') || document.querySelector('[jsname=dsyhDe]'), captions = [];
  for (const b of region ? region.querySelectorAll(':scope > div, :scope > div > div[class]') : []) {
    const who = clean(b.querySelector('.NWpY1d, .xoMHSc, .KcIKyf, [data-speaker-name]')?.textContent); if (!who) continue;
    const all = clean(b.innerText); if (all.length <= who.length) continue;
    captions.push({ who, self: /^You$/i.test(who) || (!!me && who === me), text: clean(all.startsWith(who) ? all.slice(who.length) : all) });
  }
  return { people: [...names.values()], chat: chat.slice(-30), captions: captions.slice(-4) };
}
