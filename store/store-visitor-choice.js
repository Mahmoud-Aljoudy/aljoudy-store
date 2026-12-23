(() => {
  window['ga-disable-G-VVT9N8E9RD'] = true;
  try {
    const optedIn = localStorage.getItem('aljoudy_analytics_choice_v1') === 'yes';
    localStorage.removeItem('aljoudy_analytics_choice_v1');
    if (optedIn) document.cookie = '_ga=; Max-Age=0; Path=/; Secure; SameSite=Lax';
  } catch (_) {}
  document.cookie = '_ga_VVT9N8E9RD=; Max-Age=0; Path=/; Secure; SameSite=Lax';
})();
