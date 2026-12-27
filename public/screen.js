import RFB from './viewer/core/rfb.js';

const $ = (s) => document.querySelector(s), note = $('#note'), done = $('#done');
let finished = false;
const rfb = new RFB($('#view'), `${location.origin.replace(/^http/, 'ws')}/screen`);
rfb.scaleViewport = true;
rfb.addEventListener('connect', () => rfb.focus());
rfb.addEventListener('disconnect', () => { done.hidden = true; $('#view').hidden = true; note.textContent = finished ? 'תודה. הגשר בודק את החיבור. אפשר לסגור את הלשונית ולחזור למסך הגשר.' : 'החלון נסגר. חוזרים למסך הגשר ורואים שם אם גוגל מחובר.'; });
done.addEventListener('click', async () => {
  finished = done.disabled = true;
  const r = await fetch('/api/google/signin-done', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
  if (!r?.ok) { finished = done.disabled = false; note.textContent = 'זה לא הצליח. צריך לרענן את מסך הגשר ולנסות שוב.'; }
});
