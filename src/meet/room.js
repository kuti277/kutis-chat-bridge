import * as page from './roompage.js';

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** One Google Meet call, in a tab of the bridge's own signed-in Chrome. It only knows how to work the page; who may do what is decided by the caller. */
export function createRoom({ browser, url, me = '', speech = 'iw-IL', log = () => {} }) {
  let target = '', sid = '', ready = false, gone = false, off = null, tongued = false, tries = 0, told = 0, peeked = 0;
  const cmd = (method, params, ms) => browser.send(method, params, sid, ms);
  async function run(fn, ...a) {
    const r = await cmd('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(a)})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] || r.exceptionDetails.text);
    return r.result.value;
  }
  async function click(p) { await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y }); for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 }); }
  async function tap(what, ms = 0) { const end = Date.now() + ms; for (;;) { const p = await run(page.place, what).catch(() => null); if (p) { await click(p); return true; } if (Date.now() >= end) return false; await wait(250); } }
  const state = () => run(page.state).catch(() => ({}));

  return {
    url,
    open: () => !!sid && !gone,
    async start() {
      off = browser.on((e) => { if (e.method === 'closed' || (e.method === 'Target.targetDestroyed' && e.params.targetId === target) || (e.method === 'Inspector.targetCrashed' && e.sessionId === sid)) gone = true; });
      target = (await browser.send('Target.createTarget', { url: 'about:blank', width: 1280, height: 800, newWindow: true })).targetId;
      sid = (await browser.send('Target.attachToTarget', { targetId: target, flatten: true })).sessionId;
      await cmd('Page.enable'); await cmd('Runtime.enable'); await browser.send('Target.setDiscoverTargets', { discover: true }).catch(() => {});
      await cmd('Page.navigate', { url });
    },
    state,
    /** Presses whatever stands between the bridge and the call: mute, notices, and the join button itself. */
    async join() {
      ready = false;
      for (const what of ['dismiss', 'mic', 'cam']) { if (await tap(what)) await wait(300); }
      return tap('join');
    },
    /** Once inside: the chat panel is opened so its messages are in the page, and captions are turned on so speech is too. */
    async prepare() {
      const s = await state(); if (!s.joined || (ready && s.chat && s.captions)) return;
      if (!s.chat) { await tap('dismiss'); await tap('chat'); await wait(500); } if (!s.captions) { await tap('captions'); await wait(400); }
      if (speech && !tongued && (await state()).captions) { // captions are written in one language only: the one people here speak
        await wait(500); if (await tap('speech')) { await wait(700); const p = await run(page.tongue, speech).catch(() => null); if (p) { await wait(300); await click(p); tongued = true; await wait(500); } else await cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); }
      }
      const now = await state(), said = !speech || tongued || ++tries > 15; ready = now.chat && now.captions && said; if ((!now.chat || !now.captions) && Date.now() - told > 60_000 && (told = Date.now())) log('info', `בשיחה חסר: ${[!now.chat && 'צ\'אט', !now.captions && 'כתוביות'].filter(Boolean).join(', ')}`);
    },
    async read() {
      await tap('stay'); const st = await state(); let knocks = await run(page.knocks).catch(() => []);
      if (!knocks.length && st.joined && Date.now() - peeked > 5000 && await tap('waiting')) { peeked = Date.now(); await wait(900); knocks = await run(page.knocks).catch(() => []); } // the names of those who wait are in the list of people, which takes the place of the chat for a moment
      return { ...st, panel: !!st.chat, ...(await run(page.read, me).catch(() => ({ people: [], chat: [], captions: [] }))), knocks };
    },
    async admit(name) { const k = (await run(page.knocks)).find((x) => x.name === name); if (k) await click(k); return !!k; },
    /** Shows the browser tab to the call. Chrome picks the tab by its title by itself, so no window asks which one. */
    async present() {
      if ((await state()).presenting) return true;
      if (!await tap('present', 3000)) return false;
      await wait(600); await tap('tab'); // newer pages ask first what to share
      for (let i = 0; i < 20; i++) { if ((await state()).presenting) return true; await wait(300); }
      return false;
    },
    async unpresent() { return tap('unpresent'); },
    async say(text) {
      for (const part of String(text).match(/[\s\S]{1,450}/g) || []) {
        if (!await tap('box')) { await tap('chat'); await wait(500); if (!await tap('box', 2000)) return false; }
        await cmd('Input.insertText', { text: part.replace(/\n/g, ' · ') });
        for (const type of ['keyDown', 'keyUp']) await cmd('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
        await wait(200);
      }
      return true;
    },
    async reload() { ready = false; await cmd('Page.navigate', { url }); },
    /** For looking at the page while fixing it: runs a function in it, or takes its picture. */
    peek: (fn, ...a) => run(fn, ...a), press: (p) => click(p),
    shot: async () => Buffer.from((await cmd('Page.captureScreenshot', { format: 'jpeg', quality: 60 })).data, 'base64'),
    async stop() {
      off?.(); off = null; const t = target;
      if (t && !gone) { await tap('leave').catch(() => {}); await wait(300); await browser.send('Target.closeTarget', { targetId: t }).catch(() => {}); }
      target = ''; sid = '';
    },
  };
}
