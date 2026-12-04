/* 印象派アトリエの色の計算の試験(docs/design/impressionist.md の T-01) */
const a = require('assert');
const C = require('../../tools/impressionist/impressionist-color');

/* T-01(R-02): sRGB ⇄ 線形の往復 */
for (let i = 0; i <= 255; i++) {
  const back = Math.round(C.srgbOf(C.linearOf(i / 255)) * 255);
  a.equal(back, i, 'T-01 sRGB の往復 ' + i);
}
a.ok(Math.abs(C.LINEAR_TABLE[128] - C.linearOf(128 / 255)) < 1e-6, 'T-01 線形の表');

/* T-01: 線形RGB ⇄ OKLab の往復と、白・黒・灰の値 */
[
  [1, 1, 1],
  [0, 0, 0],
  [0.2, 0.5, 0.8],
  [1, 0, 0],
  [0.01, 0.9, 0.3],
].forEach((rgb) => {
  const back = C.linearOfOklab(...C.oklabOf(...rgb));
  rgb.forEach((c, i) => a.ok(Math.abs(back[i] - c) < 1e-5, 'T-01 OKLab の往復 ' + rgb));
});
const white = C.oklabOf(1, 1, 1);
a.ok(
  Math.abs(white[0] - 1) < 1e-4 && Math.abs(white[1]) < 1e-4 && Math.abs(white[2]) < 1e-4,
  'T-01 白は L=1',
);
const gray = C.oklchOf(C.oklabOf(0.2, 0.2, 0.2));
a.ok(gray[1] < 1e-4, 'T-01 灰は彩度 0');

/* T-01: 色域の外の色は、L と色相を保って彩度だけ縮める */
const vivid = C.oklchOf(C.oklabOf(0.9, 0.1, 0.05));
const over = [vivid[0], vivid[1] * 3, vivid[2]];
a.ok(!C.isInGamut(C.linearOfOklab(...C.oklabOfOklch(over))), 'T-01 3倍の彩度は色域の外');
const fitted = C.oklchOf(C.oklabOf(...C.clampChroma(over)));
a.ok(Math.abs(fitted[0] - over[0]) < 0.01, 'T-01 L を保つ(' + fitted[0] + ' / ' + over[0] + ')');
a.ok(Math.abs(fitted[2] - over[2]) < 0.02, 'T-01 色相を保つ');
a.ok(fitted[1] < over[1] && fitted[1] >= vivid[1] * 0.99, 'T-01 彩度は縮むが元より小さくしない');

/* 局所トーンは、差 d=0 の時に単調 */
let previous = -1;
for (let m = 0; m <= 1; m += 0.05) {
  const v = C.toneOf(m, m, 1, 0.5);
  a.ok(v >= previous, 'トーンの曲線は単調');
  previous = v;
}

/* 色のある影(F07): 暗い所は青紫へ(b が負)、明るい所は黄橙へ(b が正)、中ほどはほぼ動かない。強さ 0 なら動かない */
const quartiles = [0.3, 0.5, 0.7];
const dark = C.lightShiftOf(0.1, quartiles, 0.02),
  bright = C.lightShiftOf(0.95, quartiles, 0.02),
  middle = C.lightShiftOf(0.5, quartiles, 0.02);
a.ok(dark[1] < -0.015 && Math.hypot(...dark) <= 0.0201, '暗い所は青紫へ(' + dark + ')');
a.ok(bright[1] > 0.015, '明るい所は黄橙へ(' + bright + ')');
a.ok(Math.hypot(...middle) < 1e-9, '中ほどは動かない');
a.deepEqual(C.lightShiftOf(0.1, quartiles, 0).map(Math.abs), [0, 0], '強さ 0 なら動かない');
