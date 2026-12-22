/**
 * Hostname normalization and the block/allow decision for focus session
 * site lists. The WhatPulse app implements the same rules in C++
 * (focus/FocusSiteRules.cpp); both are tested against
 * tests/site-match-vectors.json, so keep them in step.
 *
 * Works as a classic script (sets globalThis.WhatPulseSiteRules) and as a
 * CommonJS module for the tests.
 */
(function (root) {
  'use strict';

  /**
   * The hostname a rule or a visited page is matched by: lowercase,
   * punycode, no trailing dot, one leading "www." removed. Empty when there
   * is no host a person would block (no dot, an IP address, localhost, a
   * non-web scheme).
   */
  function normalizeHost(input) {
    let text = String(input == null ? '' : input).trim();
    if (!text) {
      return '';
    }
    if (!text.includes('://')) {
      text = 'http://' + text;
    }
    let url;
    try {
      url = new URL(text);
    } catch (e) {
      return '';
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return '';
    }
    let host = url.hostname.toLowerCase();
    while (host.endsWith('.')) {
      host = host.slice(0, -1);
    }
    if (host.startsWith('www.')) {
      host = host.slice(4);
    }
    if (!host || !host.includes('.') || host.startsWith('.') || host.includes('..')) {
      return '';
    }
    if (host.includes(':') || host.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      return '';
    }
    if (host === 'localhost' || host.endsWith('.localhost')) {
      return '';
    }
    return host;
  }

  /** Whether rule {host, subdomains} covers a normalized host. */
  function matches(rule, host) {
    if (!rule || !rule.host || !host) {
      return false;
    }
    if (host === rule.host) {
      return true;
    }
    return rule.subdomains !== false && host.endsWith('.' + rule.host);
  }

  function specificity(rule) {
    return rule.host.length * 2 + (rule.subdomains !== false ? 0 : 1);
  }

  function bestMatch(rules, host) {
    let best = null;
    for (const rule of rules || []) {
      if (matches(rule, host) && (best === null || specificity(rule) > specificity(best))) {
        best = rule;
      }
    }
    return best;
  }

  /**
   * Whether policy {mode, blocked, allowed} blocks host. Returns
   * {blocked, rule}; rule is the deciding rule or null. The more specific
   * rule wins, allowed wins a tie, and with no match "block" mode allows and
   * "allowOnly" blocks. A host that does not normalize is never blocked.
   */
  function decide(policy, host) {
    const normalized = normalizeHost(host);
    if (!normalized || !policy) {
      return { blocked: false, rule: null };
    }
    const blocked = bestMatch(policy.blocked, normalized);
    const allowed = bestMatch(policy.allowed, normalized);
    if (blocked && (!allowed || specificity(blocked) > specificity(allowed))) {
      return { blocked: true, rule: blocked };
    }
    if (allowed) {
      return { blocked: false, rule: allowed };
    }
    return { blocked: policy.mode === 'allowOnly', rule: null };
  }

  const api = { normalizeHost, matches, decide };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.WhatPulseSiteRules = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
