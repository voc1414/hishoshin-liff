/* common.js — 画面に依存しない部分（日付・金額・入力チェック・写真の縮小・送信）。node でテストする。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HS = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var USES = ['法人', '個人事業', 'プライベート', '家族'];
  var RECEIPT_USES = ['法人', '個人事業'];          // 写真を保存する用途（受け口と同じ）
  var LIMITS = { MAX_AMOUNT: 999999999, MAX_MEMO: 100, MAX_EDGE: 1280, QUALITY: 0.7, MAX_IMAGE_BYTES: 2400000, TIMEOUT_MS: 60000 };

  /** 日本時間の今日 'YYYY-MM-DD' */
  function todayJst(now) {
    var p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now || new Date());
    return p;
  }
  /** 全角数字なども半角にして、数字だけ残す（最大9桁） */
  function digitsOnly(s) { return String(s == null ? '' : s).normalize('NFKC').replace(/[^0-9]/g, '').slice(0, 9); }
  function yen(s) { var d = digitsOnly(s); return d === '' ? '' : Number(d).toLocaleString('ja-JP') + '円'; }
  function saves(use) { return RECEIPT_USES.indexOf(use) >= 0; }

  /** 長辺を max に収める（拡大はしない） */
  function fitSize(w, h, max) {
    var s = Math.min(1, max / Math.max(w, h));
    return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
  }

  /** 送信前の入力チェック（受け口と同じ向きの簡易版。最終判断はサーバー）。戻り: メッセージの配列（空なら OK） */
  function validate(f, today) {
    var m = [];
    if (USES.indexOf(f.use) < 0) m.push('用途を選んでください');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date || '')) m.push('日付を選んでください');
    else if (f.date > today) m.push('日付が未来になっています');
    var a = digitsOnly(f.amount);
    if (a === '' || Number(a) <= 0) m.push('金額を入れてください（1円以上）');
    else if (Number(a) > LIMITS.MAX_AMOUNT) m.push('金額が大きすぎます');
    var memo = String(f.memo == null ? '' : f.memo).normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (memo === '') m.push('但し（何の支払いか）を入れてください');
    else if (memo.length > LIMITS.MAX_MEMO) m.push('但しは100文字までです');
    return m;
  }

  var KINDS = ['', '朝', '昼', '夕', '間食'];            // 食事の時間帯（空＝指定なし）
  var MEAL = { MAX_TEXT: 200, TIMEOUT_MS: 90000 };      // 食事は栄養の計算（Gemini）を待つので、送信の待ち時間を長めに取る

  /** 開いたURLから、支出・食事・修正・まとめのどれかを決める。?mode=meal（LIFF URL の後ろに付けた query）、またはログイン後に戻ってくる liff.state の中の mode=meal */
  function modeFromUrl(search) {
    var q = String(search || '');
    var m = /(?:^|[?&])mode=(meal|expense|edit|summary)(?:&|$)/.exec(q);
    if (m) return m[1];
    var st = /(?:^|[?&])liff\.state=([^&]*)/.exec(q);
    if (st) { try { var inner = decodeURIComponent(st[1].replace(/\+/g, ' ')); var mm = /(?:^|[?&\/])mode=(meal|expense|edit|summary)(?:&|$)/.exec(inner); if (mm) return mm[1]; } catch (e) { /* noop */ } }
    return 'expense';
  }

  /** 食事の入力チェック（受け口と同じ向きの簡易版。最終判断はサーバー）。hasImage: 写真があるか */
  function validateMeal(f, today, hasImage) {
    var m = [];
    if (KINDS.indexOf(f.kind || '') < 0) m.push('時間帯を選び直してください');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date || '')) m.push('日付を選んでください');
    else if (f.date > today) m.push('日付が未来になっています');
    var text = String(f.text == null ? '' : f.text).normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (text === '' && !hasImage) m.push('食べたものを入れるか、写真を付けてください');
    else if (text.length > MEAL.MAX_TEXT) m.push('食べたものは200文字までです');
    return m;
  }
  function buildMealPayload(f, idToken, requestId, image) {
    var p = { action: 'submit_meal', id_token: idToken, requestId: requestId, date: f.date, kind: f.kind || '', text: String(f.text || '').trim() };
    if (image) { p.image = image.base64; p.imageMime = 'image/jpeg'; }
    return p;
  }

  /** 送信する中身。写真は、保存する用途（法人・個人事業）のときだけ付ける（プライベート・家族は送らない） */
  function buildPayload(f, idToken, requestId, image) {
    var p = { action: 'submit', id_token: idToken, requestId: requestId, use: f.use, date: f.date, amount: digitsOnly(f.amount), memo: String(f.memo || '').trim() };
    if (image && saves(f.use)) { p.image = image.base64; p.imageMime = 'image/jpeg'; }
    return p;
  }

  // ---------- 修正・削除（?mode=edit） ----------
  var SNAP = { expense: ['use', 'date', 'amount', 'memo', 'kubun'], meal: ['date', 'type', 'text', 'kcal', 'status'] };
  /** 画面を開いたとき（一覧を読んだとき）の値。保存・削除のとき受け口へ渡し、シートの今の値と同じか確かめてもらう */
  function baseOf(kind, rec, withPhotoRev) {
    var o = {}; SNAP[kind].forEach(function (k) { o[k] = rec[k]; });
    if (rec.photoRev || withPhotoRev) o.photoRev = rec.photoRev || '';       // 写真があるとき（または写真を送るとき）は、開いたときの写真の見分けも渡す
    return o;
  }
  function buildListPayload(idToken, days) { return { action: 'list_records', id_token: idToken, days: days || 14 }; }
  /** 修正の送信内容。image（縮小済みの写真）は、食事か、保存する用途（法人・個人事業）の支出のときだけ付ける */
  function buildUpdatePayload(kind, rec, fields, idToken, requestId, image) {
    var f = kind === 'meal' ? { date: fields.date, kind: fields.kind || '', text: String(fields.text || '').trim() }
      : { use: fields.use, kubun: fields.kubun || '支出', date: fields.date, amount: digitsOnly(fields.amount), memo: String(fields.memo || '').trim() };
    var send = !!image && (kind === 'meal' || saves(fields.use));
    var p = { action: 'update_record', id_token: idToken, requestId: requestId, kind: kind, id: rec.id, base: baseOf(kind, rec, send), fields: f };
    if (send) { p.image = image.base64; p.imageMime = 'image/jpeg'; }
    return p;
  }
  /** いまの写真を見せるために、保存済みの写真を取りにいく（読むだけ） */
  function buildPhotoPayload(kind, rec, idToken) { return { action: 'get_photo', id_token: idToken, kind: kind, id: rec.id }; }
  /** 「提案」の目安を反映する（提案の中身はサーバーが控えている。画面からは数字を送らない）。base はサーバーが返した、保存直後の値 */
  function buildApplyPayload(id, base, idToken, requestId) { return { action: 'apply_estimate', id_token: idToken, requestId: requestId, kind: 'meal', id: id, base: base }; }
  // ---------- freee連携（月初の「確定」）。受け口が FREEE_ENABLED でなければ、list_records の返事に freee が付かず、この画面は出ない ----------
  function buildFreeePreviewPayload(idToken) { return { action: 'freee_preview', id_token: idToken }; }
  /** 確認画面で見せた月・事業所ごとの件数と合計。確定のとき一緒に送り、受け口が今のシートと同じか確かめる */
  function freeeExpectOf(pv) {
    var o = {};
    (pv.months || []).forEach(function (m) { o[m.ym] = { corp: { count: m.corp.count, total: m.corp.total }, indiv: { count: m.indiv.count, total: m.indiv.total } }; });
    return o;
  }
  function buildFreeeConfirmPayload(idToken, requestId, expect) { return { action: 'freee_confirm', id_token: idToken, requestId: requestId, expect: expect }; }
  /** 一覧の上のボタン（list_records の freee）。出さないときは null。{ note, button, warn } */
  function freeeBar(fr) {
    if (!fr || !fr.enabled || !fr.ready) return null;
    var auth = fr.auth || {}, names = { corp: '法人', indiv: '個人事業' }, bad = [];
    ['corp', 'indiv'].forEach(function (b) { if (auth[b] === 'reauth' || (auth[b] === 'noauth' && fr.pending)) bad.push(names[b] + (auth[b] === 'reauth' ? '（認可が切れています）' : '（認可がまだです）')); });
    var warn = bad.length ? 'freeeの認可が必要です：' + bad.join('、') + '。佑馬さん本人が、認可をやり直してください。' : '';
    if (!fr.pending) return warn ? { note: '', button: '', warn: warn } : null;
    return { note: fr.pending.partial ? '未確定の分があります（' + fr.pending.count + '件）' : 'freeeにまだ送っていない支出があります（' + fr.pending.count + '件）', button: fr.pending.label, warn: warn };
  }
  /** 確定のあとトークへ送る合図（月だけ。金額・中身は入れない）。LINE側が完全一致で読む */
  function confirmNoticeText(months) {
    var ms = (months || []).slice().sort();
    return NOTICE.confirm + (ms.length > 1 ? ms[0] + '〜' + ms[ms.length - 1] : ms[0]);
  }
  function buildCancelPayload(kind, rec, idToken, requestId) {
    return { action: 'cancel_record', id_token: idToken, requestId: requestId, kind: kind, id: rec.id, base: baseOf(kind, rec) };
  }

  // ---------- トークへの「ID だけの合図」（liff.sendMessages）。LINEのコード側（Main.gs の parseFormNotice_）が、この形を完全一致で読む ----------
  var NOTICE = { confirm: '🧾フォームで確定：', add: '📝フォームで記録：', addMeal: '🍽フォームで食事記録：', edit: '✏️フォームで修正：', editMeal: '✏️フォームで食事修正：', del: '🗑フォームで削除：', delMeal: '🗑フォームで食事削除：' };
  function noticeText(kind, action, id) {
    var key = action === 'add' ? 'add' : action === 'edit' ? 'edit' : 'del';
    return NOTICE[key + (kind === 'meal' ? 'Meal' : '')] + id;
  }
  /**
   * LINEのトークに合図を送る。LIFFがトーク画面（1:1・グループ・複数人）から開かれ、chat_message.write が有効なときだけ使える（LINE公式の仕様）。
   * 使えない・失敗しても何も止めない。戻り: Promise<{ sent:boolean, reason:'sent'|'external'|'nochat'|'noscope'|'failed' }>
   */
  function sendNotice(lf, text, timeoutMs) {
    return new Promise(function (resolve) {
      var settled = false, timer = null;
      function fin(sent, reason) { if (!settled) { settled = true; if (timer) clearTimeout(timer); resolve({ sent: sent, reason: reason }); } }
      try {
        if (!lf || typeof lf.sendMessages !== 'function' || !lf.isInClient || !lf.isInClient()) return fin(false, 'external');
        var ctx = typeof lf.getContext === 'function' ? lf.getContext() : null;
        if (ctx && ctx.type && ['utou', 'group', 'room'].indexOf(ctx.type) < 0) return fin(false, 'nochat');
        if (ctx && Array.isArray(ctx.scope) && ctx.scope.indexOf('chat_message.write') < 0) return fin(false, 'noscope');
        timer = setTimeout(function () { fin(false, 'failed'); }, timeoutMs || 6000);
        Promise.resolve(lf.sendMessages([{ type: 'text', text: text }])).then(function () { fin(true, 'sent'); }, function () { fin(false, 'failed'); });
      } catch (e) { fin(false, 'failed'); }
    });
  }


  // ---------------- まとめ（?mode=summary）----------------
  var SUMMARY_PERIODS = ['today', 'yesterday', 'week', 'month', 'range'];
  var SUMMARY_USES = ['法人', '個人事業', 'プライベート', '家族'];   // 内訳の並び（支出フォームの用途と同じ順）
  var SUMMARY_NOTES = {
    sleep: 'この期間のOuraの睡眠時間は、まだありません。睡眠スコアを時間の代わりには出しません。',
    burn: 'この期間のOuraの消費カロリーは、まだありません。推定では埋めません。',
    sleepOk: 'Ouraの主な睡眠（昼寝は含みません）の時間です。',
    burnOk: 'Ouraが測った1日の総消費カロリーです（基礎代謝を含みます）。その日の途中は、まだ少ない値のことがあります。',
    multi: '複数日のときは、データのある日だけの1日あたりの平均です。',
    intake: 'AIによる推定の目安です。実際とは違うことがあります。',
    income: '何を収入として数えるかは、これから決めます。決まるまで金額は出しません。',
    expense: '有効な記録だけの合計です（取消は含めません）。'
  };

  /** 受け口へ送る「まとめ」の依頼。from / to は指定期間のときだけ付ける。 */
  function buildSummaryPayload(idToken, period, from, to, opts) {
    var p = { action: 'summary', id_token: idToken, period: period };
    if (period === 'range') { p.from = from; p.to = to; }
    if (opts && opts.series) { p.series = true; p.offset = Math.max(0, Math.floor(Number(opts.offset) || 0)); }   // 折れ線用（日ごとの配列）と、いくつ前の期間か
    return p;
  }

  /** 指定期間の入力チェック（受け口と同じ向きの簡易版。最終判断はサーバー）。戻り: メッセージの配列（空なら OK） */
  function validateRange(from, to) {
    var m = [], re = /^\d{4}-\d{2}-\d{2}$/;
    var f = String(from == null ? '' : from).trim(), t = String(to == null ? '' : to).trim();
    if (f === '') m.push('開始日を選んでください');
    else if (!re.test(f)) m.push('開始日の形式が正しくありません');
    if (t === '') m.push('終了日を選んでください');
    else if (!re.test(t)) m.push('終了日の形式が正しくありません');
    if (!m.length && f > t) m.push('開始日が終了日より後ろです。開始日は、終了日と同じか、それより前にしてください');
    return m;
  }

  var WD = ['日', '月', '火', '水', '木', '金', '土'];
  function md(ymd) {
    var p = String(ymd).split('-');
    return parseInt(p[1], 10) + '/' + parseInt(p[2], 10) + '（' + WD[new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay()] + '）';
  }
  /** 期間の見出し。例：12/7（月）〜12/13（日）／同じ日なら 12/6（日）だけ */
  function summaryPeriodText(r) {
    if (!r || !r.from || !r.to) return '';
    return r.from === r.to ? md(r.from) : md(r.from) + '〜' + md(r.to);
  }
  /** 最終取得の短い表記（日本時間）。例「12/8 9:00」。無いときは空文字。 */
  function fmtFetchedAt(v) {
    if (v == null || v === '') return '';
    if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime())) {
      var y = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(v);
      var get = function (t) { var i; for (i = 0; i < y.length; i++) if (y[i].type === t) return y[i].value; return ''; };
      return parseInt(get('month'), 10) + '/' + parseInt(get('day'), 10) + ' ' + String(parseInt(get('hour'), 10)) + ':' + get('minute');
    }
    var s = String(v).trim();
    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})/);
    if (!m) return '';
    return parseInt(m[2], 10) + '/' + parseInt(m[3], 10) + ' ' + parseInt(m[4], 10) + ':' + m[5];
  }
  /** 受け口の fetched → 画面の短い行。時刻の無い項目は出さない。 */
  function fetchedLines(f) {
    if (!f || typeof f !== 'object') return [];
    var rows = [
      { key: 'sleep', label: '睡眠', at: f.sleep },
      { key: 'intake', label: '摂取', at: f.intake },
      { key: 'burn', label: '消費', at: f.burn },
      { key: 'expenseForm', label: '支出（入力）', at: f.expenseForm },
      { key: 'expenseCard', label: 'クレカ取込', at: f.expenseCard },
      { key: 'expenseAmex', label: 'アメックス', at: f.expenseAmex }
    ], out = [], i, t;
    for (i = 0; i < rows.length; i++) {
      t = fmtFetchedAt(rows[i].at);
      if (t) out.push({ key: rows[i].key, label: rows[i].label, text: '最終取得 ' + t });
    }
    return out;
  }
  function num(n) { return Number(n || 0).toLocaleString('ja-JP'); }
  /** 分 → 「7時間30分」「7時間」「45分」 */
  function fmtMinutes(m) {
    m = Math.round(Number(m));
    var h = Math.floor(m / 60), r = m % 60;
    return h === 0 ? r + '分' : (r === 0 ? h + '時間' : h + '時間' + r + '分');
  }
  function okNum(n) { return typeof n === 'number' && isFinite(n) && n > 0; }
  /** 睡眠時間・消費カロリーのカード。サーバーが state:'ok' と正の数字を返したときだけ数字を出す（それ以外は「データなし」） */
  function ouraCard(key, title, o, span) {
    o = o || {};
    var none = { key: key, title: title, value: 'データなし', tag: '', muted: true, note: SUMMARY_NOTES[key], parts: [] };
    if (o.state !== 'ok' || !okNum(o.days)) return none;
    var multi = span > 1 || o.days > 1;
    if (key === 'sleep') {
      if (!okNum(o.avgMinutes)) return none;
      return { key: key, title: title, value: (multi ? '平均 ' : '') + fmtMinutes(o.avgMinutes), tag: '', muted: false,
        note: SUMMARY_NOTES.sleepOk + (multi ? '\n' + SUMMARY_NOTES.multi : ''), parts: multi ? [['データのある日数', o.days + '日']] : [] };
    }
    if (!okNum(o.avgKcal)) return none;
    return { key: key, title: title, value: (multi ? '平均 ' : '') + num(o.avgKcal) + ' kcal' + (multi ? '／日' : ''), tag: '', muted: false,
      note: SUMMARY_NOTES.burnOk + (multi ? '\n' + SUMMARY_NOTES.multi : ''),
      parts: multi ? [['合計', num(o.totalKcal) + ' kcal'], ['データのある日数', o.days + '日']] : [] };
  }
  function daySpan(r) {
    if (!r || !r.from || !r.to) return 1;
    return Math.round((Date.UTC.apply(null, String(r.to).split('-').map(function (x, i) { return i === 1 ? +x - 1 : +x; })) -
      Date.UTC.apply(null, String(r.from).split('-').map(function (x, i) { return i === 1 ? +x - 1 : +x; }))) / 86400000) + 1;
  }

  /**
   * 受け口の返事 → 画面に出す5枚のカード。 [{ key, title, value, tag, muted, note, parts }]
   *   睡眠時間・消費カロリー：受け口が state:'ok' と正の数字を返したときだけ数字を出す（睡眠は「7時間30分」、消費は「2,300 kcal」。複数日は「平均」と日数・合計）。それ以外は「データなし」（推定しない）
   *   摂取カロリー：合計と「目安」の札。推定済みが無ければ「記録なし」（未推定だけの日は「未推定」）
   *   支出：合計と、用途ごとの内訳（家族も合計に含む）
   *   収入：ルールが決まるまで「ルール未定」（金額は受け取らない・出さない）
   */
  function summaryCards(r) {
    r = r || {};
    var cards = [];
    var span = daySpan(r);
    cards.push(ouraCard('sleep', '睡眠時間', r.sleep, span));
    var ik = r.intake || {}, ikNote = SUMMARY_NOTES.intake;
    if (ik.pending > 0) ikNote += '\nまだ目安が出ていない食事が' + ik.pending + '件あります（合計に含めていません）。';
    cards.push({ key: 'intake', title: '摂取カロリー', tag: '目安', muted: !(ik.count > 0),
      value: ik.count > 0 ? '約' + num(ik.kcal) + ' kcal' : (ik.pending > 0 ? '未推定' : '記録なし'), note: ikNote, parts: [] });
    cards.push(ouraCard('burn', '消費カロリー', r.burn, span));
    var ex = r.expense || { total: 0, byUse: {} };
    cards.push({ key: 'expense', title: '支出', value: num(ex.total) + '円', tag: '', muted: false,
      note: SUMMARY_NOTES.expense + '\n家族も合計に含めています（内訳は別に出します）。',
      parts: SUMMARY_USES.map(function (u) { return [u, num((ex.byUse || {})[u]) + '円']; }) });
    cards.push({ key: 'income', title: '収入', value: 'ルール未定', tag: '', muted: true, note: SUMMARY_NOTES.income, parts: [] });
    return cards;
  }


  // ---------------- まとめ：案G（折れ線）とスワイプ ----------------
  /**
   * 「今週」タブの意味を決める設定。これ1つで切り替える。
   *   'monday'：今週（月曜始まり）。既定。13点目で決めた形。
   *   'days7' ：7日間（今日までの7日間）。佑馬さんが決めたら、ここだけ 'days7' にする。
   */
  var SUMMARY_WEEK_MODE = 'monday';
  /** 期間タブの一覧。key は画面の部品、period は受け口へ送る値。 */
  function summaryTabs(mode) {
    var d7 = (mode || SUMMARY_WEEK_MODE) === 'days7';
    return [
      { key: 'today', label: '今日', period: 'today', prev: '前の日', next: '次の日' },
      { key: 'yesterday', label: '昨日', period: 'yesterday', prev: '前の日', next: '次の日' },
      { key: 'week', label: d7 ? '7日間' : '今週', period: d7 ? 'days7' : 'week', prev: d7 ? '前の7日間' : '前の週', next: d7 ? '次の7日間' : '次の週' },
      { key: 'month', label: '今月', period: 'month', prev: '前の月', next: '次の月' },
      { key: 'range', label: '指定期間', period: 'range', prev: '前の期間', next: '次の期間' }
    ];
  }

  function sumOf(a) { var t = 0; a.forEach(function (x) { t += x; }); return t; }
  function nn(v) { return v != null && typeof v === 'number' && isFinite(v); }

  /**
   * 期間 [from, to] の合計・平均（日ごとの配列から。受け口の返事の daily）。
   *   睡眠＝値のある日の平均（今朝までの睡眠なので、今日の値も入れる）。
   *   摂取・消費・収支＝今日（partial＝途中）は平均に入れない。収支は、摂取と消費が両方ある日だけ（摂取（目安）－消費）。
   *   支出＝合計と用途別（null の日は数えない）。
   */
  function summaryStats(r) {
    var rows = (r.daily || []).filter(function (d) { return d.date >= r.from && d.date <= r.to; });
    var st = { days: rows.length, sleep: null, intake: null, burn: null, balance: null, expense: null, partialDay: null };
    var sl = rows.filter(function (d) { return nn(d.sleepMin); });
    if (sl.length) st.sleep = { days: sl.length, avg: Math.round(sumOf(sl.map(function (d) { return d.sleepMin; })) / sl.length) };
    var done = rows.filter(function (d) { return !d.partial; });
    var burnOk = function (d) { return !kcalOpen(d, r.fetched); };
    var ik = done.filter(function (d) { return nn(d.intakeKcal); }), bn = done.filter(function (d) { return nn(d.burnKcal) && burnOk(d); });
    if (ik.length) st.intake = { days: ik.length, avg: Math.round(sumOf(ik.map(function (d) { return d.intakeKcal; })) / ik.length) };
    if (bn.length) st.burn = { days: bn.length, avg: Math.round(sumOf(bn.map(function (d) { return d.burnKcal; })) / bn.length) };
    var both = done.filter(function (d) { return nn(d.intakeKcal) && nn(d.burnKcal) && burnOk(d); });
    if (both.length) {
      var ai = Math.round(sumOf(both.map(function (d) { return d.intakeKcal; })) / both.length), ab = Math.round(sumOf(both.map(function (d) { return d.burnKcal; })) / both.length);
      st.balance = { days: both.length, intake: ai, burn: ab, kcal: ai - ab };
    }
    var ex = rows.filter(function (d) { return nn(d.expense); });
    if (ex.length) {
      var by = {}; USES.forEach(function (u) { by[u] = 0; });
      ex.forEach(function (d) { USES.forEach(function (u) { by[u] += Number((d.byUse || {})[u]) || 0; }); });
      st.expense = { days: ex.length, total: sumOf(ex.map(function (d) { return d.expense; })), byUse: by };
    }
    rows.forEach(function (d) { if (d.partial) st.partialDay = d; });
    return st;
  }
  /** 消費kcalが、その日のうちに取得された途中値なら true（ouraDailySync は当日も含めて書くため、朝の値のまま翌日まで残ることがある）。 */
  function fetchDay_(ts) {
    var m = String(ts || '').match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : '';
  }
  function kcalOpen(d, fetched) {
    if (!d) return false;
    if (d.burnPartial) return true;
    var fd = fetchDay_(fetched && fetched.burn);
    return !!(fd && d.date === fd);
  }
  /** 直近で一日が終わっていて、摂取と消費が両方ある日（今日が途中のときに、その代わりに出す日）。同じ日の途中取得の消費は含めない。無ければ null */
  function latestDoneDay(daily, fetched) {
    var best = null;
    (daily || []).forEach(function (d) { if (!d.partial && !kcalOpen(d, fetched) && nn(d.intakeKcal) && nn(d.burnKcal) && (!best || d.date > best.date)) best = d; });
    return best;
  }

  // ---- 折れ線の描画（SVG の文字列。数字と決まった文字だけから作る）----
  var CH = { W: 330, H: 150, L: 42, R: 10, T: 12, B: 24 };
  var COLORS = { sleep: '#6b5bd6', intake: '#2f9e6e', burn: '#e0762e', expense: '#06c755' };
  var USE_COLOR = { '法人': '#2f6fed', '個人事業': '#1a9b8a', 'プライベート': '#d9822b', '家族': '#6b5bd6' };
  var PIE_OTHER_COLOR = '#5f6672';
  var PIE_FALLBACK = ['#06c755', '#e0762e', '#2f9e6e', '#c0392b', '#8a6d3b', '#4a90a4'];
  var PIE_MAX_SLICES = 5;
  var RING_SIZE = 108, RING_SW = 11;
  // 睡眠負債の必要睡眠。Ouraアプリの値に合わせた一定値の目安（6時間55分が最良）。画面には「目安」と出す。
  var SLEEP_NEED_MIN = 6 * 60 + 55;
  var SLEEP_DEBT_NIGHTS = 14;
  var SLEEP_DEBT_MIN_VALID = 5;
  var SLEEP_DEBT_MAX_MIN = 10 * 60;
  var COLORS_DEBT = '#8a7e6e';

  function pieColor(label, i) {
    if (label === 'その他') return PIE_OTHER_COLOR;
    if (USE_COLOR[label]) return USE_COLOR[label];
    return PIE_FALLBACK[i % PIE_FALLBACK.length];
  }
  /** 用途別金額 → 切片。0円は出さない。6件以上は上位4＋「その他」。 */
  function pieSlices(byUse, max) {
    max = max == null ? PIE_MAX_SLICES : max;
    var rows = [], seen = {};
    SUMMARY_USES.forEach(function (u) {
      seen[u] = true;
      var v = Number((byUse || {})[u]) || 0;
      if (v > 0) rows.push({ label: u, value: v });
    });
    Object.keys(byUse || {}).forEach(function (u) {
      if (seen[u]) return;
      var v = Number(byUse[u]) || 0;
      if (v > 0) rows.push({ label: u, value: v });
    });
    var shown = rows;
    if (rows.length > max) {
      var ranked = rows.slice().sort(function (a, b) { return b.value - a.value || a.label.localeCompare(b.label, 'ja'); });
      var keep = {};
      ranked.slice(0, max - 1).forEach(function (r) { keep[r.label] = true; });
      var top = [], other = 0;
      rows.forEach(function (r) { if (keep[r.label]) top.push(r); else other += r.value; });
      if (other > 0) top.push({ label: 'その他', value: other });
      shown = top;
    }
    var total = 0; shown.forEach(function (r) { total += r.value; });
    var pcts = allocatePct(shown.map(function (r) { return r.value; }));
    return shown.map(function (r, i) {
      return { label: r.label, value: r.value, text: num(r.value) + '円', color: pieColor(r.label, i), pct: pcts[i] };
    });
  }
  /** 百分率を合計100にする（最大剰余法）。リングの切片角度にも同じ値を使う。 */
  function allocatePct(values) {
    var total = 0; values.forEach(function (v) { total += v; });
    if (!(total > 0)) return values.map(function () { return 0; });
    var raw = values.map(function (v) { return v / total * 100; });
    var floors = raw.map(function (x) { return Math.floor(x + 1e-9); });
    var rem = 100; floors.forEach(function (f) { rem -= f; });
    var order = raw.map(function (x, i) { return { i: i, frac: x - Math.floor(x + 1e-9) }; });
    order.sort(function (a, b) { return b.frac - a.frac || a.i - b.i; });
    var out = floors.slice();
    for (var k = 0; k < rem; k++) out[order[k].i]++;
    return out;
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function addYmd(ymd, n) {
    var p = String(ymd).split('-');
    var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n));
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
  }
  /** 直近14夜の並びにする。nights[0]＝まとめの基準日の Oura の day（その朝に終わった睡眠）、nights[13]＝13夜前。無い日は sleepMin:null。 */
  function nightsFromDaily(daily, end) {
    var by = {};
    (daily || []).forEach(function (d) { if (d && d.date) by[d.date] = d.sleepMin; });
    var out = [];
    for (var i = 0; i < SLEEP_DEBT_NIGHTS; i++) {
      var day = addYmd(end, -i);
      var v = Object.prototype.hasOwnProperty.call(by, day) ? by[day] : null;
      out.push({ date: day, sleepMin: (v != null && typeof v === 'number' && isFinite(v)) ? v : null });
    }
    return out;
  }
  /** 重み(i)＝1 − 0.75×i/13。i=0（昨夜）が1.00、i=13が0.25。 */
  function sleepDebtWeight(i) { return 1 - 0.75 * i / (SLEEP_DEBT_NIGHTS - 1); }
  /**
   * 睡眠負債（分）。nights[0]はまとめの基準日の Oura の day（その朝に終わった睡眠）。
   * 夜ごとの不足は符号付き（寝すぎた夜は負債を減らす。夜ごとには0で止めない）。
   * データのない夜は足さないが、重みの枠は進める。有効な夜が5未満なら null。
   * 合計を0〜10時間に収め、10分単位に丸める。needMin の既定は415分（約6時間55分の目安）。
   */
  function sleepDebtMin(nights, needMin) {
    needMin = needMin == null ? SLEEP_NEED_MIN : needMin;
    var valid = 0, sum = 0, i, v;
    for (i = 0; i < SLEEP_DEBT_NIGHTS; i++) {
      v = nights && nights[i];
      if (v && typeof v === 'object') v = v.sleepMin;
      if (v != null && typeof v === 'number' && isFinite(v)) {
        valid++;
        sum += sleepDebtWeight(i) * (needMin - v);
      }
    }
    if (valid < SLEEP_DEBT_MIN_VALID) return null;
    var clamped = Math.max(0, Math.min(SLEEP_DEBT_MAX_MIN, sum));
    return Math.round(clamped / 10) * 10;
  }
  /** なし＝0、少ない＝0より大きく2時間未満、中程度＝2時間以上、多い＝5時間以上。 */
  function sleepDebtState(min) {
    if (min == null || typeof min !== 'number' || !isFinite(min)) return '';
    if (min <= 0) return 'なし';
    if (min < 2 * 60) return '少ない';
    if (min < 5 * 60) return '中程度';
    return '多い';
  }
  function minHtml(m) {
    m = Math.round(m);
    var h = Math.floor(m / 60), r = m % 60;
    if (h === 0) return r + '<small>分</small>';
    if (r === 0) return h + '<small>時間</small>';
    return h + '<small>時間</small>' + r + '<small>分</small>';
  }
  /** 案Eの単色リング。ratio が 1 を超えると、内側に薄い弧を重ねる。 */
  function ringChartSvg(ratio, color, opt) {
    opt = opt || {};
    var size = opt.size || RING_SIZE, sw = opt.sw || RING_SW;
    var cx = size / 2, cy = size / 2, r = (size / 2) - sw - 1, C = 2 * Math.PI * r;
    var t = Math.max(0, Number(ratio) || 0);
    var vis = t > 1 ? 1 : t, dash = vis * C, extra = '';
    if (t > 1) {
      var dash2 = Math.min(t - Math.floor(t), 1) * C;
      extra = '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="' + color + '" stroke-width="' + (sw - 2)
        + '" stroke-linecap="round" stroke-dasharray="' + dash2.toFixed(2) + ' ' + (C - dash2).toFixed(2)
        + '" transform="rotate(-90 ' + cx + ' ' + cy + ')" opacity="0.55"/>';
    }
    var label = opt.label || '';
    return '<svg class="ring" viewBox="0 0 ' + size + ' ' + size + '" width="' + size + '" height="' + size + '" role="img" aria-label="' + label + '">'
      + '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="#eceef2" stroke-width="' + sw + '"/>'
      + '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="' + color + '" stroke-width="' + sw
      + '" stroke-linecap="round" stroke-dasharray="' + dash.toFixed(2) + ' ' + (C - dash).toFixed(2)
      + '" transform="rotate(-90 ' + cx + ' ' + cy + ')"/>'
      + extra + '</svg>';
  }
  function ringCirc(opt) {
    opt = opt || {};
    var size = opt.size || RING_SIZE, sw = opt.sw || RING_SW;
    var r = (size / 2) - sw - 1;
    return { size: size, sw: sw, r: r, C: 2 * Math.PI * r, cx: size / 2, cy: size / 2 };
  }
  /**
   * 内訳リングの切片。表示割合（pct）と同じ角度（dash/C＝pct/100）。すき間は付けない（見た目と数字を一致させる）。
   */
  function breakdownLayout(slices, opt) {
    var g = ringCirc(opt);
    var pos = (slices || []).filter(function (p) { return p.value > 0 && p.pct > 0; });
    var acc = 0, items = [];
    pos.forEach(function (p) {
      var frac = p.pct / 100, dash = frac * g.C;
      items.push({ label: p.label, color: p.color, pct: p.pct, frac: frac, dash: dash, C: g.C, offset: acc });
      acc += dash;
    });
    return { geo: g, items: items };
  }
  /** 内訳の円グラフ（1周＝切片の合計。角度＝下の割合）。 */
  function breakdownRingSvg(slices, opt) {
    opt = opt || {};
    var lay = breakdownLayout(slices, opt), g = lay.geo, f2 = function (x) { return x.toFixed(4); };
    var segs = '';
    lay.items.forEach(function (it) {
      segs += '<circle cx="' + g.cx + '" cy="' + g.cy + '" r="' + g.r + '" fill="none" stroke="' + it.color + '" stroke-width="' + g.sw
        + '" stroke-linecap="butt" stroke-dasharray="' + f2(it.dash) + ' ' + f2(it.C - it.dash) + '" stroke-dashoffset="' + f2(-it.offset)
        + '" transform="rotate(-90 ' + g.cx + ' ' + g.cy + ')" data-pct="' + it.pct + '"/>';
    });
    var label = opt.label || '内訳のリング';
    if (lay.items.length) label += '：' + lay.items.map(function (it) { return it.label + ' ' + it.pct + '%'; }).join('、');
    return '<svg class="ring" viewBox="0 0 ' + g.size + ' ' + g.size + '" width="' + g.size + '" height="' + g.size + '" role="img" aria-label="' + label + '">'
      + '<circle cx="' + g.cx + '" cy="' + g.cy + '" r="' + g.r + '" fill="none" stroke="#eceef2" stroke-width="' + g.sw + '"/>'
      + segs + '</svg>';
  }
  function prevPeriodLabel(tab) {
    if (!tab) return '前の期間';
    if (tab.key === 'today') return '昨日';
    if (tab.key === 'yesterday') return '前の日';
    if (tab.period === 'days7') return 'その前の7日間';
    if (tab.key === 'week') return '前の週';
    if (tab.key === 'month') return '前の月';
    return '前の期間';
  }

  function yenTick(v) {
    if (Math.round(v) === 0) return '0';
    if (v >= 10000) { var w = Math.round(v / 1000) / 10; return (w % 1 === 0 ? String(w) : w.toFixed(1)) + '万'; }
    return Math.round(v).toLocaleString('ja-JP');
  }
  /** 目盛り。kind: 'sleep'（分。1時間ごと）／'kcal'／'yen'（0から）。値が無ければ null */
  function niceScale(kind, vals) {
    vals = vals.filter(nn);
    if (!vals.length) return null;
    var vmin = Math.min.apply(null, vals), vmax = Math.max.apply(null, vals), mn, mx, step, i, cand;
    if (kind === 'sleep') {
      step = 60; mn = Math.max(0, Math.floor((vmin - 15) / step) * step); mx = Math.ceil((vmax + 15) / step) * step;
      if (mx - mn < 2 * step) mx = mn + 2 * step;
      if ((mx - mn) / step > 6) { step = 120; mn = Math.floor(mn / step) * step; mx = Math.ceil(mx / step) * step; }
    } else {
      cand = kind === 'yen' ? [1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000, 2000000, 5000000, 10000000] : [100, 200, 250, 500, 1000];
      for (i = 0; i < cand.length; i++) {
        step = cand[i]; mn = kind === 'yen' ? 0 : Math.max(0, Math.floor(vmin / step) * step); mx = Math.ceil(vmax / step) * step;
        if (mx === mn) mx = mn + step;
        if ((mx - mn) / step <= 4) break;
      }
      if (kind === 'yen' && vmax === 0) { step = 1000; mn = 0; mx = 1000; }
    }
    var ticks = []; for (var t = mn; t <= mx + 0.001; t += step) ticks.push(t);
    return { min: mn, max: mx, ticks: ticks };
  }
  var WDS = ['日', '月', '火', '水', '木', '金', '土'];
  function dowOf(ymd) { var p = ymd.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay(); }
  function xLabel(row, i, n) {
    var p = row.date.split('-'), d = +p[2];
    if (n <= 8) return { text: WDS[dowOf(row.date)], bold: !!row.isHi };
    if (n <= 35) return (d === 1 || d % 5 === 0) ? { text: String(d), bold: false } : null;
    var every = Math.max(1, Math.round((n - 1) / 4));
    if (i === n - 1) return { text: (+p[1]) + '/' + d, bold: false };
    return (i % every === 0 && n - 1 - i >= every / 2) ? { text: (+p[1]) + '/' + d, bold: false } : null;
  }
  /**
   * 折れ線1枚。opt: { rows:[{date,partial,isHi}], series:[{key,color,values[]}], kind, label }
   * 値が null の日は線を切る（0では描かない）。今日（partial）は、前日からの点線と白抜きの点（薄い色）。
   */
  function lineChartSvg(opt) {
    var rows = opt.rows, n = rows.length, all = [];
    opt.series.forEach(function (sr) { sr.values.forEach(function (v) { if (nn(v)) all.push(v); }); });
    var sc = niceScale(opt.kind, all);
    if (!sc) return '';
    var iw = CH.W - CH.L - CH.R, ih = CH.H - CH.T - CH.B;
    var X = function (i) { return CH.L + (n === 1 ? iw / 2 : i * iw / (n - 1)); };
    var Y = function (v) { return CH.T + ih - (v - sc.min) / (sc.max - sc.min) * ih; };
    var f1 = function (x) { return x.toFixed(1); };
    var g = '', i;
    var hi = -1; rows.forEach(function (r, k) { if (r.isHi) hi = k; });
    if (hi >= 0) { var bw = n === 1 ? iw : iw / (n - 1); g += '<rect class="hi" x="' + f1(X(hi) - bw / 2) + '" y="' + CH.T + '" width="' + f1(bw) + '" height="' + ih + '" fill="#06c755" opacity="0.10" rx="4"/>'; }
    sc.ticks.forEach(function (t) {
      var y = Y(t), lab = opt.kind === 'sleep' ? Math.round(t / 60) + '時間' : (opt.kind === 'yen' ? yenTick(t) : Math.round(t).toLocaleString('ja-JP'));
      g += '<line x1="' + CH.L + '" y1="' + f1(y) + '" x2="' + (CH.W - CH.R) + '" y2="' + f1(y) + '" stroke="#eceef2"/><text x="' + (CH.L - 5) + '" y="' + f1(y + 3) + '" text-anchor="end" font-size="10" fill="#5f6672">' + lab + '</text>';
    });
    var stat = { points: 0, gaps: 0, partial: 0 };
    opt.series.forEach(function (sr) {
      var segs = [], cur = null, dash = '', dots = '', isP = function (j) { return !!rows[j].partial && !sr.solid; };   // solid＝今日の分も確定した値（睡眠は今朝までの値）なので、実線で描く
      for (i = 0; i < n; i++) {
        var v = sr.values[i], part = isP(i);
        if (!nn(v)) { if (cur) { segs.push(cur); cur = null; } continue; }
        stat.points++;
        if (part) {
          stat.partial++;
          if (i > 0 && nn(sr.values[i - 1]) && !isP(i - 1)) dash += 'M' + f1(X(i - 1)) + ',' + f1(Y(sr.values[i - 1])) + ' L' + f1(X(i)) + ',' + f1(Y(v));
          if (cur) { segs.push(cur); cur = null; }
          dots += '<circle class="pt pt-partial" cx="' + f1(X(i)) + '" cy="' + f1(Y(v)) + '" r="3.2" fill="#fff" stroke="' + sr.color + '" stroke-width="1.6" opacity="0.8"/>';
          continue;
        }
        if (!cur) cur = []; cur.push([X(i), Y(v)]);
        var iso = !(i > 0 && nn(sr.values[i - 1]) && !isP(i - 1)) && !(i < n - 1 && nn(sr.values[i + 1]) && !isP(i + 1));
        var r = n <= 14 ? 3 : (n <= 35 ? 2.2 : 1.8); if (iso) r = Math.max(r, 2.6);
        dots += '<circle class="pt" cx="' + f1(X(i)) + '" cy="' + f1(Y(v)) + '" r="' + r + '" fill="' + sr.color + '"/>';
      }
      if (cur) segs.push(cur);
      var fi = -1, la = -1; for (i = 0; i < n; i++) if (nn(sr.values[i])) { if (fi < 0) fi = i; la = i; }
      for (i = fi + 1; i < la; i++) if (!nn(sr.values[i]) && nn(sr.values[i - 1])) stat.gaps++;   // 線の途中で切れている回数（最初のデータより前・今日より後は数えない）
      segs.forEach(function (sg) { if (sg.length > 1) g += '<path class="ln" d="' + sg.map(function (q, k) { return (k ? 'L' : 'M') + f1(q[0]) + ',' + f1(q[1]); }).join(' ') + '" fill="none" stroke="' + sr.color + '" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>'; });
      if (dash) g += '<path class="ln-dash" d="' + dash + '" fill="none" stroke="' + sr.color + '" stroke-width="2.2" stroke-dasharray="4 4" opacity="0.65"/>';
      g += dots;
    });
    rows.forEach(function (rw, k) {
      var lb = xLabel(rw, k, n);
      if (lb) g += '<text x="' + f1(X(k)) + '" y="' + (CH.H - 7) + '" text-anchor="middle" font-size="11" fill="' + (lb.bold ? '#1c1e21' : '#5f6672') + '"' + (lb.bold ? ' font-weight="700"' : '') + '>' + lb.text + '</text>';
    });
    return '<svg class="chart" viewBox="0 0 ' + CH.W + ' ' + CH.H + '" role="img" aria-label="' + (opt.label || '') + '" data-points="' + stat.points + '" data-gaps="' + stat.gaps + '" data-partial="' + stat.partial + '" data-n="' + n + '">' + g + '</svg>';
  }

  /** 60日を超える期間は、7日ごとにまとめる（間引き）。睡眠・カロリーは平均、支出は合計。今日を含む束は途中（点線）。 */
  var THIN_OVER = 62;
  function thinRows(daily) {
    if (daily.length <= THIN_OVER) return { thinned: false, rows: daily.map(function (d) { return d; }) };
    var out = [];
    for (var i = 0; i < daily.length; i += 7) {
      var b = daily.slice(i, i + 7), avg = function (k, skipPartial) {
        var v = b.filter(function (d) { return nn(d[k]) && !(skipPartial && d.partial); }).map(function (d) { return d[k]; });
        return v.length ? Math.round(sumOf(v) / v.length) : null;
      };
      var ex = b.filter(function (d) { return nn(d.expense); });
      out.push({ date: b[0].date, sleepMin: avg('sleepMin', false), intakeKcal: avg('intakeKcal', true), burnKcal: avg('burnKcal', true),
        expense: ex.length ? sumOf(ex.map(function (d) { return d.expense; })) : null, partial: b.some(function (d) { return d.partial; }) });
    }
    return { thinned: true, rows: out };
  }

  /**
   * 受け口の返事（series:true で受けたもの）→ 画面に出すもの。画面は DOM に流し込むだけ。
   *   戻り: { periodText, nav:{ offset, canPrev, canNext, isNow, prev, next }, notice, cards:[{ key, title, tag, head:{ label, value, unit, none }, chart, legend, notes, parts }], income, thinNote }
   *   tab は summaryTabs の1つ。daily が無い返事（古い受け口）は null（画面は古い5枚で出す）。
   */
  /**
   * 受け口の返事 → 案E（リング3つ＋数字カード）。prevR は1つ前の期間の返事（支出の1周と、比較の一文用）。無くても表示はする。
   * 古い受け口（daily が無い）は null。
   */
  function summaryView(r, tab, prevR, debtR) {
    if (!r || !Array.isArray(r.daily) || !r.chart) return null;
    var st = summaryStats(r), multi = r.from !== r.to, isTodayTab = tab && tab.key === 'today';
    var win = r.daily, th = thinRows(win);
    var per = summaryPeriodText(r);
    var cmp = prevPeriodLabel(tab);
    var prevSt = (prevR && Array.isArray(prevR.daily) && !prevR.beforeFirst) ? summaryStats(prevR) : null;
    var prevExp = (prevSt && prevSt.expense) ? prevSt.expense.total : null;
    var sleepMin = st.sleep ? st.sleep.avg : null;
    var showDone = null, intakeA = null, burnA = null, bal = null, calFromYest = false;
    var periodDay = (!multi && win.length) ? win.filter(function (d) { return d.date === r.from; })[0] : null;
    var calOpen = !!(periodDay && nn(periodDay.burnKcal) && kcalOpen(periodDay, r.fetched));
    if (st.balance) {
      intakeA = st.balance.intake; burnA = st.balance.burn; bal = st.balance.kcal;
    } else if (calOpen) {
      intakeA = periodDay.intakeKcal; burnA = periodDay.burnKcal;
      bal = (nn(intakeA) && nn(burnA)) ? intakeA - burnA : null;
    } else if (st.partialDay && !multi && (showDone = latestDoneDay(win, r.fetched))) {
      intakeA = showDone.intakeKcal; burnA = showDone.burnKcal; bal = showDone.intakeKcal - showDone.burnKcal; calFromYest = true;
    }
    var exTotal = st.expense ? st.expense.total : 0;
    var ePie = pieSlices(st.expense ? st.expense.byUse : {});
    var sleepLbl = isTodayTab ? '今朝まで' : (multi && sleepMin != null ? '平均' : '');
    var debtEnd = (r.to && r.today && r.to > r.today) ? r.today : (r.to || r.today);
    var debtDaily = (debtR && Array.isArray(debtR.daily)) ? debtR.daily : r.daily;
    var debtVal = debtEnd ? sleepDebtMin(nightsFromDaily(debtDaily, debtEnd)) : null;
    var sPie = [], sLegs = [];
    if (sleepMin != null) {
      var sParts = [{ label: '睡眠時間', value: sleepMin, color: COLORS.sleep }];
      if (debtVal != null && debtVal > 0) sParts.push({ label: '睡眠負債', value: debtVal, color: COLORS_DEBT, tag: '目安' });
      var sPct = allocatePct(sParts.map(function (p) { return p.value; }));
      sPie = sParts.map(function (p, i) {
        return { label: p.label, value: p.value, text: fmtMinutes(p.value), color: p.color, pct: sPct[i], tag: p.tag || '', state: p.tag ? sleepDebtState(p.value) : '' };
      });
      sLegs = sPie.slice();
      if (debtVal === 0) sLegs.push({ label: '睡眠負債', value: 0, text: fmtMinutes(0), color: COLORS_DEBT, tag: '目安', state: 'なし' });
    }
    var kPie = [];
    if (intakeA != null || burnA != null) {
      var kParts = [];
      if (intakeA != null) kParts.push({ label: '摂取', value: intakeA, color: COLORS.intake, tag: '目安' });
      if (burnA != null) kParts.push({ label: '消費', value: burnA, color: COLORS.burn });
      var kPct = allocatePct(kParts.map(function (p) { return p.value; }));
      var kUnit = multi ? ' kcal／日' : ' kcal';
      kPie = kParts.map(function (p, i) {
        var prefix = p.label.indexOf('摂取') === 0 ? '約' : '';
        return { label: p.label, value: p.value, text: prefix + num(p.value) + kUnit, color: p.color, pct: kPct[i], tag: p.tag || '' };
      });
    }
    var cards = [];
    cards.push({
      key: 'rings', layout: 'rings', title: 'リングで見る',
      rings: [
        { key: 'sleep', name: '睡眠', nameExtra: sleepLbl, tag: (debtVal != null ? '目安' : ''),
          svg: sleepMin != null ? breakdownRingSvg(sPie, { label: '睡眠の内訳' }) : ringChartSvg(0, COLORS.sleep, { label: '睡眠の内訳' }),
          html: sleepMin != null ? minHtml(sleepMin) : 'データなし', empty: sleepMin == null },
        { key: 'calorie', name: '収支', tag: '目安',
          svg: kPie.length ? breakdownRingSvg(kPie, { label: 'カロリーの内訳（目安）' }) : ringChartSvg(0, COLORS.burn, { label: 'カロリーの内訳（目安）' }),
          html: bal != null ? (signed(bal) + '<br>kcal') : 'データなし', empty: bal == null },
        { key: 'expense', name: '支出',
          svg: ePie.length ? breakdownRingSvg(ePie, { label: '支出の内訳' }) : ringChartSvg(0, COLORS.expense, { label: '支出の内訳' }),
          html: st.expense ? (num(exTotal) + '<br>円') : 'データなし', empty: !st.expense }
      ],
      ringNote: 'リングは内訳で、1周が合計です。必要な睡眠量は約6時間55分です（Ouraアプリの値に合わせた目安）。'
    });
    cards.push({
      key: 'detail', layout: 'detail',
      rows: [
        { key: 'sleep', label: '睡眠時間', value: sleepMin != null ? (fmtMinutes(sleepMin) + (multi ? '／日' : '')) : 'データなし', pie: sLegs,
          eq: debtVal == null ? '睡眠負債は、直近14夜のうち有効な夜が足りないため表示していません。' : '必要な睡眠量は約6時間55分です（Ouraアプリの値に合わせた目安）。' },
        { key: 'calorie', label: 'カロリー収支', tag: '目安',
          value: bal != null ? (signed(bal) + ' kcal' + (multi ? '／日' : '')) : 'データなし', pie: kPie },
        { key: 'expense', label: '支出',
          eq: prevExp != null ? (cmp + 'は' + num(prevExp) + '円です。') : '',
          value: st.expense ? (num(exTotal) + '円') : 'データなし', pie: ePie }
      ]
    });
    var notice = '';
    if (r.beforeFirst) notice = r.earliest ? 'この期間より前の記録はありません（最初の記録は ' + md(r.earliest) + ' です）。' : 'まだ記録がありません。';
    else if (r.chart.truncated) notice = '指定した期間が長いため、新しいほうの' + r.chart.days + '日分を表示しています。';
    var pend = r.intake && r.intake.pending > 0 ? r.intake.pending : 0;
    if (pend) notice = (notice ? notice + '\n' : '') + 'まだ目安が出ていない食事が' + pend + '件あります（合計に含めていません）。';
    var tabs = tab || summaryTabs()[1];
    var off = Number(r.offset) || 0;
    return { periodText: per, notice: notice, fetched: fetchedLines(r.fetched),
      nav: { offset: off, canPrev: !!r.canPrev, canNext: off > 0, isNow: off === 0, prev: tabs.prev, next: tabs.next },
      thinNote: th.thinned ? '期間が長いため、1週間ごとにまとめて表示しています（睡眠・カロリーは平均、支出は合計）。' : '',
      todayNote: calOpen ? '消費は、最後の取得がその日の途中のため、まだ一日分の確定値ではありません。Ouraアプリのいまの消費カロリーとは違うことがあります。' : (isTodayTab && calFromYest ? ('今日の消費・摂取は途中のため、カロリーは' + (showDone && showDone.date ? md(showDone.date) + 'の' : '確定している直近の日の') + '値をリングにしています。') : ''),
      cards: cards,
      income: '収入：ルール未定のため、金額はまだ出していません。',
      hint: 'リングは内訳です。1周は、睡眠は睡眠時間と睡眠負債の合計、カロリーは摂取（目安）と消費の合計、支出は用途の合計です。必要な睡眠量は約6時間55分です（Ouraアプリの値に合わせた目安）。摂取カロリーとカロリー収支はAIによる推定の目安です。収支は「摂取（目安）－消費」です。今日の消費・摂取は途中の値のため、平均には含めていません。' };
  }
  function signed(n) { n = Math.round(n); return (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n).toLocaleString('ja-JP'); }

  function newRequestId(c) {
    c = c || (typeof crypto !== 'undefined' ? crypto : null);
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    var a = new Uint8Array(16); if (c && c.getRandomValues) c.getRandomValues(a); else for (var i = 0; i < 16; i++) a[i] = Math.floor(Math.random() * 256);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }

  /**
   * 受け口へ送る。Content-Type を text/plain にすると「単純なリクエスト」になり、事前確認（OPTIONS）が要らない（Apps Script は OPTIONS を扱えない）。
   * 戻り: Promise<{ ok, message, ... }>。通信の失敗は { ok:false, network:true }。
   */
  function post(url, payload, fetchFn, timeoutMs) {
    fetchFn = fetchFn || (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null);
    var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, timeoutMs || LIMITS.TIMEOUT_MS) : null;
    return Promise.resolve().then(function () {
      return fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), redirect: 'follow', credentials: 'omit', signal: ctl ? ctl.signal : undefined });
    }).then(function (r) { return r.text(); }).then(function (t) {
      var o; try { o = JSON.parse(t); } catch (e) { return { ok: false, network: true, message: '' }; }
      return (o && typeof o === 'object') ? o : { ok: false, network: true, message: '' };
    }, function () { return { ok: false, network: true, message: '' }; }).then(function (r) { if (timer) clearTimeout(timer); return r; });
  }

  // ---- 写真の縮小（ブラウザ専用）----
  function decodeImage(file) {
    if (typeof createImageBitmap === 'function') {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return viaImg(file); });
    }
    return viaImg(file);
  }
  function viaImg(file) {
    return new Promise(function (res, rej) {
      var u = URL.createObjectURL(file), img = new Image();
      img.onload = function () { URL.revokeObjectURL(u); res(img); };
      img.onerror = function () { URL.revokeObjectURL(u); rej(new Error('decode')); };
      img.src = u;
    });
  }
  function blobToBase64(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { var s = String(r.result); res(s.slice(s.indexOf(',') + 1)); };
      r.onerror = function () { rej(new Error('read')); };
      r.readAsDataURL(blob);
    });
  }
  /** 写真を、長辺 1280px・JPEG 品質 0.7 に縮める。大きすぎたら、さらに縮めて最大3回。戻り: { base64, bytes, width, height } */
  function resizeImage(file, opts) {
    opts = opts || {};
    var edge = opts.maxEdge || LIMITS.MAX_EDGE, q = opts.quality || LIMITS.QUALITY, cap = opts.maxBytes || LIMITS.MAX_IMAGE_BYTES;
    return decodeImage(file).then(function (src) {
      var sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
      function attempt(e, quality, n) {
        var d = fitSize(sw, sh, e), c = document.createElement('canvas');
        c.width = d.w; c.height = d.h;
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, d.w, d.h); g.drawImage(src, 0, 0, d.w, d.h);
        return new Promise(function (res, rej) { c.toBlob(function (b) { b ? res(b) : rej(new Error('encode')); }, 'image/jpeg', quality); }).then(function (blob) {
          if (blob.size > cap && n < 3) return attempt(Math.round(e * 0.75), Math.max(0.5, quality - 0.1), n + 1);
          if (blob.size > cap) throw new Error('toobig');
          return blobToBase64(blob).then(function (b64) { return { base64: b64, bytes: blob.size, width: d.w, height: d.h }; });
        });
      }
      return attempt(edge, q, 0);
    });
  }

  return { SUMMARY_WEEK_MODE: SUMMARY_WEEK_MODE, summaryTabs: summaryTabs, summaryStats: summaryStats, latestDoneDay: latestDoneDay, summaryView: summaryView, lineChartSvg: lineChartSvg, pieSlices: pieSlices, allocatePct: allocatePct, breakdownLayout: breakdownLayout, breakdownRingSvg: breakdownRingSvg, ringChartSvg: ringChartSvg, prevPeriodLabel: prevPeriodLabel, sleepDebtMin: sleepDebtMin, sleepDebtState: sleepDebtState, sleepDebtWeight: sleepDebtWeight, nightsFromDaily: nightsFromDaily, addYmd: addYmd, USE_COLOR: USE_COLOR, COLORS: COLORS, COLORS_DEBT: COLORS_DEBT, RING_SIZE: RING_SIZE, RING_SW: RING_SW, SLEEP_NEED_MIN: SLEEP_NEED_MIN, SLEEP_DEBT_NIGHTS: SLEEP_DEBT_NIGHTS, niceScale: niceScale, thinRows: thinRows, SUMMARY_PERIODS: SUMMARY_PERIODS, buildSummaryPayload: buildSummaryPayload, validateRange: validateRange, summaryPeriodText: summaryPeriodText, fmtFetchedAt: fmtFetchedAt, fetchedLines: fetchedLines, kcalOpen: kcalOpen, summaryCards: summaryCards, buildFreeePreviewPayload: buildFreeePreviewPayload, freeeExpectOf: freeeExpectOf, buildFreeeConfirmPayload: buildFreeeConfirmPayload, freeeBar: freeeBar, confirmNoticeText: confirmNoticeText, NOTICE: NOTICE, noticeText: noticeText, sendNotice: sendNotice, baseOf: baseOf, buildListPayload: buildListPayload, buildUpdatePayload: buildUpdatePayload, buildCancelPayload: buildCancelPayload, buildPhotoPayload: buildPhotoPayload, buildApplyPayload: buildApplyPayload, KINDS: KINDS, MEAL: MEAL, modeFromUrl: modeFromUrl, validateMeal: validateMeal, buildMealPayload: buildMealPayload, USES: USES, RECEIPT_USES: RECEIPT_USES, LIMITS: LIMITS, todayJst: todayJst, digitsOnly: digitsOnly, yen: yen, saves: saves, fitSize: fitSize,
    validate: validate, buildPayload: buildPayload, newRequestId: newRequestId, post: post, resizeImage: resizeImage };
});
