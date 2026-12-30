/* Functions that run inside whatever site the caller is looking at. Each one stands alone: it is sent to the page as text. */

/** Runs in every new document, before the site's own scripts: a link or a script that wants a new window gets this one, because only this tab is on the call. */
export function oneWindow() {
  window.open = (u) => { if (u) location.href = u; return window; };
  addEventListener('click', (e) => { const a = e.target instanceof Element ? e.target.closest('a[target],area[target]') : null; if (a) a.removeAttribute('target'); }, true);
  addEventListener('submit', (e) => { if (e.target instanceof Element) e.target.removeAttribute('target'); }, true);
}

/** Direct connections between browsers are not needed for reading sites, and they are a way around the check of addresses. */
export function noPeers() { for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate']) { try { Object.defineProperty(window, k, { value: undefined, configurable: false, writable: false }); } catch { /* already gone */ } } }

/**
 * Numbers everything in view that can be pressed or typed into, and with `show` draws the numbers beside them.
 * Returns the list, so "press 7" can be turned into a place on the screen.
 */
export function mark(show) {
  const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=option],[contenteditable=""],[contenteditable=true],[onclick]';
  let host = document.getElementById('kutis-marks');
  if (!host) { host = document.createElement('div'); host.id = 'kutis-marks'; host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483646'; host.attachShadow({ mode: 'open' }); document.documentElement.append(host); }
  const zoom = 1, W = innerWidth, H = innerHeight, out = [], taken = [];
  for (const e of document.querySelectorAll(SEL)) {
    if (out.length >= 99) break;
    const r = e.getBoundingClientRect(); if (r.width < 6 || r.height < 6 || r.bottom < 2 || r.top > H - 2 || r.right < 2 || r.left > W - 2) continue;
    const st = getComputedStyle(e); if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0 || e.disabled) continue;
    const x = Math.min(W - 3, Math.max(3, r.left + r.width / 2)), y = Math.min(H - 3, Math.max(3, r.top + Math.min(r.height / 2, 40))), top = document.elementFromPoint(x, y);
    if (top && top !== e && !e.contains(top) && !top.contains(e) && top.id !== 'kutis-marks') continue; // covered by something else
    if (taken.some((t) => t.e.contains(e) && Math.abs(t.x - x) < 8 && Math.abs(t.y - y) < 8)) continue; // a button inside a link is one thing to press
    const field = /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) || e.isContentEditable;
    const label = (e.getAttribute('aria-label') || (field ? e.placeholder || e.labels?.[0]?.innerText || e.name : e.innerText) || e.title || e.querySelector('img[alt]')?.alt || e.value || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    taken.push({ e, x, y }); out.push({ n: out.length + 1, x: x * zoom, y: y * zoom, left: r.left, top: r.top, label, kind: field ? (e.tagName === 'SELECT' ? 'select' : 'field') : 'link' });
  }
  const size = W < 600 ? 15 : 13;
  // built piece by piece: sites such as YouTube forbid a page to be filled from a string of HTML
  host.shadowRoot.replaceChildren(...(show ? out : []).map((o) => { const b = document.createElement('b'); b.textContent = o.n; b.style.cssText = `position:fixed;font:bold ${size}px/1.25 Arial,sans-serif;background:#ffe14d;color:#000;border:1px solid #7a5d00;border-radius:4px;padding:0 4px;box-shadow:0 1px 2px #0006;direction:ltr;left:${Math.max(0, Math.min(W - 26, o.left - 2))}px;top:${Math.max(0, Math.min(H - 20, o.top - 4))}px`; return b; }));
  return out.map(({ left, top, ...o }) => o);
}

/** The thing whose caption fits these words best, brought into view. Null when nothing fits. */
export function find(text) {
  const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[onclick],label';
  const want = text.replace(/\s+/g, ' ').trim().toLowerCase(), zoom = 1; let best = null, score = 0;
  for (const e of document.querySelectorAll(SEL)) {
    const r = e.getBoundingClientRect(); if (r.width < 4 || r.height < 4) continue; const st = getComputedStyle(e); if (st.visibility === 'hidden' || st.display === 'none') continue;
    for (const raw of [e.innerText, e.getAttribute('aria-label'), e.placeholder, e.title, e.value, e.querySelector?.('img[alt]')?.alt]) {
      const t = (raw || '').replace(/\s+/g, ' ').trim().toLowerCase(); if (!t) continue;
      const s = t === want ? 100 : t.startsWith(want) ? 80 - Math.min(30, t.length - want.length) : t.includes(want) ? 50 - Math.min(30, (t.length - want.length) / 2) : 0;
      if (s > score) { score = s; best = e; }
    }
  }
  if (!best) return null;
  best.scrollIntoView({ block: 'center', inline: 'center' }); const r = best.getBoundingClientRect();
  return { x: (r.left + r.width / 2) * zoom, y: (r.top + Math.min(r.height / 2, 40)) * zoom, label: (best.innerText || best.getAttribute('aria-label') || best.placeholder || '').replace(/\s+/g, ' ').trim().slice(0, 60) };
}

/** A line at the bottom of the screen: what was heard and what was done. The caller sees it in the call itself. */
export function note(text, bad, ms) {
  let host = document.getElementById('kutis-note');
  if (!host) { host = document.createElement('div'); host.id = 'kutis-note'; host.style.cssText = 'all:initial;position:fixed;left:0;right:0;bottom:0;pointer-events:none;z-index:2147483647'; host.attachShadow({ mode: 'open' }); document.documentElement.append(host); }
  const d = document.createElement('div'); d.dir = 'rtl'; d.textContent = text;
  d.style.cssText = `font:bold ${innerWidth < 600 ? 17 : 16}px/1.4 Arial,sans-serif;color:#fff;background:${bad ? '#a11' : '#0b3d2e'}e6;padding:8px 12px;text-align:center;white-space:pre-line`;
  host.shadowRoot.replaceChildren(d); clearTimeout(window.kutisNoteTimer); window.kutisNoteTimer = setTimeout(() => host.shadowRoot.replaceChildren(), ms || 5000);
  return true;
}

/**
 * The strip at the top that makes the picture read as a browser: the logo and the address of the page. It is drawn over
 * the page, so the page is moved down by its height, and so is whatever the site pins to the top of the window.
 */
export function bar(mark, home) {
  const H = 44, root = document.documentElement; if (!root || window.top !== window) return false;
  let host = document.getElementById('kutis-bar');
  if (!host) {
    host = document.createElement('div'); host.id = 'kutis-bar'; host.style.cssText = 'all:initial;position:fixed;left:0;right:0;top:0;height:' + H + 'px;pointer-events:none;z-index:2147483647'; host.attachShadow({ mode: 'open' });
    const el = (tag, css, ns) => { const e = ns ? document.createElementNS(ns, tag) : document.createElement(tag); if (css) e.style.cssText = css; return e; }, SVG = 'http://www.w3.org/2000/svg'; // built piece by piece: some sites forbid writing markup as text
    const row = el('div', 'box-sizing:border-box;height:' + H + 'px;display:flex;align-items:center;gap:8px;padding:0 8px;background:#fff;border-bottom:1px solid #dadce0;direction:rtl'), img = el('img', 'height:26px;flex:none');
    const pill = el('div', 'flex:1;min-width:0;height:30px;border-radius:15px;background:#f1f3f4;display:flex;align-items:center;gap:6px;padding:0 12px;direction:ltr;font:14px/30px Arial,sans-serif;color:#202124');
    const lock = el('svg', 'flex:none', SVG), path = el('path', '', SVG); lock.setAttribute('width', '12'); lock.setAttribute('height', '14'); lock.setAttribute('viewBox', '0 0 12 14'); path.setAttribute('fill', '#5f6368');
    path.setAttribute('d', 'M10 5H9V3.5a3 3 0 0 0-6 0V5H2a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1ZM4.5 3.5a1.5 1.5 0 0 1 3 0V5h-3Z'); lock.append(path);
    img.alt = ''; img.src = mark; pill.append(lock, el('span', 'overflow:hidden;white-space:nowrap;text-overflow:ellipsis')); row.append(img, pill); host.shadowRoot.append(row); root.append(host);
  }
  const web = /^https?:$/.test(location.protocol), line = host.shadowRoot.querySelector('span'), lock = host.shadowRoot.querySelector('svg');
  line.textContent = web ? location.host.replace(/^www\./, '') + (location.pathname.length > 1 ? location.pathname : '') : home; line.style.direction = web ? 'ltr' : 'rtl'; lock.style.display = location.protocol === 'https:' ? '' : 'none';
  if (root.style.getPropertyValue('margin-top') !== H + 'px') root.style.setProperty('margin-top', H + 'px', 'important');
  let n = 0;
  for (const e of document.body ? document.body.querySelectorAll('header,nav,div,section,aside,ul,form') : []) {
    if (++n > 4000) break; if (e.dataset.kutisDown || e.id === 'kutis-bar' || e.id === 'kutis-note' || e.id === 'kutis-marks') continue;
    const c = getComputedStyle(e); if (c.position !== 'fixed' && c.position !== 'sticky') continue;
    const top = parseFloat(c.top); if (Number.isNaN(top) || top >= H) continue;
    if (c.position === 'fixed' && e.getBoundingClientRect().top >= H) continue;
    e.dataset.kutisDown = '1'; e.style.setProperty('top', (top + H) + 'px', 'important');
  }
  return true;
}

/** The pointer that is moved by words: an arrow drawn over the page, at a place the bridge keeps. */
export function pointer(x, y, show, k = 1) {
  let host = document.getElementById('kutis-mouse'); if (!show) { host?.remove(); return true; }
  if (!host) {
    const SVG = 'http://www.w3.org/2000/svg', svg = document.createElementNS(SVG, 'svg'), ring = document.createElementNS(SVG, 'circle'), arrow = document.createElementNS(SVG, 'path');
    host = document.createElement('div'); host.id = 'kutis-mouse'; host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483647'; host.attachShadow({ mode: 'open' });
    svg.setAttribute('viewBox', '-22 -22 64 64'); svg.style.cssText = 'position:fixed;transition:left .15s,top .15s';
    ring.setAttribute('r', '18'); ring.setAttribute('fill', 'rgba(255,214,0,.35)'); ring.setAttribute('stroke', '#e11'); ring.setAttribute('stroke-width', '2');
    arrow.setAttribute('d', 'M0 0 L0 22 L6 17 L10 27 L14 25 L10 16 L18 16 Z'); arrow.setAttribute('fill', '#111'); arrow.setAttribute('stroke', '#fff'); arrow.setAttribute('stroke-width', '2');
    svg.append(ring, arrow); host.shadowRoot.append(svg); document.documentElement.append(host);
  }
  const svg = host.shadowRoot.firstChild; svg.setAttribute('width', 64 * k); svg.setAttribute('height', 64 * k); svg.style.margin = `${-22 * k}px 0 0 ${-22 * k}px`; svg.style.left = x + 'px'; svg.style.top = y + 'px'; return true;
}

/** Where this site lets one search: its search box if it is in view, and otherwise the button that brings the box up. */
export function searchField() {
  const seen = (e) => { const r = e.getBoundingClientRect(), c = getComputedStyle(e); return r.width > 30 && r.height > 10 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && c.visibility !== 'hidden' && c.display !== 'none' && Number(c.opacity) > 0.05; };
  const mid = (e, extra) => { const r = e.getBoundingClientRect(); return { x: Math.round(Math.max(2, Math.min(innerWidth - 2, r.x + r.width / 2))), y: Math.round(r.y + r.height / 2), ...extra }; };
  const word = /search|חיפוש|חפש/i, names = /^(q|s|query|search|search_query|searchword|keyword|keywords|term|text|k)$/i;
  const boxes = [...document.querySelectorAll('input,textarea,[role=searchbox],[role=combobox]')].filter((e) => !/^(hidden|password|email|tel|number|checkbox|radio|submit|button|file|date)$/i.test(e.type || '') && !e.disabled && !e.readOnly);
  const is = (e) => e.type === 'search' || e.getAttribute('role') === 'searchbox' || names.test(e.name || '') || word.test([e.getAttribute('aria-label'), e.placeholder, e.id, e.title, e.className && String(e.className)].join(' ')) || !!e.closest('[role=search],form[action*="search" i]');
  const box = boxes.filter(is).find(seen); if (box) return mid(box, { field: true });
  const opener = [...document.querySelectorAll('button,a,[role=button],[role=link],summary')].filter((e) => word.test([e.getAttribute('aria-label'), e.title, e.id, e.className && String(e.className), (e.innerText || '').trim().slice(0, 20)].join(' '))).find((e) => { const r = e.getBoundingClientRect(); return r.width > 12 && r.height > 12 && r.top < innerHeight && r.bottom > 0 && getComputedStyle(e).visibility !== 'hidden'; });
  return opener ? mid(opener, { opener: true }) : null;
}

/** What a person would read on this page, without menus and scripts. */
export function readable(max) {
  const main = document.querySelector('article') || document.querySelector('main,[role=main]') || document.body; if (!main) return '';
  const drop = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'NAV', 'FOOTER', 'HEADER', 'ASIDE', 'FORM', 'BUTTON', 'SVG', 'IFRAME']), out = [];
  (function walk(n) { for (const c of n.childNodes) { if (c.nodeType === 3) { const t = c.data.replace(/\s+/g, ' ').trim(); if (t) out.push(t); } else if (c.nodeType === 1 && !drop.has(c.tagName.toUpperCase()) && c.id !== 'kutis-marks' && c.id !== 'kutis-note' && c.id !== 'kutis-bar' && c.id !== 'kutis-mouse' && getComputedStyle(c).display !== 'none') { walk(c); if (/^(P|DIV|H[1-6]|LI|BR|TR|SECTION)$/.test(c.tagName)) out.push('\n'); } } })(main);
  return out.join(' ').replace(/ ?\n[ \n]*/g, '\n').trim().slice(0, max || 4000);
}

export function where() { const e = document.activeElement, field = !!e && (/^(TEXTAREA)$/.test(e.tagName) || (e.tagName === 'INPUT' && !/^(button|submit|checkbox|radio|file|image|reset|range|color)$/.test(e.type)) || e.isContentEditable); return { url: location.href, title: document.title, field, value: field ? String(e.value ?? e.innerText ?? '').slice(0, 200) : '', y: Math.round(scrollY), max: Math.max(0, document.documentElement.scrollHeight - innerHeight), w: innerWidth, h: innerHeight }; }
/** The first box on screen that text can be typed into. */
export function firstField() {
  const zoom = 1;
  for (const e of document.querySelectorAll('input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]):not([type=file]),textarea,[contenteditable=""],[contenteditable=true],[role=searchbox],[role=textbox]')) { const r = e.getBoundingClientRect(); if (r.width > 20 && r.height > 8 && r.top >= 0 && r.bottom <= innerHeight && getComputedStyle(e).visibility !== 'hidden' && !e.disabled) return { x: (r.left + r.width / 2) * zoom, y: (r.top + r.height / 2) * zoom }; }
  return null;
}
export function empty() { const e = document.activeElement; if (!e) return false; if ('value' in e && typeof e.select === 'function') { e.select(); } else if (e.isContentEditable) { getSelection().selectAllChildren(e); } else return false; document.execCommand('delete'); return true; }
export function jump(to) { scrollTo({ top: to === 'top' ? 0 : document.documentElement.scrollHeight, behavior: 'instant' }); return true; }
