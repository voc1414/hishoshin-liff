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

  /** 開いたURLから、支出か食事かを決める。?mode=meal（LIFF URL の後ろに付けた query）、またはログイン後に戻ってくる liff.state の中の mode=meal */
  function modeFromUrl(search) {
    var q = String(search || '');
    var m = /(?:^|[?&])mode=(meal|expense|edit)(?:&|$)/.exec(q);
    if (m) return m[1];
    var st = /(?:^|[?&])liff\.state=([^&]*)/.exec(q);
    if (st) { try { var inner = decodeURIComponent(st[1].replace(/\+/g, ' ')); var mm = /(?:^|[?&\/])mode=(meal|expense|edit)(?:&|$)/.exec(inner); if (mm) return mm[1]; } catch (e) { /* noop */ } }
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
  function baseOf(kind, rec) { var o = {}; SNAP[kind].forEach(function (k) { o[k] = rec[k]; }); return o; }
  function buildListPayload(idToken, days) { return { action: 'list_records', id_token: idToken, days: days || 14 }; }
  function buildUpdatePayload(kind, rec, fields, idToken, requestId) {
    var f = kind === 'meal' ? { date: fields.date, kind: fields.kind || '', text: String(fields.text || '').trim() }
      : { use: fields.use, kubun: fields.kubun || '支出', date: fields.date, amount: digitsOnly(fields.amount), memo: String(fields.memo || '').trim() };
    return { action: 'update_record', id_token: idToken, requestId: requestId, kind: kind, id: rec.id, base: baseOf(kind, rec), fields: f };
  }
  function buildCancelPayload(kind, rec, idToken, requestId) {
    return { action: 'cancel_record', id_token: idToken, requestId: requestId, kind: kind, id: rec.id, base: baseOf(kind, rec) };
  }

  // ---------- トークへの「ID だけの合図」（liff.sendMessages）。LINEのコード側（Main.gs の parseFormNotice_）が、この形を完全一致で読む ----------
  var NOTICE = { add: '📝フォームで記録：', addMeal: '🍽フォームで食事記録：', edit: '✏️フォームで修正：', editMeal: '✏️フォームで食事修正：', del: '🗑フォームで削除：', delMeal: '🗑フォームで食事削除：' };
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

  return { NOTICE: NOTICE, noticeText: noticeText, sendNotice: sendNotice, baseOf: baseOf, buildListPayload: buildListPayload, buildUpdatePayload: buildUpdatePayload, buildCancelPayload: buildCancelPayload, KINDS: KINDS, MEAL: MEAL, modeFromUrl: modeFromUrl, validateMeal: validateMeal, buildMealPayload: buildMealPayload, USES: USES, RECEIPT_USES: RECEIPT_USES, LIMITS: LIMITS, todayJst: todayJst, digitsOnly: digitsOnly, yen: yen, saves: saves, fitSize: fitSize,
    validate: validate, buildPayload: buildPayload, newRequestId: newRequestId, post: post, resizeImage: resizeImage };
});
