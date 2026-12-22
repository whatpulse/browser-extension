/**
 * Website blocking for WhatPulse focus sessions.
 *
 * The WhatPulse app sends `focus_state` (the session's site rules, see the
 * client's docs/features/focus-sessions-plan.md section 9.4). While a work
 * phase is active, top-level navigations to blocked sites go to
 * focus/blocked.html, with the original URL in the page's hash. The URL never
 * leaves the browser; only the blocked hostname is reported to WhatPulse.
 *
 * Blocking uses declarativeNetRequest session rules. Where those cannot
 * redirect with the original URL (older Safari), a navigation listener sends
 * the tab to the block page instead.
 *
 * Loaded as a classic script before background.js (importScripts in the
 * Chrome service worker, the manifest's script list elsewhere). Needs
 * focus/siterules.js.
 */
(function (root) {
  'use strict';

  const Rules = root.WhatPulseSiteRules;
  const BLOCK_PAGE = 'focus/blocked.html';
  const STATE_KEY = 'focusState';
  const ERROR_KEY = 'focusError';
  // "Turn off website blocking" on the options page: true when it is off.
  const BLOCKING_OFF_KEY = 'focusBlockingOff';
  const REPORT_INTERVAL_MS = 10000;
  // Rules never outlive the WhatPulse connection by more than this.
  const CONNECTION_GRACE_MS = 60000;
  // When the connection dropped, in ms. Stored, because the browser suspends
  // the background script (Chrome after about 30 seconds), which loses timers
  // while the blocking rules stay active.
  const LOST_KEY = 'focusConnectionLostAt';
  const LOST_ALARM = 'focusConnectionLost';
  const ALLOW_PRIORITY_OFFSET = 1; // allow beats block at the same specificity
  const LOCAL_ALLOW_PRIORITY = 100000;

  let send = () => false;
  let state = null;          // Last focus_state payload from WhatPulse
  let focusBlocking = true;  // features.focus_blocking (true for older apps)
  let blockingOff = false;   // The user turned blocking off in this browser
  let fallbackMode = false;  // Navigation listener instead of DNR redirects
  let lostAt = null;         // When the connection dropped, null while connected
  let lostTimer = null;
  const lastReport = new Map(); // host -> ms

  function blockPageUrl() {
    return chrome.runtime.getURL(BLOCK_PAGE);
  }

  function isBlockPage(url) {
    return typeof url === 'string' && url.startsWith(blockPageUrl());
  }

  /** Whether the current state blocks anything at all. */
  function isActive() {
    return !!(state && state.active === true && focusBlocking && !blockingOff);
  }

  /** {blocked, rule} for a URL under the current state. */
  function verdictFor(url) {
    if (!isActive() || !state.sites) {
      return { blocked: false, rule: null };
    }
    return Rules.decide(state.sites, url);
  }

  // ---- declarativeNetRequest rules ---------------------------------------

  function escapeRegex(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function specificity(rule) {
    return rule.host.length * 2 + (rule.subdomains !== false ? 0 : 1);
  }

  function conditionFor(rule) {
    const condition = { resourceTypes: ['main_frame'] };
    if (rule.subdomains !== false) {
      // requestDomains covers the host and every subdomain (www. included).
      condition.requestDomains = [rule.host];
      condition.regexFilter = '^https?://.+$';
    } else {
      condition.regexFilter =
        '^https?://(?:www\\.)?' + escapeRegex(rule.host) + '(?::[0-9]+)?(?:[/?#].*)?$';
    }
    return condition;
  }

  function redirectAction() {
    // \0 is the whole URL, so the block page knows where the user was going.
    return { type: 'redirect', redirect: { regexSubstitution: blockPageUrl() + '#\\0' } };
  }

  /** The DNR rules for a site policy (exported for the tests). */
  function buildRules(sites) {
    const rules = [];
    let id = 1;
    for (const rule of sites.blocked || []) {
      rules.push({ id: id++, priority: 10 + specificity(rule) * 2,
        action: redirectAction(), condition: conditionFor(rule) });
    }
    for (const rule of sites.allowed || []) {
      rules.push({ id: id++, priority: 10 + specificity(rule) * 2 + ALLOW_PRIORITY_OFFSET,
        action: { type: 'allow' }, condition: conditionFor(rule) });
    }
    if (sites.mode === 'allowOnly') {
      rules.push({ id: id++, priority: 1, action: redirectAction(),
        condition: { resourceTypes: ['main_frame'], regexFilter: '^https?://.+$' } });
      // Hosts the rules never block (siterules.js normalizeHost).
      rules.push({ id: id++, priority: LOCAL_ALLOW_PRIORITY, action: { type: 'allow' },
        condition: { resourceTypes: ['main_frame'],
          regexFilter: '^https?://(?:localhost|[^/]*\\.localhost|\\[|[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+|[^./:]+(?::|/|$))' } });
    }
    return rules;
  }

  async function replaceSessionRules(rules) {
    const dnr = chrome.declarativeNetRequest;
    if (!dnr || !dnr.updateSessionRules || !dnr.getSessionRules) {
      return false;
    }
    try {
      const existing = await dnr.getSessionRules();
      await dnr.updateSessionRules({
        removeRuleIds: existing.map((rule) => rule.id),
        addRules: rules
      });
      return true;
    } catch (e) {
      console.log('[WhatPulse] Blocking rules not accepted:', e && e.message);
      return false;
    }
  }

  async function applyRules() {
    const rules = isActive() ? buildRules(state.sites || {}) : [];
    const applied = await replaceSessionRules(rules);
    // No DNR, or no redirect with the original URL: block on navigation.
    fallbackMode = !applied && rules.length > 0;
    if (!applied && rules.length > 0) {
      await replaceSessionRules([]);
    }
  }

  // ---- Tabs ----------------------------------------------------------------

  function sendTabToBlockPage(tabId, url) {
    try {
      const pending = chrome.tabs.update(tabId, { url: blockPageUrl() + '#' + url });
      if (pending && typeof pending.catch === 'function') {
        pending.catch(() => {});
      }
    } catch (e) {
      // The tab closed in the meantime.
    }
  }

  /** Tabs already open on a blocked site go to the block page. */
  async function sweepOpenTabs() {
    if (!isActive()) {
      return;
    }
    try {
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        if (tab.url && /^https?:/.test(tab.url) && verdictFor(tab.url).blocked) {
          sendTabToBlockPage(tab.id, tab.url);
        }
      }
    } catch (e) {
      console.log('[WhatPulse] Could not check open tabs:', e && e.message);
    }
  }

  function onBeforeNavigate(details) {
    if (expireIfDue()) {
      return;
    }
    if (!fallbackMode || details.frameId !== 0 || isBlockPage(details.url)) {
      return;
    }
    if (/^https?:/.test(details.url) && verdictFor(details.url).blocked) {
      sendTabToBlockPage(details.tabId, details.url);
    }
  }

  const hasChrome = typeof chrome !== 'undefined';
  if (hasChrome && chrome.webNavigation && chrome.webNavigation.onBeforeNavigate) {
    chrome.webNavigation.onBeforeNavigate.addListener(onBeforeNavigate);
  } else if (hasChrome && chrome.tabs && chrome.tabs.onUpdated) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (changeInfo.url) {
        onBeforeNavigate({ tabId, frameId: 0, url: changeInfo.url });
      }
    });
  }

  // ---- State ---------------------------------------------------------------

  async function setState(next) {
    const wasActive = isActive();
    const previousSession = state && state.session;
    state = next && typeof next === 'object' ? next : null;
    lostAt = null;
    clearExpiry();
    if (state && state.session !== previousSession) {
      lastReport.clear();
    }
    await chrome.storage.local.set({
      [STATE_KEY]: { state, focusBlocking, blockingOff, receivedAt: Date.now() },
      [LOST_KEY]: null
    });
    await applyRules();
    if (isActive() && (!wasActive || state.session !== previousSession)) {
      sweepOpenTabs();
    }
  }

  function setFocusBlocking(enabled) {
    const changed = focusBlocking !== enabled;
    focusBlocking = enabled;
    if (changed) {
      setState(state);
    }
  }

  /**
   * The user turned blocking off or on in this browser. Off opens everything
   * at once and forgets the session: WhatPulse sends it again when blocking is
   * back on (background.js says hello again with or without `focusBlocking`).
   */
  async function setBlockingOff(off) {
    if (blockingOff === off) {
      return;
    }
    blockingOff = off;
    await setState(off ? null : state);
  }

  /**
   * When blocking stops without a connection: after the grace period, or when
   * the work phase ends if that is sooner.
   */
  function expiresAt() {
    const graceEnd = lostAt + CONNECTION_GRACE_MS;
    return typeof state.ends_at === 'number' ? Math.min(graceEnd, state.ends_at) : graceEnd;
  }

  /** Stops blocking when it is due. Returns whether it did. */
  function expireIfDue() {
    if (lostAt === null || !isActive() || Date.now() < expiresAt()) {
      return false;
    }
    console.log('[WhatPulse] No WhatPulse connection, focus blocking stopped');
    setState(null);
    return true;
  }

  function clearExpiry() {
    if (lostTimer) {
      clearTimeout(lostTimer);
      lostTimer = null;
    }
    if (chrome.alarms) {
      chrome.alarms.clear(LOST_ALARM);
    }
  }

  /** The timer is on time; the alarm also wakes a suspended background script. */
  function scheduleExpiry() {
    clearExpiry();
    const when = expiresAt();
    lostTimer = setTimeout(expireIfDue, Math.max(0, when - Date.now()));
    if (chrome.alarms) {
      chrome.alarms.create(LOST_ALARM, { when });
    }
  }

  if (hasChrome && chrome.alarms) {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === LOST_ALARM) {
        expireIfDue();
      }
    });
  }

  /**
   * The WhatPulse connection dropped: keep blocking for a short while. Failed
   * attempts to reconnect call this again and do not extend it.
   */
  function connectionLost() {
    if (lostAt !== null || !isActive()) {
      return;
    }
    lostAt = Date.now();
    chrome.storage.local.set({ [LOST_KEY]: lostAt });
    scheduleExpiry();
  }

  /** Called with the app's error replies (a refused "Allow"). */
  function onServerError(code) {
    if (code && String(code).startsWith('Focus')) {
      chrome.storage.local.set({ [ERROR_KEY]: { code, at: Date.now() } });
    }
  }

  // ---- Block page messages -------------------------------------------------

  function hostOf(url) {
    return Rules.normalizeHost(url);
  }

  function reportBlocked(url, incognito) {
    if (!state || !state.session) {
      return;
    }
    const host = incognito ? '' : hostOf(url);
    const now = Date.now();
    if (now - (lastReport.get(host) || 0) < REPORT_INTERVAL_MS) {
      return;
    }
    lastReport.set(host, now);
    const message = { type: 'focus_blocked', session: state.session, private: !!incognito };
    if (host) {
      message.host = host;
    }
    send(message);
  }

  function allowSite(url, scope) {
    const verdict = verdictFor(url);
    if (!verdict.blocked || !state) {
      return { ok: true };
    }
    // Allow the rule that blocked the page (youtube.com for m.youtube.com);
    // in allow-only mode no rule matched, so allow the host itself.
    const site = verdict.rule
      ? { host: verdict.rule.host, subdomains: verdict.rule.subdomains !== false }
      : { host: hostOf(url), subdomains: false };
    const sent = send({ type: 'focus_allow_site', session: state.session, site,
      scope: scope === 'preset' ? 'preset' : 'session' });
    return sent ? { ok: true } : { ok: false, error: 'not_connected' };
  }

  /** runtime.onMessage handler; returns true when it answered. */
  function handleRuntimeMessage(message, sender, sendResponse) {
    if (!message || typeof message.type !== 'string') {
      return false;
    }
    switch (message.type) {
      case 'focusBlocked':
        reportBlocked(message.url, !!(sender && sender.tab && sender.tab.incognito));
        sendResponse({ ok: true });
        return true;
      case 'focusAllowSite':
        sendResponse(allowSite(message.url, message.scope));
        return true;
      default:
        return false;
    }
  }

  // ---- Startup ---------------------------------------------------------------

  /** Picks up the last state (the service worker restarted mid-session). */
  async function restore() {
    try {
      const stored = await chrome.storage.local.get([STATE_KEY, BLOCKING_OFF_KEY, LOST_KEY]);
      blockingOff = stored[BLOCKING_OFF_KEY] === true;
      const saved = stored[STATE_KEY];
      if (!blockingOff && saved && saved.state && saved.state.active) {
        state = saved.state;
        focusBlocking = saved.focusBlocking !== false;
        // Until WhatPulse confirms it, the old state only gets the grace
        // period, counted from when the connection dropped.
        if (typeof stored[LOST_KEY] === 'number') {
          lostAt = stored[LOST_KEY];
        } else {
          connectionLost();
        }
        if (expireIfDue()) {
          return;
        }
        if (lostAt !== null) {
          scheduleExpiry();
        }
        await applyRules();
      } else {
        await replaceSessionRules([]);
      }
    } catch (e) {
      console.log('[WhatPulse] Could not restore focus state:', e && e.message);
    }
  }

  function init(options) {
    send = options.send;
    restore();
  }

  function status() {
    return {
      active: isActive(),
      endsAt: state && state.ends_at ? state.ends_at : null,
      blockedCount: state && state.sites && state.sites.blocked ? state.sites.blocked.length : 0
    };
  }

  const api = { init, restore, setState, setFocusBlocking, setBlockingOff, connectionLost, onServerError,
    handleRuntimeMessage, status, buildRules, BLOCK_PAGE, STATE_KEY, ERROR_KEY,
    BLOCKING_OFF_KEY, LOST_KEY, CONNECTION_GRACE_MS };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.WhatPulseFocus = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
