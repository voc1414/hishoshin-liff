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
    if (mode !== 'expense' && mode !== 'meal') mode = 'expense';
    var changed = mode !== state.mode;
    state.mode = mode;
    $('tabExpense').setAttribute('aria-selected', mode === 'expense' ? 'true' : 'false');
    $('tabMeal').setAttribute('aria-selected', mode === 'meal' ? 'true' : 'false');
    $('title').textContent = mode === 'meal' ? '食事を入力' : '支出を入力';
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
    $('tabExpense').disabled = on; $('tabMeal').disabled = on;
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

  function onSuccess(r) {
    state.done = true; state.reqId = null;
    var t = r.message || '記録しました';
    setMsg('ok', t, /^(記録しました|食事を記録しました|食事は記録しました)/.test(t) ? '' : '記録しました');   // 受け口の返事は「…記録しました（ID：…）」で始まる。重ねて見出しは出さない
    if (isMeal()) renderEstimate(r.est);
    show($('submit'), false); show($('actions'), true); show($('btnClose'), state.inClient);
    if ($('autoclose').checked && state.inClient) setTimeout(function () { try { liff.closeWindow(); } catch (e) { /* 閉じられなければ、そのまま */ } }, isMeal() ? 3500 : 1800);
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
