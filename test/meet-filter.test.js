import test from 'node:test';
import assert from 'node:assert/strict';
import { wordHit, askedIn, safeUrl, safeHeaders, parseList, listed, createProfileGuard, ADULT_WORDS } from '../src/meet/filter.js';

test('blocked words are found as whole words, in Hebrew and in English, and not inside other words', () => {
  assert.ok(wordHit('free PORN videos', ADULT_WORDS)); assert.ok(wordHit('סרטי פורנו', ADULT_WORDS)); assert.ok(wordHit('חפש לי בפורנו', ADULT_WORDS), 'with a letter in front');
  assert.ok(wordHit('נערות   ליווי בתל אביב', ADULT_WORDS), 'a phrase');
  assert.equal(wordHit('Essex county sextant', ADULT_WORDS), ''); assert.equal(wordHit('מזג אוויר בירושלים', ADULT_WORDS), ''); assert.equal(wordHit('', ADULT_WORDS), '');
  assert.ok(wordHit('משחקי קזינו', ['קזינו'])); assert.equal(wordHit('משחקי קזינו', []), '');
});

test('what was asked of a search site is read from its address, and its own safe switch is turned on', () => {
  assert.equal(askedIn('https://duckduckgo.com/?q=%D7%A4%D7%95%D7%A8%D7%A0%D7%95'), 'פורנו'); assert.equal(askedIn('https://www.youtube.com/results?search_query=two+words'), 'two words'); assert.equal(askedIn('https://example.org/page'), '');
  assert.equal(safeUrl('https://duckduckgo.com/?q=cats'), 'https://duckduckgo.com/?q=cats&kp=1'); assert.equal(safeUrl('https://duckduckgo.com/?q=cats&kp=1'), '', 'already on');
  assert.equal(safeUrl('https://www.google.com/search?q=cats&safe=off'), 'https://www.google.com/search?q=cats&safe=active'); assert.equal(safeUrl('https://www.bing.com/search?q=cats'), 'https://www.bing.com/search?q=cats&adlt=strict');
  assert.equal(safeUrl('https://example.org/?q=cats'), ''); assert.deepEqual(safeHeaders('https://www.youtube.com/watch?v=x'), { 'YouTube-Restrict': 'Strict' }); assert.equal(safeHeaders('https://example.org/'), null);
});

test('a block list is read from a plain list, a hosts file and an ad-blocker list', () => {
  assert.deepEqual(parseList('# a comment\nBad.example\n0.0.0.0 worse.example other.example\n127.0.0.1 localhost\n||ads.example^\n||track.example^$third-party\n! note\nhttps://www.site.example/path\nnot a site\n\n1.2.3.4\nbad.example'),
    ['bad.example', 'worse.example', 'other.example', 'ads.example', 'track.example', 'site.example', 'not']
      .filter((h) => h !== 'not'));
  assert.ok(listed('www.a.bad.example', new Set(['bad.example']))); assert.equal(listed('notbad.example', new Set(['bad.example'])), false);
});

test("a person's profile decides what their browser may open and search", async () => {
  let profile = { adult: true, only: [], lists: [7], words: ['קזינו'] }, down = false;
  const base = { check: async (url) => (url.includes('inner') ? 'כתובת פנימית חסומה' : ''), route: async (host) => `ip-of-${host}` };
  const family = { blocked: async (h) => { if (down) throw new Error('no answer'); return h.endsWith('adult.example'); } };
  const g = createProfileGuard({ base, profile: () => profile, inLists: (h, ids) => ids.includes(7) && h.endsWith('listed.example'), family });
  assert.equal(await g.check('https://news.example/', true), ''); assert.equal(await g.check('https://inner.example/', true), 'כתובת פנימית חסומה', 'the general guard still comes first');
  assert.match(await g.check('https://www.adult.example/', true), /סינון התוכן/); assert.match(await g.check('https://cdn.adult.example/pic.jpg', false), /סינון התוכן/, 'also what a page loads from there');
  assert.equal(await g.check('https://x.listed.example/', true), 'האתר הזה חסום');
  assert.equal(await g.check('https://duckduckgo.com/?q=porn+pics', true), 'החיפוש הזה חסום'); assert.equal(await g.check('https://shop.example/find?q=קזינו', true), 'החיפוש הזה חסום'); assert.equal(await g.check('https://duckduckgo.com/?q=weather', true), '');
  assert.equal(g.word('סרטי פורנו'), 'החיפוש הזה חסום'); assert.equal(g.word('קזינו'), 'החיפוש הזה חסום'); assert.equal(g.word('מתכון לעוגה'), '');
  assert.deepEqual(g.safe('https://duckduckgo.com/?q=cats'), { url: 'https://duckduckgo.com/?q=cats&kp=1', headers: null });
  await assert.rejects(g.route('www.adult.example', 443), /סינון התוכן/); await assert.rejects(g.route('x.listed.example', 443), /חסום/); assert.equal(await g.route('news.example', 443), 'ip-of-news.example');
  down = true; assert.match(await g.check('https://other.example/', true), /לא זמין/, 'when the filter gives no answer nothing is let through'); await assert.rejects(g.route('other.example', 443)); down = false;
  // a profile with only certain sites
  profile = { adult: false, only: ['kosher.example'], lists: [], words: [] };
  assert.equal(await g.check('https://www.kosher.example/a', true), ''); assert.match(await g.check('https://news.example/', true), /לא ברשימת האתרים המותרים/); assert.equal(await g.check('https://cdn.example/x.js', false), '', 'what an allowed page loads is not held to the list');
  assert.equal(await g.check('https://www.adult.example/', false), '', 'the adult filter is off in this profile'); assert.equal(g.word('porn'), ''); assert.equal(g.safe('https://duckduckgo.com/?q=cats'), null);
});
