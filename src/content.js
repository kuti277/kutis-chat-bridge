import { normalizeMessageContent, getInteractiveResponse } from '@whiskeysockets/baileys';

const SILENT = new Set(['protocolMessage', 'reactionMessage', 'encReactionMessage', 'pollUpdateMessage', 'keepInChatMessage', 'pinInChatMessage', 'senderKeyDistributionMessage',
  'messageContextInfo', 'albumMessage', 'placeholderMessage', 'secretEncryptedMessage', 'encEventResponseMessage', 'encCommentMessage', 'call', 'botInvokeMessage', 'messageHistoryBundle', 'messageHistoryNotice']);
const REVOKE = [0, 'REVOKE'], EDIT = [14, 'MESSAGE_EDIT']; // a message that waited in the queue carries the name and not the number
const num = (v) => Number(v || 0);
const phoneOfVcard = (v) => /waid=(\d+)/.exec(v || '')?.[1] || /TEL[^:]*:([+\d][\d\s-]+)/.exec(v || '')?.[1]?.trim() || '';

/**
 * The same message for another WhatsApp chat. Media goes on as it is, without passing through this computer;
 * a kind that cannot carry a caption gets a line before it. key.fromMe keeps the "forwarded" label away.
 */
export function carry(raw, c, head = '') {
  if (!c.media) return [{ text: [head, c.text].filter(Boolean).join('\n') }];
  const message = structuredClone(normalizeMessageContent(raw.message)), type = Object.keys(message).find((k) => message[k] != null && !SILENT.has(k)), forward = { forward: { key: { ...raw.key, fromMe: true }, message: { [type]: message[type] } } };
  if (type === 'imageMessage' || type === 'videoMessage') { message[type].caption = [head, c.text].filter(Boolean).join('\n'); return [forward]; }
  if (type === 'documentMessage') { delete message[type].caption; if (!head && c.text) return [forward, { text: c.text }]; }
  return head ? [{ text: [`${c.media.label} מאת ${head}`, c.text].filter(Boolean).join('\n') }, forward] : [forward];
}

/** Turns a raw WhatsApp message into { text, media, quote, edit, revoke, react, viewOnce, mentions }, or null when there is nothing to carry over. */
export function readContent(raw) {
  if (raw.key?.isViewOnce || /viewOnce/.test(Object.keys(raw.message || {}).join())) return { text: '👁 נשלחה מדיה לצפייה חד־פעמית. אפשר לפתוח אותה רק בטלפון.' };
  const c = normalizeMessageContent(raw.message);
  if (!c) return null;
  const p = c.protocolMessage;
  if (p) {
    if (REVOKE.includes(p.type ?? 0) && p.key?.id) return { revoke: p.key.id };
    if (EDIT.includes(p.type) && p.key?.id && p.editedMessage) { const n = readContent({ message: p.editedMessage }); return n?.text ? { edit: p.key.id, text: n.text, mentions: n.mentions } : null; }
    return null;
  }
  if (c.reactionMessage) return c.reactionMessage.text && c.reactionMessage.key?.id ? { react: c.reactionMessage.key.id, text: c.reactionMessage.text } : null; // an empty one takes a reaction back
  const type = Object.keys(c).find((k) => c[k] != null && !SILENT.has(k));
  if (!type) return null;
  const x = c[type], ctx = x?.contextInfo;
  const out = { text: '' };
  if (ctx?.mentionedJid?.length) out.mentions = [...ctx.mentionedJid];
  if (ctx?.stanzaId && ctx.quotedMessage) {
    const q = readContent({ message: ctx.quotedMessage });
    out.quote = { id: ctx.stanzaId, jid: ctx.participant || '', text: q?.text || q?.media?.label || '' };
  }
  const media = (kind, label, more = {}) => { out.media = { kind, label, mime: String(x.mimetype || '').split(';')[0].trim(), size: num(x.fileLength), ...more }; out.text = x.caption || ''; return out; };
  const lines = (...l) => { out.text = l.filter(Boolean).join('\n'); return out; };
  switch (type) {
    case 'conversation': out.text = x; return out;
    case 'extendedTextMessage': out.text = x.text || ''; return out.text ? out : null;
    case 'imageMessage': return x.viewOnce ? { text: '👁 נשלחה תמונה לצפייה חד־פעמית. אפשר לפתוח אותה רק בטלפון.' } : media('image', 'תמונה');
    case 'videoMessage': return x.viewOnce ? { text: '👁 נשלח סרטון לצפייה חד־פעמית. אפשר לפתוח אותו רק בטלפון.' } : media('video', x.gifPlayback ? 'GIF' : 'סרטון');
    case 'ptvMessage': return media('video', 'סרטון');
    case 'audioMessage': return media('audio', x.ptt ? 'הקלטה' : 'שמע', { ptt: !!x.ptt });
    case 'stickerMessage': return media('sticker', 'מדבקה', { animated: !!x.isAnimated, lottie: !!x.isLottie || /\bwas\b/.test(x.mimetype || '') });
    case 'lottieStickerMessage': out.text = '[מדבקה מונפשת]'; return out;
    case 'documentMessage': return media('document', 'קובץ', { name: x.fileName || x.title || '' });
    case 'locationMessage': case 'liveLocationMessage':
      return lines(`📍 ${type === 'liveLocationMessage' ? 'מיקום חי' : x.name || 'מיקום'}`, x.address, `https://maps.google.com/?q=${num(x.degreesLatitude)},${num(x.degreesLongitude)}`);
    case 'contactMessage': return lines(`👤 ${x.displayName || 'איש קשר'}`, phoneOfVcard(x.vcard));
    case 'contactsArrayMessage': return lines(...(x.contacts || []).map((k) => `👤 ${k.displayName || ''} ${phoneOfVcard(k.vcard)}`.trim()));
    case 'groupInviteMessage': return lines(`הזמנה לקבוצה: ${x.groupName || ''}`, x.caption);
    case 'eventMessage': return lines(`📅 ${x.name || 'אירוע'}`, x.description);
    case 'stickerPackMessage': return lines(`[חבילת מדבקות${x.name ? `: ${x.name}` : ''}]`);
  }
  if (/^pollCreationMessage/.test(type)) return lines(`📊 ${x.name || 'סקר'}`, ...(x.options || []).map((o) => `◻ ${o.optionName}`));
  let pick; try { pick = getInteractiveResponse(raw); } catch { /* not a button */ }
  const t = pick?.text || pick?.title || x?.text || x?.contentText || x?.body?.text || x?.hydratedTemplate?.hydratedContentText || x?.description;
  out.text = typeof t === 'string' && t ? t : '[הודעה מסוג שהגשר לא מכיר. אפשר לראות אותה בוואטסאפ]';
  return out;
}
