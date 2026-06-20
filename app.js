// ============================================================
// الرسائل العملية - تطبيق ويب (نسخة مجددة من تطبيق APK قديم)
// ============================================================

let db = null;
let allBooks = [];      // [{id, name, author_id, author, bk_table}]
let allAuthors = {};    // {id: name}
let authorOrder = [];   // [id,...] in display order (real authors first, then glossary group)
const GLOSSARY_AUTHOR_ID = '__glossary__';

let currentAuthorId = null;
let currentBookId = null;
let currentBookTable = null;
let currentSectionIndex = null;
let currentSections = [];   // cached rows for current book: [{rowid, title, body}]
let navStack = [];          // for back button
let currentTab = 'books';

let fontSize = parseInt(localStorage.getItem('rs_fontSize') || '17');
let fontFamily = localStorage.getItem('rs_fontFamily') || 'font-default';
let nightMode = localStorage.getItem('rs_night') === '1';
let favorites = JSON.parse(localStorage.getItem('rs_favorites') || '[]');
// favorites item shapes:
//   section-level: {bookId, sectionIdx, title, bookName}
//   مسألة-level:   {bookId, sectionIdx, title, bookName, masalaNum, snippet}

// ---------- GLOSSARY (قائمة المصطلحات) ----------
// مبني بالكامل من كتب المصطلحات الموجودة فعلياً في قاعدة البيانات
// (لا يضاف أي تعريف من خارج القاعدة).
let glossaryMap = new Map();     // term -> [{def, source}]
let glossaryRegex = null;
const GLOSSARY_MIN_TERM_LEN = 4; // تجاهل الكلمات القصيرة جداً لتقليل التشويش البصري
const ARABIC_WORD_CHAR = '\\u0600-\\u06FF\\u200c\\u200d';

// ---------- PENDING SEARCH HIGHLIGHT ----------
let pendingSearchTerm = null; // الكلمة المطلوب التمرير إليها وتمييزها بعد فتح القارئ

// ============================================================
// مقارنة المسائل بين المراجع — بيانات يدوية موثّقة فقط
// ============================================================
// مهم جداً: هذه القائمة لا تُبنى آلياً ولن يُضاف لها أي تخمين أو تشابه
// نصي تلقائي، لتجنّب الخطأ في نسبة حكم فقهي لمسألة لا تخصه. كل عنصر هنا
// يجب أن يكون أدخله شخص قرأ النصين وتأكد إنهما يتناولان نفس الموضوع.
//
// الصيغة المطلوبة لإضافة مجموعة مقارنة:
// {
//   topic: "وصف مختصر اختياري للموضوع المشترك (يظهر في صفحة المقارنة)",
//   entries: [
//     { bookId: 1, masalaNum: "5" },   // bookId = رقم الكتاب كما في فهرس الكتب
//     { bookId: 23, masalaNum: "12" }
//   ]
// }
// أضف كل مجموعة كعنصر جديد داخل المصفوفة بالأسفل. القائمة فاضية الآن.
const masalaComparisons = [
  // (لا توجد مجموعات مقارنة مُدخلة بعد)
];

let comparisonIndex = new Map(); // key: `${bookId}::${masalaNum}` -> group object

function buildComparisonIndex() {
  comparisonIndex = new Map();
  for (const group of masalaComparisons) {
    for (const entry of group.entries) {
      comparisonIndex.set(`${entry.bookId}::${entry.masalaNum}`, group);
    }
  }
}

// ---------- INITIALIZATION ----------
async function init() {
  applyTheme();
  try {
    const SQL = await initSqlJs({ locateFile: f => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/${f}` });
    const resp = await fetch('books.db');
    const total = +resp.headers.get('Content-Length') || 0;
    const reader = resp.body.getReader();
    let received = 0;
    const chunks = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (total) {
        const mb = (received / 1048576).toFixed(1);
        const totalMb = (total / 1048576).toFixed(1);
        document.getElementById('loadProgress').textContent = `${mb} MB / ${totalMb} MB`;
      }
    }
    const buf = new Uint8Array(received);
    let pos = 0;
    for (const c of chunks) { buf.set(c, pos); pos += c.length; }

    db = new SQL.Database(buf);
    loadBooksAndAuthors();
    try { buildGlossary(); } catch (e) { console.warn('تعذر بناء قائمة المصطلحات:', e); }
    buildComparisonIndex();
    setupSwipeNavigation();
    document.getElementById('loadingScreen').style.display = 'none';
    document.getElementById('app').style.display = 'flex';
    if (!resumeLastPosition()) renderReferencesPage();
  } catch (err) {
    document.getElementById('loadProgress').textContent = 'حدث خطأ أثناء التحميل: ' + err.message;
    console.error(err);
  }
}

function loadBooksAndAuthors() {
  const authRes = db.exec("SELECT auther_id, auher_name FROM authers ORDER BY auther_id");
  if (authRes.length) {
    for (const row of authRes[0].values) {
      allAuthors[row[0]] = (row[1] || '').trim();
      authorOrder.push(row[0]);
    }
  }
  const bookRes = db.exec("SELECT book_id, book_name, auther_id, bk_table FROM book_menu ORDER BY book_id");
  if (bookRes.length) {
    for (const row of bookRes[0].values) {
      allBooks.push({
        id: row[0],
        name: row[1],
        author_id: row[2],
        bk_table: row[3],
        author: allAuthors[row[2]] || ''
      });
    }
  }
  // أي كتب بلا مرجع (author_id = 0) تُجمَّع في فئة خاصة "القواعد والمصطلحات"
  // حتى لا تختفي ولا تُحذف، بل تبقى متاحة كأي مرجع آخر في القائمة الرئيسية.
  const hasOrphanBooks = allBooks.some(b => !allAuthors[b.author_id]);
  if (hasOrphanBooks) authorOrder.push(GLOSSARY_AUTHOR_ID);
  allAuthors[GLOSSARY_AUTHOR_ID] = 'القواعد والمصطلحات';
  applyCustomAuthorOrder();
}

// ---------- ترتيب المراجع حسب رغبة القارئ (يُحفظ في المتصفح) ----------
function applyCustomAuthorOrder() {
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem('rs_authorOrder') || '[]'); } catch (e) { saved = []; }
  if (!saved.length) return;
  const savedSet = new Set(saved);
  const known = saved.filter(id => authorOrder.includes(id) || authorOrder.includes(parseInt(id, 10)));
  const remaining = authorOrder.filter(id => !savedSet.has(id) && !savedSet.has(String(id)));
  authorOrder = known.map(id => authorOrder.includes(id) ? id : parseInt(id, 10)).concat(remaining);
}

function saveCustomAuthorOrder() {
  localStorage.setItem('rs_authorOrder', JSON.stringify(authorOrder));
}

function moveAuthor(aidRaw, delta) {
  const aid = (aidRaw === GLOSSARY_AUTHOR_ID) ? aidRaw : parseInt(aidRaw, 10);
  const idx = authorOrder.findIndex(a => a === aid);
  const newIdx = idx + delta;
  if (idx === -1 || newIdx < 0 || newIdx >= authorOrder.length) return;
  [authorOrder[idx], authorOrder[newIdx]] = [authorOrder[newIdx], authorOrder[idx]];
  saveCustomAuthorOrder();
  renderReferencesPage();
}

// ---------- GLOSSARY BUILD ----------
function buildGlossary() {
  // كتب المصطلحات هي الكتب التي بلا مرجع (author_id = 0) واسمها يتضمن "مصطلح" أو "اصطلاح"
  const glossaryBooks = allBooks.filter(b =>
    (!allAuthors[b.author_id] || b.author_id === 0) &&
    (b.name.includes('مصطلح') || b.name.includes('اصطلاح'))
  );
  for (const book of glossaryBooks) {
    let rows;
    try {
      const res = db.exec(`SELECT title, body FROM "${book.bk_table}" ORDER BY rowid`);
      rows = res.length ? res[0].values : [];
    } catch (e) { continue; }
    for (const [title, body] of rows) {
      if (!body) continue;
      for (const entry of parseGlossaryBody(body)) {
        if (!glossaryMap.has(entry.term)) glossaryMap.set(entry.term, []);
        glossaryMap.get(entry.term).push({ def: entry.def, source: book.name });
      }
    }
  }
  // بناء التعبير النمطي لمطابقة الكلمة كاملة فقط (بدون اشتقاقات أو تخمين)
  const terms = Array.from(glossaryMap.keys())
    .filter(t => t.length >= GLOSSARY_MIN_TERM_LEN)
    .sort((a, b) => b.length - a.length); // الأطول أولاً لتفادي التطابق الجزئي
  if (terms.length) {
    const escaped = terms.map(escapeRegex).join('|');
    glossaryRegex = new RegExp(
      `(?<![${ARABIC_WORD_CHAR}])(${escaped})(?![${ARABIC_WORD_CHAR}])`,
      'g'
    );
  }
}

// يفصل نص كتاب المصطلحات إلى مدخلات (مصطلح : تعريف) بالاعتماد على الفقرات
// الفاصلة بسطر فارغ، كما هي مخزّنة بالفعل في قاعدة البيانات الأصلية.
function parseGlossaryBody(body) {
  const entries = [];
  const blocks = body.split(/\n\s*\n/);
  for (let block of blocks) {
    block = block.trim();
    if (!block) continue;
    const m = block.match(/^([^\n:：]{1,60}?)[\s\u200c]*[:：]\s*([\s\S]*)$/);
    if (!m) continue;
    let term = m[1].replace(/[\u200c\u200d]/g, '').trim();
    let def = m[2].replace(/[\u200c\u200d]/g, ' ').replace(/[ \t]+/g, ' ').trim();
    if (!term || !def) continue;
    if (term.length < 2 || term.length > 40) continue;
    entries.push({ term, def });
  }
  return entries;
}

function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// ---------- THEME / SETTINGS ----------
function applyTheme() {
  document.body.classList.toggle('night-mode', nightMode);
  const toggle = document.getElementById('nightToggle');
  if (toggle) toggle.classList.toggle('on', nightMode);
  document.querySelectorAll('.font-family-controls button').forEach(b => {
    b.classList.toggle('active', b.dataset.font === fontFamily);
  });
}

function openSettings() { document.getElementById('settingsOverlay').classList.add('show'); }
function closeSettings() { document.getElementById('settingsOverlay').classList.remove('show'); }

function toggleNight() {
  nightMode = !nightMode;
  localStorage.setItem('rs_night', nightMode ? '1' : '0');
  applyTheme();
}

function changeFontSize(delta) {
  fontSize = Math.min(28, Math.max(12, fontSize + delta));
  localStorage.setItem('rs_fontSize', fontSize);
  const bodyText = document.querySelector('#readerPage .body-text');
  if (bodyText) bodyText.style.fontSize = fontSize + 'px';
}

function setFontFamily(f) {
  fontFamily = f;
  localStorage.setItem('rs_fontFamily', f);
  applyTheme();
  const bodyText = document.querySelector('#readerPage .body-text');
  if (bodyText) {
    bodyText.classList.remove('font-default', 'font-serif', 'font-naskh');
    bodyText.classList.add(f);
  }
}

// ---------- NAVIGATION ----------
function showTab(tab) {
  currentTab = tab;
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('#bottomnav .navitem').forEach(n => n.classList.remove('active'));
  document.querySelector(`#bottomnav .navitem[data-page="${tab}"]`).classList.add('active');
  document.getElementById('backBtn').style.display = 'none';
  navStack = [];
  hideBreadcrumb();

  if (tab === 'books') {
    document.getElementById('pageTitle').textContent = 'المحتويات';
    renderReferencesPage();
  } else if (tab === 'search') {
    document.getElementById('searchPage').classList.add('active');
    document.getElementById('pageTitle').textContent = 'البحث';
    switchPage('searchPage', 'البحث');
    if (!document.getElementById('searchFilterPanel').dataset.built) buildSearchFilterPanel();
  } else if (tab === 'favorites') {
    document.getElementById('pageTitle').textContent = 'الاشارات المرجعية';
    renderFavoritesPage();
    switchPage('favoritesPage', 'الاشارات المرجعية');
  } else if (tab === 'comparison') {
    document.getElementById('pageTitle').textContent = 'المقارنة';
    renderComparisonPage();
    switchPage('comparisonPage', 'المقارنة');
  }
}

function goBack() {
  if (navStack.length === 0) { showTab(currentTab); return; }
  const prev = navStack.pop();
  prev();
  if (navStack.length === 0) document.getElementById('backBtn').style.display = 'none';
}

function pushNav(fn) {
  navStack.push(fn);
  document.getElementById('backBtn').style.display = 'flex';
}

function switchPage(pageId, title) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById(pageId).classList.add('active');
  document.getElementById('pageTitle').textContent = title;
}

// ---------- BREADCRUMB (شريط المسار الثابت) ----------
function showBreadcrumb(parts) {
  const bar = document.getElementById('breadcrumbBar');
  bar.innerHTML = parts.map((p, i) => {
    const isLast = i === parts.length - 1;
    return (i > 0 ? '<span class="crumb-sep">›</span>' : '') +
      `<span class="${isLast ? 'crumb-current' : ''}">${escapeHtml(p)}</span>`;
  }).join('');
  bar.classList.add('show');
}
function hideBreadcrumb() {
  document.getElementById('breadcrumbBar').classList.remove('show');
}

// ---------- LEVEL 1: قائمة المراجع ----------
function renderReferencesPage() {
  const container = document.getElementById('booksPage');
  let html = '';
  authorOrder.forEach((aid, i) => {
    const name = allAuthors[aid] || '';
    const count = allBooks.filter(b => (b.author_id === aid) || (aid === GLOSSARY_AUTHOR_ID && !allAuthors[b.author_id])).length;
    const icon = aid === GLOSSARY_AUTHOR_ID ? '📘' : '👤';
    const upDisabled = i === 0 ? 'disabled' : '';
    const downDisabled = i === authorOrder.length - 1 ? 'disabled' : '';
    html += `<div class="list-row ref-row">
      <span style="font-size:20px;" onclick="openAuthorBooks('${aid}')">${icon}</span>
      <div class="label" onclick="openAuthorBooks('${aid}')">${escapeHtml(name)}<small>${count} كتاب</small></div>
      <div class="reorder-btns">
        <button ${upDisabled} onclick="event.stopPropagation(); moveAuthor('${aid}', -1)">▲</button>
        <button ${downDisabled} onclick="event.stopPropagation(); moveAuthor('${aid}', 1)">▼</button>
      </div>
    </div>`;
  });
  container.innerHTML = html || '<div class="empty-state"><div class="ic">📚</div>لا توجد مراجع</div>';
  hideBreadcrumb();
  switchPage('booksPage', 'المحتويات');
}

// ---------- LEVEL 2: كتب مرجع معين ----------
function openAuthorBooks(authorId) {
  const normId = (authorId === GLOSSARY_AUTHOR_ID) ? authorId : parseInt(authorId, 10);
  pushNav(() => renderReferencesPage());
  currentAuthorId = normId;
  const isGlossaryGroup = normId === GLOSSARY_AUTHOR_ID;
  const books = allBooks.filter(b => isGlossaryGroup ? !allAuthors[b.author_id] : b.author_id === normId);
  const authorName = allAuthors[normId] || '';

  let html = '';
  for (const book of books) {
    html += `<div class="list-row" onclick="openBookIndex(${book.id})">
      <span style="font-size:20px;">📖</span>
      <div class="label">${escapeHtml(book.name)}</div>
    </div>`;
  }
  document.getElementById('authorBooksPage').innerHTML = html || '<div class="empty-state"><div class="ic">📖</div>لا توجد كتب</div>';

  // رابط الفتاوى الرقمية الخاص بالمرجع السيستاني فقط
  if (normId === 1) {
    const link = document.createElement('a');
    link.href = 'https://share.google/OfPpIpnOWgVMSjnC7';
    link.target = '_blank';
    link.rel = 'noopener';
    link.className = 'ref-link-row';
    link.innerHTML = '🌐 الفتاوى الرقمية';
    document.getElementById('authorBooksPage').prepend(link);
  }

  showBreadcrumb([authorName]);
  switchPage('authorBooksPage', authorName);
}

// ---------- BOOK INDEX (فهرس الكتاب) ----------
function openBookIndex(bookId) {
  const book = allBooks.find(b => b.id === bookId);
  const resolvedAuthorId = allAuthors[book.author_id] ? book.author_id : GLOSSARY_AUTHOR_ID;
  currentAuthorId = resolvedAuthorId;
  pushNav(() => openAuthorBooks(resolvedAuthorId));
  currentBookId = bookId;
  currentBookTable = book.bk_table;

  const res = db.exec(`SELECT rowid, title, body FROM "${currentBookTable}" ORDER BY rowid`);
  currentSections = res.length ? res[0].values.map(r => ({ rowid: r[0], title: r[1] || '(بدون عنوان)', body: r[2] || '' })) : [];

  let html = '';
  currentSections.forEach((sec, idx) => {
    html += `<div class="list-row" onclick="openReader(${bookId}, ${idx})">
      <div class="label">${escapeHtml(sec.title)}</div>
    </div>`;
  });
  document.getElementById('indexPage').innerHTML = html || '<div class="empty-state"><div class="ic">📄</div>هذا الكتاب فارغ</div>';
  showBreadcrumb([allAuthors[book.author_id] || allAuthors[GLOSSARY_AUTHOR_ID], book.name]);
  switchPage('indexPage', book.name);
}

// ---------- READER PAGE ----------
function openReader(bookId, sectionIdx) {
  pushNav(() => openBookIndex(bookId));
  currentBookId = bookId;
  currentSectionIndex = sectionIdx;
  const book = allBooks.find(b => b.id === bookId);
  if (book.bk_table !== currentBookTable) {
    currentBookTable = book.bk_table;
    const res = db.exec(`SELECT rowid, title, body FROM "${currentBookTable}" ORDER BY rowid`);
    currentSections = res.length ? res[0].values.map(r => ({ rowid: r[0], title: r[1] || '(بدون عنوان)', body: r[2] || '' })) : [];
  }
  renderReaderContent();
  switchPage('readerPage', book.name);
  const authorLabel = allAuthors[book.author_id] || allAuthors[GLOSSARY_AUTHOR_ID];
  showBreadcrumb([authorLabel, book.name, currentSections[sectionIdx] ? currentSections[sectionIdx].title : '']);
  saveLastPosition();
}

// ---------- استئناف القراءة من نفس النقطة عند فتح التطبيق مجدداً ----------
function saveLastPosition() {
  try {
    localStorage.setItem('rs_lastPosition', JSON.stringify({ bookId: currentBookId, sectionIdx: currentSectionIndex }));
  } catch (e) { /* تجاهل أي خطأ تخزين */ }
}

function resumeLastPosition() {
  let pos = null;
  try { pos = JSON.parse(localStorage.getItem('rs_lastPosition') || 'null'); } catch (e) { pos = null; }
  if (!pos) return false;
  const book = allBooks.find(b => b.id === pos.bookId);
  if (!book) return false; // الكتاب لم يعد موجوداً (مثلاً تم حذفه)
  // نبني فهرس الكتاب أولاً ليصبح زر "رجوع" يعمل بشكل صحيح (المرجع ‹ الكتاب ‹ القارئ)
  openBookIndex(pos.bookId);
  const sectionIdx = Math.min(pos.sectionIdx, currentSections.length - 1);
  if (sectionIdx < 0) return false;
  openReader(pos.bookId, sectionIdx);
  return true;
}

function renderReaderContent() {
  const sec = currentSections[currentSectionIndex];
  if (!sec) return;
  const isFav = isFavorite(currentBookId, currentSectionIndex);
  const bodyHtml = renderBodyHtml(sec.body);
  const html = `
    <div class="reader-toolbar">
      <button onclick="navSection(-1)">‹ السابق</button>
      <span class="fav-star ${isFav ? 'active' : ''}" onclick="toggleFavorite()">★</span>
      <button onclick="navSection(1)">التالي ›</button>
    </div>
    <h2 class="section-title">${escapeHtml(sec.title)}</h2>
    <div class="body-text ${fontFamily}" style="font-size:${fontSize}px;">${bodyHtml}</div>
  `;
  document.getElementById('readerPage').innerHTML = html;
  attachMasalaToolEvents();
  applyPendingSearchHighlight();
}

// يبني نص القراءة: تلوين أرقام المسائل + تمييز مصطلحات قائمة المصطلحات +
// تغليف كل مسألة بكتلة منفصلة فيها أيقونات نسخ/إشارة مرجعية مخفية افتراضياً.
function renderBodyHtml(rawBody) {
  const hasMasala = /مسأل[ةه]\s*\d+\s*:/.test(rawBody);
  if (!hasMasala) {
    return formatPlainText(rawBody);
  }
  // تقسيم النص إلى مسائل بالاعتماد على بداية كل مسألة
  const parts = rawBody.split(/(?=مسأل[ةه]\s*\d+\s*:)/);
  let html = '';
  for (const part of parts) {
    const m = part.match(/^مسأل[ةه]\s*(\d+)\s*:/);
    if (!m) { html += formatPlainText(part); continue; }
    const num = m[1];
    const isFav = isMasalaFavorite(currentBookId, currentSectionIndex, num);
    const inner = formatPlainText(part);
    const hasComparison = comparisonIndex.has(`${currentBookId}::${num}`);
    const cmpFlag = hasComparison
      ? `<span class="ms-cmp-flag" title="آراء مراجع أخرى" onclick="toggleComparisonAccordion(event, '${num}')">!</span>`
      : '';
    html += `<div class="masala-block" data-masala="${num}">
      <div class="masala-tools">
        <button title="نسخ" onclick="copyMasala(event, '${num}')">📋</button>
        <button title="إشارة مرجعية" class="${isFav ? 'bm-active' : ''}" onclick="toggleMasalaFavorite(event, '${num}')">★</button>
      </div>
      ${inner}${cmpFlag}
      ${hasComparison ? `<div class="cmp-accordion" id="cmp-acc-${num}"></div>` : ''}
    </div>`;
  }
  return html;
}

function formatPlainText(text) {
  let html = escapeHtml(text).replace(/\n/g, '<br>');
  html = html.replace(/(^|<br>)(\s*)(مسأل[ةه]\s*\d+\s*:)/g, '$1$2<span class="ms-num">$3</span>');
  if (glossaryRegex) {
    html = html.replace(glossaryRegex, (m) => `<span class="gterm" onclick="openGlossaryPopup('${escapeJsAttr(m)}')">${m}</span>`);
  }
  return html;
}

function escapeJsAttr(s) { return s.replace(/'/g, "\\'"); }

function navSection(delta) {
  const newIdx = currentSectionIndex + delta;
  if (newIdx < 0 || newIdx >= currentSections.length) return;
  currentSectionIndex = newIdx;
  renderReaderContent();
  const book = allBooks.find(b => b.id === currentBookId);
  const authorLabel = allAuthors[book.author_id] || allAuthors[GLOSSARY_AUTHOR_ID];
  showBreadcrumb([authorLabel, book.name, currentSections[currentSectionIndex].title]);
  saveLastPosition();
}

// ---------- SWIPE NAVIGATION (التمرير الجانبي بين الصفحات) ----------
function setupSwipeNavigation() {
  const content = document.getElementById('content');
  let startX = 0, startY = 0, tracking = false;
  content.addEventListener('touchstart', (e) => {
    if (!document.getElementById('readerPage').classList.contains('active')) { tracking = false; return; }
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    tracking = true;
  }, { passive: true });
  content.addEventListener('touchend', (e) => {
    if (!tracking) return;
    tracking = false;
    const dx = e.changedTouches[0].clientX - startX;
    const dy = e.changedTouches[0].clientY - startY;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    // واجهة RTL: التمرير لليسار = الانتقال للتالي، لليمين = للسابق
    if (dx < 0) navSection(1); else navSection(-1);
  }, { passive: true });
}

// ---------- مسألة TOOLS (نسخ / إشارة مرجعية) ----------
function attachMasalaToolEvents() {
  const blocks = document.querySelectorAll('#readerPage .masala-block');
  blocks.forEach(b => {
    b.addEventListener('click', (e) => {
      if (e.target.closest('.masala-tools')) return; // النقر على الأيقونات نفسها لا يبدّل الحالة
      const wasTouched = b.classList.contains('touched');
      blocks.forEach(x => x.classList.remove('touched'));
      if (!wasTouched) b.classList.add('touched');
    });
  });
  // النقر في أي مكان آخر من الصفحة يخفي الأدوات
  document.getElementById('readerPage').addEventListener('click', (e) => {
    if (e.target.closest('.masala-block')) return;
    blocks.forEach(x => x.classList.remove('touched'));
  });
}

function getMasalaText(num) {
  const sec = currentSections[currentSectionIndex];
  const parts = sec.body.split(/(?=مسأل[ةه]\s*\d+\s*:)/);
  for (const part of parts) {
    const m = part.match(/^مسأل[ةه]\s*(\d+)\s*:/);
    if (m && m[1] === num) return part.trim();
  }
  return '';
}

function copyMasala(evt, num) {
  evt.stopPropagation();
  const text = getMasalaText(num);
  if (!text) return;
  const book = allBooks.find(b => b.id === currentBookId);
  const authorName = (allAuthors[book.author_id] || allAuthors[GLOSSARY_AUTHOR_ID] || '').trim();
  const sectionTitle = currentSections[currentSectionIndex] ? currentSections[currentSectionIndex].title : '';
  const citation = `${text}\n\nالمصدر: ${authorName} - ${book.name} - ${sectionTitle}`;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(citation).then(() => flashCopyButton(evt.target));
  } else {
    const ta = document.createElement('textarea');
    ta.value = citation; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
    flashCopyButton(evt.target);
  }
}
function flashCopyButton(btn) {
  const old = btn.textContent;
  btn.textContent = '✓';
  setTimeout(() => { btn.textContent = old; }, 1000);
}

function isMasalaFavorite(bookId, sectionIdx, masalaNum) {
  return favorites.some(f => f.bookId === bookId && f.sectionIdx === sectionIdx && f.masalaNum === masalaNum);
}

function toggleMasalaFavorite(evt, num) {
  evt.stopPropagation();
  const book = allBooks.find(b => b.id === currentBookId);
  const sec = currentSections[currentSectionIndex];
  const idx = favorites.findIndex(f => f.bookId === currentBookId && f.sectionIdx === currentSectionIndex && f.masalaNum === num);
  if (idx >= 0) {
    favorites.splice(idx, 1);
  } else {
    const snippet = getMasalaText(num).slice(0, 90);
    favorites.push({ bookId: currentBookId, sectionIdx: currentSectionIndex, title: sec.title, bookName: book.name, masalaNum: num, snippet });
  }
  localStorage.setItem('rs_favorites', JSON.stringify(favorites));
  evt.target.classList.toggle('bm-active');
}

// ---------- المقارنة السريعة (علامة !) ----------
// يجلب نص مسألة معيّنة من أي كتاب (ليس بالضرورة الكتاب المفتوح حالياً)
function getMasalaTextFromBook(bookId, masalaNum) {
  const book = allBooks.find(b => b.id === bookId);
  if (!book) return null;
  let rows;
  try {
    const res = db.exec(`SELECT body FROM "${book.bk_table}"`);
    rows = res.length ? res[0].values : [];
  } catch (e) { return null; }
  for (const [body] of rows) {
    if (!body) continue;
    const parts = body.split(/(?=مسأل[ةه]\s*\d+\s*:)/);
    for (const part of parts) {
      const m = part.match(/^مسأل[ةه]\s*(\d+)\s*:/);
      if (m && m[1] === masalaNum) return part.trim();
    }
  }
  return null;
}

function toggleComparisonAccordion(evt, num) {
  evt.stopPropagation();
  const acc = document.getElementById(`cmp-acc-${num}`);
  if (!acc) return;
  if (acc.classList.contains('open')) { acc.classList.remove('open'); return; }
  if (!acc.dataset.built) {
    const group = comparisonIndex.get(`${currentBookId}::${num}`);
    acc.innerHTML = renderComparisonGroupHtml(group, currentBookId, num);
    acc.dataset.built = '1';
  }
  acc.classList.add('open');
}

function closeComparisonAccordion(num) {
  const acc = document.getElementById(`cmp-acc-${num}`);
  if (acc) acc.classList.remove('open');
}

function renderComparisonGroupHtml(group, excludeBookId, excludeMasalaNum) {
  let html = `<div class="cmp-acc-title">⚖️ آراء مراجع أخرى في هذه المسألة${group.topic ? ' — ' + escapeHtml(group.topic) : ''}</div>`;
  let any = false;
  for (const entry of group.entries) {
    if (entry.bookId === excludeBookId && entry.masalaNum === excludeMasalaNum) continue;
    const book = allBooks.find(b => b.id === entry.bookId);
    if (!book) continue;
    const text = getMasalaTextFromBook(entry.bookId, entry.masalaNum);
    if (!text) continue;
    any = true;
    const authorName = allAuthors[book.author_id] || '';
    html += `<div class="cmp-card">
      <div class="cmp-author">${escapeHtml(authorName)} — ${escapeHtml(book.name)}</div>
      <div class="cmp-text">${escapeHtml(text)}</div>
      <span class="cmp-goto" onclick="goToMasalaFromAccordion(${entry.bookId}, '${entry.masalaNum}')">عرض المسألة كاملة ‹</span>
    </div>`;
  }
  if (!any) html += `<div style="font-size:13px;color:var(--text-dim);">لا توجد بيانات لعرضها.</div>`;
  html += `<button class="cmp-acc-close" onclick="closeComparisonAccordion('${excludeMasalaNum}')">إغلاق</button>`;
  return html;
}

function goToMasalaFromAccordion(bookId, masalaNum) {
  // يفتح المسألة المقابلة كاملة في صفحتها الأصلية (سياق كامل بدون أي تصرف بالنص)
  const book = allBooks.find(b => b.id === bookId);
  if (!book) return;
  const res = db.exec(`SELECT rowid, title, body FROM "${book.bk_table}" ORDER BY rowid`);
  const sections = res.length ? res[0].values.map(r => ({ rowid: r[0], title: r[1] || '', body: r[2] || '' })) : [];
  const idx = sections.findIndex(s => new RegExp(`مسأل[ةه]\\s*${masalaNum}\\s*:`).test(s.body));
  navStack = [];
  pushNav(() => showTab(currentTab));
  openBookIndex(bookId);
  openReader(bookId, idx >= 0 ? idx : 0);
}

// ---------- FAVORITES (مستوى القسم كاملاً) ----------
function isFavorite(bookId, sectionIdx) {
  return favorites.some(f => f.bookId === bookId && f.sectionIdx === sectionIdx && !f.masalaNum);
}

function toggleFavorite() {
  const book = allBooks.find(b => b.id === currentBookId);
  const sec = currentSections[currentSectionIndex];
  const idx = favorites.findIndex(f => f.bookId === currentBookId && f.sectionIdx === currentSectionIndex && !f.masalaNum);
  if (idx >= 0) {
    favorites.splice(idx, 1);
  } else {
    favorites.push({ bookId: currentBookId, sectionIdx: currentSectionIndex, title: sec.title, bookName: book.name });
  }
  localStorage.setItem('rs_favorites', JSON.stringify(favorites));
  renderReaderContent();
}

function renderFavoritesPage() {
  const container = document.getElementById('favoritesPage');
  if (favorites.length === 0) {
    container.innerHTML = '<div class="empty-state"><div class="ic">⭐</div>لا توجد مسائل في المفضلة بعد<br>اضغط على ★ أثناء القراءة لإضافتها</div>';
    return;
  }
  let html = '';
  favorites.forEach((f, i) => {
    const subtitle = f.masalaNum ? `مسألة ${f.masalaNum} — ${f.bookName}` : f.bookName;
    html += `<div class="list-row" onclick="openFavorite(${i})">
      <span style="font-size:18px;color:gold;">★</span>
      <div class="label">${escapeHtml(f.title)}<div class="sub">${escapeHtml(subtitle)}</div></div>
    </div>`;
  });
  container.innerHTML = html;
}

function openFavorite(i) {
  const f = favorites[i];
  navStack = [];
  pushNav(() => showTab('favorites'));
  openReader(f.bookId, f.sectionIdx);
}

// ---------- GLOSSARY POPUP (النافذة المنبثقة للمعاني) ----------
function openGlossaryPopup(term) {
  const defs = glossaryMap.get(term);
  if (!defs || !defs.length) return;
  const card = document.getElementById('glossaryCard');
  let html = `<h4>${escapeHtml(term)}</h4>`;
  defs.forEach(d => {
    html += `<div class="gdef">${escapeHtml(d.def)}<span class="gsrc">المصدر: ${escapeHtml(d.source)}</span></div>`;
  });
  html += `<button class="gclose" onclick="closeGlossaryPopup()">إغلاق</button>`;
  card.innerHTML = html;
  document.getElementById('glossaryOverlay').classList.add('show');
}
function closeGlossaryPopup() {
  // إغلاق النافذة فقط دون أي تمرير للصفحة، فيبقى القارئ في نفس السطر الذي كان فيه
  document.getElementById('glossaryOverlay').classList.remove('show');
}

// ---------- SEARCH ----------
function toggleSearchFilterPanel() {
  document.getElementById('searchFilterPanel').classList.toggle('show');
}

function buildSearchFilterPanel() {
  const panel = document.getElementById('searchFilterPanel');
  let html = '';
  for (const aid of authorOrder) {
    const name = allAuthors[aid];
    const books = allBooks.filter(b => aid === GLOSSARY_AUTHOR_ID ? !allAuthors[b.author_id] : b.author_id === aid);
    if (!books.length) continue;
    html += `<div class="filter-author-group">
      <div class="filter-author-row">
        <input type="checkbox" checked data-author="${aid}" onchange="onFilterAuthorToggle(this)">
        <span>${escapeHtml(name)}</span>
      </div>`;
    for (const b of books) {
      html += `<div class="filter-book-row">
        <input type="checkbox" checked data-book="${b.id}" data-author-of="${aid}">
        <span>${escapeHtml(b.name)}</span>
      </div>`;
    }
    html += `</div>`;
  }
  html += `<div class="filter-actions">
    <button onclick="setAllFilterChecks(true)">تحديد الكل</button>
    <button onclick="setAllFilterChecks(false)">إلغاء التحديد</button>
  </div>`;
  panel.innerHTML = html;
  panel.dataset.built = '1';
}

function onFilterAuthorToggle(checkbox) {
  const aid = checkbox.dataset.author;
  document.querySelectorAll(`input[data-author-of="${aid}"]`).forEach(c => c.checked = checkbox.checked);
}

function setAllFilterChecks(state) {
  document.querySelectorAll('#searchFilterPanel input[type=checkbox]').forEach(c => c.checked = state);
}

function getSelectedBookIds() {
  const ids = new Set();
  document.querySelectorAll('#searchFilterPanel input[data-book]').forEach(c => {
    if (c.checked) ids.add(parseInt(c.dataset.book, 10));
  });
  return ids;
}

function doSearch() {
  const term = document.getElementById('searchInput').value.trim();
  const resultsDiv = document.getElementById('searchResults');
  if (!term) { resultsDiv.innerHTML = ''; return; }
  resultsDiv.innerHTML = '<div class="empty-state">جاري البحث...</div>';

  const filterBuilt = document.getElementById('searchFilterPanel').dataset.built;
  const selectedIds = filterBuilt ? getSelectedBookIds() : null;

  setTimeout(() => {
    const results = [];
    for (const book of allBooks) {
      if (selectedIds && !selectedIds.has(book.id)) continue;
      try {
        const stmt = db.prepare(`SELECT rowid, title, body FROM "${book.bk_table}" WHERE title LIKE ? OR body LIKE ? LIMIT 25`);
        stmt.bind(['%' + term + '%', '%' + term + '%']);
        while (stmt.step()) {
          const row = stmt.getAsObject();
          results.push({
            bookId: book.id,
            bookName: book.name,
            rowid: row.rowid,
            title: row.title || '',
            body: row.body || ''
          });
        }
        stmt.free();
      } catch (e) { /* skip malformed table */ }
      if (results.length > 200) break;
    }

    if (results.length === 0) {
      resultsDiv.innerHTML = `<div id="searchEmpty">لا توجد نتائج لكلمة "${escapeHtml(term)}"</div>`;
      return;
    }

    let html = `<div class="section-header">${results.length} نتيجة</div>`;
    for (const r of results) {
      const snippet = makeSnippet(r.body, term);
      html += `<div class="result-row" onclick="searchResultClick(${r.bookId}, ${r.rowid}, '${escapeJsAttr(term)}')">
        <div class="rbook">${escapeHtml(r.bookName)}</div>
        <div class="rtitle">${highlightTerm(escapeHtml(r.title), term)}</div>
        <div class="rsnippet">${snippet}</div>
      </div>`;
    }
    resultsDiv.innerHTML = html;
  }, 30);
}

function makeSnippet(body, term) {
  const lower = body.toLowerCase();
  const idx = lower.indexOf(term.toLowerCase());
  let snippet;
  if (idx === -1) {
    snippet = body.slice(0, 120);
  } else {
    const start = Math.max(0, idx - 40);
    const end = Math.min(body.length, idx + term.length + 80);
    snippet = (start > 0 ? '...' : '') + body.slice(start, end) + (end < body.length ? '...' : '');
  }
  return highlightTerm(escapeHtml(snippet), term);
}

function highlightTerm(escapedText, term) {
  if (!term) return escapedText;
  const escTerm = escapeHtml(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(escTerm, 'gi');
  return escapedText.replace(re, m => `<mark>${m}</mark>`);
}

// التوجيه المباشر: فتح القارئ والتمرير فوراً لموضع الكلمة وتمييزها مؤقتاً
function searchResultClick(bookId, rowid, term) {
  const book = allBooks.find(b => b.id === bookId);
  currentAuthorId = allAuthors[book.author_id] ? book.author_id : GLOSSARY_AUTHOR_ID;
  currentBookTable = book.bk_table;
  const res = db.exec(`SELECT rowid, title, body FROM "${currentBookTable}" ORDER BY rowid`);
  currentSections = res.length ? res[0].values.map(r => ({ rowid: r[0], title: r[1] || '(بدون عنوان)', body: r[2] || '' })) : [];
  const idx = currentSections.findIndex(s => s.rowid === rowid);
  navStack = [];
  pushNav(() => showTab('search'));
  currentBookId = bookId;
  currentSectionIndex = idx >= 0 ? idx : 0;
  pendingSearchTerm = term;
  renderReaderContent();
  switchPage('readerPage', book.name);
  showBreadcrumb([allAuthors[currentAuthorId], book.name, currentSections[currentSectionIndex].title]);
  saveLastPosition();
}

// يبحث عن أول ظهور للكلمة داخل النص المعروض، يمرّر إليه، ويميّزه مؤقتاً مع تلاشٍ تدريجي
function applyPendingSearchHighlight() {
  if (!pendingSearchTerm) return;
  const term = pendingSearchTerm;
  pendingSearchTerm = null;
  const bodyEl = document.querySelector('#readerPage .body-text');
  if (!bodyEl) return;

  // البحث عن أول عقدة نصية تحتوي على الكلمة (نتجاهل العناصر الخاصة كأرقام المسائل)
  const escTerm = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(escTerm, 'i');
  const walker = document.createTreeWalker(bodyEl, NodeFilter.SHOW_TEXT, null);
  let node;
  while ((node = walker.nextNode())) {
    const m = node.nodeValue.match(re);
    if (m) {
      const before = node.nodeValue.slice(0, m.index);
      const matchTxt = node.nodeValue.slice(m.index, m.index + m[0].length);
      const after = node.nodeValue.slice(m.index + m[0].length);
      const span = document.createElement('mark');
      span.className = 'search-flash';
      span.textContent = matchTxt;
      const parent = node.parentNode;
      const afterNode = document.createTextNode(after);
      parent.insertBefore(document.createTextNode(before), node);
      parent.insertBefore(span, node);
      parent.insertBefore(afterNode, node);
      parent.removeChild(node);
      setTimeout(() => {
        span.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 50);
      setTimeout(() => { span.classList.add('fade-out'); }, 1800);
      break;
    }
  }
}

// ---------- صفحة المقارنة الشاملة ----------
function renderComparisonPage() {
  const container = document.getElementById('comparisonPage');
  if (!masalaComparisons.length) {
    container.innerHTML = `
      <h2>المقارنة</h2>
      <div class="cmp-empty">
        ⚖️ لا توجد بيانات مقارنة مُدخلة حتى الآن.<br><br>
        هذه الصفحة تعرض مقارنة بين آراء المراجع في مسائل محددة يتم تحديدها يدوياً من قِبل شخص مختص
        بعد التأكد من تطابق الموضوع، لتجنّب أي خطأ في نسبة حكم فقهي لمسألة لا تخصه.
      </div>`;
    return;
  }
  let html = `<h2>المقارنة</h2>
    <select id="cmpTopicSelect" onchange="onCmpTopicChange()">
      <option value="">— اختر الموضوع المشترك —</option>
      ${masalaComparisons.map((g, i) => `<option value="${i}">${escapeHtml(g.topic || ('موضوع ' + (i + 1)))}</option>`).join('')}
    </select>
    <div id="cmpAuthorChecks"></div>
    <div id="cmpResultTable" class="cmp-table"></div>`;
  container.innerHTML = html;
}

function onCmpTopicChange() {
  const idx = document.getElementById('cmpTopicSelect').value;
  const checksDiv = document.getElementById('cmpAuthorChecks');
  const resultDiv = document.getElementById('cmpResultTable');
  resultDiv.innerHTML = '';
  if (idx === '') { checksDiv.innerHTML = ''; return; }
  const group = masalaComparisons[parseInt(idx, 10)];
  let html = '';
  group.entries.forEach((entry, i) => {
    const book = allBooks.find(b => b.id === entry.bookId);
    if (!book) return;
    const authorName = allAuthors[book.author_id] || '';
    html += `<label><input type="checkbox" checked data-cmp-entry="${i}"> ${escapeHtml(authorName)}</label>`;
  });
  checksDiv.innerHTML = html;
  checksDiv.dataset.groupIdx = idx;
  renderCmpResultTable();
  checksDiv.querySelectorAll('input[type=checkbox]').forEach(c => c.addEventListener('change', renderCmpResultTable));
}

function renderCmpResultTable() {
  const checksDiv = document.getElementById('cmpAuthorChecks');
  const resultDiv = document.getElementById('cmpResultTable');
  const groupIdx = checksDiv.dataset.groupIdx;
  if (groupIdx === undefined) return;
  const group = masalaComparisons[parseInt(groupIdx, 10)];
  let html = '';
  group.entries.forEach((entry, i) => {
    const checkbox = checksDiv.querySelector(`input[data-cmp-entry="${i}"]`);
    if (!checkbox || !checkbox.checked) return;
    const book = allBooks.find(b => b.id === entry.bookId);
    if (!book) return;
    const authorName = allAuthors[book.author_id] || '';
    const text = getMasalaTextFromBook(entry.bookId, entry.masalaNum);
    html += `<div class="cmp-card">
      <div class="cmp-author">${escapeHtml(authorName)} — ${escapeHtml(book.name)}</div>
      <div class="cmp-text">${text ? escapeHtml(text) : 'تعذّر إيجاد نص المسألة'}</div>
      <span class="cmp-goto" onclick="goToMasalaFromAccordion(${entry.bookId}, '${entry.masalaNum}')">عرض المسألة كاملة ‹</span>
    </div>`;
  });
  resultDiv.innerHTML = html || '<div class="cmp-empty">اختر مرجعاً واحداً على الأقل</div>';
}

// ---------- UTIL ----------
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

window.addEventListener('DOMContentLoaded', init);
