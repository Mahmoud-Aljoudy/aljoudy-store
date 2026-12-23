const OWNER = 'f3RqQlf3Z3UlqgX5nVrLg7kkQkh2';
const VIEWERS = new Set([OWNER, 'zNgMlzw8eMUypIPah0Q9Di735Bk2', 'RNE3JAXJvrRHeI0yxIsv9OQMHnV2']);
const $ = id => document.getElementById(id);
const fmt = new Intl.NumberFormat('ar-EG');
const calendar = new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium', timeZone: 'UTC' });
const refreshClock = new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo' });
const showDay = iso => calendar.format(new Date(`${iso}T12:00:00Z`));
const emailProject = { apiKey: 'AIzaSyBnfPhU_gtKRHN-aVnvDuA-LwQh6z-LEJ4', authDomain: 'aljoudy-58c8d.firebaseapp.com', projectId: 'aljoudy-58c8d', storageBucket: 'aljoudy-58c8d.firebasestorage.app', messagingSenderId: '335572718895', appId: '1:335572718895:web:7c4a5c297c1aa5ec4cfdda' };
const version = '11.0.1';
const cdns = [kind => `https://www.gstatic.com/firebasejs/${version}/firebase-${kind}.js`, kind => `https://cdn.jsdelivr.net/npm/firebase@${version}/${kind === 'firestore-lite' ? 'firestore/lite' : kind}/+esm`];
let pending, caller, stats, readerLoaded = false, sharedLoadedFor, writing = false;
function forgetPending() { pending = undefined; $('saveSharedVisitors').disabled = true; }
function renderSnapshot(data) {
  const date = data?.refreshedAt?.toDate?.();
  if (!data || !Number.isSafeInteger(data.visitorCount) || data.visitorCount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(data.periodStart) || !/^\d{4}-\d{2}-\d{2}$/.test(data.periodEnd) || !date || !Number.isFinite(+date) || !Number.isFinite(+new Date(`${data.periodStart}T12:00:00Z`)) || !Number.isFinite(+new Date(`${data.periodEnd}T12:00:00Z`))) {
    $('sharedVisitorsStatus').textContent = 'لسه مفيش عدد زيارات مقاس ومحفوظ.'; return;
  }
  $('sharedVisitorsCount').textContent = fmt.format(data.visitorCount);
  const span = data.periodStart === data.periodEnd ? showDay(data.periodStart) : `${showDay(data.periodStart)} إلى ${showDay(data.periodEnd)}`;
  $('sharedVisitorsPeriod').textContent = `فترة القياس: ${span} (بتوقيت مصر)`;
  $('sharedVisitorsStatus').textContent = `آخر حفظ ناجح: ${refreshClock.format(date)} (بتوقيت مصر)`;
}
async function init() {
  let modules;
  for (const url of cdns) {
    try {
      modules = await Promise.race([Promise.all(['app','auth','firestore-lite'].map(kind => import(url(kind)))), new Promise((_, reject) => setTimeout(() => reject(new Error('loader timeout')), 6500))]);
      break;
    } catch (_) {}
  }
  if (!modules) throw new Error('Sign-in client unavailable');
  const [App, Auth, FS] = modules;
  const app = App.initializeApp(emailProject), auth = Auth.getAuth(app), db = FS.getFirestore(app);
  const report = FS.doc(db, 'visitor_reports', 'latest');
  stats = FS;
  async function showTab() {
    const uid = caller, allowed = VIEWERS.has(uid), opens = location.hash === '#opens';
    $('visitorTabs').hidden = !allowed;
    $('pageOpens').hidden = !allowed || !opens;
    $('sharedVisitors').hidden = !allowed || opens;
    $('ownerVisitors').hidden = uid !== OWNER || opens;
    for (const [id, selected] of [['peopleTab', !opens], ['opensTab', opens]]) {
      if (selected) $(id).setAttribute('aria-current', 'page'); else $(id).removeAttribute('aria-current');
    }
    if (opens || !allowed) return;
    if (uid === OWNER && !readerLoaded) {
      const reader = document.createElement('script'); reader.src = '/visitors.js?v=snapshot1'; document.head.append(reader); readerLoaded = true;
    }
    if (sharedLoadedFor === uid) return;
    sharedLoadedFor = uid;
    $('sharedVisitorsCount').textContent = 'غير متاح'; $('sharedVisitorsPeriod').textContent = '';
    $('sharedVisitorsStatus').textContent = 'جاري قراءة آخر رقم محفوظ…';
    try {
      const snap = await FS.getDoc(report);
      if (caller === uid) renderSnapshot(snap.exists() ? snap.data() : null);
    } catch (e) {
      if (caller === uid) $('sharedVisitorsStatus').textContent = e?.code === 'resource-exhausted' ? 'خدمة القراءة وصلت للحد المؤقت. جرّب لاحقًا.' : 'تعذّر قراءة آخر رقم محفوظ.';
    }
  }
  window.addEventListener('hashchange', showTab);
  Auth.onAuthStateChanged(auth, async user => {
    const uid = user?.uid || '';
    if (caller !== uid) forgetPending();
    caller = uid;
    const allowed = VIEWERS.has(uid);
    $('visitorAccess').hidden = allowed;
    $('visitorAccess').textContent = 'افتح لوحة الإدارة وسجّل دخولك بحساب أدمن مصرح له بالعدّاد.';
    if (!allowed) sharedLoadedFor = undefined;
    await showTab();
  });
  document.addEventListener('aljoudy:visitor-report', ({detail}) => {
    forgetPending();
    if (caller !== OWNER || !Number.isSafeInteger(detail?.visitorCount) || detail.visitorCount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(detail?.periodStart) || !/^\d{4}-\d{2}-\d{2}$/.test(detail?.periodEnd) || detail.periodStart > detail.periodEnd) return;
    pending = { visitorCount: detail.visitorCount, periodStart: detail.periodStart, periodEnd: detail.periodEnd, cameAt: Date.now() };
    $('saveSharedVisitors').disabled = writing;
  });
  $('saveSharedVisitors').addEventListener('click', async () => {
    if (caller !== OWNER || auth.currentUser?.uid !== OWNER || !pending || writing || Date.now() - pending.cameAt > 300000) { forgetPending(); return; }
    const { cameAt, ...value } = pending;
    writing = true; forgetPending();
    $('saveSharedVisitorsStatus').textContent = 'جاري حفظ الرقم…';
    try {
      await stats.setDoc(report, { ...value, refreshedAt: stats.serverTimestamp() });
      $('saveSharedVisitorsStatus').textContent = 'اتحفظ الرقم. هيظهر للأدمن عند فتح التقرير.';
      $('sharedVisitorsCount').textContent = fmt.format(value.visitorCount);
      $('sharedVisitorsPeriod').textContent = `فترة القياس: ${showDay(value.periodStart)}${value.periodStart === value.periodEnd ? '' : ' إلى ' + showDay(value.periodEnd)} (بتوقيت مصر)`;
      $('sharedVisitorsStatus').textContent = 'اتحفظ دلوقتي. افتح التقرير من جديد عشان تشوف وقت الحفظ من الخادم.';
      try { const confirmed = await FS.getDoc(report); if (caller === OWNER && confirmed.exists()) renderSnapshot(confirmed.data()); } catch (_) {}
    } catch (e) {
      $('saveSharedVisitorsStatus').textContent = 'الرقم ما اتحفظش. آخر رقم محفوظ ما اتغيّرش.';
    } finally { writing = false; $('saveSharedVisitors').disabled = !pending || caller !== OWNER; }
  });
}
init().catch(() => { $('visitorAccess').textContent = 'تعذّر فتح التقرير من لوحة الإدارة دلوقتي.'; });
