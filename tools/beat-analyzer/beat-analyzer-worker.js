/* ビート解析の Worker。44.1kHz・モノラルの信号を受け取り、BeatCore(beat-analyzer-core.js)で拍を解析して返す。
   読み込めたら ready を送る(読めない時は、画面の側が同じ信号で解析するため、信号はその後で受け取る) */
importScripts('./beat-analyzer-core.js');

self.onmessage = function (event) {
  var started = performance.now();
  try {
    var result = self.BeatCore.rhythmOf(event.data.samples);
    result.type = 'result';
    result.ms = Math.round(performance.now() - started);
    self.postMessage(result);
  } catch (e) {
    self.postMessage({ type: 'error', message: String((e && e.message) || e) });
  }
};
self.postMessage({ type: 'ready' });
