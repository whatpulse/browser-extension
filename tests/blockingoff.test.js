// Run with: node --test tests/
// "Turn off website blocking" on the options page.
const test = require('node:test');
const assert = require('node:assert');

const stored = {};
let sessionRules = [];
global.chrome = {
  runtime: { getURL: (path) => 'chrome-extension://test/' + path },
  storage: {
    local: {
      get: async (keys) => Object.fromEntries(
        keys.filter((key) => key in stored).map((key) => [key, stored[key]])),
      set: async (values) => { Object.assign(stored, values); }
    }
  },
  declarativeNetRequest: {
    getSessionRules: async () => sessionRules,
    updateSessionRules: async ({ addRules }) => { sessionRules = addRules; }
  },
  tabs: { query: async () => [], update: async () => {} }
};
const Focus = require('../focus/blocker.js');
const { lockedUntil, BLOCKING_OFF_KEY, STATE_KEY } = require('../options/blockingsetting.js');

const working = {
  session: 's1', active: true, phase: 'work', ends_at: null, strict: false,
  sites: { mode: 'block', blocked: [{ host: 'youtube.com', subdomains: true }], allowed: [] }
};

test('both files use the same storage keys', () => {
  assert.strictEqual(BLOCKING_OFF_KEY, Focus.BLOCKING_OFF_KEY);
  assert.strictEqual(STATE_KEY, Focus.STATE_KEY);
});

test('turning blocking off opens everything at once', async () => {
  await Focus.setState(working);
  assert.strictEqual(sessionRules.length, 1);
  assert.strictEqual(Focus.status().active, true);

  await Focus.setBlockingOff(true);
  assert.strictEqual(sessionRules.length, 0);
  assert.strictEqual(Focus.status().active, false);
  assert.strictEqual(stored[STATE_KEY].blockingOff, true);

  // A state that was still on its way blocks nothing.
  await Focus.setState(working);
  assert.strictEqual(sessionRules.length, 0);
});

test('turning blocking on again blocks with the next state', async () => {
  await Focus.setBlockingOff(false);
  await Focus.setState(working);
  assert.strictEqual(sessionRules.length, 1);
  assert.strictEqual(stored[STATE_KEY].blockingOff, false);
});

test('a running strict session holds the setting', () => {
  const now = 1000000;
  const strict = { ...working, strict: true, ends_at: now + 5000 };
  const locked = (state, extra) => lockedUntil({ state, focusBlocking: true, ...extra }, now);
  assert.strictEqual(locked(strict), now + 5000);
  assert.strictEqual(locked({ ...strict, active: false, phase: 'break' }), now + 5000);

  assert.strictEqual(lockedUntil(undefined, now), null);
  assert.strictEqual(locked(null), null);
  assert.strictEqual(locked({ ...strict, strict: false }), null);
  // Nothing to block, or over while WhatPulse was gone.
  assert.strictEqual(locked({ ...strict, active: false }), null);
  assert.strictEqual(locked({ ...strict, ends_at: now - 1 }), null);
  assert.strictEqual(locked(strict, { focusBlocking: false }), null);
});
