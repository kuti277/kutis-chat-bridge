import { DatabaseSync } from 'node:sqlite';

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS links(wa TEXT PRIMARY KEY, space TEXT UNIQUE, name TEXT, is_group INTEGER DEFAULT 0, on_ INTEGER DEFAULT 1,
      cursor TEXT, as_bot INTEGER DEFAULT 0, gen INTEGER DEFAULT 0, uri TEXT, last_at INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS map(chat_name TEXT, wa TEXT, wa_id TEXT, from_me INTEGER, author TEXT, snippet TEXT, thread TEXT, as_bot INTEGER DEFAULT 0, at INTEGER,
      PRIMARY KEY(chat_name, wa_id));
    CREATE INDEX IF NOT EXISTS map_wa ON map(wa, wa_id);
    CREATE INDEX IF NOT EXISTS map_thread ON map(thread);
    CREATE TABLE IF NOT EXISTS sent(wa_id TEXT PRIMARY KEY, at INTEGER);
    CREATE TABLE IF NOT EXISTS parts(first TEXT, wa_id TEXT, at INTEGER, PRIMARY KEY(first, wa_id)); -- the WhatsApp messages that one message from the messages screen became
    CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY, dir TEXT, wa TEXT, key TEXT UNIQUE, payload TEXT, tries INTEGER DEFAULT 0, next_at INTEGER DEFAULT 0, at INTEGER, done INTEGER DEFAULT 0, error TEXT);
    CREATE INDEX IF NOT EXISTS jobs_open ON jobs(done, dir, wa, id);
    CREATE TABLE IF NOT EXISTS alias(id TEXT PRIMARY KEY, wa TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS people(id TEXT PRIMARY KEY, name TEXT NOT NULL, saved INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS members(space TEXT, id TEXT, name TEXT, email TEXT, PRIMARY KEY(space, id));
    CREATE TABLE IF NOT EXISTS relay(wa TEXT PRIMARY KEY, grp TEXT UNIQUE, at INTEGER);
    CREATE TABLE IF NOT EXISTS mailers(wa TEXT, email TEXT, name TEXT, token TEXT UNIQUE, subject TEXT, n INTEGER DEFAULT 0, at INTEGER, PRIMARY KEY(wa, email)); -- people who follow a chat by mail
    CREATE TABLE IF NOT EXISTS msgs(id INTEGER PRIMARY KEY, wa TEXT, wa_id TEXT, at INTEGER, mine INTEGER, author TEXT, text TEXT, quote TEXT, file TEXT, mime TEXT, fname TEXT, size INTEGER, reacts TEXT, edited INTEGER DEFAULT 0, UNIQUE(wa, wa_id)); -- what the bridge's own messages screen shows
    CREATE INDEX IF NOT EXISTS msgs_chat ON msgs(wa, at, id);
    CREATE TABLE IF NOT EXISTS pushsubs(endpoint TEXT PRIMARY KEY, p256dh TEXT, auth TEXT, at INTEGER); -- phones that asked to be told about a new message
    CREATE TABLE IF NOT EXISTS mailbox(addr TEXT PRIMARY KEY, name TEXT, subject TEXT, refs TEXT, seen INTEGER DEFAULT 0, at INTEGER); -- a conversation by mail in the messages screen: one for each address
    CREATE TABLE IF NOT EXISTS rmap(grp TEXT, id TEXT, wa_id TEXT, from_me INTEGER, author TEXT, snippet TEXT, at INTEGER, own INTEGER, PRIMARY KEY(grp, id));
    CREATE INDEX IF NOT EXISTS rmap_wa ON rmap(grp, wa_id);
    CREATE TABLE IF NOT EXISTS past(jid TEXT, id TEXT, at INTEGER, raw TEXT, PRIMARY KEY(jid, id)); -- what the phone sends once, right after linking
    CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY, at INTEGER, level TEXT, what TEXT, detail TEXT);
  `);
  if (!db.prepare('PRAGMA table_info(links)').all().some((c) => c.name === 'hist')) db.exec('ALTER TABLE links ADD COLUMN hist INTEGER DEFAULT 0'); // earlier messages were already asked for
  if (!db.prepare('PRAGMA table_info(links)').all().some((c) => c.name === 'made')) db.exec('ALTER TABLE links ADD COLUMN made INTEGER DEFAULT 0'); // a WhatsApp group the bridge opened for a space
  if (!db.prepare('PRAGMA table_info(links)').all().some((c) => c.name === 'seen')) db.exec('ALTER TABLE links ADD COLUMN seen INTEGER DEFAULT 0'); // the last message that was read in the messages screen
  if (!db.prepare('PRAGMA table_info(links)').all().some((c) => c.name === 'filled')) db.exec('ALTER TABLE links ADD COLUMN filled INTEGER DEFAULT 0'); // the messages screen already got what the space held
  if (!db.prepare('PRAGMA table_info(msgs)').all().some((c) => c.name === 'old')) db.exec('ALTER TABLE msgs ADD COLUMN old INTEGER DEFAULT 0'); // an earlier message that came in later: it is shown, and never counted as unread
  const cache = new Map();
  const q = (sql) => cache.get(sql) || (cache.set(sql, db.prepare(sql)), cache.get(sql));
  const one = (sql, ...a) => q(sql).get(...a);
  const all = (sql, ...a) => q(sql).all(...a);
  const run = (sql, ...a) => q(sql).run(...a);
  const DAY = 86_400_000;
  return {
    one, all, run, close: () => db.close(),
    get: (key, fallback) => { const r = one('SELECT value FROM kv WHERE key=?', key); return r ? JSON.parse(r.value) : fallback; },
    set: (key, value) => run('INSERT INTO kv VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value)),
    del: (key) => run('DELETE FROM kv WHERE key=?', key),
    tx(fn) { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
    log(level, what, detail = '') { run('INSERT INTO log(at,level,what,detail) VALUES(?,?,?,?)', Date.now(), level, what, String(detail).slice(0, 600)); },
    cleanup() {
      const now = Date.now();
      run('DELETE FROM jobs WHERE done=1 AND at<?', now - 14 * DAY);
      run('DELETE FROM sent WHERE at<?', now - 14 * DAY);
      run('DELETE FROM parts WHERE at<?', now - 14 * DAY);
      run('DELETE FROM map WHERE at<?', now - 90 * DAY);
      run('DELETE FROM rmap WHERE at<?', now - 90 * DAY);
      run('DELETE FROM log WHERE at<?', now - 30 * DAY);
    },
  };
}
