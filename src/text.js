/** Pure text helpers. WhatsApp and Chat share *bold* _italic_ ~strike~, so message bodies pass through as they are. */
export const cleanName = (n) => String(n || '').replace(/[*_~`<>\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
export const bold = (n) => `*${cleanName(n) || 'ללא שם'}*`;
export const snippet = (t, n = 90) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return [...s].length > n ? `${[...s].slice(0, n).join('')}…` : s; };

/** A WhatsApp sender must not be able to ping a whole space or disguise a link through Chat's <…> syntax. */
export const guardChat = (t) => String(t || '').replace(/<(?=users\/|[a-z][a-z0-9+.-]*:[^>\s|]*\|)/gi, '<\u200b');

export function toChatText({ author, text, quote }) {
  const lines = [bold(author)];
  if (quote) lines.push(`> ${guardChat(`${quote.author ? `${cleanName(quote.author)}: ` : ''}${snippet(quote.text) || 'הודעה'}`)}`);
  if (text) lines.push(guardChat(text));
  return lines.join('\n');
}

/** A phone number as people write it -> digits with the country code, or ''. */
export const phoneOf = (t) => { const d = String(t || '').replace(/\D/g, '').replace(/^00/, '').replace(/^0(?=\d{8,9}$)/, '972'); return /^\d{10,15}$/.test(d) ? d : ''; };
/** The number a space is named after. The whole name has to be one, so dates and names with digits are left alone. */
export const phoneName = (t) => { const s = plain(t).trim(); return /^(\+|0|972)[\d\s()-]+$/.test(s) ? phoneOf(s) : ''; };

/** Chat's formatted text -> WhatsApp text. */
export function fromChatText(m) {
  const names = new Map();
  for (const a of m.annotations || []) if (a.userMention?.user) names.set(a.userMention.user.name, a.userMention.user.displayName);
  return String(m.formattedText || m.text || '')
    .replace(/<users\/([^>]+)>/g, (_, id) => `@${id === 'all' ? 'כולם' : names.get(`users/${id}`) || 'משתתף'}`)
    .replace(/<((?:https?|mailto|tel):[^|>\s]+)\|([^>]*)>/g, (_, url, label) => (label.trim() === url || !label.trim() ? url : `${label} (${url})`))
    .replace(/<((?:https?|mailto|tel):[^|>\s]+)>/g, '$1')
    .trim();
}

/** Splits on line/word borders so that every part fits Chat's limit in UTF-8 bytes. */
export function split(text, max = 3900) {
  const parts = []; let rest = text;
  while (Buffer.byteLength(rest) > max) {
    let end = 0, bytes = 0, soft = 0;
    for (const ch of rest) {
      bytes += Buffer.byteLength(ch); if (bytes > max) break;
      end += ch.length; if (ch === '\n' || ch === ' ') soft = end;
    }
    if (soft > end / 2) end = soft;
    parts.push(rest.slice(0, end).trimEnd()); rest = rest.slice(end).trimStart();
  }
  if (rest || !parts.length) parts.push(rest);
  return parts;
}

const plain = (s) => String(s || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').toLowerCase();
/**
 * Finds "@name" in a message and matches it to people: [{ id, names }]. A full name wins; a first name counts only when one person has it.
 * Returns the message in pieces: { text } or { id, text }.
 */
export function splitTags(text, people) {
  const full = new Map(), first = new Map();
  const add = (m, k, id) => { if (k) m.set(k, m.has(k) && m.get(k) !== id ? null : id); }; // null: two people share it
  for (const p of people) for (const n of p.names) { const k = plain(n).trim(); add(full, k, p.id); if (/\s/.test(k)) add(first, k.split(/\s+/)[0], p.id); }
  for (const [k, id] of first) if (k.length > 1 && !full.has(k)) full.set(k, id);
  const keys = [...full.keys()].sort((a, b) => b.length - a.length), out = []; let from = 0;
  for (const m of text.matchAll(/(?<![\p{L}\p{N}@._-])@/gu)) {
    if (m.index < from) continue;
    const rest = text.slice(m.index + 1), low = rest.toLowerCase(); if (low.length !== rest.length) continue;
    const k = keys.find((x) => low.startsWith(x) && !/^[\p{L}\p{N}]/u.test(low.slice(x.length))), id = k && full.get(k); if (!id) continue;
    if (m.index > from) out.push({ text: text.slice(from, m.index) });
    from = m.index + 1 + k.length; out.push({ id, text: text.slice(m.index, from) });
  }
  if (from < text.length) out.push({ text: text.slice(from) });
  return out;
}
/** The writer's line and the quoted line on top of a carried message are not the writer's words, so nobody is tagged from them. */
export function splitBody(text) { const l = text.split('\n'), n = 1 + (l[1]?.startsWith('> ') ? 1 : 0); return [l.slice(0, n).join('\n'), l.length > n ? `\n${l.slice(n).join('\n')}` : '']; }
