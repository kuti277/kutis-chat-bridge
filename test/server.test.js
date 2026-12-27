import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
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
