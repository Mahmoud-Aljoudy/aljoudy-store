(() => {
  'use strict';
  const STORE = 'aljoudy2026.web.app';
  const ID = 'G-VVT9N8E9RD';
  const KEY = 'aljoudy_analytics_choice_v2';
  const RETIRED = 'aljoudy_analytics_choice_v1';
  const DISABLE = `ga-disable-${ID}`;
  const banner = document.getElementById('storeVisitorChoice');
  const prefs = document.getElementById('storeVisitorPrefs');
  if (!banner || !prefs || window.location.hostname !== STORE || window.location.protocol !== 'https:') return;
  if (new URLSearchParams(location.search).get('source') === 'twa' || document.referrer.startsWith('android-app://')) return;

  let choice, tag, configured = false;
  window[DISABLE] = true;
  try {
    choice = localStorage.getItem(KEY);
    if (!choice && localStorage.getItem(RETIRED) === 'yes') {
      for (const name of ['_ga', '_ga_' + ID.slice(2)]) document.cookie = `${name}=; Max-Age=0; Path=/; Secure; SameSite=Lax`;
    }
    localStorage.removeItem(RETIRED);
  } catch (_) {}
  const setChoice = value => {
    choice = value;
    try { localStorage.setItem(KEY, value); } catch (_) {}
  };
  const adsDenied = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };
  const locationValue = `https://${STORE}/`;
  function start() {
    if (choice !== 'yes') return;
    window[DISABLE] = false;
    if (configured) return;
    if (!tag) {
      window.dataLayer = window.dataLayer || [];
      if (!window.gtag) window.gtag = function () { window.dataLayer.push(arguments); };
      window.gtag('consent', 'default', { ...adsDenied, analytics_storage: 'denied' });
      const script = document.createElement('script');
      tag = script;
      script.async = true;
      script.referrerPolicy = 'no-referrer';
      script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ID)}`;
      script.addEventListener('load', () => {
        if (tag !== script || choice !== 'yes' || configured) return;
        configured = true;
        window.gtag('consent', 'update', { ...adsDenied, analytics_storage: 'granted' });
        window.gtag('js', new Date());
        window.gtag('config', ID, { send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false,
          cookie_domain: 'none', cookie_flags: 'SameSite=Lax;Secure', page_location: locationValue, page_referrer: locationValue, ignore_referrer: true, page_title: 'Aljoudy Store' });
        window.gtag('event', 'page_view', { send_to: ID, page_location: locationValue, page_referrer: locationValue, ignore_referrer: true, page_title: 'Aljoudy Store' });
      }, { once: true });
      script.addEventListener('error', () => {
        script.remove();
        if (tag === script) tag = undefined;
      }, { once: true });
      document.head.append(script);
    }
  }
  function stop() {
    window[DISABLE] = true;
    tag?.remove();
    tag = undefined;
    for (const name of ['_ga', '_ga_' + ID.slice(2)]) {
      document.cookie = `${name}=; Max-Age=0; Path=/; Secure; SameSite=Lax`;
    }
  }
  const current = banner.querySelector('[data-visitor-current]');
  const change = value => {
    setChoice(value);
    if (value === 'yes') {
      start();
    } else stop();
    banner.hidden = true;
    prefs.setAttribute('aria-expanded', 'false');
    prefs.focus({ preventScroll: true });
  };
  banner.querySelector('[data-visitor-yes]').addEventListener('click', () => change('yes'));
  banner.querySelector('[data-visitor-no]').addEventListener('click', () => change('no'));
  prefs.addEventListener('click', () => {
    current.textContent = choice === 'yes' ? 'اختيارك الحالي: مسموح' : 'اختيارك الحالي: غير مسموح';
    current.hidden = false;
    banner.hidden = false;
    prefs.setAttribute('aria-expanded', 'true');
    banner.scrollIntoView({ block: 'nearest' });
    banner.focus({ preventScroll: true });
  });
  window.addEventListener('storage', event => {
    if (event.key !== KEY && event.key !== null) return;
    if (event.newValue !== 'yes') {
      choice = 'no';
      stop();
    }
  });
  prefs.hidden = false;
  if (choice === 'yes') start();

})();
