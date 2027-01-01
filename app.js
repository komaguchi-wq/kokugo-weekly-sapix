/* ===== SapiX 国語（デイリーサピックス / Weekly SapiX 読解 / 知識の総完成 / 漢字特訓 / 志望校別特訓）=====
 * UIは理科v2/社会v2のwsm方式（デイリーサポート方式）に統一:
 *   単元カード → 即・問題ページ（問題/解答タブ + 常時表示の正誤表 + 印刷）
 * ○×は複数回記録（2026-09-06〜・理科v2と同仕様）:
 *   localStorage kokugo-ws-grade:<id> = {小問キー: {a:回答回数, c:正解回数}} + GAS同期。
 *   旧1回記録の 'o'/'x' は {a:1,c:1}/{a:1,c:0} として読み替え（後方互換）。
 *   タップ=仮選択（再タップで取消・10秒放置か画面遷移で1回分として確定）。
 *   モードバーで正答率50%未満（解答済みのみ）/50%未満＆未解答/66%未満/未解答に絞り込み（対象外の小問は薄く表示）。 */
'use strict';

const state = {
  units: [],        // units.json
  unitCache: {},    // id -> unit.json
  category: null,   // 現在のカテゴリ
  current: null,    // 現在表示中の unit.json
  showingAnswer: false,
  showingKaisetsu: false,   // ★2026-09-20 解説タブ（問題／解答／解説）。解説中は showingAnswer も true
  deepLinked: false, // ?cat= で国語トップから直接カテゴリを開いた（←は国語トップへ戻す）
};

const GOOD_RATE = 0.5;      // 単元カードの緑=正答率50%以上（全アプリ共通）
const IDLE_TIMEOUT = 10000; // 仮選択を確定するまでの放置時間(ms)

const KOKUGO_TOP_URL = 'https://komaguchi-wq.github.io/kokugo/';

const $ = (sel) => document.querySelector(sel);

// ---- カテゴリ定義（units.json のフィールドから振り分け）----
// bulk: 単元一覧に一括モードバー（全単元の正答率フィルタ＋対象のある単元だけ一括印刷）を出す
const CATEGORIES = [
  { id: 'daily',  name: 'デイリーサピックス', icon: '📚',
    match: (u) => u.category === 'daily-knowledge' },
  { id: 'weekly', name: 'Weekly SapiX 読解', icon: '📖',
    match: (u) => u.category === 'reading' && !String(u.week).startsWith('志望校別特訓') },
  { id: 'weekly-k', name: 'Weekly SapiX 知識の総完成', icon: '✍️', bulk: true,
    match: (u) => u.category === 'knowledge' && !String(u.week).startsWith('志望校別特訓') },
  { id: 'kanji',  name: '漢字特訓', icon: '🌻', bulk: true,
    match: (u) => u.category === 'kanji-tokkun' },
  // 漢字の要（マスターブック）: 1ページ=1単元・セクション(week)ごとにグループ表示＋一括モードバー
  { id: 'kaname', name: '漢字の要', icon: '📕', bulk: true, grouped: true,
    match: (u) => u.category === 'kanji-kaname' },
  // 言葉ナビ（上巻・下巻）: 漢字の要と同じ別紙式（1ページ=1単元・巻/章ごとにグループ・一括モードバー・解き直し）
  { id: 'kotoba', name: '言葉ナビ', icon: '📗', bulk: true, grouped: true,
    // ★2026-12-26 ユーザー要望: 実践問題編（上巻13＋下巻42単元）は一覧に出さない＝章の ○／✕／未 の合計にも入れない
    //   （実践問題が終わらないと章が全部うまらないのをやめる）。単元と正誤の記録は残してある（戻すときはこの条件を外すだけ）。
    match: (u) => u.category === 'kotoba-navi' && !/^実践問題/.test(String(u.title)) },
  // 広尾の語彙（国語 大問二の形・自作プリント）: 1回=1単元・和語／慣用句／四字熟語ごとにグループ・対象は赤枠
  { id: 'hiroo', name: '広尾の語彙', icon: '🏫', bulk: true, grouped: true, pick: true, unknown: true, noun: '回',   // pick: 言葉ナビと同じ「選んで印刷」（問題・解答・解説）。解き直しシートは無し
    match: (u) => u.category === 'hiroo-goi' },
  // 入試注目文章（2027年度・新刊の文章＋設問＋解答解説の小冊子）: 1文章=1単元（2026-11-28〜・scripts/process_nyushi_chumoku.py）
  { id: 'chumoku', name: '入試注目文章', icon: '📰',
    match: (u) => u.category === 'nyushi-chumoku' },
  { id: 'ss', name: 'SS特訓', icon: '🎯',
    match: (u) => u.category === 'ss-tokkun' },
  { id: 'shibo',  name: '志望校別特訓', icon: '🔥',
    match: (u) => String(u.week).startsWith('志望校別特訓') },
];

function unitsOf(cat) { return state.units.filter(cat.match); }
// 「選んで印刷」バーを出すカテゴリ（漢字の要・言葉ナビ＝解き直しシートつき／広尾の語彙＝pick だけ）
function pickCat(cat) { return !!(cat && (REVIEW_CFG[cat.id] || cat.pick)); }

// ---- 画像パス解決 ----
// unit.json に imageBase（絶対URL）がある単元は画像を別repo（kokugo-weekly-sapix-images-01 等）から読む。
// ローカルQA用に ?imgbase=http://localhost:8818/ で上書きできる。
const IMG_BASE_OVERRIDE = new URLSearchParams(location.search).get('imgbase');
function imgURL(unit, path) {
  if (!path || /^https?:/.test(path)) return path;
  const base = unit && unit.imageBase ? (IMG_BASE_OVERRIDE || unit.imageBase) : '';
  return base + path;
}

// ---- 画面切り替え ----
// ==============================
// 戻るボタンで前の画面へ戻るとき、離れたときのスクロール位置に復元する
// （display:none になった要素はスクロール位置が 0 に戻るため、離れる直前に覚えておく。
//   一覧から単元を開くなど「進む」ときは従来どおり最上部から）
// ==============================
const _screenScrollMemo = {};
function _rememberScreenScroll(screenEl) {
  if (!screenEl) return;
  const memo = [];
  if (window.scrollY > 0) memo.push({ win: true, top: window.scrollY });
  if (screenEl.scrollTop > 0) memo.push({ path: [], top: screenEl.scrollTop });
  screenEl.querySelectorAll('*').forEach(el => {
    if (el.scrollTop > 0) {
      const path = [];
      for (let n = el; n !== screenEl; n = n.parentElement) path.unshift(Array.prototype.indexOf.call(n.parentElement.children, n));
      memo.push({ path, top: el.scrollTop });
    }
  });
  _screenScrollMemo[screenEl.id] = memo;
}
function _restoreScreenScroll(screenEl) {
  const memo = screenEl && _screenScrollMemo[screenEl.id];
  if (!memo || !memo.length) return;
  const apply = () => memo.forEach(m => {
    if (m.win) { window.scrollTo(0, m.top); return; }
    let el = screenEl;
    for (const i of m.path) el = el && el.children[i];
    if (el) el.scrollTop = m.top;
  });
  apply();
  requestAnimationFrame(apply);   // 画像の読み込みなどで高さが後から伸びた場合の再適用
}

function _resetScreenScroll(screenEl) {
  // 「進む」ときは最上部から（Chrome は display:none でもスクロール位置を保つため明示的に戻す）
  window.scrollTo(0, 0);
  if (!screenEl) return;
  screenEl.scrollTop = 0;
  screenEl.querySelectorAll('*').forEach(el => { if (el.scrollTop > 0) el.scrollTop = 0; });
}

function showScreen(id, restoreScroll) {
  const _prevScreen = document.querySelector('.screen.active');
  _rememberScreenScroll(_prevScreen);
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  if (restoreScroll) _restoreScreenScroll(document.getElementById(id));
  else if (_prevScreen !== document.getElementById(id)) _resetScreenScroll(document.getElementById(id));
}

// ---- 初期化 ----
async function init() {
  // 一覧の戻る・印刷は、全単元の読み込み（下の await）を待たずに押せるよう先に登録する
  $('#btn-back-unknown').addEventListener('click', () => { renderUnits(); showScreen('screen-units', true); });
  $('#unk-print-btn').addEventListener('click', printUnknown);
  try {
    const res = await fetch('units.json', { cache: 'no-store' });
    state.units = await res.json();
    // 国語トップからのカテゴリ直リンク（?cat=daily|weekly|kanji|shibo）
    const deepCat = new URLSearchParams(location.search).get('cat');
    const cat = deepCat && CATEGORIES.find((c) => c.id === deepCat);
    if (cat && unitsOf(cat).length) {
      state.deepLinked = true;
      openCategory(cat);
      if (cat.unknown && new URLSearchParams(location.search).get('list') === 'unknown') openUnknown();   // ?cat=hiroo&list=unknown
    }
    renderCategories();
    // 単元カードの正誤棒グラフ用に unit.json（小問ラベル）を先読み → 読めたら描き直し
    await Promise.all(state.units.map(async (u) => {
      if (state.unitCache[u.id]) return;
      try {
        const r = await fetch(`units/${u.id}/unit.json`, { cache: 'no-store' });
        state.unitCache[u.id] = await r.json();
      } catch (e) {}
    }));
    renderCategories();
    if (state.category) renderUnits();
  } catch (e) {
    $('#category-list').innerHTML = '<p class="loading">単元の読み込みに失敗しました。</p>';
    console.error(e);
  }
  $('#btn-back-categories').addEventListener('click', () => {
    if (state.deepLinked) { location.href = KOKUGO_TOP_URL; return; }  // 直リンク時は国語トップへ
    renderCategories();
    showScreen('screen-categories', true);
  });
  $('#btn-back-units').addEventListener('click', () => {
    commitGrades();   // 仮選択を確定してから戻る
    state.current = null;
    renderUnits();
    showScreen('screen-units', true);
  });
  document.querySelectorAll('#wsm-modebar [data-wsm-mode]').forEach((btn) =>
    btn.addEventListener('click', () => setWsFilter(btn.dataset.wsmMode)));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') commitGrades();
  });
  $('#wsm-print-btn').addEventListener('click', printCurrentTab);
  $('#wsm-tab-q').addEventListener('click', () => setTab(false));
  $('#wsm-tab-a').addEventListener('click', () => setTab(true));
  const tk = document.getElementById('wsm-tab-k');
  if (tk) tk.addEventListener('click', setTabKaisetsu);
  $('#wsm-table-toggle').addEventListener('click', toggleWsmTableHeight);
  initWsmDivider();
  attachPinchZoom('wsm-pages', '#wsm-pages-inner', 'container', 0.5, 2);   // ページは50%〜200%
  // ○×採点のクラウド同期（表示中の画面に応じて再描画）
  gradeSyncInit(() => {
    if (state.current) { renderGradeTable(); updateModeBar(); }
    else if (state.category) renderUnits();
    else renderCategories();
  });
}

// ---- 正誤の複数回記録 ----
// 保存値は {a:回答回数, c:正解回数}。旧1回記録 'o'/'x' は読み替えで後方互換。
function gradeStat(grades, key) {
  const v = grades[key];
  if (!v) return { a: 0, c: 0 };
  if (v === 'o') return { a: 1, c: 1 };
  if (v === 'x') return { a: 1, c: 0 };
  return { a: v.a || 0, c: v.c || 0 };
}

let pendingGrades = {};   // key -> 'o'|'x'（仮選択。確定前）
let gradeIdleTimer = null;

function markGrade(key, v) {
  if (pendingGrades[key] === v) delete pendingGrades[key];  // 同じボタン再タップで仮選択取消
  else pendingGrades[key] = v;
  renderGradeTable();
  if (gradeIdleTimer) clearTimeout(gradeIdleTimer);
  if (Object.keys(pendingGrades).length) gradeIdleTimer = setTimeout(commitGrades, IDLE_TIMEOUT);
}

// 解き直しシート（reviewItems あり）は各キーが元単元の小問を指す → 読みは仮想の正誤表・書きは元単元へ
function gradesFor(unit) {
  if (!unit.reviewItems) return loadGrades(unit.id);
  const out = {};
  const cache = {};
  for (const k in unit.reviewItems) {
    const it = unit.reviewItems[k];
    if (!cache[it.unitId]) cache[it.unitId] = loadGrades(it.unitId);
    const v = cache[it.unitId][it.key];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function commitGrades() {
  if (gradeIdleTimer) { clearTimeout(gradeIdleTimer); gradeIdleTimer = null; }
  const keys = Object.keys(pendingGrades);
  if (!keys.length || !state.current) { pendingGrades = {}; return; }
  const u = state.current;
  if (u.reviewItems) {
    // ★解き直しの○×は元のページの該当問題に記録する
    const byUnit = {};
    for (const k of keys) {
      const it = u.reviewItems[k];
      if (!it) continue;
      (byUnit[it.unitId] || (byUnit[it.unitId] = [])).push([it.key, pendingGrades[k]]);
    }
    for (const uid in byUnit) {
      const g = loadGrades(uid);
      for (const [key, v] of byUnit[uid]) {
        const st = gradeStat(g, key);
        g[key] = { a: st.a + 1, c: st.c + (v === 'o' ? 1 : 0) };
      }
      saveGrades(uid, g);
    }
    if (u.randRef) randMarkDone(u.randRef);
  } else {
    const g = loadGrades(u.id);
    for (const k of keys) {
      const st = gradeStat(g, k);
      g[k] = { a: st.a + 1, c: st.c + (pendingGrades[k] === 'o' ? 1 : 0) };
    }
    saveGrades(u.id, g);
  }
  pendingGrades = {};
  if (document.querySelector('#screen-unit.active')) { renderGradeTable(); updateModeBar(); }
}

// ---- 正答率フィルタ（モードバー。理科v2と同仕様）----
// ★2026-09-06 モード再編: below50/below67=解答済みのみ（未解答を除外）、
//   below50u=50%未満＋未解答（従来の below50 相当）。below99(80%未満)は廃止
let wsmFilter = 'all';
const WSM_MODE_SHORT = {
  all: '全ての問題', below50: '正答率50%未満', below50u: '50%未満＆未解答',
  below67: '正答率66%未満', unanswered: '未解答問題',
};
function keyMatchesMode(grades, key, mode) {
  const st = gradeStat(grades, key);
  const pct = st.a ? st.c / st.a * 100 : null;
  if (mode === 'unanswered') return st.a === 0;
  if (mode === 'below50') return pct !== null && pct < 50;
  if (mode === 'below50u') return pct === null || pct < 50;
  if (mode === 'below67') return pct !== null && pct < 66;
  return true; // all
}
function setWsFilter(mode) {
  commitGrades();
  wsmFilter = mode;
  renderGradeTable();
  updateModeBar();
  if (state.current && state.current.cellRects) renderPages();   // 対象マスの赤枠を更新
  else applyKaisetsuFilterMarks();   // 解説タブの対象/対象外の印（renderPages 経由なら load 時に付く）
}
function updateModeBar() {
  const u = state.current;
  if (!u) return;
  const grades = gradesFor(u);
  const keys = questionKeys(u);
  document.querySelectorAll('#wsm-modebar [data-wsm-mode]').forEach((btn) => {
    const m = btn.dataset.wsmMode;
    const n = keys.filter((k) => keyMatchesMode(grades, k, m)).length;
    btn.textContent = `${WSM_MODE_SHORT[m]} (${n})`;
    btn.classList.toggle('active', m === wsmFilter);
    btn.disabled = n === 0 && m !== 'all';
  });
}

// ---- 一括カテゴリ（漢字特訓/知識の総完成）: 正答率フィルタの対象小問 ----
function targetKeys(unit, mode) {
  if (mode === 'all') return [];
  const grades = gradesFor(unit);
  return questionKeys(unit).filter((k) => keyMatchesMode(grades, k, mode));
}

// 合成ページ(qp_1)の解答らんセルに赤枠オーバーレイ（unit.cellRects = 0〜1割合座標）
function kanjiMarksHTML(unit, mode) {
  if (!unit.cellRects || mode === 'all') return '';
  return targetKeys(unit, mode).map((k) => {
    const r = unit.cellRects[k];
    if (!r) return '';
    return `<div class="kanji-mark" style="left:${(r[0] * 100).toFixed(2)}%;top:${(r[1] * 100).toFixed(2)}%;` +
           `width:${((r[2] - r[0]) * 100).toFixed(2)}%;height:${((r[3] - r[1]) * 100).toFixed(2)}%"></div>`;
  }).join('');
}

// 印刷用: 合成ページに赤枠を焼き込む（枠線は画像幅比例・最低8px = 全アプリ共通ルール）
function drawKanjiSheet(img, unit, keys) {
  const cc = document.createElement('canvas');
  cc.width = img.width; cc.height = img.height;
  const ctx = cc.getContext('2d');
  ctx.drawImage(img, 0, 0);
  ctx.strokeStyle = '#ff3b30';
  ctx.lineWidth = Math.max(8, img.width * 0.004);
  for (const k of keys) {
    const r = unit.cellRects[k];
    if (!r) continue;
    ctx.strokeRect(r[0] * img.width, r[1] * img.height,
                   (r[2] - r[0]) * img.width, (r[3] - r[1]) * img.height);
  }
  return cc.toDataURL('image/jpeg', 0.92);
}

// ---- 小問キー（グループあり: head+label / なし: label）----
function questionGroups(unit) {
  if (unit.questionGroups && unit.questionGroups.length) return unit.questionGroups;
  return [{ head: '', labels: unit.questions || [] }];
}
function questionKeys(unit) {
  const out = [];
  questionGroups(unit).forEach((g) => g.labels.forEach((l) => out.push(g.head ? g.head + l : l)));
  return out;
}

// ---- 単元カードの正誤棒グラフ（全アプリ共通デザイン。緑=正答率50%以上/黄=未満/灰=未） ----
function unitBarStats(u) {
  const unit = state.unitCache[u.id];
  const keys = unit ? questionKeys(unit) : [];
  const grades = loadGrades(u.id);
  let attempted = 0, good = 0;
  for (const k of keys) {
    const st = gradeStat(grades, k);
    if (st.a > 0) { attempted++; if (st.c / st.a >= GOOD_RATE) good++; }
  }
  return { total: keys.length, attempted, good, low: attempted - good, unanswered: keys.length - attempted };
}
function unitBarBlock(st) {
  if (!(st.total > 0)) return '';
  const pct = (n) => (n / st.total * 100);
  const donePct = Math.round(st.attempted / st.total * 100);
  return `
      <div class="unit-card-bar" title="緑=正答率50%以上 / 黄=50%未満 / 灰=未回答">
        <div class="unit-card-bar-good" style="width:${pct(st.good)}%"></div>
        <div class="unit-card-bar-low" style="width:${pct(st.low)}%"></div>
      </div>
      <div class="unit-card-legend">
        <span class="lg-good">○ ${st.good}</span>
        <span class="lg-low">✕ ${st.low}</span>
        <span class="lg-none">未 ${st.unanswered}</span>
      </div>`;
}
function unitStatsBlock(st) {
  if (!(st.total > 0)) return '';
  const donePct = Math.round(st.attempted / st.total * 100);
  return `
      <div class="unit-card-stats">
        <div class="unit-card-accuracy">${donePct}%</div>
        <div class="unit-card-detail">完了 ${st.attempted}/${st.total}</div>
      </div>`;
}

// ---- カテゴリ一覧 ----
function renderCategories() {
  const list = $('#category-list');
  list.innerHTML = '';
  CATEGORIES.forEach((cat) => {
    const units = unitsOf(cat);
    if (!units.length) return;
    const card = document.createElement('div');
    card.className = 'unit-card';
    card.innerHTML = `
      <div class="unit-card-info">
        <div class="unit-card-title">${cat.icon} ${cat.name}</div>
        <div class="unit-card-subtitle">${units.length}単元</div>
      </div>`;
    card.addEventListener('click', () => openCategory(cat));
    list.appendChild(card);
  });
}

function openCategory(cat) {
  state.category = cat;
  if (cat.unknown && !unkData) unkLoad().then(() => { if (state.category === cat) renderUnits(); }).catch(() => {});
  $('#units-header-title').textContent = `${cat.icon} ${cat.name}`;
  renderUnits();
  showScreen('screen-units');
}

// ---- 単元一覧（週ごとにグループ。デイリーサピックスはフラット） ----
function unitIcon(u) {
  if (u.category === 'daily-knowledge') return '📚';
  if (u.category === 'kanji-tokkun') return '🌻';
  if (u.category === 'kanji-kaname') return '📕';
  if (u.category === 'kotoba-navi') return '📗';
  if (u.category === 'ss-tokkun') return '🎯';
  if (u.category === 'hiroo-goi') return '🏫';
  if (u.category === 'nyushi-chumoku') return '📰';
  return u.category === 'knowledge' ? '✍️' : '📖';
}
function unitTag(u) {
  if (u.category === 'daily-knowledge') return '知識の学習・コトノハ・漢字の要';
  if (u.category === 'kanji-tokkun') return '漢字20問';
  if (u.category === 'kanji-kaname') return u.tag || '漢字の要';
  if (u.category === 'kotoba-navi') return u.tag || '言葉ナビ';
  if (u.category === 'ss-tokkun') return u.tag || 'SS特訓';
  if (u.category === 'hiroo-goi') return u.tag || '広尾の語彙';
  if (u.category === 'nyushi-chumoku') return u.tag || '入試注目文章';
  return u.category === 'knowledge' ? '知識の総完成' : '読解';
}

// ---- グループの開閉状態（漢字の要/言葉ナビ）。端末ごとの表示の記憶だけ（正誤データとは無関係） ----
let grpKeys = [];            // 直近の描画での「見出し index → グループのキー」
const _grpOpen = {};
function groupOpenSet(cat) {
  if (_grpOpen[cat.id]) return _grpOpen[cat.id];
  let arr = [];
  try { arr = JSON.parse(localStorage.getItem('kokugo-ws-grp-open-' + cat.id) || '[]'); } catch (e) { arr = []; }
  return (_grpOpen[cat.id] = new Set(Array.isArray(arr) ? arr : []));
}
function saveGroupOpenSet(cat, set) {
  try { localStorage.setItem('kokugo-ws-grp-open-' + cat.id, JSON.stringify([...set])); } catch (e) { /* 保存できなくても表示は動く */ }
}

function renderUnits() {
  const cat = state.category;
  if (!cat) return;
  const list = $('#unit-list');
  const units = unitsOf(cat);
  const cardHTML = (u) => {
    const st = unitBarStats(u);
    return `
      <div class="unit-card unit-card-color ${u.category}" data-id="${u.id}">
        <span class="unit-icon">${unitIcon(u)}</span>
        <div class="unit-card-info">
          <div class="unit-card-title">${u.title}</div>
          <div class="unit-card-subtitle">${unitTag(u)}</div>${unitBarBlock(st)}
        </div>${unitStatsBlock(st)}
      </div>`;
  };
  let html = '';
  if (cat.bulk) {
    // 一括モードバー（全単元の対象問題の確認と、対象のある単元だけの一括印刷）
    const bf = bulkFilterOf(cat);
    const sheetCat = pickCat(cat);                                // 別紙式（漢字の要/言葉ナビ）＋広尾の語彙
    const hasReview = !!REVIEW_CFG[cat.id];                       // 解き直しシートがあるカテゴリ
    const noun = cat.noun || (cat.id === 'kanji' ? '回' : sheetCat ? 'ページ' : '単元');
    const framed = cat.id === 'kanji' || sheetCat;   // 対象マスに赤枠（cellRectsあり）
    const bulkTargets = (u) => {
      const unit = state.unitCache[u.id];
      return unit ? targetKeys(unit, bf) : [];
    };
    const bulkCount = (m) => units.filter((u) => {
      const unit = state.unitCache[u.id];
      if (!unit) return false;
      return m === 'all' || targetKeys(unit, m).length > 0;
    }).length;
    html = `<div class="wsm-modebar kanji-bulkbar">` +
      ['all', 'below50', 'below50u', 'below67', 'unanswered'].map((m) =>
        `<button class="wsm-mode-btn ${m === bf ? 'active' : ''}" data-kb-mode="${m}">` +
        `${WSM_MODE_SHORT[m]} (${bulkCount(m)}${noun})</button>`).join('') +
      `</div>
      <div class="kanji-bulk-actions">
        <span class="kanji-bulk-hint">${bf === 'all'
          ? (sheetCat ? `下の「${noun}を選んで印刷」で問題・解答・解説を印刷。モードを選ぶと対象問題をしぼりこめます` : `${noun}を選ぶか、モードを選んで対象問題をしぼりこめます`)
          : `各${noun}の「対象」が印刷対象${framed ? '（赤枠つき）' : ''}。対象0問の${noun}は印刷されません${hasReview ? `。解き直しシートは${(pickOf(cat).on && pickOf(cat).sel.size) ? '選択中の' : ''}${noun}の対象を1枚に数${noun}ぶんまとめて` : ''}`}</span>
        <span class="kanji-bulk-btns">
          ${sheetCat ? '' : `<button class="btn-bulk-print" data-bulk-print="q">🖨 問題を印刷（${bf === 'all'
            ? `全${units.length}${noun}` : `${bulkCount(bf)}${noun}`}）</button>
          <button class="btn-bulk-print btn-bulk-print-a" data-bulk-print="a">🖨 解答を印刷（${bf === 'all'
            ? `全${units.length}${noun}` : `${bulkCount(bf)}${noun}`}）</button>`}
          ${hasReview && bf !== 'all' ? `<button class="btn-bulk-print btn-review" data-review="1"${reviewItemsFor(cat, bf).length ? '' : ' hidden'}>${reviewBtnLabel(cat, bf)}</button>` : ''}
        </span>
      </div>`;
    const pk = sheetCat ? pickOf(cat) : null;
    if (sheetCat) html += pickBarHTML(cat, pk, noun);
    if (RAND_CFG[cat.id]) html += randBarHTML(cat);
    if (cat.unknown) html += unkBarHTML();
    const bulkCard0 = (u) => {
      if (!pk || !pk.on) return bulkCard(u);
      const on = pk.sel.has(u.id);
      return bulkCard(u).replace('class="unit-card ', `class="unit-card pick-mode${on ? ' picked' : ''} `)
        .replace('<span class="unit-icon">', `<span class="pick-check">${on ? '✓' : ''}</span><span class="unit-icon">`);
    };
    const bulkCard = (u) => {
      if (bf === 'all') return cardHTML(u);
      const t = bulkTargets(u);
      const info = t.length
        ? `<div class="kanji-targets">対象: ${t.join(' ')}（${t.length}問）</div>`
        : u.view ? `<div class="kanji-targets kanji-targets-none">閲覧用（○×なし・印刷されません）</div>`
        : `<div class="kanji-targets kanji-targets-none">対象なし（印刷されません）</div>`;
      return cardHTML(u).replace(/(<div class="unit-card-subtitle">[^<]*<\/div>)/, `$1${info}`);
    };
    if (cat.grouped) {
      // ★2026-09-30 ユーザー要望: 一覧が縦に長すぎるので、グループ（章／セクション）を折りたたみにして、
      //   見出しにそのグループ全体の ○／✕／未 の合計と棒グラフを出す。開閉は端末ごとに記憶（localStorage・表示の都合だけ）。
      //   第1階層 = week（漢字の要=セクション／言葉ナビ=巻・章）。章の中に複数の小分類（タイトルの番号前）があれば第2階層。
      const groups = [];
      for (const u of units) {
        let g = groups[groups.length - 1];
        if (!g || g.week !== u.week) { g = groups.find((x) => x.week === u.week); }
        if (!g) { g = { week: u.week, units: [], subs: [] }; groups.push(g); }
        g.units.push(u);
        const m = String(u.title).match(/^(.*) (\d+)$/);
        const name = m ? m[1] : u.title;
        let sb = g.subs[g.subs.length - 1];
        if (!sb || sb.name !== name) { sb = { name, units: [] }; g.subs.push(sb); }
        sb.units.push(u);
      }
      const openSet = groupOpenSet(cat);
      grpKeys = [];
      const sumStats = (us) => us.reduce((a, u) => {
        const st = unitBarStats(u);
        a.total += st.total; a.good += st.good; a.low += st.low; a.unanswered += st.unanswered; return a;
      }, { total: 0, good: 0, low: 0, unanswered: 0 });
      const tgtInfo = (us) => {
        if (bf === 'all') return '';
        let nu = 0, nq = 0;
        for (const u of us) { const t = bulkTargets(u).length; if (t) { nu++; nq += t; } }
        return `<span class="grp-target${nu ? '' : ' none'}">対象 ${nu}${noun}・${nq}問</span>`;
      };
      const grpSection = (key, name, us, lvl, bodyHTML) => {
        const idx = grpKeys.push(key) - 1;
        const st = sumStats(us);
        const pct = (n) => (st.total ? n / st.total * 100 : 0);
        const pickN = pk && pk.on ? us.filter((u) => pk.sel.has(u.id)).length : 0;
        return `<section class="week-group grp${openSet.has(key) ? '' : ' collapsed'}">
          <div class="grp-head grp-lv${lvl}" data-grp-toggle="${idx}">
            <div class="grp-row">
              <span class="grp-caret">▸</span><span class="grp-name">${name}</span>
              <span class="grp-count">${us.length}${noun}</span>${tgtInfo(us)}${pickN ? `<span class="grp-picked">✓ ${pickN}</span>` : ''}
              ${st.total ? `<span class="grp-totals"><span class="lg-good">○ ${st.good}</span><span class="lg-low">✕ ${st.low}</span><span class="lg-none">未 ${st.unanswered}</span></span>` : '<span class="grp-totals"><span class="lg-none">閲覧用</span></span>'}
            </div>
            ${st.total ? `<div class="unit-card-bar grp-bar" title="緑=正答率50%以上 / 黄=50%未満 / 灰=未回答">
              <div class="unit-card-bar-good" style="width:${pct(st.good)}%"></div>
              <div class="unit-card-bar-low" style="width:${pct(st.low)}%"></div></div>` : ''}
          </div>
          <div class="grp-body">${bodyHTML}</div></section>`;
      };
      const chapterOf = (u) => {   // 漢字の要だけ: 書籍の章（ページ番号で判定）を小見出しにする
        if (cat.id !== 'kaname') return '';
        const pg = +String(u.id).replace(/\D/g, '');
        return pg < 95 ? '第1章' : pg < 165 ? '第2章' : '第3章';
      };
      let lastCh = '';
      html += groups.map((g) => {
        const ch = chapterOf(g.units[0]);
        const chHTML = ch && ch !== lastCh ? `<div class="grp-chapter">${ch}</div>` : '';
        lastCh = ch || lastCh;
        const body = g.subs.length > 1
          ? g.subs.map((sb, k) => grpSection(`${g.week}｜${sb.name}#${k}`, sb.name, sb.units, 2, sb.units.map(bulkCard0).join(''))).join('')
          : g.units.map(bulkCard0).join('');
        return chHTML + grpSection(g.week, g.week, g.units, 1, body);
      }).join('');
    } else {
      html += units.map(bulkCard0).join('');
    }
  } else if (cat.id === 'daily') {
    html = units.map(cardHTML).join('');
  } else {
    const groups = {};
    for (const u of units) (groups[u.week] || (groups[u.week] = [])).push(u);
    // 若い週を上に（他アプリと同じ昇順）。★数字は数として比べる（文字の順だと「第10回」が「第1回」より前に来る＝2026-11-29 SS特訓 第10回で発覚）。
    //   数字以外の部分は今までどおり文字コード順（ほかのカテゴリの並びは変わらない）。
    const natKey = (w) => w.split(/(\d+)/).map((t, i) => (i % 2 ? Number(t) : t));
    const natCmp = (a, b) => {
      const x = natKey(a), y = natKey(b);
      for (let i = 0; i < Math.max(x.length, y.length); i++) {
        if (x[i] === undefined) return -1;
        if (y[i] === undefined) return 1;
        if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
      }
      return 0;
    };
    // ★2026-12-30 冬期講習（week「冬期講習 第N回」）は後期の回のあとに並べる（文字コード順だと「冬」が「第」より前に来る）。
    //   ★2026-12-30b 正月特訓（week「正月特訓 第N回」）は冬期講習のさらにあと。
    const lateRank = (w) => (/^正月/.test(w) ? 2 : /^冬期/.test(w) ? 1 : 0);
    const weeks = Object.keys(groups).sort((a, b) => (lateRank(a) - lateRank(b)) || natCmp(a, b));
    for (const w of weeks) {
      const head = w.replace(/^志望校別特訓\s*/, '');  // カテゴリ名の重複を省く
      html += `<section class="week-group"><h3 class="week-head">${head}</h3>` +
        groups[w].map(cardHTML).join('') + '</section>';
    }
  }
  list.innerHTML = html || '<p class="loading">まだ単元がありません。</p>';
  list.querySelectorAll('.unit-card[data-id]').forEach((c) =>
    c.addEventListener('click', () => {
      const pk = pickCat(cat) ? pickOf(cat) : null;
      if (pk && pk.on) { togglePick(cat, c); return; }   // 選んで印刷モード中はタップで選択
      openUnit(c.dataset.id);
    }));
  bindPickBar(cat, list);
  if (RAND_CFG[cat.id]) bindRandBar(cat, list);
  if (cat.unknown) list.querySelectorAll('[data-unk-open]').forEach((b) => b.addEventListener('click', openUnknown));
  list.querySelectorAll('[data-grp-toggle]').forEach((h) =>
    h.addEventListener('click', () => {
      const key = grpKeys[+h.dataset.grpToggle];
      const sec = h.parentElement;
      const open = sec.classList.toggle('collapsed') === false;
      const set = groupOpenSet(cat);
      if (open) set.add(key); else set.delete(key);
      saveGroupOpenSet(cat, set);
    }));
  list.querySelectorAll('[data-kb-mode]').forEach((btn) =>
    btn.addEventListener('click', () => { bulkFilters[cat.id] = btn.dataset.kbMode; renderUnits(); }));
  list.querySelectorAll('[data-bulk-print]').forEach((btn) =>
    btn.addEventListener('click', () => bulkPrint(btn.dataset.bulkPrint)));
  list.querySelectorAll('[data-review]').forEach((btn) =>
    btn.addEventListener('click', () => openReview(cat, bulkFilterOf(cat), btn)));
}

// ---- 知らなかった言葉（広尾の語彙「文脈で選ぶ」）2026-12-17 ----
// 解いた用紙で選択肢にマーカーが引いてあった言葉を集めた一覧（正誤とは別）。
// データ unknown_words.json は scripts/kakomon/unknown_words.py が作る（用紙を読み取るたびに作り直す）。○×・同期には触らない。
let unkData = null, _unkP = null;
const unkUI = { sort: 'no', range: 'all', hide: false };
const _unkShown = new Set();   // 意味をかくしているとき、タップで見せた言葉
function unkLoad() {
  if (unkData) return Promise.resolve(unkData);
  return _unkP || (_unkP = fetch('unknown_words.json', { cache: 'no-store' })
    .then((r) => { if (!r.ok) throw new Error('unknown_words ' + r.status); return r.json(); })
    .then((j) => (unkData = j)).catch((e) => { _unkP = null; throw e; }));
}
function unkBarHTML() {
  const n = unkData ? `（${unkData.words.length}語）` : '';
  return `<div class="pick-bar unk-bar"><button class="btn-pick-toggle" data-unk-open="1">🖍 知らなかった言葉の一覧${n}</button></div>`;
}
const unkRangeOf = (no) => Math.floor((no - 1) / 10);          // 10回ごと
const unkRangeName = (r) => `${r * 10 + 1}〜${r * 10 + 10}回`;
const unkYomi = (w) => w.yomi || w.word;
function unkList() {
  const inR = (w) => unkUI.range === 'all' || w.at.some((a) => unkRangeOf(a[0]) === +unkUI.range);
  const ws = unkData.words.filter(inR);
  const first = (w) => { const a = w.at.find((x) => unkUI.range === 'all' || unkRangeOf(x[0]) === +unkUI.range); return a[0] * 100 + a[1]; };
  return ws.sort(unkUI.sort === 'kana' ? (a, b) => unkYomi(a).localeCompare(unkYomi(b), 'ja') : (a, b) => first(a) - first(b));
}
const unkAt = (w) => w.at.map((a) => `${a[0]}回 問${a[1]}`).join('・');
async function openUnknown() {
  try { await unkLoad(); } catch (e) { alert('一覧を読みこめませんでした。電波のあるところで、もう一度ひらいてね。'); return; }
  _unkShown.clear();
  renderUnknown();
  showScreen('screen-unknown');
}
function renderUnknown() {
  const ws = unkList();
  const ranges = [...new Set(unkData.words.flatMap((w) => w.at.map((a) => unkRangeOf(a[0]))))].sort((a, b) => a - b);
  const btn = (key, val, label) => `<button class="wsm-mode-btn ${String(unkUI[key]) === String(val) ? 'active' : ''}" data-unk="${key}:${val}">${label}</button>`;
  $('#unknown-list').innerHTML = `
    <div class="unk-tools">
      <div class="unk-row">${btn('range', 'all', 'ぜんぶの回')}${ranges.map((r) => btn('range', r, unkRangeName(r))).join('')}</div>
      <div class="unk-row">${btn('sort', 'no', '出た順')}${btn('sort', 'kana', 'あいうえお順')}<span class="unk-gap"></span>${btn('hide', false, '意味を見る')}${btn('hide', true, '意味をかくす')}</div>
      <div class="unk-note"><b>${ws.length}語</b>　文脈で選ぶで、マーカーを引いた言葉だよ。${unkUI.hide ? '意味を言ってから、タップして答え合わせしよう。印刷も意味が空らんになるよ。' : ''}</div>
    </div>
    <div class="unk-cards">${ws.map((w, i) => `
      <div class="unk-card${unkUI.hide && !_unkShown.has(w.id) ? ' unk-hide' : ''}" data-unk-id="${w.id}">
        <div class="unk-head"><span class="unk-no">${i + 1}</span><span class="unk-word">${w.word}</span>${w.yomi ? `<span class="unk-yomi">${w.yomi}</span>` : ''}<span class="unk-at${w.at.length > 1 ? ' many' : ''}">${unkAt(w)}</span></div>
        <div class="unk-mean"><span>${w.mean}</span></div>
        <div class="unk-ex">${w.ex[0]}</div>
      </div>`).join('')}</div>`;
  $('#unknown-list').querySelectorAll('[data-unk]').forEach((b) => b.addEventListener('click', () => {
    const [k, v] = b.dataset.unk.split(':');
    unkUI[k] = k === 'hide' ? v === 'true' : v;
    _unkShown.clear();
    renderUnknown();
  }));
  $('#unknown-list').querySelectorAll('[data-unk-id]').forEach((c) => c.addEventListener('click', () => {
    if (!unkUI.hide) return;
    const id = c.dataset.unkId;
    if (_unkShown.has(id)) _unkShown.delete(id); else _unkShown.add(id);
    c.classList.toggle('unk-hide', !_unkShown.has(id));
  }));
}
// 印刷（A4縦）。いまの画面の回・並び・「意味をかくす」をそのまま使う
function unkPrintHTML() {
  const ws = unkList();
  const name = unkUI.range === 'all' ? 'ぜんぶの回' : unkRangeName(+unkUI.range);
  return `<div class="kp unk-print"><div class="kp-title">知らなかった言葉（文脈で選ぶ・${name}・${ws.length}語）</div>
    <table><thead><tr><th class="c-no"></th><th class="c-word">言葉</th><th class="c-mean">意味</th><th class="c-ex">例文</th><th class="c-at">出た所</th></tr></thead>
    <tbody>${ws.map((w, i) => `<tr><td class="c-no">${i + 1}</td><td class="c-word"><b>${w.word}</b>${w.yomi ? `<span>${w.yomi}</span>` : ''}</td>` +
      `<td class="c-mean">${unkUI.hide ? '' : w.mean}</td><td class="c-ex">${w.ex[0]}</td><td class="c-at">${w.at.map((a) => `${a[0]}-${a[1]}`).join('<br>')}</td></tr>`).join('')}</tbody></table></div>`;
}
function printUnknown() {
  const body = document.getElementById('print-overlay-body');
  if (!body || !unkData) return;
  _resetPrintOverlay();
  body.innerHTML = unkPrintHTML();
  let style = document.getElementById('dynamic-print-page');
  if (!style) { style = document.createElement('style'); style.id = 'dynamic-print-page'; document.head.appendChild(style); }
  style.textContent = '@page { size: A4 portrait; margin: 10mm; }';
  requestAnimationFrame(() => { try { window.print(); } catch (e) { console.warn('print err', e); } });
}

// ---- 一括印刷（漢字特訓/知識の総完成。対象0問の単元はスキップ）----
// kind='q': cellRects のある単元（漢字特訓）は対象マスに赤枠を焼き込み、無い単元は問題ページをそのまま印刷。
// kind='a': 解答ページを印刷（print2up の単元＝漢字特訓は 解答+解いた原本 をB4横2upに合成、単元内の解答印刷と同じ）。
const bulkFilters = {};   // cat.id -> モードキー
function bulkFilterOf(cat) { return bulkFilters[cat.id] || 'all'; }
function plainSheet(img) {
  const cc = document.createElement('canvas');
  cc.width = img.width; cc.height = img.height;
  cc.getContext('2d').drawImage(img, 0, 0);
  return cc.toDataURL('image/jpeg', 0.92);
}
// 1単元ぶんの印刷シート（kind='q' 問題 / 'a' 解答）。keys=赤枠を焼き込む対象マス（空なら枠なし）
async function unitPrintSheets(unit, kind, keys) {
  const sheets = [];
  if (kind === 'a') {
    const it = await ittaiSheet(unit, keys);   // 漢字の要: 解答＝一体型（左=橙の答え・右=問題・対象に青丸）
    if (it) return [it];
    const imgs = [];
    for (const p of unit.answerPages || []) imgs.push(await loadImage(imgURL(unit, p.full)));
    if (unit.print2up) sheets.push(...build2upSheets(imgs));
    else imgs.forEach((img, i) => sheets.push(markBlackRed(plainSheet(img), isBlackRedPage(unit, unit.answerPages[i]))));
  } else if (unit.cellRects) {
    const img = await loadImage(imgURL(unit, unit.questionPages[0].full));
    sheets.push(drawKanjiSheet(img, unit, keys));
  } else {
    const imgs = [];
    for (const p of unit.questionPages || []) imgs.push(await loadImage(imgURL(unit, p.full)));
    // 単元内の印刷と同じ: print2up（言葉ナビ実践問題の見開き等）はB4横2面付け
    if (unit.print2up) sheets.push(...build2upSheets(imgs));
    else imgs.forEach((img) => sheets.push(plainSheet(img)));
  }
  return sheets;
}
async function bulkPrint(kind) {
  const cat = state.category;
  if (!cat || !cat.bulk) return;
  const bf = bulkFilterOf(cat);
  const sheets = [];
  for (const u of unitsOf(cat)) {
    const unit = state.unitCache[u.id];
    if (!unit) continue;
    const keys = targetKeys(unit, bf);
    if (bf !== 'all' && keys.length === 0) continue;   // 対象なしの単元は印刷しない
    try {
      sheets.push(...await unitPrintSheets(unit, kind, keys));
    } catch (e) { console.warn('bulk print load fail', u.id, e); }
  }
  if (!sheets.length) { alert('対象問題のある単元がありません'); return; }
  _openPrintOverlay(sheets);
}

// ---- 選んで印刷（漢字の要/言葉ナビ）----
//   セクション＋番号の範囲（例: 細部ミス 16〜20）やカードのタップでページを選び、
//   「問題（選んだ順＝本の順）→ 解答」を1回の印刷にまとめる。選択は画面内だけ（保存しない）。
const pickStates = {};   // cat.id -> { on, sel:Set<unitId>, sec }
function pickOf(cat) {
  return pickStates[cat.id] || (pickStates[cat.id] = { on: false, sel: new Set(), sec: 0 });
}
// セクション = week ＋ タイトルの番号前（言葉ナビは章の中に複数セクション）。番号はセクション内で 1〜
function pickSections(cat) {
  const secs = [];
  for (const u of unitsOf(cat)) {
    const m = String(u.title).match(/^(.*) (\d+)$/);
    const name = m ? m[1] : u.title, no = m ? +m[2] : 1;
    let s = secs[secs.length - 1];
    if (!s || s.week !== u.week || s.name !== name) {
      s = { week: u.week, name, units: [] };
      secs.push(s);
    }
    s.units.push({ no, id: u.id });
  }
  return secs;
}
function pickBarHTML(cat, pk, noun) {
  if (!pk.on) {
    return `<div class="pick-bar"><button class="btn-pick-toggle" data-pick="open">☑ ${noun}を選んで印刷（例: 16〜20）</button></div>`;
  }
  const secs = pickSections(cat);
  const sec = secs[pk.sec] || secs[0];
  const label = (s) => (cat.id === 'kaname' ? s.name : cat.pick ? s.week : `${s.week}｜${s.name}`) + `（1〜${s.units.length}）`;
  const n = pk.sel.size;
  return `<div class="pick-bar pick-bar-on">
      <div class="pick-row">
        <select class="pick-sec" data-pick="sec">${secs.map((s, i) =>
          `<option value="${i}"${s === sec ? ' selected' : ''}>${label(s)}</option>`).join('')}</select>
        <span class="pick-range">
          <input class="pick-num" type="number" inputmode="numeric" min="1" max="${sec.units.length}" data-pick="from" placeholder="1">
          〜
          <input class="pick-num" type="number" inputmode="numeric" min="1" max="${sec.units.length}" data-pick="to" placeholder="${sec.units.length}">
          <button class="btn-pick-add" data-pick="add">選ぶ</button>
        </span>
      </div>
      <div class="pick-row">
        <span class="pick-count">選択中 <b data-pick-count>${n}</b> ${noun}（カードをタップでも追加・解除）</span>
        <span class="pick-btns">
          <button class="btn-pick-sub" data-pick="clear">クリア</button>
          <button class="btn-pick-sub" data-pick="close">やめる</button>
          <button class="btn-bulk-print" data-pick="print-q"${n ? '' : ' disabled'}>🖨 問題を印刷（<span data-pick-count>${n}</span>${noun}）</button>
          <button class="btn-bulk-print btn-bulk-print-a" data-pick="print-a"${n ? '' : ' disabled'}>🖨 ${cat.id === 'kaname' ? '解答（問題つき）' : '解答'}を印刷（<span data-pick-count>${n}</span>${noun}）</button>
          <button class="btn-bulk-print btn-pick-k" data-pick="print-k"${n ? '' : ' disabled'}>🖨 解説を印刷（<span data-pick-count>${n}</span>${noun}）</button>
        </span>
      </div>
    </div>`;
}
function updatePickCount(cat, list) {
  const n = pickOf(cat).sel.size;
  list.querySelectorAll('[data-pick-count]').forEach((el) => { el.textContent = n; });
  list.querySelectorAll('[data-pick^="print-"]').forEach((pb) => { pb.disabled = n === 0; });
  // 解き直しシートのボタンも選択に合わせて問数・枚数を更新（選択0のときは全単元の対象）
  const bf = bulkFilterOf(cat);
  if (REVIEW_CFG[cat.id]) list.querySelectorAll('[data-review]').forEach((rb) => {
    const k = bf === 'all' ? 0 : reviewItemsFor(cat, bf).length;
    rb.hidden = !k;
    if (k) rb.textContent = reviewBtnLabel(cat, bf);
  });
  const rbar = list.querySelector('.rand-bar');   // ランダムテストも選んだ範囲から出すので、開いていれば問数を直す
  if (rbar && RAND_CFG[cat.id] && randUIOf(cat).open) { rbar.outerHTML = randBarHTML(cat); bindRandBar(cat, list); }
}
function togglePick(cat, card) {
  const pk = pickOf(cat), id = card.dataset.id;
  if (pk.sel.has(id)) pk.sel.delete(id); else pk.sel.add(id);
  const on = pk.sel.has(id);
  card.classList.toggle('picked', on);
  const chk = card.querySelector('.pick-check');
  if (chk) chk.textContent = on ? '✓' : '';
  updatePickCount(cat, $('#unit-list'));
}
function bindPickBar(cat, list) {
  if (!pickCat(cat)) return;
  const pk = pickOf(cat);
  const q = (k) => list.querySelector(`[data-pick="${k}"]`);
  const on = (k, ev, fn) => { const el = q(k); if (el) el.addEventListener(ev, fn); };
  on('open', 'click', () => { pk.on = true; renderUnits(); });
  on('close', 'click', () => { pk.on = false; renderUnits(); });
  on('clear', 'click', () => { pk.sel.clear(); renderUnits(); });
  on('sec', 'change', (e) => { pk.sec = +e.target.value; renderUnits(); });
  on('add', 'click', () => {
    const sec = pickSections(cat)[pk.sec];
    if (!sec) return;
    const max = sec.units.length;
    const val = (k, d) => { const v = parseInt(q(k).value, 10); return Number.isFinite(v) ? v : d; };
    let a = val('from', 1), b = val('to', max);
    if (a > b) [a, b] = [b, a];
    a = Math.max(1, a); b = Math.min(max, b);
    const hit = sec.units.filter((x) => x.no >= a && x.no <= b);
    if (!hit.length) { alert(`番号は 1〜${max} の間で入れてください`); return; }
    hit.forEach((x) => pk.sel.add(x.id));
    renderUnits();
    const first = list.querySelector(`.unit-card[data-id="${hit[0].id}"]`);
    if (first) first.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
  // ★2026-10-18 「問題→解答」の1本から 問題／解答／解説 の3本に分離（ユーザー要望）
  const pickIds = () => unitsOf(cat).map((u) => u.id).filter((id) => pk.sel.has(id));   // 本の順
  const busy = async (btn, fn) => {
    const label = btn.innerHTML;
    btn.disabled = true; btn.textContent = '⏳ 準備中…';
    try { await fn(); } finally { btn.disabled = false; btn.innerHTML = label; }
  };
  const printSheets = (kind) => async (e) => {
    const ids = pickIds();
    if (!ids.length) return;
    const bf = bulkFilterOf(cat);
    await busy(e.currentTarget, async () => {
      const sheets = [];
      for (const id of ids) {
        const unit = state.unitCache[id];
        if (!unit) continue;
        try {
          sheets.push(...await unitPrintSheets(unit, kind, (kind === 'q' || ittaiUnit(unit)) ? targetKeys(unit, bf) : []));   // 絞り込み中なら問題の対象マスに赤枠／漢字の要の解答（一体型）は対象に青丸
        } catch (err) { console.warn('pick print load fail', id, err); }
      }
      if (!sheets.length) { alert('画像の読み込みに失敗しました'); return; }
      await _openPrintOverlay(sheets);
    });
  };
  on('print-q', 'click', printSheets('q'));
  on('print-a', 'click', printSheets('a'));
  on('print-k', 'click', async (e) => {
    const ids = pickIds();
    if (!ids.length) return;
    await busy(e.currentTarget, () => printUnitsKaisetsu(cat, ids, bulkFilterOf(cat)));
  });
}

// kfit:start
// ★2026-11-26 広尾の語彙の解説印刷: 1回 = B4横の表裏1枚（2ページ）に必ず収める（ユーザー要望）。
//   流しこみの2段組だと回によって3ページ目へこぼれるので、ページ箱（style.css .kfit-pg）にカードを割りふる。
//   画面外で実際に組んで高さを測り、4段（2ページ×2段）に入る一番大きい文字サイズを回ごとに選ぶ。カードは段をまたがない。
const MCW = 6;
const KFIT = { fmax: 1.09, fmin: 0.70, step: 0.985, slack: 0.97 };   // 文字サイズ＝ページ箱の幅に対する cqw（1.09 ≒ B4横で 10.5pt）
function kfitUnit(unit) { return !!(unit && unit.category === 'hiroo-goi'); }
function kfitSupported() {
  try { return !!(window.CSS && CSS.supports('font-size', '1cqw') && CSS.supports('aspect-ratio', '1 / 1') && CSS.supports('container-type', 'inline-size')); } catch (e) { return false; }
}
function kfitEsc(s) { return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
// html = 単元の解説（絞り込み済みでもよい）。forceTwo=true なら必ず2ページ。戻り値 = ページ箱の HTML（.kfit-pg の並び）
function kfitBuild(html, forceTwo, note) {
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  const out = [];
  const host = document.createElement('div');
  host.className = 'kfit-measure';
  host.innerHTML = '<div class="kfit-pg"><div class="kfit-in"><div class="kfit-head">x</div><div class="kfit-col kfit-l"></div></div></div>';
  document.body.appendChild(host);
  const inner = host.querySelector('.kfit-in'), col = host.querySelector('.kfit-col');
  try {
    tmp.querySelectorAll('.daimon').forEach((dm) => {
      const cards = Array.from(dm.querySelectorAll('section.card')).map((c) => c.outerHTML);
      if (!cards.length) return;
      const t = dm.querySelector('.dtitle');
      const title = (t ? t.textContent : '') + (note ? `　${note}` : '');
      const mc = dm.querySelector('.bm-w') ? MCW : 4;   // 文脈で選ぶ（三つの言葉に例文3つずつ）は量が多い＝4ページ（B4横2枚の表裏）まで
      col.innerHTML = cards.join('');
      const els = Array.from(col.children);
      // 文字サイズ f で段に割りふる。入りきれば [[段ごとのカード番号]…]、入らなければ null
      const layout = (f, maxCols) => {
        inner.style.fontSize = f + 'cqw';
        const avail = col.clientHeight * KFIT.slack;
        const cols = [[]];
        let top = els[0].offsetTop;
        for (let i = 0; i < els.length; i++) {
          const bottom = els[i].offsetTop + els[i].offsetHeight;
          if (bottom - top > avail && cols[cols.length - 1].length) {
            cols.push([]); top = els[i].offsetTop;
            if (cols.length > maxCols) return null;
          }
          if (bottom - top > avail) return null;   // 1枚で段より長い
          cols[cols.length - 1].push(i);
        }
        return cols;
      };
      let f = KFIT.fmax, cols = null;
      if (!forceTwo) cols = layout(f, 2);            // 絞り込みで少ないときは1ページ
      while (!cols) {
        cols = layout(f, mc);
        if (cols || f <= KFIT.fmin) break;
        f = Math.max(KFIT.fmin, f * KFIT.step);
      }
      if (!cols) {   // 下限でも入らない（ふつうは起きない）: 4段に均等に割って流す
        console.warn('kfit: 入りきらない', title);
        cols = Array.from({ length: mc }, () => []);
        els.forEach((_, i) => cols[Math.min(mc - 1, Math.floor(i * mc / els.length))].push(i));
      }
      const nPages = forceTwo ? mc / 2 : Math.ceil(cols.length / 2);
      for (let p = 0; p < nPages; p++) {
        const side = nPages > 1 ? `<span class="kfit-side">${p % 2 === 0 ? '表' : '裏'} ${p + 1} / ${nPages}</span>` : '';
        const colHTML = (k, cls) => `<div class="kfit-col ${cls}">${(cols[p * 2 + k] || []).map((i) => cards[i]).join('')}</div>`;
        out.push(`<div class="kfit-pg"><div class="kfit-in" style="font-size:${f.toFixed(4)}cqw"><div class="kfit-head">${side}${kfitEsc(title)}</div>${colHTML(0, 'kfit-l')}${colHTML(1, 'kfit-r')}</div></div>`);
      }
    });
  } finally { host.remove(); }
  return out.join('');
}
// kfit:end

// ★2026-10-18 選んだページの解説をまとめて印刷（B4横・2段組）。絞り込み中は各単元の対象小問のカードだけ残す
async function printUnitsKaisetsu(cat, ids, bf) {
  const parts = [], fitFlags = [];
  let kept = 0, total = 0, noK = 0;
  for (const id of ids) {
    const unit = state.unitCache[id];
    if (!unit || !unit.kaisetsu) { noK++; continue; }
    const url = `units/${unit.id}/${unit.kaisetsu}`;
    try {
      if (!_kaisetsuCache[url]) {
        const res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        _kaisetsuCache[url] = await res.text();
      }
    } catch (e) { console.warn('kaisetsu load fail', id, e); noK++; continue; }
    let html = _kaisetsuCache[url];
    if (bf !== 'all' && window.KaisetsuFilter) {
      const qs = [];
      questionGroups(unit).forEach((g) => g.labels.forEach((l) =>
        qs.push({ id: g.head ? g.head + l : l, dm: g.head || '', dmLabel: '', group: '', label: l })));
      const r = KaisetsuFilter.filterHTML(html, qs, new Set(targetKeys(unit, bf)));
      total += r.total;
      if (r.kept === 0) continue;
      kept += r.kept; html = r.html;
    }
    parts.push(html); fitFlags.push(kfitUnit(unit));   // 断片は自分の見出し（.daimon > .dtitle）を持っている
  }
  if (!parts.length) {
    alert(noK === ids.length ? `選んだ${cat.noun || 'ページ'}には解説がまだありません` : 'いまの問題選択に対象の解説はありません（「全ての問題」に戻すか、別の選択にしてください）');
    return;
  }
  const body = document.getElementById('print-overlay-body');
  if (!body) return;
  _resetPrintOverlay();
  const sub = bf !== 'all' ? `${WSM_MODE_SHORT[bf] || bf}の解説（${kept} / ${total} 問）` : '';
  // ★2026-11-26 広尾の語彙: 1回 = 表裏1枚（2ページ）のページ箱に組む（kfitBuild）。絞り込み中は入る分だけ（1〜2ページ）
  const fit = fitFlags.every(Boolean) && kfitSupported();
  let style = document.getElementById('dynamic-print-page');
  if (!style) { style = document.createElement('style'); style.id = 'dynamic-print-page'; document.head.appendChild(style); }
  if (fit) {
    body.innerHTML = `<div class="kp">${parts.map((h) => kfitBuild(h, bf === 'all', sub ? `〔${WSM_MODE_SHORT[bf] || bf}〕` : '')).join('')}</div>`;
    style.textContent = `@page { size: B4 landscape; margin: 5mm; }`;
  } else {
    body.innerHTML = `<div class="kp"><div class="kp-title">${cat.name} 解説（${parts.length}${cat.noun || 'ページ'}分）</div>${sub ? `<div class="kp-sub">${sub}</div>` : ''}` +
      `<div class="kaisetsu kaisetsu-print kaisetsu-print-multi">${parts.join('')}</div></div>`;
    style.textContent = `@page { size: B4 landscape; margin: 12mm 12mm 12mm 12mm; }`;
  }
  await new Promise((r) => setTimeout(r, 50));
  try { window.print(); } catch (e) { console.warn('print err', e); }
}

// ==============================
// 漢字の要: 解き直しシート
//   フィルタ対象の問題（unit.json review = 問題文の列 / 答え入りマス の座標）を全ページから集め、
//   15問ずつ「右=元の問題文の列を並べ替え / 左=15マスの解答用紙」をその場で合成する。
//   解答タブは答え入りマス＋出典。○×は元単元の該当問題に記録（reviewItems）。
// ==============================
// カテゴリごとの解き直しシートの形（per=1枚の問数, cols×rows=用紙のマス配置, bodyH=マスの高さ）
//   漢字の要: 漢字1〜数字＝小さいマス 5×3=15問 / 言葉ナビ: ことわざ等の長い答え＝縦長マス 8×1=8問
const REVIEW_CFG = {
  kaname: { per: 15, cols: 5, rows: 3, bodyH: 620, qTop: 150 },
  kotoba: { per: 8, cols: 8, rows: 1, bodyH: 1990, qTop: 150 },
  hiroo: { per: 10, hg: true },   // ★2026-11-26 広尾の語彙: 10問ずつ・語群を作り直す（hgReview*／drawHgSheet）
};
const REVIEW_W = 4000, REVIEW_H = 2300;   // iOSの画像1辺4096px制限内

// ★2026-10-27 ユーザー要望: 「ページを選んで印刷」で単元を選んでいる間は、その単元の対象だけを集める（選択0なら全単元）
function reviewUnitsOf(cat) {
  const pk = REVIEW_CFG[cat.id] ? pickOf(cat) : null;
  const us = unitsOf(cat);
  return pk && pk.on && pk.sel.size ? us.filter((u) => pk.sel.has(u.id)) : us;
}
function reviewItemsFor(cat, mode) {
  const items = [];
  for (const u of reviewUnitsOf(cat)) {
    const unit = state.unitCache[u.id];
    if (!unit || !unit.review) continue;   // 特殊ページ（座標なし）は対象外
    for (const k of targetKeys(unit, mode)) {
      if (unit.review[k]) items.push({ unitId: u.id, key: k, short: unit.short || u.title, unit });
    }
  }
  return items;
}
// ★2026-11-20 ユーザー要望: 1枚に数単元ぶんを詰める（誤りが少ない単元で用紙がスカスカになるため。旧=1枚1単元）
//   1枚は per 問まで。単元は途中で切らず、入りきらない単元は次の用紙から（per 問を超える単元だけ分割）。
//   元の問題への紐づけは、問題面の各列に印字する「単元ID＋元の小問番号」で行う（drawReviewSheet）
function reviewPaginate(items, per) {
  const runs = [];
  for (const it of items) {
    const last = runs[runs.length - 1];
    if (last && last[0].unitId === it.unitId) last.push(it); else runs.push([it]);
  }
  const pages = [];
  let cur = [];
  for (const run of runs) {
    if (run.length > per) {
      if (cur.length) { pages.push(cur); cur = []; }
      for (let i = 0; i < run.length; i += per) {
        const chunk = run.slice(i, i + per);
        if (chunk.length === per) pages.push(chunk); else cur = chunk;
      }
    } else if (cur.length + run.length > per) {
      pages.push(cur); cur = run.slice();
    } else {
      cur.push(...run);
    }
  }
  if (cur.length) pages.push(cur);
  return pages;
}
function reviewPagesOf(cat, items) {
  const cfg = REVIEW_CFG[cat.id] || REVIEW_CFG.kaname;
  return cfg.hg ? hgReviewPaginate(items, cfg.per) : reviewPaginate(items, cfg.per);
}
function reviewBtnLabel(cat, mode) {
  const items = reviewItemsFor(cat, mode);
  const pages = reviewPagesOf(cat, items);
  const nUnits = new Set(items.map((it) => it.unitId)).size;
  const pk = pickOf(cat);
  const sel = pk.on && pk.sel.size ? '選択中の' : '';
  return `✍️ 解き直しシート（${sel}${nUnits}${cat.noun || (cat.id === 'kanji' ? '回' : 'ページ')}・${items.length}問→${pages.length}枚）`;
}

function _reviewCropQ(img, r) {   // 割合座標 → 元画像px
  return { sx: r[0] * img.width, sy: r[1] * img.height, sw: (r[2] - r[0]) * img.width, sh: (r[3] - r[1]) * img.height };
}
// ★2026-12-30 問題の切りぬき（ユーザー指摘「問題側は複数の問題が出ているのに、解答が1つしかない」）:
//   言葉ナビの同音異義語・同訓異字・多義語・類義語・対義語・ことわざ（対／似た意味）は、紙面の1グループを数問が共有している。
//   review[k].qp = [[sx0,sy0,sx1,sy1,dx],…]（上から縦に積む・dx=左端からのずれ）があれば、その小問の所だけを出す（scripts/random_test/build_qparts.py）。
//   → { sw, sh, parts:[{sx,sy,sw,sh,dx,dy}] }（元画像px）。qp が無ければ q の1枚
function _reviewQParts(img, rv) {
  const src = rv.qp && rv.qp.length ? rv.qp : [[rv.q[0], rv.q[1], rv.q[2], rv.q[3], 0]];
  let y = 0, w = 0;
  const parts = src.map((p) => {
    const o = { sx: p[0] * img.width, sy: p[1] * img.height, sw: (p[2] - p[0]) * img.width, sh: (p[3] - p[1]) * img.height, dx: (p[4] || 0) * img.width, dy: y };
    y += o.sh; w = Math.max(w, o.dx + o.sw);
    return o;
  });
  return { sw: w, sh: y, parts };
}

// 1枚（最大15問）の問題/解答キャンバスを描く
function drawReviewSheet(items, pageNo, pageCount, modeLabel, withAnswers, cfg, catName) {
  cfg = cfg || REVIEW_CFG.kaname;
  catName = catName || '漢字の要';
  const cc = document.createElement('canvas');
  cc.width = REVIEW_W; cc.height = REVIEW_H;
  const ctx = cc.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, REVIEW_W, REVIEW_H);
  const n = items.length;
  const numFrom = cfg.numFrom || 0;   // ランダムテスト: 2枚目は 11〜 と通し番号
  // ---- 左: 解答用紙（cols列×rows段・列優先で右→左） ----
  const gx0 = 80, gx1 = 1760, gy0 = 80, cols = cfg.cols, rows = cfg.rows, labelH = 74, bodyH = cfg.bodyH;
  const cw = (gx1 - gx0) / cols, ch = labelH + bodyH;
  ctx.strokeStyle = '#000'; ctx.lineWidth = 5; ctx.fillStyle = '#000';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const cellRect = (i) => {
    const c = Math.floor(i / rows), r = i % rows;
    const x1 = gx1 - c * cw;
    return { x0: x1 - cw, y0: gy0 + r * ch, x1, y1: gy0 + r * ch + ch };
  };
  items.forEach((it, i) => {
    const { x0, y0, x1, y1 } = cellRect(i);
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.beginPath(); ctx.moveTo(x0, y0 + labelH); ctx.lineTo(x1, y0 + labelH); ctx.stroke();
    ctx.font = 'bold 42px "Hiragino Sans", sans-serif';
    ctx.fillStyle = '#000';
    ctx.fillText(String(i + 1 + numFrom), (x0 + x1) / 2, y0 + labelH / 2);
    if (withAnswers) {
      // 出典（例: 細部ミス3・12）をラベル欄の右下に小さく
      ctx.font = '24px "Hiragino Sans", sans-serif';
      ctx.fillStyle = '#6e6e73';
      ctx.textAlign = 'right';
      ctx.fillText(`${it.short}・${it.key}`, x1 - 8, y0 + labelH - 16);
      ctx.textAlign = 'center';
      const r = _reviewCropQ(it.aImg, it.unit.review[it.key].a);
      const tw = (x1 - x0) * 0.82, th = bodyH * 0.86;
      const sc = Math.min(tw / r.sw, th / r.sh);
      const dw = r.sw * sc, dh = r.sh * sc;
      ctx.drawImage(it.aImg, r.sx, r.sy, r.sw, r.sh, (x0 + x1) / 2 - dw / 2, y0 + labelH + bodyH * 0.06, dw, dh);
    }
  });
  // 縦書きタイトル（用紙の右端）
  const title = `${catName} ${cfg.titleWord || '解き直し'} ${modeLabel} ${pageNo}／${pageCount}`;
  ctx.font = 'bold 44px "Hiragino Sans", sans-serif';
  ctx.fillStyle = '#000';
  let ty = 100;
  for (const chr of title) {
    if (chr === ' ') { ty += 30; continue; }
    ctx.fillText(chr, 1890, ty);
    ty += 50;
  }
  // 名前らん
  ctx.strokeRect(1830, Math.max(ty + 60, 1500), 120, 520);
  ctx.font = '30px "Hiragino Sans", sans-serif';
  ctx.fillText('名', 1890, Math.max(ty + 60, 1500) + 30);
  ctx.fillText('前', 1890, Math.max(ty + 60, 1500) + 66);
  // ---- 右: 問題文の列（右→左に 1,2,3…・番号を付け直す） ----
  // ★2026-10-27 出典を問題面にも印字（スキャンした用紙から元の問題に正誤を紐づけるため）:
  //   各番号の下に単元ID（例 KY-012）と元の小問番号（灰色・小）＋用紙の下端に「出典 1〜3 KY-012 細部ミス3 ／ 4 KY-013 …」
  //   ★2026-11-20 1枚に数単元が入るので、単元IDは列ごとに印字し、単元の変わり目に点線を引く
  const px0 = 2060, px1 = REVIEW_W - 40, ptop = cfg.qTop + 30, footH = 70;
  const pitch = (px1 - px0) / cfg.per;
  const crops = items.map((it) => _reviewQParts(it.qImg, it.unit.review[it.key]));
  const maxH = Math.max(...crops.map((c) => c.sh)), maxW = Math.max(...crops.map((c) => c.sw));
  // cfg.sc あり（ランダムテスト）= 倍率は決め打ち・列の幅は問題ごと（randColW）。無し = 今までどおり等間隔
  const sc = cfg.sc || Math.min(1.6, (REVIEW_H - ptop - footH - 40) / maxH, (pitch - 10) / maxW);
  const srcFont = cfg.sc ? 22 : Math.min(26, Math.floor(pitch / 3.2));   // 漢字の要15列は列が狭いので小さく
  const cxs = [];
  if (cfg.sc) { let x = px1; crops.forEach((c) => { const w = randColW(c.sw, cfg.sc); cxs.push(x - w / 2); x -= w; }); }
  else crops.forEach((c, i) => cxs.push(px1 - pitch * (i + 0.5)));
  crops.forEach((c, i) => {
    const cx = cxs[i];
    ctx.font = 'bold 40px "Hiragino Sans", sans-serif';
    ctx.fillStyle = '#000';
    ctx.fillText(String(i + 1 + numFrom), cx, 80);
    ctx.font = `${srcFont}px "Hiragino Sans", sans-serif`;
    ctx.fillStyle = '#86868b';
    ctx.fillText(String(items[i].unitId), cx, 122);
    ctx.fillText(String(items[i].key), cx, 152);
    if (!cfg.sc && i > 0 && items[i].unitId !== items[i - 1].unitId) {   // 単元の変わり目（右→左に並ぶので列の右側）
      ctx.save();
      ctx.strokeStyle = '#999'; ctx.lineWidth = 3; ctx.setLineDash([10, 12]);
      ctx.beginPath(); ctx.moveTo(cx + pitch / 2, 50); ctx.lineTo(cx + pitch / 2, REVIEW_H - footH - 30); ctx.stroke();
      ctx.restore();
    }
    const dw = c.sw * sc, dh = c.sh * sc;
    c.parts.forEach((p) => ctx.drawImage(items[i].qImg, p.sx, p.sy, p.sw, p.sh, cx - dw / 2 + p.dx * sc, ptop + p.dy * sc, p.sw * sc, p.sh * sc));
  });
  // 出典（用紙の下端・横書き）: 「通し番号の範囲 単元ID 単元名」を単元ごとに。長いときは用紙の全幅まで使い、文字を小さくして1行に収める
  const srcs = [];
  items.forEach((it, i) => {
    const last = srcs[srcs.length - 1];
    if (last && last.unitId === it.unitId) last.to = i + 1;
    else srcs.push({ unitId: it.unitId, short: it.short, from: i + 1, to: i + 1 });
  });
  const srcText = '出典 ' + srcs.map((g) => `${srcs.length > 1 ? (g.from === g.to ? `${g.from} ` : `${g.from}〜${g.to} `) : ''}${g.unitId} ${g.short}`).join(' ／ ');
  let srcPx = 30;
  ctx.font = `${srcPx}px "Hiragino Sans", sans-serif`;
  const srcMax = cfg.sc ? 0 : px1 - 80;   // ランダムテストは単元がばらばらなので下端の出典は出さない（各列の上に単元IDと番号）
  if (ctx.measureText(srcText).width > srcMax) {
    srcPx = Math.max(18, Math.floor(srcPx * srcMax / ctx.measureText(srcText).width));
    ctx.font = `${srcPx}px "Hiragino Sans", sans-serif`;
  }
  ctx.fillStyle = '#000';
  ctx.textAlign = 'right';
  if (srcMax) ctx.fillText(srcText, px1, REVIEW_H - footH / 2 - 10, srcMax);
  ctx.textAlign = 'center';
  // 用紙と問題の境（出典の行にかからない高さまで）
  ctx.strokeStyle = '#bbb'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(2010, 40); ctx.lineTo(2010, REVIEW_H - footH - 30); ctx.stroke();
  return cc.toDataURL('image/jpeg', 0.86);
}

// ==============================
// ★2026-11-26 広尾の語彙: 解き直しシート（ユーザー要望）
//   語群（意味の12個）は回ごとに別なので、問題の列を寄せ集めるだけでは解けない → 1枚（10問）ごとに語群を作り直す。
//   問題の列・答えのわくは元のプリント画像から切り出し（unit.json review = q / box / mean・scripts/kakomon/hiroo_goi_review.py）、
//   語群と解答の記号だけを新しく描く。用紙は元のプリントと同じA4横の割りつけ（4000×2828）。
//   種類（和語／慣用句／四字熟語／古い文学）ごとに別の紙。語群の並びは問題の組み合わせから決まる（開き直しても同じ）。
// ==============================
const HG_W = 4000, HG_H = 2828, HG_KANA = 'アイウエオカキクケコサシ', HG_ORANGE = '#f39800';
function hgKind(unit) { return String(unit.title || '').replace(/\s*\d+$/, ''); }
function hgBigrams(t) { const o = new Set(); for (let i = 0; i < t.length - 1; i++) o.add(t.slice(i, i + 2)); return o; }
function hgSimilar(a, b) {   // 意味の文が似ている（同じ2字の並びが、短いほうの半分以上）
  if (a === b) return true;
  const x = hgBigrams(a), y = hgBigrams(b);
  let n = 0; x.forEach((g) => { if (y.has(g)) n++; });
  return n / Math.max(1, Math.min(x.size, y.size)) >= 0.5;
}
function hgRand(seedStr) {   // 文字列から決まる乱数（mulberry32）
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) { h ^= seedStr.charCodeAt(i); h = Math.imul(h, 16777619); }
  let a = h >>> 0;
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
function hgShuffle(arr, rnd) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const hgMean = (it) => it.unit.review[it.key].mean;
// 種類ごとに per 問ずつ。意味の似た問題は同じ紙に入れない（あとの問題と入れかえる。入れかえ先が無ければそのまま）
function hgReviewPaginate(items, per) {
  const kinds = [], by = {};
  for (const it of items) { const k = it.unit.week || ''; if (!by[k]) { by[k] = []; kinds.push(k); } by[k].push(it); }
  const pages = [];
  for (const k of kinds) {
    let rest = by[k];
    while (rest.length) {
      const pg = [], later = [];
      for (const it of rest) {
        if (pg.length < per && !pg.some((p) => hgSimilar(hgMean(p), hgMean(it)))) pg.push(it); else later.push(it);
      }
      while (pg.length < per && later.length) pg.push(later.shift());   // 似た意味しか残っていないとき
      pages.push(pg);
      rest = later;
    }
  }
  return pages;
}
// 1枚ぶんの語群: この紙の答えの意味＋使わない意味（同じ種類のほかの問題・元の回の使わない意味から、答えと似ていないもの）で12個
function hgReviewBank(cat, pg) {
  const rnd = hgRand(pg.map((it) => it.unitId + ':' + it.key).join(','));
  const answers = [];
  pg.forEach((it) => { if (!answers.includes(hgMean(it))) answers.push(hgMean(it)); });
  const week = pg[0].unit.week;
  const pool = [];
  unitsOf(cat).forEach((u) => {
    const unit = state.unitCache[u.id];
    if (!unit || unit.week !== week || !unit.review) return;
    Object.keys(unit.review).forEach((k) => pool.push(unit.review[k].mean));
    (unit.reviewDummy || []).forEach((m) => pool.push(m));
  });
  const extra = [];
  for (const m of hgShuffle([...new Set(pool)].sort(), rnd)) {
    if (answers.length + extra.length >= HG_KANA.length) break;
    if (answers.concat(extra).some((x) => hgSimilar(x, m))) continue;
    extra.push(m);
  }
  const means = hgShuffle(answers.concat(extra), rnd);
  return { means, symOf: (it) => HG_KANA[means.indexOf(hgMean(it))], unused: extra.length };
}
function hgVText(ctx, text, cx, y, fs, pitch) {   // 縦書き（1字ずつ。、は右上へ・〜（）は横にたおす）
  for (const ch of text) {
    if ('、。'.includes(ch)) { ctx.fillText(ch, cx + fs * 0.6, y - fs * 0.55); y += pitch; continue; }
    if ('〜～（）()「」ー―…'.includes(ch)) {
      ctx.save(); ctx.translate(cx, y); ctx.rotate(Math.PI / 2); ctx.fillText(ch, 0, 0); ctx.restore();
    } else ctx.fillText(ch, cx, y);
    y += pitch;
  }
  return y;
}
function drawHgSheet(items, bank, pageNo, pageCount, modeLabel, withAnswers, catName) {
  const cc = document.createElement('canvas');
  cc.width = HG_W; cc.height = HG_H;
  const ctx = cc.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, HG_W, HG_H);
  const SANS = '"Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif';
  const kind = hgKind(items[0].unit);
  // ---- 上: 題と書きこみらん ----
  ctx.fillStyle = '#111'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  ctx.font = `bold 60px ${SANS}`;
  ctx.fillText(`${catName} 解き直し　${kind}${withAnswers ? '　解答' : ''}`, 150, 150);
  const tw = ctx.measureText(`${catName} 解き直し　${kind}${withAnswers ? '　解答' : ''}`).width;
  ctx.font = `44px ${SANS}`;
  ctx.fillText(`${modeLabel}　${pageNo}／${pageCount}`, 150 + tw + 50, 154);
  ctx.textAlign = 'right';
  ctx.fillText(withAnswers ? 'オレンジの字は赤シートでかくせるよ' : '月　　日　　名前　　　　　　　　', HG_W - 150, 154);
  ctx.strokeStyle = '#111'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(150, 212); ctx.lineTo(HG_W - 150, 212); ctx.stroke();
  ctx.textAlign = 'left'; ctx.font = `36px ${SANS}`; ctx.fillStyle = '#333';
  ctx.fillText(withAnswers
    ? '記号は、このシートの語群の記号。□の字は元のプリントと同じ。'
    : '意味を語群から選んで、下のわくに記号で答えよう（□がある問題は□もうめる）。語群はこのシート用にならべ直してあるよ。', 150, 262);
  // ---- 右: 問題の列（右→左に ①②③…）----
  const pitch = 0.0421 * HG_W, xr = 0.925 * HG_W;
  ctx.textAlign = 'center';
  items.forEach((it, i) => {
    const rv = it.unit.review[it.key], cx = xr - pitch * (i + 0.5);
    ctx.fillStyle = '#111'; ctx.font = `56px ${SANS}`;
    ctx.fillText('①②③④⑤⑥⑦⑧⑨⑩'[i], cx, 0.136 * HG_H);
    // 文の列: 解答面は答え入りの画像から（□の字がオレンジで入っている）。位置は元のプリントと同じ高さ
    const src = withAnswers ? it.aImg : it.qImg;
    const q = _reviewCropQ(src, rv.q), sc = HG_W / src.width;
    ctx.drawImage(src, q.sx, q.sy, q.sw, q.sh, cx - q.sw * sc / 2, rv.q[1] * HG_H, q.sw * sc, q.sh * sc);
    // 答えのわく: 空のわくを問題画像から。解答面は新しい記号をオレンジで
    const b = _reviewCropQ(it.qImg, rv.box), bs = HG_W / it.qImg.width;
    const bw = b.sw * bs, bh = b.sh * bs, by = rv.box[1] * HG_H;
    ctx.drawImage(it.qImg, b.sx, b.sy, b.sw, b.sh, cx - bw / 2, by, bw, bh);
    if (withAnswers) {
      ctx.fillStyle = HG_ORANGE; ctx.font = `bold ${Math.round(bw * 0.62)}px ${SANS}`;
      ctx.fillText(bank.symOf(it), cx, by + bh / 2 + 2);
    }
    // 出典（元の回と番号）: スキャンした用紙から元の問題に○×をひもづける
    ctx.fillStyle = '#86868b'; ctx.font = `24px ${SANS}`;
    ctx.fillText(`${it.unitId}・${it.key}`, cx, by + bh + 34);
  });
  // ---- 左: 語群（作り直し）----
  const bx0 = 0.112 * HG_W, bx1 = 0.482 * HG_W, by0 = 0.125 * HG_H, by1 = 0.94 * HG_H, rad = 36;
  ctx.strokeStyle = '#111'; ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(bx0 + rad, by0); ctx.lineTo(bx1 - rad, by0); ctx.arcTo(bx1, by0, bx1, by0 + rad, rad);
  ctx.lineTo(bx1, by1 - rad); ctx.arcTo(bx1, by1, bx1 - rad, by1, rad);
  ctx.lineTo(bx0 + rad, by1); ctx.arcTo(bx0, by1, bx0, by1 - rad, rad);
  ctx.lineTo(bx0, by0 + rad); ctx.arcTo(bx0, by0, bx0 + rad, by0, rad);
  ctx.stroke();
  ctx.fillStyle = '#111';
  const headX = bx1 - 70, n = bank.means.length;
  ctx.font = `bold 50px ${SANS}`;
  const KAN = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一'];
  let hy = hgVText(ctx, '語群（意味）', headX, by0 + 76, 50, 55);
  if (bank.unused > 0) hgVText(ctx, `※${KAN[bank.unused] || bank.unused}つは使わない`, headX, hy + 40, 50, 55);
  const mp = (headX - 70 - (bx0 + 40)) / HG_KANA.length;
  bank.means.forEach((m, i) => {
    const cx = headX - 70 - mp * (i + 0.5);
    ctx.font = `bold 60px ${SANS}`;
    ctx.fillText(HG_KANA[i], cx, by0 + 80);
    ctx.font = `56px ${SANS}`;
    hgVText(ctx, m, cx, by0 + 196, 56, 61);
  });
  return cc.toDataURL('image/jpeg', 0.88);
}

let _reviewSeq = 0;   // 解き直しシートの解説のキャッシュ名（作るたびに新しい番号）
async function openReview(cat, mode, btn) {
  commitGrades();
  const items = reviewItemsFor(cat, mode);
  if (!items.length) { alert('対象の問題がありません'); return; }
  const label = btn ? btn.textContent : '';
  const setMsg = (m) => { if (btn) { btn.textContent = m; btn.disabled = true; } };
  try {
    // 必要な画像（元単元の問題/解答合成）を読み込む（単元ごとに1回）
    const uids = [...new Set(items.map((it) => it.unitId))];
    let done = 0;
    const imgs = {};
    for (const uid of uids) {
      const unit = state.unitCache[uid];
      setMsg(`作成中… ${++done}/${uids.length}ページ読込`);
      imgs[uid] = {
        q: await loadImage(imgURL(unit, unit.questionPages[0].full)),
        a: await loadImage(imgURL(unit, unit.answerPages[0].full)),
      };
    }
    items.forEach((it) => { it.qImg = imgs[it.unitId].q; it.aImg = imgs[it.unitId].a; });
    const cfg = REVIEW_CFG[cat.id] || REVIEW_CFG.kaname;
    const pages = reviewPagesOf(cat, items);   // 1枚に数単元（単元は切らない）／広尾の語彙は種類ごとに10問ずつ
    const nUnits = new Set(items.map((it) => it.unitId)).size;
    const modeLabel = WSM_MODE_SHORT[mode];
    const qPages = [], aPages = [], groups = [], reviewItems = {}, randItems = [], randHeads = [];
    pages.forEach((pg, pi) => {
      setMsg(`作成中… ${pi + 1}/${pages.length}枚`);
      const bank = cfg.hg ? hgReviewBank(cat, pg) : null;
      qPages.push({ full: cfg.hg ? drawHgSheet(pg, bank, pi + 1, pages.length, modeLabel, false, cat.name) : drawReviewSheet(pg, pi + 1, pages.length, modeLabel, false, cfg, cat.name) });
      aPages.push({ full: cfg.hg ? drawHgSheet(pg, bank, pi + 1, pages.length, modeLabel, true, cat.name) : drawReviewSheet(pg, pi + 1, pages.length, modeLabel, true, cfg, cat.name) });
      const nu = new Set(pg.map((it) => it.unitId)).size;
      const head = cfg.hg ? `${pi + 1}枚目（${hgKind(pg[0].unit)}）` : `${pi + 1}枚目（${pg[0].short}${nu > 1 ? ` ほか${nu - 1}` : ''}）`;   // 正誤表の見出しに単元名（キーは head＋番号・枚目で一意）
      groups.push({ head, labels: pg.map((_, i) => String(i + 1)) });
      pg.forEach((it, i) => { reviewItems[head + String(i + 1)] = { unitId: it.unitId, key: it.key }; });
      // ★2027-01-02 解説タブ（ユーザー要望）: この用紙に出た問題の解説カードを元の単元から集める（randKaisetsuHTML）
      randHeads.push(`${cat.name} 解き直し ${head}`);
      pg.forEach((it, i) => randItems.push({ unitId: it.unitId, key: it.key, g: pi, n: i + 1, sym: bank ? bank.symOf(it) : '' }));
    });
    const unit = {
      id: `${cat.id.toUpperCase()}-REVIEW`, title: `解き直し（${modeLabel}・${nUnits}${cat.noun || (cat.id === 'kanji' ? '回' : 'ページ')}・${items.length}問・${pages.length}枚）`,
      category: (unitsOf(cat)[0] || {}).category || 'kanji-kaname', questionPages: qPages, answerPages: aPages,
      questionGroups: groups, reviewItems, print2up: false,
      reviewRef: ++_reviewSeq, randItems, randHeads,
      kaisetsu: items.some((it) => it.unit.kaisetsu) ? 'review' : '',
    };
    wsmFilter = 'all';
    state.current = unit;
    state.showingAnswer = false;
    state.showingKaisetsu = false;
    $('#unit-title').textContent = unit.title;
    renderGradeTable();
    updateModeBar();
    restoreWsmTableHeight();
    renderPages();
    updateTabUI();
    showScreen('screen-unit');
    $('#wsm-pages').scrollTop = 0;
  } catch (e) {
    console.error(e);
    alert('解き直しシートの作成に失敗しました（画像の読み込みエラー）');
  } finally {
    if (btn) { btn.textContent = label; btn.disabled = false; }
  }
}

// ==============================
// ★2026-12-12 ランダムテスト（漢字の要・言葉ナビ）: 正答率50%未満／66%未満の問題から、ランダムに20問ずつのテストを作る
//   形は2つ。book=本の問題（問題文の列を切りぬいて並べる・解き直しシートと同じ紙）／ex=例文の問題（解説の例文で作った別の文・rand_ex.json）
//   一度に何セットでも作れて、セットどうしで同じ問題は出ない。○×はどちらの形も元の問題に記録（reviewItems）。
//   出題の記録は localStorage kokugo-ws-rand:<cat>（正誤データとは別のキー・端末をまたいで同期）:
//     { batches: [ { id, d:'12/12', line:'below50'|'below67', form:'book'|'ex', per:20, sets:[ [[単元ID, 小問キー, 例文の番号], …], … ], done:{セット番号:true} } ] }
//   例文の問題データは scripts/random_test/build_ex.py（解説を直したらかけ直す）
// ==============================
const RAND_CFG = {
  kaname: { cols: 5, rows: 2, bodyH: 990, qTop: 150, maxSc: 2.0 },
  kotoba: { cols: 10, rows: 1, bodyH: 1990, qTop: 150, maxSc: 1.12 },
};
const RAND_PREFIX = 'kokugo-ws-rand:';
const RAND_FORM = { book: '本の問題', ex: '例文の問題' };
const RAND_KEEP = 30;                 // 記録に残すテストの数（古いものから消える）
const _randUI = {};
function randUIOf(cat) { return _randUI[cat.id] || (_randUI[cat.id] = { open: false, line: 'below50', form: 'book', per: 20, n: 1, excl: true }); }
function randLoad(cat) {
  try { const v = JSON.parse(localStorage.getItem(RAND_PREFIX + cat.id)); return v && Array.isArray(v.batches) ? v : { batches: [] }; }
  catch (e) { return { batches: [] }; }
}
function randSave(cat, data) {
  try { localStorage.setItem(RAND_PREFIX + cat.id, JSON.stringify(data)); } catch (e) {}
  gradeSyncTouch(RAND_PREFIX + cat.id);
}
function randMarkDone(ref) {
  const cat = CATEGORIES.find((c) => c.id === ref.cat);
  if (!cat) return;
  const data = randLoad(cat);
  const b = data.batches.find((x) => x.id === ref.id);
  if (!b || (b.done && b.done[ref.si])) return;
  (b.done || (b.done = {}))[ref.si] = true;
  randSave(cat, data);
}
// 例文の問題データ（1.2MB）は使うときに読む
let randEx = null, _randExP = null;
function randExLoad() {
  if (randEx) return Promise.resolve(randEx);
  return _randExP || (_randExP = fetch('rand_ex.json?v=1').then((r) => r.json()).then((j) => (randEx = j)).catch((e) => { _randExP = null; throw e; }));
}
// ★2026-12-30 ユーザー要望: 範囲をしぼって（例: 漢字の要「細部ミスに注意すべき漢字」だけ）作るときは、その範囲の中から選ぶ。
//   範囲 =「ページを選んで印刷」で選んでいるページ（解き直しシートと同じ reviewUnitsOf）。選んでいなければ今までどおり全部。
//   → { n: 選んでいるページ数（0=全部）, label: 記録・画面に出す名前 }
const randEsc = (t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
function randScope(cat) {
  const pk = pickOf(cat);
  if (!(pk.on && pk.sel.size)) return { n: 0, label: '' };
  const noun = cat.noun || 'ページ';
  const secs = pickSections(cat).filter((sc) => sc.units.some((x) => pk.sel.has(x.id)));
  const all = secs.length === 1 && secs[0].units.every((x) => pk.sel.has(x.id));
  const name = secs.length === 1 ? (cat.id === 'kaname' || !secs[0].week ? secs[0].name : `${secs[0].week}｜${secs[0].name}`) : '';
  return { n: pk.sel.size, label: name ? (all ? name : `${name}の${pk.sel.size}${noun}`) : `選んだ${pk.sel.size}${noun}` };
}
// 出せる問題の一覧 [[単元ID, 小問キー], …]（本の順）
function randPool(cat, line, form, excl) {
  const used = new Set();
  if (excl) randLoad(cat).batches.forEach((b) => b.sets.forEach((st) => st.forEach((it) => used.add(it[0] + '\u0001' + it[1]))));
  const out = [];
  for (const u of reviewUnitsOf(cat)) {   // ★2026-12-30 「ページを選んで印刷」で選んでいる間は、その範囲だけから（選択0＝全部）
    const unit = state.unitCache[u.id];
    if (!unit) continue;
    for (const k of targetKeys(unit, line)) {
      if (form === 'book' ? !(unit.review && unit.review[k]) : !(randEx && randEx[u.id] && randEx[u.id][k])) continue;
      if (!used.has(u.id + '\u0001' + k)) out.push([u.id, k]);
    }
  }
  return out;
}
function randBarHTML(cat) {
  const ui = randUIOf(cat);
  if (!ui.open) return `<div class="pick-bar rand-bar"><button class="btn-pick-toggle" data-rand="open">🎲 ランダム20問テスト（正答率の低い問題から）</button></div>`;
  const cnt = (line, form) => randPool(cat, line, form, ui.excl).length;
  const pool = cnt(ui.line, ui.form);
  const maxSets = Math.max(1, Math.ceil(pool / ui.per));
  const n = Math.min(ui.n, maxSets);
  const data = randLoad(cat);
  const seg = (name, val, label, on, dis) => `<button class="wsm-mode-btn${on ? ' active' : ''}" data-rand="${name}" data-val="${val}"${dis ? ' disabled' : ''}>${label}</button>`;
  const exReady = !!randEx;
  const scope = randScope(cat);
  const rows = data.batches.map((b) => {
    const nq = b.sets.reduce((a, st) => a + st.length, 0);
    return `<div class="rand-batch"><span class="rand-batch-name">${b.d}　${WSM_MODE_SHORT[b.line]}・${RAND_FORM[b.form]}・${nq}問${b.scope ? `・範囲: ${randEsc(b.scope)}` : ''}</span>` +
      b.sets.map((st, i) => `<button class="btn-bulk-print rand-set${b.done && b.done[i] ? ' done' : ''}" data-rand="set" data-id="${b.id}" data-si="${i}" title="${st.length}問">${i + 1}${b.done && b.done[i] ? ' ✓' : ''}</button>`).join('') +
      `<button class="rand-del" data-rand="del" data-id="${b.id}" title="このテストの記録を消す（○×は消えません）">🗑</button></div>`;
  }).join('');
  return `<div class="pick-bar pick-bar-on rand-bar">
      <div class="rand-row"><span class="rand-label">範囲</span>
        ${scope.n ? `<b class="rand-scope">${randEsc(scope.label)}</b><span class="rand-note">（上の「選んで印刷」で選んでいるページの中だけから出します）</span>`
          : `全部<span class="rand-note">（範囲をしぼるときは、上の「☑ 選んで印刷」でページを選んでから作る）</span>`}</div>
      <div class="rand-row"><span class="rand-label">対象</span>
        ${seg('line', 'below50', `正答率50%未満（${cnt('below50', ui.form)}問）`, ui.line === 'below50')}
        ${seg('line', 'below67', `正答率66%未満（${cnt('below67', ui.form)}問）`, ui.line === 'below67')}</div>
      <div class="rand-row"><span class="rand-label">形</span>
        ${seg('form', 'book', `本の問題（${cnt(ui.line, 'book')}問）`, ui.form === 'book')}
        ${seg('form', 'ex', exReady ? `例文の問題（${cnt(ui.line, 'ex')}問）` : '例文の問題（読みこみ中…）', ui.form === 'ex', !exReady)}</div>
      <div class="rand-row"><span class="rand-label">数</span>
        <input class="pick-num" type="number" inputmode="numeric" min="5" max="40" step="5" value="${ui.per}" data-rand="per"> 問ずつ ×
        <input class="pick-num" type="number" inputmode="numeric" min="1" max="${maxSets}" value="${n}" data-rand="n"> セット
        <span class="rand-note">（最大${maxSets}セット・セットどうしで同じ問題は出ません）</span></div>
      <div class="rand-row"><label class="rand-check"><input type="checkbox" data-rand="excl"${ui.excl ? ' checked' : ''}> 前に作ったテストに出した問題は入れない</label>
        <span class="rand-actions"><button class="btn-bulk-print" data-rand="make"${pool ? '' : ' disabled'}>🎲 テストを作る（${Math.min(pool, ui.per * n)}問）</button>
        <button class="btn-pick-sub" data-rand="close">閉じる</button></span></div>
      ${rows ? `<div class="rand-list"><div class="rand-list-head">作ったテスト（番号をタップ → 問題・解答の印刷と○×の入力。○×は元の問題に記録されます）</div>${rows}</div>` : ''}
    </div>`;
}
function bindRandBar(cat, list) {
  const ui = randUIOf(cat);
  list.querySelectorAll('[data-rand]').forEach((el) => {
    const act = el.dataset.rand;
    if (act === 'per' || act === 'n') {
      el.addEventListener('change', () => {
        const v = Math.round(+el.value) || 0;
        if (act === 'per') ui.per = Math.min(40, Math.max(5, v || 20)); else ui.n = Math.max(1, v || 1);
        renderUnits();
      });
      return;
    }
    if (act === 'excl') { el.addEventListener('change', () => { ui.excl = el.checked; renderUnits(); }); return; }
    el.addEventListener('click', () => {
      if (act === 'open') { ui.open = true; renderUnits(); randExLoad().then(() => { if (state.category === cat && !state.current) renderUnits(); }).catch((e) => console.warn('rand_ex load fail', e)); }
      else if (act === 'close') { ui.open = false; renderUnits(); }
      else if (act === 'line' || act === 'form') { ui[act] = el.dataset.val; renderUnits(); }
      else if (act === 'make') randCreate(cat);
      else if (act === 'set') openRandSet(cat, el.dataset.id, +el.dataset.si, el);
      else if (act === 'del') {
        if (!confirm('このテストの記録を消しますか？（入力ずみの○×は消えません。消すと、その問題がまたテストに出るようになります）')) return;
        const data = randLoad(cat);
        data.batches = data.batches.filter((b) => b.id !== el.dataset.id);
        randSave(cat, data); renderUnits();
      }
    });
  });
}
function randCreate(cat) {
  const ui = randUIOf(cat);
  const pool = randPool(cat, ui.line, ui.form, ui.excl);
  if (!pool.length) { alert('対象の問題がありません'); return; }
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const nSets = Math.min(ui.n, Math.ceil(pool.length / ui.per));
  const uOrder = {}; unitsOf(cat).forEach((u, i) => { uOrder[u.id] = i; });
  const kOrder = (id, k) => questionKeys(state.unitCache[id]).indexOf(k);
  const sets = [];
  for (let i = 0; i < nSets; i++) {
    const st = pool.slice(i * ui.per, (i + 1) * ui.per);
    st.sort((a, b) => (uOrder[a[0]] - uOrder[b[0]]) || (kOrder(a[0], a[1]) - kOrder(b[0], b[1])));   // 選ぶのはランダム・並べるのは本の順
    if (ui.form === 'ex') st.forEach((it) => it.push(Math.floor(Math.random() * randEx[it[0]][it[1]].length)));
    sets.push(st);
  }
  const now = new Date();
  const data = randLoad(cat);
  data.batches.unshift({ id: 'r' + Date.now().toString(36), d: `${now.getMonth() + 1}/${now.getDate()}`, line: ui.line, form: ui.form, per: ui.per, sets, ...(randScope(cat).n ? { scope: randScope(cat).label } : {}) });
  data.batches = data.batches.slice(0, RAND_KEEP);
  randSave(cat, data);
  renderUnits();
}
// 本の問題: 列の幅（切りぬきの幅＋すき間。番号と単元IDが入る最低幅あり）
function randColW(sw, sc) { return Math.max(sw * sc + 26, 112); }
// 本の問題: 1枚に入るだけ右から詰める（幅と、解答用紙のマスの数の両方で区切る）
function randBookPages(items, cfg) {
  const availH = REVIEW_H - (cfg.qTop + 30) - 70 - 40, availW = (REVIEW_W - 40) - 2060;
  const crops = items.map((it) => _reviewQParts(it.qImg, it.unit.review[it.key]));
  const sc = Math.min(cfg.maxSc, availH / Math.max(...crops.map((c) => c.sh)));
  const pages = [];
  let cur = [], w = 0;
  items.forEach((it, i) => {
    const cw = randColW(crops[i].sw, sc);
    if (cur.length && (w + cw > availW || cur.length >= cfg.cols * cfg.rows)) { pages.push(cur); cur = []; w = 0; }
    cur.push(it); w += cw;
  });
  if (cur.length) pages.push(cur);
  return { pages, sc: Math.min(sc, ...crops.map((c) => (availW - 26) / c.sw)) };   // 1問で幅をこえる列があれば全体をちぢめる
}

// ---- 例文の問題の紙（B4横・縦書き・1枚20問まで。上=番号 → 例文 → 下=答えのわく）----
const RX_W = 4000, RX_H = 2828, RX_PER = 20;
const RX_SERIF = '"Hiragino Mincho ProN", "Yu Mincho", "YuMincho", "Noto Serif JP", serif';
const RX_SANS = '"Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif';
function rxVChar(ctx, ch, cx, y, fs) {   // 縦書きの1字（、。は右上・かっこ類と長音は横にたおす・小さいかなは右上寄せ）
  if ('、。，．'.includes(ch)) { ctx.fillText(ch, cx + fs * 0.6, y - fs * 0.55); return; }
  if ('「」『』（）()〔〕［］【】ー―…‥〜～－-：＝'.includes(ch)) {
    ctx.save(); ctx.translate(cx, y); ctx.rotate(Math.PI / 2); ctx.fillText(ch, 0, 0); ctx.restore(); return;
  }
  if ('ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ'.includes(ch)) { ctx.fillText(ch, cx + fs * 0.1, y - fs * 0.1); return; }
  ctx.fillText(ch, cx, y);
}
function rxWrap(chars, cap) {   // cap 字ごとに折る（行の頭に 、。」 や小さいかなが来るときは前の行に1字送る）
  const lines = [];
  let i = 0;
  while (i < chars.length) {
    let n = Math.min(cap, chars.length - i);
    if (i + n < chars.length && '、。，．」』）〕ぁぃぅぇぉっゃゅょァィゥェォッャュョー'.includes(chars[i + n].ch)) n++;
    lines.push(chars.slice(i, i + n));
    i += n;
  }
  return lines;
}
function drawExSheet(items, numFrom, headL, headR, withAnswers) {
  const cc = document.createElement('canvas');
  cc.width = RX_W; cc.height = RX_H;
  const ctx = cc.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, RX_W, RX_H);
  ctx.textBaseline = 'middle';
  // ---- 上: 題 ----
  ctx.fillStyle = '#111'; ctx.textAlign = 'left';
  ctx.font = `bold 60px ${RX_SANS}`;
  const t1 = headL + (withAnswers ? '　解答' : '');
  ctx.fillText(t1, 130, 130);
  const tw = ctx.measureText(t1).width;
  ctx.font = `42px ${RX_SANS}`;
  ctx.fillText(headR, 130 + tw + 50, 134);
  ctx.textAlign = 'right';
  ctx.fillText(withAnswers ? 'わくの下の小さい字＝元のページと問題番号' : '月　　日　　名前　　　　　　　　　', RX_W - 130, 134);
  ctx.strokeStyle = '#111'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(130, 190); ctx.lineTo(RX_W - 130, 190); ctx.stroke();
  ctx.textAlign = 'left'; ctx.font = `36px ${RX_SANS}`; ctx.fillStyle = '#333';
  ctx.fillText('線のついたカタカナは漢字に直そう（送りがなも書く）。□には入る字を書こう。〔　〕は意味のヒント。答えは下のわくに書く。', 130, 240);
  // ---- 列（右→左）----
  const pitch = (RX_W - 260) / RX_PER, xr = RX_W - 130;
  const yNum = 330, yTop = 400, yBot = 2040, cellTop = 2080, cellBot = 2610;
  items.forEach((it, i) => {
    const colR = xr - pitch * i, cx = colR - pitch / 2;
    ctx.fillStyle = '#111'; ctx.textAlign = 'center';
    ctx.font = `bold 46px ${RX_SANS}`;
    ctx.fillText(String(i + 1 + numFrom), cx, yNum);
    const ex = it.ex;
    const chars = [];
    for (const ch of ex.s[0]) chars.push({ ch, t: 'n' });
    for (const ch of ex.s[1]) chars.push({ ch, t: ch === '□' ? 'b' : (ex.m === 'k' ? 'k' : 'n') });
    for (const ch of ex.s[2]) chars.push({ ch, t: 'n' });
    const hint = ex.h ? [...`〔${ex.h}〕`].map((ch) => ({ ch, t: 'n' })) : [];
    // 字の大きさ: 列の幅に入るいちばん大きいもの
    const hfs = 38, hp = 41, hcap = Math.floor((yBot - yTop) / hp);
    const hLines = hint.length ? rxWrap(hint, hcap) : [];
    let fs = 44, lines = null;
    const capOf = (f) => Math.floor((yBot - yTop) / (f * 1.07)) - 1;
    const fits = (f, ls) => ls.length * f * 1.3 + hLines.length * 50 <= pitch - 8;
    for (const f of [60, 54, 48]) {            // まず1行に入る大きさをさがす
      if (chars.length <= capOf(f) && fits(f, [0])) { fs = f; lines = [chars]; break; }
    }
    if (!lines) for (const f of [60, 54, 48, 44]) {   // 入らなければ折る（行の長さをそろえて、最後の行に1〜2字だけ残さない）
      const nl = Math.ceil(chars.length / capOf(f));
      const ls = rxWrap(chars, Math.min(capOf(f), Math.ceil(chars.length / nl) + 1));
      if (fits(f, ls) || f === 44) { fs = f; lines = ls; break; }
    }
    const cp = fs * 1.07;
    let lx = colR - fs * 0.78;
    ctx.strokeStyle = '#111';
    for (const ln of lines) {
      ctx.font = `${fs}px ${RX_SERIF}`;
      ln.forEach((c, j) => {
        const y = yTop + cp * (j + 0.5);
        if (c.t === 'b') { ctx.lineWidth = 4; ctx.strokeRect(lx - fs * 0.44, y - fs * 0.46, fs * 0.88, fs * 0.92); return; }
        rxVChar(ctx, c.ch, lx, y, fs);
        if (c.t === 'k') { ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(lx + fs * 0.62, y - cp / 2); ctx.lineTo(lx + fs * 0.62, y + cp / 2); ctx.stroke(); }
      });
      lx -= fs * 1.3;
    }
    lx += fs * 0.65 - 25;
    ctx.fillStyle = '#444';
    for (const ln of hLines) {
      ctx.font = `${hfs}px ${RX_SANS}`;
      ln.forEach((c, j) => rxVChar(ctx, c.ch, lx, yTop + hp * (j + 0.5), hfs));
      lx -= 50;
    }
    // 答えのわく
    ctx.strokeStyle = '#111'; ctx.lineWidth = 4;
    ctx.strokeRect(colR - pitch + 9, cellTop, pitch - 18, cellBot - cellTop);
    if (withAnswers) {
      const ans = [...ex.a];
      const afs = Math.min(100, Math.floor((cellBot - cellTop - 30) / ans.length));
      ctx.fillStyle = HG_ORANGE; ctx.font = `bold ${afs}px ${RX_SANS}`;
      ans.forEach((ch, j) => rxVChar(ctx, ch, cx, cellTop + 15 + afs * (j + 0.5), afs));
    }
    // 出典（元の単元と小問番号）: スキャンした用紙から元の問題に○×をひもづける
    ctx.fillStyle = '#86868b'; ctx.font = `23px ${RX_SANS}`;
    ctx.fillText(String(it.unitId), cx, cellBot + 34, pitch - 12);
    ctx.fillText(String(it.key), cx, cellBot + 64, pitch - 12);
  });
  return cc.toDataURL('image/jpeg', 0.9);
}

// ランダムテストの解説: 出た問題の解説カードを、元の単元の解説（units/{id}/kaisetsu.html）から問題の順に集める。
//   中身は元の解説と同じ。見出しの番号だけテストの番号に付けかえ、元のページと問題番号を右に小さく出す。
//   1枚のカードが2問ぶん（同音異義語の ㋐㋑・類義語の組 など）のときは1回だけ出して番号を並べる。
async function randKaisetsuHTML(u) {
  // ★2027-01-02 解き直しシートも同じ集め方（ユーザー要望）: 用紙1枚＝1つの見出し（randHeads）・番号は用紙の中の番号（it.n）。
  //   広尾の語彙は語群を作り直すので、カードの「（答え ケ）」をその用紙の語群の記号（it.sym）に書きかえる。
  const esc = (t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const groups = (u.randHeads || [u.title]).map((head) => ({ head, picked: [], seen: {}, none: [], sym: false }));
  for (let i = 0; i < u.randItems.length; i++) {
    const it = u.randItems[i], unit = state.unitCache[it.unitId];
    const g = groups[it.g || 0], num = it.n || i + 1;
    let hit = false;
    if (unit && unit.kaisetsu && window.KaisetsuFilter) {
      const url = `units/${unit.id}/${unit.kaisetsu}`;
      if (!_kaisetsuCache[url]) {
        const res = await fetch(url, { cache: 'no-cache' });
        if (res.ok) _kaisetsuCache[url] = await res.text();
      }
      if (_kaisetsuCache[url]) {
        const box = document.createElement('div');
        box.innerHTML = _kaisetsuCache[url];
        const qs = [];
        questionGroups(unit).forEach((gr) => gr.labels.forEach((l) => qs.push({ id: gr.head ? gr.head + l : l, dm: gr.head || '', dmLabel: '', group: '', label: l })));
        KaisetsuFilter.classify(box, qs, new Set([it.key])).cards.forEach((c, ci) => {
          if (!c.question || !c.ids || !c.ids.includes(it.key)) return;
          hit = true;
          const id = unit.id + '#' + ci;
          if (g.seen[id]) { g.seen[id].nums.push(num); return; }
          g.picked.push(g.seen[id] = { nums: [num], card: c.card, unitId: unit.id, sym: it.sym || '' });
        });
      }
    }
    if (!hit) g.none.push(num);
  }
  return groups.map((g) => {
    const cards = g.picked.map((p) => {
      const qid = p.card.querySelector('.qid');
      if (qid) {
        const src = document.createElement('span');
        src.className = 'type rand-src';
        src.textContent = `${p.unitId}・${qid.textContent.trim()}`;
        qid.textContent = p.nums.join('・');
        (p.card.querySelector('h2') || p.card).appendChild(src);
      }
      if (p.sym) p.card.querySelectorAll('.dg-mean').forEach((m) => {
        const h = m.innerHTML.replace(/（答え [ァ-ヶ]）/, `（答え ${p.sym}）`);
        if (h !== m.innerHTML) { m.innerHTML = h; g.sym = true; }
      });
      return p.card.outerHTML;
    }).join('\n');
    const symHTML = g.sym ? '<section class="card card-overview"><p>「答え」の記号は、この解き直しシートの語群の記号に直してあるよ。文の中の「語群の『…』」は、元の回の語群にあった意味の話（このシートの語群には無いこともある）。</p></section>' : '';
    const noneHTML = g.none.length ? `<section class="card card-overview"><p>${esc(g.none.join('・'))} は、元のページに解説がありません。</p></section>` : '';
    return `<div class="daimon"><h1 class="dtitle">${esc(g.head)}</h1>${symHTML}${cards}${noneHTML}</div>`;
  }).join('\n');
}

async function openRandSet(cat, batchId, si, btn) {
  commitGrades();
  const b = randLoad(cat).batches.find((x) => x.id === batchId);
  if (!b || !b.sets[si]) return;
  const label = btn ? btn.textContent : '';
  const setMsg = (m) => { if (btn) { btn.textContent = m; btn.disabled = true; } };
  try {
    setMsg('作成中…');
    if (b.form === 'ex') await randExLoad();
    const items = [];
    for (const [uid, key, ei] of b.sets[si]) {
      const unit = state.unitCache[uid];
      if (!unit) continue;
      const it = { unitId: uid, key, short: unit.short || unit.title, unit };
      if (b.form === 'ex') {
        const exs = randEx[uid] && randEx[uid][key];
        if (!exs) continue;                       // 問題データを作り直して無くなった例文は出さない
        it.ex = exs[Math.min(ei || 0, exs.length - 1)];
      } else if (!(unit.review && unit.review[key])) continue;
      items.push(it);
    }
    if (!items.length) { alert('このテストの問題が見つかりません'); return; }
    const modeLabel = WSM_MODE_SHORT[b.line];
    const setLabel = `セット${si + 1}`;   // 紙に印字（本の問題は続けて「1／2」＝そのセットの何枚目か）
    const qPages = [], aPages = [];
    if (b.form === 'ex') {
      for (let i = 0; i < items.length; i += RX_PER) {
        const pg = items.slice(i, i + RX_PER);
        const hl = `${cat.name} ランダムテスト（例文）`, hr = `${modeLabel}　${b.d}　${setLabel}`;
        qPages.push({ full: drawExSheet(pg, i, hl, hr, false) });
        aPages.push({ full: drawExSheet(pg, i, hl, hr, true) });
      }
    } else {
      const uids = [...new Set(items.map((it) => it.unitId))];
      const imgs = {};
      let done = 0;
      for (const uid of uids) {
        const unit = state.unitCache[uid];
        setMsg(`${++done}/${uids.length}`);
        imgs[uid] = { q: await loadImage(imgURL(unit, unit.questionPages[0].full)), a: await loadImage(imgURL(unit, unit.answerPages[0].full)) };
      }
      items.forEach((it) => { it.qImg = imgs[it.unitId].q; it.aImg = imgs[it.unitId].a; });
      const { pages, sc } = randBookPages(items, RAND_CFG[cat.id]);
      let from = 0;
      pages.forEach((pg, pi) => {
        const cfg = Object.assign({}, RAND_CFG[cat.id], { sc, numFrom: from, per: pg.length, titleWord: `ランダムテスト ${b.d} ${setLabel}` });
        qPages.push({ full: drawReviewSheet(pg, pi + 1, pages.length, modeLabel, false, cfg, cat.name) });
        aPages.push({ full: drawReviewSheet(pg, pi + 1, pages.length, modeLabel, true, cfg, cat.name) });
        from += pg.length;
      });
    }
    const reviewItems = {};
    items.forEach((it, i) => { reviewItems[String(i + 1)] = { unitId: it.unitId, key: it.key }; });
    const unit = {
      id: `${cat.id.toUpperCase()}-RAND`, title: `ランダムテスト ${b.d} セット${si + 1}${b.sets.length > 1 ? `（全${b.sets.length}セット）` : ''}（${modeLabel}・${RAND_FORM[b.form]}・${items.length}問）`,   // 「1／2」は紙の「何枚目」とまぎらわしいので「セット1」（2026-12-30）
      category: (unitsOf(cat)[0] || {}).category || 'kanji-kaname', questionPages: qPages, answerPages: aPages,
      questionGroups: [{ head: '', labels: items.map((_, i) => String(i + 1)) }], reviewItems, print2up: false,
      randRef: { cat: cat.id, id: b.id, si },
      randItems: items.map((it) => ({ unitId: it.unitId, key: it.key })),
      kaisetsu: items.some((it) => it.unit.kaisetsu) ? 'rand' : '',   // 解説タブ = 出た問題の解説カードを元の単元から集める（randKaisetsuHTML）
    };
    wsmFilter = 'all';
    state.current = unit;
    state.showingAnswer = false;
    state.showingKaisetsu = false;
    $('#unit-title').textContent = unit.title;
    renderGradeTable();
    updateModeBar();
    restoreWsmTableHeight();
    renderPages();
    updateTabUI();
    showScreen('screen-unit');
    $('#wsm-pages').scrollTop = 0;
  } catch (e) {
    console.error(e);
    alert('テストの作成に失敗しました（読み込みエラー）');
  } finally {
    if (btn) { btn.textContent = label; btn.disabled = false; }
  }
}

// ---- 単元を開く（即・問題ページ） ----
async function openUnit(id) {
  commitGrades();          // 前の単元の仮選択を確定
  wsmFilter = 'all';
  let unit = state.unitCache[id];
  if (!unit) {
    const res = await fetch(`units/${id}/unit.json`, { cache: 'no-store' });
    unit = await res.json();
    state.unitCache[id] = unit;
  }
  state.current = unit;
  state.showingAnswer = false;
  state.showingKaisetsu = false;
  $('#unit-title').textContent = unit.title;
  renderGradeTable();
  updateModeBar();
  restoreWsmTableHeight();
  renderPages();
  updateTabUI();
  showScreen('screen-unit');
  $('#wsm-pages').scrollTop = 0;
}

// ---- タブ切替（問題/解答） ----
function setTab(showAnswer) {
  if (!state.current || (state.showingAnswer === showAnswer && !state.showingKaisetsu)) return;
  state.showingAnswer = showAnswer;
  state.showingKaisetsu = false;
  applyTabVisibility();
  updateTabUI();
  $('#wsm-pages').scrollTop = 0;
}
function updateTabUI() {
  $('#wsm-tab-q').classList.toggle('active', !state.showingAnswer && !state.showingKaisetsu);
  $('#wsm-tab-a').classList.toggle('active', state.showingAnswer && !state.showingKaisetsu);
  const tk = document.getElementById('wsm-tab-k');
  if (tk) {
    tk.style.display = (state.current && state.current.kaisetsu) ? '' : 'none';
    tk.classList.toggle('active', !!state.showingKaisetsu);
  }
}
function applyTabVisibility() {
  const showQ = !state.showingAnswer && !state.showingKaisetsu, showA = state.showingAnswer && !state.showingKaisetsu;
  document.querySelectorAll('#wsm-pages .wsm-page[data-pt="q"]').forEach((e) => e.style.display = showQ ? '' : 'none');
  document.querySelectorAll('#wsm-pages .wsm-page[data-pt="a"]').forEach((e) => e.style.display = showA ? '' : 'none');
  document.querySelectorAll('#wsm-pages .wsm-page[data-pt="k"]').forEach((e) => e.style.display = state.showingKaisetsu ? '' : 'none');
}

// ---- ページ画像の描画（フル解像度・遅延読み込み） ----
// print2up の単元（縦長ページを印刷でB4横2面付けするもの）は、画面表示も印刷と同じ
// 2ページ見開き（縦書きの読み順=奇数ページを右・次ページを左）で並べる。
// 縦ページを1枚ずつ横幅いっぱいに出すと拡大されすぎるため（2026-09-07 ユーザー要望）。
function pagesHTML(pages, pt, label, twoUp, marks, spreads) {
  const img = (p, i) => {
    const tag = `<img src="${imgURL(state.current, p.full)}" loading="lazy" alt="${label}${i + 1}">`;
    return (pt === 'q' && i === 0 && marks) ? `<div class="kanji-wrap">${tag}${marks}</div>` : tag;
  };
  const hide = pt === 'a' ? ' style="display:none"' : '';
  const note = pt === 'q' && marks ? '（赤枠=対象問題）' : '';
  // ★2026-09-15 冊子（B5縦）は本来の見開き（B4横・右綴じ＝右が若い番号）で表示: unit.json spreads
  //   要素 [i] = 横長1ページを1面 / [right, left] = 見開き（null = 白ページ）
  if (spreads && spreads.length) {
    const half = (idx) => idx == null ? '<div class="wsm-spread-half wsm-spread-blank"></div>'
      : `<div class="wsm-spread-half">${img(pages[idx], idx)}</div>`;
    return spreads.map((g) => {
      const nums = g.filter((x) => x != null).map((x) => x + 1).join('・');
      if (g.length === 1) return `
      <div class="wsm-page" data-pt="${pt}"${hide}>
        <div class="wsm-page-label">${label} ${nums} / ${pages.length}${note}</div>
        ${img(pages[g[0]], g[0])}
      </div>`;
      return `
      <div class="wsm-page" data-pt="${pt}"${hide}>
        <div class="wsm-page-label">${label} ${nums} / ${pages.length}（見開き）${note}</div>
        <div class="wsm-spread">${half(g[1])}${half(g[0])}</div>
      </div>`;
    }).join('');
  }
  if (!twoUp) {
    return pages.map((p, i) => `
      <div class="wsm-page" data-pt="${pt}"${hide}>
        <div class="wsm-page-label">${label} ${i + 1} / ${pages.length}${note}</div>
        ${img(p, i)}
      </div>`).join('');
  }
  let out = '';
  for (let i = 0; i < pages.length; i += 2) {
    const lbl = pages[i + 1] ? `${label} ${i + 1}・${i + 2} / ${pages.length}` : `${label} ${i + 1} / ${pages.length}`;
    out += `
      <div class="wsm-page" data-pt="${pt}"${hide}>
        <div class="wsm-page-label">${lbl}${note}</div>
        <div class="wsm-spread">
          <div class="wsm-spread-half">${pages[i + 1] ? img(pages[i + 1], i + 1) : ''}</div>
          <div class="wsm-spread-half">${img(pages[i], i)}</div>
        </div>
      </div>`;
  }
  return out;
}
function renderPages() {
  const u = state.current;
  const el = $('#wsm-pages-inner');
  const marks = kanjiMarksHTML(u, wsmFilter);
  // 見開き対象は印刷と同じ判定: 問題タブは cellRects（漢字特訓の合成横長1枚）を除き print2up、
  // 解答タブは print2up（漢字特訓の 解答+解いた原本 もペア）
  const q2up = !!u.print2up && !u.cellRects;
  const a2up = !!u.print2up;
  const sp = u.spreads || {};
  el.innerHTML =
    pagesHTML(u.questionPages || [], 'q', '問題', q2up, sp.q ? '' : marks, sp.q) +
    pagesHTML(u.answerPages || [], 'a', '解答', a2up, '', sp.a);
  // ★2026-09-15 解説（HTML断片 units/{id}/kaisetsu.html）: 解答タブの末尾に付ける（社会v2/理科v2と同じ型）
  if (u.kaisetsu) {
    el.insertAdjacentHTML('beforeend',
      `<div class="wsm-page wsm-kaisetsu-wrap" data-pt="k" style="display:none" id="wsm-kaisetsu">
         <div class="wsm-page-label">解説</div>
         <div class="kaisetsu-toolbar">
           <span class="kaisetsu-toolbar-title">${u.reviewRef ? '解説（この解き直しシートに出た問題の解説を、元のページから集めたもの。用紙1枚ごとにまとめてあり、番号は用紙の番号・右の小さい字が元のページと問題番号）。右上の「🖨 印刷」で解説を印刷（B4横）' : u.randRef ? '解説（このテストに出た問題の解説を、元のページから集めたもの。番号はテストの番号・右の小さい字が元のページと問題番号）。右上の「🖨 印刷」で解説を印刷（上の問題選択で絞った問題だけ・B4横）' : /^HG-C/.test(u.id) ? '解説（答えを入れた文 → 決め手 → 三つの言葉の意味）。右上の「🖨 印刷」で解説を印刷（上の問題選択で絞った問題だけ・B4横）' : /^HG-B/.test(u.id) ? '解説（言葉と読み → 意味と例文 → どんな場面の言葉か → 読むときの手がかり）。右上の「🖨 印刷」で解説を印刷（上の問題選択で絞った問題だけ・B4横）' : /^HG-N/.test(u.id) ? '解説（言葉と読み → 意味と例文3つ → どんな気持ちか → 使い方・似た言葉とのちがい）。右上の「🖨 印刷」で解説を印刷（上の問題選択で絞った問題だけ・B4横）' : /^HG-S/.test(u.id) ? '解説（言葉と読み → 意味と例文3つ → どんな人か → 使い方・反対の言葉／見方を変えた言葉）。右上の「🖨 印刷」で解説を印刷（上の問題選択で絞った問題だけ・B4横）' : u.category === 'hiroo-goi' ? '解説（言葉と□の字 → 意味と例文 → どんな場面の言葉か → 使い方・まぎらわしい意味）。右上の「🖨 印刷」で解説を印刷（上の問題選択で絞った問題だけ・B4横）' : (u.category === 'kanji-kaname' || u.category === 'knowledge' || /知識|語彙/.test(u.tag || '')) ? '解説（決め手の字 → 意味と本の例文 → なぜその字か → 見分け方）。右上の「🖨 印刷」で解説を印刷（上の問題選択で絞った組だけ・B4横）' : '解説（① 聞き方 → ② 型ごとの見出し → ③ 答えの作り方 → 答え → 今回）。右上の「🖨 印刷」で解説を印刷（上の問題選択で絞った小問だけ・B4横）'}</span>
         </div>
         <div class="kaisetsu-target-note" id="wsm-kaisetsu-note" style="display:none"></div>
         <div class="kaisetsu" id="wsm-kaisetsu-body"><p class="kaisetsu-loading">解説を読み込み中…</p></div>
       </div>`);
    loadWsKaisetsu();
  }
  applyTabVisibility();
}

// ---- 解説（解答タブ末尾）----
// 断片は本体repoの units/{id}/kaisetsu.html（画像repoではない）。単元ごとに1回だけ fetch してキャッシュ
const _kaisetsuCache = {};
function wsKaisetsuURL() {
  const u = state.current;
  if (!u || !u.kaisetsu) return null;
  if (u.randRef) return `rand:${u.randRef.cat}:${u.randRef.id}:${u.randRef.si}`;   // ランダムテスト: 出た問題の解説カードを集めたもの（キャッシュの名前）
  if (u.reviewRef) return `review:${u.id}:${u.reviewRef}`;   // 解き直しシート: 同じ集め方
  return `units/${u.id}/${u.kaisetsu}`;
}
async function loadWsKaisetsu() {
  const url = wsKaisetsuURL();
  const body = document.getElementById('wsm-kaisetsu-body');
  if (!url || !body) return;
  try {
    if (!_kaisetsuCache[url]) {
      if (state.current && state.current.randItems) _kaisetsuCache[url] = await randKaisetsuHTML(state.current);
      else {
        const res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        _kaisetsuCache[url] = await res.text();
      }
    }
    if (document.getElementById('wsm-kaisetsu-body') === body) {
      body.innerHTML = _kaisetsuCache[url];
      // 目次リンク(#一 等)は location.hash（画面ルーティング）を変えずにブロック内スクロール
      body.querySelectorAll(".toc a[href^='#']").forEach((a) => a.addEventListener('click', (ev) => {
        ev.preventDefault();
        const target = body.querySelector(`[id="${a.getAttribute('href').slice(1)}"]`);
        const pages = document.getElementById('wsm-pages');
        if (target && pages) pages.scrollTop = pages.scrollTop + target.getBoundingClientRect().top - pages.getBoundingClientRect().top - 6;
      }));
      applyKaisetsuFilterMarks();
    }
  } catch (e) {
    body.innerHTML = `<p class="kaisetsu-loading">解説を読み込めませんでした（${e.message}）</p>`;
  }
}
// ★2026-09-20 解説の対象絞り込み（kaisetsu_filter.js・全アプリ共通）: 小問キー（head+label）→ {id, dm, label}
function wsKaisetsuQuestions() {
  const u = state.current;
  const out = [];
  if (!u) return out;
  questionGroups(u).forEach((g) => g.labels.forEach((l) =>
    out.push({ id: g.head ? g.head + l : l, dm: g.head || '', dmLabel: '', group: '', label: l })));
  return out;
}
function wsKaisetsuTargetIds() {
  const u = state.current;
  if (!u || wsmFilter === 'all') return null;
  return new Set(targetKeys(u, wsmFilter));
}
// 画面の解説: 問題選択（全問以外）のときは対象外カードを薄くし、上に件数を出す
function applyKaisetsuFilterMarks() {
  const body = document.getElementById('wsm-kaisetsu-body');
  const note = document.getElementById('wsm-kaisetsu-note');
  if (!body || !window.KaisetsuFilter || !body.querySelector('.card')) return;
  const ids = wsKaisetsuTargetIds();
  const r = KaisetsuFilter.markCards(body, wsKaisetsuQuestions(), ids);
  if (!note) return;
  if (!ids) { note.style.display = 'none'; note.textContent = ''; return; }
  note.style.display = '';
  note.textContent = `${WSM_MODE_SHORT[wsmFilter] || wsmFilter}: 対象の解説 ${r.kept} / ${r.total} 問（薄いカードは対象外。印刷は対象の問だけ・全体像は含む）`;
}
// 「解説」タブ: 問題／解答／解説の3タブ目（2026-09-20・旧「解説へ▼」ジャンプは廃止）
function setTabKaisetsu() {
  if (!state.current || state.showingKaisetsu) return;
  state.showingAnswer = true;
  state.showingKaisetsu = true;
  applyTabVisibility();
  updateTabUI();
  $('#wsm-pages').scrollTop = 0;
}
// 解説の印刷: B4横・2段組（他の解答解説と同じ紙）。画像の印刷（.pg）とは別に HTML をそのまま流す
async function printWsKaisetsu() {
  const url = wsKaisetsuURL();
  if (!url) return;
  if (!_kaisetsuCache[url]) await loadWsKaisetsu();
  const html = _kaisetsuCache[url];
  if (!html) { alert('解説がまだ読み込めていません'); return; }
  const body = document.getElementById('print-overlay-body');
  if (!body) return;
  _resetPrintOverlay();
  const u = state.current;
  // ★2026-09-20 上の問題選択（全問以外）なら対象の小問のカードだけ残す（大問見出し・全体像・まとめは残す）
  let printHTML = html, sub = '';
  const ids = wsKaisetsuTargetIds();
  if (ids && window.KaisetsuFilter) {
    const r = KaisetsuFilter.filterHTML(html, wsKaisetsuQuestions(), ids);
    if (r.kept === 0) { alert('いまの問題選択に対象の解説はありません（「全ての問題」に戻すか、別の選択にしてください）'); return; }
    printHTML = r.html;
    sub = `${WSM_MODE_SHORT[wsmFilter] || wsmFilter}の解説（${r.kept} / ${r.total} 問）`;
  }
  const title = (u.randRef || u.reviewRef) ? `${state.category ? state.category.name + ' ' : ''}${u.title} 解説` : `${u.id} ${u.title || ''} 解説`;
  let style = document.getElementById('dynamic-print-page');
  if (!style) { style = document.createElement('style'); style.id = 'dynamic-print-page'; document.head.appendChild(style); }
  if (kfitUnit(u) && kfitSupported()) {   // ★2026-11-26 広尾の語彙: 表裏1枚のページ箱（kfitBuild）
    body.innerHTML = `<div class="kp">${kfitBuild(printHTML, !sub, sub ? `〔${WSM_MODE_SHORT[wsmFilter] || wsmFilter}〕` : '')}</div>`;
    style.textContent = `@page { size: B4 landscape; margin: 5mm; }`;
  } else {
    body.innerHTML = `<div class="kp"><div class="kp-title">${title}</div>${sub ? `<div class="kp-sub">${sub}</div>` : ''}<div class="kaisetsu kaisetsu-print">${printHTML}</div></div>`;
    style.textContent = `@page { size: B4 landscape; margin: 12mm 12mm 12mm 12mm; }`;
  }
  requestAnimationFrame(() => { try { window.print(); } catch (e) { console.warn('print err', e); } });
}

// ---- 正誤表（両タブ共通・常時表示。○×は複数回記録: タップ=仮選択→放置/遷移で確定） ----
function renderGradeTable() {
  const u = state.current;
  const el = $('#wsm-table');
  if (!u) { el.innerHTML = ''; return; }
  const grades = gradesFor(u);
  const prevScroll = el.scrollTop;
  if (!questionKeys(u).length) {   // 閲覧用（説明ページ・実践問題）: 正誤表なし
    el.innerHTML = `<div class="wsm-view-note">${u.view ? 'このページは閲覧用です（正誤表なし）' : ''}</div>`;
    return;
  }
  el.innerHTML = questionGroups(u).map((g) => {
    const subs = g.labels.map((label) => {
      const key = g.head ? g.head + label : label;
      const st = gradeStat(grades, key);
      let tint = '';
      if (st.a > 0) {
        const acc = st.c / st.a;
        tint = acc >= 0.999 ? 'sub-perfect' : acc >= 0.5 ? 'sub-mid' : 'sub-low';
      }
      const dim = wsmFilter !== 'all' && !keyMatchesMode(grades, key, wsmFilter) ? 'ws-dim' : '';
      const pend = pendingGrades[key] || '';
      const cnt = st.a > 0 ? `${st.c}/${st.a}` : '';
      const keyEsc = key.replace(/"/g, '&quot;');
      return `<span class="wsm-sub ${tint} ${dim}" data-key="${keyEsc}">
        <span class="wsm-sub-label">${label}</span>
        <button class="wsm-qc-btn ok ${pend === 'o' ? 'selected' : ''}" data-v="o">○</button>
        <button class="wsm-qc-btn ng ${pend === 'x' ? 'selected' : ''}" data-v="x">✕</button>
        <span class="wsm-sub-count">${cnt}</span>
      </span>`;
    }).join('');
    return `<div class="wsm-daimon">
      ${g.head ? `<div class="wsm-daimon-head">${g.head}</div>` : ''}
      <div class="wsm-sub-row">${subs}</div>
    </div>`;
  }).join('');
  el.scrollTop = prevScroll;
  el.querySelectorAll('.wsm-qc-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      markGrade(btn.closest('.wsm-sub').dataset.key, btn.dataset.v);
    });
  });
}

// ==============================
// 正誤表の高さ: ドラッグバーで可変（最小〜画面の半分）＋「広げる」は半分まで
// ==============================
const WSM_TABLE_MIN_H = 34;
function wsmTableMaxH() { return Math.max(200, Math.round(window.innerHeight * 0.5)); }   // 非表示時ガード200px
function wsmTableDefaultH() { return 64; }
function setWsmTableHeight(h, persist) {
  const t = $('#wsm-table');
  if (!t) return;
  h = Math.max(WSM_TABLE_MIN_H, Math.min(wsmTableMaxH(), Math.round(h)));
  t.style.maxHeight = h + 'px';
  t.style.height = h + 'px';
  const chev = document.querySelector('#wsm-table-toggle .wsm-table-chev');
  const big = h >= wsmTableMaxH() - 2;
  if (chev) chev.textContent = big ? '△ 閉じる' : '▽ 広げる';
  if (persist) { try { localStorage.setItem('wsm-table-h', String(h)); } catch (e) {} }
}
function restoreWsmTableHeight() {
  let h = wsmTableDefaultH();
  try { const s = parseInt(localStorage.getItem('wsm-table-h') || '', 10); if (s > 0) h = s; } catch (e) {}
  setWsmTableHeight(h, false);
}
function toggleWsmTableHeight() {
  const t = $('#wsm-table');
  if (!t) return;
  const cur = t.getBoundingClientRect().height;
  if (cur >= wsmTableMaxH() - 2) setWsmTableHeight(wsmTableDefaultH(), true);
  else setWsmTableHeight(wsmTableMaxH(), true);
}
function initWsmDivider() {
  const bar = $('#wsm-divider');
  const t = $('#wsm-table');
  if (!bar || !t || bar._init) return;
  bar._init = true;
  let startY = 0, startH = 0, dragging = false;
  const onMove = (ev) => {
    if (!dragging) return;
    ev.preventDefault();
    setWsmTableHeight(startH + (ev.clientY - startY), false);
  };
  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    bar.classList.remove('dragging');
    setWsmTableHeight(t.getBoundingClientRect().height, true);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
  };
  bar.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    dragging = true;
    startY = ev.clientY;
    startH = t.getBoundingClientRect().height;
    bar.classList.add('dragging');
    try { bar.setPointerCapture(ev.pointerId); } catch (e) {}
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
}

// ==============================
// 印刷（表示中タブ）: デイリーサピックスはB4横に2ページ/枚（縦書き=右→左）、
// Weekly SapiX（横長画像）は1画像=1ページ
// ==============================
const imageCache = {};
function loadImage(src) {
  if (imageCache[src]) return Promise.resolve(imageCache[src]);
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (/^https?:/.test(src)) img.crossOrigin = 'anonymous';
    img.onload = () => { imageCache[src] = img; resolve(img); };
    img.onerror = reject;
    img.src = src;
  });
}

async function printCurrentTab() {
  const u = state.current;
  if (!u) return;
  if (state.showingKaisetsu) return printWsKaisetsu();   // ★2026-09-20 解説タブ中の右上「印刷」＝解説（対象の問だけ）
  if (!state.showingAnswer && u.cellRects) {   // 漢字特訓: 合成1枚＋対象マスの赤枠
    try {
      const img = await loadImage(imgURL(u, u.questionPages[0].full));
      _openPrintOverlay([drawKanjiSheet(img, u, targetKeys(u, wsmFilter))]);
    } catch (e) { alert('画像の読み込みに失敗しました'); }
    return;
  }
  if (state.showingAnswer && ittaiUnit(u)) {   // 漢字の要の解答: 一体型（一覧の「解答を印刷」と同じ紙）
    try {
      const it = await ittaiSheet(u, targetKeys(u, wsmFilter));
      if (it) { _openPrintOverlay([it]); return; }
    } catch (e) { console.warn('ittai fail', e); }
  }
  const pages = state.showingAnswer ? u.answerPages : u.questionPages;
  if (!pages || !pages.length) return;
  const imgs = [], loaded = [];
  for (const p of pages) {
    try { imgs.push(await loadImage(imgURL(u, p.full))); loaded.push(p); } catch (e) {}
  }
  if (!imgs.length) { alert('画像の読み込みに失敗しました'); return; }
  const single = (img) => {
    const cc = document.createElement('canvas');
    cc.width = img.width; cc.height = img.height;
    cc.getContext('2d').drawImage(img, 0, 0);
    return cc.toDataURL('image/jpeg', 0.92);
  };
  const sp = (u.spreads || {})[state.showingAnswer ? 'a' : 'q'];
  const dataURLs = sp && sp.length
    ? sp.map((g) => g.length === 1 ? single(imgs[g[0]]) : _sheet2up(g[0] == null ? null : imgs[g[0]], g[1] == null ? null : imgs[g[1]]))
    : (u.print2up ? build2upSheets(imgs)
      : imgs.map((img, i) => markBlackRed(single(img), state.showingAnswer && isBlackRedPage(u, loaded[i]))));
  _openPrintOverlay(dataURLs);
}

// 縦長ページ2枚を1枚のB4横シートへ（縦書きの読み順=1枚目を右・2枚目を左）
function build2upSheets(imgs) {
  const out = [];
  for (let i = 0; i < imgs.length; i += 2) out.push(_sheet2up(imgs[i], imgs[i + 1] || null));
  return out;
}
// 見開き1枚（右・左のどちらかが null なら白）を B4横相当の1シートに合成
function _sheet2up(right, left) {
  const ref = right || left;
  const H = Math.max(right ? right.height : 0, left ? left.height : 0);
  const rw = right ? Math.round(right.width * H / right.height) : Math.round(ref.width * H / ref.height);
  const lw = left ? Math.round(left.width * H / left.height) : rw;
  const gutter = Math.round(H * 0.015);
  const W = rw + lw + gutter;
  const cc = document.createElement('canvas');
  cc.width = W; cc.height = H;
  const ctx = cc.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  if (right) ctx.drawImage(right, W - rw, 0, rw, H);
  if (left) ctx.drawImage(left, 0, 0, lw, H);
  return cc.toDataURL('image/jpeg', 0.92);
}

// ===== 漢字の要「解答を印刷」＝問題・解答一体型（2026-11-15 ユーザー要望: 一体型PDFと同じ紙をアプリから最新の正誤で出す）=====
// 左 = 解答用紙（ap_1 の左側・答えは橙＝赤い下敷きで隠れる）／右 = 本の問題面（qp_1 の右側・傾き補正）。
// keys（絞り込み中の対象小問）に青丸＝問題側の番号と解答側のマスの見出し。ページ全体が未解答なら丸のかわりに右上に青い「未解答」。
// 画像からしか決まらない値（切れ目 sx・傾き ang・丸の位置）は kaname_ittai.json（scripts/daily_print/kotoba_ittai_export.py）。
// 色・丸の大きさ・余白は scripts/daily_print/kotoba_ittai.py（一体型PDF）と同じ式。解いた用紙（solved_*）はこの紙には入れない。
const ITTAI_BLUE = 'rgb(0,90,230)';
const ITTAI_INK = [248, 135, 60];
const _readySheets = new Set();   // 濃度補正を済ませて組み立てたシート（_monoPrintDataURLs は素通し）
let _ittaiData = null;
function ittaiUnit(unit) { return !!(unit && unit.category === 'kanji-kaname' && !unit.view && !unit.reviewItems); }
async function loadIttai() {
  if (_ittaiData) return _ittaiData;
  try {
    const r = await fetch('kaname_ittai.json?v=1');
    if (r.ok) _ittaiData = await r.json();
  } catch (e) { console.warn('ittai data load fail', e); }
  return _ittaiData || {};
}
// 赤い答え → 橙（to_orange_sheet と同じ: 赤の画素とその 5x5 近傍を、G/B の暗さを濃さにして橙で塗り直す。黒い線のふちは塗らない）
function ittaiOrange(ctx, w, h) {
  if (w <= 0 || h <= 0) return;
  const id = ctx.getImageData(0, 0, w, h);
  const d = id.data, n = w * h;
  const sel = new Uint8Array(n), V = new Uint8Array(n), S = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = d[p], g = d[p + 1], b = d[p + 2];
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const mi = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const df = mx - mi;
    V[i] = mx; S[i] = mx ? Math.round(255 * df / mx) : 0;
    if (!df || S[i] < 40 || mx < 90) continue;
    let hh = mx === r ? 60 * (g - b) / df : mx === g ? 120 + 60 * (b - r) / df : 240 + 60 * (r - g) / df;
    if (hh < 0) hh += 360;
    const H = Math.round(hh / 2);   // OpenCV と同じ 0〜180
    if (H <= 25 || H >= 168) sel[i] = 1;
  }
  const tmp = new Uint8Array(n), near = new Uint8Array(n);   // 5x5 の広げ（横→縦）
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      if (sel[o + x]) { for (let k = Math.max(0, x - 2); k <= Math.min(w - 1, x + 2); k++) tmp[o + k] = 1; }
    }
  }
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      if (tmp[o + x]) { for (let k = Math.max(0, y - 2); k <= Math.min(h - 1, y + 2); k++) near[k * w + x] = 1; }
    }
  }
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if (!near[i]) continue;
    const gb = d[p + 1] < d[p + 2] ? d[p + 1] : d[p + 2];
    let a = (255 - gb) / 245; a = a > 1 ? 1 : a;
    if (V[i] < 90 || (S[i] < 20 && !sel[i])) a = 0;
    a = (a - 0.15) / 0.35; a = a < 0 ? 0 : a > 1 ? 1 : a;
    if (a > 0) {
      d[p] = 255 * (1 - a) + ITTAI_INK[0] * a; d[p + 1] = 255 * (1 - a) + ITTAI_INK[1] * a; d[p + 2] = 255 * (1 - a) + ITTAI_INK[2] * a;
    } else if (V[i] >= 200 && S[i] < 30) { d[p] = d[p + 1] = d[p + 2] = 255; }
  }
  ctx.putImageData(id, 0, 0);
}
function ittaiRing(ctx, box, W, H, lw, ox, oy) {
  const x0 = box[0] * W, y0 = box[1] * H, x1 = box[2] * W, y1 = box[3] * H;
  const ry = Math.max((y1 - y0) / 2 + W * 0.006, W * 0.011);
  const rx = Math.max((x1 - x0) / 2 + W * 0.006, ry);
  ctx.beginPath();
  ctx.ellipse(ox + (x0 + x1) / 2, oy + (y0 + y1) / 2, rx - lw / 2, ry - lw / 2, 0, 0, Math.PI * 2);   // PIL の outline は内側に太る
  ctx.stroke();
}
// keys = 青丸を付ける小問（'all' のときは空）。一体型にできない単元は null（＝今までどおりの解答印刷）
async function ittaiSheet(unit, keys) {
  if (!ittaiUnit(unit)) return null;
  const info = (await loadIttai())[unit.id];
  if (!info || !(unit.answerPages || []).length) return null;
  const grades = gradesFor(unit);
  const allq = questionKeys(unit);
  const unans = allq.length > 0 && allq.every((k) => gradeStat(grades, k).a === 0);
  const a = await loadImage(imgURL(unit, unit.answerPages[0].full));
  let W, H;
  const cc = document.createElement('canvas');
  let ctx;
  const rad = -(info.ang || 0) * Math.PI / 180;   // PIL rotate(ang)=反時計回り → canvas は時計回りが＋
  if (info.special) {
    // 座標の無い特殊ページ（筆順・部首など）: 答えの入った原本1枚を傾き補正して橙に
    W = a.width; H = a.height;
    cc.width = W; cc.height = H; ctx = cc.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    ctx.save(); ctx.translate(W / 2, H / 2); ctx.rotate(rad); ctx.drawImage(a, -W / 2, -H / 2); ctx.restore();
    ittaiOrange(ctx, W, H);
  } else {
    const q = await loadImage(imgURL(unit, unit.questionPages[0].full));
    W = q.width; H = q.height;
    if (a.width !== W || a.height < H) return null;
    const sx = Math.round(info.sx * W), rw = W - sx;
    cc.width = W; cc.height = H; ctx = cc.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    ctx.drawImage(a, 0, 0, sx, H, 0, 0, sx, H);
    ittaiOrange(ctx, sx, H);
    ctx.save();
    ctx.beginPath(); ctx.rect(sx, 0, rw, H); ctx.clip();
    ctx.translate(sx + rw / 2, H / 2); ctx.rotate(rad);
    ctx.drawImage(q, sx, 0, rw, H, -rw / 2, -H / 2, rw, H);
    ctx.restore();
  }
  if (PRINT_MONO) toMonoWhite(ctx, W, H);   // 問題の印刷と同じ濃度補正（色の付いた画素はそのまま）
  // B4 の縦横比に余白を足す（to_b4 と同じ。「未解答」は上の余白の右端・大きさは元画像の幅の 2.8%）
  const land = W >= H, ratio = land ? 364 / 257 : 257 / 364;
  const fs = Math.round(W * 0.028), need = unans ? Math.round(fs * 1.6) : 0;
  let top = land ? 0 : Math.round(H * 0.05), W2, H2, oy;
  for (let i = 0; i < 12; i++) {
    const h2 = H + top;
    if (W / h2 > ratio) { W2 = W; H2 = Math.round(W / ratio); } else { W2 = Math.round(h2 * ratio); H2 = h2; }
    oy = top + Math.floor((H2 - h2) / 2);
    if (oy >= need) break;
    top += need - oy + 2;
  }
  const ox = Math.floor((W2 - W) / 2);
  const out = document.createElement('canvas');
  out.width = W2; out.height = H2;
  const o = out.getContext('2d');
  o.fillStyle = '#fff'; o.fillRect(0, 0, W2, H2);
  o.drawImage(cc, ox, oy);
  cc.width = 0; cc.height = 0;
  if (unans) {
    o.fillStyle = ITTAI_BLUE; o.textAlign = 'right'; o.textBaseline = 'middle';
    o.font = `${fs}px "Hiragino Sans","Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif`;
    o.fillText('未解答', ox + W - Math.round(W * 0.02), oy / 2);
  } else if (!info.special && keys && keys.length) {
    const lw = Math.max(6, Math.floor(W * 0.0024));
    o.strokeStyle = ITTAI_BLUE; o.lineWidth = lw;
    const seen = new Set();
    for (const k of keys) {
      const qb = info.q && info.q[k];
      if (qb && !seen.has(qb.join())) { seen.add(qb.join()); ittaiRing(o, qb, W, H, lw, ox, oy); }   // サブキーは同じ列＝番号に1つ
      const ab = info.a && info.a[k];
      if (ab) ittaiRing(o, ab, W, H, lw, ox, oy);
    }
  }
  const url = out.toDataURL('image/jpeg', 0.92);
  out.width = 0; out.height = 0;
  if (!url || url.length < 1000) return null;   // iOS は空の canvas から "data:," を返すことがある
  _readySheets.add(url);
  return url;
}

// ---- プリントオーバーレイ（理科v2/社会v2と同方式・iPad対応） ----
// ★高さ上限は必ず物理mm(vh禁止)。vhはiOS Safariの印刷で端末ごとに換算が狂う。
let _printActiveBlobURLs = [];
function _dataURLtoBlobURL(dataURL) {
  const [head, b64] = dataURL.split(',');
  const mime = (head.match(/data:([^;]+)/) || [, 'image/png'])[1];
  const bin = atob(b64);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([buf], { type: mime }));
}
function _resetPrintOverlay() {
  const body = $('#print-overlay-body');
  if (body) body.innerHTML = '';
  _printActiveBlobURLs.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} });
  _printActiveBlobURLs = [];
}
function _setPrintPageGeometry(img) {
  const portrait = !!(img && img.naturalHeight > img.naturalWidth);
  const pageSize = portrait ? 'A4 portrait' : 'B4 landscape';
  // ★2026-10-28 ページ箱 .pg の縦横比（幅/高さ）。印刷可能領域（余白5mm）は 縦: A4 200×287・B4 247×354（高さ/幅 1.435/1.433）
  // 横: A4 287×200・B4 354×247（0.697/0.698）。幅は用紙の印刷幅に追随するので、A4/B4 どちらでも同じ比で収まる。
  // 少し低め（縦 1.425・横 0.690）にして丸めで次ページへ落ちないようにする。画像は箱に contain（style.css .pg img）
  // ★2026-12-24 縦は 1425→1400: 印刷ダイアログの余白を「なし」にすると紙の比は 1.414 で、1.425 の箱は次ページへはみ出した
  //   （A4 は余白3mm＝このプリンターの「最小」でもはみ出した）。1.400 なら余白 0mm から収まる。横 0.690 は余白 0〜8mm で収まる
  // ★2026-12-29 縦 1400→1370・横 690→660: ダイアログで余白「最小」＋「ヘッダーとフッター」ありだと、Chrome は上下の余白だけ約5mm 足す
  //   （このプリンターで 左右3mm・上下8mm＝A4 縦の印刷範囲 204×281 比1.377／A4 横 291×194 比0.666）→ 1.400／0.690 の箱は次の紙へはみ出して白紙がはさまった
  const ratio = portrait ? '1000 / 1370' : '1000 / 660';
  let style = document.getElementById('dynamic-print-page');
  if (!style) {
    style = document.createElement('style');
    style.id = 'dynamic-print-page';
    document.head.appendChild(style);
  }
  style.textContent =
    `@page { size: ${pageSize}; margin: 5mm; }\n` +
    `@media print { #print-overlay-body .pg { aspect-ratio: ${ratio} !important; } }`;
}
// ===== 印刷の濃度補正（2026-09-15 ユーザー要望: スキャン系プリントの印刷が薄くて読みにくい）=====
// 算数アプリ(math-quiz)の toMonoWhite と同じ式を、全印刷経路が通る _openPrintOverlay に共通適用する。
//  1. 画像ごとに紙の明るさ(輝度の90パーセンタイル)を測り、紙より cut 暗い所から先を文字とみなして
//     t^gamma で黒へ寄せる（薄い印字ほど強く濃くする。網掛け・図の灰色塗りは中間グレーのまま）
//     cut を大きくすると文字のまわりの薄いにじみ(ハロー)が白に飛んで輪郭が締まる（12=算数と同じ／30=締め気味）
//  2. bold>0 のとき 3x3 最小値フィルタを bold の割合だけ混ぜて芯を太らせる（太らせは読みにくいとユーザー判断→既定 0）
//  3. 彩度の高い画素（赤の対象文字・橙の枠や解答・赤ペン採点・青の罫線）は色をそのまま残す
//  4. 変換後は JPEG(q0.85) にして iPad の印刷準備を軽くする。失敗したページは元画像のまま印刷を止めない
// 切り分け・調整用 URL パラメータ（カンマ区切りで併用可）:
//   ?print=color        補正なし（元画像のまま印刷）
//   ?print=bold25       太らせ 25%（bold0=太らせ無し, bold50=半分）
//   ?print=cut30        輪郭締め量（cut12=算数と同じ, cut30=締め気味）
//   ?print=gamma65      薄い文字の持ち上げ（小さいほど濃い。既定 65）
const PRINT_DEFAULTS = { bold: 0, cut: 12, gamma: 0.65 };
const PRINT_OPTS = (() => {
  const o = { color: false, bold: PRINT_DEFAULTS.bold, cut: PRINT_DEFAULTS.cut, gamma: PRINT_DEFAULTS.gamma };
  const m = location.search.match(/[?&]print=([^&]*)/);
  if (!m) return o;
  for (const t of decodeURIComponent(m[1]).split(",")) {
    let mm;
    if (t === "color") o.color = true;
    else if ((mm = t.match(/^bold(\d+)$/))) o.bold = Math.min(100, +mm[1]) / 100;
    else if ((mm = t.match(/^cut(\d+)$/))) o.cut = +mm[1];
    else if ((mm = t.match(/^gamma(\d+)$/))) o.gamma = Math.max(10, +mm[1]) / 100;
  }
  return o;
})();
const PRINT_MONO = !PRINT_OPTS.color;
const PRINT_MONO_BLACK = 70;     // この輝度以下は完全な黒
const PRINT_MONO_KEEP_SAT = 80;  // max-min がこれ以上の画素は色付きとして無加工
function toMonoWhite(ctx, w, h) {
  const id = ctx.getImageData(0, 0, w, h);
  const d = id.data, n = w * h;
  const lum = new Uint8ClampedArray(n);
  const hist = new Uint32Array(256);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const v = (d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000 | 0;
    lum[i] = v; hist[v]++;
  }
  let acc = 0, bg = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.9) { bg = v; break; } }
  const hi = Math.max(bg - PRINT_OPTS.cut, PRINT_MONO_BLACK + 20);
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    let t = (hi - v) / (hi - PRINT_MONO_BLACK);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    lut[v] = 255 * (1 - Math.pow(t, PRINT_OPTS.gamma));
  }
  // 太らせ: 3x3 最小値（横→縦の分離フィルタ）を bold の割合で混ぜる。bold=0 なら計算しない
  const b256 = Math.round(PRINT_OPTS.bold * 256);
  let mn = null;
  if (b256 > 0) {
    const tmp = new Uint8ClampedArray(n); mn = new Uint8ClampedArray(n);
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w; x++) {
        let m = lum[o + x];
        if (x > 0 && lum[o + x - 1] < m) m = lum[o + x - 1];
        if (x < w - 1 && lum[o + x + 1] < m) m = lum[o + x + 1];
        tmp[o + x] = m;
      }
    }
    for (let y = 0; y < h; y++) {
      const o = y * w, up = o - w, dn = o + w;
      for (let x = 0; x < w; x++) {
        let m = tmp[o + x];
        if (y > 0 && tmp[up + x] < m) m = tmp[up + x];
        if (y < h - 1 && tmp[dn + x] < m) m = tmp[dn + x];
        mn[o + x] = m;
      }
    }
  }
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = d[p], g = d[p + 1], b = d[p + 2];
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const mi = r < g ? (r < b ? r : b) : (g < b ? g : b);
    if (mx - mi >= PRINT_MONO_KEEP_SAT) continue;   // 色付きはそのまま
    if (r === mx && mx - mi >= 25) continue;       // ★2026-10-04 赤文字のふちの薄い赤も残す（白黒補正で灰色に沈むと赤い下敷きごしに輪郭が透ける）
    const L = mn ? (lum[i] * (256 - b256) + mn[i] * b256) >> 8 : lum[i];
    const v = lut[L];
    d[p] = d[p + 1] = d[p + 2] = v;
  }
  ctx.putImageData(id, 0, 0);
}
function _loadPrintImage(u) {
  return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = u; });
}
// dataURL の配列を1枚ずつ濃度補正して JPEG dataURL に置き換える（作業canvasは1枚を使い回し、
// 各ページの後で width=0 で即解放＝iOS の canvas メモリ枯渇対策。算数アプリと同じ）
// ===== 黒と赤の2色刷りページの高速印刷（2026-09-15 ユーザー要望: 漢字の要の解答のカラー印刷がとても遅い）=====
// 本の赤は網点のうすい赤(≈246,135,143)、黒文字のふちや見出しの帯はグレー＝プリンターが1点ずつ色を計算して遅い。
// 解答ページは色味が要らないので「白・真っ黒・真っ赤(255,0,0)」の3色だけにして PNG で渡す（JPEGは色のにじみが戻る）。
//  - 赤: R-(G+B)/2 ≥ 50 かつ R ≥ 150
//  - 平らなグレーの帯（見出し帯など）: 白にして、中の文字だけ（明るさ<135）黒
//  - それ以外: 明るさ<160 は黒。□や罫線などうすい長い細線（明るさ<225・24px以上・太さ5px以下）も黒で残す
// 対象: 漢字の要（kanji-kaname）の解答ページ・解き直しシートの解答。解いた用紙（solved_*）は鉛筆があるので対象外。
// ?print=color で無効（濃度補正と同じスイッチ）。
const _blackRedSheets = new Set();
function isBlackRedPage(unit, page) {
  return !!(unit && unit.category === 'kanji-kaname' && page && !/solved/.test(page.full || ''));
}
function markBlackRed(url, on) { if (on && url) _blackRedSheets.add(url); return url; }
function _boxMean(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), k = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const o = y * w; let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[o + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[o + x] = acc / k;
      acc += src[o + Math.min(w - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / k;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}
// 平らなグレーの面（9px四方の標準偏差<25・平均120〜235）を3x3ブロックで判定し1ブロック広げたマスク
function _flatGrayMask(L, w, h) {
  const B = 3, sw = Math.ceil(w / B), sh = Math.ceil(h / B);
  const m1 = new Float32Array(sw * sh), m2 = new Float32Array(sw * sh);
  for (let by = 0; by < sh; by++) for (let bx = 0; bx < sw; bx++) {
    let s1 = 0, s2 = 0;
    for (let yy = 0; yy < B; yy++) {
      const y = Math.min(h - 1, by * B + yy);
      for (let xx = 0; xx < B; xx++) { const v = L[y * w + Math.min(w - 1, bx * B + xx)]; s1 += v; s2 += v * v; }
    }
    m1[by * sw + bx] = s1 / (B * B); m2[by * sw + bx] = s2 / (B * B);
  }
  const M1 = _boxMean(m1, sw, sh, 1), M2 = _boxMean(m2, sw, sh, 1);
  const k0 = new Uint8Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) {
    const sd = Math.sqrt(Math.max(M2[i] - M1[i] * M1[i], 0));
    k0[i] = (sd < 25 && M1[i] >= 120 && M1[i] < 235) ? 1 : 0;
  }
  const mask = new Uint8Array(w * h);
  for (let by = 0; by < sh; by++) for (let bx = 0; bx < sw; bx++) {
    let v = 0;
    for (let dy = -1; dy <= 1 && !v; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = by + dy, xx = bx + dx;
      if (yy >= 0 && yy < sh && xx >= 0 && xx < sw && k0[yy * sw + xx]) { v = 1; break; }
    }
    if (!v) continue;
    for (let y = by * B; y < Math.min(h, by * B + B); y++) for (let x = bx * B; x < Math.min(w, bx * B + B); x++) mask[y * w + x] = 1;
  }
  return mask;
}
// うすい長い細線（明るさ<LT が、GAP px までの切れ目を埋めて RUN px 以上続き、太さ THICK px 以下）
function _longThinLineMask(L, w, h, LT, RUN, GAP, THICK) {
  const n = w * h, m = new Uint8Array(n);
  for (let i = 0; i < n; i++) m[i] = L[i] < LT ? 1 : 0;
  const th = new Uint16Array(n), tw = new Uint16Array(n);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; ) {
      if (!m[o + x]) { x++; continue; }
      const s = x; while (x < w && m[o + x]) x++;
      for (let k = s; k < x; k++) tw[o + k] = Math.min(x - s, 65535);
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; ) {
      if (!m[y * w + x]) { y++; continue; }
      const s = y; while (y < h && m[y * w + x]) y++;
      for (let k = s; k < y; k++) th[k * w + x] = Math.min(y - s, 65535);
    }
  }
  const line = new Uint8Array(n), rowC = new Uint8Array(w), colC = new Uint8Array(h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      let v = m[o + x];
      for (let k = 1; k <= GAP && !v; k++) if (x - k >= 0 && x + k < w && m[o + x - k] && m[o + x + k]) v = 1;
      rowC[x] = v;
    }
    for (let x = 0; x < w; ) {
      if (!rowC[x]) { x++; continue; }
      const s = x; while (x < w && rowC[x]) x++;
      if (x - s >= RUN) for (let k = s; k < x; k++) if (th[o + k] <= THICK) line[o + k] = 1;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let v = m[y * w + x];
      for (let k = 1; k <= GAP && !v; k++) if (y - k >= 0 && y + k < h && m[(y - k) * w + x] && m[(y + k) * w + x]) v = 1;
      colC[y] = v;
    }
    for (let y = 0; y < h; ) {
      if (!colC[y]) { y++; continue; }
      const s = y; while (y < h && colC[y]) y++;
      if (y - s >= RUN) for (let k = s; k < y; k++) if (tw[k * w + x] <= THICK) line[k * w + x] = 1;
    }
  }
  return line;
}
function toBlackRed(ctx, w, h) {
  const id = ctx.getImageData(0, 0, w, h);
  const d = id.data, n = w * h;
  const L = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) L[i] = (d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000 | 0;
  const flat = _flatGrayMask(L, w, h);
  const line = _longThinLineMask(L, w, h, 225, 24, 2, 5);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = d[p], g = d[p + 1], b = d[p + 2];
    if (r - (g + b) / 2 >= 50 && r >= 150) { d[p] = 255; d[p + 1] = 0; d[p + 2] = 0; }
    else {
      const black = flat[i] ? L[i] < 135 : (L[i] < 160 || (line[i] && L[i] < 225));
      d[p] = d[p + 1] = d[p + 2] = black ? 0 : 255;
    }
    d[p + 3] = 255;
  }
  ctx.putImageData(id, 0, 0);
}

async function _monoPrintDataURLs(urls) {
  if (!PRINT_MONO) { _blackRedSheets.clear(); _readySheets.clear(); return urls; }
  const work = document.createElement("canvas");
  const out = [];
  for (const u of urls) {
    let r = u;
    if (_readySheets.has(u)) { out.push(u); continue; }   // 一体型は組み立て時に濃度補正済み
    try {
      const im = await _loadPrintImage(u);
      work.width = im.naturalWidth; work.height = im.naturalHeight;
      const ctx = work.getContext("2d");
      ctx.drawImage(im, 0, 0);
      const br = _blackRedSheets.has(u);
      if (br) toBlackRed(ctx, work.width, work.height);
      else toMonoWhite(ctx, work.width, work.height);
      const j = br ? work.toDataURL("image/png") : work.toDataURL("image/jpeg", 0.85);
      if (j && j.length > 1000) r = j;    // iOS は空の canvas から "data:," を返すことがある
    } catch (e) {
      console.warn("print mono failed, using original image", e);
    } finally {
      work.width = 0; work.height = 0;
    }
    out.push(r);
    await new Promise(r2 => setTimeout(r2, 0));   // 1ページごとに event loop へ戻す
  }
  _blackRedSheets.clear(); _readySheets.clear();
  return out;
}

async function _openPrintOverlay(dataURLs) {
  const body = $('#print-overlay-body');
  if (!body) return;
  _resetPrintOverlay();
  const urls = await _monoPrintDataURLs(dataURLs);
  _printActiveBlobURLs = urls.map(_dataURLtoBlobURL);
  body.innerHTML = _printActiveBlobURLs
    .map((u) => `<div class="pg"><img class="pi" src="${u}"></div>`).join('');
  const imgs = Array.from(body.querySelectorAll('img.pi'));
  const waits = imgs.map((im) => im.decode
    ? im.decode().catch(() => {})
    : new Promise((r) => { im.onload = r; im.onerror = r; if (im.complete) r(); }));
  Promise.all(waits).then(() => {
    _setPrintPageGeometry(imgs[0]);
    requestAnimationFrame(() => {
      try { window.print(); } catch (e) { console.warn('print err', e); }
    });
  });
}

// ==============================
// ピンチズーム（wsm-pages: 50%〜200%・ダブルタップで100%）
// ==============================
function attachPinchZoom(wrapperId, contentSelector, fit = 'media', minScale = 1, maxScale = 4) {
  const wrapper = document.getElementById(wrapperId);
  if (!wrapper) return;
  let scale = 1;
  let startDist = 0, startScale = 1;
  let isPinching = false;
  let baseWidth = 0;
  let panStartX = 0, panStartY = 0;
  let panScrollL = 0, panScrollT = 0;
  let isPanning = false;
  // ★慣性スクロール: 指を離した速度で滑らせ、減速して止まる（次のタッチで即停止）
  let velX = 0, velY = 0, lastMoveX = 0, lastMoveY = 0, lastMoveT = 0;
  let momentumId = null;
  function stopMomentum() {
    if (momentumId !== null) { cancelAnimationFrame(momentumId); momentumId = null; }
  }
  function startMomentum() {
    if (Math.hypot(velX, velY) < 0.25) return;   // ゆっくり離した時は滑らせない(px/ms)
    let vx = velX, vy = velY, prev = performance.now();
    const step = (now) => {
      const dt = Math.min(now - prev, 50); prev = now;
      const decay = Math.pow(0.94, dt / 16.7);
      vx *= decay; vy *= decay;
      const bL = wrapper.scrollLeft, bT = wrapper.scrollTop;
      wrapper.scrollLeft = bL + vx * dt;
      wrapper.scrollTop = bT + vy * dt;
      if (wrapper.scrollLeft === bL) vx = 0;   // 端に着いた軸は止める
      if (wrapper.scrollTop === bT) vy = 0;
      momentumId = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(step) : null;
    };
    momentumId = requestAnimationFrame(step);
  }

  function getContent() { return wrapper.querySelector(contentSelector); }
  function getBaseWidth() {
    const cvs = getContent();
    if (!cvs) return 0;
    if (scale === 1) baseWidth = cvs.getBoundingClientRect().width;
    return baseWidth;
  }
  function applyZoom(midXClient, midYClient) {
    const cvs = getContent();
    if (!cvs) return;
    const bw = getBaseWidth() || wrapper.clientWidth;
    const newW = bw * scale;
    const prevScrollLeft = wrapper.scrollLeft;
    const prevScrollTop = wrapper.scrollTop;
    const wRect = wrapper.getBoundingClientRect();
    const canvasX = prevScrollLeft + midXClient - wRect.left;
    const canvasY = prevScrollTop + midYClient - wRect.top;
    const ratioX = canvasX / (cvs.offsetWidth || 1);
    const ratioY = canvasY / (cvs.offsetHeight || 1);
    cvs.style.width = newW + 'px';
    cvs.style.maxWidth = 'none';
    cvs.style.maxHeight = 'none';
    cvs.style.height = 'auto';
    if (fit === 'container') { cvs.style.marginLeft = 'auto'; cvs.style.marginRight = 'auto'; }
    const newCanvasX = ratioX * cvs.offsetWidth;
    const newCanvasY = ratioY * cvs.offsetHeight;
    wrapper.scrollLeft = newCanvasX - (midXClient - wRect.left);
    wrapper.scrollTop = newCanvasY - (midYClient - wRect.top);
  }
  function resetZoom() {
    const cvs = getContent();
    if (!cvs) return;
    scale = 1;
    cvs.style.marginLeft = ''; cvs.style.marginRight = '';
    cvs.style.width = '100%';
    cvs.style.maxWidth = 'none';
    cvs.style.maxHeight = 'none';
    cvs.style.height = 'auto';
    baseWidth = cvs.getBoundingClientRect().width || (wrapper.clientWidth - 20);
  }
  function getDist(t1, t2) {
    const dx = t1.clientX - t2.clientX, dy = t1.clientY - t2.clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }
  wrapper.addEventListener('touchstart', (e) => {
    stopMomentum();
    if (e.touches.length === 2) {
      isPinching = true; isPanning = false;
      startDist = getDist(e.touches[0], e.touches[1]);
      startScale = scale;
      if (scale === 1) getBaseWidth();
    } else if (e.touches.length === 1) {
      isPanning = true;
      panStartX = e.touches[0].clientX;
      panStartY = e.touches[0].clientY;
      panScrollL = wrapper.scrollLeft;
      panScrollT = wrapper.scrollTop;
      velX = 0; velY = 0;
      lastMoveX = panStartX; lastMoveY = panStartY; lastMoveT = performance.now();
    }
  }, { passive: true });
  wrapper.addEventListener('touchmove', (e) => {
    if (isPinching && e.touches.length === 2) {
      e.preventDefault();
      const dist = getDist(e.touches[0], e.touches[1]);
      scale = Math.min(maxScale, Math.max(minScale, startScale * (dist / startDist)));
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      applyZoom(midX, midY);
    } else if (isPanning && e.touches.length === 1) {
      e.preventDefault();
      const dx = panStartX - e.touches[0].clientX;
      const dy = panStartY - e.touches[0].clientY;
      wrapper.scrollLeft = panScrollL + dx;
      wrapper.scrollTop = panScrollT + dy;
      const now = performance.now();
      const mdt = now - lastMoveT;
      if (mdt > 0) {
        const a = Math.min(1, mdt / 30);   // 速度は直近サンプル重視の移動平均
        velX = velX * (1 - a) + ((lastMoveX - e.touches[0].clientX) / mdt) * a;
        velY = velY * (1 - a) + ((lastMoveY - e.touches[0].clientY) / mdt) * a;
      }
      lastMoveX = e.touches[0].clientX; lastMoveY = e.touches[0].clientY; lastMoveT = now;
    }
  }, { passive: false });
  wrapper.addEventListener('touchend', (e) => {
    if (isPinching && e.touches.length < 2) {
      isPinching = false;
      if (scale > 0.95 && scale < 1.05) resetZoom();   // 100%付近はぴったり戻す（縮小は保持）
    }
    if (e.touches.length === 0) {
      if (isPanning && performance.now() - lastMoveT < 80) startMomentum();   // 止めてから離した時は滑らせない
      isPanning = false;
    }
  }, { passive: true });
  let lastTap = 0;
  wrapper.addEventListener('touchend', (e) => {
    if (e.touches.length > 0) return;
    const now = Date.now();
    if (now - lastTap < 300 && scale !== 1) {
      resetZoom();
      wrapper.scrollTop = 0;
    }
    lastTap = now;
  }, { passive: true });
  const cvs = getContent();
  if (cvs) {
    const observer = new MutationObserver(() => resetZoom());
    observer.observe(cvs, { childList: true });
  }
}

// ---- 家族共有クラウド同期（○×採点を端末非依存にする） ----
// GAS（kakomon リポジトリの grade-sync.gs と共通）を「アクセス: 全員」でデプロイ済み。
const GRADE_SYNC_URL = localStorage.getItem('grade-sync-url') || 'https://script.google.com/macros/s/AKfycbwvfaMQjYIL56_EodEPWsTU27IRHz4FIkkU9GKt2wwSI1bRNEcK5M1tia3VGGwEQVmy/exec';
const GRADE_SYNC_APP = 'kokugo-ws';
const GRADE_SYNC_PREFIXES = ['kokugo-ws-grade:', 'kokugo-ws-rand:'];   // rand = ランダムテストの出題記録（2026-12-12〜）
const GRADE_SYNC_META = 'kokugo-ws-sync-t';   // キーごとの最終更新時刻(ms)

let _gsTimer = null, _gsBusy = false;
function _gsMeta() { try { return JSON.parse(localStorage.getItem(GRADE_SYNC_META)) || {}; } catch (e) { return {}; } }
function _gsSetMeta(m) { try { localStorage.setItem(GRADE_SYNC_META, JSON.stringify(m)); } catch (e) {} }
function _gsKeys() {
  const out = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (GRADE_SYNC_PREFIXES.some((p) => k === p || k.startsWith(p))) out.push(k);
  }
  return out;
}
function gradeSyncTouch(key) {
  if (!GRADE_SYNC_URL) return;
  const m = _gsMeta(); m[key] = Date.now(); _gsSetMeta(m);
  clearTimeout(_gsTimer);
  _gsTimer = setTimeout(gradeSyncPush, 800);
}
async function gradeSyncPush() {
  if (!GRADE_SYNC_URL) return;
  const m = _gsMeta();
  let metaChanged = false;
  const entries = {};
  for (const k of _gsKeys()) {
    const v = localStorage.getItem(k);
    if (v == null) continue;
    if (!m[k]) { m[k] = Date.now(); metaChanged = true; }
    entries[k] = { v, t: m[k] };
  }
  if (metaChanged) _gsSetMeta(m);
  if (!Object.keys(entries).length) return;
  try {
    await fetch(GRADE_SYNC_URL, {
      method: 'POST', mode: 'cors',
      headers: { 'Content-Type': 'text/plain' },  // GASのpreflight回避
      body: JSON.stringify({ app: GRADE_SYNC_APP, entries }),
    });
  } catch (e) { console.warn('gradeSyncPush failed:', e); }
}
async function gradeSyncPull(onUpdate) {
  if (!GRADE_SYNC_URL || _gsBusy) return;
  _gsBusy = true;
  try {
    const res = await fetch(GRADE_SYNC_URL + '?app=' + encodeURIComponent(GRADE_SYNC_APP), { mode: 'cors' });
    const json = await res.json();
    if (json.status !== 'ok' || !json.entries) return;
    const m = _gsMeta();
    let changed = false;
    for (const k in json.entries) {
      if (!GRADE_SYNC_PREFIXES.some((p) => k === p || k.startsWith(p))) continue;
      const e = json.entries[k];
      if (!e || typeof e.v !== 'string') continue;
      if (localStorage.getItem(k) == null || (e.t || 0) > (m[k] || 0)) {
        localStorage.setItem(k, e.v);
        m[k] = e.t || 0;
        changed = true;
      }
    }
    if (changed) { _gsSetMeta(m); if (onUpdate) onUpdate(); }
  } catch (e) { console.warn('gradeSyncPull failed:', e); }
  finally { _gsBusy = false; }
}
function gradeSyncInit(onUpdate) {
  if (!GRADE_SYNC_URL) return;
  gradeSyncPull(onUpdate);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { gradeSyncPush(); gradeSyncPull(onUpdate); }
  });
  window.addEventListener('online', () => gradeSyncPush());
}

// ---- ○×の保存（従来キーを維持） ----
function gradeKey(id) { return `kokugo-ws-grade:${id}`; }
function loadGrades(id) {
  try { return JSON.parse(localStorage.getItem(gradeKey(id))) || {}; }
  catch (e) { return {}; }
}
function saveGrades(id, grades) {
  try { localStorage.setItem(gradeKey(id), JSON.stringify(grades)); } catch (e) {}
  gradeSyncTouch(gradeKey(id));
}

init();
