import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, numberOf, addressOf } from '../src/meet/commands.js';
import { createGuard, privateAddress, hostOf } from '../src/meet/guard.js';
import { codeOf } from '../src/meet/index.js';

test('what people write or say becomes one browser action', () => {
  const is = (line, want, o) => assert.deepEqual(parse(line, o), want, line);
  is('פתח ynet.co.il', { do: 'open', url: 'https://ynet.co.il' });
  is('תפתח לי את האתר של וואלה', { do: 'open', url: 'https://www.walla.co.il' });
  is('תפתח לי בבקשה את האתר walla נקודה co נקודה il.', { do: 'open', url: 'https://walla.co.il' });
  is('כנס ליוטיוב', { do: 'open', url: 'https://www.youtube.com' });
  is('פתח את בנק הדוגמה', { do: 'search', q: 'בנק הדוגמה', first: true });
  is('חפש מזג אוויר בירושלים', { do: 'search', q: 'מזג אוויר בירושלים' });
  is('תחפש לי בגוגל מתכון לחלה', { do: 'search', q: 'מתכון לחלה', web: true }); is('חפש שירי שבת', { do: 'search', q: 'שירי שבת' }); is('תחפש לי כאן נעליים', { do: 'search', q: 'נעליים', here: true });
  is('חפש לי', { do: 'ask' }); is('תחפש', { do: 'ask' }); is('חפש בגוגל', { do: 'ask', web: true }); is('חפש לי חנן בן ארי', { do: 'search', q: 'חנן בן ארי' });
  is('תציג לי רשימה של אפשרויות', { do: 'help' }); is('רשימה', { do: 'help' }); is('אפשרויות', { do: 'help' });
  is('עכבר', { do: 'mouse', on: true }); is('הסתר את העכבר', { do: 'mouse', on: false }); is('ימינה', { do: 'move', to: 'right' }); is('זוז שמאלה קצת', { do: 'move', to: 'left', size: 'small' }); is('זוז למעלה', { do: 'move', to: 'up' }); is('עוד קצת', { do: 'again', size: 'small' }); is('לחץ כאן', { do: 'click', here: true });
  is('למעלה', { do: 'scroll', to: 'up' }); is('עוד', { do: 'again' });
  is('לחץ 7', { do: 'click', n: 7 }); is('תלחץ על מספר עשרים ושלוש', { do: 'click', n: 23 }); is('שבע', { do: 'click', n: 7 }); is('12.', { do: 'click', n: 12 });
  is('לחץ על כניסה', { do: 'click', text: 'כניסה' }); is('כנס לחדשות', { do: 'click', text: 'חדשות' });
  is('כתוב שלום עולם', { do: 'type', text: 'שלום עולם', enter: false }); is('תכתוב ירושלים ושלח', { do: 'type', text: 'ירושלים', enter: true }); is('הקלד דנה בשדה 3', { do: 'type', text: 'דנה', enter: false, n: 3 });
  is('למטה', { do: 'scroll', to: 'down' }); is('גלול למטה', { do: 'scroll', to: 'down' }); is('תעלה למעלה', { do: 'scroll', to: 'up' }); is('לראש הדף', { do: 'scroll', to: 'top' }); is('רד לסוף', { do: 'scroll', to: 'bottom' });
  is('חזור', { do: 'back' }); is('אחורה', { do: 'back' }); is('קדימה', { do: 'forward' }); is('רענן את הדף', { do: 'reload' }); is('דף הבית', { do: 'home' });
  is('הגדל', { do: 'zoom', by: 1 }); is('תקטין את הכתב', { do: 'zoom', by: -1 }); is('הסתר מספרים', { do: 'hints', on: false }); is('מספרים', { do: 'hints', on: true });
  is('הקרא לי את הדף', { do: 'read' }); is('שלח', { do: 'key', key: 'Enter' }); is('מחק', { do: 'clear' }); is('עזרה', { do: 'help' }); is('סגור את הדפדפן', { do: 'close' });
  is('ynet.co.il', { do: 'open', url: 'https://ynet.co.il' }); is('וואלה', { do: 'open', url: 'https://www.walla.co.il' });
  is('העבודה', { do: 'open', url: 'https://work.example' }, { sites: { 'העבודה': 'https://work.example' } }); is('פתח את העבודה', { do: 'open', url: 'https://work.example' }, { sites: { 'העבודה': 'https://work.example' } });
});
test('talk that is not a command is left alone', () => {
  for (const line of ['מה שלומך', 'רגע אני בודק משהו', 'אמא התקשרה', '']) assert.equal(parse(line, { loose: false }), null, line);
  assert.equal(parse('וואלה', { loose: false }), null); // a spoken word alone is not an order; "פתח וואלה" is
  assert.deepEqual(parse('פתח וואלה', { loose: false }), { do: 'open', url: 'https://www.walla.co.il' });
});
test('numbers, addresses and call links are read as people give them', () => {
  assert.equal(numberOf('אחת עשרה'), 11); assert.equal(numberOf('שלושים וחמש'), 35); assert.equal(numberOf('מאה ושתיים'), 102); assert.equal(numberOf('שלום'), null); assert.equal(numberOf('45'), 45);
  assert.equal(addressOf('example.org/a?b=1'), 'https://example.org/a?b=1'); assert.equal(addressOf('http://example.org'), 'http://example.org'); assert.equal(addressOf('שלום לכם'), ''); assert.equal(addressOf('javascript:alert(1)'), '');
  assert.equal(codeOf('https://meet.google.com/abc-defg-hij?authuser=0'), 'abc-defg-hij'); assert.equal(codeOf('abc-defg-hij'), 'abc-defg-hij'); assert.equal(codeOf('https://example.org/x'), '');
});
test('the browser cannot be sent into the owner\'s own network', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.20', '172.20.1.1', '169.254.169.254', '100.100.1.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) assert.equal(privateAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '142.250.1.1', '172.32.0.1', '2a00:1450::1']) assert.equal(privateAddress(ip), false, ip);
  const names = { 'good.example': '93.184.216.34', 'inside.example': '10.0.0.5', 'both.example': '93.184.216.34,192.168.1.1', 'www.good.example': '93.184.216.34', 'sub.good.example': '93.184.216.34' };
  let allow = []; const g = createGuard({ allow: () => allow, resolve: async (h) => (names[h] || '').split(',').filter(Boolean).map((address) => ({ address })) });
  assert.equal(await g.check('https://good.example/x', true), '');
  for (const u of ['http://127.0.0.1:4720/', 'https://10.1.2.3:4720/', 'http://localhost/', 'http://router/', 'http://nas.local/', 'https://inside.example/', 'https://both.example/', 'http://[::1]/', 'file:///etc/passwd', 'chrome://settings', 'ftp://good.example/']) assert.notEqual(await g.check(u, true), '', u);
  allow = ['good.example']; assert.equal(await g.check('https://www.good.example/', true), ''); assert.equal(await g.check('https://sub.good.example/', true), '');
  names['other.example'] = '93.184.216.35'; assert.match(await g.check('https://other.example/', true), /מותרים/); assert.equal(await g.check('https://other.example/pic.png', false), ''); // a picture on an allowed page may come from elsewhere
  assert.equal(hostOf('https://www.Example.org/path'), 'example.org'); assert.equal(hostOf('not a site'), '');
});
