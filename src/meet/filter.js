import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import { hostOf } from './guard.js';

/*
 * What a person may see and look for in the browser of a call. A profile says it: adult content off, only certain
 * sites, sites from lists that are never opened, and words that are never searched. There is one general profile, and
 * a person can be given another one.
 */

/** Words that are not searched when adult content is off. The owner adds their own in the profile. */
export const ADULT_WORDS = ['porn', 'porno', 'pornhub', 'xxx', 'xnxx', 'xvideos', 'sex', 'sexy', 'nude', 'nudes', 'naked', 'hentai', 'erotic', 'escort', 'onlyfans', 'פורנו', 'פורן', 'סקס', 'סקסי', 'עירום', 'ערומה', 'ערומות', 'אירוטי', 'אירוטיקה', 'נערות ליווי'];
/** The parameters in which search sites carry what was typed. */
const ASKED = ['q', 'query', 'search_query', 'p', 'text', 'k', 'keyword', 'keywords', 's', 'search', 'term', 'wd'];
const SITES = /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|youtube\.com|yahoo\.com|yandex\.[a-z.]+|brave\.com|ecosia\.org|startpage\.com)$/;

const plain = (s) => String(s || '').toLowerCase().normalize('NFKC').replace(/[\u0591-\u05c7]/g, '');
/** The first word of the list that the text holds, as a whole word (Hebrew also with one letter in front of it), or as a whole phrase. */
export function wordHit(text, words) {
  const t = plain(text), tokens = t.split(/[^\p{L}\p{N}]+/u).filter(Boolean), bare = new Set(tokens); for (const k of tokens) if (/^[\u05d0-\u05ea]{3,}$/.test(k) && /^[הבלמושכ]/.test(k)) bare.add(k.slice(1));
  for (const w of words) { const x = plain(w).trim(); if (!x) continue; if (/\s/.test(x) ? ` ${tokens.join(' ')} `.includes(` ${x.split(/\s+/).join(' ')} `) : bare.has(x)) return w; }
  return '';
}
/** What was asked of a search site in this address, or '' when it is not a search. */
export function askedIn(url) {
  let u; try { u = new URL(url); } catch { return ''; }
  const out = []; for (const k of ASKED) { const v = u.searchParams.get(k); if (v) out.push(v); }
  if (!out.length && /^\/(search|results)\/[^/]+/.test(u.pathname)) out.push(decodeURIComponent(u.pathname.split('/')[2] || ''));
  return out.join(' ').slice(0, 500);
}
/** The same address with the search site's own "safe" switch turned on, or '' when nothing has to change. */
export function safeUrl(url) {
  let u; try { u = new URL(url); } catch { return ''; }
  const h = u.hostname.replace(/^www\./, ''), set = (k, v) => { if (u.searchParams.get(k) === v) return ''; u.searchParams.set(k, v); return u.href; };
  if (/^google\.[a-z.]+$/.test(h) && /^\/(search|images|imghp)/.test(u.pathname) && u.searchParams.has('q')) return set('safe', 'active');
  if (h === 'duckduckgo.com' && u.searchParams.has('q') && !/\.js$/.test(u.pathname)) return set('kp', '1');
  if (h === 'bing.com' && /^\/(search|images|videos)/.test(u.pathname) && u.searchParams.has('q')) return set('adlt', 'strict');
  return '';
}
/** Headers that ask a site for its restricted mode. */
export const safeHeaders = (url) => { try { return /(^|\.)(youtube\.com|youtubei\.googleapis\.com|youtube-nocookie\.com)$/.test(new URL(url).hostname) ? { 'YouTube-Restrict': 'Strict' } : null; } catch { return null; } };

/**
 * Lines of a block list, as bare host names. It reads a plain list (one site a line), a "hosts" file
 * (0.0.0.0 site.com) and the lines of an ad-blocker list (||site.com^); everything else in such files is skipped.
 */
export function parseList(text) {
  const out = new Set();
  for (const raw of String(text || '').split(/\r?\n/)) {
    let l = raw.replace(/[#!].*$/, '').trim().toLowerCase(); if (!l) continue;
    const hosts = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+(.+)$/.exec(l), ad = /^\|\|([^\^/$*]+)\^?(?:\$.*)?$/.exec(l);
    for (const part of (hosts ? hosts[1].split(/\s+/) : [ad ? ad[1] : l.split(/[\s,;]+/)[0]])) { const h = hostOf(part); if (h && h !== 'localhost' && !isIP(h)) out.add(h); }
  }
  return [...out];
}
/** Whether a host, or a site it belongs to, is in the set. */
export const listed = (host, set) => { for (let h = String(host).replace(/^www\./, ''); h.includes('.'); h = h.slice(h.indexOf('.') + 1)) if (set.has(h)) return true; return false; };

/**
 * A name service that refuses adult and harmful sites (it answers 0.0.0.0 for them). Asking it is the whole filter:
 * there is no list to keep up to date. When it cannot be reached nothing is let through, because a filter that
 * opens when it is down is no filter.
 */
export function createFamily({ servers = ['1.1.1.3', '1.0.0.3'], ttl = 600_000, timeout = 2500 } = {}) {
  const r = new Resolver({ timeout, tries: 2 }), known = new Map(); r.setServers(servers);
  const empty = (a) => a === '0.0.0.0' || a === '::' || a === '::0';
  return {
    /** true: refused. false: fine. Throws when the service gave no answer. */
    /** Whether the service answers at all right now. */
    async works() { try { return (await r.resolve4('example.com')).length > 0; } catch { return false; } },
    async blocked(name) {
      const host = String(name).toLowerCase().replace(/\.$/, ''); if (isIP(host)) return false;
      const k = known.get(host); if (k && k.until > Date.now()) return k.bad;
      let bad;
      try { const a = await r.resolve4(host); bad = a.length > 0 && a.every(empty); } catch (e) {
        if (e.code === 'ENODATA' || e.code === 'ENOTFOUND') { try { const b = await r.resolve6(host); bad = b.length > 0 && b.every(empty); } catch (e2) { if (e2.code === 'ENODATA' || e2.code === 'ENOTFOUND') bad = false; else throw e2; } } else throw e;
      }
      known.set(host, { bad, until: Date.now() + ttl }); if (known.size > 5000) known.delete(known.keys().next().value);
      return bad;
    },
  };
}

/**
 * The guard of one person's browser: the general guard (nothing from the owner's own network), and on top of it what
 * the person's profile says. `profile()` gives the profile as it is now, `inLists(host, ids)` says whether one of
 * the block lists with these numbers holds the host.
 */
export function createProfileGuard({ base, profile, inLists = () => false, family = null }) {
  const words = () => { const p = profile(); return [...(p.adult ? ADULT_WORDS : []), ...(p.words || [])]; };
  async function refused(host) {
    const p = profile(), h = host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    if (p.lists?.length && inLists(h, p.lists)) return 'האתר הזה חסום';
    if (p.adult && family) { try { if (await family.blocked(h)) return 'האתר הזה חסום בסינון התוכן'; } catch { return 'סינון התוכן לא זמין כרגע, ולכן האתר לא נפתח'; } }
    return '';
  }
  return {
    async route(name, port) { const why = await refused(String(name)); if (why) throw new Error(why); return base.route(name, port); },
    async check(url, top = false) {
      const first = await base.check(url, top); if (first) return first;
      let u; try { u = new URL(url); } catch { return 'כתובת לא תקינה'; } if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      const p = profile(), host = u.hostname.toLowerCase();
      if (top && p.only?.length && !listed(host, new Set(p.only))) return 'האתר הזה לא ברשימת האתרים המותרים';
      const why = await refused(host); if (why) return why;
      if (top || SITES.test(host)) { const hit = wordHit(askedIn(url), words()); if (hit) return 'החיפוש הזה חסום'; }
      return '';
    },
    /** Why these words may not be searched, or ''. */
    word: (q) => (wordHit(q, words()) ? 'החיפוש הזה חסום' : ''),
    /** What to change in a request so that the site itself also filters: a new address and/or more headers. */
    safe(url) { if (!profile().adult) return null; const to = safeUrl(url), headers = safeHeaders(url); return to || headers ? { url: to, headers } : null; },
  };
}
