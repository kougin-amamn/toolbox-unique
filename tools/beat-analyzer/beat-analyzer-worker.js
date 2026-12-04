/* ビート解析の Worker。CDN の Essentia.js(同期で読む UMD 版)を読み、44.1kHz・モノラルの信号の拍を解析して返す。
   先に load で部品を用意し、読めた時だけ信号を受け取る(読めない時は、画面の側が同じ信号で解析し直すため)。
   計算は beat-analyzer-core.js */
importScripts('./beat-analyzer-core.js');

var BASE = 'https://cdn.jsdelivr.net/npm/essentia.js@' + self.BeatCore.ESSENTIA_VERSION + '/dist/';
var essentia = null;

function messageOf(e) {
  return String((e && e.message) || e);
}

function load() {
  var started = performance.now();
  try {
    importScripts(BASE + 'essentia-wasm.umd.js', BASE + 'essentia.js-core.umd.js');
  } catch (e) {
    return Promise.reject(e);
  }
  return self.BeatCore.essentiaOf(self.EssentiaWASM, self.Essentia).then(function (made) {
    essentia = made;
    return Math.round(performance.now() - started);
  });
}

self.onmessage = function (event) {
  var message = event.data;
  if (message.type === 'load') {
    load().then(
      function (ms) {
        self.postMessage({ type: 'ready', ms: ms });
      },
      function (e) {
        self.postMessage({ type: 'error', reason: 'load', message: messageOf(e) });
      },
    );
  } else if (message.type === 'analyze') {
    var started = performance.now();
    try {
      var result = self.BeatCore.rhythmOf(essentia, message.samples);
      result.type = 'result';
      result.ms = Math.round(performance.now() - started);
      self.postMessage(result);
    } catch (e) {
      self.postMessage({ type: 'error', reason: 'analysis', message: messageOf(e) });
    }
  }
};
