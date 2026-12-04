/* 印象派アトリエの色の計算(画面に依存せず、Worker と Node で読める)。
   sRGB ⇄ 線形RGB ⇄ OKLab / OKLCH、色域に収める、局所トーンの曲線。OKLab は Björn Ottosson の式 */
(function (root) {
  'use strict';

  function linearOf(c) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function srgbOf(c) {
    if (c <= 0) return 0;
    if (c >= 1) return 1;
    return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  }

  /* 0〜255 の sRGB を線形に直す表(画像全体を何度も変換するので先に作る) */
  var LINEAR_TABLE = new Float32Array(256);
  for (var i = 0; i < 256; i++) LINEAR_TABLE[i] = linearOf(i / 255);

  function oklabOf(r, g, b) {
    var l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
      m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
      s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  }

  function linearOfOklab(L, a, b) {
    var l = L + 0.3963377774 * a + 0.2158037573 * b,
      m = L - 0.1055613458 * a - 0.0638541728 * b,
      s = L - 0.0894841775 * a - 1.291485548 * b;
    l = l * l * l;
    m = m * m * m;
    s = s * s * s;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  }

  function oklchOf(lab) {
    return [lab[0], Math.hypot(lab[1], lab[2]), Math.atan2(lab[2], lab[1])];
  }

  function oklabOfOklch(lch) {
    return [lch[0], lch[1] * Math.cos(lch[2]), lch[1] * Math.sin(lch[2])];
  }

  var GAMUT_EPSILON = 1e-4;
  function isInGamut(rgb) {
    return rgb.every(function (c) {
      return c >= -GAMUT_EPSILON && c <= 1 + GAMUT_EPSILON;
    });
  }

  /* 色域の外なら、明るさ L と色相を保ったまま彩度 C を二分探索で縮める。RGB の切り捨ては最後の安全策だけ */
  function clampChroma(lch) {
    var rgb = linearOfOklab.apply(null, oklabOfOklch(lch));
    if (isInGamut(rgb)) return rgb.map(clamp01);
    var low = 0,
      high = lch[1];
    for (var step = 0; step < 14; step++) {
      var middle = (low + high) / 2;
      if (isInGamut(linearOfOklab.apply(null, oklabOfOklch([lch[0], middle, lch[2]]))))
        low = middle;
      else high = middle;
    }
    return linearOfOklab.apply(null, oklabOfOklch([lch[0], low, lch[2]])).map(clamp01);
  }

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  /* 局所トーン: 局所の平均 m を単調な曲線 T で動かし、局所の差 d を k 倍して戻す。
     T(m) = m + s·m·(1−m) は |s| ≤ 1 で単調(中間の明るさを持ち上げる / 下げる) */
  function toneOf(y, m, k, s) {
    return clamp01(m + s * m * (1 - m) + k * (y - m));
  }

  /* 色のある影: 暗い所を青紫(OKLab の色相 約 280°)へ、明るい所を黄橙(約 75°)へ、a・b を少しだけずらす。
     暗さと明るさは、明るさの分位(25%・50%・75%)から作るなめらかな重み。strength は OKLab での最大のずれ */
  var SHADOW_DIRECTION = [Math.cos((280 * Math.PI) / 180), Math.sin((280 * Math.PI) / 180)];
  var LIGHT_DIRECTION = [Math.cos((75 * Math.PI) / 180), Math.sin((75 * Math.PI) / 180)];
  function smoothstep(edge0, edge1, x) {
    var t = edge1 > edge0 ? (x - edge0) / (edge1 - edge0) : x >= edge1 ? 1 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return t * t * (3 - 2 * t);
  }
  function lightShiftOf(L, quartiles, strength) {
    var shadow = 1 - smoothstep(quartiles[0], quartiles[1], L),
      light = smoothstep(quartiles[1], quartiles[2], L);
    return [
      strength * (shadow * SHADOW_DIRECTION[0] + light * LIGHT_DIRECTION[0]),
      strength * (shadow * SHADOW_DIRECTION[1] + light * LIGHT_DIRECTION[1]),
    ];
  }

  function luminanceOf(r, g, b) {
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  var api = {
    LINEAR_TABLE: LINEAR_TABLE,
    linearOf: linearOf,
    srgbOf: srgbOf,
    oklabOf: oklabOf,
    linearOfOklab: linearOfOklab,
    oklchOf: oklchOf,
    oklabOfOklch: oklabOfOklch,
    isInGamut: isInGamut,
    clampChroma: clampChroma,
    toneOf: toneOf,
    lightShiftOf: lightShiftOf,
    luminanceOf: luminanceOf,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ImpressionistColor = api;
})(typeof self !== 'undefined' ? self : this);
