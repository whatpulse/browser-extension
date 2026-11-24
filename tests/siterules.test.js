// Run with: node --test tests/
// The vectors are copied from the WhatPulse client
// (tests/focus/data/site-match-vectors.json); copy them again when they change.
const test = require('node:test');
const assert = require('node:assert');
const vectors = require('./site-match-vectors.json');
const { normalizeHost, decide } = require('../focus/siterules.js');

for (const v of vectors.normalize) {
  test(`normalize ${JSON.stringify(v.input)}`, () => {
    assert.strictEqual(normalizeHost(v.input), v.expected);
  });
}

for (const v of vectors.decide) {
  test(`decide: ${v.name}`, () => {
    const verdict = decide(v.policy, v.host);
    assert.strictEqual(verdict.blocked, v.blocked);
    assert.strictEqual(verdict.rule ? verdict.rule.host : null, v.rule);
  });
}
