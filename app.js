/* app.js — 支出・食事フォームの動き。LIFF の初期化 → 入力 → 写真の縮小 → 受け口へ送信。
 * 上のタブで 支出／食事／修正／まとめ を切り替える。?mode=meal で食事から、?mode=summary で「まとめ」から開く（リッチメニューのボタン用）。 */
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
    if (mode !== 'expense' && mode !== 'meal' && mode !== 'edit' && mode !== 'summary') mode = 'expense';
    var changed = mode !== state.mode;
    state.mode = mode;
    $('tabExpense').setAttribute('aria-selected', mode === 'expense' ? 'true' : 'false');
    $('tabMeal').setAttribute('aria-selected', mode === 'meal' ? 'true' : 'false');
    $('tabEdit').setAttribute('aria-selected', mode === 'edit' ? 'true' : 'false');
    $('tabSummary').setAttribute('aria-selected', mode === 'summary' ? 'true' : 'false');
    show($('form'), mode !== 'edit' && mode !== 'summary'); show($('editWrap'), mode === 'edit'); show($('summaryWrap'), mode === 'summary');
    if (mode === 'summary') { document.title = 'まとめ'; if (changed || opts.force) clearMsg(); showSummary(); return; }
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
    $('tabExpense').disabled = on; $('tabMeal').disabled = on; $('tabEdit').disabled = on; $('tabSummary').disabled = on;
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
  var ed = { list: { expenses: [], meals: [] }, tab: 'expense', rec: null, kind: 'expense', busy: false, req: null, sig: '', loaded: false, image: null, imageKey: '', sug: null };
  var fmtDate = function (d) { return parseInt(d.slice(5, 7), 10) + '/' + parseInt(d.slice(8, 10), 10); };
  function eMsg(kind, text, title) {
    var m = $('eMsg'); m.className = 'msg ' + kind; m.textContent = '';
    if (title) { var h = document.createElement('h2'); h.textContent = title; m.appendChild(h); }
    m.appendChild(document.createTextNode(text)); show(m, true);
  }
  function eBusy(on) { ed.busy = on; ['eSave', 'eDelete', 'eBack', 'eYes', 'eNo', 'eBtnCamera', 'eBtnLibrary', 'eBtnRemove', 'eApply', 'eKeep'].forEach(function (i) { $(i).disabled = on; }); $('tabExpense').disabled = on; $('tabMeal').disabled = on; $('tabEdit').disabled = on; $('tabSummary').disabled = on; $('eSave').textContent = on ? '送信中…' : '保存する'; }

  function showList() {
    show($('editView'), false); show($('freeeView'), false); show($('listView'), true); show($('freeeBar'), false); ed.rec = null;
    $('lsExpense').setAttribute('aria-selected', ed.tab === 'expense' ? 'true' : 'false'); $('lsMeal').setAttribute('aria-selected', ed.tab === 'meal' ? 'true' : 'false');
    var ul = $('recList'); ul.textContent = '';
    $('listNote').textContent = '読み込んでいます…';
    var tok = idToken();
    if (!tok) { $('listNote').textContent = 'ログイン情報を取得できませんでした。LINEのメニューから開き直してください。'; return; }
    HS.post(CFG.RECEIVER_URL, HS.buildListPayload(tok, 14)).then(function (r) {
      if (!(r && r.ok)) { $('listNote').textContent = (r && r.network) ? '通信がうまくいきませんでした。もう一度「修正」タブを押してください。' : ((r && r.message) || '読み込めませんでした。'); return; }
      ed.list = { expenses: r.expenses || [], meals: r.meals || [] }; ed.loaded = true; renderList(); renderFreeeBar(r.freee);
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

  // ====================== freee連携（月初の「確定」） ======================
  // 受け口が freee 連携を有効にしていないとき、一覧の返事に freee は付かず、ここは何も出ない。
  var fz = { pv: null, busy: false, req: null, sig: '' };
  var YEN = function (n) { return Number(n).toLocaleString('ja-JP') + '円'; };
  function fMsg(kind, text, title) {
    var m = $('fMsg'); m.className = 'msg ' + kind; m.textContent = '';
    if (title) { var h = document.createElement('h2'); h.textContent = title; m.appendChild(h); }
    m.appendChild(document.createTextNode(text)); show(m, true);
  }
  function fBusy(on) { fz.busy = on; ['fGo', 'fBack', 'fReload', 'fList'].forEach(function (i) { $(i).disabled = on; }); $('tabExpense').disabled = on; $('tabMeal').disabled = on; $('tabEdit').disabled = on; $('tabSummary').disabled = on; $('fGo').textContent = on ? '送信中…' : '確定して送る'; }
  function renderFreeeBar(fr) {
    var b = HS.freeeBar(fr), bar = $('freeeBar');
    if (!b) { show(bar, false); return; }
    show(bar, true); bar.classList.toggle('warn', !b.button);
    $('freeeBarNote').textContent = b.note ? b.note + (b.warn ? '\n' + b.warn : '') : b.warn;
    show($('freeeOpen'), !!b.button); $('freeeOpen').textContent = b.button;
  }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function renderFreeePreview(pv) {
    var wrap = $('fMonths'), names = { corp: '法人', indiv: '個人事業' }, warn = [], block = false, usedBiz = { corp: false, indiv: false };
    wrap.textContent = '';
    $('fNote').textContent = pv.months.length ? 'この内容でfreeeに送ります。件数と合計を確かめてから押してください。確定したあとは、取り消せません。' : '送るものはありません。';
    pv.months.forEach(function (m) {
      var card = el('div', 'fmonth'), h = el('h3', '', m.label);
      if (m.confirmedBefore) h.appendChild(el('span', 'tag', '未確定の分があります'));
      card.appendChild(h);
      ['corp', 'indiv'].forEach(function (b) {
        var x = m[b]; if (!x.count) return; usedBiz[b] = true;
        var row = el('div', 'fbiz'), nm = el('span', 'name', names[b]), sum = el('span', 'sum');
        var big = el('b', '', x.count + '件・' + YEN(x.total)); sum.appendChild(big);
        sum.appendChild(el('span', 'sub', '写真 ' + x.photos + '枚' + (x.retry ? '／うち止まっていた分 ' + x.retry + '件' : '')));
        row.appendChild(nm); row.appendChild(sum); card.appendChild(row);
      });
      if (m.excluded) card.appendChild(el('p', 'fx', 'プライベート・家族 ' + m.excluded + '件は、送りません。'));
      var acc = Object.keys(m.accounts || {}).map(function (k) { var p = k.split('|'); return (names[p[0]] || '') + '：' + p[1] + ' ' + m.accounts[k] + '件'; });
      if (acc.length) card.appendChild(el('p', 'fx', '勘定科目の振り分け（推定）：' + acc.join('、')));
      wrap.appendChild(card);
    });
    ['corp', 'indiv'].forEach(function (b) {
      if (!usedBiz[b]) return;
      var a = pv.auth[b];
      if (a !== 'ok') { block = true; warn.push(names[b] + '：' + (a === 'noauth' ? 'freeeの認可がまだです' : a === 'auth' ? 'freeeの認可が切れています' : 'freeeにつながりませんでした') + '。佑馬さん本人が認可をやり直すまで、送れません。'); return; }
      var lv = pv.live && pv.live[b]; if (lv && lv.live) warn.push(names[b] + '：本物の事業所です。' + (lv.allow ? '送ってよい件数の許可があります。' : '「本番に送ってよい」許可がまだないので、止まります。'));
      var q = pv.quota && pv.quota[b]; if (!q || !q.need) return;
      if (q.remaining == null) warn.push(names[b] + '：写真 ' + q.need + '枚を送ります。ファイルボックスの今月の残りは、分かりません（上限を超えたら、その行は止めます）。');
      else warn.push(names[b] + '：写真 ' + q.need + '枚を送ります。ファイルボックスの今月の残りは ' + q.remaining + '枚です。' + (q.need > q.remaining ? '\n超える分の行は、写真なしでは送らず、止めます。' : ''));
    });
    $('fWarn').textContent = warn.join('\n'); show($('fWarn'), warn.length > 0);
    $('fGo').disabled = !pv.months.length || block;
  }
  function openFreee() {
    show($('listView'), false); show($('freeeView'), true); show($('fMsg'), false); show($('fChatNote'), false); show($('fDone'), false); show($('fButtons'), true); show($('fReload'), false); show($('fWarn'), false);
    $('fMonths').textContent = ''; $('fNote').textContent = '読み込んでいます…'; $('fGo').disabled = true; fz.pv = null; fz.req = null; fz.sig = '';
    var tok = idToken(); if (!tok) { $('fNote').textContent = 'ログイン情報を取得できませんでした。LINEのメニューから開き直してください。'; return; }
    HS.post(CFG.RECEIVER_URL, HS.buildFreeePreviewPayload(tok), undefined, 90000).then(function (r) {
      if (!(r && r.ok)) { $('fNote').textContent = (r && r.network) ? '通信がうまくいきませんでした。もう一度ためしてください。' : ((r && r.message) || '読み込めませんでした。'); show($('fReload'), true); return; }
      fz.pv = r; renderFreeePreview(r);
    });
  }
  function onFreeeGo() {
    if (fz.busy || !fz.pv) return;
    var tok = idToken(); if (!tok) { fMsg('err', 'ログイン情報を取得できませんでした。LINEのメニューから開き直してください。'); return; }
    var expect = HS.freeeExpectOf(fz.pv), sig = JSON.stringify(expect);
    if (sig !== fz.sig || !fz.req) { fz.sig = sig; fz.req = HS.newRequestId(); }          // 同じ内容の再送は同じ送信ID（二重に確定しない）
    fBusy(true); fMsg('busy', 'freeeに送っています。件数が多いと数分かかります。このまま少しお待ちください…');
    HS.post(CFG.RECEIVER_URL, HS.buildFreeeConfirmPayload(tok, fz.req, expect), undefined, 300000).then(function (r) {
      fBusy(false);
      if (r && r.ok) { freeeDone(r); return; }
      if (r && r.network) { fMsg('err', '通信がうまくいきませんでした。どこまで送れたか分かりません。\nもう一度「確定して送る」を押してください（送れていない分だけ送り直し、二重には作りません）。'); show($('fReload'), true); return; }
      fMsg('err', (r && r.message) || '送信できませんでした。');
      show($('fReload'), true);
    });
  }
  function freeeDone(r) {
    var lines = [r.message || '送りました'], names = { corp: '法人', indiv: '個人事業' };
    ['corp', 'indiv'].forEach(function (b) { var x = r.byBiz && r.byBiz[b]; if (x && (x.sent || x.stopped)) lines.push(names[b] + '：' + x.sent + '件送った、' + x.stopped + '件止まった'); });
    fMsg(r.stopped ? 'err' : 'ok', lines.join('\n\n'), r.stopped ? '一部が止まりました' : '確定して送りました');
    show($('fButtons'), false); show($('fDone'), true); $('fClose').hidden = !state.inClient; ed.loaded = false;
    var note = $('fChatNote');
    HS.sendNotice(window.liff, HS.confirmNoticeText(r.months)).then(function (res) {
      note.textContent = res.sent ? 'トークにも結果を送りました（返事が届きます）。' : res.reason === 'external' ? 'LINEの外で開いているため、トークには送っていません。上の内容が結果です。' : 'トークへの確認は送れませんでした。上の内容が結果です。';
      show(note, true);
    });
  }

  // ---- 写真の追加・差し替え ----
  function clearEPhoto() {
    ed.image = null; ed.imageKey = ''; $('eFileCamera').value = ''; $('eFileLibrary').value = '';
    show($('eNewBox'), false); $('eThumbNew').removeAttribute('src'); show($('eBtnRemove'), false); show($('ePhotoInfo'), false); $('ePhotoInfo').textContent = '';
  }
  /** 区分に応じて、写真の欄を出し分ける（保存しない区分では欄を隠して、理由を出す） */
  function ePhotoRefresh() {
    var meal = ed.kind === 'meal', use = $('eUse').value, can = meal || HS.saves(use);
    show($('ePhotoBtns'), can);
    if (!can) clearEPhoto();
    $('ePhotoLabel').textContent = meal ? '食事の写真（追加・差し替え）' : '領収書の写真（追加・差し替え）';
    $('ePhotoHint').textContent = meal ? '写真から栄養の目安を計算し直します（手で直した数字は上書きせず、提案として出します）。前の写真は消さずに残します。'
      : can ? use + 'の領収書として、非公開のフォルダに保存します。差し替えても前の写真は消さず、シートのリンクだけ新しくします。'
      : 'この区分は写真を保存しません';
  }
  function loadCurPhoto(rec, kind) {
    var box = $('eCurBox'), img = $('eThumbCur'), cap = $('eCurCap');
    img.removeAttribute('src');
    if (!rec.photoRev) { show(box, false); return; }
    show(box, true); cap.textContent = 'いまの写真（読み込み中…）';
    var tok = idToken(); if (!tok) { cap.textContent = 'いまの写真あり'; return; }
    HS.post(CFG.RECEIVER_URL, HS.buildPhotoPayload(kind, rec, tok)).then(function (r) {
      if (ed.rec !== rec) return;                                    // 別の記録を開いたあとなら捨てる
      if (r && r.ok && r.image) { img.src = 'data:' + (r.mime || 'image/jpeg') + ';base64,' + r.image; cap.textContent = 'いまの写真'; }
      else cap.textContent = 'いまの写真あり（プレビューなし）';
    });
  }
  function onEFile(ev) {
    var f = ev.target.files && ev.target.files[0];
    if (!f) return;
    show($('eMsg'), false); $('ePhotoInfo').textContent = '縮小しています…'; show($('ePhotoInfo'), true);
    HS.resizeImage(f).then(function (img) {
      ed.image = img; ed.imageKey = f.name + '|' + f.size + '|' + f.lastModified + '|' + img.bytes;
      $('eThumbNew').src = 'data:image/jpeg;base64,' + img.base64; show($('eNewBox'), true); show($('eBtnRemove'), true);
      $('ePhotoInfo').textContent = '新しい写真：' + img.width + '×' + img.height + '・約' + Math.max(1, Math.round(img.bytes / 1024)) + 'KB（保存すると反映されます）';
    }, function (err) {
      clearEPhoto();
      eMsg('err', err && err.message === 'toobig' ? '写真が大きすぎて縮められませんでした。別の写真を選んでください。' : '写真を読み込めませんでした。別の写真を選んでください。');
    });
  }
  function showSuggest(r) {
    var s = r.suggestion; ed.sug = { id: r.id, base: r.base };
    $('eSuggestText').textContent = '新しい写真から出した目安（提案）：約' + Number(s.kcal).toLocaleString('ja-JP') + 'kcal ／ タンパク質 約' + s.protein + 'g ／ 脂質 約' + s.fat + 'g ／ 炭水化物 約' + s.carbs + 'g\n手で直した数字が入っているため、まだ書き換えていません。更新するか選んでください。';
    show($('eSuggest'), true);
  }
  function onApply() {
    if (ed.busy || !ed.sug) return;
    var tok = idToken(); if (!tok) { eMsg('err', 'ログイン情報を取得できませんでした。LINEのメニューから開き直してください。'); return; }
    var sug = ed.sug, payload = HS.buildApplyPayload(sug.id, sug.base, tok, reqFor('apply|' + sug.id));
    eBusy(true); eMsg('busy', '目安を更新しています…');
    HS.post(CFG.RECEIVER_URL, payload).then(function (r) {
      eBusy(false); show($('eSuggest'), false); ed.sug = null;
      if (r && r.ok) { ed.req = null; ed.sig = ''; eMsg('ok', r.message || '目安を更新しました', ''); notify('meal', 'edit', r.id, $('eChatNote')); return; }
      handleFail(r);
    });
  }

  function openEdit(rec, kind) {
    ed.rec = rec; ed.kind = kind; ed.req = null; ed.sig = ''; ed.sug = null; clearEPhoto(); show($('eSuggest'), false);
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
      $('eHint').textContent = rec.hasReceipt ? '新しい写真を選ばない限り、領収書の写真は動かしません。用途を変えても、写真は元のまま残ります（シートに印を付けます）。' : '';
    }
    $('eSave').disabled = false; $('eDelete').disabled = false;
    ePhotoRefresh(); loadCurPhoto(rec, kind);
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
    ed.req = null; ed.sig = ''; clearEPhoto();
    show($('eButtons'), false); show($('eConfirm'), false); show($('eDone'), true); $('eClose').hidden = !state.inClient;
    if (r.suggestion) showSuggest(r); else show($('eSuggest'), false);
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
    var payload = HS.buildUpdatePayload(kind, ed.rec, f, tok, reqFor(JSON.stringify([kind, ed.rec.id, f, ed.imageKey])), ed.image);
    eBusy(true); eMsg('busy', kind === 'meal' ? '保存しています。内容か写真を変えたときは栄養の目安を計算し直すので、数秒かかります…' : (ed.image ? '写真を保存しています…' : '保存しています…'));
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

  // ====================== まとめ ======================
  // 受け口の「summary」だけを呼ぶ（読むだけ・集計値だけ）。日ごとの折れ線（睡眠・摂取（目安）と消費・支出）を、指のスワイプか ＜ ＞ で前の期間へさかのぼれる。
  // 睡眠・消費は受け口が返したOuraの値だけ。無い日は線を切る（0で描かない）。今日の途中の値は点線・薄い色で、平均に入れない。収入は「ルール未定」（数字を作らない）。
  var sm = { period: 'today', offset: 0, shown: 0, seq: 0, loading: false, cache: {}, view: null, dir: '' };
  var SM_TABS = { today: 'smToday', yesterday: 'smYesterday', week: 'smWeek', month: 'smMonth', range: 'smRange' };
  function smTab() { return HS.summaryTabs().filter(function (t) { return t.key === sm.period; })[0]; }
  function smEl(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function smError(text) { var e = $('smErr'); e.textContent = text || ''; show(e, !!text); }
  function smClear() {
    $('smCards').textContent = ''; $('smPeriod').textContent = ''; $('smNavSub').textContent = ''; sm.view = null;
    show($('smNav'), false); show($('smNow'), false); show($('smNotice'), false); show($('smIncome'), false); show($('smHint'), false); show($('smFetched'), false); if ($('smFetched')) $('smFetched').textContent = '';
  }
  function smTabs() {
    HS.summaryTabs().forEach(function (t) { var b = $(SM_TABS[t.key]); b.textContent = t.label; b.setAttribute('aria-selected', sm.period === t.key ? 'true' : 'false'); });
    show($('smRangeBox'), sm.period === 'range');
  }
  function showSummary() {
    smTabs(); smError(''); sm.seq++; sm.loading = false; sm.offset = 0; sm.shown = 0; sm.cache = {};
    if (sm.period === 'range') {
      var t = HS.todayJst();
      if (!$('smTo').value && !$('smFrom').value) { $('smTo').value = t; $('smFrom').value = t.slice(0, 8) + '01'; }
      $('smFrom').max = t; $('smTo').max = t;
      smClear(); $('smNote').textContent = '開始日と終了日を選んで、「この期間で集計する」を押してください。';
      return;
    }
    loadSummary();
  }
  function smUnitBack(n) {
    var t = sm.period, d7 = smTab().period === 'days7';
    return (t === 'today' || t === 'yesterday') ? n + '日前' : t === 'week' ? (d7 ? n + 'つ前の7日間' : n + '週前') : t === 'month' ? n + 'か月前' : n + 'つ前の期間';
  }
  function loadSummary() {
    smError('');
    var from = $('smFrom').value, to = $('smTo').value;
    if (sm.period === 'range') {
      var bad = HS.validateRange(from, to);
      if (bad.length) { sm.seq++; sm.loading = false; smClear(); $('smNote').textContent = ''; smError(bad.join('\n')); return; }     // 空・開始日が後ろ → 送らない
    }
    var tok = idToken();
    if (!tok) { smClear(); $('smNote').textContent = 'ログイン情報を取得できませんでした。LINEのメニューから開き直してください。'; return; }
    var my = ++sm.seq, tab = smTab(), off = sm.offset, key = tab.period + '|' + off + '|' + from + '|' + to;
    function ask(n) {
      var k = tab.period + '|' + n + '|' + from + '|' + to;
      if (n > 0 && sm.cache[k]) return Promise.resolve(sm.cache[k]);
      return HS.post(CFG.RECEIVER_URL, HS.buildSummaryPayload(tok, tab.period, from, to, { series: true, offset: n })).then(function (res) {
        if (res && res.ok && n > 0) sm.cache[k] = res;
        return res;
      });
    }
    function askDebt(end) {
      var f = HS.addYmd(end, 1 - HS.SLEEP_DEBT_NIGHTS), k = 'range|0|' + f + '|' + end;
      if (sm.cache[k]) return Promise.resolve(sm.cache[k]);
      return HS.post(CFG.RECEIVER_URL, HS.buildSummaryPayload(tok, 'range', f, end, { series: true, offset: 0 })).then(function (res) {
        if (res && res.ok) sm.cache[k] = res;
        return res;
      });
    }
    function afterCur(r, pr) {
      if (my !== sm.seq) return;
      if (!(r && r.ok)) {
        sm.loading = false; $('smCards').classList.remove('sm-loading');
        $('smNote').textContent = ''; sm.offset = sm.shown;
        if (!sm.view) smClear();
        smError(r && r.network ? '通信がうまくいきませんでした。もう一度お試しください。' : ((r && r.message) || '読み込めませんでした。')); return;
      }
      if (off > 0) sm.cache[key] = r;
      var end = (r.to && r.today && r.to > r.today) ? r.today : (r.to || HS.todayJst());
      askDebt(end).then(function (dr) {
        if (my !== sm.seq) return;
        sm.loading = false; $('smCards').classList.remove('sm-loading');
        renderSummary(r, (pr && pr.ok && !pr.beforeFirst) ? pr : null, (dr && dr.ok) ? dr : null);
      });
    }
    sm.loading = true;
    $('smNote').textContent = '読み込んでいます…'; $('smCards').classList.add('sm-loading');
    if (off > 0 && sm.cache[key]) {
      return ask(off + 1).then(function (pr) { afterCur(sm.cache[key], pr); });
    }
    Promise.all([ask(off), ask(off + 1)]).then(function (pair) {
      if (my !== sm.seq) return;
      afterCur(pair[0], pair[1]);
    });
  }
  function smDrawOld(r) {                                   // series を付けても daily が返らない（古い受け口）。これまでの5枚で出す
    $('smCards').textContent = '';
    HS.summaryCards(r).forEach(function (c) {
      var d = smEl('div', 'smcard' + (c.muted ? ' muted' : '')); d.setAttribute('data-key', c.key);
      var h = smEl('h3', null, c.title); if (c.tag) h.appendChild(smEl('span', 'tag', c.tag)); d.appendChild(h);
      d.appendChild(smEl('div', 'val', c.value));
      if (c.parts && c.parts.length) {
        var ps = smEl('div', 'smparts'); c.parts.forEach(function (p) { var sp = smEl('span', null, p[0] + ' '); sp.appendChild(smEl('b', null, p[1])); ps.appendChild(sp); }); d.appendChild(ps);
      }
      d.appendChild(smEl('p', 'sub', c.note));
      $('smCards').appendChild(d);
    });
  }
  function smDrawCard(c) {
    if (c.layout === 'rings') {
      var d = smEl('div', 'smcard'); d.setAttribute('data-key', c.key);
      d.appendChild(smEl('h3', null, c.title));
      var row = smEl('div', 'rings');
      (c.rings || []).forEach(function (rg) {
        var cell = smEl('div', 'ring' + (rg.empty ? ' empty' : '')); cell.setAttribute('data-ring', rg.key);
        var box = smEl('div', 'ring-svg'); box.innerHTML = rg.svg || '';
        var inn = smEl('div', 'in'); inn.innerHTML = rg.html || ''; box.appendChild(inn);
        cell.appendChild(box);
        var nm = smEl('div', 'name', rg.name || '');
        if (rg.nameExtra) nm.appendChild(document.createTextNode('（' + rg.nameExtra + '）'));
        if (rg.tag) nm.appendChild(smEl('span', 'tag', rg.tag));
        cell.appendChild(nm);
        row.appendChild(cell);
      });
      d.appendChild(row);
      if (c.ringNote) d.appendChild(smEl('p', 'sub', c.ringNote));
      $('smCards').appendChild(d); return;
    }
    if (c.layout === 'detail') {
      var d2 = smEl('div', 'smcard detail'); d2.setAttribute('data-key', c.key);
      (c.rows || []).forEach(function (row) {
        var r = smEl('div', 'r'); r.setAttribute('data-row', row.key || '');
        var left = smEl('span', 'l');
        left.appendChild(document.createTextNode(row.label || ''));
        if (row.tag) left.appendChild(smEl('span', 'tag', row.tag));
        r.appendChild(left);
        r.appendChild(smEl('b', null, row.value || ''));
        if (row.eq) r.appendChild(smEl('div', 'eq', row.eq));
        if (row.pie && row.pie.length) {
          var lg = smEl('div', 'exlegs');
          row.pie.forEach(function (p) {
            var leg = smEl('div', 'leg');
            var sw = smEl('span', 'sw'); sw.style.background = p.color || ''; leg.appendChild(sw);
            var nm = smEl('span', 'name', p.label);
            if (p.tag) nm.appendChild(smEl('span', 'tag', p.tag));
            leg.appendChild(nm);
            leg.appendChild(smEl('b', null, p.text || ''));
            if (p.state) leg.appendChild(smEl('span', 'state', p.state));
            if (p.pct != null && !(p.value === 0 && p.state)) leg.appendChild(smEl('span', 'pct', p.pct + '%'));
            lg.appendChild(leg);
          });
          r.appendChild(lg);
        }
        d2.appendChild(r);
      });
      $('smCards').appendChild(d2); return;
    }
    var d = smEl('div', 'smcard' + ((c.head && c.head.none) ? ' muted' : '')); d.setAttribute('data-key', c.key);
    var h = smEl('h3', null, c.title); if (c.tag) h.appendChild(smEl('span', 'tag', c.tag)); d.appendChild(h);
    if (c.head) {
      var hd = smEl('div', 'smhead'); if (c.head.label) hd.appendChild(smEl('span', 'smhl', c.head.label));
      var v = smEl('div', 'val', c.head.value); if (c.head.unit) v.appendChild(smEl('small', null, c.head.unit)); hd.appendChild(v); d.appendChild(hd);
    }
    if (c.chart) { var ch = smEl('div', 'smchart'); ch.innerHTML = c.chart; d.appendChild(ch); }
    if (c.parts && c.parts.length) { var ps = smEl('div', 'smparts'); c.parts.forEach(function (p) { var sp = smEl('span', null, p[0] + ' '); sp.appendChild(smEl('b', null, p[1])); ps.appendChild(sp); }); d.appendChild(ps); }
    (c.notes || []).forEach(function (n) { d.appendChild(smEl('p', 'sub', n)); });
    $('smCards').appendChild(d);
  }
  function renderSummary(r, prevR, debtR) {
    $('smNote').textContent = ''; smError(''); $('smCards').classList.remove('sm-loading');
    var tab = smTab(), v = HS.summaryView(r, tab, prevR, debtR);
    $('smPeriod').textContent = HS.summaryPeriodText(r); show($('smNav'), true);
    if (!v) { sm.view = null; sm.shown = 0; $('smCards').textContent = ''; smDrawOld(r); $('smPrev').disabled = true; $('smNext').disabled = true; show($('smNow'), false); show($('smHint'), false); show($('smNotice'), false); show($('smIncome'), false); show($('smFetched'), false); $('smNavSub').textContent = ''; return; }
    sm.view = v; sm.shown = v.nav.offset; sm.offset = v.nav.offset;
    $('smCards').textContent = ''; v.cards.forEach(smDrawCard);
    $('smNavSub').textContent = v.nav.offset === 0 ? tab.label : smUnitBack(v.nav.offset);
    var pv = $('smPrev'), nx = $('smNext');
    pv.disabled = !v.nav.canPrev; nx.disabled = !v.nav.canNext;
    pv.setAttribute('aria-label', v.nav.prev); nx.setAttribute('aria-label', v.nav.next); pv.title = v.nav.prev; nx.title = v.nav.next;
    show($('smNow'), v.nav.offset > 0);
    var nt = $('smNotice'); nt.textContent = [v.notice, v.thinNote, v.todayNote].filter(Boolean).join('\n'); show(nt, !!nt.textContent);
    var ic = $('smIncome'); ic.textContent = v.income; show(ic, true);
    var ft = $('smFetched');
    if (ft) {
      ft.textContent = '';
      (v.fetched || []).forEach(function (row) {
        var line = smEl('div', 'fl');
        line.appendChild(smEl('span', null, row.label));
        line.appendChild(smEl('b', null, row.text));
        ft.appendChild(line);
      });
      show(ft, !!(v.fetched && v.fetched.length));
    }
    var hi = $('smHint'); hi.textContent = v.hint || hi.textContent; show(hi, true);
    var box = $('smCards'); box.classList.remove('in-prev', 'in-next');
    if (sm.dir) { void box.offsetWidth; box.classList.add(sm.dir === 'prev' ? 'in-prev' : 'in-next'); sm.dir = ''; }
  }
  function smPick(period) { sm.period = period; showSummary(); }
  // 前（過去）へ＝+1、次（今のほう）へ＝-1。動けるのは、受け口が「前の期間がある」と返したときだけ。読み込み中は動かさない。
  function smMove(delta) {
    if (sm.loading || !sm.view) return;
    if (delta > 0 && !sm.view.nav.canPrev) return;
    if (delta < 0 && !sm.view.nav.canNext) return;
    sm.offset = Math.max(0, sm.shown + delta); sm.dir = delta > 0 ? 'prev' : 'next'; loadSummary();
  }
  function smBackNow() { if (sm.loading || !sm.view) return; sm.offset = 0; sm.dir = 'next'; loadSummary(); }
  function smSwipe() {                                      // 指（ポインター）で左右になぞる。右へなぞる＝前の期間、左へ＝次の期間。縦のスクロールはそのまま
    var body = $('smBody'), cards = $('smCards'), g = null;
    function reset() { cards.style.transform = ''; }
    body.addEventListener('pointerdown', function (e) { if (e.pointerType === 'mouse' && e.button !== 0) return; g = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now(), lock: false }; });
    body.addEventListener('pointermove', function (e) {
      if (!g || e.pointerId !== g.id) return;
      var dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (!g.lock && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.5) g.lock = true;
      if (g.lock) cards.style.transform = 'translateX(' + Math.max(-48, Math.min(48, dx * 0.35)) + 'px)';
    });
    body.addEventListener('pointerup', function (e) {
      if (!g || e.pointerId !== g.id) return;
      var s = g, dx = e.clientX - s.x, dy = e.clientY - s.y; g = null; reset();
      if (Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - s.t < 1200) smMove(dx > 0 ? 1 : -1);
    });
    body.addEventListener('pointercancel', function () { g = null; reset(); });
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
    $('tabSummary').addEventListener('click', function () { if (!state.busy && !ed.busy) { if (state.mode === 'summary') showSummary(); else setMode('summary'); } });
    Object.keys(SM_TABS).forEach(function (k) { $(SM_TABS[k]).addEventListener('click', function () { smPick(k); }); });
    $('smGo').addEventListener('click', function () { sm.offset = 0; sm.shown = 0; sm.cache = {}; loadSummary(); });
    $('smPrev').addEventListener('click', function () { smMove(1); });
    $('smNext').addEventListener('click', function () { smMove(-1); });
    $('smNow').addEventListener('click', smBackNow);
    smSwipe();
    $('lsExpense').addEventListener('click', function () { ed.tab = 'expense'; $('lsExpense').setAttribute('aria-selected', 'true'); $('lsMeal').setAttribute('aria-selected', 'false'); renderList(); });
    $('lsMeal').addEventListener('click', function () { ed.tab = 'meal'; $('lsExpense').setAttribute('aria-selected', 'false'); $('lsMeal').setAttribute('aria-selected', 'true'); renderList(); });
    $('editView').addEventListener('submit', onEditSubmit);
    $('freeeOpen').addEventListener('click', function () { if (!ed.busy && !fz.busy) openFreee(); });
    $('fGo').addEventListener('click', onFreeeGo);
    $('fReload').addEventListener('click', function () { if (!fz.busy) openFreee(); });
    $('fBack').addEventListener('click', function () { if (!fz.busy) showList(); });
    $('fList').addEventListener('click', function () { showList(); });
    $('fClose').addEventListener('click', function () { try { liff.closeWindow(); } catch (e) { /* noop */ } });
    $('eAmount').addEventListener('input', function () { var d = HS.digitsOnly($('eAmount').value); if ($('eAmount').value !== d) $('eAmount').value = d; });
    $('eDelete').addEventListener('click', function () { if (ed.busy) return; show($('eMsg'), false); show($('eButtons'), false); show($('eConfirm'), true); });
    $('eNo').addEventListener('click', function () { show($('eConfirm'), false); show($('eButtons'), true); });
    $('eYes').addEventListener('click', onDeleteGo);
    $('eBack').addEventListener('click', function () { if (!ed.busy) showList(); });
    $('eList').addEventListener('click', function () { showList(); });
    $('eClose').addEventListener('click', function () { try { liff.closeWindow(); } catch (e) { /* noop */ } });
    $('eUse').addEventListener('change', ePhotoRefresh);
    $('eBtnCamera').addEventListener('click', function () { $('eFileCamera').click(); });
    $('eBtnLibrary').addEventListener('click', function () { $('eFileLibrary').click(); });
    $('eFileCamera').addEventListener('change', onEFile); $('eFileLibrary').addEventListener('change', onEFile);
    $('eBtnRemove').addEventListener('click', clearEPhoto);
    $('eApply').addEventListener('click', onApply);
    $('eKeep').addEventListener('click', function () { ed.sug = null; show($('eSuggest'), false); });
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
