import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { startServer } from '../src/server.js';
import { fakeGoogle, fakeWa } from './fakes.js';

const data = () => mkdtempSync(join(tmpdir(), 'kcb-test-'));
const boot = async (o = {}) => { const g = fakeGoogle(), s = await startServer({ port: 0, data: data(), waFactory: () => fakeWa(), googleFetch: g.fetch, ...o }); return { ...s, g, url: `http://127.0.0.1:${s.port}` }; };
const post = (u, b, h = {}) => fetch(u, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) });
const raw = (port, headers, path = '/api/state') => new Promise((ok, no) => { request({ port, host: '127.0.0.1', path, headers }, (r) => { r.resume(); ok(r.statusCode); }).on('error', no).end(); });

test('screen is reachable only from this computer and not from other sites', async () => {
  const s = await boot(); try {
    assert.equal((await fetch(s.url)).status, 200); assert.equal(await raw(s.port, { host: 'evil.example' }), 403);
    assert.equal((await post(`${s.url}/api/settings`, {}, { origin: 'https://evil.example' })).status, 403); assert.equal((await post(`${s.url}/api/settings`, {}, { origin: 'null' })).status, 403);
    assert.equal((await fetch(`${s.url}/api/settings`, { method: 'POST', body: '{}' })).status, 415);
  } finally { await s.close(); }
});
test('server mode insists on a password', async () => {
  await assert.rejects(startServer({ port: 0, host: '0.0.0.0', data: data(), password: 'short' }), /ADMIN_PASSWORD/);
  const s = await boot({ host: '0.0.0.0', password: 'long-enough-pw' }); try {
    assert.equal((await fetch(`${s.url}/api/state`)).status, 401); assert.equal((await post(`${s.url}/api/login`, { password: 'x' })).status, 401);
    const cookie = (await post(`${s.url}/api/login`, { password: 'long-enough-pw' })).headers.get('set-cookie'); assert.match(cookie, /HttpOnly.*Secure/);
    assert.equal((await fetch(`${s.url}/api/state`, { headers: { cookie: cookie.split(';')[0] } })).status, 200);
    for (let i = 0; i < 8; i++) await post(`${s.url}/api/login`, { password: 'x' }); assert.equal((await post(`${s.url}/api/login`, { password: 'long-enough-pw' })).status, 429);
  } finally { await s.close(); }
});
test('google sign-in: file, consent, return; plain gmail and partial consent are refused; secrets never reach the screen', async () => {
  const s = await boot(); try {
    assert.equal((await post(`${s.url}/api/google/client`, { text: '{"web":{"client_id":"a","client_secret":"b"}}' })).status, 400);
    await post(`${s.url}/api/google/client`, { text: '{"installed":{"client_id":"a","client_secret":"TOPSECRET"}}' });
    const start = async () => new URL((await (await post(`${s.url}/api/google/start`, {})).json()).url);
    const back = (u) => fetch(`${s.url}/?state=${u.searchParams.get('state')}&code=c`, { redirect: 'manual' }).then((r) => decodeURIComponent(r.headers.get('location')));
    let u = await start(); assert.equal(u.searchParams.get('code_challenge_method'), 'S256'); s.g.scope = u.searchParams.get('scope');
    s.g.identity = { sub: '1', email: 'x@gmail.com' }; assert.match(await back(u), /Workspace/); assert.match(await back(u), /פגה/);
    s.g.identity = { sub: '1', email: 'x@firma.co.il', hd: 'firma.co.il', name: 'א' }; const full = s.g.scope; s.g.scope = 'openid'; assert.match(await back(await start()), /הרשאות/);
    s.g.scope = full; assert.equal(await back(await start()), '/');
    const st = await (await fetch(`${s.url}/api/state`)).text(); assert.match(st, /x@firma/); assert.doesNotMatch(st, /TOPSECRET|"r1"/);
  } finally { await s.close(); }
});
test('settings are checked', async () => {
  const s = await boot(); try {
    assert.equal((await post(`${s.url}/api/settings`, { members: 'לא כתובת' })).status, 400);
    assert.deepEqual((await (await post(`${s.url}/api/settings`, { members: 'A@gmail.com\nb@x.co, a@gmail.com', namesInPrivate: false })).json()).members, ['a@gmail.com', 'b@x.co']);
  } finally { await s.close(); }
});
test('either google connection can be chosen, and the browser one never in server mode', async () => {
  let paused = 0; const gmailFactory = () => ({ changesOnly: true, configured: () => false, ready: () => false, status: () => ({ available: true, connected: false }), async pause() { paused++; }, async stop() {}, async signIn() {}, finishSignIn() {} });
  const mode = async (s, h = {}) => (await (await fetch(`${s.url}/api/state`, { headers: h })).json()).google.mode;
  const s = await boot({ gmailFactory }); try {
    assert.equal(await mode(s), 'browser'); await post(`${s.url}/api/google/mode`, { mode: 'official' }); assert.equal(await mode(s), 'official'); assert.equal(paused, 1);
    assert.equal((await post(`${s.url}/api/google/mode`, { mode: 'x' })).status, 400);
  } finally { await s.close(); }
  const r = await boot({ gmailFactory, host: '0.0.0.0', password: 'long-enough-pw' }); try {
    const cookie = (await post(`${r.url}/api/login`, { password: 'long-enough-pw' })).headers.get('set-cookie').split(';')[0];
    assert.equal(await mode(r, { cookie }), 'official'); assert.equal((await post(`${r.url}/api/google/signin`, {}, { cookie })).status, 400);
  } finally { await r.close(); }
});
const window = (o = {}) => { const calls = []; return { calls, changesOnly: true, configured: () => false, ready: () => false, status: () => ({ available: true, connected: false }), async pause() {}, async stop() {}, async signIn() { calls.push('in'); }, finishSignIn() { calls.push('done'); }, ...o }; };
const fakeScreen = () => ({ joined: 0, available: () => true, file: (p) => (p === 'core/rfb.js' ? join(import.meta.dirname, 'fakes.js') : ''), join(_, socket) { this.joined++; socket.end('HTTP/1.1 101 Joined\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'); } });
const upgrade = (port, headers, path = '/screen') => new Promise((ok) => { const r = request({ port, host: '127.0.0.1', path, headers: { connection: 'Upgrade', upgrade: 'websocket', ...headers } }); r.on('upgrade', (x) => { x.destroy(); ok(true); }); r.on('response', () => ok(false)); r.on('error', () => ok(false)); r.end(); });
test('a server with a virtual screen offers the browser connection, and only a signed-in visitor sees the screen', async () => {
  const g = window(), screen = fakeScreen(), s = await boot({ gmailFactory: () => g, screen, host: '0.0.0.0', password: 'long-enough-pw' }); try {
    const cookie = (await post(`${s.url}/api/login`, { password: 'long-enough-pw' })).headers.get('set-cookie').split(';')[0], origin = s.url;
    const st = (await (await fetch(`${s.url}/api/state`, { headers: { cookie } })).json()).google; assert.equal(st.mode, 'browser'); assert.equal(st.screen, true);
    assert.equal((await post(`${s.url}/api/google/signin`, {}, { cookie })).status, 200); assert.deepEqual(g.calls, ['in']);
    assert.equal(await upgrade(s.port, { origin }), false); assert.equal(await upgrade(s.port, { cookie }), false); assert.equal(await upgrade(s.port, { cookie, origin: 'https://evil.example' }), false); assert.equal(await upgrade(s.port, { cookie, origin }, '/other'), false);
    assert.equal(screen.joined, 0); assert.equal(await upgrade(s.port, { cookie, origin }), true); assert.equal(screen.joined, 1);
    assert.equal((await fetch(`${s.url}/viewer/core/rfb.js`)).status, 404); assert.equal((await fetch(`${s.url}/viewer/core/rfb.js`, { headers: { cookie } })).status, 200); assert.equal((await fetch(`${s.url}/viewer/..%2f..%2fetc/passwd`, { headers: { cookie } })).status, 404);
  } finally { await s.close(); }
});
test('the first visitor of a new server chooses the password, once, and it survives a restart', async () => {
  const dir = data(), o = { host: '0.0.0.0', setup: true, data: dir, gmailFactory: () => window(), screen: fakeScreen() };
  let s = await boot(o); try {
    const r = await fetch(`${s.url}/api/state`); assert.equal(r.status, 401); assert.equal((await r.json()).setup, true);
    assert.equal((await post(`${s.url}/api/login`, { password: '' })).status, 401); assert.equal((await post(`${s.url}/api/setup`, { password: 'short' })).status, 400);
    const cookie = (await post(`${s.url}/api/setup`, { password: 'my-own-password' })).headers.get('set-cookie').split(';')[0]; assert.equal((await fetch(`${s.url}/api/state`, { headers: { cookie } })).status, 200);
    assert.equal((await post(`${s.url}/api/setup`, { password: 'someone-else-pw' })).status, 409); assert.doesNotMatch(JSON.stringify(s.db.get('admin')), /my-own/);
  } finally { await s.close(); }
  s = await boot(o); try {
    assert.equal((await (await fetch(`${s.url}/api/state`)).json()).setup, false); assert.equal((await post(`${s.url}/api/login`, { password: 'wrong-password' })).status, 401); assert.equal((await post(`${s.url}/api/login`, { password: 'my-own-password' })).status, 200);
  } finally { await s.close(); }
});
test('the program starts also through a shortcut to its folder, as it is installed on a server', async () => {
  const dir = data(), link = join(dir, 'current'); symlinkSync(join(import.meta.dirname, '..'), link, 'junction');
  const p = spawn(process.execPath, ['--no-warnings', join(link, 'src/server.js')], { stdio: 'ignore', env: { ...process.env, PORT: '4797', DATA_DIR: join(dir, 'd'), OPEN_BROWSER: '' } }), end = once(p, 'exit');
  try { let ok = false; for (let i = 0; i < 40 && !ok; i++) { await new Promise((r) => { setTimeout(r, 150); }); ok = await fetch('http://127.0.0.1:4797/health').then((r) => r.ok, () => false); } assert.equal(ok, true); } finally { p.kill(); await end; }
});
