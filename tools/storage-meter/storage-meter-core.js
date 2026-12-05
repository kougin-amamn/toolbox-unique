/* 保存容量メーターの計算(DOM を使わない)。画面と Node の試験から使う。単位の書き方、割合、内訳の並び */
(function (root) {
  'use strict';

  var DETAIL_LABELS = {
    indexedDB: 'IndexedDB',
    caches: 'キャッシュ(Cache Storage)',
    serviceWorkerRegistrations: 'Service Worker',
    fileSystem: 'ファイルシステム',
  };

  /* バイト数を、読みやすい単位(B・KB・MB・GB・TB。1024 ごと)に */
  function bytesTextOf(bytes) {
    var units = ['B', 'KB', 'MB', 'GB', 'TB'],
      value = Math.max(0, bytes || 0),
      unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit++;
    }
    return (
      (unit === 0 ? String(Math.round(value)) : value.toFixed(value < 10 ? 1 : 0)) +
      ' ' +
      units[unit]
    );
  }

  /* 上限に対する使用量の割合。とても小さい時は「0.01% 未満」。上限が分からない時は null */
  function percentTextOf(usage, quota) {
    if (!(quota > 0)) return null;
    var percent = (100 * Math.max(0, usage || 0)) / quota;
    if (percent === 0) return '0%';
    if (percent < 0.01) return '0.01% 未満';
    return (percent < 10 ? percent.toFixed(2) : percent.toFixed(1)) + '%';
  }

  /* 内訳(usageDetails)を、使用量の多い順の { key, label, bytes } に */
  function detailRowsOf(details) {
    return Object.keys(details || {})
      .map(function (key) {
        return { key: key, label: DETAIL_LABELS[key] || key, bytes: details[key] || 0 };
      })
      .sort(function (a, b) {
        return b.bytes - a.bytes;
      });
  }

  var api = { bytesTextOf: bytesTextOf, percentTextOf: percentTextOf, detailRowsOf: detailRowsOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.StorageCore = api;
})(typeof self !== 'undefined' ? self : this);
