'use strict';
/* ============ helpers ============ */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dg = (s) => String(s || '').replace(/[^0-9]/g, '');
const initial = (n) => (String(n || '').trim()[0] || '؟');

const S = { user: null, people: [], view: 'list', q: '', stats: { people: 0, photos: 0 }, current: null, admin: [] };

function toast(msg, bad) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.className = ''; }, 2600);
}


function askConfirm(message, okLabel) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'overlay';
    ov.innerHTML = '<div class="sheet"><div class="sheetmsg">' + esc(message) + '</div>' +
      '<div class="row" style="gap:8px"><button class="btn grow" data-cf="no">إلغاء</button>' +
      '<button class="btn primary grow" data-cf="yes">' + esc(okLabel || 'تأكيد') + '</button></div></div>';
    document.body.appendChild(ov);
    const done = (v) => { ov.remove(); resolve(v); };
    ov.querySelector('[data-cf=yes]').onclick = () => done(true);
    ov.querySelector('[data-cf=no]').onclick = () => done(false);
    ov.onclick = (e) => { if (e.target === ov) done(false); };
  });
}

async function api(path, opts) {
  const o = Object.assign({ headers: {} }, opts || {});
  if (o.body && typeof o.body !== 'string') {
    o.headers['Content-Type'] = 'application/json';
    o.body = JSON.stringify(o.body);
  }
  const r = await fetch(path, o);
  let data = null;
  const ct = r.headers.get('content-type') || '';
  if (ct.includes('application/json')) data = await r.json().catch(() => null);
  if (!r.ok) {
    const err = new Error((data && data.error) || ('http_' + r.status));
    err.status = r.status;
    err.data = data;
    throw err;
  }
  return data;
}

function screen(id) {
  ['boot', 'auth', 'pending', 'main', 'detail', 'editor'].forEach((k) => {
    const el = document.getElementById(k);
    if (el) el.classList.toggle('hide', k !== id);
  });
  window.scrollTo(0, 0);
}

/* ============ auth ============ */
function authMsg(text, kind) {
  $('#auth-msg').innerHTML = text ? '<div class="msg ' + (kind || 'err') + '">' + esc(text) + '</div>' : '';
}

function switchTab(tab) {
  $('#tab-login').classList.toggle('on', tab === 'login');
  $('#tab-signup').classList.toggle('on', tab === 'signup');
  $('#form-login').classList.toggle('hide', tab !== 'login');
  $('#form-signup').classList.toggle('hide', tab !== 'signup');
  authMsg('');
}

function bindAuth() {
  $('#tab-login').onclick = () => switchTab('login');
  $('#tab-signup').onclick = () => switchTab('signup');

  $('#form-login').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    authMsg('');
    try {
      const d = await api('/api/login', { method: 'POST', body: { email: f.email.value.trim(), password: f.password.value } });
      S.user = d.user;
      await enterApp();
    } catch (err) {
      const map = { bad_login: 'الإيميل أو الباسورد غلط', banned: 'الحساب محظور. كلم المالك.', auth: 'سجل دخول تاني' };
      authMsg(map[err.message] || 'حصلت مشكلة، جرب تاني');
    }
  };

  $('#form-signup').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    authMsg('');
    if (f.password.value !== f.password2.value) return authMsg('الباسورد مش متطابق');
    try {
      const d = await api('/api/signup', { method: 'POST', body: { email: f.email.value.trim(), password: f.password.value } });
      S.user = d.user;
      await enterApp();
    } catch (err) {
      const map = {
        email_taken: 'الإيميل ده متسجل قبل كده',
        weak_password: 'الباسورد لازم ٦ حروف على الأقل',
        bad_email: 'اكتب إيميل صحيح',
      };
      authMsg(map[err.message] || 'حصلت مشكلة، جرب تاني');
    }
  };

  $('#pending-refresh').onclick = async () => {
    try {
      const d = await api('/api/me');
      S.user = d.user;
      await enterApp();
    } catch (e) { toast('لسه مش متأكد، جرب تاني', true); }
  };
  $('#pending-logout').onclick = logout;
}

async function logout() {
  try { await api('/api/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
  S.user = null; S.people = [];
  screen('auth');
  switchTab('login');
}

function pendingScreen(status) {
  screen('pending');
  const map = {
    pending: 'المالك لسه ما وافقش على حسابك. أول ما يوافق، اضغط "تحقق تاني" وهتلاقي كل حاجة جاهزة.',
    rejected: 'المالك رفض الحساب ده.',
    banned: 'الحساب ده محظور.',
  };
  $('#pending-text').textContent = map[status] || map.pending;
}

async function refreshData() {
  try {
    await loadPeople();
    const st = await api('/api/stats');
    if (st) S.stats = st;
  } catch (e) { /* keep whatever we have */ }
}

async function enterApp() {
  if (!S.user) { screen('auth'); return; }
  if (S.user.status !== 'approved') { pendingScreen(S.user.status); return; }
  screen('main');
  await refreshData();
  go('list');
}

/* ============ navigation ============ */
function go(view) {
  S.view = view;
  $$('.bottomnav button').forEach((b) => b.classList.toggle('on', b.dataset.nav === view));
  $('#fab').classList.toggle('hide', view === 'account' || view === 'admin');
  $('#searchwrap').classList.toggle('hide', !(view === 'list' || view === 'fav' || view === 'bd'));
  const titles = { list: ['دفتر <span>الناس</span>', ''], fav: ['المفضلة', ''], bd: ['أعياد الميلاد', ''], account: ['حسابي', ''], admin: ['لوحة المالك', ''] };
  const t = titles[view] || titles.list;
  $('#bar-title').innerHTML = t[0];
  render();
}

function render() {
  if (S.view === 'account') return renderAccount();
  if (S.view === 'admin') return renderAdmin();
  if (S.view === 'bd') return renderBirthdays();
  return renderList();
}

/* ============ list ============ */
async function loadPeople() {
  const d = await api('/api/people' + (S.q ? '?q=' + encodeURIComponent(S.q) : ''));
  S.people = d.people;
  return d;
}

function avatarHtml(p, cls) {
  const k = cls || '';
  if (p.avatarId) return '<div class="avatar ' + k + '"><img src="/api/photos/' + p.avatarId + '" alt=""></div>';
  return '<div class="avatar ' + k + '">' + esc(initial(p.name)) + '</div>';
}

function personLine(p) {
  const bits = [];
  if (p.phones && p.phones.length) bits.push(p.phones[0].number);
  if (p.tags && p.tags.length) bits.push(p.tags.slice(0, 2).join(' · '));
  return bits.join(' · ') || 'بدون أرقام';
}

function renderList() {
  const wrap = $('#view');
  const favOnly = S.view === 'fav';
  let list = S.people;
  if (favOnly) list = list.filter((p) => p.favorite);
  $('#bar-sub').textContent = S.q
    ? 'نتيجة البحث: ' + list.length
    : (favOnly ? list.length + ' في المفضلة' : S.stats.people + ' شخص في الدفتر · ' + S.stats.photos + ' صورة');

  if (!list.length) {
    wrap.innerHTML = '<div class="empty"><div class="big">' + (S.q ? '🔍' : favOnly ? '⭐' : '📇') + '</div>' +
      (S.q ? 'مفيش حد بالاسم ده' : favOnly ? 'مفيش حد في المفضلة لسه' : 'الدفتر فاضي. اضغط ＋ وزود أول شخص') + '</div>';
    return;
  }

  wrap.innerHTML = '<div class="list">' + list.map((p) =>
    '<div class="item" data-open="' + p.id + '">' +
      avatarHtml(p) +
      '<div class="grow">' +
        '<div class="row"><div class="t1 ell grow">' + esc(p.name) + '</div>' +
        (p.favorite ? '<span class="star">★</span>' : '') +
        (p.photoCount > 1 ? '<span class="chip">' + p.photoCount + ' صور</span>' : '') + '</div>' +
        '<div class="t2 ell">' + esc(personLine(p)) + '</div>' +
      '</div>' +
      '<span class="muted">›</span>' +
    '</div>').join('') + '</div>';

  $$('[data-open]', wrap).forEach((el) => { el.onclick = () => openPerson(el.dataset.open); });
}

function bindSearch() {
  const inp = $('#search');
  let t = null;
  inp.oninput = () => {
    S.q = inp.value.trim();
    $('#search-clear').classList.toggle('hide', !S.q);
    clearTimeout(t);
    t = setTimeout(async () => { await loadPeople(); render(); }, 220);
  };
  $('#search-clear').onclick = async () => {
    inp.value = ''; S.q = '';
    $('#search-clear').classList.add('hide');
    await loadPeople(); render();
  };
}

/* ============ image compression ============ */
function compressImage(file, maxSide) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const lim = maxSide || 1100;
      let w = img.width, h = img.height;
      const scale = Math.min(1, lim / Math.max(w, h));
      w = Math.round(w * scale); h = Math.round(h * scale);
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      resolve(c.toDataURL('image/jpeg', 0.72));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad_image')); };
    img.src = url;
  });
}

/* ============ boot ============ */
async function boot() {
  bindAuth();
  bindSearch();
  $$('.bottomnav button').forEach((b) => { b.onclick = () => go(b.dataset.nav); });
  $('#bar-account').onclick = () => go('account');
  $('#fab').onclick = () => openEditor(null);
  try {
    const d = await api('/api/me');
    S.user = d.user;
    await enterApp();
  } catch (e) {
    screen('auth');
  }
}

boot();
'use strict';
/* ============ person detail ============ */
async function openPerson(id) {
  try {
    const d = await api('/api/people/' + id);
    S.current = d.person;
    renderDetail();
    screen('detail');
  } catch (e) {
    toast('مش لاقي الشخص ده', true);
  }
}

function renderDetail() {
  const p = S.current;
  if (!p) return;
  const el = $('#detail');
  const photos = p.photos || [];
  const avatarId = photos[0];
  const head = avatarId
    ? '<div class="avatar lg"><img src="/api/photos/' + avatarId + '" alt=""></div>'
    : '<div class="avatar lg">' + esc(initial(p.name)) + '</div>';

  const phoneKv = (p.phones || []).map((ph) =>
    '<div class="kv"><div class="k">' + esc(ph.label || 'رقم') + '</div><div class="v row" dir="ltr" style="justify-content:flex-start">' +
      '<a href="tel:' + esc(dg(ph.number)) + '" class="grow">' + esc(ph.number) + '</a>' +
      '<a class="btn sm" href="https://wa.me/' + esc(dg(ph.number)) + '" target="_blank" rel="noopener">واتساب</a>' +
    '</div></div>').join('');

  const emailKv = (p.emails || []).map((e) =>
    '<div class="kv"><div class="k">' + esc(e.label || 'إيميل') + '</div><div class="v" dir="ltr">' + esc(e.value) + '</div></div>').join('');

  const extraKv = (p.extras || []).map((x) =>
    '<div class="kv"><div class="k">' + esc(x.label || '—') + '</div><div class="v">' + esc(x.value) + '</div></div>').join('');

  const bd = p.birthday ? '<div class="kv"><div class="k">عيد الميلاد</div><div class="v">' + esc(p.birthday) + '</div></div>' : '';
  const addr = p.address ? '<div class="kv"><div class="k">العنوان</div><div class="v">' + esc(p.address) + '</div></div>' : '';
  const notes = p.notes ? '<div class="card"><div class="small muted" style="margin-bottom:6px">ملاحظات</div><div style="white-space:pre-wrap">' + esc(p.notes) + '</div></div>' : '';

  el.innerHTML =
    '<div class="detailhead">' +
      '<button class="backbtn" id="d-back">‹ رجوع</button>' +
      '<div class="row" style="margin-top:12px;gap:14px">' + head +
        '<div class="grow"><div class="dname">' + esc(p.name) + '</div>' +
        '<div class="small muted">' + (p.photoCount ? p.photoCount + ' صورة' : 'بدون صور') + '</div>' +
        (p.tags && p.tags.length ? '<div class="tagrow" style="margin-top:8px">' + p.tags.map((t) => '<span class="chip red">' + esc(t) + '</span>').join('') + '</div>' : '') +
        '</div></div>' +
    '</div>' +
    '<div class="actions">' +
      '<button class="btn primary" id="d-edit">✏️ تعديل</button>' +
      '<button class="btn" id="d-fav">' + (p.favorite ? '★ شيل من المفضلة' : '☆ ضيف للمفضلة') + '</button>' +
      '<button class="btn" id="d-photo">📷 زود صور</button>' +
      '<button class="btn danger" id="d-del">🗑 حذف</button>' +
    '</div>' +
    (photos.length ? '<div class="gallery">' + photos.map((pid) =>
      '<div class="ph"><img src="/api/photos/' + pid + '" alt=""><button class="del" data-delphoto="' + pid + '">✕</button></div>').join('') + '</div>' : '') +
    '<div class="pad">' +
      '<div class="card">' + (phoneKv || '<div class="kv"><div class="k">أرقام</div><div class="v muted">مفيش</div></div>') + emailKv + bd + addr + extraKv + '</div>' +
      notes +
      '<div class="small muted" style="text-align:center;padding:10px">آخر تحديث: ' + esc(String(p.updatedAt || '').slice(0, 10)) + '</div>' +
    '</div>';

  $('#d-back').onclick = () => { screen('main'); go(S.view); };
  $('#d-edit').onclick = () => openEditor(p);
  $('#d-del').onclick = async () => {
    if (!(await askConfirm('متأكد إنك عايز تحذف "' + p.name + '" وكل صوره؟', 'حذف'))) return;
    try {
      await api('/api/people/' + p.id, { method: 'DELETE' });
      await loadPeople();
      const st = await api('/api/stats').catch(() => null); if (st) S.stats = st;
      toast('اتحذف');
      screen('main'); go('list');
    } catch (e) { toast('مش عارف أحذف، جرب تاني', true); }
  };
  $('#d-fav').onclick = async () => {
    try {
      const r = await api('/api/people/' + p.id + '/favorite', { method: 'POST' });
      p.favorite = r.favorite;
      await loadPeople();
      renderDetail();
      toast(r.favorite ? 'اتضاف للمفضلة ★' : 'اتشال من المفضلة');
    } catch (e) { toast('حصلت مشكلة', true); }
  };
  $('#d-photo').onclick = () => pickPhotos(async (dataUrls) => {
    try {
      await api('/api/people/' + p.id, { method: 'PUT', body: { name: p.name, phones: p.phones, emails: p.emails, address: p.address, notes: p.notes, tags: p.tags, extras: p.extras, birthday: p.birthday, favorite: p.favorite, photos: dataUrls } });
      const d = await api('/api/people/' + p.id);
      S.current = d.person;
      await loadPeople();
      const st = await api('/api/stats').catch(() => null); if (st) S.stats = st;
      renderDetail();
      toast('اتضافت ' + dataUrls.length + ' صورة');
    } catch (e) { toast('مش عارف أرفع الصور', true); }
  });
  $$('[data-delphoto]').forEach((b) => {
    b.onclick = async () => {
      if (!(await askConfirm('تحذف الصورة دي؟', 'حذف'))) return;
      await api('/api/photos/' + b.dataset.delphoto, { method: 'DELETE' });
      const d = await api('/api/people/' + p.id);
      S.current = d.person;
      await loadPeople();
      renderDetail();
    };
  });
}

/* ============ photo picker ============ */
function pickPhotos(cb) {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'image/*';
  inp.multiple = true;
  inp.onchange = async () => {
    const files = Array.from(inp.files || []).slice(0, 6);
    if (!files.length) return;
    toast('بنجهز الصور…');
    const out = [];
    for (const f of files) {
      try { out.push(await compressImage(f)); } catch (e) { /* skip */ }
    }
    if (out.length) cb(out);
  };
  inp.click();
}

/* ============ editor ============ */
function openEditor(person) {
  const p = person || { name: '', phones: [], emails: [], address: '', notes: '', tags: [], extras: [], birthday: '', favorite: false };
  S.editing = p;
  const el = $('#editor');
  const phones = (p.phones && p.phones.length ? p.phones : [{ label: 'موبايل', number: '' }]).slice();
  const emails = (p.emails || []).slice();
  const extras = (p.extras || []).slice();
  const tags = (p.tags || []).slice();
  const newPhotos = [];

  el.innerHTML =
    '<header class="appbar"><div class="row"><div class="grow"><h1>' + (person ? 'تعديل' : 'شخص جديد') + '</h1></div>' +
      '<button class="btn sm" id="e-cancel">إلغاء</button><button class="btn primary sm" id="e-save" style="margin-inline-start:8px">حفظ</button></div></header>' +
    '<div class="form">' +
      '<div id="e-msg"></div>' +
      '<div class="field"><label>الاسم *</label><input class="input" id="e-name" value="' + esc(p.name) + '" placeholder="اسم الشخص"></div>' +
      '<div class="sec">الأرقام</div><div id="e-phones"></div>' +
      '<button class="linkbtn" id="e-addphone">＋ زود رقم</button>' +
      '<div class="sec">الإيميلات</div><div id="e-emails"></div>' +
      '<button class="linkbtn" id="e-addemail">＋ زود إيميل</button>' +
      '<div class="field" style="margin-top:14px"><label>العنوان</label><input class="input" id="e-address" value="' + esc(p.address) + '"></div>' +
      '<div class="field"><label>عيد الميلاد</label><input class="input" id="e-birthday" type="date" value="' + esc(p.birthday) + '"></div>' +
      '<div class="field"><label>التاجات / الجروبات (بفاصلة)</label><input class="input" id="e-tags" value="' + esc(tags.join(', ')) + '" placeholder="أصحاب, شغل, عيلة"></div>' +
      '<div class="sec">ملاحظات</div><div class="field"><textarea class="input" id="e-notes" placeholder="أي حاجة تحب تفتكرها">' + esc(p.notes) + '</textarea></div>' +
      '<div class="sec">حقول إضافية</div><div id="e-extras"></div>' +
      '<button class="linkbtn" id="e-addextra">＋ زود حقل (شركة، حساب انستجرام، أي حاجة)</button>' +
      '<div class="sec">الصور</div>' +
      '<div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn" id="e-pick">📷 اختار صور</button>' +
      '<span class="small muted" id="e-photocount">' + ((p.photoCount || 0) ? 'في ' + p.photoCount + ' صورة محفوظة' : 'مفيش صور') + '</span></div>' +
      '<div class="gallery" id="e-newphotos" style="padding:12px 0 0"></div>' +
      '<label class="row small muted" style="margin-top:16px;gap:8px"><input type="checkbox" id="e-fav" ' + (p.favorite ? 'checked' : '') + '> ضيفه للمفضلة</label>' +
      '<div style="height:60px"></div>' +
    '</div>';

  function drawPhones() {
    $('#e-phones').innerHTML = phones.map((ph, i) =>
      '<div class="row" style="margin-bottom:8px;gap:8px">' +
        '<input class="input" style="width:96px;flex:0 0 auto" data-plabel="' + i + '" value="' + esc(ph.label) + '" placeholder="نوع">' +
        '<input class="input grow" data-pnum="' + i + '" value="' + esc(ph.number) + '" placeholder="01xxxxxxxxx" inputmode="tel" dir="ltr">' +
        '<button class="btn sm danger" data-pdel="' + i + '">✕</button>' +
      '</div>').join('');
    $$('[data-plabel]').forEach((inp) => { inp.oninput = () => { phones[+inp.dataset.plabel].label = inp.value; }; });
    $$('[data-pnum]').forEach((inp) => { inp.oninput = () => { phones[+inp.dataset.pnum].number = inp.value; }; });
    $$('[data-pdel]').forEach((b) => {
      b.onclick = () => { phones.splice(+b.dataset.pdel, 1); if (!phones.length) phones.push({ label: 'موبايل', number: '' }); drawPhones(); };
    });
  }
  function drawEmails() {
    $('#e-emails').innerHTML = emails.map((em, i) =>
      '<div class="row" style="margin-bottom:8px;gap:8px">' +
        '<input class="input" style="width:96px;flex:0 0 auto" data-elabel="' + i + '" value="' + esc(em.label || '') + '" placeholder="نوع">' +
        '<input class="input grow" data-eval="' + i + '" value="' + esc(em.value || '') + '" placeholder="name@mail.com" dir="ltr">' +
        '<button class="btn sm danger" data-edel="' + i + '">✕</button>' +
      '</div>').join('');
    $$('[data-elabel]').forEach((inp) => { inp.oninput = () => { emails[+inp.dataset.elabel].label = inp.value; }; });
    $$('[data-eval]').forEach((inp) => { inp.oninput = () => { emails[+inp.dataset.eval].value = inp.value; }; });
    $$('[data-edel]').forEach((b) => { b.onclick = () => { emails.splice(+b.dataset.edel, 1); drawEmails(); }; });
  }
  function drawExtras() {
    $('#e-extras').innerHTML = extras.map((x, i) =>
      '<div class="row" style="margin-bottom:8px;gap:8px">' +
        '<input class="input" style="width:96px;flex:0 0 auto" data-xlabel="' + i + '" value="' + esc(x.label || '') + '" placeholder="اسم الحقل">' +
        '<input class="input grow" data-xval="' + i + '" value="' + esc(x.value || '') + '" placeholder="القيمة">' +
        '<button class="btn sm danger" data-xdel="' + i + '">✕</button>' +
      '</div>').join('');
    $$('[data-xlabel]').forEach((inp) => { inp.oninput = () => { extras[+inp.dataset.xlabel].label = inp.value; }; });
    $$('[data-xval]').forEach((inp) => { inp.oninput = () => { extras[+inp.dataset.xval].value = inp.value; }; });
    $$('[data-xdel]').forEach((b) => { b.onclick = () => { extras.splice(+b.dataset.xdel, 1); drawExtras(); }; });
  }
  function drawNewPhotos() {
    $('#e-newphotos').innerHTML = newPhotos.map((src, i) =>
      '<div class="ph"><img src="' + src + '" alt=""><button class="del" data-npdel="' + i + '">✕</button></div>').join('');
    $$('[data-npdel]').forEach((b) => { b.onclick = () => { newPhotos.splice(+b.dataset.npdel, 1); drawNewPhotos(); }; });
    $('#e-photocount').textContent = newPhotos.length ? newPhotos.length + ' صورة جديدة هتترفع' : ((p.photoCount || 0) ? 'في ' + p.photoCount + ' صورة محفوظة' : 'مفيش صور');
  }

  drawPhones(); drawEmails(); drawExtras(); drawNewPhotos();

  $('#e-addphone').onclick = () => { phones.push({ label: '', number: '' }); drawPhones(); };
  $('#e-addemail').onclick = () => { emails.push({ label: '', value: '' }); drawEmails(); };
  $('#e-addextra').onclick = () => { extras.push({ label: '', value: '' }); drawExtras(); };
  $('#e-pick').onclick = () => pickPhotos((urls) => { urls.forEach((u) => newPhotos.push(u)); drawNewPhotos(); });
  $('#e-cancel').onclick = () => { screen(S.current ? 'detail' : 'main'); if (!S.current) go(S.view); };

  $('#e-save').onclick = async () => {
    const name = $('#e-name').value.trim();
    const msg = $('#e-msg');
    if (!name) { msg.innerHTML = '<div class="msg err">الاسم مطلوب</div>'; return; }
    const body = {
      name,
      phones: phones.filter((x) => x.number.trim()),
      emails: emails.filter((x) => x.value.trim()),
      extras: extras.filter((x) => x.label.trim() || x.value.trim()),
      tags: $('#e-tags').value.split(',').map((t) => t.trim()).filter(Boolean),
      address: $('#e-address').value.trim(),
      notes: $('#e-notes').value,
      birthday: $('#e-birthday').value,
      favorite: $('#e-fav').checked,
      photos: newPhotos,
    };
    $('#e-save').disabled = true;
    try {
      if (person) await api('/api/people/' + person.id, { method: 'PUT', body });
      else await api('/api/people', { method: 'POST', body });
      await loadPeople();
      const st = await api('/api/stats').catch(() => null); if (st) S.stats = st;
      toast(person ? 'اتحفظ التعديل' : 'اتضاف ' + name);
      if (person) { const d = await api('/api/people/' + person.id); S.current = d.person; renderDetail(); screen('detail'); }
      else { S.current = null; screen('main'); go('list'); }
    } catch (e) {
      if (e.message === 'duplicate' && e.data && e.data.person) {
        const go2 = await askConfirm('الرقم ده موجود بالفعل عند "' + e.data.person.name + '". تحفظ برضه كشخص تاني؟', 'حفظ');
        if (go2) {
          body.allowDuplicate = true;
          try {
            if (person) await api('/api/people/' + person.id, { method: 'PUT', body });
            else await api('/api/people', { method: 'POST', body });
            await loadPeople();
            const st = await api('/api/stats').catch(() => null); if (st) S.stats = st;
            toast('اتحفظ');
            S.current = null; screen('main'); go('list');
          } catch (e2) { msg.innerHTML = '<div class="msg err">مش عارف أحفظ، جرب تاني</div>'; }
        }
      } else if (e.message === 'name_required') {
        msg.innerHTML = '<div class="msg err">الاسم مطلوب</div>';
      } else {
        msg.innerHTML = '<div class="msg err">مش عارف أحفظ، جرب تاني</div>';
      }
    } finally {
      $('#e-save').disabled = false;
    }
  };
}
'use strict';
/* ============ birthdays ============ */
async function renderBirthdays() {
  const wrap = $('#view');
  wrap.innerHTML = '<div class="pad"><div class="spinner"></div></div>';
  try {
    const d = await api('/api/birthdays');
    const list = d.people;
    $('#bar-sub').textContent = list.length ? list.length + ' عيد ميلاد مسجل' : '';
    if (!list.length) {
      wrap.innerHTML = '<div class="empty"><div class="big">🎂</div>مفيش أعياد ميلاد مسجلة. ضيف تاريخ الميلاد في أي شخص.</div>';
      return;
    }
    wrap.innerHTML = '<div class="list">' + list.map((p) => {
      const today = p.daysUntil === 0;
      const label = today ? 'النهاردة 🎉' : (p.daysUntil === 1 ? 'بكرة' : 'بعد ' + p.daysUntil + ' يوم');
      return '<div class="item" data-open="' + p.id + '">' +
        avatarHtml(p) +
        '<div class="grow"><div class="row"><div class="t1 ell grow">' + esc(p.name) + '</div>' +
        '<span class="chip' + (today ? ' red' : '') + '">' + esc(label) + '</span></div>' +
        '<div class="t2">' + esc(p.nextDate) + (p.age ? ' · يكمل ' + p.age : '') + '</div></div>' +
        '</div>';
    }).join('') + '</div>';
    $$('[data-open]', wrap).forEach((el) => { el.onclick = () => openPerson(el.dataset.open); });
  } catch (e) {
    wrap.innerHTML = '<div class="empty">حصلت مشكلة في التحميل</div>';
  }
}

/* ============ account ============ */
function renderAccount() {
  const wrap = $('#view');
  const isOwner = S.user.role === 'owner';
  wrap.innerHTML =
    '<div class="pad">' +
      '<div class="card"><div class="row" style="gap:12px">' +
        '<div class="avatar">👤</div>' +
        '<div class="grow"><div class="b" dir="ltr" style="text-align:right">' + esc(S.user.email) + '</div>' +
        '<div class="small muted">' + (isOwner ? 'المالك' : 'مستخدم') + ' · ' + (S.user.status === 'approved' ? 'مفعل' : S.user.status) + '</div></div>' +
      '</div></div>' +
      '<div class="card"><div class="row"><div class="grow"><div class="b">' + S.stats.people + '</div><div class="small muted">شخص في دفترك</div></div>' +
        '<div class="grow"><div class="b">' + S.stats.photos + '</div><div class="small muted">صورة</div></div></div></div>' +
      (isOwner ? '<button class="btn primary block" id="a-admin" style="margin-bottom:10px">👑 لوحة المالك — إدارة الحسابات</button>' : '') +
      '<div class="sec">النسخ الاحتياطي</div>' +
      '<button class="btn block" id="a-export" style="margin-bottom:8px">⬇️ تصدير كل الأشخاص والصور (ملف واحد)</button>' +
      '<button class="btn block" id="a-import" style="margin-bottom:8px">⬆️ استيراد من ملف تصدير</button>' +
      '<div class="small muted" style="margin-bottom:14px">الملف فيه بياناتك وصورك، خليه في مكان آمن. الاستيراد بيضيف الناس اللي مش موجودة ويعدي المكرر.</div>' +
      '<div class="sec">تغيير الباسورد</div>' +
      '<div id="a-pwmsg"></div>' +
      '<div class="field"><label>الباسورد الحالي</label><input class="input" type="password" id="a-old" dir="ltr"></div>' +
      '<div class="field"><label>الباسورد الجديد</label><input class="input" type="password" id="a-new" dir="ltr"></div>' +
      '<button class="btn block" id="a-pw">تغيير الباسورد</button>' +
      '<div class="sec">الحساب</div>' +
      '<button class="btn danger block" id="a-logout">تسجيل خروج</button>' +
      '<div class="small muted" style="text-align:center;margin:18px 0 30px">دفتر الناس · نسخة مجانية<br>الصور محفوظة في قاعدة البيانات، والسيرفر المجاني بينام لو مفيش استخدام فبياخد دقيقة يصحى.</div>' +
    '</div>';

  if (isOwner) $('#a-admin').onclick = async () => { await loadAdmin(); go('admin'); };
  $('#a-logout').onclick = logout;

  $('#a-export').onclick = async () => {
    try {
      toast('بنجهز الملف…');
      const r = await fetch('/api/export');
      if (!r.ok) throw new Error('x');
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'daftar-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast('الملف اتنزل');
    } catch (e) { toast('مش عارف أعمل التصدير', true); }
  };

  $('#a-import').onclick = () => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.json,application/json';
    inp.onchange = async () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      try {
        toast('بنستورد…');
        const text = await f.text();
        const data = JSON.parse(text);
        const r = await api('/api/import', { method: 'POST', body: data });
        await loadPeople();
        const st = await api('/api/stats').catch(() => null); if (st) S.stats = st;
        toast('اتضاف ' + r.added + ' شخص · اتعدى ' + r.skipped);
        renderAccount();
      } catch (e) { toast('الملف مش مقروء أو فيه مشكلة', true); }
    };
    inp.click();
  };

  $('#a-pw').onclick = async () => {
    const msg = $('#a-pwmsg');
    msg.innerHTML = '';
    try {
      await api('/api/password', { method: 'POST', body: { oldPassword: $('#a-old').value, newPassword: $('#a-new').value } });
      msg.innerHTML = '<div class="msg info">اتغير الباسورد</div>';
      $('#a-old').value = ''; $('#a-new').value = '';
    } catch (e) {
      msg.innerHTML = '<div class="msg err">' + (e.message === 'bad_login' ? 'الباسورد الحالي غلط' : e.message === 'weak_password' ? 'الجديد قصير (٦ حروف على الأقل)' : 'حصلت مشكلة') + '</div>';
    }
  };
}

/* ============ owner panel ============ */
async function loadAdmin() {
  const d = await api('/api/admin/users');
  S.admin = d.users;
}

function renderAdmin() {
  const wrap = $('#view');
  const pending = S.admin.filter((u) => u.status === 'pending').length;
  $('#bar-sub').textContent = S.admin.length + ' حساب · ' + pending + ' في الانتظار';
  wrap.innerHTML =
    '<div class="pad">' +
      '<button class="btn sm" id="ad-back" style="margin-bottom:12px">‹ رجوع لحسابي</button>' +
      (S.admin.length ? S.admin.map((u) => {
        const isMe = u.id === S.user.id;
        const owner = u.role === 'owner';
        return '<div class="card">' +
          '<div class="row" style="gap:8px"><div class="grow"><div class="b" dir="ltr" style="text-align:right">' + esc(u.email) + '</div>' +
          '<div class="small muted">' + u.peopleCount + ' شخص · ' + u.photosCount + ' صورة · ' + esc(String(u.createdAt).slice(0, 10)) + '</div></div>' +
          '<span class="pill ' + u.status + '">' + ({ pending: 'في الانتظار', approved: 'مفعل', rejected: 'مرفوض', banned: 'محظور' }[u.status] || u.status) + '</span></div>' +
          (owner ? '<div class="small muted" style="margin-top:8px">👑 المالك — مش بيتعدل من هنا</div>' :
            '<div class="row" style="margin-top:10px;gap:6px;flex-wrap:wrap">' +
              (u.status !== 'approved' ? '<button class="btn sm ok" data-st="approved" data-id="' + u.id + '">✔️ موافقة</button>' : '') +
              (u.status === 'pending' ? '<button class="btn sm danger" data-st="rejected" data-id="' + u.id + '">✕ رفض</button>' : '') +
              (u.status === 'approved' && !isMe ? '<button class="btn sm" data-st="banned" data-id="' + u.id + '">🚫 حظر</button>' : '') +
              (u.status === 'banned' ? '<button class="btn sm" data-st="approved" data-id="' + u.id + '">فك الحظر</button>' : '') +
              '<button class="btn sm danger" data-del="' + u.id + '" data-email="' + esc(u.email) + '">🗑 حذف</button>' +
            '</div>') +
        '</div>';
      }).join('') : '<div class="empty">مفيش حسابات</div>') +
    '</div>';

  $('#ad-back').onclick = () => go('account');
  $$('[data-st]').forEach((b) => {
    b.onclick = async () => {
      try {
        await api('/api/admin/users/' + b.dataset.id + '/status', { method: 'POST', body: { status: b.dataset.st } });
        await loadAdmin(); renderAdmin();
        toast('اتحدث');
      } catch (e) { toast('حصلت مشكلة', true); }
    };
  });
  $$('[data-del]').forEach((b) => {
    b.onclick = async () => {
      if (!(await askConfirm('حذف الحساب ' + b.dataset.email + ' وكل بياناته نهائي؟', 'حذف'))) return;
      try {
        await api('/api/admin/users/' + b.dataset.del, { method: 'DELETE' });
        await loadAdmin(); renderAdmin();
        toast('اتحذف');
      } catch (e) { toast('مش عارف أحذف', true); }
    };
  });
}
