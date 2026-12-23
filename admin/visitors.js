(() => {
  'use strict';
  const PROPERTY = '571469556';
  const HOST = 'aljoudy2026.web.app';
  const ACTIVATION_DAY = '2026-12-23';
  const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
  const displayDay = new Intl.DateTimeFormat('ar-EG', { timeZone: 'UTC', dateStyle: 'medium' });
  const isoDay = () => { const p = Object.fromEntries(dayFmt.formatToParts(new Date()).map(x => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; };
  const CLIENT_ID = '597823606774-56go051dkhlfjp0vt89u8dgomsdrluhu.apps.googleusercontent.com';
  const SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
  const id = x => document.getElementById(x);
  const status = value => { id('status').textContent = value; };
  const ready = () => { id('refresh').disabled = false; };
  let client, token, expires = 0, busy = false;

  function stop(message) { status(message); busy = false; ready(); }
  async function run(accessToken) {
    document.dispatchEvent(new CustomEvent('aljoudy:visitor-report'));
    const periodEnd = isoDay();
    const from = new Date(`${periodEnd}T12:00:00Z`); from.setUTCDate(from.getUTCDate() - 29);
    const last30Start = from.toISOString().slice(0, 10);
    const periodStart = last30Start > ACTIVATION_DAY ? last30Start : ACTIVATION_DAY;
    const label = day => displayDay.format(new Date(`${day}T12:00:00Z`));
    const period = periodStart === periodEnd ? label(periodStart) : `${label(periodStart)} إلى ${label(periodEnd)}`;
    id('number').textContent = 'غير متاح';
    id('range').textContent = period;
    try {
      const response = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${PROPERTY}:runReport`, {
        method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dateRanges: [{ startDate: periodStart, endDate: periodEnd }],
          metrics: [{ name: 'totalUsers' }],
          dimensionFilter: { filter: { fieldName: 'hostName', stringFilter: { matchType: 'EXACT', value: HOST, caseSensitive: false } } },
          limit: 1
        })
      });
      if (response.status === 401) { token = undefined; expires = 0; return stop('انتهت صلاحية الإذن. اضغط عرض العدد للدخول مرة تانية.'); }
      if (response.status === 403) {
        const e = await response.json().catch(() => ({}));
        const reasons = (e.error?.details || []).map(d => d.reason);
        if (reasons.includes('SERVICE_DISABLED')) return stop('واجهة تقارير جوجل لسه مش مفعّلة للربط ده. مفيش رقم مؤكد دلوقتي.');
        if (reasons.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT')) return stop('الإذن الحالي مش شامل قراءة تقارير Google Analytics.');
        if (/does not have sufficient permissions for this property|permission to access this property/i.test(e.error?.message || '')) return stop('جوجل رفض قراءة الإحصائيات لهذا العقار. الحساب محتاج صلاحية على إحصائيات الجودي نفسها.');
        return stop('جوجل رفض طلب التقرير. لازم نراجع إعداد الربط والصلاحيات، ومفيش رقم مؤكد دلوقتي.');
      }
      if (response.status === 429) return stop('خدمة التقارير وصلت لحد الاستخدام مؤقتاً. حاول بعدين.');
      if (!response.ok) return stop('تعذر تحميل التقرير. مفيش رقم مؤكد دلوقتي.');
      const data = await response.json();
      if (data.metadata?.subjectToThresholding) return stop('جوجل أخفى جزءاً من التقرير بسبب حد الخصوصية. العدد مش متاح دلوقتي.');
      const raw = data.rows?.[0]?.metricValues?.[0]?.value;
      if (raw === undefined) return stop('مفيش زيارات مقاسة ظاهرة في الفترة دي. ده مش معناه إن الموقع مزاروش حد.');
      const count = Number(raw);
      if (!Number.isSafeInteger(count) || count < 0) return stop('التقرير ما رجّعش رقم صالح.');
      if (count === 0) return stop('مفيش زيارات مقاسة ظاهرة في الفترة دي. آخر رقم محفوظ ما اتغيّرش.');
      document.dispatchEvent(new CustomEvent('aljoudy:visitor-report', { detail: { visitorCount: count, periodStart, periodEnd } }));
      id('number').textContent = new Intl.NumberFormat('ar-EG').format(count);
      stop('تقدير للمتصفحات المختلفة التي وافقت على القياس.');
    } catch { stop('اتصال التقرير بجوجل ما اكتملش. مفيش رقم مؤكد دلوقتي.'); }
  }
  id('refresh').addEventListener('click', () => {
    if (!client || busy) return;
    document.dispatchEvent(new CustomEvent('aljoudy:visitor-report'));
    busy = true;
    id('refresh').disabled = true;
    status('جاري قراءة التقرير…');
    if (token && Date.now() < expires) void run(token);
    else client.requestAccessToken();
  });
  if (!CLIENT_ID.endsWith('.apps.googleusercontent.com')) return;
  const loader = document.createElement('script');
  loader.src = 'https://accounts.google.com/gsi/client';
  loader.async = true;
  loader.onload = () => {
    const oauth = window.google?.accounts?.oauth2;
    if (!oauth) { status('اتصال جوجل مش متاح دلوقتي.'); return; }
    client = oauth.initTokenClient({
      client_id: CLIENT_ID, scope: SCOPE, include_granted_scopes: false,
      callback: response => {
        if (response.error || !response.access_token || !oauth.hasGrantedAllScopes(response, SCOPE)) return stop('الإذن ما تمش. التقرير ما قرأش أي بيانات.');
        token = response.access_token;
        expires = Date.now() + Math.max(0, Number(response.expires_in) - 20) * 1000;
        void run(token);
      },
      error_callback: () => stop('نافذة جوجل ما كملتش. اضغط عرض العدد لو حابب تحاول تاني.')
    });
    ready();
  };
  loader.onerror = () => { status('اتصال جوجل مش متاح دلوقتي.'); };
  document.head.appendChild(loader);
})();

