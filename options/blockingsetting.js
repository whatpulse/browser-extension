/**
 * Rules for the "Turn off website blocking" setting on the options page.
 * The keys are the ones focus/blocker.js uses.
 */
(function (root) {
  'use strict';

  const BLOCKING_OFF_KEY = 'focusBlockingOff';
  const STATE_KEY = 'focusState';

  /**
   * When the running strict session (or its break) lets go of the setting, in
   * ms, or null when nothing holds it. @p saved is the stored focus state.
   * Judged by its end time, so a state left behind by a WhatPulse that quit
   * never locks the setting for good.
   */
  function lockedUntil(saved, now) {
    const state = saved && saved.focusBlocking !== false ? saved.state : null;
    if (!state || state.strict !== true || typeof state.ends_at !== 'number') {
      return null;
    }
    const running = state.active === true || state.phase === 'break';
    return running && state.ends_at > now ? state.ends_at : null;
  }

  const api = { BLOCKING_OFF_KEY, STATE_KEY, lockedUntil };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.WhatPulseBlockingSetting = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
