/* デフォルメ工房の計算(DOM を使わない)。Worker と Node の試験から使う。
   ゆがみ → バイラテラル → OKLab 減色 → 領域統合 → 形の単純化 → 輪郭線。
   平滑化・減色・領域統合は、利用者の「輪郭工房」(pipeline.js)の計算を、名前を整えて使う */
(function (root) {
  'use strict';

  var BASE_SIZE = 640; // 設定の画素の値は、長辺 640 の時の値
  var MAX_ENLARGE = 0.7, // これより強いと、ゆがみが折り返す
    MAX_SHRINK = -1;
  var INK = [28, 30, 36]; // 黒の線

  /* ---- 色 ---- */

  function linearOf(v) {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }

  function oklabOf(r, g, b) {
    r = linearOf(r);
    g = linearOf(g);
    b = linearOf(b);
    var l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
      m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
      s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  }

  function rgbOf(L, a, b) {
    var x = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3),
      y = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3),
      z = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
    return [
      4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
      -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
      -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
    ].map(function (v) {
      v = Math.max(0, Math.min(1, v));
      return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
    });
  }

  function distance2Of(a, i, b, j) {
    var d0 = a[i] - b[j],
      d1 = a[i + 1] - b[j + 1],
      d2 = a[i + 2] - b[j + 2];
    return d0 * d0 + d1 * d1 + d2 * d2;
  }

  /* ---- ゆがみ ---- */

  /* 出力の画素から元の位置を逆に求める。中心からの距離 r(半径 R の中)を r·(1 − s·(1 − r/R)²) に。
     s > 0 は中心が大きく、s < 0 は小さくなる。いくつもある時は、置いた逆の順に戻す。色は 4 画素から混ぜる */
  function warpedOf(pixels, width, height, points) {
    if (!points || !points.length) return new Uint8ClampedArray(pixels);
    var out = new Uint8ClampedArray(pixels.length),
      size = Math.max(width, height),
      list = points.map(function (p) {
        return {
          x: p.x * width,
          y: p.y * height,
          radius: Math.max(1, p.radius * size),
          strength: Math.max(MAX_SHRINK, Math.min(MAX_ENLARGE, p.strength)),
        };
      });
    for (var y = 0; y < height; y++)
      for (var x = 0; x < width; x++) {
        var sx = x + 0.5,
          sy = y + 0.5;
        for (var k = list.length - 1; k >= 0; k--) {
          var p = list[k],
            dx = sx - p.x,
            dy = sy - p.y,
            d = Math.sqrt(dx * dx + dy * dy);
          if (d >= p.radius || d === 0) continue;
          var rest = 1 - d / p.radius,
            factor = 1 - p.strength * rest * rest;
          sx = p.x + dx * factor;
          sy = p.y + dy * factor;
        }
        sampleInto(pixels, width, height, sx - 0.5, sy - 0.5, out, (y * width + x) * 4);
      }
    return out;
  }

  function sampleInto(pixels, width, height, fx, fy, out, at) {
    fx = Math.max(0, Math.min(width - 1, fx));
    fy = Math.max(0, Math.min(height - 1, fy));
    var x0 = Math.floor(fx),
      y0 = Math.floor(fy),
      x1 = Math.min(width - 1, x0 + 1),
      y1 = Math.min(height - 1, y0 + 1),
      tx = fx - x0,
      ty = fy - y0,
      a = (y0 * width + x0) * 4,
      b = (y0 * width + x1) * 4,
      c = (y1 * width + x0) * 4,
      d = (y1 * width + x1) * 4;
    for (var i = 0; i < 4; i++)
      out[at + i] =
        (pixels[a + i] * (1 - tx) + pixels[b + i] * tx) * (1 - ty) +
        (pixels[c + i] * (1 - tx) + pixels[d + i] * tx) * ty;
  }

  /* ---- 輪郭工房の工程 ---- */

  /* バイラテラルフィルタ(OKLab)。色差は元の画像で測る */
  function filteredOf(original, alpha, width, height, settings) {
    var current = original;
    if (!settings.bilateral || settings.passes < 1) return current;
    var radius = Math.floor((settings.diameter - 1) / 2),
      offsets = [];
    for (var oy = -radius; oy <= radius; oy++)
      for (var ox = -radius; ox <= radius; ox++)
        if (ox * ox + oy * oy <= radius * radius)
          offsets.push([
            ox,
            oy,
            Math.exp(-(ox * ox + oy * oy) / (2 * settings.space * settings.space)),
          ]);
    var range = 2 * Math.pow(settings.range / 100, 2),
      table = new Float32Array(4097);
    for (var t = 0; t <= 4096; t++) table[t] = Math.exp(-(t / 4096) / range);
    for (var pass = 0; pass < settings.passes; pass++) {
      var next = new Float32Array(current);
      for (var y = 0; y < height; y++)
        for (var x = 0; x < width; x++) {
          var p = y * width + x,
            i = p * 3;
          if (!alpha[p]) continue;
          var l = 0,
            a = 0,
            b = 0,
            sum = 0;
          for (var k = 0; k < offsets.length; k++) {
            var nx = x + offsets[k][0],
              ny = y + offsets[k][1];
            if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
            var q = ny * width + nx,
              j = q * 3;
            if (!alpha[q]) continue;
            var w =
              (offsets[k][2] *
                table[Math.min(4096, Math.round(distance2Of(original, i, original, j) * 4096))] *
                alpha[q]) /
              255;
            l += current[j] * w;
            a += current[j + 1] * w;
            b += current[j + 2] * w;
            sum += w;
          }
          next[i] = l / sum;
          next[i + 1] = a / sum;
          next[i + 2] = b / sum;
        }
      current = next;
    }
    return current;
  }

  /* OKLab の減色。似た色をまとめてから、遠い色を順に選び(数の多い色を少し優先)、k 平均で整える */
  function quantizedOf(lab, alpha, count) {
    var samples = new Map(),
      buckets = new Int32Array(alpha.length).fill(-1),
      entries = [];
    for (var p = 0; p < alpha.length; p++) {
      if (!alpha[p]) continue;
      var i = p * 3,
        key =
          Math.round(lab[i] * 100) * 65536 +
          (128 + Math.round(lab[i + 1] * 140)) * 256 +
          128 +
          Math.round(lab[i + 2] * 140),
        index = samples.get(key);
      if (index === undefined) {
        index = entries.length;
        samples.set(key, index);
        entries.push({ lab: [0, 0, 0], n: 0, best: Infinity, label: 0 });
      }
      var entry = entries[index];
      entry.n++;
      buckets[p] = index;
      for (var c = 0; c < 3; c++) entry.lab[c] += lab[i + c];
    }
    if (!entries.length) return { palette: [], labels: buckets };
    entries.forEach(function (e) {
      e.lab = e.lab.map(function (v) {
        return v / e.n;
      });
    });
    var palette = [
      entries.reduce(function (a, b) {
        return a.n >= b.n ? a : b;
      }).lab,
    ];
    while (palette.length < Math.min(count, entries.length)) {
      var best = null,
        score = -1,
        last = palette[palette.length - 1];
      entries.forEach(function (e) {
        e.best = Math.min(e.best, distance2Of(e.lab, 0, last, 0));
        var rank = e.best * Math.pow(e.n, 0.3);
        if (rank > score) {
          best = e;
          score = rank;
        }
      });
      palette.push(best.lab);
    }
    for (var step = 0; step < 8; step++) {
      var sums = palette.map(function () {
        return [0, 0, 0, 0];
      });
      entries.forEach(function (e) {
        var min = Infinity;
        palette.forEach(function (color, k) {
          var d = distance2Of(e.lab, 0, color, 0);
          if (d < min) {
            min = d;
            e.label = k;
          }
        });
        for (var c = 0; c < 3; c++) sums[e.label][c] += e.lab[c] * e.n;
        sums[e.label][3] += e.n;
      });
      if (step < 7)
        sums.forEach(function (v, k) {
          if (v[3]) palette[k] = [v[0] / v[3], v[1] / v[3], v[2] / v[3]];
        });
    }
    return {
      palette: palette,
      labels: Int32Array.from(buckets, function (k) {
        return k < 0 ? -1 : entries[k].label;
      }),
    };
  }

  /* 隣接領域の統合。小さな面(長辺 640 で area 画素未満)を、色が近く境界の弱い隣へ、小さい順に混ぜる */
  function mergedOf(labels, palette, original, width, height, settings) {
    var owner = new Int32Array(labels.length).fill(-1),
      queue = new Int32Array(labels.length),
      regions = [];
    for (var p = 0; p < labels.length; p++) {
      if (labels[p] < 0 || owner[p] >= 0) continue;
      var id = regions.length,
        end = 1;
      queue[0] = p;
      owner[p] = id;
      for (var start = 0; start < end; start++) {
        var q = queue[start],
          x = q % width,
          around = [x > 0 ? q - 1 : -1, x + 1 < width ? q + 1 : -1, q - width, q + width];
        for (var n = 0; n < 4; n++) {
          var r = around[n];
          if (r >= 0 && r < labels.length && owner[r] < 0 && labels[r] === labels[p]) {
            owner[r] = id;
            queue[end++] = r;
          }
        }
      }
      regions.push({ id: id, label: labels[p], area: end, parent: id, edges: new Map() });
    }
    function connect(a0, b0) {
      var a = owner[a0],
        b = owner[b0];
      if (a < 0 || b < 0 || a === b) return;
      var strength = Math.sqrt(distance2Of(original, a0 * 3, original, b0 * 3));
      [
        [a, b],
        [b, a],
      ].forEach(function (pair) {
        var map = regions[pair[0]].edges,
          e = map.get(pair[1]);
        if (e) {
          e.length++;
          e.strength += strength;
        } else map.set(pair[1], { length: 1, strength: strength });
      });
    }
    for (p = 0; p < owner.length; p++) {
      if ((p % width) + 1 < width) connect(p, p + 1);
      if (p + width < owner.length) connect(p, p + width);
    }
    function rootOf(i) {
      while (regions[i].parent !== i) {
        regions[i].parent = regions[regions[i].parent].parent;
        i = regions[i].parent;
      }
      return i;
    }
    var merged = 0,
      minimum = settings.area * Math.pow(Math.max(width, height) / BASE_SIZE, 2),
      colorLimit = settings.mergeColor / 100,
      edgeLimit = (29 - 0.27 * settings.edge) / 100;
    regions
      .slice()
      .sort(function (a, b) {
        return a.area - b.area || a.id - b.id;
      })
      .forEach(function (region) {
        if (region.area >= minimum) return;
        var best = null,
          cost = Infinity;
        region.edges.forEach(function (e, other) {
          var t = regions[rootOf(other)];
          if (t.id === region.id || t.area < region.area) return;
          var color = Math.sqrt(distance2Of(palette[region.label], 0, palette[t.label], 0)),
            boundary = e.strength / e.length;
          if (color > colorLimit || boundary > edgeLimit) return;
          var score = color + boundary * 0.65 - 0.025 * Math.log1p(e.length);
          if (score < cost) {
            best = t;
            cost = score;
          }
        });
        if (!best) return;
        region.edges.forEach(function (e, other) {
          var n = regions[rootOf(other)];
          if (n.id === best.id || n.id === region.id) return;
          var shared = best.edges.get(n.id),
            combined = shared
              ? { length: shared.length + e.length, strength: shared.strength + e.strength }
              : e;
          best.edges.set(n.id, combined);
          n.edges.set(best.id, combined);
          n.edges.delete(region.id);
        });
        best.edges.delete(region.id);
        best.area += region.area;
        region.parent = best.id;
        merged++;
      });
    return {
      labels: Int32Array.from(owner, function (i) {
        return i < 0 ? -1 : regions[rootOf(i)].label;
      }),
      regions: regions.length,
      merged: merged,
    };
  }

  /* ---- 形の単純化 ---- */

  /* 箱型のぼかし(横と縦。画像の外は数えない)を 3 回で、ガウスに近づける */
  function blurInto(values, width, height, radius, temp) {
    for (var pass = 0; pass < 3; pass++) {
      boxLine(values, temp, width, height, radius, 1, width); // 横
      boxLine(temp, values, height, width, radius, width, 1); // 縦
    }
  }

  /* lines 本の線(各 length 画素、画素の間隔 step、線の間隔 stride)を、半径 radius の箱でならす */
  function boxLine(from, to, length, lines, radius, step, stride) {
    for (var line = 0; line < lines; line++) {
      var base = line * stride,
        sum = 0,
        count = 0;
      for (var i = 0; i < Math.min(radius, length); i++) {
        sum += from[base + i * step];
        count++;
      }
      for (i = 0; i < length; i++) {
        var add = i + radius,
          drop = i - radius - 1;
        if (add < length) {
          sum += from[base + add * step];
          count++;
        }
        if (drop >= 0) {
          sum -= from[base + drop * step];
          count--;
        }
        to[base + i * step] = sum / count;
      }
    }
  }

  /* 色ごとの「その色である度合い」をぼかして、一番大きい色を選ぶ(多数決のぼかし)。小さな凹凸・細い所が消え、
     境い目が曲線になり、角が丸くなる。2 番目の色と度合いの差から、境い目の 1 画素ほどで 2 色を混ぜる割合 mix も返す */
  function simplifiedOf(labels, count, width, height, radius) {
    var size = labels.length,
      second = Int32Array.from(labels),
      mix = new Float32Array(size);
    if (radius < 0.5) return { labels: Int32Array.from(labels), second: second, mix: mix };
    var box = Math.max(1, Math.round(radius / 2)),
      sigma = Math.sqrt(box * (box + 1)),
      slope = 2 / (sigma * Math.sqrt(2 * Math.PI)), // 境い目での「度合いの差」の傾き(1 画素あたり)
      field = new Float32Array(size),
      temp = new Float32Array(size),
      first = new Float32Array(size).fill(-1),
      next = new Float32Array(size).fill(-1),
      best = Int32Array.from(labels),
      present = new Uint8Array(count);
    for (var p = 0; p < size; p++) if (labels[p] >= 0) present[labels[p]] = 1;
    for (var k = 0; k < count; k++) {
      if (!present[k]) continue;
      for (p = 0; p < size; p++) field[p] = labels[p] === k ? 1 : 0;
      blurInto(field, width, height, box, temp);
      for (p = 0; p < size; p++) {
        if (labels[p] < 0) continue;
        var v = field[p];
        if (v > first[p]) {
          next[p] = first[p];
          second[p] = best[p];
          first[p] = v;
          best[p] = k;
        } else if (v > next[p]) {
          next[p] = v;
          second[p] = k;
        }
      }
    }
    for (p = 0; p < size; p++) {
      if (labels[p] < 0 || next[p] <= 0) {
        second[p] = best[p];
        continue;
      }
      var distance = (first[p] - next[p]) / slope;
      mix[p] = Math.max(0, 0.5 - distance);
    }
    return { labels: best, second: second, mix: mix };
  }

  /* ---- 輪郭線 ---- */

  /* 1 次元の二乗距離変換(Felzenszwalb と Huttenlocher)。点の無い所は FAR。nearest に一番近い点の位置を入れる */
  var FAR = 1e20;
  function distance1d(f, n, d, nearest, v, z) {
    var k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (var q = 1; q < n; q++) {
      var s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
      nearest[q] = v[k];
    }
  }

  /* 境い目(4 近傍に別の色がある画素。透明な所との境は除く)からの距離と、一番近い境い目の画素の位置 */
  function distancesOf(labels, width, height) {
    var size = labels.length,
      squared = new Float64Array(size),
      rows = new Int32Array(size),
      nearest = new Int32Array(size),
      longest = Math.max(width, height),
      f = new Float64Array(longest),
      d = new Float64Array(longest),
      at = new Int32Array(longest),
      v = new Int32Array(longest),
      z = new Float64Array(longest + 1),
      border = new Uint8Array(size);
    for (var y = 0; y < height; y++)
      for (var x = 0; x < width; x++) {
        var p = y * width + x,
          own = labels[p];
        if (own < 0) continue;
        var others = [
          x > 0 ? p - 1 : -1,
          x + 1 < width ? p + 1 : -1,
          y > 0 ? p - width : -1,
          y + 1 < height ? p + width : -1,
        ];
        for (var n = 0; n < 4; n++)
          if (others[n] >= 0 && labels[others[n]] >= 0 && labels[others[n]] !== own) border[p] = 1;
      }
    /* 縦の向き */
    for (x = 0; x < width; x++) {
      for (y = 0; y < height; y++) f[y] = border[y * width + x] ? 0 : FAR;
      distance1d(f, height, d, at, v, z);
      for (y = 0; y < height; y++) {
        squared[y * width + x] = d[y];
        rows[y * width + x] = at[y];
      }
    }
    /* 横の向き */
    var distances = new Float32Array(size);
    for (y = 0; y < height; y++) {
      for (x = 0; x < width; x++) f[x] = squared[y * width + x];
      distance1d(f, width, d, at, v, z);
      for (x = 0; x < width; x++) {
        p = y * width + x;
        var far = d[x] >= FAR / 2;
        distances[p] = far ? Infinity : Math.sqrt(d[x]);
        nearest[p] = far ? -1 : rows[y * width + at[x]] * width + at[x];
      }
    }
    return { distances: distances, nearest: nearest, border: border };
  }

  /* 境い目の画素ごとの「線の色に使う色」: 自分と隣のうち暗い方(OKLab の L が小さい方) */
  function inkLabelsOf(labels, palette, width, height, border) {
    var ink = new Int32Array(labels.length).fill(-1);
    for (var p = 0; p < labels.length; p++) {
      if (!border[p]) continue;
      var x = p % width,
        own = labels[p],
        darkest = own,
        others = [x > 0 ? p - 1 : -1, x + 1 < width ? p + 1 : -1, p - width, p + width];
      for (var n = 0; n < 4; n++) {
        var q = others[n];
        if (q < 0 || q >= labels.length || labels[q] < 0) continue;
        if (palette[labels[q]][0] < palette[darkest][0]) darkest = labels[q];
      }
      ink[p] = darkest;
    }
    return ink;
  }

  /* 面の濃い色: OKLab の明るさを 0.35 倍、彩りを少し上げる */
  function darkOf(lab) {
    return rgbOf(lab[0] * 0.35, lab[1] * 1.1, lab[2] * 1.1);
  }

  /* ---- 全部の工程 ---- */

  function processImage(pixels, width, height, settings) {
    var started = Date.now(),
      size = width * height,
      scale = Math.max(width, height) / BASE_SIZE,
      warped = warpedOf(pixels, width, height, settings.points || []),
      alpha = new Uint8Array(size),
      original = new Float32Array(size * 3);
    for (var p = 0; p < size; p++) {
      alpha[p] = warped[p * 4 + 3];
      if (alpha[p])
        original.set(oklabOf(warped[p * 4], warped[p * 4 + 1], warped[p * 4 + 2]), p * 3);
    }
    var filtered = filteredOf(original, alpha, width, height, settings),
      quantized = quantizedOf(filtered, alpha, settings.colors),
      palette = quantized.palette,
      merged = mergedOf(quantized.labels, palette, original, width, height, settings),
      simple = simplifiedOf(
        merged.labels,
        palette.length,
        width,
        height,
        settings.simplify * 2 * scale,
      ),
      colors = palette.map(function (c) {
        return rgbOf(c[0], c[1], c[2]);
      }),
      darks = palette.map(darkOf),
      line = settings.line * scale,
      edges = line > 0 ? distancesOf(simple.labels, width, height) : null,
      ink = edges ? inkLabelsOf(simple.labels, palette, width, height, edges.border) : null,
      out = new Uint8ClampedArray(size * 4);
    for (p = 0; p < size; p++) {
      if (!alpha[p] || simple.labels[p] < 0) continue;
      var a = colors[simple.labels[p]],
        b = colors[simple.second[p]],
        m = simple.mix[p],
        r = a[0] * (1 - m) + b[0] * m,
        g = a[1] * (1 - m) + b[1] * m,
        bl = a[2] * (1 - m) + b[2] * m;
      if (edges) {
        var cover = Math.max(0, Math.min(1, line / 2 - edges.distances[p]));
        if (cover > 0) {
          var color = INK;
          if (settings.lineColor === 'dark') {
            var near = edges.nearest[p];
            color = darks[near >= 0 && ink[near] >= 0 ? ink[near] : simple.labels[p]];
          }
          r = r * (1 - cover) + color[0] * cover;
          g = g * (1 - cover) + color[1] * cover;
          bl = bl * (1 - cover) + color[2] * cover;
        }
      }
      out[p * 4] = r;
      out[p * 4 + 1] = g;
      out[p * 4 + 2] = bl;
      out[p * 4 + 3] = alpha[p];
    }
    return {
      pixels: out,
      warped: warped,
      stats: {
        colors: palette.length,
        regions: merged.regions,
        merged: merged.merged,
        ms: Date.now() - started,
      },
    };
  }

  var api = {
    BASE_SIZE: BASE_SIZE,
    oklabOf: oklabOf,
    rgbOf: rgbOf,
    warpedOf: warpedOf,
    filteredOf: filteredOf,
    quantizedOf: quantizedOf,
    mergedOf: mergedOf,
    simplifiedOf: simplifiedOf,
    distancesOf: distancesOf,
    processImage: processImage,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DeformCore = api;
})(typeof self !== 'undefined' ? self : this);
