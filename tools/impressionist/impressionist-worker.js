/* 印象派アトリエの Worker の入口。画面の外で、前処理・平滑化・局所トーン・色彩補正・方向場・重要度を計算して
   「仕組みを見る」の表示用の画像を返し、続けて層ごとに筆を決めて返す。止める時は画面の側が terminate する */
importScripts(
  './impressionist-color.js',
  './impressionist-analysis.js',
  './impressionist-palette.js',
  './impressionist-planner.js',
);

var C = self.ImpressionistColor,
  A = self.ImpressionistAnalysis,
  P = self.ImpressionistPlanner;

/* 写真(start で届く)と解析の結果を覚えておき、設定だけが変わった時(update)は、解析の設定が同じなら筆の配置だけをやり直す。
   どのメッセージにも依頼の番号 run を付けて返す(画面の側は古い依頼の結果を捨てる) */
var image = null,
  cache = null,
  currentRun = 0;

function send(message, transfer) {
  message.run = currentRun;
  self.postMessage(message, transfer || []);
}

/* 解析の結果を変える設定 */
function analysisKeyOf(s) {
  return JSON.stringify([
    s.smoothRadius,
    s.smoothEpsilon,
    s.toneContrast,
    s.toneLift,
    s.chroma,
    s.shadowShift,
  ]);
}

self.onmessage = function (event) {
  var message = event.data;
  currentRun = message.run;
  try {
    if (message.type === 'start') {
      image = { pixels: message.pixels, width: message.width, height: message.height };
      cache = null;
    }
    if (!image) return;
    var key = analysisKeyOf(message.settings),
      timings;
    if (!cache || cache.key !== key) {
      var analyzed = analyze(image, message.settings);
      cache = { key: key, input: analyzed.input, timings: analyzed.timings };
      timings = analyzed.timings.slice();
    } else timings = cache.timings.slice();
    paint(cache.input, message.settings, timings);
  } catch (e) {
    send({ type: 'error', reason: 'analysis', message: String((e && e.message) || e) });
  }
};

function analyze(image, settings) {
  var w = image.width,
    h = image.height,
    rgba = image.pixels,
    s = settings,
    n = w * h,
    long = Math.max(w, h),
    timings = [],
    mark = performance.now();
  function step(name) {
    var now = performance.now();
    timings.push({ step: name, ms: Math.round(now - mark) });
    mark = now;
    send({ type: 'progress', step: name });
  }

  /* 前処理: 線形RGB。透明な所は白の上に置いた色として扱う */
  var r = new Float32Array(n),
    g = new Float32Array(n),
    b = new Float32Array(n),
    y = new Float32Array(n);
  for (var i = 0; i < n; i++) {
    var alpha = rgba[i * 4 + 3] / 255;
    r[i] = C.LINEAR_TABLE[rgba[i * 4]] * alpha + (1 - alpha);
    g[i] = C.LINEAR_TABLE[rgba[i * 4 + 1]] * alpha + (1 - alpha);
    b[i] = C.LINEAR_TABLE[rgba[i * 4 + 2]] * alpha + (1 - alpha);
    y[i] = C.luminanceOf(r[i], g[i], b[i]);
  }
  step('prepare');

  /* 細部の省略: 輝度を案内にしたガイドフィルターで、縁を保ってならす */
  /* 半径 0 は「細部の省略」を切った時(ならさない) */
  var radius = s.smoothRadius > 0 ? Math.max(1, Math.round(s.smoothRadius * long)) : 0;
  var sr = radius ? A.guidedFilter(y, r, w, h, radius, s.smoothEpsilon) : Float32Array.from(r),
    sg = radius ? A.guidedFilter(y, g, w, h, radius, s.smoothEpsilon) : Float32Array.from(g),
    sb = radius ? A.guidedFilter(y, b, w, h, radius, s.smoothEpsilon) : Float32Array.from(b),
    sy = new Float32Array(n),
    lightness = new Float32Array(n),
    labA = new Float32Array(n),
    labB = new Float32Array(n);
  for (var k = 0; k < n; k++) {
    sr[k] = clamp01(sr[k]);
    sg[k] = clamp01(sg[k]);
    sb[k] = clamp01(sb[k]);
    sy[k] = C.luminanceOf(sr[k], sg[k], sb[k]);
    var lab = C.oklabOf(sr[k], sg[k], sb[k]);
    lightness[k] = lab[0];
    labA[k] = lab[1];
    labB[k] = lab[2];
  }
  step('smooth');

  /* 局所トーン: 輝度で計算し、OKLab の L に cbrt(Y'/Y) を掛けて反映する(L はおよそ輝度の立方根なので)。
     局所の平均を普通のぼかしで取ると、縁をまたいで明るさが混ざり、縁に明るい縁取り(ハロー)が出るので、縁を保つガイドフィルターで取る */
  var localMean = A.guidedFilter(
      sy,
      sy,
      w,
      h,
      Math.max(1, Math.round(s.toneSigma * long)),
      s.toneEpsilon,
    ),
    toneR = new Float32Array(n),
    toneG = new Float32Array(n),
    toneB = new Float32Array(n),
    colorR = new Float32Array(n),
    colorG = new Float32Array(n),
    colorB = new Float32Array(n),
    tonedLightness = new Float32Array(n);
  for (var t = 0; t < n; t++) {
    var toned = C.toneOf(sy[t], localMean[t], s.toneContrast, s.toneLift),
      L = Math.min(1, lightness[t] * Math.cbrt(toned / Math.max(sy[t], 1e-6)));
    tonedLightness[t] = L;
    var toneRgb = C.linearOfOklab(L, labA[t], labB[t]);
    toneR[t] = clamp01(toneRgb[0]);
    toneG[t] = clamp01(toneRgb[1]);
    toneB[t] = clamp01(toneRgb[2]);
  }
  /* 色彩: 色のある影(暗い所を青紫・明るい所を黄橙へ少しずらす)の後、OKLCH の彩度を倍にし、
     色域の外は L と色相を保って縮める */
  var quartiles = [0.25, 0.5, 0.75].map(function (q) {
    return A.percentileOf(tonedLightness, q);
  });
  for (var c = 0; c < n; c++) {
    var shift =
        s.shadowShift > 0 ? C.lightShiftOf(tonedLightness[c], quartiles, s.shadowShift) : [0, 0],
      shiftedA = labA[c] + shift[0],
      shiftedB = labB[c] + shift[1],
      chroma = Math.hypot(shiftedA, shiftedB) * s.chroma,
      corrected = C.clampChroma([tonedLightness[c], chroma, Math.atan2(shiftedB, shiftedA)]);
    colorR[c] = corrected[0];
    colorG[c] = corrected[1];
    colorB[c] = corrected[2];
  }
  step('tone');

  /* 方向場: ならした L の勾配から構造テンソル */
  var gradient = A.gradientOf(lightness, w, h),
    magnitude = new Float32Array(n);
  for (var m = 0; m < n; m++) magnitude[m] = Math.hypot(gradient.gx[m], gradient.gy[m]);
  var field = A.structureOf(gradient.gx, gradient.gy, w, h, Math.max(1, s.structureSigma * long));
  step('structure');

  /* 重要度: 勾配・局所分散・局所色差(ぼかした OKLab との距離) */
  var sigma = Math.max(1, s.colorDistanceSigma * long),
    blurL = A.blur(lightness, w, h, sigma),
    blurA = A.blur(labA, w, h, sigma),
    blurB = A.blur(labB, w, h, sigma),
    distance = new Float32Array(n);
  for (var d = 0; d < n; d++)
    distance[d] = Math.hypot(lightness[d] - blurL[d], labA[d] - blurA[d], labB[d] - blurB[d]);
  var importance = A.importanceOf(
    magnitude,
    lightness,
    distance,
    w,
    h,
    Math.max(1, Math.round(s.importanceRadius * long)),
  );
  step('importance');

  var gradientTop = A.percentileOf(magnitude, 0.99);
  /* 筆の配置に使う物は、表示用の画像を送る前に取っておく(送ると使えなくなる物があるため) */
  var paintInput = {
    width: w,
    height: h,
    seed: s.seed,
    color: { r: srgbPlaneOf(colorR), g: srgbPlaneOf(colorG), b: srgbPlaneOf(colorB) },
    lightness: tonedLightness,
    angle: field.angle,
    confidence: field.confidence,
    importance: importance,
  };
  var maps = {
    luminance: grayImage(y, true),
    smoothed: colorImage(sr, sg, sb),
    tone: colorImage(toneR, toneG, toneB),
    color: colorImage(colorR, colorG, colorB),
    gradient: grayImage(A.normalizedOf(magnitude, gradientTop), false),
    importance: heatImage(importance),
    direction: directionGrid(field, w, h, Math.max(4, Math.round(long / s.directionGrid))),
  };
  step('maps');
  var transfer = Object.keys(maps)
    .filter(function (key) {
      return key !== 'direction';
    })
    .map(function (key) {
      return maps[key].buffer;
    })
    .concat([maps.direction.angle.buffer, maps.direction.confidence.buffer]);
  send(
    {
      type: 'analysis',
      width: w,
      height: h,
      maps: maps,
      ranges: { gradientTop: gradientTop, radius: radius },
      timings: timings,
    },
    transfer,
  );
  return { input: paintInput, timings: timings };
}

/* 層ごとに筆を決め、できた層から送る。最後に誤差の表示用の画像を送る */
function paint(input, s, timings) {
  input.seed = s.seed;
  var state = P.createState(input),
    total = 0;
  s.layers.forEach(function (layer, index) {
    var started = performance.now(),
      strokes = P.planLayer(state, layer, s, s.seed * 100 + index + 1),
      ms = Math.round(performance.now() - started);
    total += strokes.length / P.FIELDS;
    timings.push({ step: 'layer-' + layer.id, ms: ms });
    send({ type: 'layer', index: index, id: layer.id, strokes: strokes, ms: ms }, [strokes.buffer]);
  });
  var errorMap = heatImage(A.normalizedOf(P.errorPlaneOf(state), 0.2));
  send({ type: 'done', strokes: total, timings: timings, error: errorMap }, [errorMap.buffer]);
}

function srgbPlaneOf(linear) {
  var out = new Float32Array(linear.length);
  for (var i = 0; i < linear.length; i++) out[i] = C.srgbOf(linear[i]);
  return out;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/* 表示用: 線形の値を sRGB の 8 ビットに */
function colorImage(r, g, b) {
  var out = new Uint8ClampedArray(r.length * 4);
  for (var i = 0; i < r.length; i++) {
    out[i * 4] = C.srgbOf(r[i]) * 255 + 0.5;
    out[i * 4 + 1] = C.srgbOf(g[i]) * 255 + 0.5;
    out[i * 4 + 2] = C.srgbOf(b[i]) * 255 + 0.5;
    out[i * 4 + 3] = 255;
  }
  return out;
}

function grayImage(plane, isLinear) {
  var out = new Uint8ClampedArray(plane.length * 4);
  for (var i = 0; i < plane.length; i++) {
    var v = (isLinear ? C.srgbOf(plane[i]) : plane[i]) * 255 + 0.5;
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v;
    out[i * 4 + 3] = 255;
  }
  return out;
}

/* 0〜1 を、暗い紫 → 青緑 → 黄の色の並び(viridis の5点を線でつないだ物)で表す */
var HEAT = [
  [68, 1, 84],
  [59, 82, 139],
  [33, 145, 140],
  [94, 201, 98],
  [253, 231, 37],
];
function heatImage(plane) {
  var out = new Uint8ClampedArray(plane.length * 4);
  for (var i = 0; i < plane.length; i++) {
    var v = clamp01(plane[i]) * (HEAT.length - 1),
      k = Math.min(HEAT.length - 2, Math.floor(v)),
      f = v - k;
    for (var c = 0; c < 3; c++) out[i * 4 + c] = HEAT[k][c] + (HEAT[k + 1][c] - HEAT[k][c]) * f;
    out[i * 4 + 3] = 255;
  }
  return out;
}

/* 方向場は、格子の中心ごとの向きと確信度だけを送る(画面の側で線を描く) */
function directionGrid(field, w, h, spacing) {
  var columns = Math.floor(w / spacing),
    rows = Math.floor(h / spacing),
    angle = new Float32Array(columns * rows),
    confidence = new Float32Array(columns * rows);
  for (var row = 0; row < rows; row++)
    for (var column = 0; column < columns; column++) {
      var x = Math.floor((column + 0.5) * spacing),
        y = Math.floor((row + 0.5) * spacing),
        i = y * w + x;
      angle[row * columns + column] = field.angle[i];
      confidence[row * columns + column] = field.confidence[i];
    }
  return { spacing: spacing, columns: columns, rows: rows, angle: angle, confidence: confidence };
}
