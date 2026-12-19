/**
 * The page a blocked website is replaced with during a WhatPulse focus
 * session: the twin of the app's "app is paused" popup.
 *
 * The original URL is in the location hash (put there by the blocking rule)
 * and never leaves the browser; the page shows it, since the address bar
 * shows the extension page. The page reads the session from chrome.storage
 * (written by focus/blocker.js). Once the site is allowed it goes back to it
 * right away. When the work phase ends it goes back by itself too, except to
 * video sites (focus/returnpolicy.js), which would start playing: those
 * wait for "Continue to <site>".
 */
(function () {
  'use strict';

  if (typeof globalThis.chrome === 'undefined' && typeof globalThis.browser !== 'undefined') {
    globalThis.chrome = globalThis.browser;
  }

  const Rules = globalThis.WhatPulseSiteRules;
  const ReturnPolicy = globalThis.WhatPulseReturnPolicy;
  const STATE_KEY = 'focusState';
  const ERROR_KEY = 'focusError';
  const RETURN_DELAY_MS = 900;

  const originalUrl = location.hash.length > 1 ? location.hash.slice(1) : '';
  const host = Rules.normalizeHost(originalUrl);

  const el = {
    title: document.getElementById('title'),
    message: document.getElementById('message'),
    address: document.getElementById('address'),
    timeLeft: document.getElementById('timeLeft'),
    error: document.getElementById('error'),
    allowSession: document.getElementById('allowSession'),
    allowPreset: document.getElementById('allowPreset'),
    continueButton: document.getElementById('continueButton'),
    closeTab: document.getElementById('closeTab')
  };

  let state = null;
  let blockingOff = false; // Turned off on the options page
  let reported = false;
  let leaving = false;
  let allowRequestedAt = 0;
  let focusedOnce = false;

  function readState(saved) {
    state = saved && saved.focusBlocking !== false ? saved.state : null;
    blockingOff = !!(saved && saved.blockingOff === true);
  }

  function canReturn() {
    return /^https?:\/\//i.test(originalUrl);
  }

  function verdict() {
    if (!state || state.active !== true || !state.sites || !host) {
      return { blocked: false, rule: null };
    }
    return Rules.decide(state.sites, originalUrl);
  }

  function formatTime(ms) {
    return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function formatLeft(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return hours > 0
      ? `${hours}:${pad(minutes)}:${pad(seconds)} left`
      : `${minutes}:${pad(seconds)} left`;
  }

  /** The address without the scheme, for showing ("youtube.com/watch?v=1"). */
  function displayAddress(url) {
    return url.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
  }

  function goToSite() {
    if (canReturn()) {
      location.replace(originalUrl);
    }
  }

  /**
   * The site is open again. After "Allow" (@p allowed) go straight back;
   * after the session, go back by itself unless the site would start
   * playing a video, which waits for a click.
   */
  function leave(allowed) {
    if (leaving) {
      return;
    }
    leaving = true;
    el.timeLeft.textContent = '';
    el.allowSession.hidden = true;
    el.allowPreset.hidden = true;
    el.error.hidden = true;

    const onBreak = !allowed && state && state.phase === 'break';
    const over = blockingOff ? 'Website blocking is off'
      : onBreak ? 'Break time' : 'Focus session over';
    const automatic = allowed || ReturnPolicy.returnsAutomatically(originalUrl);
    if (automatic || !canReturn()) {
      el.title.textContent = allowed ? 'Website allowed' : over;
      el.message.textContent = canReturn() ? `Taking you back to ${host}.` : '';
      if (canReturn()) {
        setTimeout(goToSite, RETURN_DELAY_MS);
      }
      return;
    }

    document.title = `Continue to ${host}`;
    el.title.textContent = over;
    el.message.textContent =
      `${host} is open again. Video sites wait for you, so nothing starts playing by itself.`;
    el.continueButton.textContent = `Continue to ${host}`;
    el.continueButton.hidden = false;
    el.continueButton.focus();
  }

  function render() {
    const current = verdict();
    if (!current.blocked) {
      // Allowed now, or the work phase or session is over.
      leave(!!(state && state.active === true));
      return;
    }

    const ruleHost = current.rule ? current.rule.host : host;
    const endsAt = typeof state.ends_at === 'number' ? state.ends_at : null;
    const strict = state.strict === true;

    document.title = `${host} is paused`;
    el.title.textContent = 'Focus session';
    if (strict && endsAt) {
      el.message.textContent =
        `This is a strict session. ${host} is available again at ${formatTime(endsAt)}.`;
    } else if (endsAt) {
      el.message.textContent = `${host} is paused until ${formatTime(endsAt)}.`;
    } else {
      el.message.textContent = `${host} is paused during your focus session.`;
    }
    el.timeLeft.textContent = endsAt ? formatLeft(endsAt - Date.now()) : '';

    el.allowSession.hidden = strict;
    el.allowSession.textContent = `Allow ${ruleHost} for this session`;
    const presetName = typeof state.preset_name === 'string' ? state.preset_name : '';
    el.allowPreset.hidden = strict || state.can_allow_in_preset !== true || !presetName;
    el.allowPreset.textContent = `Allow in ${presetName}`;
    el.allowPreset.setAttribute('aria-label', `Allow ${ruleHost} in ${presetName}`);

    if (!focusedOnce) {
      focusedOnce = true;
      (el.allowSession.hidden ? el.closeTab : el.allowSession).focus();
    }
    if (!reported) {
      reported = true;
      chrome.runtime.sendMessage({ type: 'focusBlocked', url: originalUrl }, () => {
        void chrome.runtime.lastError; // The background may be restarting.
      });
    }
  }

  function showError(text) {
    el.error.textContent = text;
    el.error.hidden = !text;
    el.allowSession.disabled = false;
    el.allowPreset.disabled = false;
  }

  function allow(scope) {
    showError('');
    el.allowSession.disabled = true;
    el.allowPreset.disabled = true;
    allowRequestedAt = Date.now();
    chrome.runtime.sendMessage({ type: 'focusAllowSite', url: originalUrl, scope }, (response) => {
      if (chrome.runtime.lastError || !response || !response.ok) {
        showError('WhatPulse is not running, so this website cannot be allowed right now.');
      }
      // On success the new rules arrive through storage and render() leaves.
    });
  }

  /**
   * Closes this tab. The last tab of a window gets a new tab page first, so
   * the window stays open. ("Go back" used to be here, but the page before
   * this one is usually the blocked site itself, which is blocked again.)
   */
  function closeTab() {
    chrome.tabs.getCurrent((tab) => {
      if (!tab || tab.id === undefined) {
        return;
      }
      chrome.tabs.query({ windowId: tab.windowId }, (tabs) => {
        if (!tabs || tabs.length <= 1) {
          chrome.tabs.create({ windowId: tab.windowId });
        }
        chrome.tabs.remove(tab.id);
      });
    });
  }

  function errorText(code) {
    if (code === 'FocusStrictSession') {
      return 'This is a strict session, so websites cannot be allowed until it ends.';
    }
    if (code === 'FocusNoSession') {
      return 'That focus session is over.';
    }
    return 'WhatPulse could not allow this website.';
  }

  el.allowSession.addEventListener('click', () => allow('session'));
  el.allowPreset.addEventListener('click', () => allow('preset'));
  el.closeTab.addEventListener('click', closeTab);
  el.continueButton.addEventListener('click', goToSite);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') {
      return;
    }
    if (changes[STATE_KEY]) {
      const saved = changes[STATE_KEY].newValue;
      readState(saved);
      render();
    }
    if (changes[ERROR_KEY] && allowRequestedAt) {
      const error = changes[ERROR_KEY].newValue;
      if (error && error.at >= allowRequestedAt) {
        showError(errorText(error.code));
      }
    }
  });

  setInterval(() => {
    if (!leaving && state && typeof state.ends_at === 'number') {
      el.timeLeft.textContent = formatLeft(state.ends_at - Date.now());
    }
  }, 1000);

  if (canReturn()) {
    el.address.textContent = displayAddress(originalUrl);
    el.address.title = originalUrl;
  }

  if (!host) {
    // Opened by hand, or a URL the rules never block.
    el.message.textContent = 'This page is shown when a focus session blocks a website.';
    el.allowSession.hidden = true;
    el.allowPreset.hidden = true;
    return;
  }

  chrome.storage.local.get([STATE_KEY], (stored) => {
    const saved = stored && stored[STATE_KEY];
    readState(saved);
    render();
  });
})();
