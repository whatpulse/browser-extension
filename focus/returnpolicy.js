/**
 * Which blocked sites the block page returns to by itself when a focus
 * session ends.
 *
 * Video and streaming sites start playing with sound as soon as they load,
 * so returning to them unasked would start a video the moment the session
 * ends. For those the block page waits for "Continue to <site>" instead.
 * Sites that only autoplay muted (Instagram, X) return as usual.
 *
 * Matching follows siterules.js: a listed host covers its subdomains, so
 * youtube.com also covers m.youtube.com and music.youtube.com.
 *
 * Works as a classic script (sets globalThis.WhatPulseReturnPolicy) and as a
 * CommonJS module for the tests. Needs focus/siterules.js.
 */
(function (root) {
  'use strict';

  const WAIT_FOR_CLICK_HOSTS = [
    'youtube.com',
    'youtu.be',
    'twitch.tv',
    'kick.com',
    'netflix.com',
    'primevideo.com',
    'disneyplus.com',
    'max.com',
    'hulu.com',
    'vimeo.com',
    'dailymotion.com',
    'tiktok.com'
  ];

  function rules() {
    return root.WhatPulseSiteRules ||
      (typeof require === 'function' ? require('./siterules.js') : null);
  }

  /** Whether the block page may go back to @p url by itself after a session. */
  function returnsAutomatically(url) {
    const siteRules = rules();
    const host = siteRules.normalizeHost(url);
    if (!host) {
      return false;
    }
    return !WAIT_FOR_CLICK_HOSTS.some((listed) =>
      siteRules.matches({ host: listed, subdomains: true }, host));
  }

  const api = { returnsAutomatically, WAIT_FOR_CLICK_HOSTS };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.WhatPulseReturnPolicy = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
