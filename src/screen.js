import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
/**
 * A server has no monitor, so Google's sign-in window is drawn on a virtual one that exists only while signing in.
 * It has no network port: it is reached through a private socket file, and only by whoever is signed in to the bridge.
 */
export function createScreen({ exe = '/usr/bin/Xvnc', web = '/usr/share/novnc', number = 99, size = '1100x760' } = {}) {
  let child = null, dir = '';
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1_000_000 }), sock = () => join(dir, 'screen');
  const screen = {
    size: size.replace('x', ','),
    available: () => process.platform === 'linux' && existsSync(exe) && existsSync(join(web, 'core/rfb.js')),
    running: () => !!child,
    /** Returns the environment a program needs in order to appear on the screen. */
    async start() {
      screen.stop(); dir = mkdtempSync(join(tmpdir(), 'kcb-screen-'));
      const p = child = spawn(exe, [`:${number}`, '-geometry', size, '-depth', '24', '-SecurityTypes', 'None', '-rfbport', '-1', '-rfbunixpath', sock(), '-rfbunixmode', '0600', '-nolisten', 'tcp', '-AlwaysShared'], { stdio: 'ignore' });
      const gone = () => { if (child === p) child = null; }; p.once('exit', gone); p.once('error', gone);
      for (let i = 0; i < 50 && child === p && !existsSync(sock()); i++) await wait(100);
      if (child !== p || !existsSync(sock())) { screen.stop(); throw new Error('מסך ההתחברות לא נפתח בשרת'); }
      return { ...process.env, DISPLAY: `:${number}` };
    },
    stop() { const p = child; child = null; p?.kill(); for (const c of wss.clients) c.terminate(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; },
    /** Joins a viewer to the screen. The caller has already checked who is asking. */
    join(req, socket, head) {
      if (!child) return void socket.destroy();
      wss.handleUpgrade(req, socket, head, (ws) => {
        const c = connect(sock()); ws.binaryType = 'nodebuffer';
        ws.on('message', (d) => c.write(d)); ws.on('close', () => c.destroy()); ws.on('error', () => c.destroy());
        c.on('data', (d) => { ws.send(d); if (ws.bufferedAmount > 4_000_000) { c.pause(); const t = setInterval(() => { if (ws.bufferedAmount < 500_000 || ws.readyState > 1) { clearInterval(t); c.resume(); } }, 50); } });
        c.on('close', () => ws.close()); c.on('error', () => ws.close());
      });
    },
    /** The viewer's own script files, and nothing else from that folder. */
    file: (path) => (/^(core|vendor)(\/[\w-]+)+\.js$/.test(path) ? join(web, path) : ''),
  };
  return screen;
}
