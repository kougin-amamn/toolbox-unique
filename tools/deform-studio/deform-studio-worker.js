/* デフォルメ工房の Worker。画素と設定を受け取り、DeformCore(deform-studio-core.js)で処理して返す */
importScripts('./deform-studio-core.js');

self.onmessage = function (event) {
  var data = event.data;
  try {
    var result = self.DeformCore.processImage(data.pixels, data.width, data.height, data.settings);
    self.postMessage(
      { run: data.run, pixels: result.pixels, warped: result.warped, stats: result.stats },
      [result.pixels.buffer, result.warped.buffer],
    );
  } catch (e) {
    self.postMessage({ run: data.run, error: String((e && e.message) || e) });
  }
};
