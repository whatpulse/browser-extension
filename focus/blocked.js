/**
 * The page a blocked website is replaced with during a WhatPulse focus
 * session: the twin of the app's "app is paused" popup.
 *
 * The original URL is in the location hash (put there by the blocking rule)
 * and never leaves the browser. The page reads the session from
 * chrome.storage (written by focus/blocker.js) and goes back to the original
 * URL by itself once the site is allowed or the work phase ends.
 */
(function () {
  'use strict';

  if (typeof globalThis.chrome === 'undefined' && typeof globalThis.browser !== 'undefined') {
    globalThis.chrome = globalThis.browser;
  }

  const Rules = globalThis.WhatPulseSiteRules;
  const STATE_KEY = 'focusState';
  const ERROR_KEY = 'focusError';
  const RETURN_DELAY_MS = 900;

  const originalUrl = location.hash.length > 1 ? location.hash.slice(1) : '';
  const host = Rules.normalizeHost(originalUrl);

  const el = {
    title: document.getElementById('title'),
    message: document.getElementById('message'),
    timeLeft: document.getElementById('timeLeft'),
    error: document.getElementById('error'),
    allowSession: document.getElementById('allowSession'),
    allowPreset: document.getElementById('allowPreset'),
    goBack: document.getElementById('goBack')
  };

  let state = null;
  let reported = false;
  let leaving = false;
  let allowRequestedAt = 0;
  let focusedOnce = false;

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

  function leave(message) {
    if (leaving) {
      return;
    }
    leaving = true;
    el.title.textContent = message;
    el.message.textContent = canReturn() ? `Taking you back to ${host}.` : '';
    el.timeLeft.textContent = '';
    el.allowSession.hidden = true;
    el.allowPreset.hidden = true;
    if (canReturn()) {
      setTimeout(() => location.replace(originalUrl), RETURN_DELAY_MS);
    }
  }

  function render() {
    const current = verdict();
    if (!current.blocked) {
      // Allowed now, or the work phase or session is over.
      const stillWorking = state && state.active === true;
      leave(stillWorking ? 'Website allowed' : 'Focus session over');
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
      (el.allowSession.hidden ? el.goBack : el.allowSession).focus();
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

  function goBack() {
    if (history.length > 1) {
      history.back();
      return;
    }
    chrome.tabs.getCurrent((tab) => {
      if (tab && tab.id !== undefined) {
        chrome.tabs.remove(tab.id);
      }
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
  el.goBack.addEventListener('click', goBack);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      goBack();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') {
      return;
    }
    if (changes[STATE_KEY]) {
      const saved = changes[STATE_KEY].newValue;
      state = saved && saved.focusBlocking !== false ? saved.state : null;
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

  if (!host) {
    // Opened by hand, or a URL the rules never block.
    el.message.textContent = 'This page is shown when a focus session blocks a website.';
    el.allowSession.hidden = true;
    el.allowPreset.hidden = true;
    return;
  }

  chrome.storage.local.get([STATE_KEY], (stored) => {
    const saved = stored && stored[STATE_KEY];
    state = saved && saved.focusBlocking !== false ? saved.state : null;
    render();
  });
})();
