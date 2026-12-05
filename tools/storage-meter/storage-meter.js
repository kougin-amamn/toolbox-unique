/* 保存容量メーターの画面の動き。navigator.storage.estimate で、このサイトの使用量と上限の目安(と内訳)を調べて出す。
   計算は StorageCore(storage-meter-core.js)。共通の log・I18n を使う */
(function () {
  'use strict';
  var $ = function (id) {
    return document.getElementById(id);
  };
  var C = window.StorageCore;

  function say(text, vars) {
    return window.I18n ? I18n.say(text, vars) : log.format(text, vars);
  }

  function clear() {
    ['usageText', 'quotaText', 'restText'].forEach(function (id) {
      $(id).textContent = '—';
    });
    $('percentText').textContent = '';
    $('usageBar').value = 0;
    $('detailList').replaceChildren();
  }

  function showDetails(details) {
    var rows = C.detailRowsOf(details),
      list = document.createDocumentFragment();
    rows.forEach(function (row) {
      var item = document.createElement('div'),
        name = document.createElement('dt'),
        value = document.createElement('dd');
      name.textContent = say(row.label);
      value.textContent = C.bytesTextOf(row.bytes);
      item.append(name, value);
      list.appendChild(item);
    });
    $('detailList').replaceChildren(list);
    $('detailNote').hidden = rows.length > 0;
    $('detailNote').textContent = say(
      details ? 'まだ保存しているデータはありません。' : 'このブラウザは内訳を出しません。',
    );
  }

  function check() {
    $('status').textContent = '';
    if (!(navigator.storage && navigator.storage.estimate)) {
      clear();
      $('detailNote').hidden = true;
      $('status').textContent = say('このブラウザでは調べられません。');
      log.warn('使用量を調べられませんでした(navigator.storage.estimate が無い)');
      return Promise.resolve();
    }
    return navigator.storage.estimate().then(
      function (estimate) {
        var usage = estimate.usage || 0,
          quota = estimate.quota || 0,
          percent = C.percentTextOf(usage, quota);
        $('usageText').textContent = C.bytesTextOf(usage);
        $('quotaText').textContent = quota ? C.bytesTextOf(quota) : say('分かりません');
        $('restText').textContent = quota ? C.bytesTextOf(quota - usage) : say('分かりません');
        $('percentText').textContent = percent
          ? say('上限の目安の {割合}', { 割合: say(percent) })
          : '';
        $('usageBar').value = quota ? Math.min(1, usage / quota) : 0;
        showDetails(estimate.usageDetails);
        log.info(
          '使用量を調べました(使用量 ' +
            C.bytesTextOf(usage) +
            ' / 上限 ' +
            C.bytesTextOf(quota) +
            ' / ' +
            (percent || '—') +
            ')',
        );
      },
      function (e) {
        clear();
        $('status').textContent = say('このブラウザでは調べられません。');
        log.warn('使用量を調べられませんでした', e);
      },
    );
  }

  $('originText').textContent = say(
    'このサイト({オリジン})全体の値です。ほかのサイトの分は含みません。',
    {
      オリジン: location.origin,
    },
  );
  $('refreshBtn').addEventListener('click', check);
  check();
})();
