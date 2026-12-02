/* 印象派アトリエの画像の解析(画面に依存せず、Worker と Node で読める)。
   1枚の値の並び(Float32Array、幅 w × 高さ h)に対する、ぼかし・ガイドフィルター・勾配・構造テンソル・重要度 */
(function (root) {
  'use strict';

  /* 横か縦に半径 r の箱で平均する(端は端の値を伸ばす)。累積和で、半径によらず1画素あたり定数の手間 */
  function boxPass(input, output, w, h, r, horizontal) {
    var length = horizontal ? w : h,
      lines = horizontal ? h : w,
      stride = horizontal ? 1 : w,
      lineStride = horizontal ? w : 1,
      size = 2 * r + 1;
    for (var line = 0; line < lines; line++) {
      var base = line * lineStride,
        first = input[base],
        last = input[base + (length - 1) * stride],
        sum = first * (r + 1);
      for (var k = 1; k <= r; k++) sum += input[base + Math.min(k, length - 1) * stride];
      for (var i = 0; i < length; i++) {
        output[base + i * stride] = sum / size;
        var add = i + r + 1,
          remove = i - r;
        sum +=
          (add < length ? input[base + add * stride] : last) -
          (remove >= 0 ? input[base + remove * stride] : first);
      }
    }
  }

  function boxMean(plane, w, h, r) {
    if (r < 1) return Float32Array.from(plane);
    var temp = new Float32Array(plane.length),
      out = new Float32Array(plane.length);
    boxPass(plane, temp, w, h, r, true);
    boxPass(temp, out, w, h, r, false);
    return out;
  }

  /* ガウスぼかしを、箱の平均3回で近づける(標準偏差 sigma) */
  function blur(plane, w, h, sigma) {
    if (!(sigma > 0.3)) return Float32Array.from(plane);
    var r = Math.max(1, Math.round((Math.sqrt((12 * sigma * sigma) / 3 + 1) - 1) / 2));
    return boxMean(boxMean(boxMean(plane, w, h, r), w, h, r), w, h, r);
  }

  /* ガイドフィルター(He ほか 2010)。guide の縁を保ったまま input をならす */
  function guidedFilter(guide, input, w, h, r, eps) {
    var n = guide.length,
      gg = new Float32Array(n),
      gi = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      gg[i] = guide[i] * guide[i];
      gi[i] = guide[i] * input[i];
    }
    var meanG = boxMean(guide, w, h, r),
      meanI = boxMean(input, w, h, r),
      meanGG = boxMean(gg, w, h, r),
      meanGI = boxMean(gi, w, h, r),
      a = new Float32Array(n),
      b = new Float32Array(n);
    for (var k = 0; k < n; k++) {
      var variance = meanGG[k] - meanG[k] * meanG[k],
        covariance = meanGI[k] - meanG[k] * meanI[k];
      a[k] = covariance / (variance + eps);
      b[k] = meanI[k] - a[k] * meanG[k];
    }
    var meanA = boxMean(a, w, h, r),
      meanB = boxMean(b, w, h, r),
      out = new Float32Array(n);
    for (var j = 0; j < n; j++) out[j] = meanA[j] * guide[j] + meanB[j];
    return out;
  }

  /* Scharr の勾配(端は端の値を伸ばす) */
  function gradientOf(plane, w, h) {
    var gx = new Float32Array(plane.length),
      gy = new Float32Array(plane.length);
    function at(x, y) {
      x = x < 0 ? 0 : x >= w ? w - 1 : x;
      y = y < 0 ? 0 : y >= h ? h - 1 : y;
      return plane[y * w + x];
    }
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var tl = at(x - 1, y - 1),
          t = at(x, y - 1),
          tr = at(x + 1, y - 1);
        var l = at(x - 1, y),
          r = at(x + 1, y);
        var bl = at(x - 1, y + 1),
          b = at(x, y + 1),
          br = at(x + 1, y + 1);
        gx[y * w + x] = (3 * (tr - tl) + 10 * (r - l) + 3 * (br - bl)) / 32;
        gy[y * w + x] = (3 * (bl - tl) + 10 * (b - t) + 3 * (br - tr)) / 32;
      }
    }
    return { gx: gx, gy: gy };
  }

  /* 構造テンソルから、筆の向き(勾配と直交する向き、ラジアン)と確信度(0〜1)を求める */
  function structureOf(gx, gy, w, h, sigma) {
    var n = gx.length,
      xx = new Float32Array(n),
      xy = new Float32Array(n),
      yy = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      xx[i] = gx[i] * gx[i];
      xy[i] = gx[i] * gy[i];
      yy[i] = gy[i] * gy[i];
    }
    xx = blur(xx, w, h, sigma);
    xy = blur(xy, w, h, sigma);
    yy = blur(yy, w, h, sigma);
    var angle = new Float32Array(n),
      confidence = new Float32Array(n);
    for (var k = 0; k < n; k++) {
      var trace = xx[k] + yy[k],
        diff = Math.sqrt((xx[k] - yy[k]) * (xx[k] - yy[k]) + 4 * xy[k] * xy[k]);
      /* λ1 − λ2 = diff、λ1 + λ2 = trace */
      angle[k] = 0.5 * Math.atan2(2 * xy[k], xx[k] - yy[k]) + Math.PI / 2;
      confidence[k] = diff / (trace + 1e-9);
    }
    return { angle: angle, confidence: confidence };
  }

  /* 間引いて並べた値の、p 分位(0〜1) */
  function percentileOf(plane, p) {
    var step = Math.max(1, Math.floor(plane.length / 20000)),
      sample = [];
    for (var i = 0; i < plane.length; i += step) sample.push(plane[i]);
    sample.sort(function (a, b) {
      return a - b;
    });
    return sample[Math.min(sample.length - 1, Math.floor(p * sample.length))] || 0;
  }

  function normalizedOf(plane, top) {
    var out = new Float32Array(plane.length),
      scale = top > 0 ? 1 / top : 0;
    for (var i = 0; i < plane.length; i++) out[i] = Math.min(1, plane[i] * scale);
    return out;
  }

  /* 重要度 S = 0.45·勾配 + 0.30·局所分散 + 0.25·局所色差(仮の重み)。どれも 99% 分位で 0〜1 にそろえる */
  var IMPORTANCE_WEIGHTS = [0.45, 0.3, 0.25];
  function importanceOf(gradient, lightness, labDistance, w, h, radius) {
    var n = lightness.length,
      squares = new Float32Array(n);
    for (var i = 0; i < n; i++) squares[i] = lightness[i] * lightness[i];
    var mean = boxMean(lightness, w, h, radius),
      meanSquares = boxMean(squares, w, h, radius),
      variance = new Float32Array(n);
    for (var k = 0; k < n; k++) variance[k] = Math.max(0, meanSquares[k] - mean[k] * mean[k]);
    var parts = [gradient, variance, labDistance].map(function (plane) {
      return normalizedOf(plane, percentileOf(plane, 0.99));
    });
    var out = new Float32Array(n);
    for (var j = 0; j < n; j++)
      out[j] =
        IMPORTANCE_WEIGHTS[0] * parts[0][j] +
        IMPORTANCE_WEIGHTS[1] * parts[1][j] +
        IMPORTANCE_WEIGHTS[2] * parts[2][j];
    return out;
  }

  /* 半分の大きさにする(2×2 の平均)。画像ピラミッドに使う */
  function halfOf(plane, w, h) {
    var hw = Math.max(1, w >> 1),
      hh = Math.max(1, h >> 1),
      out = new Float32Array(hw * hh);
    for (var y = 0; y < hh; y++)
      for (var x = 0; x < hw; x++) {
        var x0 = Math.min(w - 1, 2 * x),
          y0 = Math.min(h - 1, 2 * y);
        var x1 = Math.min(w - 1, x0 + 1),
          y1 = Math.min(h - 1, y0 + 1);
        out[y * hw + x] =
          (plane[y0 * w + x0] + plane[y0 * w + x1] + plane[y1 * w + x0] + plane[y1 * w + x1]) / 4;
      }
    return { plane: out, width: hw, height: hh };
  }

  var api = {
    IMPORTANCE_WEIGHTS: IMPORTANCE_WEIGHTS,
    boxMean: boxMean,
    blur: blur,
    guidedFilter: guidedFilter,
    gradientOf: gradientOf,
    structureOf: structureOf,
    percentileOf: percentileOf,
    normalizedOf: normalizedOf,
    importanceOf: importanceOf,
    halfOf: halfOf,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ImpressionistAnalysis = api;
})(typeof self !== 'undefined' ? self : this);
