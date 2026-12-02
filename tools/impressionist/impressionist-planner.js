/* 印象派アトリエの筆の配置(画面に依存せず、Worker と Node で読める)。
   層ごとに、計算用の絵(CPU で筆の足跡を描いた物)と参照の画像をセルごとに比べ、差の大きい所から筆を置く。
   乱数はシードから作る物だけを使い、同じ入力なら同じ筆になる */
(function (root) {
  'use strict';
  var C =
    typeof module !== 'undefined' ? require('./impressionist-color') : root.ImpressionistColor;
  var A =
    typeof module !== 'undefined'
      ? require('./impressionist-analysis')
      : root.ImpressionistAnalysis;
  var Q =
    typeof module !== 'undefined' ? require('./impressionist-palette') : root.ImpressionistPalette;

  var FIELDS = 12; // 1本の筆の値の数(x, y, width, length, angle, r, g, b, opacity, pressure, brush, seed)
  var FEATHER = 0.25; // 筆の縁のぼかし(筆の幅に対する割合)。WebGL のシェーダーと同じ値
  var PAPER = [0.93, 0.91, 0.86]; // 下地の色(sRGB)
  var LOW_CONFIDENCE = 0.3; // 向きの確信度がこれより低い所は、なめらかな乱れの場の向きを混ぜる
  var COVERED = 0.99; // 下塗りで、これ以上覆われたら覆ったとみなす

  /* シードから 0〜1 の乱数を作る(mulberry32) */
  function randomOf(seed) {
    var state = seed >>> 0;
    return function () {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* 筆の縁: 中心 0 〜 端 1 の距離 t に対する被覆(1 → 0) */
  function edgeOf(t) {
    var v = (1 - t) / FEATHER;
    return v <= 0 ? 0 : v >= 1 ? 1 : v;
  }

  /* 入力(画像の大きさと解析の結果)から、筆を置くための状態を作る */
  function createState(input) {
    var n = input.width * input.height,
      canvas = new Float32Array(n * 3),
      coverage = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      canvas[i * 3] = PAPER[0];
      canvas[i * 3 + 1] = PAPER[1];
      canvas[i * 3 + 2] = PAPER[2];
    }
    return {
      width: input.width,
      height: input.height,
      long: Math.max(input.width, input.height),
      input: input,
      canvas: canvas,
      coverage: coverage,
      noise: noiseFieldOf(input.seed || 1),
    };
  }

  /* 向きがはっきりしない所のための、なめらかな乱れの場(粗い格子の乱数を補間する) */
  function noiseFieldOf(seed) {
    var random = randomOf(seed ^ 0x9e3779b9),
      size = 9,
      grid = [];
    for (var i = 0; i < size * size; i++) grid.push(random() * Math.PI);
    return function (u, v) {
      u = Math.min(1, Math.max(0, u));
      v = Math.min(1, Math.max(0, v));
      var x = u * (size - 1),
        y = v * (size - 1),
        x0 = Math.min(size - 2, Math.floor(x)),
        y0 = Math.min(size - 2, Math.floor(y)),
        fx = x - x0,
        fy = y - y0;
      var cs = 0,
        sn = 0;
      [
        [x0, y0, (1 - fx) * (1 - fy)],
        [x0 + 1, y0, fx * (1 - fy)],
        [x0, y0 + 1, (1 - fx) * fy],
        [x0 + 1, y0 + 1, fx * fy],
      ].forEach(function (p) {
        var a = grid[p[1] * size + p[0]];
        cs += Math.cos(2 * a) * p[2];
        sn += Math.sin(2 * a) * p[2];
      });
      return Math.atan2(sn, cs) / 2;
    };
  }

  /* 参照の画像(sRGB の3つの面)を、層の筆の幅に合わせてぼかす */
  function referenceOf(state, layer) {
    var sigma = widthOf(layer, 0.5) * state.long * 0.5,
      c = state.input.color;
    return {
      r: A.blur(c.r, state.width, state.height, sigma),
      g: A.blur(c.g, state.width, state.height, sigma),
      b: A.blur(c.b, state.width, state.height, sigma),
    };
  }

  function widthOf(layer, t) {
    return Array.isArray(layer.width)
      ? layer.width[0] + (layer.width[1] - layer.width[0]) * t
      : layer.width;
  }

  /* セルごとの平均の色を、OKLab の差で比べる(ぼかしてから比べるのと同じ。わざと並べた色の点は誤差にならない) */
  function cellErrorsOf(state, reference, cell) {
    var w = state.width,
      h = state.height,
      columns = Math.ceil(w / cell),
      rows = Math.ceil(h / cell),
      sums = new Float64Array(columns * rows * 7);
    for (var y = 0; y < h; y++) {
      var row = Math.floor(y / cell) * columns;
      for (var x = 0; x < w; x++) {
        var k = (row + Math.floor(x / cell)) * 7,
          i = y * w + x;
        sums[k] += state.canvas[i * 3];
        sums[k + 1] += state.canvas[i * 3 + 1];
        sums[k + 2] += state.canvas[i * 3 + 2];
        sums[k + 3] += reference.r[i];
        sums[k + 4] += reference.g[i];
        sums[k + 5] += reference.b[i];
        sums[k + 6] += 1;
      }
    }
    var errors = new Float32Array(columns * rows),
      total = 0;
    for (var c = 0; c < errors.length; c++) {
      var count = sums[c * 7 + 6];
      var p = labOfSrgb(sums[c * 7] / count, sums[c * 7 + 1] / count, sums[c * 7 + 2] / count),
        q = labOfSrgb(sums[c * 7 + 3] / count, sums[c * 7 + 4] / count, sums[c * 7 + 5] / count);
      errors[c] = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      total += errors[c];
    }
    return { errors: errors, columns: columns, rows: rows, mean: total / errors.length };
  }

  function labOfSrgb(r, g, b) {
    return C.oklabOf(C.linearOf(r), C.linearOf(g), C.linearOf(b));
  }

  /* 筆の足跡を計算用の絵に描く(sRGB の値を、縁のぼかし付きで重ねる。WebGL と同じ形) */
  function stamp(state, stroke) {
    var long = state.long,
      cx = stroke[0] * long,
      cy = stroke[1] * long,
      halfW = (stroke[2] * long) / 2,
      halfL = (stroke[3] * long) / 2,
      cos = Math.cos(stroke[4]),
      sin = Math.sin(stroke[4]),
      color = [C.srgbOf(stroke[5]), C.srgbOf(stroke[6]), C.srgbOf(stroke[7])],
      opacity = stroke[8],
      reach = Math.ceil(halfL + halfW) + 1,
      x0 = Math.max(0, Math.floor(cx - reach)),
      x1 = Math.min(state.width - 1, Math.ceil(cx + reach)),
      y0 = Math.max(0, Math.floor(cy - reach)),
      y1 = Math.min(state.height - 1, Math.ceil(cy + reach));
    for (var y = y0; y <= y1; y++)
      for (var x = x0; x <= x1; x++) {
        var dx = x + 0.5 - cx,
          dy = y + 0.5 - cy,
          u = Math.abs(dx * cos + dy * sin) / halfL,
          v = Math.abs(-dx * sin + dy * cos) / halfW;
        if (u >= 1 || v >= 1) continue;
        var a = edgeOf(u) * edgeOf(v) * opacity;
        if (a <= 0) continue;
        var i = y * state.width + x;
        state.canvas[i * 3] += (color[0] - state.canvas[i * 3]) * a;
        state.canvas[i * 3 + 1] += (color[1] - state.canvas[i * 3 + 1]) * a;
        state.canvas[i * 3 + 2] += (color[2] - state.canvas[i * 3 + 2]) * a;
        state.coverage[i] += (1 - state.coverage[i]) * a;
      }
  }

  /* 位置の向き: 方向場の向き。確信度の低い所は、なめらかな乱れの場の向きを混ぜる(180 度で一周する向きなので 2θ で混ぜる) */
  function angleAt(state, x, y, directionStrength) {
    var input = state.input,
      i =
        Math.min(state.height - 1, Math.max(0, Math.round(y))) * state.width +
        Math.min(state.width - 1, Math.max(0, Math.round(x))),
      field = input.angle[i],
      weight = Math.min(1, input.confidence[i] / LOW_CONFIDENCE) * directionStrength,
      noise = state.noise(x / state.width, y / state.height);
    var cs = weight * Math.cos(2 * field) + (1 - weight) * Math.cos(2 * noise),
      sn = weight * Math.sin(2 * field) + (1 - weight) * Math.sin(2 * noise);
    return Math.atan2(sn, cs) / 2;
  }

  function sampleOf(plane, state, x, y) {
    var xi = Math.min(state.width - 1, Math.max(0, Math.floor(x))),
      yi = Math.min(state.height - 1, Math.max(0, Math.floor(y)));
    return plane[yi * state.width + xi];
  }

  /* 1本の筆を作る。色は参照の色に、明るさをわずかに揺らした物(線形RGB で持つ)。color を渡した時はその色のまま */
  function strokeOf(state, layer, reference, x, y, random, settings, lift, color) {
    var t = random(),
      width = widthOf(layer, t),
      rgb = color;
    if (!rgb) {
      var lab = labOfSrgb(
        sampleOf(reference.r, state, x, y),
        sampleOf(reference.g, state, x, y),
        sampleOf(reference.b, state, x, y),
      );
      lab[0] = Math.min(1, Math.max(0, lab[0] + (random() - 0.5) * 2 * layer.jitter + (lift || 0)));
      rgb = C.clampChroma(C.oklchOf(lab));
    }
    return [
      x / state.long,
      y / state.long,
      width,
      width * layer.aspect,
      angleAt(state, x, y, settings.directionStrength),
      rgb[0],
      rgb[1],
      rgb[2],
      layer.opacity,
      1,
      0,
      Math.floor(random() * 65536),
    ];
  }

  /* 設定(筆の大きさ・描く密度)を層に当てた写しを作る */
  function scaledLayerOf(layer, settings) {
    var scale = settings.brushScale || 1,
      density = settings.densityScale || 1,
      out = Object.assign({}, layer);
    out.width = Array.isArray(layer.width)
      ? layer.width.map(function (w) {
          return w * scale;
        })
      : layer.width * scale;
    out.cap = Math.round(layer.cap * density);
    if (layer.batch) out.batch = Math.round(layer.batch * density);
    return out;
  }

  /* 1つの層の筆を決める。筆は計算用の絵に描き足し、Float32Array で返す */
  function planLayer(state, baseLayer, settings, seed) {
    var layer = scaledLayerOf(baseLayer, settings),
      random = randomOf(seed),
      reference = referenceOf(state, layer),
      strokes = [],
      cell = Math.max(2, Math.round(widthOf(layer, 0.5) * state.long * layer.spacing)),
      importance = state.input.importance,
      previous = null;
    function add(x, y, lift, color) {
      var stroke = strokeOf(state, layer, reference, x, y, random, settings, lift, color);
      stamp(state, stroke);
      strokes.push(stroke);
    }
    /* 筆触分割: セルの参照の色の局所パレットを作り、面積比に比例した本数で色を並べて置く */
    var dividing = layer.division && settings.division > 0;
    function addDivided(x, y) {
      var target = [
          C.linearOf(sampleOf(reference.r, state, x, y)),
          C.linearOf(sampleOf(reference.g, state, x, y)),
          C.linearOf(sampleOf(reference.b, state, x, y)),
        ],
        palette = Q.paletteOf(target, {
          spread: settings.division * settings.hueSpread,
          count: layer.paletteSize,
          accent: settings.accent,
          random: random,
        }),
        counts = Q.countsOf(palette.weights, layer.divisionStrokes);
      counts.forEach(function (count, i) {
        for (var k = 0; k < count && strokes.length < layer.cap; k++)
          add(
            Math.min(state.width - 0.5, Math.max(0.5, x + (random() - 0.5) * cell)),
            Math.min(state.height - 0.5, Math.max(0.5, y + (random() - 0.5) * cell)),
            0,
            palette.colors[i],
          );
      });
    }
    if (layer.mode === 'cover') {
      /* 下塗り: 全部のセルに置き(順番はシードで混ぜる)、それでも覆いきれない所に足す */
      var cells = [];
      for (var cy = 0; cy < state.height; cy += cell)
        for (var cx = 0; cx < state.width; cx += cell) cells.push([cx, cy]);
      shuffle(cells, random);
      cells.forEach(function (c) {
        if (strokes.length < layer.cap) add(c[0] + random() * cell, c[1] + random() * cell);
      });
      for (var pass = 0; pass < 4; pass++) {
        var holes = 0;
        for (var y = 0; y < state.height; y++)
          for (var x = 0; x < state.width; x++)
            if (state.coverage[y * state.width + x] < COVERED) {
              add(x + 0.5, y + 0.5);
              holes++;
            }
        if (!holes) break;
      }
    } else if (layer.mode === 'light') {
      /* 光: 周りより明るい所(局所の山)に、少し明るくした短い筆を置く。周りの明るさは縁を保って平均し、
         縁の明るい側が山に見えないようにする(重要度の高い縁そのものも除く) */
      var light = state.input.lightness,
        around = A.guidedFilter(light, light, state.width, state.height, cell * 3, 0.01),
        spots = [];
      for (var ly = 0; ly < state.height; ly += cell)
        for (var lx = 0; lx < state.width; lx += cell) {
          var px = lx + random() * cell,
            py = ly + random() * cell,
            L = sampleOf(light, state, px, py),
            peak = L - sampleOf(around, state, px, py);
          if (
            L > layer.minLightness &&
            peak > layer.minPeak &&
            sampleOf(importance, state, px, py) < layer.maxImportance
          )
            spots.push([px, py, peak]);
        }
      spots.sort(function (p, q) {
        return q[2] - p[2];
      });
      spots.slice(0, layer.cap).forEach(function (s) {
        add(s[0], s[1], layer.lift);
      });
    } else {
      for (
        var iteration = 0;
        iteration < layer.iterations && strokes.length < layer.cap;
        iteration++
      ) {
        var grid = cellErrorsOf(state, reference, cell);
        if (previous !== null && previous - grid.mean < previous * layer.minImprovement) break;
        previous = grid.mean;
        var candidates = [];
        for (var k = 0; k < grid.errors.length; k++) {
          if (grid.errors[k] < layer.threshold) continue;
          var gx = (k % grid.columns) * cell,
            gy = Math.floor(k / grid.columns) * cell,
            jx = gx + random() * cell,
            jy = gy + random() * cell,
            weight = sampleOf(importance, state, jx, jy);
          if (layer.minImportance && weight < layer.minImportance) continue;
          candidates.push([jx, jy, grid.errors[k] * (1 + layer.importance * weight)]);
        }
        candidates.sort(function (p, q) {
          return q[2] - p[2];
        });
        var room = layer.cap - strokes.length,
          perCandidate = dividing ? layer.divisionStrokes : 1;
        candidates
          .slice(0, Math.min(layer.batch, Math.ceil(room / perCandidate)))
          .forEach(function (c) {
            if (strokes.length >= layer.cap) return;
            if (dividing) addDivided(c[0], c[1]);
            else add(c[0], c[1]);
          });
      }
    }
    var out = new Float32Array(strokes.length * FIELDS);
    strokes.forEach(function (s, i) {
      out.set(s, i * FIELDS);
    });
    return out;
  }

  function shuffle(list, random) {
    for (var i = list.length - 1; i > 0; i--) {
      var j = Math.floor(random() * (i + 1)),
        t = list[i];
      list[i] = list[j];
      list[j] = t;
    }
  }

  /* 計算用の絵と、ぼかしていない参照の差(OKLab)を 0〜1 の面で返す(「仕組みを見る」の誤差) */
  function errorPlaneOf(state) {
    var c = state.input.color,
      n = state.width * state.height,
      out = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var p = labOfSrgb(state.canvas[i * 3], state.canvas[i * 3 + 1], state.canvas[i * 3 + 2]),
        q = labOfSrgb(c.r[i], c.g[i], c.b[i]);
      out[i] = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    }
    return out;
  }

  var api = {
    FIELDS: FIELDS,
    FEATHER: FEATHER,
    PAPER: PAPER,
    randomOf: randomOf,
    createState: createState,
    scaledLayerOf: scaledLayerOf,
    planLayer: planLayer,
    cellErrorsOf: cellErrorsOf,
    referenceOf: referenceOf,
    errorPlaneOf: errorPlaneOf,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ImpressionistPlanner = api;
})(typeof self !== 'undefined' ? self : this);
