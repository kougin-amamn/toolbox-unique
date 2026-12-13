/* デフォルメ工房の Worker。画素と設定を受け取り、DeformCore(deform-studio-core.js。形の処理は
   deform-studio-geometry.js)で処理して、結果と境界線の絵を返す */
importScripts('./deform-studio-geometry.js', './deform-studio-core.js');

self.onmessage = function (event) {
  var data = event.data;
  try {
    var result = self.DeformCore.processImage(data.pixels, data.width, data.height, data.settings);
    self.postMessage(
      {
        run: data.run,
        pixels: result.pixels,
        diagnostic: result.diagnostic,
        stats: result.stats,
      },
      [result.pixels.buffer, result.diagnostic.buffer],
    );
  } catch (e) {
    self.postMessage({ run: data.run, error: String((e && e.message) || e) });
  }
};
