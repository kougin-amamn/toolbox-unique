/* ツールのページ共通の部品(window.ToolKit)。文字の無害化・設定シート・ランチャーへ戻るボタン・ほかの道具への切り替え。
   ランチャーでは読まない。
   端末の機能(振動・コピー・カメラとマイク・ライト・センサー)は device.js にあり、最後にここから読み込む */
(function (root) {
  'use strict';
  var log = root.log || function () {};
  if (!log.warn) {
    log.warn = log.error = log.debug = function () {};
  }

  /* 文字を HTML に入れる時の無害化 */
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* 設定シート: #setBtn で #settings を開く。閉じるボタン・背景・Escape で閉じる */
  function initSettings() {
    var btn = document.getElementById('setBtn'),
      sheet = document.getElementById('settings');
    if (!btn || !sheet) return;
    var close = document.getElementById('settingsClose');
    // ツールのページと埋め込み表示では、歯車をヘッダから出して画面の右上に置く(2026-11-17。ヘッダに設定を置かず、
    // どのツールも同じ並びにする)。ツールのページは、ヘッダを出すつまみの左に同じ形の札として下げる
    var html = document.documentElement;
    if (
      html.classList.contains('embed') ||
      html.classList.contains('bar-hidden') ||
      /\/tools\/[^/]+\//.test(location.pathname)
    ) {
      btn.classList.remove('dbg-btn');
      btn.classList.add(html.classList.contains('embed') ? 'set-float' : 'set-tab');
      document.body.appendChild(btn);
    }
    function show() {
      sheet.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      (close || sheet).focus();
      log('設定を開きました');
    }
    function hide(how) {
      if (sheet.hidden) return;
      sheet.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      log('設定を閉じました' + (how ? '(' + how + ')' : ''));
    }
    function toggle() {
      if (sheet.hidden) show();
      else hide();
    }
    btn.setAttribute('aria-expanded', 'false');
    btn.addEventListener('click', toggle);
    if (close)
      close.addEventListener('click', function () {
        hide();
      });
    sheet.addEventListener('click', function (e) {
      if (e.target === sheet) hide('背景を押下');
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') hide('Escapeキー');
    });
  }
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', initSettings);
  else initSettings();

  /* ランチャーへ戻る: ランチャーから開いた時は、ヘッダの左に戻るボタンを出す */
  function initBack() {
    var bar = document.querySelector('.site-bar');
    if (!bar || document.documentElement.classList.contains('embed')) return;
    var ret = null;
    try {
      ret = JSON.parse(localStorage.getItem('launcher-return') || 'null');
    } catch (e) {
      log.debug('戻り先のランチャーを読めませんでした');
    }
    if (!ret || !ret.href) return;
    var b = document.createElement('button');
    b.className = 'dbg-btn back-btn';
    b.id = 'backBtn';
    function labelBack() {
      var say = window.I18n ? I18n.t : null,
        place =
          say && ret.titleKey ? say(ret.titleKey, null, ret.title) : ret.title || 'ランチャー',
        text = say ? say('site.backTo', { 名前: place }, '{名前}へ戻る') : place + 'へ戻る';
      b.setAttribute('aria-label', text);
      b.title = text;
    }
    labelBack();
    document.addEventListener('i18n-ready', labelBack);
    b.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>';
    bar.insertBefore(b, bar.firstChild);
    b.addEventListener('click', function () {
      // ランチャーから来たばかりなら履歴で戻る(3Dの位置などがそのまま残る)。それ以外はランチャーを開く
      var fromIt = document.referrer && document.referrer.split('#')[0] === ret.href;
      log(
        'ランチャーへ戻ります(' + (ret.title || ret.href) + (fromIt ? ' / 履歴で戻る' : '') + ')',
      );
      if (fromIt && history.length > 1) history.back();
      else location.href = ret.href;
    });
  }
  initBack();

  /* ほかの道具への切り替え(docs/design/tool-switcher.md): ヘッダの「ほかの道具」で、一覧(index-data.json)の道具を
     アイコンと名前で並べ、押すとその道具へ移る。今の道具は印を付けて押せなくする。一覧は初めて開いた時に読む */
  function initSwitcher() {
    var bar = document.querySelector('.site-bar'),
      script = document.querySelector('script[src*="common/tool-kit.js"]');
    if (!bar || !script || document.documentElement.classList.contains('embed')) return;
    var site = new URL('../', script.src),
      here = (location.pathname.match(/\/tools\/([^/]+)\//) || [])[1],
      say = function (key, fallback) {
        return window.I18n ? I18n.t(key, null, fallback) : fallback;
      };
    var button = document.createElement('button');
    button.className = 'dbg-btn';
    button.id = 'toolsBtn';
    button.type = 'button';
    button.dataset.log = 'ほかの道具';
    button.dataset.i18nLabel = 'site.otherTools';
    button.title = 'ほかの道具';
    button.setAttribute('aria-label', 'ほかの道具');
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', 'toolsMenu');
    button.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></svg>';
    bar.insertBefore(
      button,
      document.getElementById('infoBtn') || document.getElementById('themeBtn'),
    );

    var menu = document.createElement('nav');
    menu.className = 'header-menu tools-menu';
    menu.id = 'toolsMenu';
    menu.hidden = true;
    menu.setAttribute('aria-label', 'ほかの道具');
    menu.dataset.i18nLabel = 'site.otherTools';
    menu.innerHTML =
      '<p class="header-menu-title" data-i18n="site.otherTools">ほかの道具</p><ul class="tools-list"></ul>' +
      '<a class="tools-all" data-i18n="site.allTools" href="' +
      new URL('index.html', site).href +
      '">道具の一覧へ</a>';
    document.body.appendChild(menu);
    var list = menu.querySelector('.tools-list'),
      loaded = null;

    function fill(tools) {
      list.replaceChildren();
      tools.forEach(function (t, i) {
        var item = document.createElement('li'),
          link = document.createElement(t.slug === here ? 'span' : 'a'),
          icon = document.createElement('img'),
          name = document.createElement('span');
        icon.src = new URL('tools/' + t.slug + '/app-icon-' + t.slug + '.svg', site).href;
        icon.alt = '';
        icon.width = icon.height = 36;
        name.textContent = say('tools.' + t.slug + '.title', t.slug);
        link.className = 'tools-item';
        if (t.slug === here) link.setAttribute('aria-current', 'page');
        else {
          link.href = new URL('tools/' + t.slug + '/' + t.slug + '.html', site).href;
          item.dataset.logGroup = '道具の切り替え ' + (i + 1);
        }
        link.append(icon, name);
        item.appendChild(link);
        list.appendChild(item);
      });
    }
    function load() {
      loaded =
        loaded ||
        fetch(new URL('index-data.json', site))
          .then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
          })
          .then(function (tools) {
            fill(tools);
            return tools;
          })
          .catch(function (e) {
            loaded = null;
            log.warn('道具の一覧を読めませんでした', e);
            list.innerHTML = '';
            var note = document.createElement('li');
            note.className = 'tools-note';
            note.textContent = say('site.toolsLoadFailed', '一覧を読めませんでした。');
            list.appendChild(note);
          });
      return loaded;
    }
    function close() {
      if (menu.hidden) return;
      menu.hidden = true;
      button.setAttribute('aria-expanded', 'false');
    }
    button.addEventListener('click', function () {
      if (!menu.hidden) return close();
      menu.style.top = bar.getBoundingClientRect().bottom + 6 + 'px';
      menu.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      load().then(function () {
        var first = menu.querySelector('a');
        if (first && document.activeElement === button) first.focus();
      });
    });
    document.addEventListener('click', function (e) {
      if (!menu.hidden && !menu.contains(e.target) && !button.contains(e.target)) close();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !menu.hidden) {
        close();
        /* ヘッダを隠すページでは Escape でヘッダも隠れる(site.js)ので、その時はつまみへ戻す */
        var html = document.documentElement,
          handle = document.querySelector('.bar-handle');
        if (handle && html.classList.contains('bar-hidden') && !html.classList.contains('bar-open'))
          handle.focus();
        else button.focus();
      }
    });
    /* 言語が変わった時(読み終えた時)は名前を出し直す */
    document.addEventListener('i18n-ready', function () {
      if (loaded)
        loaded.then(function (tools) {
          if (tools) fill(tools);
        });
    });
  }
  initSwitcher();

  /* 文字が変わるボタン(開始 → 停止 → 再開 など)の幅をそろえる。data-texts="開始|停止|再開" の中でいちばん長い文の幅を
     最小の幅にし、押して文字が変わってもボタンが伸び縮みしないようにする。言語を読み終えた時・画面の大きさが変わった時に測り直す */
  function keepButtonWidths() {
    document.querySelectorAll('[data-texts]').forEach(function (button) {
      if (!button.parentNode) return;
      var probe = button.cloneNode(false);
      probe.removeAttribute('id');
      probe.removeAttribute('hidden');
      probe.setAttribute('aria-hidden', 'true');
      probe.style.cssText =
        'position:absolute;visibility:hidden;pointer-events:none;min-width:0;width:auto;';
      button.parentNode.appendChild(probe);
      var widest = 0;
      button.dataset.texts.split('|').forEach(function (text) {
        probe.textContent = window.I18n ? I18n.say(text) : text;
        widest = Math.max(widest, Math.ceil(probe.getBoundingClientRect().width));
      });
      probe.remove();
      if (widest) button.style.minWidth = widest + 'px';
    });
  }
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', keepButtonWidths);
  else keepButtonWidths();
  document.addEventListener('i18n-ready', keepButtonWidths);
  window.addEventListener('resize', keepButtonWidths);

  root.ToolKit = { esc: esc };

  /* 端末の機能(device.js)と、開いた記録(tool-usage.js。一覧の並べ替え用): HTML の読み込みを増やさないよう、同じフォルダからここで読む。
     document.write で書いた script は、この後の HTML(読み込み確認・ツールの js)より先に読まれて動く */
  var self = document.currentScript;
  if (self && document.readyState === 'loading')
    ['device.js', 'tool-usage.js'].forEach(function (file) {
      document.write('<script src="' + new URL(file, self.src).href + '"></' + 'script>');
    });
})(this);
