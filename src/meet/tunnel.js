import { createServer, request } from 'node:http';
import { connect } from 'node:net';

/**
 * The one way out of the browsing tab. Chrome is told to send everything the tab does through here (pages, pictures,
 * and the open lines that sites keep to their servers), and each connection is made by the bridge itself, to the very
 * address that was checked. So a site cannot reach the bridge's computer or its network by any kind of request, and
 * cannot swap an address after the check.
 */
export function createTunnel({ route, log = () => {} }) {
  let srv = null, port = 0, starting = null;
  const live = new Set(), keep = (s) => { live.add(s); s.on('close', () => live.delete(s)); s.on('error', () => {}); return s; };
  const hostPort = (text, fallback) => { const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(String(text || '')); return m ? [m[1].toLowerCase(), Number(m[2] || fallback)] : ['', 0]; };

  function plain(q, s) { // an address without a lock: the request itself passes through
    let u; try { u = new URL(q.url); } catch { s.writeHead(400).end(); return; }
    if (u.protocol !== 'http:') { s.writeHead(400).end(); return; }
    const host = u.hostname.replace(/^\[|\]$/g, ''), to = Number(u.port || 80), headers = { ...q.headers, host: u.host }; delete headers['proxy-connection'];
    route(host, to).then((ip) => {
      const up = request({ host: ip, port: to, method: q.method, path: u.pathname + u.search, headers, setHost: false }, (r) => { s.writeHead(r.statusCode, r.headers); r.pipe(s); });
      up.on('error', () => s.destroy()); s.on('close', () => up.destroy()); q.pipe(up);
    }, () => { s.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('blocked'); });
  }
  function through(q, sock, head) { // everything else asks for a line to a host, and gets it only to an address that passed
    keep(sock); const [host, to] = hostPort(q.url, 443);
    if (!host || !to) { sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    route(host, to).then((ip) => {
      if (sock.destroyed) return;
      const up = keep(connect(to, ip, () => { sock.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head?.length) up.write(head); up.pipe(sock); sock.pipe(up); }));
      up.on('error', () => sock.destroy()); up.on('close', () => sock.destroy()); sock.on('close', () => up.destroy());
    }, () => { sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
  }

  return {
    /** The address to give Chrome. The door opens on first use and listens on this computer only. */
    url() {
      starting ||= new Promise((ok, no) => {
        srv = createServer(plain); srv.on('connect', through); srv.on('connection', keep); srv.on('clientError', (e, sock) => sock.destroy()); srv.on('error', no);
        srv.listen(0, '127.0.0.1', () => { port = srv.address().port; log('info', 'שער הגלישה נפתח'); ok(`http://127.0.0.1:${port}`); });
      });
      return starting;
    },
    port: () => port,
    async close() { const s = srv; srv = null; starting = null; port = 0; for (const c of live) c.destroy(); if (s) await new Promise((r) => { s.close(r); }); },
  };
}
