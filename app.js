/* app.js — 支出・食事フォームの動き。LIFF の初期化 → 入力 → 写真の縮小 → 受け口へ送信。
 * 上のタブで 支出／食事 を切り替える。?mode=meal で食事から開く（リッチメニューの「食事」ボタン用）。 */
(function () {
  'use strict';
  var CFG = window.HS_CONFIG || {};
  var $ = function (id) { return document.getElementById(id); };
  var state = { mode: 'expense', busy: false, image: null, imageKey: '', reqId: null, sig: '', inClient: false, done: false };
  var AUTO_KEY = 'hs_autoclose';

  function show(el, on) { el.hidden = !on; }
  function setMsg(kind, text, title) {
    var m = $('msg'); m.className = 'msg ' + kind; m.textContent = '';
    if (title) { var h = document.createElement('h2'); h.textContent = title; m.appendChild(h); }
    m.appendChild(document.createTextNode(text)); show(m, true);
  }
  function clearMsg() { show($('msg'), false); show($('estimate'), false); }
  var isMeal = function () { return state.mode === 'meal'; };
  function fields() {
    return isMeal() ? { kind: $('kind').value, date: $('date').value, text: $('mealText').value }
                    : { use: $('use').value, date: $('date').value, amount: $('amount').value, memo: $('memo').value };
  }

  function refreshHints() {
    var hint = $('photoHint');
    if (isMeal()) hint.textContent = '写真から栄養の目安を出します。写真は、目安の計算にだけ使います。';
    else {
      var use = $('use').value;
      if (HS.saves(use)) hint.textContent = use + 'の領収書として、非公開のフォルダに保存します。';
      else if (use) hint.textContent = use + 'の写真は保存しません（記録だけ入ります）。';
      else hint.textContent = '写真は、法人・個人事業のときだけ保存します。';
    }
    $('amountView').textContent = HS.yen($('amount').value);
  }

  function setMode(mode, opts) {
    opts = opts || {};
    if (mode !== 'expense' && mode !== 'meal' && mode !== 'edit') mode = 'expense';
    var changed = mode !== state.mode;
    state.mode = mode;
    $('tabExpense').setAttribute('aria-selected', mode === 'expense' ? 'true' : 'false');
    $('tabMeal').setAttribute('aria-selected', mode === 'meal' ? 'true' : 'false');
    $('tabEdit').setAttribute('aria-selected', mode === 'edit' ? 'true' : 'false');
    show($('form'), mode !== 'edit'); show($('editWrap'), mode === 'edit');
    if (mode === 'edit') { document.title = '記録を修正'; if (changed || opts.force) { clearMsg(); showList(); } return; }
    document.title = mode === 'meal' ? '食事を入力' : '支出を入力';
    show($('expenseTop'), mode === 'expense'); show($('expenseBottom'), mode === 'expense'); show($('mealFields'), mode === 'meal');
    $('photoLabel').textContent = mode === 'meal' ? '食事の写真（任意）' : '領収書の写真（任意）';
    if (changed || opts.force) {
      clearPhoto();                                  // 領収書の写真と食事の写真を取り違えないよう、切り替えでは写真を外す
      state.reqId = null; state.sig = ''; clearMsg();
      if (state.done) { state.done = false; show($('submit'), true); show($('actions'), false); }
    }
    refreshHints();
  }

  function resetForm() {
    if (isMeal()) { $('kind').value = ''; $('mealText').value = ''; }
    else { $('use').value = ''; $('memo').value = ''; $('amount').value = ''; }
    $('date').value = HS.todayJst(); clearPhoto(); state.reqId = null; state.sig = ''; state.done = false;
    clearMsg(); show($('actions'), false); show($('submit'), true); refreshHints();
  }
  function clearPhoto() {
    state.image = null; state.imageKey = ''; $('fileCamera').value = ''; $('fileLibrary').value = ''; show($('preview'), false); $('thumb').removeAttribute('src');
  }

  function onFile(ev) {
    var f = ev.target.files && ev.target.files[0];
    if (!f) return;
    clearMsg(); $('photoInfo').textContent = '縮小しています…'; show($('preview'), true);
    HS.resizeImage(f).then(function (img) {
      state.image = img; state.imageKey = f.name + '|' + f.size + '|' + f.lastModified + '|' + img.bytes;
      $('thumb').src = 'data:image/jpeg;base64,' + img.base64;
      $('photoInfo').textContent = img.width + '×' + img.height + '・約' + Math.max(1, Math.round(img.bytes / 1024)) + 'KB';
    }, function (err) {
      clearPhoto();
      setMsg('err', err && err.message === 'toobig' ? '写真が大きすぎて縮められませんでした。別の写真を選んでください。' : '写真を読み込めませんでした。別の写真を選ぶか、写真なしで送ってください。');
    });
  }

  function signature(f) {
    if (isMeal()) return JSON.stringify(['meal', f.kind, f.date, f.text.trim(), state.imageKey]);
    return JSON.stringify(['expense', f.use, f.date, HS.digitsOnly(f.amount), f.memo.trim(), HS.saves(f.use) ? state.imageKey : '']);
  }

  function idToken() {
    var t = liff.getIDToken();
    if (!t) return null;
    try { var d = liff.getDecodedIDToken(); if (d && d.exp && d.exp * 1000 < Date.now() + 5000) return null; } catch (e) { /* 検証はサーバー */ }
    return t;
  }

  function setBusy(on) {
    state.busy = on; $('submit').disabled = on; $('submit').textContent = on ? '送信中…' : '記録する';
    $('tabExpense').disabled = on; $('tabMeal').disabled = on; $('tabEdit').disabled = on;
  }

  function submit(ev) {
    ev.preventDefault();
    if (state.busy || state.done) return;                          // 二重送信の防止
    var f = fields(), problems = isMeal() ? HS.validateMeal(f, HS.todayJst(), !!state.image) : HS.validate(f, HS.todayJst());
    if (problems.length) { setMsg('err', problems.map(function (p) { return '・' + p; }).join('\n')); return; }
    var tok = idToken();
    if (!tok) { setMsg('err', 'ログイン情報を取得できませんでした。LINEのメニューから開き直してください。'); return; }
    var sig = signature(f);
    if (sig !== state.sig || !state.reqId) { state.sig = sig; state.reqId = HS.newRequestId(); }   // 同じ内容の再送は、同じ送信ID（サーバーが二重に記録しない）
    var payload = isMeal() ? HS.buildMealPayload(f, tok, state.reqId, state.image) : HS.buildPayload(f, tok, state.reqId, state.image);
    setBusy(true); clearMsg();
    setMsg('busy', isMeal() ? '送信しています。栄養の目安を計算するので、数秒〜十数秒かかります…' : '送信しています。このまま少しお待ちください…');
    HS.post(CFG.RECEIVER_URL, payload, undefined, isMeal() ? HS.MEAL.TIMEOUT_MS : undefined).then(function (r) {
      setBusy(false);
      if (r && r.ok) { onSuccess(r); return; }
      if (r && r.network) { setMsg('err', '通信がうまくいきませんでした。記録されたかどうか分かりません。\nもう一度「記録する」を押してください（同じ内容は二重に記録されません）。'); return; }
      var text = (r && r.message) || '送信できませんでした。';
      if (r && r.code === 'E') text += '\n（それでも直らないときは、少し時間をおいてからお試しください）';
      setMsg('err', text);
    });
  }

  function renderEstimate(est) {
    var box = $('estimate'); box.textContent = '';
    if (!est) { show(box, false); return; }
    function div(cls, text) { var d = document.createElement('div'); d.className = cls; d.textContent = text; return d; }
    if (est.name) box.appendChild(div('name', est.name));
    var big = div('big', '約 ' + Number(est.kcal).toLocaleString('ja-JP') + ' kcal');
    var tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = '目安'; big.appendChild(tag);
    box.appendChild(big);
    box.appendChild(div('sub', 'タンパク質 約' + est.protein + 'g ／ 脂質 約' + est.fat + 'g ／ 炭水化物 約' + est.carbs + 'g'));
    show(box, true);
  }

  /** 記録・修正・削除のあと、トークに「ID だけの合図」を送る（LINEの返事は無料の reply で返る）。送れなくても止めない。 */
  function notify(kind, action, id, noteEl) {
    if (!id) { noteEl.hidden = true; return Promise.resolve({ sent: false, reason: 'failed' }); }
    return HS.sendNotice(window.liff, HS.noticeText(kind, action, id)).then(function (res) {
      noteEl.textContent = res.sent ? 'トークにも確認を送りました（返事が届きます）。'
        : res.reason === 'external' ? 'LINEの外で開いているため、トークには送っていません。上の内容が記録です。'
        : 'トークへの確認は送れませんでした。上の内容が記録です。';
      show(noteEl, true); return res;
    });
  }

  function onSuccess(r) {
    state.done = true; state.reqId = null;
    var t = r.message || '記録しました';
    setMsg('ok', t, /^(記録しました|食事を記録しました|食事は記録しました)/.test(t) ? '' : '記録しました');   // 受け口の返事は「…記録しました（ID：…）」で始まる。重ねて見出しは出さない
    if (isMeal()) renderEstimate(r.est);
    show($('submit'), false); show($('actions'), true); show($('btnClose'), state.inClient);
    var np = notify(isMeal() ? 'meal' : 'expense', 'add', r.id, $('chatNote'));
    if ($('autoclose').checked && state.inClient) np.then(function () { setTimeout(function () { try { liff.closeWindow(); } catch (e) { /* 閉じられなければ、そのまま */ } }, isMeal() ? 3500 : 1800); });
  }

  // ====================== 修正・削除 ======================
  var ed = { list: { expenses: [], meals: [] }, tab: 'expense', rec: null, kind: 'expense', busy: false, req: null, sig: '', loaded: false };
  var fmtDate = function (d) { return parseInt(d.slice(5, 7), 10) + '/' + parseInt(d.slice(8, 10), 10); };
  function eMsg(kind, text, title) {
    var m = $('eMsg'); m.className = 'msg ' + kind; m.textContent = '';
    if (title) { var h = document.createElement('h2'); h.textContent = title; m.appendChild(h); }
    m.appendChild(document.createTextNode(text)); show(m, true);
  }
  function eBusy(on) { ed.busy = on; ['eSave', 'eDelete', 'eBack', 'eYes', 'eNo'].forEach(function (i) { $(i).disabled = on; }); $('tabExpense').disabled = on; $('tabMeal').disabled = on; $('tabEdit').disabled = on; $('eSave').textContent = on ? '送信中…' : '保存する'; }

  function showList() {
    show($('editView'), false); show($('listView'), true); ed.rec = null;
    $('lsExpense').setAttribute('aria-selected', ed.tab === 'expense' ? 'true' : 'false'); $('lsMeal').setAttribute('aria-selected', ed.tab === 'meal' ? 'true' : 'false');
    var ul = $('recList'); ul.textContent = '';
    $('listNote').textContent = '読み込んでいます…';
    var tok = idToken();
    if (!tok) { $('listNote').textContent = 'ログイン情報を取得できませんでした。LINEのメニューから開き直してください。'; return; }
    HS.post(CFG.RECEIVER_URL, HS.buildListPayload(tok, 14)).then(function (r) {
      if (!(r && r.ok)) { $('listNote').textContent = (r && r.network) ? '通信がうまくいきませんでした。もう一度「修正」タブを押してください。' : ((r && r.message) || '読み込めませんでした。'); return; }
      ed.list = { expenses: r.expenses || [], meals: r.meals || [] }; ed.loaded = true; renderList();
    });
  }
  function renderList() {
    var ul = $('recList'); ul.textContent = '';
    var meal = ed.tab === 'meal', rows = meal ? ed.list.meals : ed.list.expenses;
    $('listNote').textContent = rows.length ? '直近14日・新しい順。タップで修正・削除できます。' : '直近14日に、修正できる' + (meal ? '食事' : '支出') + 'の記録はありません。';
    rows.forEach(function (rec) {
      var li = document.createElement('li'), b = document.createElement('button'); b.type = 'button'; b.className = 'rec';
      var top = document.createElement('div'); top.className = 'top';
      function span(cls, t) { var e = document.createElement('span'); e.className = cls; e.textContent = t; return e; }
      top.appendChild(span('d', fmtDate(rec.date)));
      if (meal) { if (rec.type) top.appendChild(span('tag calm', rec.type)); top.appendChild(span('amt', rec.status === '推定済み' ? '約' + Number(rec.kcal).toLocaleString('ja-JP') + 'kcal' : '未推定')); }
      else { top.appendChild(span('tag', rec.use)); if (rec.kubun === '収入') top.appendChild(span('tag calm', '収入')); top.appendChild(span('amt', Number(rec.amount).toLocaleString('ja-JP') + '円')); }
      var memo = document.createElement('div'); memo.className = 'memo'; memo.textContent = meal ? rec.text : rec.memo;
      if (!meal && rec.hasReceipt) memo.appendChild(span('photo', '📎領収書あり'));
      b.appendChild(top); b.appendChild(memo);
      b.addEventListener('click', function () { openEdit(rec, meal ? 'meal' : 'expense'); });
      li.appendChild(b); ul.appendChild(li);
    });
  }

  function openEdit(rec, kind) {
    ed.rec = rec; ed.kind = kind; ed.req = null; ed.sig = '';
    show($('listView'), false); show($('editView'), true);
    show($('eMsg'), false); show($('eChatNote'), false); show($('eButtons'), true); show($('eConfirm'), false); show($('eDone'), false);
    show($('eExpense'), kind === 'expense'); show($('eExpense2'), kind === 'expense'); show($('eMeal'), kind === 'meal'); show($('eMeal2'), kind === 'meal');
    $('eDate').value = rec.date; $('eDate').max = HS.todayJst();
    if (kind === 'meal') {
      $('eKind').value = rec.type || ''; $('eText').value = rec.text;
      $('editTitle').textContent = '食事の記録を修正';
      $('eHint').textContent = rec.input === '写真' ? '写真から出した目安は、内容を変えても元のままのことがあります。' : '';
    } else {
      $('eUse').value = rec.use; $('eKubun').value = rec.kubun; $('eAmount').value = String(rec.amount); $('eMemo').value = rec.memo;
      $('editTitle').textContent = '支出の記録を修正';
      $('eHint').textContent = rec.hasReceipt ? '領収書の写真は動かしません。用途を変えても、写真は元のまま残ります（シートに印を付けます）。' : '';
    }
    $('eSave').disabled = false; $('eDelete').disabled = false;
  }
  function eFields() {
    return ed.kind === 'meal' ? { kind: $('eKind').value, date: $('eDate').value, text: $('eText').value }
      : { use: $('eUse').value, kubun: $('eKubun').value, date: $('eDate').value, amount: $('eAmount').value, memo: $('eMemo').value };
  }
  function reqFor(sig) { if (sig !== ed.sig || !ed.req) { ed.sig = sig; ed.req = HS.newRequestId(); } return ed.req; }
  function handleFail(r) {
    if (r && r.network) { eMsg('err', '通信がうまくいきませんでした。保存されたかどうか分かりません。\nもう一度ボタンを押してください（同じ操作は二重になりません）。'); return; }
    eMsg('err', (r && r.message) || '送信できませんでした。');
    if (r && (r.code === 'conflict' || r.code === 'gone')) { show($('eButtons'), false); show($('eConfirm'), false); show($('eDone'), true); $('eClose').hidden = !state.inClient; }
  }
  function afterEdit(kind, action, r) {
    ed.req = null; ed.sig = '';
    show($('eButtons'), false); show($('eConfirm'), false); show($('eDone'), true); $('eClose').hidden = !state.inClient;
    var t = r.message || (action === 'del' ? '削除しました' : '修正しました');
    eMsg('ok', t, /^(修正しました|削除しました|食事を修正|食事は修正|食事の記録を削除|変更はありません)/.test(t) ? '' : (action === 'del' ? '削除しました' : '修正しました'));
    ed.loaded = false;
    if (!r.unchanged) notify(kind, action, r.id, $('eChatNote')); else show($('eChatNote'), false);
  }
  function onEditSubmit(ev) {
    ev.preventDefault();
    if (ed.busy || !ed.rec) return;
    var f = eFields(), kind = ed.kind, today = HS.todayJst();
    var problems = kind === 'meal' ? HS.validateMeal(f, today, false) : HS.validate(f, today);
    if (problems.length) { eMsg('err', problems.map(function (p) { return '・' + p; }).join('\n')); return; }
    var tok = idToken(); if (!tok) { eMsg('err', 'ログイン情報を取得できませんでした。LINEのメニューから開き直してください。'); return; }
    var payload = HS.buildUpdatePayload(kind, ed.rec, f, tok, reqFor(JSON.stringify([kind, ed.rec.id, f])));
    eBusy(true); eMsg('busy', kind === 'meal' ? '保存しています。内容を変えたときは栄養の目安を計算し直すので、数秒かかります…' : '保存しています…');
    HS.post(CFG.RECEIVER_URL, payload, undefined, kind === 'meal' ? HS.MEAL.TIMEOUT_MS : undefined).then(function (r) {
      eBusy(false);
      if (r && r.ok) { afterEdit(kind, 'edit', r); return; }
      handleFail(r);
    });
  }
  function onDeleteGo() {
    if (ed.busy || !ed.rec) return;
    var tok = idToken(); if (!tok) { eMsg('err', 'ログイン情報を取得できませんでした。LINEのメニューから開き直してください。'); return; }
    var kind = ed.kind;
    var payload = HS.buildCancelPayload(kind, ed.rec, tok, reqFor('del|' + ed.rec.id));
    eBusy(true); eMsg('busy', '削除しています…');
    HS.post(CFG.RECEIVER_URL, payload).then(function (r) {
      eBusy(false);
      if (r && r.ok) { afterEdit(kind, 'del', r); return; }
      show($('eConfirm'), false); show($('eButtons'), true);
      handleFail(r);
    });
  }

  function boot() {
    if (!CFG.LIFF_ID || /^__/.test(CFG.LIFF_ID) || !CFG.RECEIVER_URL || /^__/.test(CFG.RECEIVER_URL)) {
      $('boot').textContent = '設定がまだ終わっていません（config.js の LIFF_ID と RECEIVER_URL）。'; return;
    }
    liff.init({ liffId: CFG.LIFF_ID }).then(function () {
      if (!liff.isLoggedIn()) { liff.login({ redirectUri: location.href }); return; }
      state.inClient = liff.isInClient();
      show($('boot'), false); show($('seg'), true); show($('form'), true);
      $('date').value = HS.todayJst(); $('date').max = HS.todayJst();
      try { $('autoclose').checked = localStorage.getItem(AUTO_KEY) === '1'; } catch (e) { /* noop */ }
      setMode(HS.modeFromUrl(location.search), { force: true });
    }, function () { $('boot').textContent = 'LINEとの接続に失敗しました。LINEのメニューから開き直してください。'; });
  }

  document.addEventListener('DOMContentLoaded', function () {
    $('tabExpense').addEventListener('click', function () { if (!state.busy) setMode('expense'); });
    $('tabMeal').addEventListener('click', function () { if (!state.busy) setMode('meal'); });
    $('tabEdit').addEventListener('click', function () { if (!state.busy && !ed.busy) { if (state.mode === 'edit') showList(); else setMode('edit'); } });
    $('lsExpense').addEventListener('click', function () { ed.tab = 'expense'; $('lsExpense').setAttribute('aria-selected', 'true'); $('lsMeal').setAttribute('aria-selected', 'false'); renderList(); });
    $('lsMeal').addEventListener('click', function () { ed.tab = 'meal'; $('lsExpense').setAttribute('aria-selected', 'false'); $('lsMeal').setAttribute('aria-selected', 'true'); renderList(); });
    $('editView').addEventListener('submit', onEditSubmit);
    $('eAmount').addEventListener('input', function () { var d = HS.digitsOnly($('eAmount').value); if ($('eAmount').value !== d) $('eAmount').value = d; });
    $('eDelete').addEventListener('click', function () { if (ed.busy) return; show($('eMsg'), false); show($('eButtons'), false); show($('eConfirm'), true); });
    $('eNo').addEventListener('click', function () { show($('eConfirm'), false); show($('eButtons'), true); });
    $('eYes').addEventListener('click', onDeleteGo);
    $('eBack').addEventListener('click', function () { if (!ed.busy) showList(); });
    $('eList').addEventListener('click', function () { showList(); });
    $('eClose').addEventListener('click', function () { try { liff.closeWindow(); } catch (e) { /* noop */ } });
    $('use').addEventListener('change', refreshHints);
    $('amount').addEventListener('input', function () { var d = HS.digitsOnly($('amount').value); if ($('amount').value !== d) $('amount').value = d; refreshHints(); });
    $('btnCamera').addEventListener('click', function () { $('fileCamera').click(); });
    $('btnLibrary').addEventListener('click', function () { $('fileLibrary').click(); });
    $('fileCamera').addEventListener('change', onFile); $('fileLibrary').addEventListener('change', onFile);
    $('btnRemove').addEventListener('click', clearPhoto);
    $('autoclose').addEventListener('change', function () { try { localStorage.setItem(AUTO_KEY, $('autoclose').checked ? '1' : '0'); } catch (e) { /* noop */ } });
    $('form').addEventListener('submit', submit);
    $('btnAgain').addEventListener('click', resetForm);
    $('btnClose').addEventListener('click', function () { try { liff.closeWindow(); } catch (e) { /* noop */ } });
    boot();
  });
})();
