import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const PLACES = process.platform === 'win32'
  ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean).flatMap((p) => [join(p, 'Google/Chrome/Application/chrome.exe')]).concat([process.env['PROGRAMFILES(X86)'], process.env.PROGRAMFILES].filter(Boolean).map((p) => join(p, 'Microsoft/Edge/Application/msedge.exe')))
  : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
export const findBrowser = () => (process.env.CHROME_PATH ? [process.env.CHROME_PATH] : PLACES).find((p) => existsSync(p)) || '';
const BASE = ['--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-features=Translate', ...(process.platform === 'linux' ? ['--password-store=basic'] : [])]; // on Linux the sign-in must be readable with and without a desktop
const AWAKE = ['--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'];
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

/**
 * A separate Chrome window with its own profile, never the user's own one.
 * Signing in happens in a plain window this program is not attached to. Afterwards the window is driven over a private
 * pipe and not over a network port, so no other program can reach the signed-in account through it.
 */
export function createBrowser({ dir, exe = findBrowser(), extra = [] }) {
  let child = null, plain = null, seq = 0, onEvent = () => {};
  const calls = new Map();
  const args = (more) => [`--user-data-dir=${dir}`, ...BASE, ...extra, ...more];
  const need = () => { if (!exe) throw new Error('לא נמצא Chrome או Edge במחשב'); mkdirSync(dir, { recursive: true }); };
  const gone = (p, ms) => (p.exitCode !== null || p.signalCode ? Promise.resolve(true) : Promise.race([new Promise((r) => { p.once('exit', () => r(true)); }), wait(ms).then(() => false)]));

  function send(method, params = {}, sessionId = undefined, ms = 30_000) {
    if (!child) return Promise.reject(new Error('חלון הדפדפן סגור'));
    const id = ++seq;
    return new Promise((ok, no) => {
      const t = setTimeout(() => { calls.delete(id); no(new Error(`הדפדפן לא ענה (${method})`)); }, ms);
      calls.set(id, { ok, no, t });
      child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }
  function receive(text) {
    const m = JSON.parse(text);
    if (!m.id) return onEvent(m);
    const c = calls.get(m.id); if (!c) return undefined;
    calls.delete(m.id); clearTimeout(c.t);
    return m.error ? c.no(new Error(m.error.message)) : c.ok(m.result);
  }

  return {
    available: () => !!exe,
    running: () => !!child,
    signingIn: () => plain?.pid || 0,
    on(fn) { onEvent = fn; },
    send,
    /** The user's own sign-in window. `done` runs once it is closed. */
    async signIn(url, done = () => {}, { env, more = [] } = {}) {
      need(); await this.close(); if (plain) return;
      const p = plain = spawn(exe, args([...more, '--new-window', url]), { stdio: 'ignore', ...(env ? { env } : {}) });
      p.once('error', () => { if (plain === p) { plain = null; done(); } }); p.once('exit', () => { if (plain === p) { plain = null; done(); } });
    },
    async start(more = []) {
      need(); if (child) return;
      if (plain) throw new Error('חלון ההתחברות עוד פתוח');
      const p = spawn(exe, args(['--remote-debugging-pipe', ...AWAKE, ...more, 'about:blank']), { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
      child = p; let rest = [];
      const end = () => { if (child !== p) return; child = null; for (const c of calls.values()) { clearTimeout(c.t); c.no(new Error('חלון הדפדפן נסגר')); } calls.clear(); onEvent({ method: 'closed' }); };
      p.once('exit', end); p.once('error', end); p.stdio[3].on('error', () => {}); p.stdio[4].on('error', () => {});
      p.stdio[4].on('data', (b) => {
        for (let i; (i = b.indexOf(0)) >= 0; b = b.subarray(i + 1)) { const t = Buffer.concat([...rest, b.subarray(0, i)]).toString(); rest = []; try { receive(t); } catch { /* one broken event must not stop the window */ } }
        if (b.length) rest.push(b);
      });
      await send('Browser.getVersion', {}, undefined, 20_000);
    },
    /** Opens a tab and returns helpers bound to it. */
    async tab(url) {
      const { targetInfos } = await send('Target.getTargets');
      const page = targetInfos.find((t) => t.type === 'page') || { targetId: (await send('Target.createTarget', { url: 'about:blank' })).targetId };
      const { sessionId } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
      const cmd = (method, params, ms) => send(method, params, sessionId, ms);
      await cmd('Page.enable'); await cmd('Runtime.enable'); if (url) await cmd('Page.navigate', { url });
      return {
        sessionId, targetId: page.targetId, cmd,
        async run(fn, ...a) {
          const r = await cmd('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(a)})`, awaitPromise: true, returnByValue: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] || r.exceptionDetails.text);
          return r.result.value;
        },
      };
    },
    async close() {
      const p = child; if (!p) return;
      send('Browser.close').catch(() => {}); if (!(await gone(p, 8000))) p.kill();
    },
  };
}
