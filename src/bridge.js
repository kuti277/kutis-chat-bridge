import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { BufferJSON } from '@whiskeysockets/baileys';
import { carry, readContent } from './content.js';
import { forChat, forWhatsApp, MAX_CHAT } from './media.js';
import { exportId, readExported } from './exported.js';
import { bold, cleanName, fromChatText, phoneName, snippet, split, splitTags, toChatText } from './text.js';
import { OWN_ID } from './google.js';
import { validAddress } from './mail.js';

const sha = (t) => createHash('sha1').update(t).digest('hex');
const uuid = (t) => { const h = sha(t); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const waId = (t) => `3EB0${sha(t).slice(0, 18).toUpperCase()}`;
const chatId = (wa, id, n) => `${OWN_ID}${sha(`${wa}|${id}`).slice(0, 32)}-${n}`;
const CHAT_PAST = 1000, SCREEN_DAYS = 90, SCREEN_FILES = 30, SCREEN_FILE = 20 * 1024 * 1024, // earlier messages of a space: how many go to WhatsApp; how far back the messages screen shows them, and with which files
  HISTORY = 5000, // whatever the phone still has
   date = (ms) => new Date(ms).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const DAY = 86_400_000, GIVE_UP = 3 * DAY, MIN = 60_000;
/** A date as `date` writes it (Israel time) -> the moment it stands for. */
const moment = (d, mo, y, h, mi) => { for (const off of [2, 3]) { const t = Date.UTC(y, mo - 1, d, h - off, mi), back = /(\d+)\.\d+\.\d+, (\d+):/.exec(date(t)); if (back && Number(back[1]) === d && Number(back[2]) === h) return t; } return Date.UTC(y, mo - 1, d, h - 2, mi); };

/**
 * The two-way engine. Every message becomes a stored job first, and jobs of one chat and direction run in order,
 * so nothing is lost or reordered when one side is offline or the program restarts.
 */
export function createBridge({ db, wa, gc, settings, now = Date.now, pause = 900, mail = null, keep = null, hear = null }) {
  const running = new Map(), locks = new Map(), retry = new Map();
  let filled = false, problem = '', timer = null, ticking = false, lastList = 0, roomsAt = 0, groupNext = 0, cold = 0, hasActivity = false, waNext = 0;
  const link = (id) => db.one('SELECT * FROM links WHERE wa=?', id);
  const active = () => settings().active && gc.configured();

  /** One WhatsApp chat can show up under a phone id or a hidden id; both must land in one link. */
  function resolve(ids) {
    const known = ids.map((id) => db.one('SELECT wa FROM alias WHERE id=?', id)?.wa).find(Boolean);
    const found = [...ids, known].filter(Boolean).map(link).find(Boolean);
    let id = found?.wa || known || ids[0];
    if (id.endsWith('@lid') && !ids[0].endsWith('@lid')) { // the phone number became known: it is the better key
      if (found) db.tx(() => { for (const t of ['links', 'map', 'jobs', 'relay']) db.run(`UPDATE ${t} SET wa=? WHERE wa=?`, ids[0], id); });
      db.run('UPDATE alias SET wa=? WHERE wa=?', ids[0], id); id = ids[0];
    }
    for (const x of ids) if (x !== id) db.run('INSERT OR REPLACE INTO alias VALUES(?,?)', x, id);
    return id;
  }
  const ensure = (id, name, isGroup) => { db.run('INSERT INTO links(wa,name,is_group,last_at) VALUES(?,?,?,?) ON CONFLICT(wa) DO NOTHING', id, cleanName(name) || 'שיחה', isGroup ? 1 : 0, now()); return link(id); };
  const enqueue = (dir, id, key, payload) => db.run('INSERT INTO jobs(dir,wa,key,payload,at) VALUES(?,?,?,?,?) ON CONFLICT(key) DO NOTHING', dir, id, key, JSON.stringify(payload, BufferJSON.replacer), now()).changes;
  const withLock = (space, fn) => { const p = (locks.get(space) || Promise.resolve()).then(fn, fn), tail = p.catch(() => {}); locks.set(space, tail); tail.then(() => { if (locks.get(space) === tail) locks.delete(space); }); return p; };

  /* ---------- WhatsApp -> Chat ---------- */
  async function fromWhatsApp(m) {
    if (!active() || db.one('SELECT 1 FROM sent WHERE wa_id=?', m.id)) return false;
    const mine = m.isGroup && db.one('SELECT wa FROM relay WHERE grp=?', m.ids[0]); if (mine) return fromRelay(mine.wa, m);
    const s = settings(); if (m.isGroup ? !s.groups : !s.privateChats) return false;
    const c = readContent(m.raw);
    if (!c) { // a reaction that was taken back cannot be taken back in Chat, but the messages screen stops showing it
      const back = m.raw?.message?.reactionMessage, l = back?.key?.id && !back.text ? link(resolve(m.ids)) : null;
      if (l?.on_) said(l, { react: back.key.id, text: '', author: m.fromMe ? settings().myName || wa.myName() || 'אני' : m.author || 'וואטסאפ', mine: !!m.fromMe });
      return false;
    }
    const id = resolve(m.ids), l = ensure(id, m.chatName, m.isGroup);
    if (!l.on_) return false;
    const change = c.revoke || c.edit || c.react;
    if (!l.space && change) return false;
    const key = c.edit ? `edit|${id}|${c.edit}|${sha(c.text)}` : `wa|${id}|${m.id}`;
    const added = enqueue('wa2gc', id, key, { id: m.id, fromMe: m.fromMe, authors: m.authors, author: m.author, at: m.at, raw: m.raw });
    db.run('UPDATE links SET last_at=? WHERE wa=?', now(), id);
    if (added) run('wa2gc', id);
    if (added) toPhone(l, m, c);
    if (added && !change) askHistory(l, { jid: m.raw.key.remoteJid, id: m.id, fromMe: m.fromMe, at: m.at });
    return !!added;
  }

  /** One message of the chat's former space, with its files, its writer and its date. */
  async function copyMessage(l, m, tries) {
    let text = fromChatText(m).replace(/[\u2061-\u2064]/g, ''); const files = [], when_ = date(Date.parse(m.createTime)), bridge = m.clientAssignedMessageId?.startsWith(OWN_ID) || m.sender?.type === 'BOT' || !!db.one("SELECT 1 FROM map WHERE chat_name=? AND author<>'[]'", m.name);
    const [head, ...rest] = text.split('\n');
    if (!bridge || !/^\*.+\*$/.test(head)) text = `${bold(m.sender?.displayName || gc.status().account?.name)}\n${text}`.trim().replace(/\*\n|\*$/, (x) => ` · ${when_}${x}`);
    else if (!/ · \d+\.\d+\.\d{4}/.test(head)) text = [`${head.slice(0, -1)} · ${when_}*`, ...rest].join('\n');
    for (const a of m.attachment || []) {
      try {
        if (!a.attachmentDataRef) throw Object.assign(new Error('קובץ מדרייב'), { permanent: true });
        const type = a.contentType || 'application/octet-stream', buf = await gc.download(a.attachmentDataRef.resourceName, MAX_CHAT), sound = /^audio\//.test(type) && await forChat(buf, { kind: 'audio', mime: type, name: a.contentName, label: 'הקלטה' }, Date.parse(m.createTime)); files.push(await gc.upload(l.space, sound?.buf ? sound : { buf, mime: type, name: a.contentName || `file.${{ 'video/mp4': 'mp4', 'video/webm': 'webm', 'image/jpeg': 'jpg', 'image/png': 'png', 'audio/mpeg': 'mp3' }[type] || 'bin'}` }, !!l.as_bot));
      } catch (e) { if (!e.permanent && tries < 4) throw e; text += `\n[הקובץ ${a.contentName || ''} לא הועתק]`; db.log('error', 'העתקה למרחב החדש', e.message); }
    }
    for (const g of m.attachedGifs || []) { const f = await gif(g.uri); if (f) files.push(await gc.upload(l.space, f, !!l.as_bot)); else text += `\n${unreadable(g.uri)}`; }
    const parts = [...split(text).map((t, i) => ({ text: t, attachment: i ? undefined : files[0] })), ...files.slice(1).map((attachment) => ({ text: head, attachment }))];
    for (const [i, part] of parts.entries()) await withLock(l.space, async () => {
      const r = await gc.post(l.space, { id: chatId(`copy|${l.space}`, m.name, i), ...part, asBot: !!l.as_bot });
      if (i || !db.run('UPDATE map SET chat_name=?, thread=? WHERE chat_name=?', r.name, r.thread?.name || '', m.name).changes) db.run("INSERT OR REPLACE INTO map VALUES(?,?,'',1,'[]',?,?,?,?)", r.name, l.wa, snippet(text), r.thread?.name || '', l.as_bot ? 1 : 0, now());
    });
  }

  /* ---------- the owner's regular phone: a WhatsApp group for each chat ---------- */
  /** Sends once, whatever happens in between; the echo that comes back is recognised by the id recorded before. */
  async function deliver(jid, content, mid, quoted) {
    if (p2done.has(mid)) return;
    db.run('INSERT OR IGNORE INTO sent VALUES(?,?)', mid, now());
    const wait = waNext - Date.now(); waNext = Math.max(Date.now(), waNext) + pause; if (wait > 0) await new Promise((r) => { setTimeout(r, wait); });
    await wa.send(jid, content, { id: mid, quoted });
    p2done.add(mid); if (p2done.size > 5000) p2done.delete(p2done.values().next().value);
  }
  const remember = (grp, id, waId_, fromMe, authors, text, own = true) => db.run('INSERT OR REPLACE INTO rmap VALUES(?,?,?,?,?,?,?,?)', grp, id, waId_, fromMe ? 1 : 0, JSON.stringify(authors || []), snippet(text), now(), own ? 1 : 0);
  /** How WhatsApp points at a message inside the group: written there by the bridge, or by the regular phone. */
  const inGroup = (r) => ({ remoteJid: r.grp, id: r.id, fromMe: !!r.own, ...(r.own ? {} : { participant: JSON.parse(r.author).at(-1) }) });
  function toPhone(l, m, c) {
    const s = settings(); if (!s.relay || !s.relayPhone || (l.is_group && !s.relayGroups) || l.made || l.wa === `${s.relayPhone}@s.whatsapp.net`) return;
    const open = db.one('SELECT 1 FROM relay WHERE wa=?', l.wa); if (!open && (m.fromMe || c.revoke || c.edit || c.react)) return; // a group opens when someone writes to me
    enqueue('relay', l.wa, `relay|${l.wa}|${m.id}`, { id: m.id, fromMe: m.fromMe, authors: m.authors, author: m.author, raw: m.raw }); run('relay', l.wa);
  }
  async function openRelay(l) {
    const { relayPhone } = settings();
    if (l.is_group && await wa.inGroup(l.wa, relayPhone)) return null; // the regular phone sees this group anyway
    return newGroup(l.name, (id) => db.run('INSERT OR REPLACE INTO relay VALUES(?,?,?)', l.wa, id, now()));
  }
  /** Many new groups in a row are what gets a number blocked: one a minute, thirty a day. */
  async function newGroup(name, save) {
    const { relayPhone } = settings(), made = db.get('groups_made', []).filter((at) => at > now() - DAY), wait = made.length >= 30 ? 60 * MIN : groupNext - now(); if (wait > 0) throw Object.assign(new Error('ממתין לפתיחת קבוצה'), { wait, early: true });
    groupNext = now() + MIN; db.set('groups_made', [...made, now()]);
    const g = await wa.openGroup(name, relayPhone); save(g.id); db.log('info', 'קבוצה לטלפון שלי', name);
    if (!g.inside) {
      if (g.invite) await deliver(`${relayPhone}@s.whatsapp.net`, { text: `קבוצה חדשה: ${bold(name)}. כדי להצטרף:\n${g.invite}` }, waId(`invite|${g.id}`)).catch((e) => db.log('error', 'קבוצה לטלפון שלי', e.message));
      db.log('error', 'קבוצה לטלפון שלי', `${name}: וואטסאפ לא צירף את המספר שלך, ונשלח אליו קישור הצטרפות. כדי שזה יקרה לבד, שומרים את המספר של הגשר באנשי הקשר בטלפון הרגיל`);
    }
    return g.id;
  }
  async function toRelay(id, p) {
    const l = link(id), c = readContent(p.raw); if (!l?.on_ || !c || !settings().relay) return;
    const grp = db.one('SELECT grp FROM relay WHERE wa=?', id)?.grp || await openRelay(l); if (!grp) return;
    const copies = (x) => db.all('SELECT * FROM rmap WHERE grp=? AND wa_id=? ORDER BY at, id', grp, x), head = bold(p.fromMe ? settings().myName || wa.myName() || 'אני' : p.author || 'וואטסאפ'), mid = (n) => waId(`relay|${id}|${p.id}|${n}`);
    if (c.revoke || c.edit) {
      const first = copies(c.revoke || c.edit)[0]; if (!first || !!first.from_me !== !!p.fromMe || (!p.fromMe && !p.authors.some((a) => JSON.parse(first.author).includes(a)))) return;
      if (c.edit) await deliver(grp, { text: `${head}\n✏️ ${c.text}` }, mid(0)); else for (const [i, r] of copies(c.revoke).entries()) await deliver(grp, { delete: inGroup(r) }, mid(i));
      return;
    }
    if (c.react) { const r = copies(c.react).at(-1); if (r) await deliver(grp, l.is_group ? { text: `${head}\n${c.text}` } : { react: { text: c.text, key: inGroup(r) } }, mid(0), l.is_group ? quoteOf(r) : undefined); return; }
    const q = c.quote && copies(c.quote.id).at(-1);
    if (c.quote && !q) c.text = `> ${snippet(c.quote.text) || 'הודעה'}\n${c.text}`;
    for (const [i, content] of carry(p.raw, c, head).entries()) { await deliver(grp, content, mid(i), i || !q ? undefined : quoteOf(q)); remember(grp, mid(i), p.id, p.fromMe, p.authors, c.text || c.media?.label); }
  }
  const quoteOf = (r) => ({ key: inGroup(r), message: { conversation: r.snippet || 'הודעה' } });

  /** Written in one of these groups, by whoever is in it: goes to the person, and to Chat. */
  function fromRelay(id, m) {
    const l = link(id), c = readContent(m.raw); if (!l || !c) return false;
    const added = enqueue('back', id, `back|${m.ids[0]}|${m.id}`, { grp: m.ids[0], id: m.id, authors: m.authors, at: m.at, raw: m.raw }); if (added) run('back', id); return !!added;
  }
  async function toPerson(id, p) {
    const l = link(id), c = readContent(p.raw); if (!c) return;
    const row = (x) => db.one('SELECT * FROM rmap WHERE grp=? AND id=?', p.grp, x), mid = (n) => waId(`back|${p.grp}|${p.id}|${n}`);
    const target = (r) => ({ remoteJid: id, id: r.wa_id, fromMe: !!r.from_me, ...(l.is_group && !r.from_me ? { participant: JSON.parse(r.author).at(-1) } : {}) });
    const toGoogle = (raw, key) => { if (l.on_ && enqueue('wa2gc', id, `wa|${id}|${key}`, { id: key, fromMe: true, authors: [], author: '', at: p.at, raw })) run('wa2gc', id); };
    if (c.revoke || c.edit) {
      const r = row(c.revoke || c.edit); if (!r || !JSON.parse(r.author).some((a) => p.authors.includes(a))) return; // only my own words from this group
      const key = { remoteJid: id, id: r.wa_id, fromMe: true };
      await deliver(id, c.revoke ? { delete: key } : { text: c.text, edit: key }, mid(0));
      toGoogle({ key: { ...p.raw.key, id: mid(0) }, message: { protocolMessage: { type: c.revoke ? 0 : 14, key: { id: r.wa_id }, ...(c.edit ? { editedMessage: { conversation: c.text } } : {}) } } }, mid(0)); return;
    }
    if (c.react) { const r = row(c.react); if (r) await deliver(id, { react: { text: c.text, key: target(r) } }, mid(0)); return; }
    const q = c.quote && row(c.quote.id);
    for (const [i, content] of carry(p.raw, c).entries()) await deliver(id, content, mid(i), q ? { key: target(q), message: { conversation: q.snippet || 'הודעה' } } : undefined);
    remember(p.grp, p.id, mid(0), true, p.authors, c.text || c.media?.label, false); toGoogle(p.raw, mid(0));
  }

  /** A line from the bridge itself. It is remembered as such, or it would be read back and sent to WhatsApp. */
  const note = (space, id, text, asBot = false) => withLock(space, async () => { const r = await gc.post(space, { id: chatId(`${space}|${id}`, text, 'h'), text, asBot }); db.run("INSERT OR REPLACE INTO map VALUES(?,?,'',1,'[]',?,?,?,?)", r.name, id, text, r.thread?.name || '', asBot ? 1 : 0, now()); });

  /* ---------- what was said before the bridge ---------- */
  function askHistory(l, anchor, after = 0) {
    if (l.hist || !settings().history) return;
    db.run('UPDATE links SET hist=1 WHERE wa=?', l.wa); enqueue('hist', l.wa, `hist|${l.wa}`, { anchor });
    if (after) db.run('UPDATE jobs SET next_at=? WHERE key=?', now() + after, `hist|${l.wa}`);
  }
  /** Earlier messages wait in a line of their own, so new ones always go first. Chat cannot back-date a message, so each carries its date. */
  async function toHistory(id, p) {
    const l = link(id); if (!l?.on_) return;
    if (p.open) { if (!l.space) await openSpace(l); return; }
    if (!l.space) throw Object.assign(new Error('המרחב עוד לא נפתח'), { wait: 5000, early: true });
    if (p.anchor) {
      let list; try { list = await wa.history([p.anchor.jid, id, ...db.all('SELECT id FROM alias WHERE wa=?', id).map((r) => r.id)], p.anchor, HISTORY); } catch (e) { throw Object.assign(e, { permanent: p.tries >= 8, wait: Math.min(360, 10 * 2 ** p.tries) * MIN }); }
      list = missing(id, list);
      db.log('info', 'הודעות קודמות', `${l.name}: ${list.length}`); if (!list.length) return;
      addPast(id, list); return;
    }
    if (p.note) { await note(l.space, id, p.note, !!l.as_bot); return; }
    if (p.copyFrom) {
      const own = (m) => db.one('SELECT wa_id FROM map WHERE chat_name=?', m.name), list = (await gc.list(p.copyFrom, new Date(0).toISOString())).filter((m) => !m.deleteTime && !(own(m)?.wa_id === '' && /^(⏪|⏩|✅|⚠️) /.test(fromChatText(m))));
      db.log('info', 'העתקה למרחב החדש', `${l.name}: ${list.length}`); if (!list.length) return;
      db.tx(() => {
        enqueue('hist', id, `copy1|${l.space}`, { note: `⏪ ${list.length === 1 ? 'הודעה אחת' : `${list.length} הודעות`} מהמרחב הקודם` });
        for (const m of list) enqueue('hist', id, `copy|${l.space}|${m.name}`, { copy: m });
        enqueue('hist', id, `copy2|${l.space}`, { note: '⏩ סוף ההודעות מהמרחב הקודם' });
      });
      return;
    }
    if (p.copy) { await copyMessage(l, p.copy, p.tries); return; }
    if (p.mailAll) {
      const m = db.one('SELECT * FROM mailers WHERE wa=? AND email=?', id, p.mailAll), after = () => { if (p.ask) enqueue('hist', id, `hist|${id}`, p.ask); }; if (!m || !mail?.configured()) return after();
      const own = (x) => db.one('SELECT wa_id FROM map WHERE chat_name=?', x.name), list = (await gc.list(l.space, new Date(0).toISOString())).filter((x) => !x.deleteTime && !x.privateMessageViewer && !(own(x)?.wa_id === '' && /^(⏪|⏩|✅|⚠️) /.test(fromChatText(x))));
      db.log('info', 'היסטוריה למייל', `${l.name}, ${m.name}: ${list.length}`);
      db.tx(() => { for (const x of list) enqueue('hist', id, `mail1|${m.token}|${x.name}`, { mailOne: x, to: m.email }); after(); });
      return;
    }
    if (p.mailOne) { await mailOld(l, p.mailOne, p.to, p.tries); return; }
    await toChat(id, p);
  }

  const missing = (id, list) => list.filter((m) => { const c = readContent(m.raw); return c && !c.revoke && !c.edit && !c.react && !db.one('SELECT 1 FROM map WHERE wa=? AND wa_id IN (?,?)', id, m.id, exportId(m.at, c.text || c.media?.label)) && !db.one('SELECT 1 FROM sent WHERE wa_id=?', m.id) && !db.one('SELECT 1 FROM jobs WHERE key=? AND done=0', `wa|${id}|${m.id}`); });
  function addPast(id, list) {
    const at = now();
    db.tx(() => {
      db.run("DELETE FROM jobs WHERE wa=? AND done=1 AND key LIKE 'wa|%' AND NOT EXISTS (SELECT 1 FROM map WHERE map.wa=jobs.wa AND jobs.key='wa|'||map.wa||'|'||map.wa_id)", id);
      enqueue('hist', id, `hist1|${id}|${at}`, { note: `⏪ ${list.length === 1 ? 'הודעה קודמת אחת' : `${list.length} הודעות קודמות`} מוואטסאפ, מהישנה לחדשה` });
      for (const m of list) enqueue('hist', id, `wa|${id}|${m.id}`, { id: m.id, fromMe: m.fromMe, authors: m.authors, author: m.author, at: m.at, raw: m.raw, content: m.content, file: m.file, past: true, reactions: m.reactions });
      enqueue('hist', id, `hist2|${id}|${at}`, { note: '⏩ סוף ההודעות הקודמות' });
    });
  }
  /** One chat out of what the phone sent right after linking. It gets a space even if nothing new was written in it. */
  function fromHistory({ ids, isGroup, chatName, list }) {
    const s = settings(); if (!active() || !s.history || (isGroup ? !s.groups : !s.privateChats) || db.one('SELECT 1 FROM relay WHERE grp=?', ids[0]) || (!isGroup && ids.some((x) => wa.isMe(x)))) return 0;
    const id = resolve(ids), left = missing(id, list).slice(-HISTORY); if (!left.length) return 0;
    const l = ensure(id, chatName, isGroup); if (!l.on_) return 0;
    db.run('UPDATE links SET hist=1 WHERE wa=?', id); if (!l.space) enqueue('hist', id, `open|${id}|${l.gen}`, { open: true });
    addPast(id, left); db.log('info', 'ייבוא מוואטסאפ', `${l.name}: ${left.length}`); run('hist', id); return left.length;
  }
  /** What an export holds and the space does not. An export has no message ids, so what already passed is known by its words and its time. */
  function newInExport(id, list) {
    const rows = db.all("SELECT m.wa_id, m.snippet, m.at, j.dir FROM map m LEFT JOIN jobs j ON j.key='wa|'||m.wa||'|'||m.wa_id WHERE m.wa=? AND m.wa_id<>''", id), ids = new Set(rows.map((r) => r.wa_id)), words = new Map();
    for (const r of rows) if (!r.wa_id.startsWith('zip-')) words.set(r.snippet, [...(words.get(r.snippet) || []), r]);
    const left = [], take = (rows, m) => { const i = (rows || []).findIndex((r) => (r.dir === 'hist' ? m.at <= r.at : Math.abs(r.at - m.at) < 10 * MIN)); if (i >= 0) rows.splice(i, 1); return i >= 0; };
    for (const m of list.toReversed()) {
      if (ids.has(m.id)) continue;
      // a file the export left out: the message is known by its caption alone, and without one by any file of that time
      if ('said' in m ? (m.said ? take(words.get(snippet(m.said)), m) : ['תמונה', 'GIF', 'סרטון', 'הקלטה', 'שמע', 'מדבקה', 'קובץ'].some((w) => take(words.get(w), m))) : take(words.get(snippet(m.text || m.file?.label)), m)) continue;
      if (!db.one('SELECT 1 FROM jobs WHERE key=? AND done=0', `wa|${id}|${m.id}`)) left.push(m);
    }
    return left.reverse();
  }
  function fromExport(id, list, zip) {
    const l = link(id); if (!l?.space) throw new Error('לשיחה הזאת עוד אין מרחב'); if (!l.on_) throw new Error('השיחה כבויה. קודם מדליקים אותה');
    const left = newInExport(id, list); if (!left.length) return 0;
    const ask = db.one('SELECT payload FROM jobs WHERE done=0 AND key=?', `hist|${id}`); if (ask) db.run('DELETE FROM jobs WHERE key=?', `hist|${id}`); // a phone that does not answer must not hold up a file that is here
    addPast(id, left.map((m) => ({ id: m.id, fromMe: false, authors: [], author: m.author, at: m.at, content: { text: m.text, ...(m.file ? { media: m.file } : {}) }, ...(m.file ? { file: { zip, name: m.file.name } } : {}) })));
    if (ask) enqueue('hist', id, `hist|${id}`, JSON.parse(ask.payload));
    db.log('info', 'ייבוא מקובץ', `${l.name}: ${left.length}`); run('hist', id); return left.length;
  }
  /** The group got another name in WhatsApp: its space gets it too. */
  function renamed({ id, name }) {
    const l = link(id), n = cleanName(name); if (!active() || !l?.on_ || !n || n.replace(/[\ufe0e\ufe0f\u200d\s]+/g, '') === l.name.replace(/[\ufe0e\ufe0f\u200d\s]+/g, '')) return false;
    if (!l.space) { db.run('UPDATE links SET name=? WHERE wa=?', n, id); return true; }
    enqueue('wa2gc', id, `name|${id}|${now()}|${n}`, { rename: n }); run('wa2gc', id); return true;
  }

  /** A group I was just added to gets its space right away, before anyone writes. */
  function fromGroup({ id, name }) {
    if (!active() || !settings().groups || link(id) || db.one('SELECT 1 FROM relay WHERE grp=?', id)) return false;
    ensure(id, name, true); enqueue('wa2gc', id, `open|${id}`, { open: true }); run('wa2gc', id); return true;
  }

  async function openSpace(l) {
    const s = settings(), domain = gc.status().account?.domain || '';
    const members = s.members.filter((e) => e !== gc.status().account?.email), outside = members.some((e) => !e.endsWith(`@${domain}`));
    let external = outside, name = l.name, sp;
    for (let i = 0; !sp; i++) {
      try { sp = await gc.createSpace({ name: name.slice(0, 128), requestId: uuid(`${l.wa}|${l.gen}|${name}|${external}`), external }); } catch (e) {
        if (e.status === 409 && i < 5) { name = i ? `${l.name} (${i + 1})` : `${l.name} ${l.wa.endsWith('@s.whatsapp.net') ? l.wa.split('@')[0] : '(וואטסאפ)'}`; continue; }
        if (external && e.permanent && e.code !== 'NOT_FOUND') { external = false; db.log('error', 'משתתפים מבחוץ', `הארגון לא מאפשר מרחב עם אנשים מחוצה לו: ${e.message}`); continue; }
        // a set-up problem on Google's side must hold the message, never drop it
        problem = e.message; e.permanent = false; throw e;
      }
    }
    problem = '';
    db.run('UPDATE links SET space=?, name=?, cursor=?, uri=?, as_bot=0 WHERE wa=?', sp.name, name, sp.createTime || new Date(now()).toISOString(), sp.spaceUri || '', l.wa);
    for (const e of members) if (external || e.endsWith(`@${domain}`)) await gc.addMember(sp.name, e).catch((x) => { if (x.status !== 409) db.log('error', 'הוספת משתתף', x.message); });
    // Google lets the app attach files only in spaces that are closed to outsiders
    if (gc.canPostAsBot() && !external) await gc.addApp(sp.name).then(() => db.run('UPDATE links SET as_bot=1 WHERE wa=?', l.wa), (x) => db.log('error', 'הוספת האפליקציה', x.message));
    db.log('info', 'מרחב חדש', name);
    return link(l.wa);
  }

  async function toChat(id, p) {
    let l = link(id); if (!l?.on_) return;
    if (p.open) { if (!l.space) await openSpace(l); return; }
    if (p.rename) {
      if (!l.space) return;
      try { await withLock(l.space, () => gc.rename(l.space, p.rename.slice(0, 128))); } catch (e) { if (p.tries >= 3) e.permanent = true; throw e; } // a name must not hold up the messages behind it
      db.run('UPDATE links SET name=? WHERE wa=?', p.rename, id); db.log('info', 'שם המרחב שונה', p.rename); return;
    }
    const c = p.content || readContent(p.raw); if (!c) return;
    const who = p.as || (p.fromMe ? settings().myName || wa.myName() || 'אני' : p.author || 'וואטסאפ'), author = who + (p.past ? ` · ${date(p.at)}` : '');
    for (const j of c.mentions || []) { const n = (wa.isMe(j) && gc.status().account?.name) || wa.nameOf([j]); if (n) c.text = c.text.replaceAll(`@${j.split('@')[0]}`, `@${n}`); }
    if (c.revoke || c.edit) {
      const rows = db.all('SELECT * FROM map WHERE wa=? AND wa_id=? ORDER BY chat_name', id, c.revoke || c.edit), first = rows[0];
      // only whoever wrote the message may change its copy
      if (!first || !!first.from_me !== !!p.fromMe || (!p.fromMe && !p.authors.some((a) => JSON.parse(first.author || '[]').includes(a)))) return;
      if (c.revoke) { for (const r of rows) { await gc.remove(r.chat_name, !!r.as_bot).catch((e) => { if (e.status !== 404) throw e; }); db.run('DELETE FROM map WHERE chat_name=?', r.chat_name); } said(l, { revoke: c.revoke }); return; }
      await gc.patch(first.chat_name, split(toChatText({ author, text: `${c.text}\n_(נערך)_` }))[0], !!first.as_bot); said(l, { edit: c.edit, text: c.text, author: who, skip: p.skipMail }); return;
    }
    if (c.react) {
      const r = db.one('SELECT snippet, author FROM map WHERE wa=? AND wa_id=? ORDER BY chat_name', id, c.react); if (!l.space) return;
      if (r) c.quote = { id: c.react, jid: JSON.parse(r.author || '[]').at(-1) || '', text: r.snippet }; else c.text += ' (תגובה להודעה קודמת)';
    }
    if (p.reactions?.length) c.text = [c.text, `_תגובות: ${p.reactions.map((r) => `${r.text} ${cleanName(r.name) || 'אני'}`).join(', ')}_`].filter(Boolean).join('\n');
    if (!l.space) l = await openSpace(l);
    if (c.quote) {
      const q = db.one('SELECT from_me FROM map WHERE wa=? AND wa_id=?', id, c.quote.id);
      c.quote.author = q?.from_me ? '' : wa.nameOf([c.quote.jid]);
    }
    let file = null, asBot = !!l.as_bot, attachment;
    if (c.media) {
      let note;
      if (c.media.size > MAX_CHAT) note = `[${c.media.label} גדול מ-200MB ולא הועבר]`;
      else {
        try {
          const f = await forChat(await (p.file ? readExported(p.file.zip, p.file.name).catch((e) => { throw Object.assign(e, { statusCode: 410 }); }) : p.disk ? readFile(p.disk).catch((e) => { throw Object.assign(e, { statusCode: 410 }); }) : wa.download(p.raw)), c.media, p.at);
          if (f.note) note = f.note; else file = f;
        } catch (e) {
          if (![403, 404, 410].includes(e.output?.statusCode ?? e.statusCode) && p.tries < 4) throw e;
          note = `[${c.media.label}: ${p.file ? 'לא הצלחתי לקרוא מקובץ הייצוא' : 'לא הצלחתי להוריד מוואטסאפ'}]`; db.log('error', p.file ? 'ייבוא מקובץ' : 'הורדה מוואטסאפ', e.message);
        }
      }
      if (file) { try { attachment = await gc.upload(l.space, file, asBot); } catch (e) { if (!e.permanent || e.status === 404) throw e; note = `[${c.media.label}: גוגל צ'אט לא קיבל את הקובץ]`; db.log('error', 'העלאה לצ\'אט', e.message); } }
      if (note) c.text = [note, c.text].filter(Boolean).join('\n');
    }
    const parts = split(toChatText({ author, text: c.text, quote: c.quote }));
    for (let i = 0; i < parts.length; i++) {
      await withLock(l.space, async () => {
        const r = await gc.post(l.space, { id: chatId(id, p.id, i), text: parts[i], attachment: i ? undefined : attachment, asBot });
        db.run('INSERT OR REPLACE INTO map VALUES(?,?,?,?,?,?,?,?,?)', r.name, id, p.id, p.fromMe ? 1 : 0, JSON.stringify(p.authors), snippet(c.text || c.media?.label), r.thread?.name || '', asBot ? 1 : 0, now());
      });
    }
    // the message is in Chat: whoever follows the chat by mail gets it, and the bridge's own messages screen shows it
    said(l, { waId: p.id, mine: !!p.fromMe, author: who, text: c.text, quote: c.quote && !c.react ? { author: c.quote.author, text: c.quote.text } : null, files: file ? [file] : [], skip: p.skipMail, at: p.at || now(), past: !!p.past, react: c.react || '', unheard: !!p.unheard });
  }

  /* ---------- Chat -> WhatsApp ---------- */
  const isOwn = (m) => m.clientAssignedMessageId?.startsWith(OWN_ID) || m.sender?.type === 'BOT' || !!db.one('SELECT 1 FROM map WHERE chat_name=?', m.name);

  /**
   * A new space that is named after a phone number starts a WhatsApp chat with that number. Any other new space gets a
   * WhatsApp group with the owner's regular phone, once that number is saved.
   * Two limits keep strangers from sending through this number: spaces that were there before are left alone, and
   * nothing starts until the connected account itself has written in the space.
   */
  async function fromSpaces(list) {
    const acc = gc.status().account?.id || '', had = db.get('rooms', null), first = had?.acc !== acc, rooms = first ? { acc, at: now(), began: now(), list: {} } : had, before = JSON.stringify(rooms.list);
    const settling = now() - (rooms.began || 0) < 2 * MIN; // the side list fills up slowly: what shows in the first minutes was there before
    const links = new Map(db.all('SELECT wa, space, name FROM links WHERE space IS NOT NULL').map((l) => [l.space, l])), since = (roomsAt || rooms.at) - MIN;
    if (first && !list.length && links.size) return; // the page has not shown its list yet
    for (const s of list) {
      const name = cleanName(s.displayName), l = links.get(s.name); if (!name) continue;
      if (l) { if (l.name !== name) db.run('UPDATE links SET name=? WHERE wa=?', name, l.wa); delete rooms.list[s.name]; continue; } // renamed in Chat
      let r = rooms.list[s.name];
      if (!r) r = rooms.list[s.name] = settling ? { n: name, old: 1 } : { n: name, from: since, go: 1 };
      else if (r.n !== name) r = rooms.list[s.name] = { n: name, from: r.bad ? r.from : since, go: 1 };
      const phone = phoneName(name), set = settings(); if (r.old) continue;
      if (phone ? !set.privateChats : !set.chatGroups || !set.relayPhone) continue;
      if (s.lastActiveTime && s.lastActiveTime > (r.t || '')) { r.t = s.lastActiveTime; r.go = 1; }
      if (!r.go || !wa.ready() || r.next > now()) continue;
      try { await (phone ? startChat(s, name, phone, r, acc) : startGroup(s, name, r, acc)); r.go = r.bad = 0; } catch (e) { if (e.bad) { r.bad = 1; r.go = 0; continue; } if (e.early) { r.next = now() + e.wait; continue; } r.fails = (r.fails || 0) + 1; r.next = now() + Math.min(60, 2 ** (r.fails - 1)) * MIN; db.log('error', 'שיחה חדשה מצ\'אט', `${name}: ${e.message}`); }
      if (r.done) delete rooms.list[s.name];
    }
    roomsAt = now(); if (first || JSON.stringify(rooms.list) !== before || now() - rooms.at > MIN) { rooms.at = now(); db.set('rooms', rooms); }
  }
  /** Has the connected account itself written here since the space was first seen? */
  async function iWrote(s, r, acc) {
    const written = (await withLock(s.name, () => gc.list(s.name, new Date(r.from).toISOString()))).filter((m) => !isOwn(m) && !m.deleteTime);
    const mail = gc.status().account?.email || '-', me = (who) => who === `users/${acc}` || !!db.one('SELECT 1 FROM members WHERE space=? AND id=? AND email=?', s.name, String(who).slice(6), mail);
    return written.some((m) => me(m.sender?.name));
  }
  const linkTo = (s, id, name, r, isGroup) => { ensure(id, name, isGroup); db.run('UPDATE links SET space=?, name=?, cursor=?, uri=?, as_bot=0, on_=1, last_at=? WHERE wa=?', s.name, name, new Date(r.from).toISOString(), s.spaceUri || `https://chat.google.com/app/chat/${s.name.split('/')[1]}`, now(), id); r.done = 1; };
  /** A space that is joined to WhatsApp may hold earlier messages. They go to WhatsApp too, oldest first and before anything new, each with its writer and its date. */
  async function chatPast(l, before) {
    if (!settings().history) return;
    const until = new Date(before).toISOString(), list = (await withLock(l.space, () => gc.list(l.space, new Date(0).toISOString()))).filter((x) => x.createTime <= until && !x.deleteTime && !x.privateMessageViewer && !isOwn(x)).slice(-CHAT_PAST);
    if (!list.length) return;
    db.tx(() => { for (const x of list) enqueue('gc2wa', l.wa, `gc|${x.name}`, { ...x, past: true }); });
    db.log('info', 'הודעות קודמות מהצ\'אט', `${l.name}: ${list.length}`);
  }
  async function startGroup(s, name, r, acc) {
    if (!await iWrote(s, r, acc)) return;
    const id = await newGroup(name, (x) => { linkTo(s, x, name, r, true); db.run('UPDATE links SET made=1, hist=1 WHERE wa=?', x); });
    await chatPast(link(id), r.from).catch((e) => db.log('error', 'הודעות קודמות מהצ\'אט', e.message));
    await pollSpace(link(id)).catch(() => db.run('UPDATE links SET last_at=? WHERE wa=?', now(), id));
  }
  async function startChat(s, name, phone, r, acc) {
    if (!await iWrote(s, r, acc)) return;
    const jid = await wa.lookup(phone);
    if (!jid) { await note(s.name, '', `⚠️ למספר ${name} אין וואטסאפ, וההודעה לא נשלחה. אפשר לתקן את המספר בשם המרחב.`); throw Object.assign(new Error('אין וואטסאפ'), { bad: true }); }
    const id = resolve([jid]), l = link(id);
    if (l?.space && await gc.exists(l.space)) { await note(s.name, '', `⚠️ כבר יש שיחה עם המספר הזה, במרחב "${l.name}", וההודעה מכאן לא נשלחה. ${l.uri || ''}`.trim()); return; }
    linkTo(s, id, name, r, false); db.log('info', 'שיחה חדשה מצ\'אט', name);
    await chatPast(link(id), r.from).catch((e) => db.log('error', 'הודעות קודמות מהצ\'אט', e.message));
    await pollSpace(link(id)).catch(() => db.run('UPDATE links SET last_at=? WHERE wa=?', now(), id));
    await note(s.name, id, '✅ השיחה מחוברת לוואטסאפ. מה שכותבים כאן נשלח למספר הזה. אפשר לשנות את שם המרחב לשם של האדם.').catch((e) => db.log('error', 'שיחה חדשה מצ\'אט', e.message));
  }

  async function pollSpace(l) {
    await withLock(l.space, async () => {
      const list = await gc.list(l.space, l.cursor); if (!list.length) return;
      let added = 0;
      db.tx(() => {
        for (const m of list) {
          if (m.sender?.displayName) db.run('INSERT INTO people VALUES(?,?,0) ON CONFLICT(id) DO UPDATE SET name=excluded.name', m.sender.name, m.sender.displayName);
          if (!isOwn(m) && !m.deleteTime && !m.privateMessageViewer) added += enqueue('gc2wa', l.wa, `gc|${m.name}`, m);
          l.cursor = m.createTime;
        }
        db.run('UPDATE links SET cursor=?, last_at=? WHERE wa=?', l.cursor, now(), l.wa);
      });
      if (added) run('gc2wa', l.wa);
    });
  }

  async function toWhatsApp(id, m) {
    const l = link(id); if (!l?.on_) return;
    const s = settings(), acc = gc.status().account;
    const isMe = m.sender?.name === `users/${acc?.id}`;
    const name = (isMe && (s.myName || acc?.name)) || m.sender?.displayName || db.one('SELECT name FROM people WHERE id=?', m.sender?.name || '')?.name || 'משתמש בצ\'אט';
    const head = m.past ? bold(`${name} · ${date(Date.parse(m.createTime))}`) : l.is_group || s.namesInPrivate ? bold(name) : ''; // WhatsApp cannot back-date a message either
    let text = fromChatText(m);
    const items = [];
    for (const a of m.attachment || []) {
      if (a.source === 'DRIVE_FILE' || a.driveDataRef) { text = [text, `📎 ${a.contentName || 'קובץ מדרייב'}: https://drive.google.com/open?id=${a.driveDataRef?.driveFileId}`].filter(Boolean).join('\n'); continue; }
      try { items.push(await forWhatsApp(await gc.download(a.attachmentDataRef?.resourceName, MAX_CHAT), a.contentType, a.contentName)); } catch (e) {
        if (!e.permanent) throw e;
        text = [text, `[הקובץ ${a.contentName || ''} לא הועבר]`].filter(Boolean).join('\n'); db.log('error', 'הורדה מצ\'אט', e.message);
      }
    }
    for (const g of m.attachedGifs || []) {
      const f = await gif(g.uri);
      if (f) items.push(await forWhatsApp(f.buf, f.mime, f.name)); else text = [text, unreadable(g.uri)].filter(Boolean).join('\n');
    }
    if (!text && !items.length) { db.log('error', 'הודעה מהצ\'אט לא זוהתה', `${l.name}: סוג הודעה שהגשר עוד לא מכיר`); return; }
    const mentions = [], words = text;
    if (l.is_group && text.includes('@')) text = splitTags(text, await wa.members(id).catch(() => [])).map((t) => { if (!t.id) return t.text; if (!mentions.includes(t.id)) mentions.push(t.id); return `@${t.id.split('@')[0]}`; }).join('');
    // the Chat window shows which message is answered only by its words, so the message is found by them
    const said0 = m.quoted?.text ? [m.quoted.text, m.quoted.text.replace(/^\*[^*\n]+\*\n/, ''), `${bold(m.quoted.name)}\n${m.quoted.text}`].map((t) => snippet(t)).filter(Boolean) : [];
    const byWords = said0.length ? db.one(`SELECT * FROM map WHERE wa=? AND snippet IN (${said0.map(() => '?').join(',')}) ORDER BY at DESC LIMIT 1`, id, ...said0) : null;
    if (m.quoted && !byWords) text = [`> ${m.quoted.name ? `${cleanName(m.quoted.name)}: ` : ''}${snippet(m.quoted.text) || 'הודעה'}`, text].filter(Boolean).join('\n');
    const q = db.one('SELECT * FROM map WHERE chat_name=?', m.quotedMessageMetadata?.name || '') || byWords || (m.threadReply && db.one('SELECT * FROM map WHERE thread=? ORDER BY at LIMIT 1', m.thread?.name || '')) || null;
    let quoted = q?.wa_id && !q.wa_id.startsWith('zip-') ? { key: { remoteJid: id, id: q.wa_id, fromMe: !!q.from_me, ...(l.is_group && !q.from_me ? { participant: JSON.parse(q.author || '[]').at(-1) } : {}) }, message: { conversation: q.snippet || 'הודעה' } } : undefined;
    const out = [], body = [head, text].filter(Boolean).join('\n');
    const captioned = items.findIndex((i) => !i.solo);
    if (captioned < 0) out.push({ text: text || !items.length ? body : head ? `${items[0].solo} מאת ${head}` : '' });
    items.forEach((it, i) => out.push(i === captioned ? { ...it.content, ...(body ? { caption: body } : {}) } : it.content));
    for (const [i, content] of out.entries()) {
      if (content.text === '') continue;
      if (mentions.length && (content.text ?? content.caption)) content.mentions = mentions;
      const mid = waId(`${m.name}|${i}`);
      if (p2done.has(mid)) continue;
      await deliver(id, content, mid, quoted); quoted = undefined;
      db.run('INSERT OR REPLACE INTO map VALUES(?,?,?,1,?,?,?,0,?)', m.name, id, mid, '[]', snippet(content.text ?? content.caption ?? text ?? ''), m.thread?.name || '', now());
      askHistory(l, { jid: id, id: mid, fromMe: true, at: now() }, MIN); l.hist = 1; // a chat that was opened from this side; the phone needs a moment to receive the message
      const grp = settings().relay && db.one('SELECT grp FROM relay WHERE wa=?', id)?.grp; // the regular phone sees what was written in Chat too
      if (grp) { const gid = waId(`gc|${grp}|${mid}`), { mentions: _, ...same } = content; await deliver(grp, same, gid).then(() => remember(grp, gid, mid, true, [], content.text ?? content.caption ?? ''), (e) => db.log('error', 'קבוצה לטלפון שלי', e.message)); }
    }
    said(l, { waId: waId(`${m.name}|${Math.max(0, out.findIndex((c) => c.text !== ''))}`), mine: isMe, author: name, text: words, quote: q ? { author: '', text: q.snippet } : m.quoted ? { author: m.quoted.name, text: snippet(m.quoted.text) } : null, files: items.map(asFile), at: Date.parse(m.createTime) || now(), past: !!m.past });
  }
  const p2done = new Set();

  /* ---------- people who follow a chat by mail ---------- */
  const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'application/pdf': 'pdf' };
  const asFile = ({ content: c }) => { const kind = ['image', 'video', 'audio', 'sticker', 'document'].find((k) => c[k]), mime = String(c.mimetype || (kind === 'sticker' ? 'image/webp' : 'application/octet-stream')).split(';')[0]; return { buf: c[kind], mime, name: c.fileName || `${kind}.${EXT[mime] || 'bin'}` }; };
  const followers = (id) => (mail?.configured() ? db.all('SELECT * FROM mailers WHERE wa=? ORDER BY at, email', id) : []);
  /** One letter in a follower's thread. Each follower has a thread of their own, so an answer tells who it came from. */
  function letter(m, { author = '', text = '', files = [], first = false }) {
    const n = first ? 0 : db.one('UPDATE mailers SET n=n+1 WHERE token=? RETURNING n', m.token).n;
    return { to: m.email, fromName: author ? `${cleanName(author)} · ${m.subject}` : m.subject, subject: m.subject, text, files, foot: first ? 'קותיס מערכות תקשורת' : '', id: `kcb.${m.token}.${n}`, refs: first ? [] : [`kcb.${m.token}.0`] };
  }
  /** Something was said in a chat, on either side, and has passed. */
  function said(l, e) {
    if (!e.past && !e.react && !e.revoke) toMail(l, { author: e.author, text: e.edit ? `✏️ ${e.text}` : [e.quote ? `> ${e.quote.author ? `${cleanName(e.quote.author)}: ` : ''}${snippet(e.quote.text) || 'הודעה'}` : '', e.text].filter(Boolean).join('\n'), files: e.files, skip: e.skip });
    if (e.unheard) return;
    try { hear?.(l, e); } catch (x) { db.log('error', 'מסך ההודעות', x.message); }
  }
  function toMail(l, { author, text = '', files = [], skip = '' }) {
    if (!text && !files.length) return;
    for (const m of followers(l.wa)) {
      if (m.email === skip) continue;
      const tagged = text.includes('@') && splitTags(text, [{ id: m.email, names: [m.name] }]).some((t) => t.id);
      mail.post(letter(m, { author, text: tagged ? `🔔 תייגו אותך בהודעה הזאת\n${text}` : text, files }), (e) => db.log('error', 'מייל לא נשלח', `${l.name}, ${m.name}: ${e.message}`));
    }
  }
  /** An answer that came by mail. It is taken only from the follower, and only as an answer inside their own thread: a thread's id is known to nobody else. */
  function fromMail(m) {
    if (!active() || m.auto || !m.from) return false;
    const token = /kcb\.([0-9a-f]{24})\.\d+@/.exec(m.refs.join(' '))?.[1], who = token && db.one('SELECT * FROM mailers WHERE token=?', token);
    if (!who) { const known = db.one('SELECT name FROM mailers WHERE email=?', m.from); if (known) db.log('error', 'מייל לא הועבר', `${known.name} כתב/ה מחוץ לשרשור. כדי לכתוב לשיחה משיבים למייל שהגיע ממנה`); return false; }
    if (who.email !== m.from) { db.log('error', 'מייל לא הועבר', `תשובה בשרשור של ${who.name} הגיעה מכתובת אחרת`); return false; }
    const l = link(who.wa); if (!l?.on_) return false;
    const files = m.files.filter((f) => f.buf.length && f.buf.length <= 100 * 1024 * 1024).slice(0, 10).map((f) => ({ path: keep(f.buf), mime: f.mime, name: f.name, size: f.buf.length }));
    if (!m.text && !files.length) return false;
    const id = sha(m.id || `${m.from}|${m.text}|${now()}`).slice(0, 20);
    if (enqueue('mail', l.wa, `mail|${id}`, { id, name: who.name, email: who.email, text: m.text, files, at: now() })) run('mail', l.wa);
    return true;
  }
  /** Words that did not come from WhatsApp or from Chat: an answer by mail, or the bridge's own messages screen. They are written on both sides. */
  async function fromMailbox(id, p) {
    const l = link(id); if (!l?.on_) return;
    const as = p.app ? settings().myName || wa.myName() || 'אני' : `${p.name} · מייל`, head = !p.app || l.is_group || settings().namesInPrivate ? bold(as) : '', mid = (n) => waId(`mail|${p.id}|${n}`), items = [], kept = [];
    for (const f of p.files || []) { try { items.push(await forWhatsApp(await readFile(f.path), f.mime, f.name)); kept.push(f); } catch (e) { db.log('error', p.app ? 'קובץ ממסך ההודעות' : 'קובץ ממייל', e.message); } }
    let text = p.text || ''; const mentions = [];
    if (l.is_group && text.includes('@')) text = splitTags(text, await wa.members(id).catch(() => [])).map((t) => { if (!t.id) return t.text; if (!mentions.includes(t.id)) mentions.push(t.id); return `@${t.id.split('@')[0]}`; }).join('');
    const q = p.quote ? db.one('SELECT * FROM map WHERE wa=? AND wa_id=? ORDER BY chat_name', id, p.quote) : null;
    let quoted = q && !q.wa_id.startsWith('zip-') ? { key: { remoteJid: id, id: q.wa_id, fromMe: !!q.from_me, ...(l.is_group && !q.from_me ? { participant: JSON.parse(q.author || '[]').at(-1) } : {}) }, message: { conversation: q.snippet || 'הודעה' } } : undefined;
    const body = [head, text].filter(Boolean).join('\n'), captioned = items.findIndex((i) => !i.solo), out = captioned < 0 ? [{ text: text || !items.length ? body : head ? `${items[0].solo} מאת ${head}` : '' }] : [];
    items.forEach((it, i) => out.push(i === captioned ? { ...it.content, ...(body ? { caption: body } : {}) } : it.content));
    const grp = settings().relay && db.one('SELECT grp FROM relay WHERE wa=?', id)?.grp, lead = out.length - items.length; // 1 when the words go as a message of their own
    for (const [i, content] of out.entries()) {
      if (content.text === '') continue;
      if (mentions.length && (content.text ?? content.caption)) content.mentions = mentions;
      await deliver(id, content, mid(i), quoted); quoted = undefined;
      if (p.app) db.run('INSERT OR IGNORE INTO parts VALUES(?,?,?)', mid(0), mid(i), now());
      if (grp) { const gid = waId(`gc|${grp}|${mid(i)}`), { mentions: _, ...same } = content; await deliver(grp, same, gid).then(() => remember(grp, gid, mid(i), true, [], content.text ?? content.caption ?? ''), (e) => db.log('error', 'קבוצה לטלפון שלי', e.message)); }
    }
    // the same words in Chat, under the writer's name; from there they reach whoever follows the chat by mail
    const media = (f) => ({ kind: /^image\//.test(f.mime) ? 'image' : /^video\//.test(f.mime) ? 'video' : /^audio\//.test(f.mime) ? 'audio' : 'document', label: /^audio\//.test(f.mime) ? 'הקלטה' : 'קובץ', mime: f.mime, size: f.size, name: f.name });
    const quote = q ? { id: q.wa_id, jid: JSON.parse(q.author || '[]').at(-1) || '', text: q.snippet } : undefined;
    (kept.length ? kept : [null]).forEach((f, i) => { const key = mid(i ? lead + i : 0); enqueue('wa2gc', id, `wa|${id}|${key}`, { id: key, fromMe: true, as, authors: [], author: '', at: p.at, content: { text: i ? '' : p.text || '', ...(f ? { media: media(f) } : {}), ...(quote && !i ? { quote } : {}) }, ...(f ? { disk: f.path } : {}), ...(p.email ? { skipMail: p.email } : {}), ...(p.app && i ? { unheard: true } : {}) }); }); // a second file from the messages screen is already shown there
    run('wa2gc', id);
  }
  /**
   * What a space already holds goes to the messages screen: the messages of both sides, each at the time it was written.
   * A message that came from WhatsApp is told apart from one written in Chat by the id it is remembered under.
   */
  async function toScreen(id, p) {
    const l = link(id); if (!l?.space || !hear) return;
    if (p.all) {
      const list = (await withLock(l.space, () => gc.list(l.space, new Date(now() - SCREEN_DAYS * DAY).toISOString()))).filter((x) => !x.deleteTime && !x.privateMessageViewer);
      const round = now(); db.tx(() => { for (const x of list) enqueue('fill', id, `fill|${round}|${x.name}`, { one: x }); enqueue('fill', id, `fillend|${id}|${round}`, { end: true }); });
      if (list.length) db.log('info', 'מסך ההודעות', `${l.name}: ${list.length === 1 ? 'הודעה קודמת אחת' : `${list.length} הודעות קודמות`}`);
      return;
    }
    if (p.end) { hear(l, { changed: true }); return; }
    const x = p.one, rows = db.all('SELECT * FROM map WHERE chat_name=? ORDER BY at, rowid', x.name), mids = new Set(Array.from({ length: 12 }, (_, i) => waId(`${x.name}|${i}`)));
    if (rows.some((r) => r.wa_id === '')) return; // a line of the bridge itself
    const src = rows.find((r) => !mids.has(r.wa_id)), acc = gc.status().account, mine0 = x.sender?.name === `users/${acc?.id}`;
    let text = fromChatText(x).replace(/[\u2061-\u2064]/g, ''), at = Date.parse(x.createTime) || now(), quote = null, mine = mine0, key = rows[0]?.wa_id || waId(`${x.name}|0`);
    const bridge = !!src || x.clientAssignedMessageId?.startsWith(OWN_ID) || x.sender?.type === 'BOT' || (mine0 && !rows.length && /^\*[^*\n]+\*(\n|$)/.test(text)); // the last: written by the bridge as the account itself, and no longer remembered
    let author = (mine && (settings().myName || acc?.name)) || x.sender?.displayName || db.one('SELECT name FROM people WHERE id=?', x.sender?.name || '')?.name || '';
    if (bridge) { // written here by the bridge: the writer and the time stand in its first line
      const lines = text.split('\n'), head = /^\*(.+)\*$/.exec(lines[0]);
      if (head) {
        const when = / · (\d{1,2})\.(\d{1,2})\.(\d{4}), (\d{1,2}):(\d{2})$/.exec(head[1]); author = head[1].replace(/ · \d+\.\d+\.\d{4}.*$/, ''); lines.shift(); if (when) at = moment(...when.slice(1).map(Number));
        if (lines[0]?.startsWith('> ')) { const q = lines.shift().slice(2), cut = q.indexOf(': '); quote = cut > 0 && cut < 60 ? { author: q.slice(0, cut), text: q.slice(cut + 2) } : { author: '', text: q }; }
        text = lines.join('\n');
      }
      mine = !!src?.from_me; key = src?.wa_id || waId(`old|${x.name}`);
    }
    const files = [], fresh = now() - at < SCREEN_FILES * DAY;
    for (const a of x.attachment || []) {
      const meta = { mime: a.contentType || 'application/octet-stream', name: a.contentName || 'file' };
      if (!a.attachmentDataRef || !fresh) { files.push({ ...meta, gone: true }); continue; }
      try { files.push({ ...meta, buf: await gc.download(a.attachmentDataRef.resourceName, SCREEN_FILE) }); } catch (e) { if (!e.permanent && p.tries < 3) throw e; files.push({ ...meta, gone: true }); }
    }
    if (!quote && x.quoted) quote = { author: x.quoted.name, text: snippet(x.quoted.text) };
    hear(l, { waId: key, mine, author, text, quote, files, at, past: true, fill: true });
  }
  /** One earlier message of the chat as a letter: who wrote it, when, the words and the files. */
  async function mailOld(l, x, to, tries) {
    const m = db.one('SELECT * FROM mailers WHERE wa=? AND email=?', l.wa, to); if (!m || !mail?.configured()) return;
    let text = fromChatText(x).replace(/[\u2061-\u2064]/g, ''), author = x.sender?.displayName || gc.status().account?.name || '';
    const bridge = x.clientAssignedMessageId?.startsWith(OWN_ID) || x.sender?.type === 'BOT' || !!db.one("SELECT 1 FROM map WHERE chat_name=? AND author<>'[]'", x.name), [head, ...rest] = text.split('\n');
    if (bridge && /^\*.+\*$/.test(head)) { author = head.slice(1, -1).replace(/ · \d+\.\d+\.\d{4}.*$/, ''); text = rest.join('\n'); }
    const files = [];
    for (const a of x.attachment || []) {
      try { if (!a.attachmentDataRef) throw Object.assign(new Error('קובץ מדרייב'), { permanent: true }); files.push({ buf: await gc.download(a.attachmentDataRef.resourceName, 20 * 1024 * 1024), mime: a.contentType || 'application/octet-stream', name: a.contentName || 'file' }); } catch (e) { if (!e.permanent && tries < 3) throw e; text += `\n[הקובץ ${a.contentName || ''} לא צורף]`; }
    }
    try { await mail.send(letter(m, { author, text: `🕓 ${date(Date.parse(x.createTime))}\n${text}`.trim(), files })); } catch (e) { throw Object.assign(new Error(`מייל: ${e.message}`), { permanent: !!e.permanent }); }
    if (pause) await new Promise((r) => { setTimeout(r, pause); }); // a mail server slows down whoever sends many letters at once
  }
  const unreadable = (uri) => (/googleusercontent/.test(uri) ? '[תמונה שלא הצלחתי להעביר]' : uri);
  /** A picture chosen inside Chat. It has no file name and no download button, only an address. */
  async function gif(uri) {
    try {
      if (!/^https:\/\/([\w-]+\.)*(tenor\.com|giphy\.com|googleusercontent\.com|gstatic\.com|klipy\.com)\//.test(uri)) return null;
      const r = await fetch(uri, { signal: AbortSignal.timeout(30_000) });
      const mime = /^image\/(gif|png|jpeg|webp)/.exec(r.headers.get('content-type') || '')?.[0];
      if (!r.ok || !mime || Number(r.headers.get('content-length')) > 20e6) return null;
      return { buf: Buffer.from(await r.arrayBuffer()), mime, name: `image.${mime.slice(6).replace('jpeg', 'jpg')}` };
    } catch { return null; }
  }

  /* ---------- queue ---------- */
  const up = { wa2gc: () => gc.ready(), hist: () => wa.ready() && gc.ready(), gc2wa: () => wa.ready() && gc.ready(), relay: () => wa.ready(), back: () => wa.ready(), mail: () => wa.ready(), fill: () => gc.ready() };
  function run(dir, id) {
    const lane = `${dir}|${id}`; if (running.has(lane)) return running.get(lane);
    const old = [...running.keys()].filter((k) => k.startsWith('hist|')).length, fills = [...running.keys()].filter((k) => k.startsWith('fill|')).length; // earlier messages go one chat at a time, so new ones are never held up
    if (dir === 'hist' ? old : dir === 'fill' ? fills : running.size - old - fills >= 6) return null; // the timer picks it up again
    const p = (async () => {
      for (;;) {
        if (!settings().active || !up[dir]()) return;
        const j = db.one('SELECT * FROM jobs WHERE done=0 AND dir=? AND wa=? ORDER BY id LIMIT 1', dir, id);
        if (!j || j.next_at > now()) return;
        const payload = JSON.parse(j.payload, BufferJSON.reviver); payload.tries = j.tries;
        try {
          await { wa2gc: toChat, gc2wa: toWhatsApp, hist: toHistory, relay: toRelay, back: toPerson, mail: fromMailbox, fill: toScreen }[dir](id, payload);
          db.run('UPDATE jobs SET done=1, payload=NULL, error=NULL WHERE id=?', j.id);
        } catch (e) {
          if (!up[dir]()) return; // went offline in the middle: not the message's fault
          const l = link(id), google = dir === 'wa2gc' || dir === 'hist';
          if (dir === 'relay' && [403, 404].includes(e.output?.statusCode) && db.run('DELETE FROM relay WHERE wa=?', id).changes) e.early = true; // the group is gone: a new one opens
          if (google && e.status === 404 && l?.space && !(await gc.exists(l.space).catch(() => true))) {
            db.run('UPDATE links SET space=NULL, gen=gen+1 WHERE wa=?', id); db.log('info', 'מרחב נמחק', `${l.name}: ייפתח מרחב חדש`); e.permanent = false;
          }
          if (google && l?.as_bot && l.space && (e.status === 403 || e.status === 404)) { db.run('UPDATE links SET as_bot=0 WHERE wa=?', id); e.permanent = false; } // the app was removed: go on as the user
          if (e.status === 403) e.permanent = false; // an access problem of the whole space, not of this message
          if (e.permanent || now() - j.at > GIVE_UP) { db.run('UPDATE jobs SET done=1, payload=NULL, error=? WHERE id=?', e.message, j.id); db.log('error', google ? 'לא עבר לצ\'אט' : 'לא עבר לוואטסאפ', `${l?.name || ''}: ${e.message}`); } else {
            db.run('UPDATE jobs SET tries=tries+?, next_at=?, error=? WHERE id=?', e.early ? 0 : 1, now() + (e.wait ?? Math.min(5 * MIN, 2000 * 2 ** j.tries)), e.message, j.id);
            if (!e.early && retry.get(lane) !== e.message) { retry.set(lane, e.message); db.log('error', 'ניסיון חוזר', `${l?.name || ''}: ${e.message}`); }
            return;
          }
        }
        retry.delete(lane);
      }
    })().catch((e) => db.log('error', 'תור', e.stack || e.message)).finally(() => running.delete(lane));
    running.set(lane, p); return p;
  }

  async function tick() {
    if (ticking) return; ticking = true;
    try {
      if (!active()) return;
      for (const r of db.all('SELECT DISTINCT dir, wa FROM jobs WHERE done=0 AND next_at<=?', now())) run(r.dir, r.wa);
      if (!gc.ready()) return;
      if (!filled && settings().history && wa.ready()) { // chats opened before this version, or before the switch was turned on
        filled = true;
        for (const l of db.all('SELECT * FROM links WHERE space IS NOT NULL AND on_=1 AND hist=0')) { const m = db.one("SELECT wa_id, from_me, at FROM map WHERE wa=? AND wa_id<>'' AND wa_id NOT LIKE 'zip-%' ORDER BY at LIMIT 1", l.wa); if (m) askHistory(l, { jid: l.wa, id: m.wa_id, fromMe: !!m.from_me, at: m.at }); }
      }
      if (hear) { // the messages screen starts with what each space already holds. Reading a space back takes the page for a while, so the chats go two minutes apart, the most active first
        let i = 0; for (const l of db.all('SELECT wa FROM links WHERE space IS NOT NULL AND on_=1 AND filled=0 ORDER BY last_at DESC')) { const key = `fillall|${l.wa}|${now()}`; db.run('UPDATE links SET filled=1 WHERE wa=?', l.wa); enqueue('fill', l.wa, key, { all: true }); if (i) db.run('UPDATE jobs SET next_at=? WHERE key=?', now() + i * 2 * MIN, key); i++; }
      }
      const links = db.all('SELECT * FROM links WHERE space IS NOT NULL AND on_=1 ORDER BY last_at DESC'), due = new Map();
      if (now() - lastList > 6000) {
        lastList = now();
        const byName = new Map(links.map((l) => [l.space, l]));
        const all = await gc.spaces(); await fromSpaces(all);
        for (const s of all) if (s.lastActiveTime) { hasActivity = true; const l = byName.get(s.name); if (l && s.lastActiveTime > l.cursor) due.set(l.space, l); }
      }
      if (!gc.changesOnly) for (const l of links) if (now() - l.last_at < 15 * MIN && due.size < 30) due.set(l.space, l);
      for (let i = 0, n = gc.changesOnly ? 0 : hasActivity ? 5 : 20; i < Math.min(n, links.length); i++) { cold = (cold + 1) % links.length; due.set(links[cold].space, links[cold]); }
      const list = [...due.values()];
      await Promise.all(Array.from({ length: 6 }, async () => {
        for (let l; (l = list.shift());) await pollSpace(link(l.wa)).catch((e) => {
          if (e.status === 404 || e.status === 403) return; // removed space: noticed on the next message
          throw e;
        });
      }));
      if (problem.startsWith('קריאה')) problem = '';
    } catch (e) { problem = `קריאה מצ'אט: ${e.message}`; } finally { ticking = false; }
  }

  return {
    fromWhatsApp, fromGroup, fromHistory, fromExport, newInExport, renamed, tick, fromMail,
    /** Written in the bridge's own messages screen: it goes out as anything the owner writes. Returns the id the message will have in WhatsApp. */
    write(id, { text = '', files = [], quote = '' }) {
      const l = link(id), words = String(text).trim(); if (!l) throw new Error('השיחה לא נמצאה'); if (!l.on_) throw new Error('השיחה כבויה. מדליקים אותה במסך הניהול'); if (!words && !files.length) throw new Error('אין מה לשלוח');
      const key = randomBytes(10).toString('hex'); enqueue('mail', id, `app|${key}`, { id: key, app: true, text: words, files, quote: String(quote || ''), at: now() }); run('mail', id);
      return waId(`mail|${key}|0`);
    },
    /** The owner corrects (text) or takes back (null) a message of his own, from the messages screen. WhatsApp gets it at once; Chat, the screen and whoever follows by mail get it in the chat's turn, like a correction that came from the phone. */
    async change(id, target, text) {
      const l = link(id), first = String(target), r = db.one('SELECT * FROM map WHERE wa=? AND wa_id=? ORDER BY chat_name', id, first), own = db.one('SELECT 1 FROM sent WHERE wa_id=?', first) || db.one('SELECT 1 FROM parts WHERE first=?', first);
      if (!l || first.startsWith('zip-') || (r ? !r.from_me : !own)) throw new Error(r ? 'אפשר לשנות רק הודעה שלך' : 'ההודעה עוד בדרך לוואטסאפ. מנסים שוב בעוד רגע');
      const inChat = !!r && Array.from({ length: 12 }, (_, i) => waId(`${r.chat_name}|${i}`)).includes(first); // written in Chat itself
      const key = (x) => ({ remoteJid: id, id: x, fromMe: true }), mark = now(), toChat = (name, message) => { const mid = waId(`${name}|${mark}`); enqueue('wa2gc', id, `wa|${id}|${mid}`, { id: mid, fromMe: true, authors: [], author: '', at: mark, raw: { key: key(mid), message } }); };
      if (text == null) {
        const ids = [...new Set([...db.all('SELECT wa_id FROM parts WHERE first=? ORDER BY rowid', first).map((x) => x.wa_id), ...(inChat ? db.all('SELECT wa_id FROM map WHERE chat_name=? AND from_me=1', r.chat_name).map((x) => x.wa_id) : [first])])];
        for (const x of ids) await deliver(id, { delete: key(x) }, waId(`del|${x}`));
        hear?.(l, { revoke: first }); for (const x of ids) toChat(`del|${x}`, { protocolMessage: { type: 0, key: { id: x } } }); run('wa2gc', id); return;
      }
      const words = String(text).trim(); if (!words) throw new Error('אין מה לשמור'); if (inChat) throw new Error("הודעה שנכתבה בצ'אט עורכים בצ'אט");
      const head = own && (l.is_group || settings().namesInPrivate) ? bold(settings().myName || wa.myName() || 'אני') : ''; // the bridge wrote the name above the words, the phone itself did not
      await deliver(id, { text: [head, words].filter(Boolean).join('\n'), edit: key(first) }, waId(`edit|${first}|${mark}`));
      hear?.(l, { edit: first, text: words }); toChat(`edit|${first}`, { protocolMessage: { type: 14, key: { id: first }, editedMessage: { conversation: words } } }); run('wa2gc', id);
    },
    /** Another name for a chat, from the messages screen: the WhatsApp group and the space in Chat get it too. A private chat has no name of its own in WhatsApp, so there only the space changes. */
    async rename(id, name) {
      const l = link(id), n = cleanName(name); if (!l) throw new Error('השיחה לא נמצאה'); if (!n) throw new Error('חסר שם'); if (n === l.name) return {};
      if (l.is_group) { try { await wa.rename(id, n); } catch (e) { throw new Error(`וואטסאפ לא שינה את שם הקבוצה. רק מי שמנהל את הקבוצה יכול לשנות אותו (${e.message})`); } }
      db.run('UPDATE links SET name=? WHERE wa=?', n, id);
      if (l.space) { enqueue('wa2gc', id, `name|${id}|${now()}|${n}`, { rename: n }); run('wa2gc', id); }
      return {};
    },
    /** A reaction from the messages screen, on a message of either side. An empty one takes it back. */
    async react(id, target, text) {
      const l = link(id), r = db.one('SELECT * FROM map WHERE wa=? AND wa_id=? ORDER BY chat_name', id, String(target)); if (!l || !r || r.wa_id.startsWith('zip-')) throw new Error('על ההודעה הזאת אי אפשר להגיב');
      await deliver(id, { react: { text: String(text || ''), key: { remoteJid: id, id: r.wa_id, fromMe: !!r.from_me, ...(l.is_group && !r.from_me ? { participant: JSON.parse(r.author || '[]').at(-1) } : {}) } } }, waId(`react|${r.wa_id}|${now()}`));
      said(l, { react: r.wa_id, text: String(text || ''), author: settings().myName || wa.myName() || 'אני', mine: true });
    },
    /** A person who gets the chat by mail, and writes to it by answering. The first letter opens their thread. */
    async mailAdd(id, address, called, history) {
      const l = link(id); if (!l) throw new Error('השיחה לא נמצאה'); if (!mail?.configured()) throw new Error('קודם מגדירים את תיבת המייל של הגשר');
      const email = String(address || '').trim().toLowerCase(), name = cleanName(called); if (!validAddress(email)) throw new Error('כתובת המייל לא תקינה'); if (!name) throw new Error('חסר שם');
      if (email === mail.status().user) throw new Error('זאת הכתובת של הגשר עצמו');
      if (db.one('SELECT 1 FROM mailers WHERE wa=? AND email=?', id, email)) throw new Error('הכתובת הזאת כבר מצורפת לשיחה');
      if (db.one('SELECT COUNT(*) n FROM mailers WHERE wa=?', id).n >= 20) throw new Error('אפשר לצרף עד 20 כתובות לשיחה');
      const m = { email, name, token: randomBytes(12).toString('hex'), subject: l.name };
      await mail.send(letter(m, { first: true, text: `שלום ${name},\nצירפו אותך לשיחה "${l.name}".\nכל הודעה שנכתבת בה תגיע אליך לכאן, באותו שרשור.\nכדי לכתוב לשיחה משיבים למייל הזה. אפשר לצרף קבצים, ואפשר לתייג מישהו עם @ והשם שלו.` }));
      db.run('INSERT INTO mailers(wa,email,name,token,subject,n,at) VALUES(?,?,?,?,?,0,?)', id, email, name, m.token, m.subject, now()); db.log('info', 'צירוף למייל', `${l.name}: ${name}`);
      if (history && l.space) this.mailHistory(id, email);
      return {};
    },
    mailRemove(id, email) { return db.run('DELETE FROM mailers WHERE wa=? AND email=?', id, String(email).toLowerCase()).changes; },
    /** Everything that is in the chat's space, letter after letter, oldest first. A message that was already sent this way is not sent again. */
    mailHistory(id, email) {
      const l = link(id), m = db.one('SELECT * FROM mailers WHERE wa=? AND email=?', id, String(email).toLowerCase()); if (!l || !m) throw new Error('הכתובת לא מצורפת לשיחה');
      if (!l.space) throw new Error('לשיחה הזאת עוד אין מרחב בצ\'אט, ולכן אין מה לשלוח');
      const ask = db.one('SELECT payload FROM jobs WHERE done=0 AND key=?', `hist|${id}`); if (ask) db.run('DELETE FROM jobs WHERE key=?', `hist|${id}`); // a phone that does not answer must not hold up the letters; its turn comes after them
      enqueue('hist', id, `mailall|${m.token}|${now()}`, { mailAll: m.email, ...(ask ? { ask: JSON.parse(ask.payload) } : {}) }); run('hist', id);
    },
    start() { timer = setInterval(() => tick(), 3000); },
    stop() { clearInterval(timer); return Promise.allSettled([...running.values()]); },
    async idle() { while (running.size) await Promise.allSettled([...running.values()]); },
    problem: () => problem,
    async open(id, name, isGroup) { let l = ensure(id, name, isGroup); if (!l.on_) this.toggle(id, true); if (!l.space) l = await openSpace(link(id)); return l; },
    /** A new WhatsApp group by its name, from the admin screen. WhatsApp opens no group without a second member, so the owner's regular phone is put in it. It gets its space at once. */
    async createGroup(name) {
      const n = cleanName(name); if (!n) throw new Error('חסר שם לקבוצה');
      if (!settings().relayPhone) throw new Error('קודם שומרים בהגדרות את "המספר הרגיל שלי". וואטסאפ לא פותח קבוצה בלי משתתף נוסף, והמספר הזה מצורף אליה');
      if (db.one('SELECT 1 FROM links WHERE name=? AND is_group=1', n)) throw new Error('כבר יש קבוצה בשם הזה');
      let id; try { id = await newGroup(n, (x) => { ensure(x, n, true); db.run('UPDATE links SET made=1, hist=1 WHERE wa=?', x); }); } catch (e) { if (e.early) throw new Error('אפשר לפתוח קבוצה אחת בדקה, ועד 30 ביום. לנסות שוב בעוד רגע'); throw e; }
      return this.open(id, n, true);
    },
    /** A new space for a chat that has one, for example to let people from outside in. What was written moves along; the old space stays in Chat. */
    async reopen(id) {
      const l = link(id); if (!l) throw new Error('השיחה לא נמצאה'); if (!l.space) return openSpace(l);
      await pollSpace(l); // what was just written there still goes to WhatsApp
      db.run('UPDATE links SET gen=gen+1 WHERE wa=?', id); const n = await openSpace(link(id)), rooms = db.get('rooms', null);
      if (rooms) { rooms.list[l.space] = { n: l.name, old: 1 }; db.set('rooms', rooms); }
      enqueue('hist', id, `copyall|${n.space}`, { copyFrom: l.space }); run('hist', id); return n;
    },
    /** Switching on starts from now: what was written while it was off stays where it was. */
    toggle(id, on) { db.run('UPDATE links SET on_=?, cursor=CASE WHEN ? THEN ? ELSE cursor END WHERE wa=?', on ? 1 : 0, on ? 1 : 0, new Date(now()).toISOString(), id); if (!on) db.run('UPDATE jobs SET done=1, payload=NULL WHERE wa=? AND done=0', id); },
    resume() { db.run('UPDATE links SET cursor=?', new Date(now()).toISOString()); },
    suspend() { db.run('UPDATE jobs SET done=1, payload=NULL WHERE done=0'); },
  };
}
