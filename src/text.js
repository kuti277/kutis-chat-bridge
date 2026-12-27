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
