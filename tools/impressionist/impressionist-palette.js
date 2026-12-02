/* 印象派アトリエの局所パレット(画面に依存せず、Worker と Node で読める)。
   目標の色の近くに色相をずらした 2〜4 色を作り、並べた時の平均が目標に近くなる面積比を求める(光学的な視覚混色の近似。絵の具の混色ではない) */
(function (root) {
  'use strict';
  var C =
    typeof module !== 'undefined' ? require('./impressionist-color') : root.ImpressionistColor;

  var TOLERANCE = 0.02; // 混ぜた色と目標の差(線形RGB の距離)の許容。超えたら色相のずれを縮めてやり直す
  var RETRIES = 3;

  /* 和が 1 で 0 以上の重み w で、Σ wᵢ cᵢ を target に近づける(単体への射影付きの勾配法。色は 4 つまでなので十分) */
  function weightsOf(colors, target) {
    var n = colors.length,
      w = colors.map(function () {
        return 1 / n;
      });
    for (var step = 0; step < 200; step++) {
      var mix = mixOf(colors, w),
        grad = colors.map(function (c) {
          return (
            2 *
            ((mix[0] - target[0]) * c[0] +
              (mix[1] - target[1]) * c[1] +
              (mix[2] - target[2]) * c[2])
          );
        });
      w = projectToSimplex(
        w.map(function (v, i) {
          return v - 0.5 * grad[i];
        }),
      );
    }
    return w;
  }

  function mixOf(colors, w) {
    var m = [0, 0, 0];
    colors.forEach(function (c, i) {
      m[0] += w[i] * c[0];
      m[1] += w[i] * c[1];
      m[2] += w[i] * c[2];
    });
    return m;
  }

  /* 和が 1 で 0 以上の点のうち、いちばん近い点(Duchi ほか 2008 の方法) */
  function projectToSimplex(v) {
    var sorted = v.slice().sort(function (a, b) {
        return b - a;
      }),
      sum = 0,
      theta = 0;
    for (var i = 0; i < sorted.length; i++) {
      sum += sorted[i];
      var t = (sum - 1) / (i + 1);
      if (i === sorted.length - 1 || sorted[i + 1] <= t) {
        theta = t;
        break;
      }
    }
    return v.map(function (x) {
      return Math.max(0, x - theta);
    });
  }

  function distanceOf(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }

  /* target(線形RGB)の局所パレット。spread は色相のずれ(ラジアン)、count は色の数(2〜4)、
     accent は補色の差し色の量(0〜1。0 なら入れない)、random は 0〜1 の乱数 */
  function paletteOf(target, options) {
    var lch = C.oklchOf(C.oklabOf(target[0], target[1], target[2])),
      spread = options.spread,
      count = Math.max(2, Math.min(4, options.count || 3));
    /* 彩度がほとんど無い色は色相が不安定なので、明るさだけを少しずらす */
    var neutral = lch[1] < 0.02;
    for (var attempt = 0; attempt <= RETRIES; attempt++) {
      var colors = [];
      for (var i = 0; i < count; i++) {
        var t = count === 1 ? 0 : (i / (count - 1)) * 2 - 1;
        var hue = lch[2] + (neutral ? 0 : t * spread),
          lightness = lch[0] + (neutral ? t * 0.04 : -t * 0.02),
          chroma = neutral ? lch[1] : lch[1] * (1 + 0.08 * Math.abs(t));
        colors.push(C.clampChroma([Math.min(1, Math.max(0, lightness)), chroma, hue]));
      }
      if (options.accent > 0 && !neutral && options.random() < options.accent)
        colors[colors.length - 1] = C.clampChroma([lch[0], lch[1] * 0.8, lch[2] + Math.PI]);
      var weights = weightsOf(colors, target),
        error = distanceOf(mixOf(colors, weights), target);
      if (error <= TOLERANCE || attempt === RETRIES)
        return { colors: colors, weights: weights, error: error };
      spread *= 0.6;
    }
  }

  /* 本数 total を重み w に比例して割り振る(端数は大きい方から) */
  function countsOf(weights, total) {
    var counts = weights.map(function (w) {
        return Math.floor(w * total);
      }),
      rest =
        total -
        counts.reduce(function (s, v) {
          return s + v;
        }, 0),
      order = weights
        .map(function (w, i) {
          return [w * total - counts[i], i];
        })
        .sort(function (a, b) {
          return b[0] - a[0];
        });
    for (var k = 0; k < rest; k++) counts[order[k % order.length][1]]++;
    return counts;
  }

  var api = {
    TOLERANCE: TOLERANCE,
    paletteOf: paletteOf,
    weightsOf: weightsOf,
    mixOf: mixOf,
    countsOf: countsOf,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ImpressionistPalette = api;
})(typeof self !== 'undefined' ? self : this);
