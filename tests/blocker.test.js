// Run with: node --test tests/
// Checks the declarativeNetRequest rules built from a site policy against
// siterules.js: the browser must block exactly what decide() blocks.
const test = require('node:test');
const assert = require('node:assert');

global.chrome = { runtime: { getURL: (path) => 'chrome-extension://test/' + path } };
const { buildRules } = require('../focus/blocker.js');
const { decide } = require('../focus/siterules.js');

/** Emulates DNR matching for main_frame requests: highest priority wins, allow beats redirect on a tie. */
function dnrBlocks(rules, url) {
  const host = new URL(url).hostname;
  const matching = rules.filter((rule) => {
    const c = rule.condition;
    if (c.requestDomains && !c.requestDomains.some((d) => host === d || host.endsWith('.' + d))) {
      return false;
    }
    return !c.regexFilter || new RegExp(c.regexFilter).test(url);
  });
  if (matching.length === 0) {
    return false;
  }
  const top = Math.max(...matching.map((r) => r.priority));
  const winners = matching.filter((r) => r.priority === top);
  return !winners.some((r) => r.action.type === 'allow');
}

const policies = {
  block: {
    mode: 'block',
    blocked: [
      { host: 'youtube.com', subdomains: true },
      { host: 'amazon.com', subdomains: false },
      { host: 'shorts.example.org', subdomains: true }
    ],
    allowed: [
      { host: 'music.youtube.com', subdomains: true },
      { host: 'example.org', subdomains: true }
    ]
  },
  allowOnly: {
    mode: 'allowOnly',
    blocked: [{ host: 'gist.github.com', subdomains: true }],
    allowed: [{ host: 'github.com', subdomains: true }]
  }
};

const urls = [
  'https://youtube.com/', 'https://www.youtube.com/watch?v=1', 'https://m.youtube.com/',
  'https://music.youtube.com/playlist', 'https://notyoutube.com/', 'https://amazon.com/dp/1',
  'https://www.amazon.com/', 'https://aws.amazon.com/console', 'https://amazon.com:8443/x',
  'https://shorts.example.org/a', 'https://example.org/', 'https://github.com/',
  'https://docs.github.com/en', 'https://gist.github.com/x', 'https://news.ycombinator.com/',
  'http://localhost:3000/', 'http://192.168.1.1/', 'http://intranet/'
];

for (const [name, policy] of Object.entries(policies)) {
  const rules = buildRules(policy);
  for (const url of urls) {
    test(`${name}: ${url}`, () => {
      assert.strictEqual(dnrBlocks(rules, url), decide(policy, url).blocked);
    });
  }
}

test('rules redirect to the block page with the URL in the hash', () => {
  const rules = buildRules(policies.block);
  const redirect = rules.find((r) => r.action.type === 'redirect');
  assert.strictEqual(redirect.action.redirect.regexSubstitution,
    'chrome-extension://test/focus/blocked.html#\\0');
  assert.ok(rules.every((r) => r.condition.resourceTypes.join() === 'main_frame'));
  assert.ok(rules.every((r) => Number.isInteger(r.id) && r.id > 0 && r.priority >= 1));
});
