import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * The browser that people drive from a call runs inside the owner's network, next to the bridge itself.
 * Nothing it loads may come from that network: not this computer, not the router, not another machine beside it.
 */
export function privateAddress(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19));
  }
  if (v !== 6) return true; // not an address at all
  const t = ip.toLowerCase(), mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(t) || /^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/.exec(t);
  if (mapped) return privateAddress(mapped[1]);
  return t === '::' || t === '::1' || /^f[cd]/.test(t) || /^fe[89ab]/.test(t) || t.startsWith('ff') || t.startsWith('::ffff:');
}

const inList = (host, list) => list.some((d) => host === d || host.endsWith(`.${d}`));
/** One line of the admin's list of sites, as a bare host name. */
export const hostOf = (line) => { const t = String(line).trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[/?#:]/)[0]; return /^([a-z0-9\u0590-\u05ff-]+\.)+[a-z\u0590-\u05ff]{2,}$/.test(t) ? t : ''; };

/**
 * `allow` returns the sites people may open (empty: any site on the internet).
 * check(url, top) answers '' when the request may go out, and otherwise why not.
 */
export function createGuard({ allow = () => [], resolve = (h) => lookup(h, { all: true }), ttl = 60_000 } = {}) {
  const known = new Map();
  async function inside(host) {
    if (isIP(host)) return privateAddress(host);
    if (host === 'localhost' || !host.includes('.') || /\.(local|localhost|internal|lan|home|intranet|corp)$/.test(host)) return true;
    const k = known.get(host); if (k && k.until > Date.now()) return k.bad;
    let bad; try { const all = await resolve(host); bad = !all.length || all.some((a) => privateAddress(a.address)); } catch { bad = false; } // a name that does not exist fails by itself
    known.set(host, { bad, until: Date.now() + ttl }); if (known.size > 2000) known.delete(known.keys().next().value);
    return bad;
  }
  return {
    /** The address to connect to for a host: one that was looked at and is out on the internet. Throws for anything else. */
    async route(name) {
      const host = String(name).replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
      if (isIP(host)) { if (privateAddress(host)) throw new Error('inner'); return host; }
      if (host === 'localhost' || !host.includes('.') || /\.(local|localhost|internal|lan|home|intranet|corp)$/.test(host)) throw new Error('inner');
      const all = await resolve(host); if (!all.length || all.some((a) => privateAddress(a.address))) throw new Error('inner');
      return (all.find((a) => a.family === 4) || all[0]).address;
    },
    async check(url, top = false) {
      let u; try { u = new URL(url); } catch { return 'כתובת לא תקינה'; }
      if (u.protocol === 'data:' || u.protocol === 'blob:' || u.href === 'about:blank') return top && u.protocol !== 'about:' ? 'כתובת לא נתמכת' : '';
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'כתובת לא נתמכת';
      const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
      if (await inside(host)) return 'כתובת פנימית חסומה';
      const list = allow(); if (top && list.length && !inList(host.replace(/^www\./, ''), list)) return 'האתר הזה לא ברשימת האתרים המותרים';
      return '';
    },
  };
}
