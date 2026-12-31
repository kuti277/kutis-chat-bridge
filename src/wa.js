import { rmSync } from 'node:fs';
import QRCode from 'qrcode';
import makeWASocket, { useSqliteAuthState, fetchLatestWaWebVersion, downloadMediaMessage, Browsers, BufferJSON, DisconnectReason } from '@whiskeysockets/baileys';

const quiet = { level: 'silent', trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, child() { return quiet; } };
export const plainJid = (j) => String(j || '').replace(/:\d+(?=@)/, '');
export const phoneOf = (...jids) => { const j = jids.find((x) => x?.endsWith('@s.whatsapp.net')); return j ? j.split(/[:@]/)[0] : ''; };
const CHAT = /@(s\.whatsapp\.net|lid|g\.us)$/;

/** WhatsApp Web connection to a scanned number (not an official Meta product). */
export function createWa({ db, file, onMessage, onGroup = () => {}, onRename = () => {}, onHistory = () => {}, onOpen = () => {}, socket = makeWASocket, askTime = 40_000, calm = 60_000 }) {
  let sock = null, auth = null, state = 'off', qr = '', me = '', mine = [], detail = '', pastTimer = null;
  const groups = new Map(), asking = new Set();
  let creating = null;
  const wipe = () => { for (const s of ['', '-wal', '-shm']) rmSync(file + s, { force: true }); };
  const person = (id, name, saved) => { if (id && name) db.run('INSERT INTO people VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, saved=excluded.saved WHERE excluded.saved>=saved', plainJid(id), name, saved ? 1 : 0); };
  const contacts = (list) => { for (const c of list) for (const id of [c.id, c.lid, c.phoneNumber]) { person(id, c.name, true); person(id, c.notify || c.verifiedName, false); } };

  async function stop() {
    clearTimeout(pastTimer); const s = sock, a = auth; sock = auth = null; qr = ''; state = 'off';
    if (s) { try { await s.disconnect(); } catch { /* closed */ } }
    try { a?.close(); } catch { /* closed */ }
  }
  async function connect() {
    if (state !== 'off') return;
    state = 'connecting'; detail = '';
    try {
      auth = await useSqliteAuthState({ dbPath: file, driver: 'node:sqlite' });
      const { version } = await fetchLatestWaWebVersion().catch(() => ({}));
      if (!auth.state.creds?.me) db.set('wa_desktop', true); // only a desktop app is given the whole history; what a linked device said about itself stays as it was
      const s = sock = socket({
        auth: auth.state, logger: quiet, autoConnect: false, browser: Browsers.windows(db.get('wa_desktop') ? 'Desktop' : 'KUTIS Chat Bridge'), ...(version ? { version } : {}),
        syncFullHistory: !!db.get('wa_desktop'), shouldSyncHistoryMessage: () => true, autoImportGroupHistory: true, markOnlineOnConnect: false,
        shouldIgnoreJid: (jid) => /@(broadcast|newsletter)$/.test(jid || ''),
        cachedGroupMetadata: async (jid) => groups.get(jid),
      });
      const save = auth.saveCreds, live = (fn) => (x) => { if (s === sock) Promise.resolve().then(() => fn(x)).catch((e) => db.log('error', 'וואטסאפ', e.message)); };
      s.ev.on('creds.update', live(save));
      s.ev.on('connection.update', live(async (u) => {
        if (u.qr) { qr = await QRCode.toDataURL(u.qr, { width: 320, margin: 2 }); state = 'qr'; }
        if (u.connection === 'open') {
          state = 'open'; qr = ''; detail = ''; me = phoneOf(s.user?.id, s.user?.phoneNumber); mine = [s.user?.id, s.user?.lid, s.user?.phoneNumber].filter(Boolean).map(plainJid);
          if (!db.get('wa_since')) db.set('wa_since', Date.now());
          db.set('wa_linked', true); db.log('info', 'וואטסאפ', 'מחובר');
          await loadGroups().then(compareGroups).catch((e) => db.log('error', 'טעינת קבוצות', e.message));
          onOpen(); keepPast();
        }
        if (u.connection === 'close') {
          const code = u.lastDisconnect?.error?.output?.statusCode;
          if (code === DisconnectReason.loggedOut) { await stop(); wipe(); db.set('wa_linked', false); db.del('wa_since'); db.del('wa_groups'); detail = 'החיבור נותק מהטלפון. צריך לסרוק שוב.'; db.log('error', 'וואטסאפ', detail); return; }
          if (code === DisconnectReason.connectionReplaced) { await stop(); detail = 'החיבור נפתח במקום אחר.'; return; }
          if (code === DisconnectReason.forbidden) { await stop(); detail = 'וואטסאפ חסם את המספר הזה.'; db.log('error', 'וואטסאפ', detail); return; }
          if (!s.user && code !== DisconnectReason.restartRequired) { await stop(); detail = 'הקוד פג. אפשר לבקש קוד חדש.'; return; }
          state = 'connecting'; detail = 'מתחבר מחדש…';
        }
      }));
      s.ev.on('contacts.upsert', live(contacts)); s.ev.on('contacts.update', live(contacts));
      s.ev.on('messaging-history.set', live((h) => { contacts(h.contacts || []); for (const f of [...asking]) f(h); keepPast(h); }));
      const forget = (id) => groups.delete(id);
      s.ev.on('groups.update', live((l) => l.forEach((g) => { forget(g.id); if (g.subject) named(g.id, g.subject, true); })));
      s.ev.on('groups.upsert', live(async (l) => { for (const g of l) await joined(g.id); }));
      s.ev.on('group-participants.update', live(async (g) => { forget(g.id); if (g.action === 'add') await joined(g.id); }));
      s.ev.on('messages.upsert', live(async ({ messages }) => { for (const m of messages) await incoming(m); }));
      s.ev.on('messages.update', live(async (list) => {
        // edits that arrive encrypted are only readable here
        for (const { key, update } of list) if (update?.message?.editedMessage?.message) await incoming({ key: { ...key, id: `${key.id}~edit` }, messageTimestamp: update.messageTimestamp, message: { protocolMessage: { type: 14, key: { id: key.id }, editedMessage: update.message.editedMessage.message } } });
      }));
      s.connect().catch((e) => { if (s === sock && state === 'connecting') { stop(); detail = `החיבור נכשל: ${e.message}`; } });
    } catch (e) { await stop(); detail = `החיבור נכשל: ${e.message}`; db.log('error', 'וואטסאפ', e.message); }
  }
  async function group(jid) { if (!groups.has(jid)) groups.set(jid, await sock.groupMetadata(jid)); return groups.get(jid); }
  async function loadGroups() { if (state !== 'open') throw new Error('קודם צריך לחבר את הוואטסאפ'); for (const g of Object.values(await sock.groupFetchAllParticipating())) groups.set(g.id, g); }
  const announce = (g) => { if (!g.isCommunity) onGroup({ id: g.id, name: g.subject || 'קבוצה' }); }; // a community itself holds no messages, only its groups do
  /** A group that got another name, now or while the bridge was off. */
  function named(id, name, changed = false) { const all = db.get('wa_names', {}), old = all[id]; if (old === name) return; all[id] = name; db.set('wa_names', all); if (changed || old) onRename({ id, name }); }
  /** Right after linking the phone sends its chats in parts, newest part first. They are kept until it is quiet, and then handed over chat by chat in order. */
  function keepPast(h) {
    if (h && ![0, 2, 3].includes(h.syncType) && !h.messages?.some((m) => m.groupHistoryIndividualMessageInfo)) return; // the last kind: what a member shared when this number was added to a group
    if (h) db.tx(() => { for (const m of h.messages || []) if (m.message && m.key?.id && CHAT.test(m.key.remoteJid) && !m.key.remoteJid.startsWith('0@')) db.run('INSERT OR IGNORE INTO past VALUES(?,?,?,?)', m.key.remoteJid, m.key.id, Number(m.messageTimestamp || 0), JSON.stringify(m, BufferJSON.replacer)); });
    clearTimeout(pastTimer); if (db.one('SELECT 1 FROM past')) { pastTimer = setTimeout(() => { givePast().catch((e) => db.log('error', 'ייבוא מוואטסאפ', e.message)); }, calm); pastTimer.unref?.(); }
  }
  async function givePast() {
    const s = sock; if (state !== 'open') return; if (!groups.size) await loadGroups().catch(() => {});
    for (const { jid } of db.all('SELECT jid, MAX(at) last FROM past GROUP BY jid ORDER BY last DESC')) {
      const isGroup = jid.endsWith('@g.us'), rows = db.all('SELECT id, raw FROM past WHERE jid=? ORDER BY at, rowid DESC', jid); if (s !== sock) return;
      if (!isGroup || (groups.has(jid) && !groups.get(jid).isCommunity)) { // a group I left cannot be written to
        const phone = jid.endsWith('@lid') ? plainJid(await s.signalRepository?.lidMapping?.getPNForLID(jid).catch(() => null)) : '', list = [];
        for (const r of rows) { const m = JSON.parse(r.raw, BufferJSON.reviver); if (phone) m.key.remoteJidAlt ||= phone; list.push(await withReactions(m)); }
        const last = list.findLast((m) => !m.fromMe) || list.at(-1); onHistory({ ids: last.ids, isGroup, chatName: last.chatName, list });
      }
      db.tx(() => { for (const r of rows) db.run('DELETE FROM past WHERE jid=? AND id=?', jid, r.id); });
    }
  }
  const withReactions = async (m) => ({ ...await describe(m), reactions: (m.reactions || []).filter((r) => r.text).map((r) => ({ text: r.text, name: r.key?.fromMe ? '' : nameOf([r.key?.participantAlt, r.key?.participant || r.key?.remoteJid]) })) });
  /** Groups I was added to while the bridge was off. The first list after linking is only the starting point. */
  function compareGroups() { const known = db.get('wa_groups'), all = [...groups.values()]; db.set('wa_groups', all.map((g) => g.id)); for (const g of all) if (g.subject) named(g.id, g.subject); if (known) for (const g of all) if (!known.includes(g.id)) announce(g); }
  /** I was added to a group, or someone else was: only a group that was not known before counts. */
  async function joined(jid) {
    await creating; // a group the bridge opens itself is not news
    const known = db.get('wa_groups'); if (!known || known.includes(jid)) return;
    const g = await group(jid); if (!g.participants?.some((p) => [p.id, p.lid, p.phoneNumber].some((x) => x && mine.includes(plainJid(x))))) return;
    if (db.get('wa_groups').includes(jid)) return; // two notices of one event
    db.set('wa_groups', [...db.get('wa_groups'), jid]); announce(g);
  }
  const nameOf = (ids, push) => {
    const rows = ids.filter(Boolean).map((id) => db.one('SELECT name,saved FROM people WHERE id=?', plainJid(id))).filter(Boolean), phone = phoneOf(...ids);
    return rows.find((r) => r.saved)?.name || push || rows[0]?.name || (phone ? `+${phone}` : '');
  };

  async function incoming(m) {
    const k = m.key, jid = k?.remoteJid;
    if (!m.message || !jid || !CHAT.test(jid)) return;
    const at = Number(m.messageTimestamp || 0) * 1000, since = db.get('wa_since');
    if (!since || at < since - 5000) return; // from before the bridge was connected: asked for separately, chat by chat
    await onMessage(await describe(m));
  }
  async function describe(m) {
    const k = m.key, jid = k.remoteJid, at = Number(m.messageTimestamp || 0) * 1000;
    const isGroup = jid.endsWith('@g.us'), ids = (isGroup ? [jid] : [k.remoteJidAlt, jid]).filter((x) => x && CHAT.test(x)).map(plainJid).sort((a, b) => a.endsWith('@lid') - b.endsWith('@lid'));
    const authors = (isGroup ? [k.participantAlt, k.participant || m.participant] : ids).filter(Boolean).map(plainJid);
    if (!k.fromMe && m.pushName) for (const a of authors) person(a, m.pushName, false);
    const chatName = isGroup ? await group(jid).then((g) => g.subject, () => '') : nameOf(ids, k.fromMe ? '' : m.pushName);
    return { ids, id: k.id, fromMe: !!k.fromMe, authors, author: k.fromMe ? '' : nameOf(authors, m.pushName), isGroup, chatName: chatName || (isGroup ? 'קבוצה' : 'שיחה'), at, raw: { key: k, message: m.message, messageTimestamp: m.messageTimestamp } };
  }

  /** One request to the phone for what came before a message. null when it did not answer. */
  function ask(jid, from) {
    return new Promise((ok) => {
      let id = ''; const early = [];
      const end = (v) => { clearTimeout(t); asking.delete(on); ok(v); };
      const on = (h) => {
        if (id && h.peerDataRequestSessionId === id) return end(h.messages || []);
        const list = (h.messages || []).filter((m) => plainJid(m.key?.remoteJid) === plainJid(jid)); if (list.length) return end(list);
        if (!id) early.push(h); return undefined;
      };
      const t = setTimeout(() => end(null), askTime); asking.add(on);
      sock.fetchMessageHistory(50, { remoteJid: jid, id: from.id, fromMe: from.fromMe }, from.at).then((x) => { id = x; early.forEach(on); }, () => end(null));
    });
  }
  /** The last messages before `anchor`, oldest first. They come from the phone, so it has to be online. */
  async function history(jids, anchor, count) {
    if (state !== 'open') throw new Error('הוואטסאפ לא מחובר');
    const got = new Map(); let from = anchor, answered = false, chat = '';
    for (let i = 0; i < count / 50 + 8 && got.size < count; i++) {
      let list = null; // the phone keeps a chat under one of its ids and answers "nothing" about the others
      for (const j of chat ? [chat] : [...new Set(jids)]) { const r = await ask(j, from); if (r) list = r; if (r?.length) { chat = j; break; } }
      if (!list) break; answered = true;
      const sorted = list.filter((m) => m.key?.id && m.key.id !== anchor.id).sort((a, b) => Number(a.messageTimestamp) - Number(b.messageTimestamp)), first = sorted[0];
      if (!first || first.key.id === from.id || Number(first.messageTimestamp) * 1000 > from.at + 60_000) break; // nothing older is left
      for (const m of sorted) if (m.message && Number(m.messageTimestamp) * 1000 <= anchor.at + 60_000) got.set(m.key.id, m);
      from = { id: first.key.id, fromMe: !!first.key.fromMe, at: Number(first.messageTimestamp) * 1000 };
    }
    if (!answered) throw new Error('הטלפון לא מסר את ההודעות הקודמות');
    const out = [];
    for (const m of [...got.values()].sort((a, b) => Number(a.messageTimestamp) - Number(b.messageTimestamp)).slice(-count)) {
      out.push(await withReactions(m));
    }
    return out;
  }

  return {
    connect, stop, nameOf, history,
    status: () => ({ state, qr, me, detail }),
    ready: () => state === 'open',
    myName: () => sock?.user?.name || '',
    isMe: (jid) => mine.includes(plainJid(jid)),
    /** The people of a group with every name they can be tagged by. */
    async members(jid) {
      return ((await group(jid)).participants || []).map((p) => {
        const ids = [p.id, p.lid, p.phoneNumber].filter(Boolean).map(plainJid), phone = phoneOf(...ids);
        return { id: ids[0], names: [nameOf(ids), phone, phone && `+${phone}`, phone.startsWith('972') && `0${phone.slice(3)}`].filter(Boolean) };
      }).filter((p) => !mine.includes(p.id));
    },
    async groups() { await loadGroups(); return [...groups.values()].filter((g) => !g.isCommunity).map((g) => ({ id: g.id, name: g.subject || 'קבוצה', size: g.participants?.length || 0 })); },
    /** Opens a group of this number and one more. Who does not let strangers add them gets the group's invitation link instead. */
    async openGroup(name, phone) {
      if (state !== 'open') throw new Error('הוואטסאפ לא מחובר');
      const s = sock; let done; creating = new Promise((r) => { done = r; });
      try {
        const g = await s.groupCreate(name.slice(0, 100), [`${phone}@s.whatsapp.net`]); if (!g?.id) throw new Error('וואטסאפ לא פתח את הקבוצה');
        db.set('wa_groups', [...new Set([...(db.get('wa_groups') || []), g.id])]);
        const full = await s.groupMetadata(g.id).catch(() => null), inside = !full || full.participants.length > 1; if (full) groups.set(g.id, full);
        const code = inside ? '' : await s.groupInviteCode(g.id).catch(() => '');
        return { id: g.id, invite: code ? `https://chat.whatsapp.com/${code}` : '', inside };
      } finally { creating = null; done(); }
    },
    /** Is this number already in the group? */
    async inGroup(jid, phone) { return ((await group(jid)).participants || []).some((p) => phoneOf(...[p.id, p.lid, p.phoneNumber].filter(Boolean)) === phone); },
    /** Another name for a group. WhatsApp takes it only from someone who may change the group's details. */
    async rename(jid, name) { if (state !== 'open') throw new Error('הוואטסאפ לא מחובר'); await sock.groupUpdateSubject(jid, name.slice(0, 100)); },
    async lookup(phone) { const [r] = await sock.onWhatsApp(phone); return r?.exists ? plainJid(r.jid) : null; },
    async logout() { const s = sock; if (s && state === 'open') await s.logout().catch(() => {}); await stop(); wipe(); db.set('wa_linked', false); for (const k of ['wa_since', 'wa_groups', 'wa_names', 'wa_desktop']) db.del(k); db.run('DELETE FROM past'); detail = ''; me = ''; },
    async send(jid, content, { id, quoted }) { if (state !== 'open') throw new Error('הוואטסאפ לא מחובר'); return sock.sendMessage(jid, content, { messageId: id, ...(quoted ? { quoted } : {}) }); },
    download: (raw) => downloadMediaMessage(raw, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage, logger: quiet }),
  };
}
