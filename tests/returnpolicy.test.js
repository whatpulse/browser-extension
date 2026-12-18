// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const { returnsAutomatically } = require('../focus/returnpolicy.js');

const waits = [
  'https://www.youtube.com/watch?v=abc', 'https://m.youtube.com/', 'https://music.youtube.com/',
  'https://youtu.be/abc', 'https://www.twitch.tv/somestreamer', 'https://www.netflix.com/browse',
  'https://www.tiktok.com/@someone', 'https://vimeo.com/123'
];
const returns = [
  'https://www.reddit.com/r/all', 'https://news.ycombinator.com/', 'https://x.com/home',
  'https://www.instagram.com/', 'https://notyoutube.com/', 'https://www.amazon.com/dp/1'
];

for (const url of waits) {
  test(`waits for a click: ${url}`, () => assert.strictEqual(returnsAutomatically(url), false));
}
for (const url of returns) {
  test(`returns by itself: ${url}`, () => assert.strictEqual(returnsAutomatically(url), true));
}
test('an address that is not a website never returns by itself', () => {
  assert.strictEqual(returnsAutomatically('chrome://settings'), false);
});
