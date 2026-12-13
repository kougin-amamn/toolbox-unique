/* 全ページ共通のテーマ(起動時は時間帯で決め、ボタンでライト⇄ダーク)・環境情報の画面・埋め込み表示(?embed=1)・ヘッダを隠すページのつまみ・デバッグ画面(eruda)。ログは log.js、環境の判定は env.js(どちらも先に読む)。ページ側で編集しない */
(function () {
  'use strict';
  /* ログは log.js が用意する。読めなかった時も画面が動くよう、何もしないログで代わりにする */
  var log = window.log;
  if (!log) {
    log = function () {};
    log.info = log.warn = log.error = log.debug = log;
  }

  /* ヘッダのボタン
     テーマ・環境情報・デバッグの3つは HTML に書かず、ここで足す(並びは 環境情報・テーマ・デバッグ)。
     押下は log.js の自動ログに任せ、名前を data-log に固定する(テーマの文字は状態で変わるため) */
  var bar = document.querySelector('.site-bar');

  /* 画面の文の言語(i18n.js。この後に読む)。読み終わる前と読めない時は、日本語の文 fallback を使う */
  function say(key, vars, fallback) {
    if (window.I18n) return I18n.t(key, vars, fallback);
    Object.keys(vars || {}).forEach(function (k) {
      fallback = fallback.split('{' + k + '}').join(vars[k]);
    });
    return fallback;
  }
  function addHeaderButton(id, name, icon, before, hasPopup, key) {
    if (!bar) return null;
    var b = document.createElement('button');
    b.className = 'dbg-btn';
    b.id = id;
    b.type = 'button';
    b.dataset.log = name;
    if (key) b.dataset.i18nLabel = key;
    b.title = name;
    b.setAttribute('aria-label', name);
    if (hasPopup) {
      b.setAttribute('aria-haspopup', 'dialog');
      b.setAttribute('aria-expanded', 'false');
    }
    b.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      icon +
      '</svg>';
    bar.insertBefore(b, before || null);
    return b;
  }

  /* テーマ
     起動した時だけ時間帯で決める(18時〜6時はダーク)。ヘッダのボタンでライト⇄ダークを切り替える(保存はしない) */
  var root = document.documentElement,
    tbtn = addHeaderButton('themeBtn', 'テーマ', ''),
    dbtn = addHeaderButton(
      'dbgBtn',
      'デバッグ',
      '<path d="M8 8h8v8a4 4 0 0 1-8 0zM9 3l1.5 2M15 3l-1.5 2M4 12h4M16 12h4M5 19l3-2M19 19l-3-2"/>',
      null,
      false,
      'site.debug',
    );
  var I = {
    light:
      '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    dark: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  };
  var N = { light: 'ライト', dark: 'ダーク' };
  function themeNameOf(t) {
    return say('site.' + t, null, N[t]);
  }
  function night() {
    var h = new Date().getHours();
    return h >= 18 || h < 6;
  }
  function apply(t) {
    var tip = say(
      'site.themeTip',
      { 名前: themeNameOf(t), 次: themeNameOf(t === 'dark' ? 'light' : 'dark') },
      'テーマ: {名前}(押すと{次})',
    );
    root.setAttribute('data-theme', t);
    if (tbtn) {
      tbtn.firstElementChild.innerHTML = I[t];
      tbtn.title = tip;
      tbtn.setAttribute('aria-label', tip);
    }
  }
  try {
    localStorage.removeItem('site-theme');
  } catch (e) {
    /* 保存領域が使えない時は消す必要もない */
  } /* 以前の3種類の切り替えで保存した値を消す */
  /* 埋め込み表示(?embed=1。他のページに埋め込んだ時): ヘッダを隠し、テーマは親の画面に合わせる */
  var embed = /[?&]embed=1(&|$)/.test(location.search);
  if (embed) root.classList.add('embed');
  function startTheme() {
    if (embed) {
      try {
        var pt = window.parent.document.documentElement.getAttribute('data-theme');
        if (pt === 'light' || pt === 'dark') return pt;
      } catch (e) {
        /* 親が別のサイトの時は時間帯で決める */
      }
    }
    return night() ? 'dark' : 'light';
  }
  apply(startTheme());
  if (tbtn)
    tbtn.onclick = function () {
      var t = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      apply(t);
      log('テーマを「' + N[t] + '」に切り替えました');
    };

  /* 環境情報
     ヘッダの「i」ボタンで、この端末・ブラウザの情報を表示する(端末の外には送らない)。開くたびに最新の値を読み直す */
  var ibtn = null,
    imenu = null,
    Env = window.Env;
  /* 表の見出しと値の言葉は env.js が日本語で返す。その言語の文(lang の environment)に置き換える */
  var ENVIRONMENT_KEYS = {
    ブラウザ: 'browser',
    '画面(縦×横)': 'screen',
    画面の倍率: 'pixelRatio',
    '表示領域(縦×横)': 'viewport',
    向き: 'orientation',
    通信: 'network',
    言語: 'language',
    タイムゾーン: 'timeZone',
    振動: 'vibration',
    保存領域: 'storage',
    縦向き: 'portrait',
    横向き: 'landscape',
    オンライン: 'online',
    オフライン: 'offline',
    使える: 'available',
    使えない: 'unavailable',
    あり: 'yes',
    なし: 'no',
    不明: 'unknown',
  };
  function environmentText(text) {
    return String(text).replace(
      /縦向き|横向き|オンライン|オフライン|使えない|使える|あり|なし|不明|^.+$/,
      function (word) {
        var key = ENVIRONMENT_KEYS[word];
        return key ? say('environment.' + key, null, word) : word;
      },
    );
  }
  function fillInfo() {
    var dl = imenu.querySelector('.info-list');
    dl.textContent = '';
    Env.rows().forEach(function (r) {
      var dt = document.createElement('dt'),
        dd = document.createElement('dd');
      dt.textContent = environmentText(r[0]);
      dd.textContent = environmentText(r[1]);
      dl.append(dt, dd);
    });
  }
  function closeInfo(why) {
    if (!imenu || imenu.hidden) return;
    imenu.hidden = true;
    ibtn.setAttribute('aria-expanded', 'false');
    log('環境情報を閉じました' + (why ? '(' + why + ')' : ''));
  }
  function openInfo() {
    fillInfo();
    imenu.style.top = bar.getBoundingClientRect().bottom + 6 + 'px';
    imenu.hidden = false;
    ibtn.setAttribute('aria-expanded', 'true');
    log(
      '環境情報を開きました(' +
        Env.os() +
        ' ' +
        Env.browser() +
        ' / ' +
        innerHeight +
        '×' +
        innerWidth +
        'px)',
    );
  }
  /* テーマボタンの前に足す(ヘッダのあるページだけ。env.js が読めない時は出さない)。
     ボタンの押下は log.js の自動ログ、中の表は自動ログを止める */
  if (bar && Env) {
    ibtn = addHeaderButton(
      'infoBtn',
      '環境情報',
      '<circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><circle cx="12" cy="7.6" r=".7"/>',
      tbtn,
      true,
      'site.environment',
    );

    imenu = document.createElement('div');
    imenu.className = 'header-menu info-menu';
    imenu.id = 'infoMenu';
    imenu.hidden = true;
    imenu.dataset.log = 'off';
    imenu.setAttribute('role', 'dialog');
    imenu.setAttribute('aria-label', '環境情報');
    imenu.dataset.i18nLabel = 'site.environment';
    imenu.innerHTML =
      '<p class="header-menu-title" data-i18n="site.environment">環境情報</p><dl class="info-list"></dl>';
    document.body.appendChild(imenu);
    ibtn.setAttribute('aria-controls', imenu.id);

    ibtn.onclick = function () {
      if (imenu.hidden) openInfo();
      else closeInfo();
    };
    document.addEventListener('click', function (e) {
      if (!imenu.hidden && !imenu.contains(e.target) && !ibtn.contains(e.target))
        closeInfo('外側を押下');
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !imenu.hidden) {
        closeInfo('Escapeキー');
        ibtn.focus();
      }
    });
    /* OS の版番号は後から分かるため、開いている時は表示し直す */
    Env.ready.then(function () {
      if (!imenu.hidden) fillInfo();
    });
  }

  /* デバッグ画面(eruda) */
  var loaded = false,
    shown = false;
  if (dbtn)
    dbtn.onclick = function () {
      function toggle() {
        if (!window.eruda) return;
        shown = !shown;
        shown ? eruda.show() : eruda.hide();
      }
      if (loaded) {
        toggle();
        return;
      }
      var sc = document.createElement('script');
      sc.src = 'https://cdn.jsdelivr.net/npm/eruda@3.4.3';
      sc.onload = function () {
        eruda.init();
        if (eruda._entryBtn) eruda._entryBtn.hide();
        window.__logReplay();
        loaded = true;
        toggle();
      };
      sc.onerror = function () {
        log.error('デバッグ画面の読み込みでエラーが発生しました(通信が必要です)');
      };
      document.head.appendChild(sc);
    };

  /* ヘッダを隠すページ(<html class="bar-hidden">。ツールのページはすべて。2026-11-15)
     ヘッダを画面の上に隠し、右上のつまみで出し入れする。本文(main)に触るか Escape で隠す。画面を広く使うため */
  if (/\/tools\/[^/]+\//.test(location.pathname)) root.classList.add('bar-hidden');
  if (bar && !embed && root.classList.contains('bar-hidden')) {
    var handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'bar-handle';
    handle.dataset.log = 'メニュー';
    handle.setAttribute('aria-label', 'メニュー(ヘッダ)を出す');
    handle.dataset.i18nLabel = 'site.showMenu';
    handle.setAttribute('aria-expanded', 'false');
    handle.innerHTML = '<span></span>';
    bar.parentNode.insertBefore(handle, bar.nextSibling);
    var setBar = function (open) {
      if (open === root.classList.contains('bar-open')) return;
      root.classList.toggle('bar-open', open);
      handle.setAttribute('aria-expanded', String(open));
      // つまみと設定の札は、ヘッダを出した時はヘッダの下へ下がる
      if (open) root.style.setProperty('--bar-offset', bar.offsetHeight + 'px');
      else root.style.removeProperty('--bar-offset');
    };
    handle.addEventListener('click', function () {
      setBar(!root.classList.contains('bar-open'));
    });
    document.addEventListener('pointerdown', function (e) {
      if (e.target.closest && e.target.closest('main')) setBar(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') setBar(false);
    });
  }

  /* 言語
     i18n.js(lang/<言語>.json を読み、data-i18n の付いた文を置き換える)を、HTML の読み込みを増やさないよう同じフォルダから読む。
     一覧のヘッダに切り替えのボタンを足し、押すと保存して読み込み直す(選んだ言語は全ページで使う)。設計: docs/design/i18n.md */
  var self = document.currentScript;
  if (self && document.readyState === 'loading')
    document.write(
      '<script src="' +
        new URL('i18n.js', self.src).href +
        '"><\/script><script src="' +
        new URL('press.js', self.src).href +
        '"><\/script>',
    );
  var LANGUAGE_NAMES = { ja: '日本語', en: 'English' };
  /* 言語のボタンは、ヘッダに data-language-switch の付いたページ(一覧)だけに出す。ツールのヘッダを狭くしないため */
  var lbtn =
    bar &&
    bar.hasAttribute('data-language-switch') &&
    addHeaderButton(
      'languageBtn',
      '言語',
      '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
      bar && bar.querySelector('.dbg-btn:not(.back-btn)'),
    );
  function otherLanguageOf(language) {
    return language === 'ja' ? 'en' : 'ja';
  }
  function labelLanguage() {
    if (!lbtn || !window.I18n) return;
    var tip = say(
      'site.languageTip',
      { 名前: LANGUAGE_NAMES[I18n.language], 次: LANGUAGE_NAMES[otherLanguageOf(I18n.language)] },
      '表示の言語: {名前}(押すと{次})',
    );
    lbtn.title = tip;
    lbtn.setAttribute('aria-label', tip);
  }
  if (lbtn)
    lbtn.onclick = function () {
      if (!window.I18n) return log.warn('言語の部品を読み込めていないため、切り替えられません');
      var next = otherLanguageOf(I18n.language);
      log('表示の言語を「' + LANGUAGE_NAMES[next] + '」に切り替えます');
      I18n.setLanguage(next);
    };
  /* 言語のファイルを読み終えたら、状態で変わる文(テーマのボタン・言語のボタン)を付け直す */
  document.addEventListener('i18n-ready', function () {
    apply(root.getAttribute('data-theme'));
    labelLanguage();
  });
})();
