// Run with: node --test tests/*.test.js
// Blocking must stop by itself when WhatPulse is gone, also when the browser
// suspended the background script in the meantime.
const test = require('node:test');
const assert = require('node:assert');

let stored = {};
let sessionRules = [];
let alarm = null;
let onAlarm = null;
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
  alarms: {
    create: (name, { when }) => { alarm = { name, when }; },
    clear: () => { alarm = null; },
    onAlarm: { addListener: (listener) => { onAlarm = listener; } }
  },
  tabs: { query: async () => [], update: async () => {} }
};

const START = 1000000;
const working = (endsAt = null) => ({
  session: 's1', active: true, phase: 'work', ends_at: endsAt, strict: true,
  sites: { mode: 'block', blocked: [{ host: 'youtube.com', subdomains: true }], allowed: [] }
});

/** A background script that just started: storage and rules survive, memory does not. */
function startBackground() {
  delete require.cache[require.resolve('../focus/blocker.js')];
  return require('../focus/blocker.js');
}

/** Lets the storage and rule calls of a state change finish. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Blocks youtube.com at START, with the clock under the test's control. */
async function blocking(t, endsAt) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  stored = {};
  sessionRules = [];
  alarm = null;
  const focus = startBackground();
  await focus.setState(working(endsAt));
  assert.strictEqual(sessionRules.length, 1);
  return focus;
}

test('a lost connection stops blocking after the grace period', async (t) => {
  const focus = await blocking(t);
  focus.connectionLost();
  t.mock.timers.tick(focus.CONNECTION_GRACE_MS - 1);
  await settle();
  assert.strictEqual(sessionRules.length, 1);
  t.mock.timers.tick(1);
  await settle();
  assert.strictEqual(sessionRules.length, 0);
  assert.strictEqual(stored[focus.STATE_KEY].state, null);
});

test('failed reconnects do not extend the grace period', async (t) => {
  const focus = await blocking(t);
  focus.connectionLost();
  for (let i = 0; i < 12; i++) {
    t.mock.timers.tick(5000);
    focus.connectionLost();
  }
  await settle();
  assert.strictEqual(sessionRules.length, 0);
});

test('blocking never outlives the work phase without a connection', async (t) => {
  const focus = await blocking(t, START + 20000);
  focus.connectionLost();
  assert.strictEqual(alarm.when, START + 20000);
  t.mock.timers.tick(20000);
  await settle();
  assert.strictEqual(sessionRules.length, 0);
});

test('the alarm stops blocking after the script was suspended', async (t) => {
  const before = await blocking(t);
  before.connectionLost();
  await settle();
  assert.strictEqual(alarm.when, START + before.CONNECTION_GRACE_MS);

  // Suspended at 30 seconds (timers lost), woken by the alarm.
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: alarm.when });
  const name = alarm.name;
  const after = startBackground();
  const restored = after.restore();
  onAlarm({ name });
  await restored;
  await settle();
  assert.strictEqual(sessionRules.length, 0);
  assert.strictEqual(stored[after.STATE_KEY].state, null);
});

test('waking up early keeps the original deadline', async (t) => {
  const before = await blocking(t);
  before.connectionLost();
  await settle();

  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START + 40000 });
  const after = startBackground();
  await after.restore();
  after.connectionLost(); // The first reconnect fails.
  assert.strictEqual(sessionRules.length, 1);
  assert.strictEqual(alarm.when, START + after.CONNECTION_GRACE_MS);
  t.mock.timers.tick(20000);
  await settle();
  assert.strictEqual(sessionRules.length, 0);
});

test('a reconnect keeps blocking', async (t) => {
  const focus = await blocking(t);
  focus.connectionLost();
  t.mock.timers.tick(30000);
  await focus.setState(working());
  assert.strictEqual(alarm, null);
  assert.strictEqual(stored[focus.LOST_KEY], null);
  t.mock.timers.tick(10 * focus.CONNECTION_GRACE_MS);
  await settle();
  assert.strictEqual(sessionRules.length, 1);
});
