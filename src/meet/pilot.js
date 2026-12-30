import * as page from './pilotpage.js';
import { HELP } from './commands.js';
import { LOGO, MARK } from './logo.js';

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
/** The tab is found for the call by this title, so it is the title of the opening page and of nothing else. */
export const TITLE = 'KUTIS-BROWSER-VIEW';
const VIEWS = { phone: { width: 412, height: 780, scale: 2, mobile: true }, wide: { width: 1280, height: 720, scale: 1, mobile: false } };
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const LEVELS = [0.75, 1, 1.25, 1.5, 2];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const HOME = 'דף הבית';
/** The opening page fits one phone screen, so it shows the few things to begin with; the whole list comes on request. */
const FIRST = ['פתח יוטיוב / פתח ynet.co.il', 'חפש לי (ואז אומרים או כותבים מה)', 'לחץ 7 (המספר שליד הקישור)', 'למטה / למעלה / חזור', 'עכבר (ואז: ימינה, שמאלה, לחץ כאן)', 'רשימה (כל האפשרויות)', 'סגור'];
const homePage = (title, name) => `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<body style="margin:0;font-family:Arial,sans-serif;background:#fff;color:#202124"><div style="padding:18px 18px 26px;max-width:620px;margin:0 auto">
<img alt="קותיס מערכות תקשורת" src="${LOGO}" style="display:block;width:78%;max-width:380px;margin:6px auto 14px">
<h1 style="margin:0 0 4px;font-size:24px;text-align:center">שלום${name ? ` ${esc(name)}` : ''}</h1>
<p style="font-size:17px;margin:0 0 14px;text-align:center;color:#444">הדפדפן מוכן. כותבים בצ'אט של השיחה או אומרים בקול מה לעשות:</p>
<div style="background:#f1f3f4;border-radius:22px;padding:11px 18px;font-size:17px;color:#5f6368;margin:0 0 14px">חפש מזג אוויר בירושלים</div>
<ul style="font-size:17px;line-height:1.75;padding-inline-start:22px;margin:0">${FIRST.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>
<p style="margin:18px 0 0;font-size:14px;color:#5f6368;text-align:center">גלישה אנונימית: בלי חשבונות, בלי סיסמאות שמורות, והכול נמחק בסוף השיחה.</p>
<p style="margin:8px 0 0;font-size:14px;color:#5f6368;text-align:center">קותיס מערכות תקשורת</p></div></body></html>`;

/**
 * One browser tab that a caller drives. It lives in its own empty profile inside the bridge's Chrome: it shares the
 * window that is on the call, and none of the Google sign-in. Every request it makes is checked by the guard first.
 */
export function createPilot({ browser, guard, proxy = '', view = 'phone', name = '', search = 'https://duckduckgo.com/?q=', title = TITLE, log = () => {} }) {
  let ctx = '', target = '', sid = '', off = null, loading = false, hints = true, level = 1, marks = [], frame = '', closed = false, refused = 0, last = null;
  const mouse = { x: 0.5, y: 0.5, on: false }; // parts of the screen, not dots: a site made for computers is drawn much wider than one made for phones
  const kids = new Set(), v = VIEWS[view] || VIEWS.phone;
  const cmd = (method, params, s = sid, ms) => browser.send(method, params, s, ms);
  async function run(fn, ...a) {
    const r = await cmd('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(a)})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] || r.exceptionDetails.text);
    return r.result.value;
  }
  const quiet = (p) => p.catch(() => undefined);

  /** Every request of the tab, and of the frames and workers inside it, stops here until the guard answers. */
  async function paused(e) {
    const { requestId, request, resourceType, frameId } = e.params, top = resourceType === 'Document' && frameId === frame && e.sessionId === sid;
    const why = await guard.check(request.url, top).catch(() => 'בדיקת הכתובת נכשלה');
    if (!why) {
      const safe = guard.safe?.(request.url); // the site's own filter is switched on too: its "safe search" in the address, its restricted mode in a header
      if (safe?.url && resourceType === 'Document') return quiet(cmd('Fetch.fulfillRequest', { requestId, responseCode: 302, responseHeaders: [{ name: 'Location', value: safe.url }] }, e.sessionId));
      if (safe?.headers) return quiet(cmd('Fetch.continueRequest', { requestId, headers: Object.entries({ ...request.headers, ...safe.headers }).map(([name, value]) => ({ name, value: String(value) })) }, e.sessionId));
      return quiet(cmd('Fetch.continueRequest', { requestId }, e.sessionId));
    }
    if (top) { log('info', `נחסם: ${why}`); setTimeout(() => { quiet(say(why, true)); }, 600); }
    return quiet(cmd('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, e.sessionId));
  }
  async function adopt(e) {
    const s = e.params.sessionId, info = e.params.targetInfo;
    if (info.type === 'page') { // a window the site opened anyway: its address moves to the one tab that is on the call
      if (/^https?:/.test(info.url)) quiet(cmd('Page.navigate', { url: info.url }));
      return quiet(browser.send('Target.closeTarget', { targetId: info.targetId }));
    }
    kids.add(s);
    await quiet(cmd('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, s));
    await quiet(cmd('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, s));
    return quiet(cmd('Runtime.runIfWaitingForDebugger', {}, s));
  }
  function onEvent(e) {
    if (e.method === 'closed') { closed = true; return; }
    if (e.sessionId !== sid && !kids.has(e.sessionId)) return;
    if (e.method === 'Fetch.requestPaused') paused(e);
    else if (e.method === 'Target.attachedToTarget') adopt(e);
    else if (e.method === 'Target.detachedFromTarget') kids.delete(e.params.sessionId);
    else if (e.sessionId !== sid) return;
    else if (e.method === 'Page.frameStartedLoading' && e.params.frameId === frame) loading = true;
    else if (e.method === 'Page.loadEventFired' || (e.method === 'Page.frameStoppedLoading' && e.params.frameId === frame)) { loading = false; strip(); }
    else if (e.method === 'Page.downloadWillBegin') { refused++; log('info', 'נחסמה הורדת קובץ'); quiet(say('הורדת קבצים חסומה', true)); }
    else if (e.method === 'Page.fileChooserOpened') { refused++; quiet(say('אי אפשר לצרף קבצים מכאן', true)); }
    else if (e.method === 'Page.javascriptDialogOpening') quiet(cmd('Page.handleJavaScriptDialog', { accept: e.params.type !== 'beforeunload' ? e.params.type !== 'prompt' : true }));
  }

  const size = () => ({ width: Math.round(v.width / level), height: Math.round(v.height / level), deviceScaleFactor: v.scale * level, mobile: v.mobile });
  async function settle(ms = 10_000) {
    await wait(350); const end = Date.now() + ms;
    while (loading && Date.now() < end) await wait(150);
    await wait(loading ? 0 : 350);
  }
  const strip = () => quiet(run(page.bar, MARK, HOME));
  async function redraw() { await strip(); marks = await run(page.mark, hints).catch(() => []); if (mouse.on) { const p = await spot(); await quiet(run(page.pointer, p.x, p.y, true, p.k)); } return marks; }
  /** Where the pointer stands on the page that is open now. */
  async function spot() { const w = await run(page.where).catch(() => ({})), s = size(), W = w.w || s.width, H = w.h || s.height; return { x: Math.round(mouse.x * W), y: Math.round(mouse.y * H), k: W / s.width }; }
  async function say(text, bad = false, ms = 5000) { return run(page.note, text, bad, ms).catch(() => false); }
  async function press(p) {
    await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  }
  async function key(k) {
    const K = { Enter: [13, '\r'], Escape: [27], Tab: [9], Backspace: [8] }[k]; if (!K) return;
    await cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: K[0], ...(K[1] ? { text: K[1] } : {}) });
    await cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: K[0] });
  }
  async function go(url) {
    const why = await guard.check(url, true); if (why) return { ok: false, say: why };
    loading = true; const r = await cmd('Page.navigate', { url });
    if (r.errorText && !/ERR_ABORTED/.test(r.errorText)) { loading = false; return { ok: false, say: /BLOCKED_BY_CLIENT/.test(r.errorText) ? 'האתר נחסם' : 'האתר לא נפתח' }; }
    return { ok: true, say: `פותח: ${new URL(url).hostname.replace(/^www\./, '')}` };
  }
  async function home() {
    frame = (await cmd('Page.getFrameTree')).frameTree.frame.id;
    if ((await run(page.where).catch(() => ({}))).url !== 'about:blank') { await cmd('Page.navigate', { url: 'about:blank' }); await settle(3000); frame = (await cmd('Page.getFrameTree')).frameTree.frame.id; }
    await cmd('Page.setDocumentContent', { frameId: frame, html: homePage(HOME, name) }); loading = false; await strip();
  }

  /** Searches inside the site that is open, the way a person would: in its own search box. Null when it has none. */
  async function inSite(q) {
    const w = await run(page.where).catch(() => ({})); if (!/^https?:/.test(w.url || '')) return null;
    try { if (new URL(w.url).hostname === new URL(search).hostname) return null; } catch { /* a search address that is not an address */ }
    let f = await run(page.searchField).catch(() => null);
    if (f?.opener) { await press(f); await wait(800); f = await run(page.searchField).catch(() => null); }
    if (!f?.field) return null;
    await press(f); await wait(250); await quiet(run(page.empty)); await cmd('Input.insertText', { text: q }); await wait(200); await key('Enter');
    return { ok: true, say: `מחפש באתר: ${q}` };
  }
  const STEP = { small: 0.25, big: 2.5 };
  async function move(a) {
    const far = (/left|right/.test(a.to) ? 0.14 : 0.1) * (STEP[a.size] || 1); mouse.on = true;
    mouse.x = Math.min(0.98, Math.max(0.02, mouse.x + (a.to === 'right' ? far : a.to === 'left' ? -far : 0)));
    mouse.y = Math.min(0.98, Math.max(0.08, mouse.y + (a.to === 'down' ? far : a.to === 'up' ? -far : 0)));
    const p = await spot(); await quiet(cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y })); return { ok: true, say: '' };
  }

  const ACTS = {
    open: (a) => go(a.url),
    move,
    mouse: async (a) => { mouse.on = a.on; if (!a.on) await quiet(run(page.pointer, 0, 0, false)); return { ok: true, say: a.on ? 'מזיזים: ימינה, שמאלה, זוז למעלה, זוז למטה, עוד קצת. לוחצים: לחץ כאן' : 'העכבר הוסתר' }; },
    again: async (a) => { const b = last || { do: 'scroll', to: 'down' }; return ACTS[b.do]({ ...b, ...(a.size ? { size: a.size } : {}) }); },
    search: async (a) => { const no = guard.word?.(a.q); if (no) return { ok: false, say: no }; if (!a.web && !a.first) { const r = await inSite(a.q); if (r) return r; if (a.here) return { ok: false, say: 'לא מצאתי באתר הזה מקום לחפש' }; } const first = !!a.first && /^https:\/\/duckduckgo\.com\//.test(search); return go(search + encodeURIComponent((first ? '\\' : '') + a.q)).then((r) => (r.ok ? { ok: true, say: `${first ? 'פותח' : 'מחפש'}: ${a.q}` } : r)); }, // this search site goes straight to its first result when the words start with a backslash
    back: async () => { const h = await cmd('Page.getNavigationHistory'); if (h.currentIndex < 1) return { ok: false, say: 'אין דף קודם' }; loading = true; await cmd('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex - 1].id }); return { ok: true, say: 'חוזר אחורה' }; },
    forward: async () => { const h = await cmd('Page.getNavigationHistory'); if (h.currentIndex >= h.entries.length - 1) return { ok: false, say: 'אין דף הבא' }; loading = true; await cmd('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex + 1].id }); return { ok: true, say: 'קדימה' }; },
    reload: async () => { loading = true; await cmd('Page.reload'); return { ok: true, say: 'מרענן' }; },
    home: async () => { await home(); return { ok: true, say: '' }; },
    scroll: async (a) => {
      if (a.to === 'top' || a.to === 'bottom') { await run(page.jump, a.to); return { ok: true, say: a.to === 'top' ? 'ראש הדף' : 'סוף הדף' }; }
      const s = size(); await cmd('Input.dispatchMouseEvent', { type: 'mouseWheel', x: s.width / 2, y: s.height / 2, deltaX: 0, deltaY: (a.to === 'up' ? -1 : 1) * Math.round(s.height * 0.8) });
      return { ok: true, say: a.to === 'up' ? 'למעלה' : 'למטה' };
    },
    click: async (a) => {
      if (a.here) { if (!mouse.on) return { ok: false, say: 'אין עכבר על המסך. כדי להציג אותו: עכבר' }; await press(await spot()); return { ok: true, say: 'לוחץ' }; }
      if (a.n != null) { await redraw(); const m = marks.find((x) => x.n === a.n); if (!m) return { ok: false, say: `אין מספר ${a.n} על המסך` }; await press(m); return { ok: true, say: `לוחץ ${a.n}${m.label ? `: ${m.label.slice(0, 30)}` : ''}` }; }
      const p = await run(page.find, a.text); if (!p) return { ok: false, say: `לא מצאתי בדף: ${a.text}` };
      await wait(250); const again = await run(page.find, a.text).catch(() => null); await press(again || p); return { ok: true, say: `לוחץ: ${p.label || a.text}` };
    },
    type: async (a) => {
      const no = guard.word?.(a.text); if (no) return { ok: false, say: no };
      if (a.n != null) { await redraw(); const m = marks.find((x) => x.n === a.n); if (!m) return { ok: false, say: `אין מספר ${a.n} על המסך` }; await press(m); await wait(200); }
      else if (!(await run(page.where)).field) { const f = await run(page.firstField); if (!f) return { ok: false, say: 'אין בדף תיבה לכתוב בה. אפשר ללחוץ קודם על המספר שלה' }; await press(f); await wait(200); }
      await cmd('Input.insertText', { text: a.text }); if (a.enter) { await wait(150); await key('Enter'); }
      return { ok: true, say: `כותב: ${a.text.slice(0, 40)}` };
    },
    key: async (a) => { await key(a.key); return { ok: true, say: a.key === 'Enter' ? 'שולח' : '' }; },
    clear: async () => ((await run(page.empty)) ? { ok: true, say: 'נמחק' } : { ok: false, say: 'אין תיבה מסומנת' }),
    zoom: async (a) => {
      const i = a.by === 0 ? 1 : Math.min(LEVELS.length - 1, Math.max(0, LEVELS.indexOf(level) + a.by)); level = LEVELS[i];
      await cmd('Emulation.setDeviceMetricsOverride', size()); return { ok: true, say: a.by > 0 ? 'מגדיל' : a.by < 0 ? 'מקטין' : 'גודל רגיל' };
    },
    hints: async (a) => { hints = a.on; return { ok: true, say: a.on ? 'מספרים מוצגים' : 'מספרים מוסתרים' }; },
    help: async () => ({ ok: true, say: HELP.join('\n'), ms: 15_000 }),
  };

  return {
    title,
    running: () => !!sid && !closed,
    /** Opens the tab on its opening page. From then on it can be found for the call by its title. */
    async start() {
      off = browser.on(onEvent);
      ctx = (await browser.send('Target.createBrowserContext', { disposeOnDetach: false, ...(proxy ? { proxyServer: proxy, proxyBypassList: '<-loopback>' } : {}) })).browserContextId; // with the door given, nothing leaves the tab except through it, this computer's own addresses included
      target = (await browser.send('Target.createTarget', { url: 'about:blank', browserContextId: ctx, width: v.width, height: v.height, newWindow: true })).targetId;
      sid = (await browser.send('Target.attachToTarget', { targetId: target, flatten: true })).sessionId;
      await cmd('Page.enable'); await cmd('Runtime.enable');
      await cmd('Emulation.setDeviceMetricsOverride', size());
      if (v.mobile) { await cmd('Emulation.setUserAgentOverride', { userAgent: PHONE_UA, platform: 'Linux armv8l', acceptLanguage: 'he-IL,he;q=0.9,en;q=0.6' }); await quiet(cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })); }
      else { const ua = (await browser.send('Browser.getVersion')).userAgent; if (/Headless/.test(ua)) await cmd('Emulation.setUserAgentOverride', { userAgent: ua.replace('HeadlessChrome', 'Chrome'), acceptLanguage: 'he-IL,he;q=0.9,en;q=0.6' }); } // a site must not treat the caller as a robot
      await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(${page.oneWindow})()` });
      await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `addEventListener('DOMContentLoaded', () => { (${page.bar})(${JSON.stringify(MARK)}, ${JSON.stringify(HOME)}); })` }); // the strip is there from the first moment of every page
      // nothing a site offers is saved on the bridge's computer, nothing from that computer can be handed to a site, and a site is given none of its devices
      await browser.send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId: ctx, eventsEnabled: true });
      await quiet(cmd('Page.setInterceptFileChooserDialog', { enabled: true }));
      for (const name of ['geolocation', 'notifications', 'camera', 'microphone', 'clipboard-read', 'display-capture', 'midi', 'idle-detection', 'local-fonts', 'window-management', 'background-sync', 'persistent-storage']) await quiet(browser.send('Browser.setPermission', { permission: { name }, setting: 'denied', browserContextId: ctx }));
      await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(${page.noPeers})()` });
      await cmd('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
      await cmd('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
      await home();
    },
    /** Carries out one action and tells, in a few words, what happened. The words also go on the screen itself. */
    async act(a) {
      if (!sid || closed) return { ok: false, say: 'הדפדפן סגור' };
      const fn = ACTS[a.do]; if (!fn) return { ok: false, say: 'פעולה לא מוכרת' };
      if (a.do === 'move' || a.do === 'scroll') last = a;
      let r; try { r = await fn(a); } catch (e) { log('error', `פעולה ${a.do}: ${e.message}`); r = { ok: false, say: 'הפעולה לא הצליחה' }; }
      await settle(); if (a.do !== 'home') await redraw(); if (r.say) await say(r.say, !r.ok, r.ms);
      return r;
    },
    say,
    refused: () => refused,
    /** Wears the title by which Chrome finds this tab for the call, or takes it off again. */
    badge: (on) => quiet(run((t) => { if (t) { if (window.kutisTitle == null) window.kutisTitle = document.title; document.title = t; } else if (window.kutisTitle != null) { document.title = window.kutisTitle; window.kutisTitle = null; } return true; }, on ? title : '').then(() => wait(120))),
    mouse: () => ({ ...mouse }),
    marks: () => redraw(),
    text: (max) => run(page.readable, max).catch(() => ''),
    where: () => run(page.where).catch(() => ({})),
    shot: async () => Buffer.from((await cmd('Page.captureScreenshot', { format: 'jpeg', quality: 60 })).data, 'base64'),
    async stop() {
      off?.(); off = null; const c = ctx; ctx = ''; sid = ''; kids.clear();
      if (c && !closed) await quiet(browser.send('Target.disposeBrowserContext', { browserContextId: c }));
    },
  };
}
